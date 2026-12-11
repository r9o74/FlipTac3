import json
from pathlib import Path

import numpy as np
import pytest

from fliptac.engine import (
    BOARD, I_HEAD, I_TURN, I_WINNER, MAX_SIZE,
    new_state, apply_move, count_moves, is_valid, legal_list, cell_of, rc_of, random_playout,
)

VECTORS = Path(__file__).parent / 'data' / 'rules_vectors.json'


def place(s, p, r, c):
    # 手番を無視して p の石を置く (局面づくり用。rules.js の placeMark 相当)
    t = s.copy()
    t[BOARD + cell_of(r, c)] = p + 1
    t[I_HEAD + p] = cell_of(r, c)
    return t


@pytest.fixture(scope='module')
def vectors():
    return json.loads(VECTORS.read_text())


def test_rules_js_vectors(vectors):
    # js/rules.js の乱数対局を再生し、全局面で X / O の合法手・手番・勝者が一致すること
    jumps = 0
    wins = [0, 0]
    sizes = set()
    for game in vectors['games']:
        size = game['size']
        sizes.add(size)
        s = new_state(size)
        for i, ply in enumerate(game['plies']):
            for p in (0, 1):
                expected = sorted(divmod(x, size) for x in ply['legal'][p])
                assert legal_list(s, p) == expected, f'size={size} ply={i} player={p}'
                head = s[I_HEAD + p]
                if head >= 0:
                    hr, hc = rc_of(head)
                    jumps += sum(max(abs(r - hr), abs(c - hc)) == 2 for r, c in expected)
            r, c = divmod(ply['move'], size)
            s = apply_move(s, cell_of(r, c))
            assert s[I_TURN] == ply['turn'], f'size={size} ply={i}'
            assert s[I_WINNER] == ply['winner'], f'size={size} ply={i}'
        assert s[I_WINNER] >= 0
        wins[s[I_WINNER]] += 1

    # テストが意味を持つだけのケースが含まれていること
    assert sizes == set(range(3, MAX_SIZE + 1))
    assert jumps > 100
    assert min(wins) > 0


def test_first_move_perimeter_only():
    s = new_state(5)
    assert is_valid(s, 0, cell_of(0, 2))
    assert is_valid(s, 0, cell_of(4, 4))
    assert not is_valid(s, 0, cell_of(2, 2))
    assert not is_valid(place(s, 1, 0, 2), 0, cell_of(0, 2))
    assert count_moves(s, 0) == 16


def test_jump_rules():
    s = place(place(new_state(5), 0, 2, 2), 1, 2, 3)
    assert is_valid(s, 0, cell_of(2, 4))          # 横に相手を飛び越え
    s = place(s, 1, 3, 3)
    assert not is_valid(s, 0, cell_of(4, 4))      # 斜めのジャンプは不可
    s = place(new_state(5), 0, 1, 2)
    s = place(s, 0, 2, 2)
    assert not is_valid(s, 0, cell_of(0, 2))      # 埋まっている
    assert not is_valid(s, 0, cell_of(4, 2))      # 間が空


def test_stuck_player_loses():
    # X は (0,0)。隣接3マスは O、ジャンプ先 (0,2) (2,0) も O で埋まっている。
    # O が (2,0) から (2,1) へ着手すると、X に手が無く O の勝ち。
    s = place(new_state(3), 0, 0, 0)
    for r, c in [(0, 1), (1, 0), (1, 1), (0, 2), (2, 0)]:
        s = place(s, 1, r, c)
    s[I_TURN] = 1
    assert count_moves(s, 0) == 0
    t = apply_move(s, cell_of(2, 1))
    assert t[I_WINNER] == 1


def test_random_playout_terminates():
    for size in (3, 5, 10, MAX_SIZE):
        assert random_playout(new_state(size), size) in (0, 1)
