# 多人数戦の自己対戦とリプレイバッファ (MULTIPLAYER.md「自己対戦」)
# - 対局ごとに人数を players から均等に選ぶ
# - 初手 (外周) は確率 random_first_prob でランダム (アプリの CPU と同じ)。残りは探索で選ぶ
# - ランダム手は対局の random_game_frac の割合にだけ入れる (各手 random_move_prob)。
#   その対局では最後のランダム手より前の局面を価値 (勝者・順位・占有) の学習に使わない

from dataclasses import dataclass

import numpy as np
from numba import njit

from fliptac.engine import N_CELLS
from fliptac.engine_mp import BOARD, I_HEAD, I_NP, I_TURN, I_WINNER, MAX_PLAYERS, STATE_LEN, apply_move, new_state, placements
from fliptac.mcts import choose_move
from fliptac.mcts_mp import BatchedMCTSMP


@njit(cache=True)
def seed_numba(seed):
    np.random.seed(seed)


@dataclass
class SelfPlayConfigMP:
    size: int = 5
    players: tuple = (3, 4, 5)
    n_parallel: int = 256
    sims: int = 128
    c_puct: float = 0.75
    fpu_reduction: float = 0.1
    lam: float = 0.1
    noise_alpha: float = 10.0
    noise_eps: float = 0.25
    temp_moves: int = 3           # 各人のこの手数目まで (初手を含む) は訪問回数に比例して選ぶ
    random_first_prob: float = 0.7
    random_game_frac: float = 0.3
    random_move_prob: float = 0.05


@dataclass
class GameRecordMP:
    states: np.ndarray       # [T, STATE_LEN] int16
    pis: np.ndarray          # [T, N_CELLS] float32  MCTS の訪問分布
    winner: int              # 勝者の絶対席
    placements: np.ndarray   # [MAX_PLAYERS] float32  絶対席ごとの順位スコア (人数外は 0)
    final_board: np.ndarray  # [N_CELLS] int8  最終盤面 (0 = 空、p + 1 = 席 p)
    vmask: np.ndarray        # [T] float32  価値の学習に使うか
    n_players: int


def self_play(evaluator, cfg, n_games, rng):
    g_count = min(cfg.n_parallel, n_games)
    mcts = BatchedMCTSMP(g_count, cfg.sims, cfg.c_puct, cfg.fpu_reduction, cfg.lam, max_size=cfg.size)

    def new_game():
        n = int(rng.choice(cfg.players))
        return new_state(cfg.size, n), rng.random() < cfg.random_game_frac

    states = np.zeros((g_count, STATE_LEN), dtype=np.int16)
    noisy = np.zeros(g_count, dtype=np.bool_)
    for g in range(g_count):
        states[g], noisy[g] = new_game()
    active = np.ones(g_count, dtype=np.bool_)
    history = [[] for _ in range(g_count)]
    own_moves = np.zeros((g_count, MAX_PLAYERS), dtype=np.int32)
    started = g_count
    records = []
    while active.any():
        mcts.search(states, active, evaluator, cfg.size, cfg.noise_alpha, cfg.noise_eps)
        for g in np.flatnonzero(active):
            s = states[g]
            p = int(s[I_TURN])
            moves, visits, priors = mcts.root_moves(g)
            first = s[I_HEAD + p] < 0
            randomized = False
            if first and rng.random() < cfg.random_first_prob:
                move = int(moves[rng.integers(len(moves))])
            elif not first and noisy[g] and rng.random() < cfg.random_move_prob:
                move = int(moves[rng.integers(len(moves))])
                randomized = True
            else:
                temperature = 1.0 if own_moves[g, p] < cfg.temp_moves else 0
                move = choose_move(moves, visits, priors, temperature, rng)
            history[g].append((s.copy(), mcts.visit_policy(g), randomized))
            own_moves[g, p] += 1
            states[g] = apply_move(s, move)
            if states[g][I_WINNER] < 0:
                continue
            records.append(make_record(history[g], states[g]))
            history[g] = []
            own_moves[g] = 0
            if started < n_games:
                states[g], noisy[g] = new_game()
                started += 1
            else:
                active[g] = False
    return records


def make_record(history, final):
    states = np.stack([s for s, _, _ in history])
    pis = np.stack([p for _, p, _ in history])
    n = int(final[I_NP])
    place = np.zeros(MAX_PLAYERS, dtype=np.float32)
    place[:n] = placements(final)
    vmask = np.ones(len(history), dtype=np.float32)
    randomized = [i for i, (_, _, r) in enumerate(history) if r]
    if randomized:
        vmask[:randomized[-1] + 1] = 0
    return GameRecordMP(states, pis, int(final[I_WINNER]), place, final[BOARD:].astype(np.int8), vmask, n)


class ReplayBufferMP:
    """直近 capacity 局面を保持するリングバッファ。目標は絶対席のまま持ち、取り出す時に相対席に直す。"""

    FIELDS = ('states', 'pis', 'winner', 'place', 'board', 'vmask')

    def __init__(self, capacity):
        self.capacity = capacity
        self.states = np.zeros((capacity, STATE_LEN), dtype=np.int16)
        self.pis = np.zeros((capacity, N_CELLS), dtype=np.float32)
        self.winner = np.zeros(capacity, dtype=np.int8)
        self.place = np.zeros((capacity, MAX_PLAYERS), dtype=np.float32)
        self.board = np.zeros((capacity, N_CELLS), dtype=np.int8)
        self.vmask = np.zeros(capacity, dtype=np.float32)
        self.size = 0
        self.pos = 0

    def add(self, rec):
        t = len(rec.vmask)
        idx = (self.pos + np.arange(t)) % self.capacity
        self.states[idx] = rec.states
        self.pis[idx] = rec.pis
        self.winner[idx] = rec.winner
        self.place[idx] = rec.placements
        self.board[idx] = rec.final_board
        self.vmask[idx] = rec.vmask
        self.pos = (self.pos + t) % self.capacity
        self.size = min(self.size + t, self.capacity)

    def sample(self, batch_size, rng):
        idx = rng.integers(self.size, size=batch_size)
        return {f: getattr(self, f)[idx] for f in self.FIELDS}

    def state_dict(self):
        n = self.size
        d = {f: getattr(self, f)[:n].copy() for f in self.FIELDS}
        d['pos'] = self.pos
        return d

    def load_state_dict(self, d):
        n = len(d['vmask'])
        for f in self.FIELDS:
            getattr(self, f)[:n] = d[f]
        self.size = n
        self.pos = int(d['pos']) % self.capacity


def relative_targets(states, winner, place, board):
    """絶対席の目標を、各局面の手番から見た相対席に直す。
    返り値: win_target [B] (相対席), place_target [B, 5], place_mask [B, 5] (人数内の席), own_target [B, N_CELLS]
    (占有のクラス: 相対席 0〜4、空き = MAX_PLAYERS)"""
    me = states[:, I_TURN].astype(np.int64)
    n = states[:, I_NP].astype(np.int64)
    win_t = (winner.astype(np.int64) - me) % n
    k = np.arange(MAX_PLAYERS)[None, :]
    abs_seat = (me[:, None] + k) % n[:, None]
    place_t = np.take_along_axis(place, abs_seat, axis=1)
    place_mask = (k < n[:, None]).astype(np.float32)
    b = board.astype(np.int64)
    own_t = np.where(b == 0, MAX_PLAYERS, (b - 1 - me[:, None]) % n[:, None])
    return win_t, place_t * place_mask, place_mask, own_t
