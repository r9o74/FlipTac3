# αβ 探索 (negamax + 置換表) と完全解析
# - 深さ制限つき探索: 評価関数 (ボロノイ領域 + 合法手数) を使う基準ボット
# - 深さ無制限の探索: 勝敗を厳密に求めるソルバー (評価関数は呼ばれず、値は ±WIN のみ)
#
# 置換表のキーは石と駒位置から増分 XOR で作る。手番は石の数から決まるのでキーに含めない。
# 盤面サイズ 5 以下は 60 ビットに収まる正確なキー (衝突なし)、6 以上は Zobrist ハッシュ。

import numpy as np
from numba import njit

from fliptac.engine import BOARD, I_HEAD, I_SIZE, I_TURN, MAX_MOVES, MAX_SIZE, N_CELLS, count_moves, legal_moves

WIN = 30000
SOLVE_DEPTH = 1000
EXACT, LOWER, UPPER = 0, 1, 2
NO_HEAD = N_CELLS  # head_z の「未設置」の添字
EXACT_KEY_MAX_SIZE = 5
_EMPTY_KEY = np.uint64(0xFFFFFFFFFFFFFFFF)
_HASH_MUL = np.uint64(0x9E3779B97F4A7C15)

# stats の添字
S_NODES, S_ROOT_MOVE, S_NODE_LIMIT, S_ABORTED, S_TT_SHIFT = 0, 1, 2, 3, 4


def make_keys(size, seed=0):
    # stone_z[p, cell], head_z[p, cell または NO_HEAD] を返す
    stone_z = np.zeros((2, N_CELLS), dtype=np.uint64)
    head_z = np.zeros((2, N_CELLS + 1), dtype=np.uint64)
    if size <= EXACT_KEY_MAX_SIZE:
        # [X の石 25bit][O の石 25bit][X の駒 5bit][O の駒 5bit]。未設置は 31
        for p in range(2):
            for r in range(size):
                for c in range(size):
                    i = r * size + c
                    stone_z[p, r * MAX_SIZE + c] = np.uint64(1) << np.uint64(25 * p + i)
                    head_z[p, r * MAX_SIZE + c] = np.uint64(i) << np.uint64(50 + 5 * p)
            head_z[p, NO_HEAD] = np.uint64(31) << np.uint64(50 + 5 * p)
    else:
        rng = np.random.default_rng(seed)
        stone_z[:] = rng.integers(0, 2**63, size=stone_z.shape, dtype=np.uint64) * np.uint64(2) + np.uint64(1)
        head_z[:] = rng.integers(0, 2**63, size=head_z.shape, dtype=np.uint64) * np.uint64(2)
    return stone_z, head_z


@njit(cache=True)
def _head_index(head):
    return head if head >= 0 else NO_HEAD


@njit(cache=True)
def key_of(s, stone_z, head_z):
    size = s[I_SIZE]
    k = np.uint64(0)
    for r in range(size):
        for c in range(size):
            v = s[BOARD + r * MAX_SIZE + c]
            if v != 0:
                k ^= stone_z[v - 1, r * MAX_SIZE + c]
    for p in range(2):
        k ^= head_z[p, _head_index(s[I_HEAD + p])]
    return k


@njit(cache=True)
def _bfs(s, p, dist, queue):
    # 空きマスを8近傍でたどった、プレイヤー p の駒からの距離 (ジャンプは無視)。未到達は 9999
    size = s[I_SIZE]
    dist[:] = 9999
    head = s[I_HEAD + p]
    qh = 0
    qt = 0
    if head >= 0:
        dist[head] = 0
        queue[qt] = head
        qt += 1
    else:
        for r in range(size):
            for c in range(size):
                if r == 0 or c == 0 or r == size - 1 or c == size - 1:
                    cell = r * MAX_SIZE + c
                    if s[BOARD + cell] == 0:
                        dist[cell] = 1
                        queue[qt] = cell
                        qt += 1
    while qh < qt:
        cell = queue[qh]
        qh += 1
        cr = cell // MAX_SIZE
        cc = cell % MAX_SIZE
        for dr in range(-1, 2):
            for dc in range(-1, 2):
                r = cr + dr
                c = cc + dc
                if r < 0 or c < 0 or r >= size or c >= size:
                    continue
                nxt = r * MAX_SIZE + c
                if s[BOARD + nxt] != 0 or dist[nxt] <= dist[cell] + 1:
                    continue
                dist[nxt] = dist[cell] + 1
                queue[qt] = nxt
                qt += 1


@njit(cache=True)
def evaluate(s, p):
    # 手番 p から見た評価値。先に到達できる空きマスの差 × 10 + 合法手数の差
    size = s[I_SIZE]
    d_me = np.empty(N_CELLS, dtype=np.int16)
    d_op = np.empty(N_CELLS, dtype=np.int16)
    queue = np.empty(N_CELLS, dtype=np.int16)
    _bfs(s, p, d_me, queue)
    _bfs(s, 1 - p, d_op, queue)
    area = 0
    for r in range(size):
        for c in range(size):
            cell = r * MAX_SIZE + c
            if s[BOARD + cell] == 0:
                if d_me[cell] < d_op[cell]:
                    area += 1
                elif d_op[cell] < d_me[cell]:
                    area -= 1
    return 10 * area + count_moves(s, p) - count_moves(s, 1 - p)


