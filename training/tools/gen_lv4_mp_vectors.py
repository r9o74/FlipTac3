"""js/lv4-mp.js との一致確認用ベクトルを作る (../tests/data/lv4_mp_vectors.json)。
乱数対局 (2〜5 人) の途中局面ごとに、ネットワーク入力 (features_mp.encode) と、決まった疑似ネットワークで MCTS (mcts_mp) を
回した結果を記録する。疑似ネットワークは小数が厳密に表せる値だけを返すので、Python と JS で結果が一致するはず。
  logits[r*size+c] = ((r*size+c) * 7 % 13) / 4
  相対席 r の効用 = min(その席の合法手数 / 16, 1)   (脱落した席・人数が足りない席は 0)
λ は 0.125 (2 進数で厳密に表せる値。float32 の丸めの差を避ける)。
実行 (training/ で): uv run python tools/gen_lv4_mp_vectors.py"""
import json
from pathlib import Path

import numpy as np

from fliptac.engine import MAX_MOVES, MAX_SIZE
from fliptac.engine_mp import I_NP, I_TURN, I_WINNER, MAX_PLAYERS, apply_move, legal_moves, new_state
from fliptac.features_mp import NUM_PLANES, P_MY_LEGAL, S_LEGAL, encode, seat_plane
from fliptac.mcts_mp import BatchedMCTSMP

SIMS = 64
LAM = 0.125
OUT = Path(__file__).resolve().parents[2] / 'tests' / 'data' / 'lv4_mp_vectors.json'


def stub(feat):
    b, _, h, w = feat.shape
    cells = np.arange(h * w)
    logits = np.tile(((cells * 7) % 13 / 4).astype(np.float32), (b, 1))
    utils = np.zeros((b, MAX_PLAYERS), dtype=np.float32)
    utils[:, 0] = np.minimum(feat[:, P_MY_LEGAL].sum((1, 2)) / 16, 1)
    for k in range(1, MAX_PLAYERS):
        utils[:, k] = np.minimum(feat[:, seat_plane(k, S_LEGAL)].sum((1, 2)) / 16, 1)
    return logits, utils


def main():
    rng = np.random.default_rng(2)
    cases = []
    plan = [(5, 2), (5, 3), (5, 3), (5, 4), (5, 5), (5, 5), (6, 3), (6, 4), (7, 3), (7, 5), (9, 4), (9, 5)]
    for size, players in plan:
        for rep in range(4):
            s = new_state(size, players)
            history = []
            buf = np.empty(MAX_MOVES, dtype=np.int16)
            # 脱落が起きた後の局面も入れるため、盤面の埋まり具合を変えて止める (rep 3 はほぼ終盤まで)
            target = int(rng.integers(1, size * size * (0.35 if rep < 3 else 0.85)))
            while s[I_WINNER] < 0 and len(history) < target:
                n = legal_moves(s, s[I_TURN], buf)
                m = int(buf[rng.integers(n)])
                history.append([m // MAX_SIZE, m % MAX_SIZE])
                s = apply_move(s, m)
            if s[I_WINNER] >= 0:
                continue
            feat = np.zeros((NUM_PLANES, size, size), dtype=np.float32)
            encode(s, feat)
            mcts = BatchedMCTSMP(1, SIMS, lam=LAM, max_size=size)
            mcts.search(s[None], np.ones(1, dtype=np.bool_), stub, size)
            moves, visits, priors = mcts.root_moves(0)
            cases.append({
                'size': size,
                'players': int(s[I_NP]),
                'history': history,
                'turn': int(s[I_TURN]),
                'planes': feat.astype(int).ravel().tolist(),
                'moves': [[int(m) // MAX_SIZE, int(m) % MAX_SIZE] for m in moves],
                'visits': visits.tolist(),
            })
    OUT.write_text(json.dumps({'sims': SIMS, 'lam': LAM, 'cases': cases}, separators=(',', ':')))
    print(f'wrote {len(cases)} cases to {OUT}')


main()
