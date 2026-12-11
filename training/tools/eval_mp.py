# 多人数戦の評価 (NN の打ち手を含む。対局をまとめて進めるので arena_mp.py より速い)。
# 評価する打ち手 1 人 + 相手 N−1 人で、席を入れ替えながら勝率比 (勝率 ÷ 1/N) を測る。
#
# 使い方:
#   uv run python tools/eval_mp.py --sizes 5 7 --players 3 4 5 --games 300 --opp greedy \
#       --test mcts:zs:sims=128 mcts:zs:sims=128,c=0.5 policy:zs
# 打ち手の書き方:
#   random / greedy
#   policy:<ckpt>                      方策の最大の手
#   mcts:<ckpt>[:k=v,k=v...]           MCTS。k は sims (既定 128) / c (c_puct、0.75) / fpu (0.1) / lam (λ、0.1)
#   <ckpt> は zs (同サイズの 2 人用モデルのゼロショット。fliptac/evaluate_mp.py の ZERO_SHOT) か、
#   チェックポイントのパス ({size} はサイズに置き換わる)

import argparse
import json
import math
import time

import numpy as np
import torch

from fliptac.bots_mp import GreedyBot, RandomBot, load_net
from fliptac.evaluate_mp import ZERO_SHOT, BotAgent, MctsAgent, PolicyAgent, play_matches
from fliptac.model_mp import TorchEvaluatorMP


def default_device():
    return 'mps' if torch.backends.mps.is_available() else 'cpu'


_nets = {}


def evaluator_for(ckpt, size, device, lam):
    path = str(ZERO_SHOT[size]) if ckpt == 'zs' else ckpt.format(size=size)
    if path not in _nets:
        _nets[path] = load_net(path, device)
    return TorchEvaluatorMP(_nets[path], device, lam)


def make_agent(spec, size, n_games, device, seed):
    if spec == 'random':
        return BotAgent(RandomBot(seed))
    if spec == 'greedy':
        return BotAgent(GreedyBot(seed))
    kind, _, rest = spec.partition(':')
    ckpt, _, opts = rest.partition(':')
    kv = dict(o.split('=') for o in opts.split(',') if o)
    lam = float(kv.get('lam', 0.1))
    ev = evaluator_for(ckpt, size, device, lam)
    if kind == 'policy':
        return PolicyAgent(ev, size, name=spec)
    if kind == 'mcts':
        return MctsAgent(ev, size, n_games, sims=int(kv.get('sims', 128)), c_puct=float(kv.get('c', 0.75)),
                         fpu_reduction=float(kv.get('fpu', 0.1)), lam=lam, seed=seed, name=spec)
    raise ValueError(spec)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--test', nargs='+', required=True)
    ap.add_argument('--opp', default='greedy')
    ap.add_argument('--sizes', type=int, nargs='+', default=[5])
    ap.add_argument('--players', type=int, nargs='+', default=[3, 4, 5])
    ap.add_argument('--games', type=int, default=300)
    ap.add_argument('--device', default=default_device())
    ap.add_argument('--seed', type=int, default=0)
    ap.add_argument('--out', help='結果を追記する JSON Lines ファイル')
    args = ap.parse_args()

    print(f'相手 {args.opp} × (N−1)、各 {args.games} 局。勝率比 (勝率 ÷ 1/N) [95% 区間]')
    for size in args.sizes:
        for spec in args.test:
            cells = []
            t0 = time.perf_counter()
            for n in args.players:
                rng = np.random.default_rng(args.seed + 100 * size + n)
                test = make_agent(spec, size, args.games, args.device, args.seed + 1)
                opp = make_agent(args.opp, size, args.games, args.device, args.seed + 2)
                r = play_matches(test, opp, size, n, args.games, rng)
                p = r['wins'] / r['games']
                half = 1.96 * math.sqrt(p * (1 - p) / r['games'])
                cells.append(f'{n}人 {p * n:.2f} [{(p - half) * n:.2f}-{(p + half) * n:.2f}]')
                if args.out:
                    with open(args.out, 'a') as f:
                        f.write(json.dumps({'size': size, 'players': n, 'test': spec, 'opp': args.opp, **r}) + '\n')
            print(f'{size}x{size} {spec:<40} ' + '  '.join(cells) + f'  ({time.perf_counter() - t0:.0f} 秒)',
                  flush=True)


if __name__ == '__main__':
    main()