@njit(cache=True)
def _negamax(s, depth, alpha, beta, ply, key, stone_z, head_z, tt, stats):
    tt_key, tt_val, tt_flag, tt_depth, tt_move = tt
    stats[S_NODES] += 1
    if stats[S_NODES] > stats[S_NODE_LIMIT]:
        stats[S_ABORTED] = 1
        return 0

    p = s[I_TURN]
    q = 1 - p
    idx = (key * _HASH_MUL) >> np.uint64(stats[S_TT_SHIFT])
    hash_move = -1
    if tt_key[idx] == key:
        hash_move = tt_move[idx]
        if tt_depth[idx] >= depth and ply > 0:
            v = tt_val[idx]
            f = tt_flag[idx]
            if f == EXACT or (f == LOWER and v >= beta) or (f == UPPER and v <= alpha):
                return v

    moves = np.empty(MAX_MOVES, dtype=np.int16)
    n = legal_moves(s, p, moves)
    if n == 0:
        return -WIN
    if depth == 0:
        return evaluate(s, p)

    # 手の並べ替え: 置換表の手 → 相手の合法手が少なくなる手。相手が詰む手があれば即勝ち
    order = np.empty(n, dtype=np.int64)
    old_head = s[I_HEAD + p]
    for i in range(n):
        m = moves[i]
        s[BOARD + m] = p + 1
        s[I_HEAD + p] = m
        order[i] = count_moves(s, q)
        s[BOARD + m] = 0
        s[I_HEAD + p] = old_head
        if order[i] == 0:
            if ply == 0:
                stats[S_ROOT_MOVE] = m
            _tt_store(tt, idx, key, WIN, EXACT, SOLVE_DEPTH, m)
            return WIN
        if m == hash_move:
            order[i] = -1
    for i in range(1, n):
        j = i
        while j > 0 and order[j] < order[j - 1]:
            order[j], order[j - 1] = order[j - 1], order[j]
            moves[j], moves[j - 1] = moves[j - 1], moves[j]
            j -= 1

    alpha0 = alpha
    best = -WIN - 1
    best_move = moves[0]
    key_base = key ^ head_z[p, _head_index(old_head)]
    for i in range(n):
        m = moves[i]
        s[BOARD + m] = p + 1
        s[I_HEAD + p] = m
        s[I_TURN] = q
        v = -_negamax(s, depth - 1, -beta, -alpha, ply + 1,
                      key_base ^ stone_z[p, m] ^ head_z[p, m], stone_z, head_z, tt, stats)
        s[BOARD + m] = 0
        s[I_HEAD + p] = old_head
        s[I_TURN] = p
        if stats[S_ABORTED]:
            return 0
        if v > best:
            best = v
            best_move = m
        if v > alpha:
            alpha = v
        if alpha >= beta:
            break

    if best <= alpha0:
        flag = UPPER
    elif best >= beta:
        flag = LOWER
    else:
        flag = EXACT
    # ±WIN は深さによらず確定した値
    _tt_store(tt, idx, key, best, flag, SOLVE_DEPTH if abs(best) == WIN else depth, best_move)
    if ply == 0:
        stats[S_ROOT_MOVE] = best_move
    return best


@njit(cache=True)
def _tt_store(tt, idx, key, val, flag, depth, move):
    tt_key, tt_val, tt_flag, tt_depth, tt_move = tt
    tt_key[idx] = key
    tt_val[idx] = val
    tt_flag[idx] = flag
    tt_depth[idx] = depth
    tt_move[idx] = move


class Searcher:
    """1つの盤面サイズ専用の探索器。置換表は手をまたいで再利用する。"""

    def __init__(self, size, tt_bits=24, seed=0):
        self.size = size
        self.stone_z, self.head_z = make_keys(size, seed)
        n = 1 << tt_bits
        self.tt = (
            np.full(n, _EMPTY_KEY, dtype=np.uint64),
            np.zeros(n, dtype=np.int16),
            np.zeros(n, dtype=np.int8),
            np.full(n, -1, dtype=np.int16),
            np.full(n, -1, dtype=np.int16),
        )
        self.stats = np.zeros(5, dtype=np.int64)
        self.tt_shift = 64 - tt_bits
        self.nodes = 0

    def search(self, s, depth, node_limit=2**62):
        """(評価値, 最善手, 打ち切られたか) を返す。値は手番から見たもの。"""
        assert s[I_SIZE] == self.size
        self.stats[:] = 0
        self.stats[S_ROOT_MOVE] = -1
        self.stats[S_NODE_LIMIT] = node_limit
        self.stats[S_TT_SHIFT] = self.tt_shift
        key = np.uint64(key_of(s, self.stone_z, self.head_z))
        v = _negamax(s.copy(), depth, -WIN - 1, WIN + 1, 0, key, self.stone_z, self.head_z, self.tt, self.stats)
        self.nodes += int(self.stats[S_NODES])
        return int(v), int(self.stats[S_ROOT_MOVE]), bool(self.stats[S_ABORTED])

    def solve(self, s):
        """手番のプレイヤーが勝てるか (True/False) と、その最善手を返す。"""
        v, move, _ = self.search(s, SOLVE_DEPTH)
        return v == WIN, move
