# 複数局を同時に探索する MCTS (PUCT)
# 1回のシミュレーションを全局まとめて進める: 葉の選択 (numba) → 葉の局面をまとめて NN で評価 → 展開・逆伝播 (numba)
# 値はすべて「そのノードで手番のプレイヤー」から見たもの (+1 勝ち / -1 負け)。

import math

import numpy as np
from numba import njit

from fliptac.engine import I_SIZE, I_TURN, I_WINNER, MAX_MOVES, MAX_SIZE, N_CELLS, STATE_LEN, apply_move, legal_moves
from fliptac.features import NUM_PLANES, encode


@njit(cache=True)
def _select(active, node_state, node_count, node_expanded, node_value, node_n, node_nchild,
            child_move, child_prior, child_n, child_w, child_node,
            path_node, path_k, path_len, leaf, need_eval, feat, c_puct, fpu_reduction):
    for g in range(active.shape[0]):
        if not active[g]:
            need_eval[g] = False
            continue
        i = 0
        d = 0
        while True:
            if node_state[g, i, I_WINNER] >= 0:
                need_eval[g] = False
                break
            if not node_expanded[g, i]:
                need_eval[g] = True
                encode(node_state[g, i], feat[g])
                break
            # PUCT で子を選ぶ。未訪問の子の Q は親の評価値から fpu_reduction を引いた値
            sqrt_n = math.sqrt(max(node_n[g, i], 1))
            fpu = node_value[g, i] - fpu_reduction
            best_k = 0
            best_score = -1e30
            for k in range(node_nchild[g, i]):
                n = child_n[g, i, k]
                q = child_w[g, i, k] / n if n > 0 else fpu
                score = q + c_puct * child_prior[g, i, k] * sqrt_n / (1 + n)
                if score > best_score:
                    best_score = score
                    best_k = k
            path_node[g, d] = i
            path_k[g, d] = best_k
            d += 1
            c = child_node[g, i, best_k]
            if c < 0:
                c = node_count[g]
                node_count[g] += 1
                node_state[g, c] = apply_move(node_state[g, i], child_move[g, i, best_k])
                node_expanded[g, c] = False
                node_n[g, c] = 0
                node_nchild[g, c] = 0
                child_node[g, i, best_k] = c
            i = c
        path_len[g] = d
        leaf[g] = i


