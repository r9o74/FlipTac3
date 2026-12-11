# 正解つき評価局面集を作る (盤面サイズ 5 以下。ソルバーで各合法手の勝敗を求める)
# 使い方: uv run python tools/make_eval_set.py 5 --n 3000
# 出力: results/eval_<size>.npz

import argparse
import time
from pathlib import Path

import numpy as np

from fliptac.evaluate import build_eval_set


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('size', type=int)
    ap.add_argument('--n', type=int, default=3000)
    ap.add_argument('--seed', type=int, default=0)
    args = ap.parse_args()

    t0 = time.perf_counter()
    data = build_eval_set(args.size, args.n, seed=args.seed)
    out = Path(__file__).parent.parent / 'results' / f'eval_{args.size}.npz'
    np.savez_compressed(out, **data)
    win = data['win']
    critical = win & (data['n_win'] < data['n_legal'])
    print(f'{len(win)} positions ({win.mean():.1%} winning for side to move, '
          f'{critical.sum()} critical) -> {out}  {time.perf_counter() - t0:.0f}s')


if __name__ == '__main__':
    main()
