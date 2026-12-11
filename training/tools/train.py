# AlphaZero 方式の学習ループ: 自己対戦 → リプレイバッファ → 学習 → (定期的に) 評価・保存
# 使い方: uv run python tools/train.py --run runs/5x5_a [--iters 100]
# 同じ --run で再実行すると latest.pt から再開する。Colab では --run を Google Drive 上のパスにする。

import argparse
import dataclasses
import json
import time
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F

from fliptac.bots import AlphaBetaBot, SolverBot
from fliptac.engine import N_CELLS
from fliptac.evaluate import eval_on_set, play_match
from fliptac.features import NUM_PLANES, P_MY_LEGAL, encode_batch, pi_to_grid, symmetry_perms, transform_batch
from fliptac.model import Net, masked_logits
from fliptac.selfplay import ReplayBuffer, SelfPlayConfig, TorchEvaluator, seed_numba, self_play

RESULTS = Path(__file__).parent.parent / 'results'


def default_device():
    if torch.cuda.is_available():
        return 'cuda'
    if torch.backends.mps.is_available():
        return 'mps'
    return 'cpu'


def make_batch(states, pis, zs, vmask, size, perms, rng, device):
    # ランダムな対称変換を局面ごとにかけてから入力を作る
    sym = rng.integers(len(perms), size=len(states))
    states, pis = transform_batch(states, pis, perms, sym)
    feat = np.zeros((len(states), NUM_PLANES, size, size), dtype=np.float32)
    encode_batch(states, feat)
    target = np.zeros((len(states), size * size), dtype=np.float32)
    pi_to_grid(pis, size, target)
    legal = feat[:, P_MY_LEGAL].reshape(len(states), -1)
    to = lambda a: torch.from_numpy(a).to(device)
    return to(feat), to(target), to(legal), to(zs), to(vmask)


def train_steps(model, opt, buffer, args, perms, rng, device):
    model.train()
    totals = np.zeros(2)
    for _ in range(args.steps):
        x, target, legal, z, vmask = make_batch(*buffer.sample(args.batch, rng), args.size, perms, rng, device)
        logits, value = model(x)
        logp = F.log_softmax(masked_logits(logits, legal), dim=1)
        policy_loss = -(target * logp).sum(1).mean()
        value_loss = (vmask * (value - z) ** 2).sum() / vmask.sum().clamp(min=1)
        loss = policy_loss + value_loss
        opt.zero_grad()
        loss.backward()
        opt.step()
        totals += [policy_loss.item(), value_loss.item()]
    return totals / args.steps


