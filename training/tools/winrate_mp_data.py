"""多人数戦の形勢の較正用データを作る: 不完全なプレイヤー同士の対局の局面について、
ネットワークの勝率出力 (ロジット) と、その対局の実際の勝者を記録する。
使い方: uv run python tools/winrate_mp_data.py 5 runs/mp5_b/model_0140.pt --games 3000
出力: results/winrate_mp_<size>.npz

打ち手は人間の代わりで、席ごとに次から選ぶ (初手は外周にランダム。アプリの CPU と同じ)。
  - net  : ネットワークの方策。温度 0.3〜3、確率 0〜15% で合法手から一様に選ぶ
  - greedy: 1 手読み。確率 10〜40% で合法手から一様に選ぶ
2 人用 (winrate_data.py) と同じく、人間より明らかに弱い random の打ち手は入れない。"""
import argparse
import time
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np

from fliptac.bots_mp import greedy_scores, load_net, sorted_moves
from fliptac.engine import MAX_MOVES, MAX_SIZE
from fliptac.engine_mp import (I_ELIM, I_HEAD, I_NP, I_TURN, I_WINNER, MAX_PLAYERS, apply_move, count_moves,
                               legal_moves, new_state)
from fliptac.features_mp import NUM_PLANES, encode

NET_SHARE = 0.7  # 打ち手のうちネットワークの方策を使う割合 (残りは greedy)


def make_player(rng):
    if rng.random() < NET_SHARE:
        return 'net', float(np.exp(rng.uniform(np.log(0.3), np.log(3.0)))), float(rng.uniform(0.0, 0.15))
    return 'greedy', 0.0, float(rng.uniform(0.1, 0.4))


def run(task):
    size, checkpoint, game_ids, per_game = task
    import torch
    torch.set_num_threads(1)
    net = load_net(checkpoint)
    x = np.zeros((1, NUM_PLANES, size, size), dtype=np.float32)
    buf = np.empty(MAX_MOVES, dtype=np.int16)
    rows = []
    for g in game_ids:
        rng = np.random.default_rng(1000003 * size + g)
        n = 3 + g % 3
        players = [make_player(rng) for _ in range(n)]
        s = new_state(size, n)
        positions = []  # (手番の席, 勝つ可能性のある席, ロジット (相対席), 空きマス数)
        ply = 0
        while s[I_WINNER] < 0:
            p = int(s[I_TURN])
            encode(s, x[0])
            with torch.inference_mode():
                logits, win, _ = net(torch.from_numpy(x))
            logits = logits[0].numpy()
            # 脱落していなくて置けるマスがある席だけが勝てる (js/lv4-mp.js の seatWinProbs と同じ)
            can = [q < n and s[I_ELIM + q] < 0 and count_moves(s, q) > 0 for q in range(MAX_PLAYERS)]
            if sum(can) >= 2:
                rel_can = [can[(p + r) % n] if r < n else False for r in range(MAX_PLAYERS)]
                rows_pos = (ply, p, rel_can, win[0].numpy().copy(), size * size - ply)
                positions.append(rows_pos)
            kind, temperature, epsilon = players[p]
            if s[I_HEAD + p] < 0 or rng.random() < epsilon:
                moves = sorted_moves(s, p)
                move = moves[rng.integers(len(moves))]
            elif kind == 'greedy':
                m = legal_moves(s, p, buf)
                sc = greedy_scores(s, buf, m)
                best = np.flatnonzero(sc == sc.max())
                move = int(buf[best[rng.integers(len(best))]])
            else:
                m = legal_moves(s, p, buf)
                moves = buf[:m]
                lg = logits[(moves // MAX_SIZE) * size + moves % MAX_SIZE].astype(np.float64)
                w = np.exp((lg - lg.max()) / temperature)
                move = int(moves[rng.choice(m, p=w / w.sum())])
            s = apply_move(s, move)
            ply += 1
        winner = int(s[I_WINNER])
        picks = rng.choice(len(positions), size=min(per_game, len(positions)), replace=False)
        for i in sorted(picks.tolist()):
            at, p, rel_can, win_logits, empties = positions[i]
            rows.append((g, n, at, empties, (winner - p) % n, rel_can, win_logits))
    return rows


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('size', type=int)
    ap.add_argument('checkpoint')
    ap.add_argument('--games', type=int, default=3000)
    ap.add_argument('--per-game', type=int, default=8)
    ap.add_argument('--workers', type=int, default=8)
    args = ap.parse_args()
    t0 = time.time()
    chunks = [list(range(i, args.games, 48)) for i in range(48)]
    rows = []
    with ProcessPoolExecutor(args.workers) as pool:
        for r in pool.map(run, [(args.size, args.checkpoint, c, args.per_game) for c in chunks]):
            rows.extend(r)
    out = Path(__file__).resolve().parent.parent / 'results' / f'winrate_mp_{args.size}.npz'
    np.savez_compressed(
        out, game=np.array([r[0] for r in rows]), players=np.array([r[1] for r in rows]),
        ply=np.array([r[2] for r in rows]), empties=np.array([r[3] for r in rows]),
        winner=np.array([r[4] for r in rows]), can=np.array([r[5] for r in rows]),
        logits=np.stack([r[6] for r in rows]), checkpoint=args.checkpoint)
    print(f'size {args.size}: {len(rows)} positions from {args.games} games, {time.time() - t0:.0f}s -> {out}')


if __name__ == '__main__':
    main()
