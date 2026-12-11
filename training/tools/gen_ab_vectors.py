"""js/alphabeta.js との一致確認用ベクトルを作る (../tests/data/ab_vectors.json)。
乱数対局の途中局面ごとに、評価関数の値と、固定深さの αβ 探索の値 (置換表は局面ごとに新しく作る)、ノード予算つきの形勢の解析、
5×5 以下では完全読みの勝敗を記録する。1 回の探索の中では同じ局面は必ず同じ残り深さで現れるので、
置換表の大きさやハッシュの違いによらず探索値は一意に決まる。
実行: uv run python tools/gen_ab_vectors.py"""
import json
from pathlib import Path

import numpy as np

from fliptac.engine import I_TURN, I_WINNER, MAX_MOVES, MAX_SIZE, apply_move, legal_moves, new_state
from fliptac.search import Searcher, evaluate
from fliptac.winrate import analyze

ANALYZE_BUDGET = 20_000

OUT = Path(__file__).resolve().parents[2] / 'tests' / 'data' / 'ab_vectors.json'


def main():
    rng = np.random.default_rng(3)
    buf = np.empty(MAX_MOVES, dtype=np.int16)
    cases = []
    for size, n_games, depths in ((3, 6, 6), (5, 12, 5), (7, 6, 4), (9, 4, 4), (15, 2, 3)):
        for _ in range(n_games):
            s = new_state(size)
            history = []
            target = int(rng.integers(0, 2 * size + 4))
            while s[I_WINNER] < 0 and len(history) < target:
                n = legal_moves(s, s[I_TURN], buf)
                m = int(buf[rng.integers(n)])
                history.append([m // MAX_SIZE, m % MAX_SIZE])
                s = apply_move(s, m)
            if s[I_WINNER] >= 0:
                continue
            values = [Searcher(size, tt_bits=16).search(s, d)[0] for d in range(1, depths + 1)]
            case = {'size': size, 'history': history, 'eval': int(evaluate(s, s[I_TURN])), 'values': values,
                    # 形勢の解析 (新しい置換表で): 完了した深さごとの (値, 累計ノード数)
                    'analyze': analyze(Searcher(size, tt_bits=20), s, ANALYZE_BUDGET)}
            if size <= 5 and (size == 3 or len(history) >= 6):
                case['solve'] = bool(Searcher(size, tt_bits=20).solve(s)[0])
            cases.append(case)
    OUT.write_text(json.dumps({'analyze_budget': ANALYZE_BUDGET, 'cases': cases}, separators=(',', ':')))
    print(f'wrote {len(cases)} cases to {OUT}')


main()
