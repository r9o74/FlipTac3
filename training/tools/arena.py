# ボット同士の総当たり戦。両者の初手 (外周) はランダムにして対局を散らす。
# 使い方: uv run python tools/arena.py 5 random lv1 lv2 lv3 ab0.05 solver --games 50
#   ボット名: random / lv1 / lv2 / lv3 / ab<秒> / solver / nn:<チェックポイント>:<シミュレーション数>
#   --games: 1組あたり、先手・後手それぞれの対局数

import argparse
import itertools
from concurrent.futures import ProcessPoolExecutor

import torch

from fliptac.bots import AlphaBetaBot, Lv1Bot, Lv2Bot, Lv3Bot, MctsBot, RandomBot, SolverBot
from fliptac.engine import I_TURN, I_WINNER, apply_move, is_valid, new_state


def make_bot(name, size, seed):
    if name == 'random':
        return RandomBot(seed)
    if name == 'lv1':
        return Lv1Bot(seed)
    if name == 'lv2':
        return Lv2Bot(seed)
    if name == 'lv3':
        return Lv3Bot(size, seed)
    if name == 'solver':
        return SolverBot(size, seed, random_first=True)
    if name.startswith('ab'):
        return AlphaBetaBot(size, time_limit=float(name[2:]), seed=seed)
    if name.startswith('nn:'):
        path, _, sims = name[3:].rpartition(':')
        if not path or not sims.isdigit():
            path, sims = name[3:], '128'
        torch.set_num_threads(1)
        return MctsBot(path, size, sims=int(sims), seed=seed)
    raise ValueError(name)


def play(bot_x, bot_o, size):
    s = new_state(size)
    bots = (bot_x, bot_o)
    while s[I_WINNER] < 0:
        m = bots[s[I_TURN]].choose(s)
        assert is_valid(s, s[I_TURN], m)
        s = apply_move(s, m)
    return int(s[I_WINNER])


def run_pair(args):
    # a が先手で games 局、b が先手で games 局。a の勝ち数を (先手時, 後手時) で返す
    size, a, b, games, seed = args
    bot_a, bot_b = make_bot(a, size, seed), make_bot(b, size, seed + 1)
    wins_as_x = sum(play(bot_a, bot_b, size) == 0 for _ in range(games))
    wins_as_o = sum(play(bot_b, bot_a, size) == 1 for _ in range(games))
    return a, b, wins_as_x, wins_as_o


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('size', type=int)
    ap.add_argument('bots', nargs='+')
    ap.add_argument('--games', type=int, default=50)
    ap.add_argument('--workers', type=int, default=8)
    args = ap.parse_args()

    names = args.bots
    tasks = [(args.size, a, b, args.games, 1000 * i)
             for i, (a, b) in enumerate(itertools.combinations(names, 2))]
    # rate[a][b] = (a が先手での勝率, a が後手での勝率)
    rate = {a: {} for a in names}
    with ProcessPoolExecutor(args.workers) as pool:
        for a, b, wx, wo in pool.map(run_pair, tasks):
            g = args.games
            rate[a][b] = (wx / g, wo / g)
            rate[b][a] = ((g - wo) / g, (g - wx) / g)

    print(f'{args.size}x{args.size}  行のボットの勝率 (先手時/後手時)、各 {args.games} 局')
    w = max(len(n) for n in names) + 1
    print(' ' * w + ''.join(f'{n:>11}' for n in names) + f'{"total":>9}')
    for a in names:
        cells = []
        for b in names:
            cells.append(f'{"-":>11}' if a == b else f'{rate[a][b][0]:>5.0%}/{rate[a][b][1]:<4.0%}'.rjust(11))
        total = sum(x + y for x, y in rate[a].values()) / (2 * len(rate[a]))
        print(f'{a:<{w}}' + ''.join(cells) + f'{total:>9.0%}')


if __name__ == '__main__':
    main()
