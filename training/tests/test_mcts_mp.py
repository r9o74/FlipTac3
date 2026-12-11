from pathlib import Path

import numpy as np
import pytest
import torch

from fliptac import engine, mcts
from fliptac.engine import MAX_MOVES
from fliptac.engine_mp import I_TURN, I_WINNER, MAX_PLAYERS, apply_move, legal_moves, new_state, placements
from fliptac.mcts_mp import BatchedMCTSMP, terminal_utility
from fliptac.model import Net
from fliptac.model_mp import TorchEvaluatorMP, from_two_player
from fliptac.selfplay import TorchEvaluator
from tests.test_model_mp import to_two_player_state

CKPT_5X5 = Path(__file__).parent.parent / 'runs' / '5x5_b' / 'model_0060.pt'


def uniform(feat):
    n, _, h, w = feat.shape
    return np.zeros((n, h * w), dtype=np.float32), np.zeros((n, MAX_PLAYERS), dtype=np.float32)


def positions_with_immediate_win(size, n_players, n, rng):
    # 一手で他の全員を脱落させて勝つ手と、そうでない手の両方がある局面
    buf = np.empty(MAX_MOVES, dtype=np.int16)
    found = []
    while len(found) < n:
        s = new_state(size, n_players)
        while s[I_WINNER] < 0:
            k = legal_moves(s, s[I_TURN], buf)
            wins = {int(m) for m in buf[:k] if apply_move(s, m)[I_WINNER] == s[I_TURN]}
            if wins and len(wins) < k:
                found.append((s.copy(), wins))
                break
            s = apply_move(s, buf[rng.integers(k)])
    return found


def test_terminal_utility_matches_placements():
    rng = np.random.default_rng(0)
    for n in (2, 3, 4, 5):
        for _ in range(50):
            s = new_state(5, n)
            buf = np.empty(MAX_MOVES, dtype=np.int16)
            while s[I_WINNER] < 0:
                k = legal_moves(s, s[I_TURN], buf)
                s = apply_move(s, buf[rng.integers(k)])
            out = np.zeros(MAX_PLAYERS)
            terminal_utility(s, 0.1, out)
            expected = 0.1 * placements(s) + (np.arange(n) == s[I_WINNER])
            assert np.allclose(out[:n], expected)


@pytest.mark.parametrize('n_players', [3, 4, 5])
def test_finds_immediate_win_with_uniform_evaluator(n_players):
    cases = positions_with_immediate_win(5, n_players, 32, np.random.default_rng(n_players))
    m = BatchedMCTSMP(len(cases), 64, max_size=5)
    m.search(np.stack([s for s, _ in cases]), np.ones(len(cases), dtype=np.bool_), uniform, 5)
    for g, (_, wins) in enumerate(cases):
        moves, visits, priors = m.root_moves(g)
        assert visits.sum() == 64
        assert int(moves[np.argmax(visits)]) in wins
        assert m.root_value(g) > 0.5


def test_inactive_games_are_skipped():
    cases = positions_with_immediate_win(5, 3, 4, np.random.default_rng(1))
    active = np.array([True, False, True, False])
    m = BatchedMCTSMP(4, 16, max_size=5)
    m.search(np.stack([s for s, _ in cases]), active, uniform, 5)
    assert [int(m.root_moves(g)[1].sum()) for g in range(4)] == [16, 0, 16, 0]


@pytest.mark.skipif(not CKPT_5X5.exists(), reason='5×5 の 2 人用チェックポイントが無い')
def test_two_player_search_matches_two_player_mcts():
    # 2 人戦・λ=0 では、c_puct と fpu を半分にした多人数 MCTS が 2 人用 MCTS と同じ探索をする
    # (効用 = (2 人用の価値 + 1) / 2 なので PUCT のスコアが (2 人用のスコア + 1) / 2 になる)
    ckpt = torch.load(CKPT_5X5, map_location='cpu', weights_only=False)
    net2 = Net(**ckpt['net_config']).eval()
    net2.load_state_dict(ckpt['model'])
    netmp = from_two_player(ckpt['model'], ckpt['net_config']).eval()
    rng = np.random.default_rng(2)
    buf = np.empty(MAX_MOVES, dtype=np.int16)
    states = []
    while len(states) < 64:
        s = new_state(5, 2)
        for _ in range(rng.integers(2, 12)):
            k = legal_moves(s, s[I_TURN], buf)
            t = apply_move(s, buf[rng.integers(k)])
            if t[I_WINNER] >= 0:
                break
            s = t
        states.append(s)
    states = np.stack(states)
    sims = 200
    m2 = mcts.BatchedMCTS(len(states), sims, c_puct=1.5, fpu_reduction=0.2, max_size=5)
    m2.search(np.stack([to_two_player_state(s) for s in states]), np.ones(len(states), dtype=np.bool_),
              TorchEvaluator(net2, 'cpu'), 5)
    mm = BatchedMCTSMP(len(states), sims, c_puct=0.75, fpu_reduction=0.1, lam=0.0, max_size=5)
    mm.search(states, np.ones(len(states), dtype=np.bool_), TorchEvaluatorMP(netmp, 'cpu', lam=0.0), 5)
    same = 0
    for g in range(len(states)):
        a, b = m2.root_moves(g), mm.root_moves(g)
        assert np.array_equal(a[0], b[0])
        same += np.array_equal(a[1], b[1])
        assert abs((m2.root_value(g) + 1) / 2 - mm.root_value(g)) < 0.02
    # 浮動小数点の丸めで同点の比較が入れ替わることがあるため、ほぼ全局面での一致を求める
    assert same >= len(states) - 2, same


def test_play_matches_runs_and_counts():
    from fliptac.bots_mp import RandomBot
    from fliptac.evaluate_mp import BotAgent, MctsAgent, play_matches
    rng = np.random.default_rng(3)
    for n in (3, 5):
        test = MctsAgent(uniform, 5, 30, sims=16)
        r = play_matches(test, BotAgent(RandomBot(1)), 5, n, 30, rng)
        assert r['games'] == 30 and 0 <= r['wins'] <= 30
        assert sum(r['wins_by_seat']) == r['wins']
        assert 15 < r['mean_plies'] <= 25
