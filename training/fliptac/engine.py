# FlipTac ゲームエンジン (numba / 2人対戦専用)
# ルールは js/rules.js が唯一の正。挙動は tests/test_engine.py のテストベクトルで一致を保証する。
#
# 状態は int16 の1次元配列1本で表す (コピーが軽く、numba にそのまま渡せる)。
#   s[I_SIZE]        盤面サイズ (3〜MAX_SIZE)
#   s[I_TURN]        手番のプレイヤー (0 = X, 1 = O)
#   s[I_HEAD + p]    プレイヤー p の直前の一手 (セル番号。未設置は -1)
#   s[I_WINNER]      勝者 (-1 = 対局中)
#   s[BOARD + cell]  0 = 空, 1 = X, 2 = O
# セル番号は r * MAX_SIZE + c。盤面サイズによらず同じ番号付けになる。

import numpy as np
from numba import njit

MAX_SIZE = 16
N_CELLS = MAX_SIZE * MAX_SIZE

I_SIZE = 0
I_TURN = 1
I_HEAD = 2
I_WINNER = 4
BOARD = 5
STATE_LEN = BOARD + N_CELLS

# 外周が最大になる初手の合法手数 (4n - 4) を収められる長さ
MAX_MOVES = 4 * MAX_SIZE - 4

# 0〜7: 8近傍への通常移動、8〜11: 縦横2マスのジャンプ
_DR = np.array([-1, -1, -1, 0, 0, 1, 1, 1, -2, 2, 0, 0], dtype=np.int64)
_DC = np.array([-1, 0, 1, -1, 1, -1, 0, 1, 0, 0, -2, 2], dtype=np.int64)


@njit(cache=True)
def new_state(size):
    s = np.zeros(STATE_LEN, dtype=np.int16)
    s[I_SIZE] = size
    s[I_HEAD] = -1
    s[I_HEAD + 1] = -1
    s[I_WINNER] = -1
    return s


@njit(cache=True)
def _scan(s, p, out):
    # プレイヤー p の合法手を数える。out が空でなければセル番号を書き込む。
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
            # ジャンプ: 間のマスが自分以外のマークであること
            mid = s[BOARD + (lr + _DR[k] // 2) * MAX_SIZE + lc + _DC[k] // 2]
            if mid == 0 or mid == p + 1:
                continue
        if store:
            out[n] = cell
        n += 1
    return n


@njit(cache=True)
def legal_moves(s, p, out):
    # out (長さ MAX_MOVES 以上) に合法手のセル番号を書き込み、その数を返す
    return _scan(s, p, out)


@njit(cache=True)
def count_moves(s, p):
    # numba のグローバル配列は読み取り専用になるため、空の出力先はその場で作る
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
    # 手番のプレイヤーが cell に着手した新しい状態を返す (合法性の検証は呼び出し側)。
    # 次の手番に合法手が無ければ、着手したプレイヤーの勝ちで終局する (rules.js の applyMove と同じ)。
    t = s.copy()
    p = t[I_TURN]
    t[BOARD + cell] = p + 1
    t[I_HEAD + p] = cell
    q = 1 - p
    t[I_TURN] = q
    if count_moves(t, q) == 0:
        t[I_WINNER] = p
    return t


@njit(cache=True)
def random_playout(s, seed):
    # 終局までランダムに打ち、勝者を返す (ベンチマーク・MCTS のロールアウト用)
    np.random.seed(seed)
    buf = np.empty(MAX_MOVES, dtype=np.int16)
    t = s
    while t[I_WINNER] < 0:
        n = legal_moves(t, t[I_TURN], buf)
        t = apply_move(t, buf[np.random.randint(n)])
    return t[I_WINNER]


# ---------------------------------------------------------------
# Python 側の補助 (テスト・デバッグ用。速度は気にしない)
# ---------------------------------------------------------------

def cell_of(r, c):
    return r * MAX_SIZE + c


def rc_of(cell):
    return divmod(int(cell), MAX_SIZE)


def legal_list(s, p):
    buf = np.empty(MAX_MOVES, dtype=np.int16)
    n = legal_moves(s, p, buf)
    return sorted(rc_of(x) for x in buf[:n])


def board_str(s):
    size = int(s[I_SIZE])
    marks = '.XO'
    rows = []
    for r in range(size):
        rows.append(' '.join(marks[s[BOARD + cell_of(r, c)]] for c in range(size)))
    return '\n'.join(rows)
