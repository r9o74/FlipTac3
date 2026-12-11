# 自己対戦によるデータ生成とリプレイバッファ

from dataclasses import dataclass

import numpy as np
import torch
from numba import njit

from fliptac.engine import I_TURN, I_WINNER, N_CELLS, STATE_LEN, apply_move, new_state
from fliptac.mcts import BatchedMCTS, choose_move


@njit(cache=True)
def seed_numba(seed):
    np.random.seed(seed)


class TorchEvaluator:
    """MCTS から呼ばれる評価関数。numpy の入力を受け取り、numpy の (ロジット, 価値) を返す。"""

    def __init__(self, model, device):
        self.model = model
        self.device = device

    def __call__(self, feat):
        with torch.inference_mode():
            logits, values = self.model(torch.from_numpy(feat).to(self.device))
        return logits.float().cpu().numpy(), values.float().cpu().numpy()


@dataclass
class SelfPlayConfig:
    size: int = 5
    n_parallel: int = 256      # 同時に進める対局数 (NN のバッチサイズ)
    sims: int = 128
    c_puct: float = 1.5
    fpu_reduction: float = 0.2
    noise_alpha: float = 10.0  # ディリクレノイズの α の合計 (1手あたり α = noise_alpha / 合法手数)
    noise_eps: float = 0.25
    temp_plies: int = 6        # この手数までは訪問回数に比例して手を選ぶ (以降は最多訪問)
    random_move_prob: float = 0.0  # 各手でこの確率で一様ランダムな合法手を打つ (ミスの後の局面を学習させる)


@dataclass
class GameRecord:
    states: np.ndarray   # [T, STATE_LEN] int16  各手番の局面
    pis: np.ndarray      # [T, N_CELLS] float32  MCTS の訪問分布
    zs: np.ndarray       # [T] float32           その局面の手番から見た最終結果 (+1 / -1)
    vmask: np.ndarray    # [T] float32           価値の学習に使うか (最後のランダムな手より前の局面は 0)
    winner: int


def self_play(evaluator, cfg, n_games, rng):
    g_count = min(cfg.n_parallel, n_games)
    mcts = BatchedMCTS(g_count, cfg.sims, cfg.c_puct, cfg.fpu_reduction, max_size=cfg.size)
    states = np.stack([new_state(cfg.size) for _ in range(g_count)])
    active = np.ones(g_count, dtype=np.bool_)
    history = [[] for _ in range(g_count)]
    started = g_count
    records = []
    while active.any():
        mcts.search(states, active, evaluator, cfg.size, cfg.noise_alpha, cfg.noise_eps)
        for g in np.flatnonzero(active):
            moves, visits, priors = mcts.root_moves(g)
            temperature = 1.0 if len(history[g]) < cfg.temp_plies else 0
            randomized = rng.random() < cfg.random_move_prob
            history[g].append((states[g].copy(), mcts.visit_policy(g), randomized))
            if randomized:
                move = int(moves[rng.integers(len(moves))])
            else:
                move = choose_move(moves, visits, priors, temperature, rng)
            states[g] = apply_move(states[g], move)
            winner = int(states[g][I_WINNER])
            if winner < 0:
                continue
            records.append(make_record(history[g], winner))
            history[g] = []
            if started < n_games:
                states[g] = new_state(cfg.size)
                started += 1
            else:
                active[g] = False
    return records


def make_record(history, winner):
    states = np.stack([s for s, _, _ in history])
    pis = np.stack([p for _, p, _ in history])
    zs = np.where(states[:, I_TURN] == winner, 1.0, -1.0).astype(np.float32)
    # ランダムな手を打った局面とそれより前の局面は、結果がその手で歪むので価値の学習に使わない
    randomized = [i for i, (_, _, r) in enumerate(history) if r]
    vmask = np.ones(len(history), dtype=np.float32)
    if randomized:
        vmask[:randomized[-1] + 1] = 0
    return GameRecord(states, pis, zs, vmask, winner)


class ReplayBuffer:
    """直近 capacity 局面を保持するリングバッファ。"""

    def __init__(self, capacity):
        self.capacity = capacity
        self.states = np.zeros((capacity, STATE_LEN), dtype=np.int16)
        self.pis = np.zeros((capacity, N_CELLS), dtype=np.float32)
        self.zs = np.zeros(capacity, dtype=np.float32)
        self.vmask = np.zeros(capacity, dtype=np.float32)
        self.size = 0
        self.pos = 0

    def add(self, record):
        for i in range(len(record.zs)):
            self.states[self.pos] = record.states[i]
            self.pis[self.pos] = record.pis[i]
            self.zs[self.pos] = record.zs[i]
            self.vmask[self.pos] = record.vmask[i]
            self.pos = (self.pos + 1) % self.capacity
            self.size = min(self.size + 1, self.capacity)

    def sample(self, batch_size, rng):
        idx = rng.integers(self.size, size=batch_size)
        return self.states[idx], self.pis[idx], self.zs[idx], self.vmask[idx]

    def state_dict(self):
        n = self.size
        return {'states': self.states[:n].copy(), 'pis': self.pis[:n].copy(), 'zs': self.zs[:n].copy(),
                'vmask': self.vmask[:n].copy(), 'pos': self.pos}

    def load_state_dict(self, d):
        n = len(d['zs'])
        self.states[:n], self.pis[:n], self.zs[:n] = d['states'], d['pis'], d['zs']
        self.vmask[:n] = d['vmask'] if 'vmask' in d else 1
        self.size = n
        self.pos = d['pos'] % self.capacity
