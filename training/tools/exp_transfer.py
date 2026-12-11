"""実験: 知識の移転の強さ。5×5 で学習したモデルを、追加の学習なしで 5〜15 の盤で対戦させる。

比べるボット:
  nn5_mcts128   5×5 のモデル + MCTS 128 回 (Lv4 と同じ構成)
  nn5_policy    5×5 のモデルの方策だけ (探索なし)。ネットワークの知識そのもの
  search_mcts128  知識のない評価 (一様な方策・価値 0) + MCTS 128 回。探索だけで出せる強さ (対照)
相手:
  lv2           旧 CPU Lv2 (js/ai.js の移植)
  ab20k         反復深化 αβ。1 手あたり 20,000 ノード (時間でなくノード数なので機械の速さによらない)
両者とも初手は外周からランダム (アプリと同じ)。先手・後手を同数ずつ。

使い方: uv run python tools/exp_transfer.py [--games 40] [--sizes 5 7 9 11 13 15]
出力: ../experiments/transfer.json"""
import argparse
import json
import time
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np

from fliptac.bots import Bot, Lv2Bot
from fliptac.engine import I_TURN, I_WINNER, apply_move, new_state
from fliptac.search import WIN, Searcher

ROOT = Path(__file__).resolve().parents[2]
MODEL = Path(__file__).resolve().parents[1] / 'runs' / '5x5_b' / 'model_0060.pt'
OUT = ROOT / 'experiments' / 'transfer.json'
BOTS = ['nn5_mcts128', 'nn5_policy', 'search_mcts128']
OPPONENTS = ['lv2', 'ab20k']
AB_NODES = 20_000


class NodeBudgetAB(Bot):
    """反復深化 αβ。1 手あたり合計 budget ノード (深さ 1 は必ず最後まで読む)。最後に完了した深さの最善手を打つ。"""

    def __init__(self, size, budget, seed=0):
        super().__init__(seed, random_first=True)
        self.searcher = Searcher(size, tt_bits=20, seed=seed)
        self.budget = budget

    def _choose(self, s, p):
        best = None
        used = 0
        for depth in range(1, 256):
            limit = 2**62 if depth == 1 else self.budget - used
            if limit <= 0:
                break
            n0 = self.searcher.nodes
            v, move, aborted = self.searcher.search(s, depth, node_limit=limit)
            used += self.searcher.nodes - n0
            if aborted:
                break
            best = move
            if abs(v) == WIN:
                break
        return best


class SearchOnlyBot(Bot):
    """知識のない評価 (一様な方策・価値 0) で MCTS をする。終局 (詰み) だけが探索の手がかりになる。"""

    def __init__(self, size, sims, seed=0):
        super().__init__(seed, random_first=True)
        from fliptac.mcts import BatchedMCTS
        self.size = size
        self.mcts = BatchedMCTS(1, sims, max_size=size)

    def _choose(self, s, p):
        from fliptac.mcts import choose_move
        size = self.size

        def evaluator(feat):
            n = feat.shape[0]
            return np.zeros((n, size * size), dtype=np.float32), np.zeros(n, dtype=np.float32)

        self.mcts.search(s[None], np.ones(1, dtype=np.bool_), evaluator, size)
        moves, visits, priors = self.mcts.root_moves(0)
        return choose_move(moves, visits, priors, 0, self.rng)


def make_bot(name, size, seed):
    if name == 'lv2':
        return Lv2Bot(seed)
    if name == 'ab20k':
        return NodeBudgetAB(size, AB_NODES, seed)
    if name == 'search_mcts128':
        return SearchOnlyBot(size, 128, seed)
    import torch
    torch.set_num_threads(1)
    from fliptac.bots import MctsBot
    sims = 128 if name == 'nn5_mcts128' else 0
    return MctsBot(str(MODEL), size, sims=sims, seed=seed)


def run(task):
    """task: (size, bot, opp, bot_side, seeds) → [{'won': bool, 'plies': int}]"""
    size, bot_name, opp_name, bot_side, seeds = task
    out = []
    for seed in seeds:
        bot = make_bot(bot_name, size, 2 * seed)
        opp = make_bot(opp_name, size, 2 * seed + 1)
        players = (bot, opp) if bot_side == 0 else (opp, bot)
        s = new_state(size)
        plies = 0
        while s[I_WINNER] < 0:
            s = apply_move(s, players[s[I_TURN]].choose(s))
            plies += 1
        out.append({'won': int(s[I_WINNER]) == bot_side, 'plies': plies})
    return task[:4], out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--games', type=int, default=40, help='1 組・1 手番あたりの対局数')
    ap.add_argument('--sizes', type=int, nargs='+', default=[5, 7, 9, 11, 13, 15])
    ap.add_argument('--workers', type=int, default=10)
    ap.add_argument('--chunk', type=int, default=5)
    args = ap.parse_args()
    tasks = []
    for size in args.sizes:
        for bot in BOTS:
            for opp in OPPONENTS:
                for side in (0, 1):
                    for i in range(0, args.games, args.chunk):
                        seeds = [size * 100_000 + side * 10_000 + k for k in range(i, min(i + args.chunk, args.games))]
                        tasks.append((size, bot, opp, side, seeds))
    # 重い (大きい盤・MCTS) ものから流して、最後に待たされないようにする
    tasks.sort(key=lambda t: (-t[0], t[1] == 'nn5_policy'))
    t0 = time.time()
    results = {}
    with ProcessPoolExecutor(args.workers) as pool:
        for n_done, (key, games) in enumerate(pool.map(run, tasks), 1):
            results.setdefault('|'.join(map(str, key)), []).extend(games)
            if n_done % 20 == 0:
                print(f'{n_done}/{len(tasks)} chunks, {time.time() - t0:.0f}s', flush=True)
    rows = []
    for key, games in results.items():
        size, bot, opp, side = key.split('|')
        rows.append({'size': int(size), 'bot': bot, 'opponent': opp, 'bot_side': 'first' if side == '0' else 'second',
                     'games': len(games), 'wins': sum(g['won'] for g in games),
                     'mean_plies': float(np.mean([g['plies'] for g in games]))})
    rows.sort(key=lambda r: (r['size'], r['bot'], r['opponent'], r['bot_side']))
    OUT.parent.mkdir(exist_ok=True)
    OUT.write_text(json.dumps({'model': str(MODEL.relative_to(ROOT)), 'ab_nodes': AB_NODES,
                               'games_per_side': args.games, 'elapsed_s': time.time() - t0, 'rows': rows}, indent=1))
    print(f'wrote {OUT} ({time.time() - t0:.0f}s)')


if __name__ == '__main__':
    main()
