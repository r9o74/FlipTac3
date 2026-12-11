# 多人数戦のネットワーク入力 (手番の席から見た相対席順) と盤面の対称変換
# 入力は [NUM_PLANES, H, W] (H, W ≥ 盤面サイズ)。盤は左上 [0:size, 0:size] に置き、盤外は全て 0。
#
# 先頭の 10 平面は 2 人用 (features.py) と同じ意味。「相手」は自分以外の全員の合算で、2 人戦なら features.encode と完全に一致する。
#   石: 脱落した人の石も含む (盤に残り、ジャンプの踏み台にもなるため)
#   駒位置・合法手・未設置: 生存中の相手のみ
# その後に相対席 k = 1〜4 (k 人後に手番が来る席。脱落した席も詰めない) ごとに 5 平面。人数が足りない席は全て 0。

import numpy as np
from numba import njit

from fliptac.engine import MAX_MOVES, MAX_SIZE, N_CELLS
from fliptac.engine_mp import BOARD, I_ELIM, I_HEAD, I_NP, I_SIZE, I_TURN, MAX_PLAYERS, legal_moves
from fliptac.features import (  # noqa: F401 (2 人用と共通の番号・関数をここからも使えるようにする)
    N_SYMMETRIES, P_EMPTY, P_MINE, P_MY_HEAD, P_MY_LEGAL, P_MY_UNPLACED, P_ON_BOARD, P_OPP, P_OPP_HEAD, P_OPP_LEGAL,
    P_OPP_UNPLACED, pi_to_grid, symmetry_perms,
)

NUM_BASE_PLANES = 10
SEAT_PLANES = 5
S_STONES = 0    # その席の石
S_HEAD = 1      # その席の駒位置
S_LEGAL = 2     # その席の合法手 (今その席の手番だとした場合)
S_UNPLACED = 3  # その席が未設置なら盤内全面 1
S_ALIVE = 4     # その席が生存中なら盤内全面 1
NUM_PLANES = NUM_BASE_PLANES + SEAT_PLANES * (MAX_PLAYERS - 1)


def seat_plane(k, j):
    """相対席 k (1〜4) の平面 j (S_*) の番号"""
    return NUM_BASE_PLANES + SEAT_PLANES * (k - 1) + j


@njit(cache=True)
def encode(s, out):
    out[:] = 0
    size = s[I_SIZE]
    n = s[I_NP]
    me = s[I_TURN]
    buf = np.empty(MAX_MOVES, dtype=np.int16)
    for r in range(size):
        for c in range(size):
            v = s[BOARD + r * MAX_SIZE + c]
            out[P_ON_BOARD, r, c] = 1
            if v == 0:
                out[P_EMPTY, r, c] = 1
            elif v == me + 1:
                out[P_MINE, r, c] = 1
            else:
                out[P_OPP, r, c] = 1
                k = (v - 1 - me) % n
                out[NUM_BASE_PLANES + SEAT_PLANES * (k - 1) + S_STONES, r, c] = 1
    for k in range(n):
        p = (me + k) % n
        alive = s[I_ELIM + p] < 0
        if k > 0 and not alive:
            continue
        unplaced = s[I_HEAD + p] < 0
        if k == 0:
            head_plane, legal_plane = P_MY_HEAD, P_MY_LEGAL
        else:
            base = NUM_BASE_PLANES + SEAT_PLANES * (k - 1)
            head_plane, legal_plane = base + S_HEAD, base + S_LEGAL
            for r in range(size):
                for c in range(size):
                    out[base + S_ALIVE, r, c] = 1
                    if unplaced:
                        out[base + S_UNPLACED, r, c] = 1
                        out[P_OPP_UNPLACED, r, c] = 1
        if k == 0 and unplaced:
            for r in range(size):
                for c in range(size):
                    out[P_MY_UNPLACED, r, c] = 1
        head = s[I_HEAD + p]
        if head >= 0:
            out[head_plane, head // MAX_SIZE, head % MAX_SIZE] = 1
            if k > 0:
                out[P_OPP_HEAD, head // MAX_SIZE, head % MAX_SIZE] = 1
        m = legal_moves(s, p, buf)
        for i in range(m):
            out[legal_plane, buf[i] // MAX_SIZE, buf[i] % MAX_SIZE] = 1
            if k > 0:
                out[P_OPP_LEGAL, buf[i] // MAX_SIZE, buf[i] % MAX_SIZE] = 1


@njit(cache=True)
def encode_batch(states, out):
    for i in range(states.shape[0]):
        encode(states[i], out[i])


@njit(cache=True)
def transform_state(s, perm):
    t = s.copy()
    for cell in range(N_CELLS):
        t[BOARD + perm[cell]] = s[BOARD + cell]
    for p in range(MAX_PLAYERS):
        if s[I_HEAD + p] >= 0:
            t[I_HEAD + p] = perm[s[I_HEAD + p]]
    return t


@njit(cache=True)
def transform_batch(states, pis, perms, sym):
    # states[i] と pis[i] (セル番号ごとの確率) を対称変換 sym[i] で変換した新しい配列を返す
    out_s = np.empty_like(states)
    out_p = np.zeros_like(pis)
    for i in range(states.shape[0]):
        perm = perms[sym[i]]
        out_s[i] = transform_state(states[i], perm)
        for cell in range(N_CELLS):
            out_p[i, perm[cell]] = pis[i, cell]
    return out_s, out_p


@njit(cache=True)
def transform_cells(cells, perm):
    # セル番号ごとの値 [B, N_CELLS] (占有の学習目標など) を同じ変換 perm で動かす
    out = np.empty_like(cells)
    for i in range(cells.shape[0]):
        for cell in range(N_CELLS):
            out[i, perm[cell]] = cells[i, cell]
    return out


def relative_seats(s):
    """相対席 k → 絶対席 (人数ぶん)。席 0 は手番の席"""
    n, me = int(s[I_NP]), int(s[I_TURN])
    return [(me + k) % n for k in range(n)]
