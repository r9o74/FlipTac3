from pathlib import Path

import numpy as np
import onnxruntime as ort
import pytest
import torch

from fliptac import engine, features
from fliptac.engine import MAX_MOVES, MAX_SIZE
from fliptac.engine_mp import (
    BOARD, I_ELIM, I_HEAD, I_NP, I_TURN, I_WINNER, MAX_PLAYERS, apply_move, legal_list, legal_moves, new_state,
)
from fliptac.features_mp import (
    NUM_BASE_PLANES, NUM_PLANES, P_MY_LEGAL, P_OPP, P_OPP_HEAD, P_OPP_LEGAL, P_OPP_UNPLACED, S_ALIVE, S_HEAD, S_LEGAL,
    S_STONES, S_UNPLACED, encode, encode_batch, seat_plane, symmetry_perms, transform_batch, transform_state,
)
from fliptac.model import Net
from fliptac.model_mp import NetMP, alive_mask, export_onnx, from_two_player, win_probs

CKPT_5X5 = Path(__file__).parent.parent / 'runs' / '5x5_b' / 'model_0060.pt'


def random_states(size, n_players, n, rng):
    out = []
    buf = np.empty(MAX_MOVES, dtype=np.int16)
    while len(out) < n:
        s = new_state(size, n_players)
        while s[I_WINNER] < 0 and len(out) < n:
            out.append(s.copy())
            k = legal_moves(s, s[I_TURN], buf)
            s = apply_move(s, buf[rng.integers(k)])
    return np.stack(out)


def to_two_player_state(s):
    # engine_mp の 2 人戦の状態 → engine.py の状態
    t = engine.new_state(int(s[0]))
    t[engine.I_TURN] = s[I_TURN]
    t[engine.I_HEAD] = s[I_HEAD]
    t[engine.I_HEAD + 1] = s[I_HEAD + 1]
    t[engine.BOARD:] = s[BOARD:]
    return t


def test_two_player_features_match():
    # 2 人戦では先頭 10 平面が 2 人用の特徴量と一致し、席 1 の平面は「相手」と同じ、席 2〜4 は 0
    rng = np.random.default_rng(0)
    for size in (5, 6):
        states = random_states(size, 2, 300, rng)
        mp = np.zeros((len(states), NUM_PLANES, size, size), dtype=np.float32)
        encode_batch(states, mp)
        for s, x in zip(states, mp):
            ref = np.zeros((features.NUM_PLANES, size, size), dtype=np.float32)
            features.encode(to_two_player_state(s), ref)
            assert np.array_equal(x[:NUM_BASE_PLANES], ref)
            assert np.array_equal(x[seat_plane(1, S_STONES)], ref[P_OPP])
            assert np.array_equal(x[seat_plane(1, S_LEGAL)], ref[P_OPP_LEGAL])
            assert x[seat_plane(1, S_ALIVE)].all()
            assert not x[seat_plane(2, 0):].any()


def test_multiplayer_features():
    rng = np.random.default_rng(1)
    for n in (3, 4, 5):
        states = random_states(6, n, 400, rng)
        feats = np.zeros((len(states), NUM_PLANES, 6, 6), dtype=np.float32)
        encode_batch(states, feats)
        for s, x in zip(states, feats):
            me = int(s[I_TURN])
            board = s[BOARD:].reshape(MAX_SIZE, MAX_SIZE)[:6, :6]
            alive_others = [k for k in range(1, n) if s[I_ELIM + (me + k) % n] < 0]
            legal_union = np.zeros((6, 6))
            for k in range(1, MAX_PLAYERS):
                p = (me + k) % n
                if k >= n:
                    assert not x[seat_plane(k, 0):seat_plane(k, 0) + 5].any()
                    continue
                # 石は脱落した席も含めて相対席の位置に入る
                assert np.array_equal(x[seat_plane(k, S_STONES)], board == p + 1)
                alive = s[I_ELIM + p] < 0
                assert x[seat_plane(k, S_ALIVE)].all() == alive
                if not alive:
                    assert not x[seat_plane(k, S_HEAD)].any() and not x[seat_plane(k, S_LEGAL)].any()
                    continue
                legal = np.zeros((6, 6))
                for r, c in legal_list(s, p):
                    legal[r, c] = 1
                assert np.array_equal(x[seat_plane(k, S_LEGAL)], legal)
                legal_union = np.maximum(legal_union, legal)
                assert x[seat_plane(k, S_UNPLACED)].all() == (s[I_HEAD + p] < 0)
            assert np.array_equal(x[P_OPP], (board > 0) & (board != me + 1))
            assert np.array_equal(x[P_OPP_LEGAL], legal_union)
            heads = sum(x[seat_plane(k, S_HEAD)] for k in alive_others) if alive_others else 0
            assert np.array_equal(x[P_OPP_HEAD], np.asarray(heads) > 0)
            assert x[P_OPP_UNPLACED].all() == any(s[I_HEAD + (me + k) % n] < 0 for k in alive_others)


