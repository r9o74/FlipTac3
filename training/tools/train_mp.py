# 多人数戦の学習ループ (再開可能)。MULTIPLAYER.md 参照。
# 使い方:
#   uv run python tools/train_mp.py --run runs/mp5_a --size 5 --init runs/5x5_b/model_0060.pt
#   同じ --run で再実行すると続きから。--iters を増やせば延長。
# --init は 2 人用 (Net) なら from_two_player で移植、多人数用 (NetMP) ならそのまま読み込む。

import argparse
import json
import time
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F

from fliptac.bots_mp import GreedyBot
from fliptac.engine_mp import MAX_PLAYERS
from fliptac.evaluate_mp import ZERO_SHOT, BotAgent, MctsAgent, play_matches
from fliptac.features_mp import NUM_PLANES, P_MY_LEGAL, P_ON_BOARD, encode_batch, pi_to_grid, symmetry_perms, \
    transform_batch, transform_cells
from fliptac.model_mp import NetMP, TorchEvaluatorMP, alive_mask, from_two_player
from fliptac.selfplay_mp import ReplayBufferMP, SelfPlayConfigMP, relative_targets, seed_numba, self_play


def default_device():
    if torch.backends.mps.is_available():
        return 'mps'
    return 'cuda' if torch.cuda.is_available() else 'cpu'


def load_init(path, config, device):
    ckpt = torch.load(path, map_location='cpu', weights_only=False)
    if ckpt.get('kind') == 'mp':
        assert ckpt['net_config'] == config, f'network mismatch: {ckpt["net_config"]}'
        net = NetMP(**config)
        net.load_state_dict(ckpt['model'])
    else:
        assert ckpt['net_config'] == config, f'network mismatch: {ckpt["net_config"]}'
        net = from_two_player(ckpt['model'], config)
    return net.to(device)


def make_batch(batch, size, perms, rng, device):
    states, pis, board = batch['states'], batch['pis'], batch['board']
    sym = rng.integers(len(perms), size=len(states))
    states, pis = transform_batch(states, pis, perms, sym)
    board = board.copy()
    for k in np.unique(sym):
        sel = sym == k
        board[sel] = transform_cells(board[sel], perms[k])
    feat = np.zeros((len(states), NUM_PLANES, size, size), dtype=np.float32)
    encode_batch(states, feat)
    grid = np.zeros((len(states), size * size), dtype=np.float32)
    pi_to_grid(pis, size, grid)
    win_t, place_t, place_mask, own_t = relative_targets(states, batch['winner'], batch['place'], board)
    own_grid = own_t.reshape(-1, 16, 16)[:, :size, :size].reshape(len(states), -1)
    t = lambda a, dt=torch.float32: torch.from_numpy(np.ascontiguousarray(a)).to(device, dt)  # noqa: E731
    return (t(feat), t(grid), t(win_t, torch.long), t(place_t), t(place_mask), t(own_grid, torch.long),
            t(batch['vmask']))


def losses(model, feat, pi, win_t, place_t, place_mask, own_t, vmask):
    logits, win, place, own = model.forward_train(feat)
    legal = feat[:, P_MY_LEGAL].flatten(1)
    logp = torch.log_softmax(logits.masked_fill(legal == 0, -1e9), dim=1)
    policy_loss = -(pi * logp).sum(1).mean()

    vsum = vmask.sum().clamp(min=1)
    alive = alive_mask(feat)
    win_logp = torch.log_softmax(win.masked_fill(alive == 0, -1e9), dim=1)
    win_loss = -(win_logp.gather(1, win_t[:, None]).squeeze(1) * vmask).sum() / vsum
    place_loss = ((((place - place_t) ** 2) * place_mask).sum(1) * vmask).sum() / vsum

    on_board = feat[:, P_ON_BOARD].flatten(1)
    own_ce = F.cross_entropy(own, own_t, reduction='none')            # [B, cells]
    own_loss = (((own_ce * on_board).sum(1) / on_board.sum(1)) * vmask).sum() / vsum
    return policy_loss, win_loss, place_loss, own_loss


def train_steps(model, opt, sched, buffer, args, perms, rng, device):
    model.train()
    totals = np.zeros(4)
    for _ in range(args.steps):
        batch = make_batch(buffer.sample(args.batch, rng), args.size, perms, rng, device)
        pl, wl, ql, ol = losses(model, *batch)
        loss = pl + wl + args.w_place * ql + args.w_own * ol
        opt.zero_grad()
        loss.backward()
        opt.step()
        sched.step()
        totals += [pl.item(), wl.item(), ql.item(), ol.item()]
    return totals / args.steps


