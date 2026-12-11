# エンジンの速度計測: サイズごとにランダム対局を回し、対局数/秒と1局あたりの手数を出す
# 使い方: uv run python tools/bench_engine.py

import time

import numpy as np
from numba import njit

from fliptac.engine import I_TURN, I_WINNER, MAX_MOVES, new_state, legal_moves, apply_move


@njit(cache=True)
def run(size, games, seed):
    np.random.seed(seed)
    buf = np.empty(MAX_MOVES, dtype=np.int16)
    plies = 0
    wins_x = 0
    for _ in range(games):
        s = new_state(size)
        while s[I_WINNER] < 0:
            n = legal_moves(s, s[I_TURN], buf)
            s = apply_move(s, buf[np.random.randint(n)])
            plies += 1
        if s[I_WINNER] == 0:
            wins_x += 1
    return plies, wins_x


def main():
    run(5, 10, 0)  # JIT コンパイル
    games = 200_000
    print(f'{"size":>4} {"games/s":>10} {"plies/s":>11} {"plies/game":>10} {"X win":>6}')
    for size in (3, 5, 7, 10):
        t0 = time.perf_counter()
        plies, wins_x = run(size, games, 1)
        dt = time.perf_counter() - t0
        print(f'{size:>4} {games / dt:>10,.0f} {plies / dt:>11,.0f} {plies / games:>10.1f} {wins_x / games:>6.1%}')


if __name__ == '__main__':
    main()
