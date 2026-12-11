"""実験: 学習の途中経過 (チェックポイント) の強さを、exp_transfer.py と同じ相手・同じ条件で測る。

学習中の評価 (train.py の vs_ab0.05s) は 1 回 40 局で揺れが大きく、相手も時間制限なので機械の状態に左右される。
ここでは exp_transfer.py と同じ相手 (旧 Lv2、αβ 1 手 2 万ノード) と、先手・後手各 --games 局で測り、
「5×5 のモデルをそのまま使った場合」(移転のみ) と比べられるようにする。

使い方:
  uv run python tools/exp_checkpoints.py --sizes 7 --models \\
      it000=runs/5x5_b/model_0060.pt it030=runs/7x7_a/model_0030.pt ... --out ../experiments/train_7x7.json
  ボットはモデル + MCTS 128 回 (Lv4 と同じ構成)。--policy を付けると方策のみ (探索なし) も測る。"""
import argparse
import json
import time
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np

from exp_transfer import NodeBudgetAB, AB_NODES
from fliptac.bots import Lv2Bot
from fliptac.engine import I_TURN, I_WINNER, apply_move, new_state

ROOT = Path(__file__).resolve().parents[2]
TRAINING = Path(__file__).resolve().parents[1]
OPPONENTS = ['lv2', 'ab20k']


def make_bot(name, size, seed, models):
    if name == 'lv2':
        return Lv2Bot(seed)
    if name == 'ab20k':
        return NodeBudgetAB(size, AB_NODES, seed)
    import torch
    torch.set_num_threads(1)
    from fliptac.bots import MctsBot
    label, kind = name.rsplit(':', 1)
    return MctsBot(str(TRAINING / models[label]), size, sims=128 if kind == 'mcts128' else 0, seed=seed)


def run(task):
    size, bot_name, opp_name, bot_side, seeds, models = task
    out = []
    for seed in seeds:
        bot = make_bot(bot_name, size, 2 * seed, models)
        opp = make_bot(opp_name, size, 2 * seed + 1, models)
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
    ap.add_argument('--models', nargs='+', required=True, help='label=path (training/ からの相対パス)')
    ap.add_argument('--sizes', type=int, nargs='+', required=True)
    ap.add_argument('--games', type=int, default=100, help='1 組・1 手番あたりの対局数')
    ap.add_argument('--policy', action='store_true', help='方策のみ (探索なし) も測る')
    ap.add_argument('--workers', type=int, default=10)
    ap.add_argument('--chunk', type=int, default=5)
    ap.add_argument('--out', type=Path, required=True)
    args = ap.parse_args()
    models = dict(m.split('=', 1) for m in args.models)
    kinds = ['mcts128', 'policy'] if args.policy else ['mcts128']
    tasks = []
    for size in args.sizes:
        for label in models:
            for kind in kinds:
                for opp in OPPONENTS:
                    for side in (0, 1):
                        for i in range(0, args.games, args.chunk):
                            # exp_transfer.py と同じ種 (同じ相手の乱数・同じ初手) にする
                            seeds = [size * 100_000 + side * 10_000 + k
                                     for k in range(i, min(i + args.chunk, args.games))]
                            tasks.append((size, f'{label}:{kind}', opp, side, seeds, models))
    tasks.sort(key=lambda t: (-t[0], t[1].endswith('policy')))
    t0 = time.time()
    results = {}
    with ProcessPoolExecutor(args.workers) as pool:
        for n_done, (key, games) in enumerate(pool.map(run, tasks), 1):
            results.setdefault(key, []).extend(games)
            if n_done % 20 == 0:
                print(f'{n_done}/{len(tasks)} chunks, {time.time() - t0:.0f}s', flush=True)
    rows = []
    for (size, bot, opp, side), games in results.items():
        label, kind = bot.rsplit(':', 1)
        rows.append({'size': size, 'model': label, 'path': models[label], 'kind': kind, 'opponent': opp,
                     'bot_side': 'first' if side == 0 else 'second', 'games': len(games),
                     'wins': sum(g['won'] for g in games), 'mean_plies': float(np.mean([g['plies'] for g in games]))})
    rows.sort(key=lambda r: (r['size'], list(models).index(r['model']), r['kind'], r['opponent'], r['bot_side']))
    args.out.parent.mkdir(exist_ok=True)
    args.out.write_text(json.dumps({'ab_nodes': AB_NODES, 'games_per_side': args.games,
                                    'elapsed_s': time.time() - t0, 'rows': rows}, indent=1))
    print(f'wrote {args.out} ({time.time() - t0:.0f}s)')
    for size in args.sizes:
        for label in models:
            for kind in kinds:
                cells = []
                for opp in OPPONENTS:
                    rs = [r for r in rows if (r['size'], r['model'], r['kind'], r['opponent']) == (size, label, kind, opp)]
                    cells.append(f'{opp} {sum(r["wins"] for r in rs) / sum(r["games"] for r in rs):.1%}')
                print(f'{size}x{size} {label:>8} {kind:>8}: ' + ', '.join(cells))


if __name__ == '__main__':
    main()
