# FlipTac ゲームエンジン (numba / 2〜5 人対戦)
# ルールは js/rules.js が唯一の正。挙動は tests/test_engine_mp.py のテストベクトルで一致を保証する。
# 2 人用の engine.py とは状態の並びが違う (2 人用のコードは変更しない方針。MULTIPLAYER.md)。
#
# 状態は int16 の1次元配列1本:
#   s[I_SIZE]        盤面サイズ (3〜MAX_SIZE)
#   s[I_NP]          人数 (2〜MAX_PLAYERS)。席 p のマークは rules.js の MARKS[p] (X, O, Δ, #, &)
#   s[I_TURN]        手番の席 (終局後は rules.js と同じく、最後に脱落した席を指す)
#   s[I_WINNER]      勝者の席 (-1 = 対局中)
#   s[I_PLY]         これまでの着手数
#   s[I_HEAD + p]    席 p の直前の一手 (セル番号。未設置は -1)
#   s[I_ELIM + p]    席 p が脱落した時点の着手数 (生存中は -1)。同じ手で脱落した人は同じ値になる
#   s[BOARD + cell]  0 = 空, p + 1 = 席 p の石
# セル番号は r * MAX_SIZE + c (engine.py と同じ)。

import numpy as np
from numba import njit

from fliptac.engine import MAX_MOVES, MAX_SIZE, N_CELLS, _DC, _DR

MAX_PLAYERS = 5

I_SIZE = 0
I_NP = 1
I_TURN = 2
I_WINNER = 3
I_PLY = 4
I_HEAD = 5
I_ELIM = I_HEAD + MAX_PLAYERS
BOARD = I_ELIM + MAX_PLAYERS
STATE_LEN = BOARD + N_CELLS


@njit(cache=True)
def new_state(size, n_players):
    s = np.zeros(STATE_LEN, dtype=np.int16)
    s[I_SIZE] = size
    s[I_NP] = n_players
    s[I_WINNER] = -1
    for p in range(MAX_PLAYERS):
        s[I_HEAD + p] = -1
        s[I_ELIM + p] = -1
    return s


@njit(cache=True)
def is_alive(s, p):
    return p < s[I_NP] and s[I_ELIM + p] < 0


@njit(cache=True)
def alive_count(s):
    n = 0
    for p in range(s[I_NP]):
        if s[I_ELIM + p] < 0:
            n += 1
    return n


@njit(cache=True)
def _scan(s, p, out):
    # 席 p の合法手を数える (手番かどうか・脱落済みかどうかは問わない)。out が空でなければセル番号を書き込む。
    size = s[I_SIZE]
    store = out.shape[0] > 0
    n = 0
    head = s[I_HEAD + p]
    if head < 0:
        # 初手: 空いている外周のみ
        for r in range(size):
            for c in range(size):
                if r == 0 or c == 0 or r == size - 1 or c == size - 1:
                    cell = r * MAX_SIZE + c
                    if s[BOARD + cell] == 0:
                        if store:
                            out[n] = cell
                        n += 1
        return n

    lr = head // MAX_SIZE
    lc = head % MAX_SIZE
    for k in range(12):
        r = lr + _DR[k]
        c = lc + _DC[k]
        if r < 0 or c < 0 or r >= size or c >= size:
            continue
        cell = r * MAX_SIZE + c
        if s[BOARD + cell] != 0:
            continue
        if k >= 8:
            # ジャンプ: 間のマスが自分以外のマーク (脱落した人の石を含む) であること
            mid = s[BOARD + (lr + _DR[k] // 2) * MAX_SIZE + lc + _DC[k] // 2]
            if mid == 0 or mid == p + 1:
                continue
        if store:
            out[n] = cell
        n += 1
    return n


@njit(cache=True)
def legal_moves(s, p, out):
    # out (長さ MAX_MOVES 以上) に席 p の合法手のセル番号を書き込み、その数を返す
    return _scan(s, p, out)


@njit(cache=True)
def count_moves(s, p):
    return _scan(s, p, np.empty(0, dtype=np.int16))


@njit(cache=True)
def is_valid(s, p, cell):
    buf = np.empty(MAX_MOVES, dtype=np.int16)
    n = _scan(s, p, buf)
    for i in range(n):
        if buf[i] == cell:
            return True
    return False


@njit(cache=True)
def apply_move(s, cell):
    # 手番の席が cell に着手した新しい状態を返す (合法性の検証は呼び出し側)。
    # 手番を進め、合法手の無い人を脱落させる。生存者が 1 人になれば終局 (rules.js の applyMove と同じ手順)。
    t = s.copy()
    p = t[I_TURN]
    np_ = t[I_NP]
    t[BOARD + cell] = p + 1
    t[I_HEAD + p] = cell
    t[I_PLY] += 1
    ply = t[I_PLY]
    turn = p
    while alive_count(t) > 1:
        turn = (turn + 1) % np_
        while t[I_ELIM + turn] >= 0:
            turn = (turn + 1) % np_
        if count_moves(t, turn) > 0:
            break
        t[I_ELIM + turn] = ply
    t[I_TURN] = turn
    if alive_count(t) <= 1:
        for q in range(np_):
            if t[I_ELIM + q] < 0:
                t[I_WINNER] = q
    return t


@njit(cache=True)
def random_playout(s, seed):
    # 終局までランダムに打ち、勝者を返す
    np.random.seed(seed)
    buf = np.empty(MAX_MOVES, dtype=np.int16)
    t = s
    while t[I_WINNER] < 0:
        n = legal_moves(t, t[I_TURN], buf)
        t = apply_move(t, buf[np.random.randint(n)])
    return t[I_WINNER]


def placements(s):
    """終局した状態から各席の順位スコア (0〜1) を返す。勝者 1、最初に脱落した人 0、その間は脱落の遅さで線形。
    同じ手で脱落した人は同じスコア (その人たちが占める順位の平均)。"""
    n = int(s[I_NP])
    elim = [int(s[I_ELIM + p]) for p in range(n)]
    big = 1 << 30
    key = [big if e < 0 else e for e in elim]   # 大きいほど長く生き残った
    out = np.zeros(n, dtype=np.float32)
    for p in range(n):
        worse = sum(k < key[p] for k in key)       # 自分より先に脱落した人数
        ties = sum(k == key[p] for k in key) - 1   # 自分と同時に脱落した人数
        out[p] = (worse + ties / 2) / (n - 1)
    return out


# ---------------------------------------------------------------
# Python 側の補助 (テスト・デバッグ用)
# ---------------------------------------------------------------

def cell_of(r, c):
    return r * MAX_SIZE + c


def rc_of(cell):
    return divmod(int(cell), MAX_SIZE)


def legal_list(s, p):
    buf = np.empty(MAX_MOVES, dtype=np.int16)
    n = legal_moves(s, p, buf)
    return sorted(rc_of(x) for x in buf[:n])


MARKS = 'XOΔ#&'


def board_str(s):
    size = int(s[I_SIZE])
    rows = []
    for r in range(size):
        rows.append(' '.join('.' if (v := s[BOARD + cell_of(r, c)]) == 0 else MARKS[v - 1] for c in range(size)))
    return '\n'.join(rows)
