# 対戦用のボット。choose(s) で手番のプレイヤーの手 (セル番号) を返す。
# Lv1〜Lv3 は js/ai.js の移植 (tests/test_bots.py で一致を確認)。

import math
import time
from pathlib import Path

import numpy as np

from fliptac.engine import BOARD, I_HEAD, I_SIZE, I_TURN, MAX_MOVES, MAX_SIZE, count_moves, legal_moves, rc_of
from fliptac.search import WIN, Searcher

MODELS_DIR = Path(__file__).parent.parent.parent / 'models'


def sorted_moves(s, p):
    # js の getValidMoves と同じ行優先の順
    buf = np.empty(MAX_MOVES, dtype=np.int16)
    n = legal_moves(s, p, buf)
    return sorted(int(x) for x in buf[:n])


def place(s, p, cell):
    # rules.js の placeMark 相当 (手番は進めない)
    t = s.copy()
    t[BOARD + cell] = p + 1
    t[I_HEAD + p] = cell
    return t


class Bot:
    name = 'bot'

    def __init__(self, seed=0, random_first=True):
        # random_first: 自分の初手 (外周) をランダムに選ぶ。js の CPU は全レベルでこうしている
        self.rng = np.random.default_rng(seed)
        self.random_first = random_first

    def choose(self, s):
        p = s[I_TURN]
        if self.random_first and s[I_HEAD + p] < 0:
            moves = sorted_moves(s, p)
            return moves[self.rng.integers(len(moves))]
        return self._choose(s, p)

    def _choose(self, s, p):
        raise NotImplementedError


class RandomBot(Bot):
    name = 'random'

    def _choose(self, s, p):
        moves = sorted_moves(s, p)
        return moves[self.rng.integers(len(moves))]


class Lv1Bot(Bot):
    name = 'lv1'

    def _choose(self, s, p):
        moves = sorted_moves(s, p)
        opp = 1 - p
        counts = [count_moves(place(s, p, m), opp) for m in moves]
        low = min(counts)
        best = [m for m, n in zip(moves, counts) if n == low]
        opp_head = s[I_HEAD + opp]
        if len(best) == 1 or opp_head < 0:
            return best[0]
        orr, occ = rc_of(opp_head)
        return min(best, key=lambda m: (orr - rc_of(m)[0]) ** 2 + (occ - rc_of(m)[1]) ** 2)


def board_values(size):
    # ai.js の boardValues の移植。js の Math.round は 0.5 を正の方向へ丸める
    center = (size - 1) / 2
    values = [[math.floor(10 * (center - math.hypot(r - center, c - center)) + 0.5)
               for c in range(size)] for r in range(size)]
    max_value = max(0, max(max(row) for row in values))
    return [[max(0, v + abs(max_value - 20)) for v in row] for row in values]


class Lv2Bot(Bot):
    name = 'lv2'

    def _choose(self, s, p):
        moves = sorted_moves(s, p)
        if len(moves) == 1:
            return moves[0]
        values = board_values(int(s[I_SIZE]))
        opp = 1 - p
        best, best_score = moves[0], -math.inf
        for m in moves:
            nxt = place(s, p, m)
            r, c = rc_of(m)
            score = values[r][c] * 3 - count_moves(nxt, opp) * 7 + count_moves(nxt, p) * 5
            if score > best_score:
                best, best_score = m, score
        return best


class Lv3Bot(Bot):
    """旧 DQN モデル (models/fliptac_model_{5,7}x{5,7}.onnx)。入力は ai.js の lv3 と同じ。"""
    name = 'lv3'

    def __init__(self, size, seed=0, random_first=True):
        super().__init__(seed, random_first)
        import onnxruntime as ort
        self.session = ort.InferenceSession(str(MODELS_DIR / f'fliptac_model_{size}x{size}.onnx'))

    def _choose(self, s, p):
        size = int(s[I_SIZE])
        board = s[BOARD:].reshape(MAX_SIZE, MAX_SIZE)[:size, :size]
        x = np.ones((1, 3, size, size), dtype=np.float32)
        x[0, 0] = board == p + 1
        x[0, 1] = board == 2 - p
        q = self.session.run(['output'], {'input': x})[0][0]
        moves = sorted_moves(s, p)
        best = moves[0]
        for m in moves:
            r, c = rc_of(m)
            br, bc = rc_of(best)
            if q[r * size + c] > q[br * size + bc]:
                best = m
        return best


