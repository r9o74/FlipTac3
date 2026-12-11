import numpy as np
from numba import njit

from fliptac.engine import I_TURN, I_WINNER, MAX_MOVES, new_state, apply_move, legal_moves, count_moves, is_valid
from fliptac.search import Searcher


@njit
def brute_force_wins(s):
    # 枝刈り・置換表なしの全探索。手番のプレイヤーが勝てるか
    buf = np.empty(MAX_MOVES, dtype=np.int16)
    n = legal_moves(s, s[I_TURN], buf)
    for i in range(n):
        if not brute_force_wins(apply_move(s, buf[i])):
            return True
    return False


def random_position(size, max_empty, rng):
    # 空きマスが max_empty 以下になるまでランダムに打つ (終局したらやり直し)
    while True:
        s = new_state(size)
        buf = np.empty(MAX_MOVES, dtype=np.int16)
        while s[I_WINNER] < 0 and (s[5:] == 0).sum() - (256 - size * size) > max_empty:
            n = legal_moves(s, s[I_TURN], buf)
            s = apply_move(s, buf[rng.integers(n)])
        if s[I_WINNER] < 0:
            return s


def test_solver_matches_brute_force():
    rng = np.random.default_rng(0)
    for size, max_empty, count in [(3, 5, 30), (4, 10, 60), (5, 11, 60), (6, 11, 40), (7, 11, 40)]:
        searcher = Searcher(size, tt_bits=16)
        outcomes = set()
        for _ in range(count):
            s = random_position(size, max_empty, rng)
            expected = brute_force_wins(s)
            win, move = searcher.solve(s)
            assert win == expected, f'size={size}'
            assert is_valid(s, s[I_TURN], move)
            if win:
                # 勝ちと判定した手を打つと、相手は負けの局面になる
                assert not brute_force_wins(apply_move(s, move))
            outcomes.add(win)
        assert outcomes == {True, False}, f'size={size}'


def test_full_3x3():
    # 3×3 は初期局面から全探索で確認
    s = new_state(3)
    assert Searcher(3, tt_bits=16).solve(s)[0] == brute_force_wins(s)


def test_depth_limited_search_returns_legal_move():
    rng = np.random.default_rng(1)
    for size in (5, 7, 10):
        searcher = Searcher(size, tt_bits=16)
        s = random_position(size, size * size - 6, rng)
        for depth in (1, 3, 5):
            v, move, aborted = searcher.search(s, depth)
            assert not aborted
            assert is_valid(s, s[I_TURN], move)
        # ノード上限で打ち切れること
        assert searcher.search(new_state(size), 50, node_limit=1000)[2]
