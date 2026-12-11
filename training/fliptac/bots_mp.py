# 多人数戦 (engine_mp) の基準ボット。choose(s) で手番の席の手 (セル番号) を返す。
# アプリの CPU と同じく、自分の初手 (外周) は既定でランダム。

import numpy as np
from numba import njit

from fliptac.engine import MAX_MOVES
from fliptac.engine_mp import I_ELIM, I_HEAD, I_NP, I_TURN, I_WINNER, apply_move, count_moves, legal_moves


def sorted_moves(s, p):
    # js の getValidMoves と同じ行優先の順
    buf = np.empty(MAX_MOVES, dtype=np.int16)
    n = legal_moves(s, p, buf)
    return sorted(int(x) for x in buf[:n])


class Bot:
    name = 'bot'

    def __init__(self, seed=0, random_first=True):
        self.rng = np.random.default_rng(seed)
        self.random_first = random_first

    def choose(self, s):
        p = int(s[I_TURN])
        if self.random_first and s[I_HEAD + p] < 0:
            moves = sorted_moves(s, p)
            return moves[self.rng.integers(len(moves))]
        return self._choose(s, p)

    def _choose(self, s, p):
        raise NotImplementedError


class RandomBot(Bot):
    name = 'random'

    def _choose(self, s, p):
        moves = sorted_moves(s, p)
        return moves[self.rng.integers(len(moves))]


@njit(cache=True)
def greedy_scores(s, moves, n):
    # 1 手読み: 勝ちなら最大。それ以外は (自分の手数) - (生存中の相手の最小手数) + 5 × (この手で脱落させた人数)
    p = s[I_TURN]
    np_ = s[I_NP]
    dead_before = 0
    for q in range(np_):
        if s[I_ELIM + q] >= 0:
            dead_before += 1
    out = np.empty(n, dtype=np.float64)
    for k in range(n):
        t = apply_move(s, moves[k])
        if t[I_WINNER] >= 0:
            out[k] = 1e6 if t[I_WINNER] == p else -1e6
            continue
        dead = 0
        min_opp = 1 << 30
        for q in range(np_):
            if t[I_ELIM + q] >= 0:
                dead += 1
            elif q != p:
                c = count_moves(t, q)
                if c < min_opp:
                    min_opp = c
        out[k] = count_moves(t, p) - min_opp + 5.0 * (dead - dead_before)
    return out


class GreedyBot(Bot):
    name = 'greedy'

    def _choose(self, s, p):
        buf = np.empty(MAX_MOVES, dtype=np.int16)
        n = legal_moves(s, p, buf)
        sc = greedy_scores(s, buf, n)
        best = np.flatnonzero(sc == sc.max())
        return int(buf[best[self.rng.integers(len(best))]])


def load_net(checkpoint, device='cpu'):
    """多人数用 (NetMP) のチェックポイント、または 2 人用 (Net) のチェックポイントを読み込む。
    2 人用なら from_two_player で移植する (ゼロショット)。"""
    import torch
    from fliptac.model_mp import NetMP, from_two_player
    ckpt = torch.load(checkpoint, map_location=device, weights_only=False)
    if ckpt.get('kind') == 'mp':
        net = NetMP(**ckpt['net_config'])
        net.load_state_dict(ckpt['model'])
    else:
        net = from_two_player(ckpt['model'], ckpt['net_config'])
    return net.to(device).eval()


class PolicyBot(Bot):
    """ネットワークの方策だけで打つ (探索なし)。temperature=0 なら最大の手"""

    def __init__(self, checkpoint, size, seed=0, temperature=0.0, random_first=True):
        super().__init__(seed, random_first)
        import torch
        torch.set_num_threads(1)
        self.net = load_net(checkpoint)
        self.size = size
        self.temperature = temperature
        self.name = 'policy'

    def _choose(self, s, p):
        import torch
        from fliptac.engine import MAX_SIZE
        from fliptac.features_mp import NUM_PLANES, encode
        x = np.zeros((1, NUM_PLANES, self.size, self.size), dtype=np.float32)
        encode(s, x[0])
        with torch.inference_mode():
            logits = self.net(torch.from_numpy(x))[0][0].numpy()
        buf = np.empty(MAX_MOVES, dtype=np.int16)
        n = legal_moves(s, p, buf)
        moves = buf[:n]
        lg = logits[(moves // MAX_SIZE) * self.size + moves % MAX_SIZE].astype(np.float64)
        if self.temperature == 0:
            return int(moves[np.argmax(lg)])
        w = np.exp((lg - lg.max()) / self.temperature)
        return int(moves[self.rng.choice(n, p=w / w.sum())])