def evaluate(model, args, device, eval_set, rng):
    model.eval()
    evaluator = TorchEvaluator(model, device)
    result = {}
    if eval_set is not None:
        result.update(eval_on_set(evaluator, eval_set, mcts_sims=args.sims))
    opponents = [AlphaBetaBot(args.size, time_limit=0.05, seed=1)]
    if args.size <= 5:
        opponents.append(SolverBot(args.size, seed=2, random_first=True))
    for opp in opponents:
        wx, wo = play_match(evaluator, opp, args.size, args.sims, args.eval_games, rng)
        result[f'vs_{opp.name}'] = [wx / args.eval_games, wo / args.eval_games]
    return result


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--run', required=True, help='チェックポイントとログの保存先')
    ap.add_argument('--size', type=int, default=5)
    ap.add_argument('--iters', type=int, default=100)
    ap.add_argument('--games', type=int, default=512, help='1反復あたりの自己対戦の局数')
    ap.add_argument('--parallel', type=int, default=256)
    ap.add_argument('--sims', type=int, default=128)
    ap.add_argument('--channels', type=int, default=48)
    ap.add_argument('--blocks', type=int, default=4)
    ap.add_argument('--buffer', type=int, default=150_000)
    ap.add_argument('--batch', type=int, default=512)
    ap.add_argument('--steps', type=int, default=80, help='1反復あたりの学習ステップ数')
    ap.add_argument('--lr', type=float, default=2e-3)
    ap.add_argument('--weight-decay', type=float, default=1e-4)
    ap.add_argument('--random-move-prob', type=float, default=0.0,
                    help='自己対戦の各手でランダムな合法手を打つ確率')
    ap.add_argument('--init', help='重みの初期値にするチェックポイント (新しい --run を始めるときのみ使う)')
    ap.add_argument('--eval-every', type=int, default=5)
    ap.add_argument('--eval-games', type=int, default=20, help='評価対局の局数 (先手・後手それぞれ)')
    ap.add_argument('--device', default=default_device())
    ap.add_argument('--seed', type=int, default=0)
    args = ap.parse_args()

    run = Path(args.run)
    run.mkdir(parents=True, exist_ok=True)
    device = args.device
    torch.manual_seed(args.seed)
    rng = np.random.default_rng(args.seed)
    seed_numba(args.seed)

    model = Net(channels=args.channels, blocks=args.blocks).to(device)
    opt = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=args.weight_decay)
    buffer = ReplayBuffer(args.buffer)
    start = 0
    if (run / 'latest.pt').exists():
        ckpt = torch.load(run / 'latest.pt', map_location=device, weights_only=False)
        model.load_state_dict(ckpt['model'])
        opt.load_state_dict(ckpt['opt'])
        start = ckpt['iteration']
        if (run / 'buffer.npz').exists():
            buffer.load_state_dict(dict(np.load(run / 'buffer.npz')))
        rng = np.random.default_rng(args.seed + start)
        seed_numba(args.seed + start)
        print(f'resumed from iteration {start} (buffer {buffer.size:,})')
    elif args.init:
        init = torch.load(args.init, map_location=device, weights_only=False)
        assert init['net_config'] == model.config, f'network mismatch: {init["net_config"]}'
        model.load_state_dict(init['model'])
        print(f'initialized from {args.init}')
    (run / 'config.json').write_text(json.dumps(vars(args), indent=2))

    eval_path = RESULTS / f'eval_{args.size}.npz'
    eval_set = dict(np.load(eval_path)) if eval_path.exists() else None
    perms = symmetry_perms(args.size)
    sp_cfg = SelfPlayConfig(size=args.size, n_parallel=args.parallel, sims=args.sims,
                            random_move_prob=args.random_move_prob)

    def save(iteration, with_buffer):
        ckpt = {'model': model.state_dict(), 'opt': opt.state_dict(), 'iteration': iteration,
                'net_config': model.config, 'args': vars(args)}
        torch.save(ckpt, run / 'latest.tmp')
        (run / 'latest.tmp').replace(run / 'latest.pt')
        if with_buffer:
            np.savez(run / 'buffer.tmp.npz', **buffer.state_dict())
            (run / 'buffer.tmp.npz').replace(run / 'buffer.npz')

    for it in range(start + 1, args.iters + 1):
        t0 = time.perf_counter()
        model.eval()
        records = self_play(TorchEvaluator(model, device), sp_cfg, args.games, rng)
        for rec in records:
            buffer.add(rec)
        t1 = time.perf_counter()
        policy_loss, value_loss = train_steps(model, opt, buffer, args, perms, rng, device)
        t2 = time.perf_counter()

        log = {
            'iteration': it,
            'positions': int(sum(len(r.zs) for r in records)),
            'x_win_rate': float(np.mean([r.winner == 0 for r in records])),
            'avg_plies': float(np.mean([len(r.zs) for r in records])),
            'policy_loss': round(float(policy_loss), 4),
            'value_loss': round(float(value_loss), 4),
            'selfplay_s': round(t1 - t0, 1),
            'train_s': round(t2 - t1, 1),
        }
        is_eval = it % args.eval_every == 0 or it == args.iters
        if is_eval:
            log.update(evaluate(model, args, device, eval_set, rng))
            log['eval_s'] = round(time.perf_counter() - t2, 1)
            torch.save({'model': model.state_dict(), 'net_config': model.config, 'iteration': it},
                       run / f'model_{it:04d}.pt')
        save(it, with_buffer=is_eval)
        with open(run / 'log.jsonl', 'a') as f:
            f.write(json.dumps(log) + '\n')
        print(json.dumps(log, ensure_ascii=False), flush=True)


if __name__ == '__main__':
    main()
