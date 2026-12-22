"""多人数戦の形勢の較正: results/winrate_mp_<size>.npz から、ネットワークの勝率ロジット → 表示する勝率 の
温度を当てはめる。

モデル: 勝つ可能性のある席 (脱落していなくて置けるマスがある) だけで softmax(ロジット / T)。
  T は盤面サイズごとの定数。比較のために、空きマスの割合や人数で変える式 (FORMS) も当てはめて表示する
  (2026-12-23 の時点では、定数と差が無かった)。
MOVER_BIAS_SIZES のサイズは、手番の席のロジットに定数 b を足してから T で割る (b も当てはめる)。ネットが手番の席を
  高く (低く) 見積もる偏りの補正。
対局単位で学習用 3/4 と検証用 1/4 に分け、検証用の対数損失と較正誤差 (ECE) で比べる。
比較の基準: T = 1 (ネットそのまま) と、勝てる席の均等割り。

使い方: uv run python tools/winrate_mp_fit.py 5 6 7 8 9 [--js ../js/winrate-mp-params.js]"""
import argparse
import json
from pathlib import Path

import numpy as np
import torch

RESULTS = Path(__file__).resolve().parent.parent / 'results'
MAX_PROB = 0.95  # js/gameConfig.js の WIN_PROB.max (表示の上限。指標の計算に使う)
# 手番の偏りを補正するサイズ。7×7 (mp7_a) は手番の席の勝率を実際より 2.5pt 高く出す。他のサイズは効果がほぼ無いので入れない
MOVER_BIAS_SIZES = (7,)

# 名前 → (特徴量の関数, 特徴量の数)。T = exp(特徴量 · w)。f: 空きマスの割合、n: 人数 (3〜5)
FORMS = {
    'const': (lambda f, n: np.stack([np.ones_like(f)], 1), 1),
    'empty': (lambda f, n: np.stack([np.ones_like(f), f], 1), 2),
    'players': (lambda f, n: np.stack([n == 3, n == 4, n == 5], 1).astype(np.float64), 3),
    'empty,players': (lambda f, n: np.stack([np.ones_like(f), f, n == 4, n == 5], 1).astype(np.float64), 4),
}


def load(size):
    d = np.load(RESULTS / f'winrate_mp_{size}.npz')
    return {
        'logits': d['logits'].astype(np.float64), 'can': d['can'].astype(bool), 'winner': d['winner'],
        'f': d['empties'] / (size * size), 'n': d['players'], 'test': d['game'] % 4 == 0,
    }


def log_probs(logits, can, temperature):
    z = torch.where(can, logits / temperature[:, None], torch.tensor(-1e9, dtype=torch.float64))
    return torch.log_softmax(z, 1)


def shifted(logits, mover_bias):
    """手番の席 (相対席 0) のロジットに mover_bias を足す"""
    z = logits.clone()
    z[:, 0] = z[:, 0] + mover_bias
    return z


def fit_mover_bias(d):
    """定数の温度 T と、手番の席に足す b を一緒に当てはめる。戻り値 (T, b)"""
    train = ~d['test']
    logits, can = torch.tensor(d['logits'][train]), torch.tensor(d['can'][train])
    winner = torch.tensor(d['winner'][train].astype(np.int64))
    w = torch.zeros(2, dtype=torch.float64, requires_grad=True)
    opt = torch.optim.LBFGS([w], max_iter=200, line_search_fn='strong_wolfe', tolerance_grad=1e-10)

    def closure():
        opt.zero_grad()
        lp = log_probs(shifted(logits, w[1]), can, torch.exp(w[0]).repeat(len(winner)))
        loss = -lp[torch.arange(len(winner)), winner].mean()
        loss.backward()
        return loss

    opt.step(closure)
    w = w.detach()
    return float(torch.exp(w[0])), float(w[1])


def fit(d, form):
    features, k = FORMS[form]
    train = ~d['test']
    X = torch.tensor(features(d['f'], d['n'])[train])
    logits, can = torch.tensor(d['logits'][train]), torch.tensor(d['can'][train])
    winner = torch.tensor(d['winner'][train].astype(np.int64))
    w = torch.zeros(k, dtype=torch.float64, requires_grad=True)
    opt = torch.optim.LBFGS([w], max_iter=200, line_search_fn='strong_wolfe', tolerance_grad=1e-10)

    def closure():
        opt.zero_grad()
        lp = log_probs(logits, can, torch.exp(X @ w))
        loss = -lp[torch.arange(len(winner)), winner].mean()
        loss.backward()
        return loss

    opt.step(closure)
    return w.detach().numpy()


