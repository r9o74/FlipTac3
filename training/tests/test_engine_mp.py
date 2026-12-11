import json
from pathlib import Path

import numpy as np
import pytest

from fliptac import engine
from fliptac.engine_mp import (
    BOARD, I_ELIM, I_HEAD, I_NP, I_PLY, I_TURN, I_WINNER, MAX_PLAYERS,
    alive_count, apply_move, cell_of, count_moves, is_valid, legal_list, new_state, placements, random_playout, rc_of,
)

VECTORS = Path(__file__).parent / 'data' / 'rules_mp_vectors.json'


def place(s, p, r, c):
    # 手番を無視して席 p の石を置く (局面づくり用。rules.js の placeMark 相当)
    t = s.copy()
    t[BOARD + cell_of(r, c)] = p + 1
    t[I_HEAD + p] = cell_of(r, c)
    return t


@pytest.fixture(scope='module')
def vectors():
    return json.loads(VECTORS.read_text())


def test_rules_js_vectors(vectors):
    # js/rules.js の乱数対局を再生し、全局面で全員の合法手・手番・脱落・勝者が一致すること
    stats = {'jumps': 0, 'jumps_over_dead': 0, 'multi_elim': 0, 'revived': 0}
    wins = {}
    combos = set()
    zero_seen = set()   # 手番が来る前に合法手が 0 になった (対局, 席)
    for game in vectors['games']:
        size, n = game['size'], game['players']
        combos.add((size, n))
        s = new_state(size, n)
        zero_before = set()   # 手番が来る前に合法手が 0 だった席
        for i, ply in enumerate(game['plies']):
            where = f'size={size} players={n} ply={i}'
            for p in range(n):
                expected = sorted(divmod(x, size) for x in ply['legal'][p])
                assert legal_list(s, p) == expected, f'{where} seat={p}'
                if s[I_ELIM + p] < 0:
                    if not expected and p != s[I_TURN]:
                        zero_before.add(p)
                        zero_seen.add((id(game), p))
                    elif expected and p in zero_before:
                        stats['revived'] += 1
                        zero_before.discard(p)
            r, c = divmod(ply['move'], size)
            head = s[I_HEAD + s[I_TURN]]
            if head >= 0:
                hr, hc = rc_of(head)
                if max(abs(r - hr), abs(c - hc)) == 2:
                    stats['jumps'] += 1
                    mid = s[BOARD + cell_of((r + hr) // 2, (c + hc) // 2)] - 1
                    stats['jumps_over_dead'] += s[I_ELIM + mid] >= 0
            before = {p for p in range(n) if s[I_ELIM + p] >= 0}
            s = apply_move(s, cell_of(r, c))
            assert s[I_TURN] == ply['turn'], where
            assert s[I_WINNER] == ply['winner'], where
            assert s[I_PLY] == i + 1
            dead = [p for p in range(n) if s[I_ELIM + p] >= 0]
            assert sorted(dead) == sorted(ply['eliminated']), where
            new = [p for p in ply['eliminated'] if p not in before]
            for p in new:
                assert s[I_ELIM + p] == i + 1, where
            stats['multi_elim'] += len(new) >= 2
        assert s[I_WINNER] >= 0
        assert alive_count(s) == 1
        wins.setdefault(n, set()).add(int(s[I_WINNER]))

    # テストが意味を持つだけのケースが含まれていること
    assert {(size, n) for size in range(3, 16) for n in range(2, 6)} <= combos
    assert stats['jumps'] > 500
    assert stats['jumps_over_dead'] > 20
    assert stats['multi_elim'] > 100
    # 合法手が 0 になるのは 8 近傍が全て埋まった時だけで、マスは埋まる一方なので、二度と動けるようにはならない
    assert stats['revived'] == 0
    assert len(zero_seen) > 100
    for n, seats in wins.items():
        assert seats == set(range(n)), n


def test_matches_two_player_engine():
    # 2 人戦では engine.py と合法手・勝者が一致すること
    rng = np.random.default_rng(0)
    for size in (3, 4, 5, 7, 9):
        for _ in range(50):
            a, b = engine.new_state(size), new_state(size, 2)
            while a[engine.I_WINNER] < 0:
                assert b[I_WINNER] < 0
                for p in (0, 1):
                    assert engine.legal_list(a, p) == legal_list(b, p)
                assert a[engine.I_TURN] == b[I_TURN]
                moves = engine.legal_list(a, a[engine.I_TURN])
                m = cell_of(*moves[rng.integers(len(moves))])
                a, b = engine.apply_move(a, m), apply_move(b, m)
            assert a[engine.I_WINNER] == b[I_WINNER]


def test_new_state():
    s = new_state(5, 3)
    assert s[I_NP] == 3 and alive_count(s) == 3 and s[I_WINNER] == -1
    assert all(s[I_HEAD + p] == -1 and s[I_ELIM + p] == -1 for p in range(MAX_PLAYERS))
    assert count_moves(s, 0) == 16
    assert not is_valid(s, 0, cell_of(2, 2))


def test_jump_over_any_other_mark():
    # 3 人目 (Δ) の石も、脱落した人の石も飛び越えられる。自分の石は不可
    s = place(new_state(5, 3), 0, 2, 2)
    s = place(s, 2, 2, 3)
    assert is_valid(s, 0, cell_of(2, 4))
    s[I_ELIM + 2] = 1
    assert is_valid(s, 0, cell_of(2, 4))
    s = place(s, 0, 2, 2)
    s[BOARD + cell_of(1, 2)] = 1
    assert not is_valid(s, 0, cell_of(0, 2))


def test_chain_elimination():
    # 3×3。O は (0,0)、Δ は (0,2)、X は (0,1) 以外の下 2 行を埋めて駒は (1,1)。
    # X が (0,1) に打つと O と Δ が両方動けなくなり、1 手で 2 人脱落して X の勝ち
    s = new_state(3, 3)
    s = place(s, 1, 0, 0)
    s = place(s, 2, 0, 2)
    for r, c in [(1, 0), (1, 2), (2, 0), (2, 1), (2, 2), (1, 1)]:
        s = place(s, 0, r, c)
    assert count_moves(s, 0) == 1           # X は (0,1) のみ
    assert count_moves(s, 1) == 1 and count_moves(s, 2) == 1
    t = apply_move(s, cell_of(0, 1))
    assert t[I_ELIM + 1] == 1 and t[I_ELIM + 2] == 1
    assert t[I_WINNER] == 0
    assert t[I_TURN] == 2                   # rules.js と同じく最後に脱落した席
    assert list(placements(t)) == [1.0, 0.25, 0.25]


def test_placements_order():
    s = new_state(5, 4)
    s[I_ELIM + 2] = 10
    s[I_ELIM + 0] = 20
    s[I_ELIM + 3] = 20
    s[I_WINNER] = 1
    assert list(placements(s)) == pytest.approx([0.5, 1.0, 0.0, 0.5])


def test_random_playout_terminates():
    for size in (3, 5, 9, 15):
        for n in (2, 3, 4, 5):
            assert 0 <= random_playout(new_state(size, n), size * 10 + n) < n
