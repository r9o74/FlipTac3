# 多人数戦の評価: 評価する打ち手 1 人 + 相手の打ち手 N−1 人の対局を、複数局同時に進める。
# 打ち手 (エージェント) は act(states, idx) で、局 idx それぞれの手番の人の手を返す。
# MCTS の打ち手は手番が来た局をまとめて探索するので、NN の評価がバッチになる。
# 全ての打ち手の初手 (外周) はランダム (アプリの CPU と同じ。MULTIPLAYER.md)。

from pathlib import Path

import numpy as np

from fliptac.engine import MAX_MOVES, MAX_SIZE
from fliptac.engine_mp import I_HEAD, I_TURN, I_WINNER, apply_move, is_valid, legal_moves, new_state
from fliptac.features_mp import NUM_PLANES, P_MY_LEGAL, encode_batch
from fliptac.mcts import choose_move
from fliptac.mcts_mp import BatchedMCTSMP

RUNS = Path(__file__).parent.parent / 'runs'
# ゼロショット (2 人用モデルの移植) に使うチェックポイント。
# 2 人用モデルは奇数サイズ (5・7・9) しかないので、偶数サイズ (6・8) は隣のサイズのモデルを基準にする
# (畳み込みなのでそのまま動く。評価の物差しとしてのみ使う)。
ZERO_SHOT = {5: RUNS / '5x5_b' / 'model_0060.pt', 7: RUNS / '7x7_a' / 'model_0130.pt',
             9: RUNS / '9x9_a' / 'model_0060.pt'}
ZERO_SHOT[6] = ZERO_SHOT[7]
ZERO_SHOT[8] = ZERO_SHOT[9]


class BotAgent:
    """bots_mp のボット (1 局面ずつ choose する) を包む"""

    def __init__(self, bot):
        self.bot = bot
        self.name = bot.name

    def act(self, states, idx):
        return [self.bot.choose(states[g]) for g in idx]


class PolicyAgent:
    """方策の最大の手 (探索なし)"""

    def __init__(self, evaluator, size, name='policy'):
        self.evaluator = evaluator
        self.size = size
        self.name = name

    def act(self, states, idx):
        feat = np.zeros((len(idx), NUM_PLANES, self.size, self.size), dtype=np.float32)
        encode_batch(states[idx], feat)
        logits, _ = self.evaluator(feat)
        logits = np.where(feat[:, P_MY_LEGAL].reshape(len(idx), -1) > 0, logits, -np.inf)
        best = logits.argmax(1)
        return [int((b // self.size) * MAX_SIZE + b % self.size) for b in best]


class MctsAgent:
    def __init__(self, evaluator, size, n_games, sims=128, c_puct=0.75, fpu_reduction=0.1, lam=0.1,
                 temperature=0.0, seed=0, name='mcts'):
        self.evaluator = evaluator
        self.size = size
        self.mcts = BatchedMCTSMP(n_games, sims, c_puct, fpu_reduction, lam, max_size=size)
        self.temperature = temperature
        self.rng = np.random.default_rng(seed)
        self.name = name

    def act(self, states, idx):
        active = np.zeros(len(states), dtype=np.bool_)
        active[idx] = True
        self.mcts.search(states, active, self.evaluator, self.size)
        out = []
        for g in idx:
            moves, visits, priors = self.mcts.root_moves(g)
            out.append(choose_move(moves, visits, priors, self.temperature, self.rng))
        return out


def play_matches(test, opp, size, n_players, n_games, rng):
    """test 1 人 + opp N−1 人で n_games 局。test の席は局 g で g % n_players。
    test と opp は n_games 局ぶんの容量を持つエージェント (MctsAgent は n_games 以上で作る)。"""
    states = np.stack([new_state(size, n_players) for _ in range(n_games)])
    test_seat = np.arange(n_games) % n_players
    active = np.ones(n_games, dtype=np.bool_)
    plies = np.zeros(n_games, dtype=np.int32)
    buf = np.empty(MAX_MOVES, dtype=np.int16)

    def advance(g, move):
        p = states[g][I_TURN]
        assert is_valid(states[g], p, move)
        states[g] = apply_move(states[g], move)
        plies[g] += 1
        if states[g][I_WINNER] >= 0:
            active[g] = False

    while active.any():
        # 初手は全員ランダム
        for g in np.flatnonzero(active):
            while active[g] and states[g][I_HEAD + states[g][I_TURN]] < 0:
                k = legal_moves(states[g], states[g][I_TURN], buf)
                advance(g, int(buf[rng.integers(k)]))
        live = np.flatnonzero(active)
        if len(live) == 0:
            break
        mine = states[live, I_TURN] == test_seat[live]
        for agent, idx in ((test, live[mine]), (opp, live[~mine])):
            if len(idx) > 0:
                for g, m in zip(idx, agent.act(states, idx)):
                    advance(g, int(m))

    winners = states[:, I_WINNER]
    wins_by_seat = [int(((winners == test_seat) & (test_seat == p)).sum()) for p in range(n_players)]
    return {'games': n_games, 'wins': int((winners == test_seat).sum()), 'wins_by_seat': wins_by_seat,
            'mean_plies': float(plies.mean())}
