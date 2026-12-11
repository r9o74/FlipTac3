"""js/lv4.js との一致確認用ベクトルを作る (tests/data/lv4_vectors.json)。
乱数対局の途中局面ごとに、ネットワーク入力 (encode) と、決まった疑似ネットワークで MCTS を回した結果を記録する。
疑似ネットワークは小数が厳密に表せる値だけを返すので、Python と JS で結果が一致するはず。
  logits[r*size+c] = ((r*size+c) * 7 % 13) / 4
  value = clip((自分の合法手数 - 相手の合法手数) / 16, -1, 1)
実行: uv run python tools/gen_lv4_vectors.py"""
import json
from pathlib import Path

import numpy as np

from fliptac.engine import I_TURN, I_WINNER, MAX_MOVES, MAX_SIZE, apply_move, legal_moves, new_state
from fliptac.features import NUM_PLANES, P_MY_LEGAL, P_OPP_LEGAL, encode
from fliptac.mcts import BatchedMCTS, choose_move

SIMS = 64
OUT = Path(__file__).resolve().parents[2] / 'tests' / 'data' / 'lv4_vectors.json'


def stub(feat):
    b, _, h, w = feat.shape
    cells = np.arange(h * w)
    logits = np.tile(((cells * 7) % 13 / 4).astype(np.float32), (b, 1))
    mine = feat[:, P_MY_LEGAL].sum((1, 2))
    opp = feat[:, P_OPP_LEGAL].sum((1, 2))
    return logits, np.clip((mine - opp) / 16, -1, 1).astype(np.float32)


def main():
    rng = np.random.default_rng(1)
    cases = []
    for size in (3, 5, 5, 5, 7, 9, 11):
        for _ in range(7 if size == 5 else 3):
            s = new_state(size)
            history = []
            buf = np.empty(MAX_MOVES, dtype=np.int16)
            target = int(rng.integers(0, 3 * size))
            while s[I_WINNER] < 0 and len(history) < target:
                n = legal_moves(s, s[I_TURN], buf)
                m = int(buf[rng.integers(n)])
                history.append([m // MAX_SIZE, m % MAX_SIZE])
                s = apply_move(s, m)
            if s[I_WINNER] >= 0:
                continue
            feat = np.zeros((NUM_PLANES, size, size), dtype=np.float32)
            encode(s, feat)
            mcts = BatchedMCTS(1, SIMS, max_size=size)
            mcts.search(s[None], np.ones(1, dtype=np.bool_), stub, size)
            moves, visits, priors = mcts.root_moves(0)
            best = choose_move(moves, visits, priors, 0, rng)
            cases.append({
                'size': size,
                'history': history,
                'planes': feat.astype(int).ravel().tolist(),
                'moves': [[int(m) // MAX_SIZE, int(m) % MAX_SIZE] for m in moves],
                'visits': visits.tolist(),
                'best': [best // MAX_SIZE, best % MAX_SIZE],
            })
    OUT.write_text(json.dumps({'sims': SIMS, 'cases': cases}, separators=(',', ':')))
    print(f'wrote {len(cases)} cases to {OUT}')


main()
