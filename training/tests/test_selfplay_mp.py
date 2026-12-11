import numpy as np

from fliptac.engine_mp import BOARD, I_NP, I_TURN, I_WINNER, MAX_PLAYERS, apply_move, placements
from fliptac.selfplay_mp import ReplayBufferMP, SelfPlayConfigMP, relative_targets, self_play
from tests.test_mcts_mp import uniform


def test_self_play_records():
    cfg = SelfPlayConfigMP(size=5, n_parallel=8, sims=16, random_game_frac=0.5, random_move_prob=0.3)
    records = self_play(uniform, cfg, 24, np.random.default_rng(0))
    assert len(records) == 24
    assert {r.n_players for r in records} == {3, 4, 5}
    masked = 0
    for rec in records:
        n = rec.n_players
        assert np.all(rec.states[:, I_NP] == n)
        assert np.allclose(rec.pis.sum(1), 1)
        # 記録の局面を順に再生すると最終盤面になる
        for i in range(len(rec.states) - 1):
            moved = np.flatnonzero((rec.states[i + 1, BOARD:] != rec.states[i, BOARD:]))
            assert len(moved) == 1
            assert np.array_equal(apply_move(rec.states[i], moved[0]), rec.states[i + 1])
        last = rec.states[-1]
        moved = np.flatnonzero(rec.final_board != last[BOARD:])
        final = apply_move(last, moved[0])
        assert final[I_WINNER] == rec.winner
        assert np.allclose(rec.placements[:n], placements(final))
        assert rec.placements[rec.winner] == 1
        masked += (rec.vmask == 0).any()
    assert masked > 0


def test_relative_targets():
    # 4 人戦、手番 2。勝者 0 → 相対席 2。席 1 の石 → 相対席 3
    s = np.zeros((1, BOARD + 256), dtype=np.int16)
    s[0, I_NP] = 4
    s[0, I_TURN] = 2
    place = np.array([[1.0, 0.0, 0.5, 0.25, 0.0]], dtype=np.float32)
    board = np.zeros((1, 256), dtype=np.int8)
    board[0, 0] = 2   # 席 1
    board[0, 1] = 3   # 席 2 (自分)
    win_t, place_t, mask, own_t = relative_targets(s, np.array([0], dtype=np.int8), place, board)
    assert win_t[0] == 2
    assert np.allclose(place_t[0], [0.5, 0.25, 1.0, 0.0, 0.0])
    assert np.array_equal(mask[0], [1, 1, 1, 1, 0])
    assert own_t[0, 0] == 3 and own_t[0, 1] == 0 and own_t[0, 2] == MAX_PLAYERS


def test_replay_buffer_wraps_and_round_trips():
    cfg = SelfPlayConfigMP(size=5, n_parallel=4, sims=8)
    records = self_play(uniform, cfg, 8, np.random.default_rng(1))
    buf = ReplayBufferMP(100)
    for r in records:
        buf.add(r)
    assert buf.size == 100
    b2 = ReplayBufferMP(100)
    b2.load_state_dict(buf.state_dict())
    for f in ReplayBufferMP.FIELDS:
        assert np.array_equal(getattr(b2, f), getattr(buf, f))
    batch = buf.sample(16, np.random.default_rng(0))
    assert batch['states'].shape == (16, buf.states.shape[1])
