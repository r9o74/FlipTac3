import numpy as np
import onnxruntime as ort
import torch

from fliptac.engine import I_TURN, I_WINNER, MAX_MOVES, MAX_SIZE, apply_move, legal_list, legal_moves, new_state
from fliptac.features import (
    NUM_PLANES, P_MY_LEGAL, encode, encode_batch, symmetry_perms, transform_batch, transform_state,
)
from fliptac.model import Net, export_onnx


def random_states(size, n, rng):
    out = []
    buf = np.empty(MAX_MOVES, dtype=np.int16)
    while len(out) < n:
        s = new_state(size)
        while s[I_WINNER] < 0 and len(out) < n:
            out.append(s.copy())
            k = legal_moves(s, s[I_TURN], buf)
            s = apply_move(s, buf[rng.integers(k)])
    return np.stack(out)


def test_symmetry_commutes_with_rules():
    # 変換した局面の合法手 = 合法手を変換したもの (ジャンプ・外周の初手を含め、ルールが対称であること)
    rng = np.random.default_rng(0)
    for size in (4, 5, 6):
        perms = symmetry_perms(size)
        for s in random_states(size, 200, rng):
            for k in range(8):
                t = transform_state(s, perms[k])
                for p in (0, 1):
                    moved = sorted(divmod(int(perms[k][r * MAX_SIZE + c]), MAX_SIZE) for r, c in legal_list(s, p))
                    assert legal_list(t, p) == moved


def test_transform_batch_moves_policy_with_board():
    rng = np.random.default_rng(1)
    states = random_states(5, 50, rng)
    pis = np.zeros((50, 256), dtype=np.float32)
    for i, s in enumerate(states):
        moves = [r * MAX_SIZE + c for r, c in legal_list(s, s[I_TURN])]
        pis[i, moves] = 1 / len(moves)
    sym = rng.integers(8, size=50)
    s2, p2 = transform_batch(states, pis, symmetry_perms(5), sym)
    feat = np.zeros((50, NUM_PLANES, 5, 5), dtype=np.float32)
    encode_batch(s2, feat)
    # 方策が合法手の上に乗ったままであること
    for i in range(50):
        grid = p2[i].reshape(MAX_SIZE, MAX_SIZE)[:5, :5]
        assert np.allclose(grid > 0, feat[i, P_MY_LEGAL] > 0)


def test_padding_invariance():
    # 同じ局面をパディングなし (5×5) と あり (8×8) で入れても、盤内の出力が一致する (学習時・推論時とも)
    torch.manual_seed(0)
    net = Net(channels=16, blocks=2)
    states = random_states(5, 32, np.random.default_rng(2))
    small = np.zeros((32, NUM_PLANES, 5, 5), dtype=np.float32)
    big = np.zeros((32, NUM_PLANES, 8, 8), dtype=np.float32)
    encode_batch(states, small)
    encode_batch(states, big)
    for train in (True, False):
        net.train(train)
        torch.manual_seed(0)
        l1, v1 = net(torch.from_numpy(small))
        l2, v2 = net(torch.from_numpy(big))
        l2 = l2.reshape(32, 8, 8)[:, :5, :5].reshape(32, 25)
        assert torch.allclose(l1, l2, atol=1e-4)
        assert torch.allclose(v1, v2, atol=1e-5)


def test_onnx_export_matches_torch(tmp_path):
    torch.manual_seed(0)
    net = Net(channels=16, blocks=2)
    net.train()
    states = random_states(7, 64, np.random.default_rng(3))
    feat = np.zeros((64, NUM_PLANES, 7, 7), dtype=np.float32)
    encode_batch(states, feat)
    net(torch.from_numpy(feat))  # BatchNorm の統計を 0/1 以外にする
    path = tmp_path / 'net.onnx'
    export_onnx(net, path)
    sess = ort.InferenceSession(str(path))
    for size in (5, 7):
        x = np.zeros((3, NUM_PLANES, size, size), dtype=np.float32)
        for i, s in enumerate(random_states(size, 3, np.random.default_rng(size))):
            encode(s, x[i])
        with torch.no_grad():
            l, v = net(torch.from_numpy(x))
        ol, ov = sess.run(['policy', 'value'], {'input': x})
        assert np.allclose(ol, l.numpy(), atol=1e-4)
        assert np.allclose(ov, v.numpy(), atol=1e-5)