def predict(d, form, w, mover_bias=0.0):
    T = np.exp(FORMS[form][0](d['f'], d['n']) @ w)
    logits = shifted(torch.tensor(d['logits']), mover_bias)
    return log_probs(logits, torch.tensor(d['can']), torch.tensor(T)).exp().numpy()


def bound(p, can, mx=MAX_PROB):
    """js/winrate.js の boundProbs と同じ (勝てる席を「残っている席」とする)"""
    out = np.where(can, p, 0.0)
    n = can.sum(1)
    floor = np.where(n > 1, (1 - mx) / np.maximum(n - 1, 1), 0.0)[:, None]
    low = np.zeros_like(can)
    for _ in range(5):
        free = np.where(can & ~low, p, 0.0)
        scale = (1 - low.sum(1)[:, None] * floor) / np.maximum(free.sum(1)[:, None], 1e-300)
        out = np.where(low, floor, free * scale)
        low = low | (can & (out < floor - 1e-12))
    return out


def metrics(p, d, mask):
    p, can, winner = p[mask], d['can'][mask], d['winner'][mask]
    won = np.zeros_like(p, dtype=bool)
    won[np.arange(len(p)), winner] = True
    logloss = -np.log(np.clip(p[won], 1e-6, 1)).mean()
    q, y = p[can], won[can]
    bins = np.minimum((q * 10).astype(int), 9)
    ece = sum(abs(q[bins == b].mean() - y[bins == b].mean()) * (bins == b).mean() for b in range(10) if (bins == b).any())
    top = p.max(1)
    hit = winner == p.argmax(1)
    return {'logloss': float(logloss), 'ece': float(ece), 'top_over90': float((top >= 0.9).mean()),
            'won_when_over90': float(hit[top >= 0.9].mean()) if (top >= 0.9).any() else None}


def report(label, m, w=None):
    won = '-' if m['won_when_over90'] is None else f"{m['won_when_over90']:.3f}"
    print(f"  {label:22s} logloss {m['logloss']:.4f}  ece {m['ece']:.4f}  "
          f"90%超の局面 {m['top_over90']:.3f} (そのうち実際に勝った {won})"
          + ('' if w is None else f"  w={np.round(w, 3).tolist()}"))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('sizes', type=int, nargs='+')
    ap.add_argument('--js')
    args = ap.parse_args()
    out = {'sizes': {}}
    for size in args.sizes:
        d = load(size)
        test = d['test']
        print(f'--- {size}x{size}: {len(test)} 局面 (検証 {test.sum()})')
        even = d['can'] / d['can'].sum(1, keepdims=True)
        rows = [('均等割り', even, None), ('T=1', predict(d, 'const', np.zeros(1)), None)]
        for form in FORMS:
            w = fit(d, form)
            rows.append((form, predict(d, form, w), w))
        const_w = None
        for name, p, w in rows:
            if name == 'const':
                const_w = w
            for label, q in ((name, p), (name + ' +上下限', bound(p, d['can']))):
                m = metrics(q, d, test)
                if label == name or name in ('T=1', 'const'):
                    report(label, m, w if label == name else None)

        # 表示に使う値 (定数の温度。MOVER_BIAS_SIZES は手番の偏りの補正つき)
        temperature, mover_bias = float(np.exp(const_w[0])), 0.0
        if size in MOVER_BIAS_SIZES:
            temperature, mover_bias = fit_mover_bias(d)
        p = predict(d, 'const', np.array([np.log(temperature)]), mover_bias)
        q = bound(p, d['can'])
        if mover_bias:
            report(f'手番の補正 b={mover_bias:+.3f}', metrics(p, d, test))
            report('手番の補正 +上下限', metrics(q, d, test))
        pick = np.flatnonzero(test)[:12]  # js 側の式が同じ値を出すことを確かめるための例
        out['sizes'][str(size)] = {
            'temperature': temperature, 'moverBias': mover_bias, 'test': metrics(q, d, test),
            'examples': [{'logits': d['logits'][i].tolist(), 'can': d['can'][i].tolist(), 'p': q[i].tolist()} for i in pick],
        }
    if args.js:
        Path(args.js).write_text(
            '// 自動生成 (training/tools/winrate_mp_fit.py --js)。手で編集しない。\n'
            "// sizes[サイズ]: temperature (勝率ロジットを割る温度)、moverBias (割る前に手番の席に足す値)、test: 検証用の対局での成績、examples: js との一致の確認用\n"
            f'export const WINRATE_MP_PARAMS = {json.dumps(out, indent=1, ensure_ascii=False)};\n')
        print(f'-> {args.js}')


if __name__ == '__main__':
    main()