@njit(cache=True)
def _expand_backup(active, node_state, node_expanded, node_value, node_n, node_nchild,
                   child_move, child_prior, child_n, child_w, child_node,
                   path_node, path_k, path_len, leaf, need_eval, logits, values):
    buf = np.empty(MAX_MOVES, dtype=np.int16)
    for g in range(active.shape[0]):
        if not active[g]:
            continue
        i = leaf[g]
        if need_eval[g]:
            s = node_state[g, i]
            size = s[I_SIZE]
            n = legal_moves(s, s[I_TURN], buf)
            mx = -1e30
            for k in range(n):
                x = logits[g, (buf[k] // MAX_SIZE) * size + buf[k] % MAX_SIZE]
                if x > mx:
                    mx = x
            total = 0.0
            for k in range(n):
                p = math.exp(logits[g, (buf[k] // MAX_SIZE) * size + buf[k] % MAX_SIZE] - mx)
                child_move[g, i, k] = buf[k]
                child_prior[g, i, k] = p
                child_n[g, i, k] = 0
                child_w[g, i, k] = 0.0
                child_node[g, i, k] = -1
                total += p
            for k in range(n):
                child_prior[g, i, k] /= total
            node_nchild[g, i] = n
            node_expanded[g, i] = True
            v = values[g]
            node_value[g, i] = v
        else:
            v = -1.0  # 終局: 手番のプレイヤー (動けない側) の負け
        node_n[g, i] += 1
        for d in range(path_len[g] - 1, -1, -1):
            j = path_node[g, d]
            k = path_k[g, d]
            v = -v
            child_n[g, j, k] += 1
            child_w[g, j, k] += v
            node_n[g, j] += 1


@njit(cache=True)
def _add_root_noise(active, node_nchild, child_prior, alpha_total, eps):
    for g in range(active.shape[0]):
        n = node_nchild[g, 0]
        if not active[g] or n < 2:
            continue
        alpha = alpha_total / n
        noise = np.empty(n)
        for k in range(n):
            noise[k] = np.random.gamma(alpha, 1.0)
        total = noise.sum()
        for k in range(n):
            child_prior[g, 0, k] = (1 - eps) * child_prior[g, 0, k] + eps * noise[k] / total


class BatchedMCTS:
    """n_games 局ぶんの探索木を持ち、それぞれの根から sims 回のシミュレーションを行う。"""

    def __init__(self, n_games, sims, c_puct=1.5, fpu_reduction=0.2, max_size=MAX_SIZE):
        self.n_games = n_games
        self.sims = sims
        self.c_puct = c_puct
        self.fpu_reduction = fpu_reduction
        g, m, k = n_games, sims + 2, max(12, 4 * max_size - 4)
        self.max_size = max_size
        self.node_state = np.zeros((g, m, STATE_LEN), dtype=np.int16)
        self.node_count = np.zeros(g, dtype=np.int32)
        self.node_expanded = np.zeros((g, m), dtype=np.bool_)
        self.node_value = np.zeros((g, m), dtype=np.float32)
        self.node_n = np.zeros((g, m), dtype=np.int32)
        self.node_nchild = np.zeros((g, m), dtype=np.int16)
        self.child_move = np.zeros((g, m, k), dtype=np.int16)
        self.child_prior = np.zeros((g, m, k), dtype=np.float32)
        self.child_n = np.zeros((g, m, k), dtype=np.int32)
        self.child_w = np.zeros((g, m, k), dtype=np.float32)
        self.child_node = np.zeros((g, m, k), dtype=np.int32)
        depth = max_size * max_size + 2
        self.path_node = np.zeros((g, depth), dtype=np.int32)
        self.path_k = np.zeros((g, depth), dtype=np.int16)
        self.path_len = np.zeros(g, dtype=np.int32)
        self.leaf = np.zeros(g, dtype=np.int32)
        self.need_eval = np.zeros(g, dtype=np.bool_)

    def search(self, roots, active, evaluator, size, noise_alpha=0.0, noise_eps=0.25):
        """roots[g] (STATE_LEN) から探索する。active[g] が False の局は飛ばす。
        evaluator(feat [B, NUM_PLANES, size, size]) → (logits [B, size*size], values [B])。
        結果は root_visits() / root_moves() で取り出す。"""
        assert size <= self.max_size
        self.node_state[:, 0] = roots
        self.node_count[:] = 1
        self.node_expanded[:, 0] = False
        self.node_n[:, 0] = 0
        self.node_nchild[:, 0] = 0
        feat = np.zeros((self.n_games, NUM_PLANES, size, size), dtype=np.float32)
        logits = np.zeros((self.n_games, size * size), dtype=np.float32)
        values = np.zeros(self.n_games, dtype=np.float32)
        # 1回目は根の展開。その後 sims 回のシミュレーションで根の子の訪問回数の合計が sims になる
        for sim in range(self.sims + 1):
            _select(active, self.node_state, self.node_count, self.node_expanded, self.node_value, self.node_n,
                    self.node_nchild, self.child_move, self.child_prior, self.child_n, self.child_w,
                    self.child_node, self.path_node, self.path_k, self.path_len, self.leaf, self.need_eval,
                    feat, self.c_puct, self.fpu_reduction)
            idx = np.flatnonzero(self.need_eval)
            if len(idx) > 0:
                lg, vl = evaluator(feat[idx])
                logits[idx] = lg
                values[idx] = vl
            _expand_backup(active, self.node_state, self.node_expanded, self.node_value, self.node_n,
                           self.node_nchild, self.child_move, self.child_prior, self.child_n, self.child_w,
                           self.child_node, self.path_node, self.path_k, self.path_len, self.leaf,
                           self.need_eval, logits, values)
            if sim == 0 and noise_alpha > 0:
                _add_root_noise(active, self.node_nchild, self.child_prior, noise_alpha, noise_eps)

    def root_moves(self, g):
        n = self.node_nchild[g, 0]
        return self.child_move[g, 0, :n], self.child_n[g, 0, :n], self.child_prior[g, 0, :n]

    def root_value(self, g):
        # 根の手番から見た平均評価値
        n = self.node_nchild[g, 0]
        visits = self.child_n[g, 0, :n].sum()
        return float(self.child_w[g, 0, :n].sum() / visits) if visits > 0 else float(self.node_value[g, 0])

    def visit_policy(self, g):
        """根の子の訪問回数を確率にしたもの (セル番号ごと、長さ N_CELLS)。"""
        moves, visits, _ = self.root_moves(g)
        pi = np.zeros(N_CELLS, dtype=np.float32)
        pi[moves] = visits / max(visits.sum(), 1)
        return pi


def choose_move(moves, visits, priors, temperature, rng):
    """訪問回数から手を選ぶ。temperature=0 なら最多訪問 (同数なら事前確率の高い方)。"""
    if temperature == 0:
        order = np.lexsort((-priors, -visits))
        return int(moves[order[0]])
    w = visits.astype(np.float64) ** (1.0 / temperature)
    if w.sum() == 0:
        w = np.ones_like(w)
    return int(moves[rng.choice(len(moves), p=w / w.sum())])