def test_symmetry_commutes_with_rules():
    rng = np.random.default_rng(2)
    for size in (5, 6):
        perms = symmetry_perms(size)
        for s in random_states(size, 4, 150, rng):
            for k in range(8):
                t = transform_state(s, perms[k])
                for p in range(4):
                    moved = sorted(divmod(int(perms[k][r * MAX_SIZE + c]), MAX_SIZE) for r, c in legal_list(s, p))
                    assert legal_list(t, p) == moved


def test_transform_batch_moves_policy_with_board():
    rng = np.random.default_rng(3)
    states = random_states(5, 3, 50, rng)
    pis = np.zeros((50, 256), dtype=np.float32)
    for i, s in enumerate(states):
        moves = [r * MAX_SIZE + c for r, c in legal_list(s, s[I_TURN])]
        pis[i, moves] = 1 / len(moves)
    sym = rng.integers(8, size=50)
    s2, p2 = transform_batch(states, pis, symmetry_perms(5), sym)
    feat = np.zeros((50, NUM_PLANES, 5, 5), dtype=np.float32)
    encode_batch(s2, feat)
    for i in range(50):
        grid = p2[i].reshape(MAX_SIZE, MAX_SIZE)[:5, :5]
        assert np.allclose(grid > 0, feat[i, P_MY_LEGAL] > 0)


def test_padding_invariance():
    torch.manual_seed(0)
    net = NetMP(channels=16, blocks=2)
    states = random_states(5, 4, 32, np.random.default_rng(4))
    small = np.zeros((32, NUM_PLANES, 5, 5), dtype=np.float32)
    big = np.zeros((32, NUM_PLANES, 8, 8), dtype=np.float32)
    encode_batch(states, small)
    encode_batch(states, big)
    for train in (True, False):
        net.train(train)
        a = net.forward_train(torch.from_numpy(small))
        b = net.forward_train(torch.from_numpy(big))
        assert torch.allclose(a[0], b[0].reshape(32, 8, 8)[:, :5, :5].reshape(32, 25), atol=1e-4)
        assert torch.allclose(a[1], b[1], atol=1e-5)
        assert torch.allclose(a[2], b[2], atol=1e-5)
        own_b = b[3].reshape(32, -1, 8, 8)[:, :, :5, :5].reshape(32, -1, 25)
        assert torch.allclose(a[3], own_b, atol=1e-4)


def test_win_probs_ignore_dead_seats():
    states = random_states(5, 5, 400, np.random.default_rng(5))
    x = np.zeros((len(states), NUM_PLANES, 5, 5), dtype=np.float32)
    encode_batch(states, x)
    x = torch.from_numpy(x)
    alive = alive_mask(x)
    n_alive = torch.tensor([sum(s[I_ELIM + p] < 0 for p in range(5)) for s in states], dtype=torch.float32)
    assert torch.equal(alive.sum(1), n_alive)
    assert (n_alive < 5).any()
    probs = win_probs(torch.randn(len(states), MAX_PLAYERS), alive)
    assert torch.allclose(probs.sum(1), torch.ones(len(states)))
    assert (probs[alive == 0] == 0).all()


@pytest.mark.skipif(not CKPT_5X5.exists(), reason='5×5 の 2 人用チェックポイントが無い')
def test_transfer_from_two_player_is_exact_on_two_player_games():
    ckpt = torch.load(CKPT_5X5, map_location='cpu', weights_only=False)
    net2 = Net(**ckpt['net_config']).eval()
    net2.load_state_dict(ckpt['model'])
    netmp = from_two_player(ckpt['model'], ckpt['net_config']).eval()

    states = random_states(5, 2, 256, np.random.default_rng(6))
    x2 = np.zeros((len(states), features.NUM_PLANES, 5, 5), dtype=np.float32)
    features.encode_batch(np.stack([to_two_player_state(s) for s in states]), x2)
    xm = np.zeros((len(states), NUM_PLANES, 5, 5), dtype=np.float32)
    encode_batch(states, xm)
    with torch.inference_mode():
        logits2, v2 = net2(torch.from_numpy(x2))
        xm_t = torch.from_numpy(xm)
        logits, win, place = netmp(xm_t)
        probs = win_probs(win, alive_mask(xm_t))
    assert torch.allclose(logits, logits2, atol=1e-4)
    assert torch.allclose(probs[:, 0], (v2 + 1) / 2, atol=1e-5)
    assert torch.allclose(place, torch.full_like(place, 0.5))


def test_onnx_export_matches_torch(tmp_path):
    torch.manual_seed(0)
    net = NetMP(channels=16, blocks=2)
    states = random_states(7, 5, 64, np.random.default_rng(7))
    x = np.zeros((64, NUM_PLANES, 7, 7), dtype=np.float32)
    encode_batch(states, x)
    net.train()
    net.forward_train(torch.from_numpy(x))  # BatchNorm の統計を 0/1 以外にする
    net.eval()
    path = tmp_path / 'mp.onnx'
    export_onnx(net, path)
    sess = ort.InferenceSession(str(path))
    policy, win, place = sess.run(None, {'input': x})
    with torch.inference_mode():
        t_policy, t_win, t_place = net(torch.from_numpy(x))
    assert np.allclose(policy, t_policy.numpy(), atol=1e-4)
    assert np.allclose(win, t_win.numpy(), atol=1e-4)
    assert np.allclose(place, t_place.numpy(), atol=1e-5)
