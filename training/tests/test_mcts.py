import numpy as np

from fliptac.engine import I_TURN, I_WINNER, MAX_MOVES, apply_move, legal_moves, new_state
from fliptac.mcts import BatchedMCTS, choose_move
from fliptac.selfplay import SelfPlayConfig, self_play


def uniform(feat):
    n, _, h, w = feat.shape
    return np.zeros((n, h * w), dtype=np.float32), np.zeros(n, dtype=np.float32)


def positions_with_immediate_win(size, n, rng):
    # 一手で相手を詰ませる手と、そうでない手の両方がある局面
    buf = np.empty(MAX_MOVES, dtype=np.int16)
    found = []
    while len(found) < n:
        s = new_state(size)
        while s[I_WINNER] < 0:
            k = legal_moves(s, s[I_TURN], buf)
            wins = {int(m) for m in buf[:k] if apply_move(s, m)[I_WINNER] >= 0}
            if wins and len(wins) < k:
                found.append((s.copy(), wins))
                break
            s = apply_move(s, buf[rng.integers(k)])
    return found


def test_finds_immediate_win_with_uniform_evaluator():
    cases = positions_with_immediate_win(5, 32, np.random.default_rng(0))
    mcts = BatchedMCTS(len(cases), 64, max_size=5)
    mcts.search(np.stack([s for s, _ in cases]), np.ones(len(cases), dtype=np.bool_), uniform, 5)
    for g, (_, wins) in enumerate(cases):
        moves, visits, priors = mcts.root_moves(g)
        assert visits.sum() == 64
        assert choose_move(moves, visits, priors, 0, None) in wins
        assert mcts.root_value(g) > 0.5


def test_inactive_games_are_skipped():
    cases = positions_with_immediate_win(5, 4, np.random.default_rng(1))
    active = np.array([True, False, True, False])
    mcts = BatchedMCTS(4, 16, max_size=5)
    mcts.search(np.stack([s for s, _ in cases]), active, uniform, 5)
    assert [int(mcts.root_moves(g)[1].sum()) for g in range(4)] == [16, 0, 16, 0]


def test_self_play_records():
    cfg = SelfPlayConfig(size=5, n_parallel=8, sims=16)
    records = self_play(uniform, cfg, 12, np.random.default_rng(0))
    assert len(records) == 12
    for rec in records:
        # 手番は交互、結果は勝者の手番で +1、各局面の訪問分布の合計は 1
        assert np.all(rec.states[1:, I_TURN] != rec.states[:-1, I_TURN])
        assert np.all((rec.zs == 1) == (rec.states[:, I_TURN] == rec.winner))
        assert np.allclose(rec.pis.sum(1), 1)
        # 最後の局面の手番が勝者 (最後に打って相手を詰ませた)
        assert rec.states[-1, I_TURN] == rec.winner
        assert np.all(rec.vmask == 1)


def test_random_moves_mask_value_targets():
    cfg = SelfPlayConfig(size=5, n_parallel=8, sims=8, random_move_prob=0.2)
    records = self_play(uniform, cfg, 16, np.random.default_rng(1))
    masked = 0
    for rec in records:
        # マスクは「先頭から最後のランダムな手まで 0、以降 1」の形
        ones = np.flatnonzero(rec.vmask == 1)
        if len(ones):
            assert np.all(rec.vmask[ones[0]:] == 1)
        masked += (rec.vmask == 0).sum()
    assert masked > 0
