# 初期局面の完全解析: 先手 (X) の各初手 (対称性で代表のみ) が勝ちか負けかを求める
# 使い方: uv run python tools/solve.py 5 [--tt-bits 26]
# 結果: results/solve_<size>.json

import argparse
import json
import time
from pathlib import Path

from fliptac.engine import new_state, apply_move, cell_of, rc_of
from fliptac.search import Searcher


def symmetries(size, r, c):
    n = size - 1
    return {(r, c), (c, n - r), (n - r, n - c), (n - c, r), (r, n - c), (n - r, c), (c, r), (n - c, n - r)}


def canonical_first_moves(size):
    seen = set()
    reps = []
    for r in range(size):
        for c in range(size):
            if (r in (0, size - 1) or c in (0, size - 1)) and (r, c) not in seen:
                orbit = symmetries(size, r, c)
                seen |= orbit
                reps.append(((r, c), len(orbit)))
    return reps


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('size', type=int)
    ap.add_argument('--tt-bits', type=int, default=24)
    args = ap.parse_args()

    size = args.size
    searcher = Searcher(size, tt_bits=args.tt_bits)
    root = new_state(size)
    results = []
    t_all = time.perf_counter()
    for (r, c), orbit in canonical_first_moves(size):
        t0 = time.perf_counter()
        nodes0 = searcher.nodes
        o_wins, reply = searcher.solve(apply_move(root, cell_of(r, c)))
        dt = time.perf_counter() - t0
        res = {
            'first_move': [r, c],
            'symmetric_count': orbit,
            'x_wins': not o_wins,
            'o_refutation': list(rc_of(reply)) if o_wins else None,
            'nodes': searcher.nodes - nodes0,
            'seconds': round(dt, 2),
        }
        results.append(res)
        print(f'X first ({r},{c}) x{orbit}: {"X wins" if not o_wins else "O wins"}'
              f'  nodes={res["nodes"]:,}  {dt:.1f}s', flush=True)

    x_wins = any(r['x_wins'] for r in results)
    print(f'{size}x{size}: {"先手 (X) 必勝" if x_wins else "後手 (O) 必勝"}'
          f'  total {time.perf_counter() - t_all:.1f}s, nodes={searcher.nodes:,}')
    out = Path(__file__).parent.parent / 'results' / f'solve_{size}.json'
    out.parent.mkdir(exist_ok=True)
    out.write_text(json.dumps({'size': size, 'x_wins': x_wins, 'first_moves': results}, indent=2))


if __name__ == '__main__':
    main()
