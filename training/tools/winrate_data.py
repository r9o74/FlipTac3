"""形勢グラフの較正用データを作る: 不完全なプレイヤー同士の対局から局面を抜き出し、
ノード予算つき反復深化 αβ の深さごとの評価値と、その対局の実際の勝敗を記録する。
使い方: uv run python tools/winrate_data.py 9 --games 1500 --budget 400000
出力: results/winrate_<size>.npz"""
import argparse
import time
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np

from fliptac.bots import Bot, Lv1Bot, Lv2Bot, RandomBot, sorted_moves
from fliptac.engine import I_TURN, I_WINNER, apply_move, new_state
from fliptac.search import WIN, Searcher
from fliptac.winrate import analyze, empty_count

MAX_DEPTHS = 40


class SoftAlphaBeta(Bot):
    """浅い αβ で各手を評価し、softmax(値 / tau) で選ぶ「人間らしく間違える」プレイヤー。"""

    def __init__(self, size, depth, tau, seed=0):
        super().__init__(seed, random_first=True)
        self.searcher = Searcher(size, tt_bits=18, seed=seed)
        self.depth = depth
        self.tau = tau
        self.name = f'soft{depth}/{tau:.0f}'

    def _choose(self, s, p):
        moves = sorted_moves(s, p)
        vals = []
        for m in moves:
            t = apply_move(s, m)
            vals.append(WIN if t[I_WINNER] >= 0 else -self.searcher.search(t, self.depth - 1)[0])
        v = np.array(vals, dtype=np.float64)
        w = np.exp((v - v.max()) / self.tau)
        return moves[self.rng.choice(len(moves), p=w / w.sum())]


def make_player(size, rng, seed):
    x = rng.random()
    if x < 0.08:
        return Lv1Bot(seed)
    if x < 0.25:
        return Lv2Bot(seed)
    if x < 0.30:
        return RandomBot(seed)
    depth = int(rng.integers(1, 4))
    tau = float(np.exp(rng.uniform(np.log(3), np.log(60))))
    return SoftAlphaBeta(size, depth, tau, seed)


def run(task):
    size, game_ids, budget, per_game = task
    rows = []
    for g in game_ids:
        rng = np.random.default_rng(1000003 * size + g)
        players = [make_player(size, rng, 2 * g), make_player(size, rng, 2 * g + 1)]
        s = new_state(size)
        positions = []
        while s[I_WINNER] < 0:
            positions.append(s)
            s = apply_move(s, players[s[I_TURN]].choose(s))
        winner = int(s[I_WINNER])
        # 解析は対局ごとに新しい置換表で、手順どおりの順に行う (ブラウザでの使い方と同じ)
        searcher = Searcher(size, tt_bits=20, seed=0)
        picks = set(rng.choice(len(positions), size=min(per_game, len(positions)), replace=False).tolist())
        for ply, pos in enumerate(positions):
            if ply not in picks:
                continue
            res = analyze(searcher, pos, budget)
            vals = np.zeros(MAX_DEPTHS, dtype=np.int32)
            nodes = np.zeros(MAX_DEPTHS, dtype=np.int64)
            k = min(len(res), MAX_DEPTHS)
            vals[:k] = [v for v, _ in res[:k]]
            nodes[:k] = [n for _, n in res[:k]]
            rows.append((g, ply, len(positions), empty_count(pos), int(pos[I_TURN]), winner,
                         players[0].name, players[1].name, k, vals, nodes))
    return rows


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('size', type=int)
    ap.add_argument('--games', type=int, default=1000)
    ap.add_argument('--budget', type=int, default=400_000)
    ap.add_argument('--per-game', type=int, default=6)
    ap.add_argument('--workers', type=int, default=10)
    args = ap.parse_args()
    t0 = time.time()
    chunks = [list(range(i, args.games, 50)) for i in range(50)]
    rows = []
    with ProcessPoolExecutor(args.workers) as pool:
        for r in pool.map(run, [(args.size, c, args.budget, args.per_game) for c in chunks]):
            rows.extend(r)
    out = Path(__file__).resolve().parent.parent / 'results' / f'winrate_{args.size}.npz'
    np.savez_compressed(
        out, game=np.array([r[0] for r in rows]), ply=np.array([r[1] for r in rows]),
        length=np.array([r[2] for r in rows]), empties=np.array([r[3] for r in rows]),
        mover=np.array([r[4] for r in rows]), winner=np.array([r[5] for r in rows]),
        player_x=np.array([r[6] for r in rows]), player_o=np.array([r[7] for r in rows]),
        n_depths=np.array([r[8] for r in rows]), values=np.stack([r[9] for r in rows]),
        nodes=np.stack([r[10] for r in rows]), budget=args.budget)
    print(f'size {args.size}: {len(rows)} positions from {args.games} games, {time.time() - t0:.0f}s -> {out}')


if __name__ == '__main__':
    main()
