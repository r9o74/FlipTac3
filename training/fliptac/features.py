# ネットワーク入力 (手番のプレイヤー視点) と盤面の対称変換
# 入力は [NUM_PLANES, H, W] (H, W ≥ 盤面サイズ)。盤は左上 [0:size, 0:size] に置き、盤外は全て 0。

import numpy as np
from numba import njit

from fliptac.engine import BOARD, I_HEAD, I_SIZE, I_TURN, MAX_MOVES, MAX_SIZE, N_CELLS, legal_moves

P_MINE = 0          # 自分の石
P_OPP = 1           # 相手の石
P_MY_HEAD = 2       # 自分の駒位置
P_OPP_HEAD = 3      # 相手の駒位置
P_MY_LEGAL = 4      # 自分の合法手
P_OPP_LEGAL = 5     # 相手の合法手 (相手が今動けるとした場合)
P_EMPTY = 6         # 空きマス
P_ON_BOARD = 7      # 盤内マスク (ネットワークはこの平面をマスクとして使う)
P_MY_UNPLACED = 8   # 自分が未設置なら盤内全面 1
P_OPP_UNPLACED = 9  # 相手が未設置なら盤内全面 1
NUM_PLANES = 10

N_SYMMETRIES = 8


@njit(cache=True)
def encode(s, out):
    out[:] = 0
    size = s[I_SIZE]
    p = s[I_TURN]
    q = 1 - p
    my_unplaced = s[I_HEAD + p] < 0
    opp_unplaced = s[I_HEAD + q] < 0
    for r in range(size):
        for c in range(size):
            v = s[BOARD + r * MAX_SIZE + c]
            out[P_ON_BOARD, r, c] = 1
            if v == p + 1:
                out[P_MINE, r, c] = 1
            elif v == q + 1:
                out[P_OPP, r, c] = 1
            else:
                out[P_EMPTY, r, c] = 1
            if my_unplaced:
                out[P_MY_UNPLACED, r, c] = 1
            if opp_unplaced:
                out[P_OPP_UNPLACED, r, c] = 1
    buf = np.empty(MAX_MOVES, dtype=np.int16)
    for j in range(2):
        who = p if j == 0 else q
        head = s[I_HEAD + who]
        if head >= 0:
            out[P_MY_HEAD + j, head // MAX_SIZE, head % MAX_SIZE] = 1
        n = legal_moves(s, who, buf)
        for i in range(n):
            out[P_MY_LEGAL + j, buf[i] // MAX_SIZE, buf[i] % MAX_SIZE] = 1


@njit(cache=True)
def encode_batch(states, out):
    for i in range(states.shape[0]):
        encode(states[i], out[i])


def symmetry_perms(size):
    """perms[k, cell] = 対称変換 k で cell が移る先のセル番号 (盤外のセルはそのまま)。k=0 は恒等。"""
    perms = np.tile(np.arange(N_CELLS, dtype=np.int16), (N_SYMMETRIES, 1))
    n = size - 1
    for r in range(size):
        for c in range(size):
            images = [(r, c), (c, n - r), (n - r, n - c), (n - c, r),
                      (c, r), (r, n - c), (n - c, n - r), (n - r, c)]
            for k, (rr, cc) in enumerate(images):
                perms[k, r * MAX_SIZE + c] = rr * MAX_SIZE + cc
    return perms


@njit(cache=True)
def transform_state(s, perm):
    t = s.copy()
    for cell in range(N_CELLS):
        t[BOARD + perm[cell]] = s[BOARD + cell]
    for p in range(2):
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
def pi_to_grid(pis, size, out):
    # セル番号ごとの確率 [B, N_CELLS] → 盤面 [B, size * size] (ネットワークの方策出力と同じ並び)
    for i in range(pis.shape[0]):
        for r in range(size):
            for c in range(size):
                out[i, r * size + c] = pis[i, r * MAX_SIZE + c]