class AlphaBetaBot(Bot):
    """反復深化 αβ。1手あたり time_limit 秒。勝敗が確定したらそこで止める。"""
    name = 'ab'

    def __init__(self, size, time_limit=0.1, seed=0, random_first=True, tt_bits=22):
        super().__init__(seed, random_first)
        self.time_limit = time_limit
        self.searcher = Searcher(size, tt_bits=tt_bits, seed=seed)
        self.name = f'ab{time_limit:g}s'
        self.last_depth = 0

    def _choose(self, s, p):
        start = time.perf_counter()
        rate = 1e6  # ノード/秒の初期見積もり。反復ごとに実測で更新する
        best = None
        for depth in range(1, 256):
            remaining = self.time_limit - (time.perf_counter() - start)
            if remaining <= 0 and best is not None:
                break
            nodes0 = self.searcher.nodes
            t0 = time.perf_counter()
            limit = max(1000, int(rate * remaining)) if best is not None else 2**62
            v, move, aborted = self.searcher.search(s, depth, node_limit=limit)
            if aborted:
                break
            best = move
            self.last_depth = depth
            dt = time.perf_counter() - t0
            if dt > 0.005:
                rate = (self.searcher.nodes - nodes0) / dt
            if abs(v) == WIN:
                break
        return best


class MctsBot(Bot):
    """学習済みネットワーク + MCTS。sims=0 なら方策の最大の手をそのまま打つ。"""

    def __init__(self, checkpoint, size, sims=128, seed=0, random_first=True, device='cpu'):
        super().__init__(seed, random_first)
        import torch
        from fliptac.mcts import BatchedMCTS
        from fliptac.model import Net
        from fliptac.selfplay import TorchEvaluator
        ckpt = torch.load(checkpoint, map_location=device, weights_only=False)
        model = Net(**ckpt['net_config']).to(device).eval()
        model.load_state_dict(ckpt['model'])
        self.evaluator = TorchEvaluator(model, device)
        self.size = size
        self.sims = sims
        self.mcts = BatchedMCTS(1, sims, max_size=size) if sims > 0 else None
        self.name = f'nn{sims}'

    def _choose(self, s, p):
        from fliptac.features import NUM_PLANES, P_MY_LEGAL, encode
        from fliptac.mcts import choose_move
        if self.mcts is None:
            feat = np.zeros((1, NUM_PLANES, self.size, self.size), dtype=np.float32)
            encode(s, feat[0])
            logits, _ = self.evaluator(feat)
            logits = np.where(feat[0, P_MY_LEGAL].ravel() > 0, logits[0], -np.inf)
            best = int(logits.argmax())
            return (best // self.size) * MAX_SIZE + best % self.size
        self.mcts.search(s[None], np.ones(1, dtype=np.bool_), self.evaluator, self.size)
        moves, visits, priors = self.mcts.root_moves(0)
        return choose_move(moves, visits, priors, 0, self.rng)


class SolverBot(Bot):
    """完全解析で勝ちの手を打つ (5×5 以下向け)。負けの局面では深さ制限探索の手を打つ。"""
    name = 'solver'

    def __init__(self, size, seed=0, random_first=False, tt_bits=24):
        super().__init__(seed, random_first)
        self.searcher = Searcher(size, tt_bits=tt_bits)

    def _choose(self, s, p):
        win, move = self.searcher.solve(s)
        if win:
            return move
        return self.searcher.search(s, 6)[1]
