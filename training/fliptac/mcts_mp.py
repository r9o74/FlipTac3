# 多人数戦の MCTS (maxⁿ 型 PUCT)。構造は mcts.py (2 人用) と同じで、複数局の探索を同時に進める。
# - 葉の評価は全席の効用のベクトル (効用 = P(勝ち) + λ × 順位スコア、0〜1+λ)。
# - 各ノードでは、その局面の手番の人が自分の効用の大きい子を選ぶ。
# - 辺 (child_w) には「親ノードの手番の人」の効用を足す。2 人用の v = -v が、ベクトルの成分の取り出しに変わる。
# 効用の幅が 2 人用 ([-1, 1]) の半分なので、c_puct と fpu_reduction は 2 人用の半分が同じ強さに相当する
# (2 人戦では c_puct・fpu を半分にすると 2 人用 MCTS と同じ探索になる。tests/test_mcts_mp.py)。

import math

import numpy as np
from numba import njit

from fliptac.engine import MAX_MOVES, MAX_SIZE, N_CELLS
from fliptac.engine_mp import (
    I_ELIM, I_NP, I_SIZE, I_TURN, I_WINNER, MAX_PLAYERS, STATE_LEN, apply_move, legal_moves,
)
from fliptac.features_mp import NUM_PLANES, encode


@njit(cache=True)
def terminal_utility(s, lam, out):
    # 終局した状態の各席の効用: 勝者 1 + λ × 順位スコア (engine_mp.placements と同じ定義)
    n = s[I_NP]
    big = 1 << 30
    for p in range(n):
        kp = big if s[I_ELIM + p] < 0 else s[I_ELIM + p]
        worse = 0
        ties = 0
        for q in range(n):
            kq = big if s[I_ELIM + q] < 0 else s[I_ELIM + q]
            if kq < kp:
                worse += 1
            elif kq == kp and q != p:
                ties += 1
        out[p] = lam * (worse + ties / 2) / (n - 1)
        if p == s[I_WINNER]:
            out[p] += 1.0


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
            # PUCT。未訪問の子の Q は、このノードの評価での手番の人の効用から fpu_reduction を引いた値
            mover = node_state[g, i, I_TURN]
            sqrt_n = math.sqrt(max(node_n[g, i], 1))
            fpu = node_value[g, i, mover] - fpu_reduction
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
                   path_node, path_k, path_len, leaf, need_eval, logits, utils, lam):
    buf = np.empty(MAX_MOVES, dtype=np.int16)
    v = np.zeros(MAX_PLAYERS, dtype=np.float64)   # 絶対席ごとの効用
    for g in range(active.shape[0]):
        if not active[g]:
            continue
        i = leaf[g]
        s = node_state[g, i]
        v[:] = 0
        if need_eval[g]:
            size = s[I_SIZE]
            mover = s[I_TURN]
            n_players = s[I_NP]
            n = legal_moves(s, mover, buf)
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
            # ネットワークの出力は手番から見た相対席。絶対席に直す
            for r in range(n_players):
                v[(mover + r) % n_players] = utils[g, r]
            for p in range(MAX_PLAYERS):
                node_value[g, i, p] = v[p]
        else:
            terminal_utility(s, lam, v)
        node_n[g, i] += 1
        for d in range(path_len[g] - 1, -1, -1):
            j = path_node[g, d]
            k = path_k[g, d]
            child_n[g, j, k] += 1
            child_w[g, j, k] += v[node_state[g, j, I_TURN]]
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


class BatchedMCTSMP:
    """n_games 局ぶんの探索木を持ち、それぞれの根から sims 回のシミュレーションを行う。
    c_puct・fpu_reduction の既定値は 2 人用 (1.5, 0.2) の半分 (効用の幅が半分のため)。"""

    def __init__(self, n_games, sims, c_puct=0.75, fpu_reduction=0.1, lam=0.1, max_size=MAX_SIZE):
        self.n_games = n_games
        self.sims = sims
        self.c_puct = c_puct
        self.fpu_reduction = fpu_reduction
        self.lam = lam
        g, m, k = n_games, sims + 2, max(12, 4 * max_size - 4)
        self.max_size = max_size
        self.node_state = np.zeros((g, m, STATE_LEN), dtype=np.int16)
        self.node_count = np.zeros(g, dtype=np.int32)
        self.node_expanded = np.zeros((g, m), dtype=np.bool_)
        self.node_value = np.zeros((g, m, MAX_PLAYERS), dtype=np.float32)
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
        evaluator(feat [B, NUM_PLANES, size, size]) → (logits [B, size*size], utils [B, MAX_PLAYERS] (相対席))。
        結果は root_moves() / visit_policy() で取り出す。"""
        assert size <= self.max_size
        self.node_state[:, 0] = roots
        self.node_count[:] = 1
        self.node_expanded[:, 0] = False
        self.node_n[:, 0] = 0
        self.node_nchild[:, 0] = 0
        feat = np.zeros((self.n_games, NUM_PLANES, size, size), dtype=np.float32)
        logits = np.zeros((self.n_games, size * size), dtype=np.float32)
        utils = np.zeros((self.n_games, MAX_PLAYERS), dtype=np.float32)
        for sim in range(self.sims + 1):
            _select(active, self.node_state, self.node_count, self.node_expanded, self.node_value, self.node_n,
                    self.node_nchild, self.child_move, self.child_prior, self.child_n, self.child_w,
                    self.child_node, self.path_node, self.path_k, self.path_len, self.leaf, self.need_eval,
                    feat, self.c_puct, self.fpu_reduction)
            idx = np.flatnonzero(self.need_eval)
            if len(idx) > 0:
                lg, ut = evaluator(feat[idx])
                logits[idx] = lg
                utils[idx] = ut
            _expand_backup(active, self.node_state, self.node_expanded, self.node_value, self.node_n,
                           self.node_nchild, self.child_move, self.child_prior, self.child_n, self.child_w,
                           self.child_node, self.path_node, self.path_k, self.path_len, self.leaf,
                           self.need_eval, logits, utils, self.lam)
            if sim == 0 and noise_alpha > 0:
                _add_root_noise(active, self.node_nchild, self.child_prior, noise_alpha, noise_eps)

    def root_moves(self, g):
        n = self.node_nchild[g, 0]
        return self.child_move[g, 0, :n], self.child_n[g, 0, :n], self.child_prior[g, 0, :n]

    def root_value(self, g):
        # 根の手番の人から見た平均効用
        n = self.node_nchild[g, 0]
        visits = self.child_n[g, 0, :n].sum()
        mover = self.node_state[g, 0, I_TURN]
        return float(self.child_w[g, 0, :n].sum() / visits) if visits > 0 else float(self.node_value[g, 0, mover])

    def visit_policy(self, g):
        """根の子の訪問回数を確率にしたもの (セル番号ごと、長さ N_CELLS)"""
        moves, visits, _ = self.root_moves(g)
        pi = np.zeros(N_CELLS, dtype=np.float32)
        pi[moves] = visits / max(visits.sum(), 1)
        return pi