_zs_cache = {}


def evaluate(model, args, device, rng):
    """現在のモデル (MCTS) 1 人 + 相手 N−1 人。相手は greedy と、ゼロショット (2 人用モデル + 同じ MCTS)"""
    model.eval()
    ev = TorchEvaluatorMP(model, device, args.lam)
    out = {}
    opps = {'greedy': lambda: BotAgent(GreedyBot(int(rng.integers(1 << 30))))}
    if args.size in ZERO_SHOT:
        if 'zs' not in _zs_cache:
            _zs_cache['zs'] = load_init(ZERO_SHOT[args.size], model.config, device).eval()
        zs_ev = TorchEvaluatorMP(_zs_cache['zs'], device, args.lam)
        opps['zs'] = lambda: MctsAgent(zs_ev, args.size, args.eval_games, sims=args.eval_sims)
    for name, make_opp in opps.items():
        for n in args.players:
            test = MctsAgent(ev, args.size, args.eval_games, sims=args.eval_sims)
            r = play_matches(test, make_opp(), args.size, n, args.eval_games, rng)
            out[f'vs_{name}_{n}p'] = round(r['wins'] / r['games'] * n, 3)
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--run', required=True)
    ap.add_argument('--size', type=int, default=5)
    ap.add_argument('--players', type=int, nargs='+', default=[3, 4, 5])
    ap.add_argument('--iters', type=int, default=100)
    ap.add_argument('--games', type=int, default=512, help='1 反復あたりの自己対戦の局数')
    ap.add_argument('--parallel', type=int, default=256)
    ap.add_argument('--sims', type=int, default=128)
    ap.add_argument('--c-puct', type=float, default=0.75)
    ap.add_argument('--fpu', type=float, default=0.1)
    ap.add_argument('--lam', type=float, default=0.1)
    ap.add_argument('--random-first-prob', type=float, default=0.7)
    ap.add_argument('--random-game-frac', type=float, default=0.3)
    ap.add_argument('--random-move-prob', type=float, default=0.05)
    ap.add_argument('--channels', type=int, default=48)
    ap.add_argument('--blocks', type=int, default=4)
    ap.add_argument('--buffer', type=int, default=150_000)
    ap.add_argument('--batch', type=int, default=512)
    ap.add_argument('--steps', type=int, default=80)
    ap.add_argument('--lr', type=float, default=2e-3)
    ap.add_argument('--warmup-steps', type=int, default=400, help='学習率を 0 から線形に上げるステップ数')
    ap.add_argument('--weight-decay', type=float, default=1e-4)
    ap.add_argument('--w-place', type=float, default=1.0)
    ap.add_argument('--w-own', type=float, default=0.5)
    ap.add_argument('--init', help='初期値のチェックポイント (新しい --run を始めるときのみ)')
    ap.add_argument('--eval-every', type=int, default=5)
    ap.add_argument('--eval-games', type=int, default=150)
    ap.add_argument('--eval-sims', type=int, default=128)
    ap.add_argument('--device', default=default_device())
    ap.add_argument('--seed', type=int, default=0)
    args = ap.parse_args()

    run = Path(args.run)
    run.mkdir(parents=True, exist_ok=True)
    device = args.device
    torch.manual_seed(args.seed)
    rng = np.random.default_rng(args.seed)
    seed_numba(args.seed)

    config = {'channels': args.channels, 'blocks': args.blocks, 'head_channels': 32}
    model = NetMP(**config).to(device)
    opt = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=args.weight_decay)
    sched = torch.optim.lr_scheduler.LambdaLR(opt, lambda step: min(1.0, (step + 1) / args.warmup_steps))
    buffer = ReplayBufferMP(args.buffer)
    start = 0
    if (run / 'latest.pt').exists():
        ckpt = torch.load(run / 'latest.pt', map_location=device, weights_only=False)
        model.load_state_dict(ckpt['model'])
        opt.load_state_dict(ckpt['opt'])
        sched.load_state_dict(ckpt['sched'])
        # 再開時に --lr を変えたらそれを使う (opt・sched の状態は保存時の学習率を持っているため上書きする)
        if sched.base_lrs[0] != args.lr:
            print(f'lr {sched.base_lrs[0]:g} -> {args.lr:g}')
            sched.base_lrs = [args.lr] * len(opt.param_groups)
            for g in opt.param_groups:
                g['initial_lr'] = args.lr
                g['lr'] = args.lr * min(1.0, (sched.last_epoch + 1) / args.warmup_steps)
        start = ckpt['iteration']
        if (run / 'buffer.npz').exists():
            buffer.load_state_dict(dict(np.load(run / 'buffer.npz')))
        rng = np.random.default_rng(args.seed + start)
        seed_numba(args.seed + start)
        print(f'resumed from iteration {start} (buffer {buffer.size:,})')
    elif args.init:
        model = load_init(args.init, config, device)
        opt = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=args.weight_decay)
        sched = torch.optim.lr_scheduler.LambdaLR(opt, lambda step: min(1.0, (step + 1) / args.warmup_steps))
        print(f'initialized from {args.init}')
    (run / 'config.json').write_text(json.dumps(vars(args), indent=2))

    perms = symmetry_perms(args.size)
    sp_cfg = SelfPlayConfigMP(size=args.size, players=tuple(args.players), n_parallel=args.parallel, sims=args.sims,
                              c_puct=args.c_puct, fpu_reduction=args.fpu, lam=args.lam,
                              random_first_prob=args.random_first_prob, random_game_frac=args.random_game_frac,
                              random_move_prob=args.random_move_prob)

    def save(iteration, with_buffer):
        ckpt = {'kind': 'mp', 'model': model.state_dict(), 'opt': opt.state_dict(), 'sched': sched.state_dict(),
                'iteration': iteration, 'net_config': model.config, 'args': vars(args)}
        torch.save(ckpt, run / 'latest.tmp')
        (run / 'latest.tmp').replace(run / 'latest.pt')
        if with_buffer:
            np.savez(run / 'buffer.tmp.npz', **buffer.state_dict())
            (run / 'buffer.tmp.npz').replace(run / 'buffer.npz')

    if start == 0:
        # 学習前 (反復 0) の評価。ゼロショットとの比較の基準
        t0 = time.perf_counter()
        log = {'iteration': 0, **evaluate(model, args, device, rng), 'eval_s': round(time.perf_counter() - t0, 1)}
        with open(run / 'log.jsonl', 'a') as f:
            f.write(json.dumps(log) + '\n')
        print(json.dumps(log, ensure_ascii=False), flush=True)

    for it in range(start + 1, args.iters + 1):
        t0 = time.perf_counter()
        model.eval()
        records = self_play(TorchEvaluatorMP(model, device, args.lam), sp_cfg, args.games, rng)
        for rec in records:
            buffer.add(rec)
        t1 = time.perf_counter()
        pl, wl, ql, ol = train_steps(model, opt, sched, buffer, args, perms, rng, device)
        t2 = time.perf_counter()

        seat0 = {n: [r.winner == 0 for r in records if r.n_players == n] for n in args.players}
        log = {
            'iteration': it,
            'positions': int(sum(len(r.vmask) for r in records)),
            'avg_plies': round(float(np.mean([len(r.vmask) for r in records])), 2),
            'value_frac': round(float(np.mean(np.concatenate([r.vmask for r in records]))), 3),
            'seat0_win': {n: round(float(np.mean(v)), 3) for n, v in seat0.items() if v},
            'policy_loss': round(float(pl), 4),
            'win_loss': round(float(wl), 4),
            'place_loss': round(float(ql), 4),
            'own_loss': round(float(ol), 4),
            'selfplay_s': round(t1 - t0, 1),
            'train_s': round(t2 - t1, 1),
        }
        is_eval = it % args.eval_every == 0 or it == args.iters
        if is_eval:
            log.update(evaluate(model, args, device, rng))
            log['eval_s'] = round(time.perf_counter() - t2, 1)
            torch.save({'kind': 'mp', 'model': model.state_dict(), 'net_config': model.config, 'iteration': it},
                       run / f'model_{it:04d}.pt')
        save(it, with_buffer=is_eval)
        with open(run / 'log.jsonl', 'a') as f:
            f.write(json.dumps(log) + '\n')
        print(json.dumps(log, ensure_ascii=False), flush=True)


if __name__ == '__main__':
    main()
