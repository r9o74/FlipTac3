# 多人数戦の対戦。評価するボット 1 人 + 相手のボット N−1 人で戦い、席を入れ替えながら勝率を測る。
# 使い方: uv run python tools/arena_mp.py --sizes 5 6 7 8 9 --players 3 4 5 --pairs greedy,random random,greedy greedy,greedy
#   --pairs: <評価するボット>,<相手のボット> (ボット名: random / greedy / policy:<チェックポイント>)
#     チェックポイントのパスの {size} はサイズに置き換わる
#   --games: 1 組 (サイズ・人数・ペア) あたりの局数。評価するボットの席は対局ごとに 0, 1, …, N−1 と回す
# 出力の「勝率比」= 勝率 ÷ (1/N)。1 なら相手と同じ強さ。

import argparse
import json
import math
from concurrent.futures import ProcessPoolExecutor

from fliptac.bots_mp import GreedyBot, PolicyBot, RandomBot
from fliptac.engine_mp import I_TURN, I_WINNER, apply_move, is_valid, new_state


def make_bot(name, size, seed):
    if name == 'random':
        return RandomBot(seed)
    if name == 'greedy':
        return GreedyBot(seed)
    if name.startswith('policy:'):
        # policy:<チェックポイント> (2 人用ならゼロショットで移植)。サイズごとに {size} を置き換える
        return PolicyBot(name[7:].format(size=size), size, seed)
    raise ValueError(name)


def play(bots, size):
    # bots[p] が席 p。勝者の席と手数を返す
    s = new_state(size, len(bots))
    plies = 0
    while s[I_WINNER] < 0:
        p = int(s[I_TURN])
        m = bots[p].choose(s)
        assert is_valid(s, p, m)
        s = apply_move(s, m)
        plies += 1
    return int(s[I_WINNER]), plies


def run(task):
    size, n, test, opp, games, seed = task
    bot = make_bot(test, size, seed)
    others = [make_bot(opp, size, seed + 1 + i) for i in range(n - 1)]
    wins = [0] * n          # 評価するボットの席ごとの勝ち数
    played = [0] * n
    total_plies = 0
    for g in range(games):
        seat = g % n
        bots = others[:seat] + [bot] + others[seat:]
        winner, plies = play(bots, size)
        played[seat] += 1
        wins[seat] += winner == seat
        total_plies += plies
    return {'size': size, 'players': n, 'test': test, 'opp': opp, 'games': games,
            'wins': sum(wins), 'wins_by_seat': wins, 'games_by_seat': played, 'mean_plies': total_plies / games}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--sizes', type=int, nargs='+', default=[5, 6, 7, 8, 9])
    ap.add_argument('--players', type=int, nargs='+', default=[3, 4, 5])
    ap.add_argument('--pairs', nargs='+', default=['greedy,random', 'random,greedy', 'greedy,greedy'])
    ap.add_argument('--games', type=int, default=600)
    ap.add_argument('--workers', type=int, default=8)
    ap.add_argument('--out', help='結果の JSON の保存先')
    args = ap.parse_args()

    tasks = []
    for i, pair in enumerate(args.pairs):
        test, opp = pair.split(',')
        for size in args.sizes:
            for n in args.players:
                tasks.append((size, n, test, opp, args.games, 100_000 * i + 1000 * size + 10 * n))
    with ProcessPoolExecutor(args.workers) as pool:
        results = list(pool.map(run, tasks))

    print(f'評価するボット 1 人 + 相手 N−1 人、各 {args.games} 局。勝率 [95% 区間] (勝率比)')
    for pair in args.pairs:
        test, opp = pair.split(',')
        print(f'\n{test} 1 人 vs {opp}')
        print('size  ' + ''.join(f'{f"{n} 人":>24}' for n in args.players) + '   平均手数')
        for size in args.sizes:
            row = [r for r in results if r['size'] == size and r['test'] == test and r['opp'] == opp]
            cells = []
            for r in sorted(row, key=lambda r: r['players']):
                p = r['wins'] / r['games']
                half = 1.96 * math.sqrt(p * (1 - p) / r['games'])
                cells.append(f'{100 * p:5.1f}% [{100 * (p - half):4.1f}-{100 * (p + half):4.1f}] ({p * r["players"]:.2f})')
            plies = '/'.join(f'{r["mean_plies"]:.0f}' for r in sorted(row, key=lambda r: r['players']))
            print(f'{size}x{size}  ' + ''.join(f'{c:>24}' for c in cells) + f'   {plies}')
    if args.out:
        with open(args.out, 'w') as f:
            json.dump(results, f, ensure_ascii=False, indent=1)


if __name__ == '__main__':
    main()
