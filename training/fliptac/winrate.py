# 形勢 (勝率) の推定: ノード数を上限とした反復深化 αβ の評価値を、ロジスティック関数で勝率に変換する。
# js/alphabeta.js の analyze と同じ手順 (ノード数で打ち切るので、機械の速さによらず同じ値になる)。

import numpy as np

from fliptac.engine import BOARD, I_SIZE, I_TURN, MAX_SIZE
from fliptac.search import WIN


def empty_count(s):
    size = int(s[I_SIZE])
    b = s[BOARD:].reshape(MAX_SIZE, MAX_SIZE)[:size, :size]
    return int((b == 0).sum())


def analyze(searcher, s, budget):
    """反復深化で合計 budget ノードまで読む (深さ 1 は必ず最後まで読む)。
    戻り値: 完了した深さごとの (評価値, その深さまでの累計ノード数) のリスト。評価値は手番から見たもの。
    小さい予算での結果は、累計ノード数が予算以下の最後の要素と一致する。"""
    out = []
    used = 0
    empties = empty_count(s)
    for depth in range(1, 256):
        limit = 2**62 if depth == 1 else budget - used
        if limit <= 0:
            break
        n0 = searcher.nodes
        v, _, aborted = searcher.search(s, depth, node_limit=limit)
        used += searcher.nodes - n0
        if aborted:
            break
        out.append((int(v), used))
        if abs(v) == WIN or depth >= empties:
            break
    return out
