"""実験: 盤面サイズごとの学習の計算時間 (この Mac で計測)。

(a) 自己対戦: 学習と同じ設定 (MPS、同時 256 局、MCTS 128 回、ランダム手 5%) で 512 局を作る時間。
    NN の評価にかかった時間 (GPU) と、それ以外 (MCTS の木の操作など、CPU 1 スレッド) を分けて測る。
(b) 学習: (a) の局面で tools/train.py の train_steps を 80 ステップ (バッチ 512、対称変換・バッチ作成を含む) 回す時間。
(c) 1 反復 (自己対戦 512 局 + 学習 80 ステップ) の時間 = (a) + (b)。5×5 の実際の学習 (runs/5x5_b/log.jsonl) と比べて確かめる。

ネットワークは 5×5 の学習済みモデルと同じ大きさ (48ch × 4 ブロック)。計算時間は重みの値によらない。
使い方: uv run python tools/exp_compute.py [--sizes 5 7 9 11 13 15] [--games 512]
出力: ../experiments/compute.json"""
import argparse
import json
import platform
import sys
import time
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import torch

from fliptac.features import symmetry_perms
from fliptac.model import Net
from fliptac.selfplay import ReplayBuffer, SelfPlayConfig, TorchEvaluator, seed_numba, self_play

sys.path.insert(0, str(Path(__file__).resolve().parent))
from train import train_steps  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
MODEL = Path(__file__).resolve().parents[1] / 'runs' / '5x5_b' / 'model_0060.pt'
OUT = ROOT / 'experiments' / 'compute.json'


class TimedEvaluator(TorchEvaluator):
    """NN の評価にかかった時間 (GPU との同期を含む) と回数を数える。"""

    def __init__(self, model, device):
        super().__init__(model, device)
        self.seconds = 0.0
        self.calls = 0
        self.positions = 0

    def __call__(self, feat):
        t = time.perf_counter()
        out = super().__call__(feat)  # .cpu() で同期するので、ここまでで GPU の計算が終わっている
        self.seconds += time.perf_counter() - t
        self.calls += 1
        self.positions += len(feat)
        return out


def load_model(device):
    ckpt = torch.load(MODEL, map_location='cpu', weights_only=False)
    model = Net(**ckpt['net_config'])
    model.load_state_dict(ckpt['model'])
    return model.to(device)


def bench_selfplay(model, device, size, games, parallel, sims):
    model.eval()
    rng = np.random.default_rng(size)
    seed_numba(size)
    cfg = SelfPlayConfig(size=size, n_parallel=parallel, sims=sims, random_move_prob=0.05)
    # 準備運転 (numba のコンパイル済みキャッシュの読み込み、MPS の初期化)
    self_play(TorchEvaluator(model, device), SelfPlayConfig(size=size, n_parallel=4, sims=8), 4, rng)
    ev = TimedEvaluator(model, device)
    t = time.perf_counter()
    records = self_play(ev, cfg, games, rng)
    elapsed = time.perf_counter() - t
    plies = [len(r.zs) for r in records]
    return records, {
        'games': len(records), 'elapsed_s': elapsed, 'positions': int(sum(plies)),
        'mean_plies': float(np.mean(plies)), 'games_per_hour': len(records) / elapsed * 3600,
        'positions_per_s': sum(plies) / elapsed, 'nn_s': ev.seconds, 'nn_calls': ev.calls,
        'nn_positions': ev.positions, 'other_s': elapsed - ev.seconds,
        'x_win_rate': float(np.mean([r.winner == 0 for r in records])),
    }


def bench_train(model, device, size, records, batch, steps):
    """tools/train.py の train_steps (バッチ作成・対称変換を含む) で、自己対戦の局面から steps ステップ学習する時間。"""
    buffer = ReplayBuffer(150_000)
    for r in records:
        buffer.add(r)
    opt = torch.optim.AdamW(model.parameters(), lr=1e-3, weight_decay=1e-4)
    perms = symmetry_perms(size)
    rng = np.random.default_rng(0)
    sync = torch.mps.synchronize if device == 'mps' else (lambda: None)
    warm = SimpleNamespace(steps=3, batch=batch, size=size)
    train_steps(model, opt, buffer, warm, perms, rng, device)
    sync()
    t = time.perf_counter()
    train_steps(model, opt, buffer, SimpleNamespace(steps=steps, batch=batch, size=size), perms, rng, device)
    sync()
    elapsed = time.perf_counter() - t
    return {'s': elapsed, 'step_s': elapsed / steps}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--sizes', type=int, nargs='+', default=[5, 7, 9, 11, 13, 15])
    ap.add_argument('--games', type=int, default=512)
    ap.add_argument('--parallel', type=int, default=256)
    ap.add_argument('--sims', type=int, default=128)
    ap.add_argument('--batch', type=int, default=512)
    ap.add_argument('--steps-per-iter', type=int, default=80)
    ap.add_argument('--out', type=Path, default=OUT)
    args = ap.parse_args()
    device = 'mps' if torch.backends.mps.is_available() else 'cpu'
    rows = []
    for size in args.sizes:
        model = load_model(device)
        records, sp = bench_selfplay(model, device, size, args.games, args.parallel, args.sims)
        tr = bench_train(model, device, size, records, args.batch, args.steps_per_iter)
        iter_s = sp['elapsed_s'] * (512 / sp['games']) + tr['s']
        row = {'size': size, **{f'selfplay_{k}': v for k, v in sp.items()}, **{f'train_{k}': v for k, v in tr.items()},
               'iteration_s': iter_s}
        rows.append(row)
        print(f'{size}x{size}: self-play {sp["games"]} games {sp["elapsed_s"]:.0f}s '
              f'({sp["games_per_hour"]:,.0f} games/h, {sp["positions_per_s"]:.0f} pos/s, '
              f'{sp["mean_plies"]:.1f} plies, NN {sp["nn_s"] / sp["elapsed_s"]:.0%}), '
              f'train {args.steps_per_iter} steps {tr["s"]:.1f}s, iteration {iter_s / 60:.1f} min', flush=True)
    args.out.parent.mkdir(exist_ok=True)
    args.out.write_text(json.dumps({
        'device': device, 'machine': platform.platform(), 'processor': platform.processor(),
        'torch': torch.__version__, 'games': args.games, 'parallel': args.parallel, 'sims': args.sims,
        'batch': args.batch, 'steps_per_iter': args.steps_per_iter, 'rows': rows}, indent=1))
    print('wrote', args.out)


if __name__ == '__main__':
    main()
