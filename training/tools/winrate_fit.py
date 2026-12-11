"""形勢 (勝率) の較正: results/winrate_<size>.npz から、αβ の解析結果 → 手番のプレイヤーが勝つ確率 の変換を当てはめる。

モデル (P = sigmoid(z)):
- 読み切っていない局面: z = w · 特徴量 (評価値と空きマス数から作る。候補は UNSOLVED_FEATURES)
- 読み切った局面: 勝つ側を s (手番が勝つなら +1、負けるなら -1)、読み切った深さ (= 決着までの手数の上限) を d として
  z = s * max(0, a_s + b_s * g(d))。g は SOLVED_FORMS の候補から選ぶ。
  完全読みで勝ちでも、人間は最善を打ち続けるとは限らないので、決着まで遠いほど勝ち切れる確率は下がる。

較正に使う対局者: 合法手を知っている人間より明らかに弱い random と lv1 を含む対局は除く (EXCLUDE)。
対局単位で学習用 3/4 と検証用 1/4 に分け、検証用の対数損失・Brier スコア・較正誤差 (ECE) で比べる。

使い方: uv run python tools/winrate_fit.py 5 7 9 11 13 15 [--budgets ...] [--js ../js/winrate-params.js]"""
import argparse
import json
from pathlib import Path

import numpy as np

WIN = 30000
RESULTS = Path(__file__).resolve().parent.parent / 'results'
EXCLUDE = ('random', 'lv1')


def value_at_budget(d, budget):
    """予算 budget での反復深化の結果: (最後に完了した深さの値, その 1 つ前の深さの値, 完了した深さの数)。"""
    n = d['n_depths']
    nodes = d['nodes']
    vals = d['values']
    idx = np.arange(nodes.shape[1])[None, :]
    ok = (idx < n[:, None]) & ((nodes <= budget) | (idx == 0))
    k = ok.sum(1)
    rows = np.arange(len(k))
    last = vals[rows, k - 1].astype(np.float64)
    prev = np.where(k >= 2, vals[rows, np.maximum(k - 2, 0)], vals[rows, k - 1]).astype(np.float64)
    return last, prev, k


def fit_logistic(X, y, l2=1e-4, iters=100):
    """y ~ sigmoid(X @ w) をニュートン法で当てはめる (列ごとに標準化してから解く)。"""
    scale = np.abs(X).std(0) + 1e-9
    Z = X / scale
    w = np.zeros(X.shape[1])
    for _ in range(iters):
        p = 1 / (1 + np.exp(-np.clip(Z @ w, -30, 30)))
        g = Z.T @ (p - y) + l2 * w
        H = (Z * (p * (1 - p))[:, None]).T @ Z + l2 * np.eye(X.shape[1])
        step = np.linalg.solve(H, g)
        w -= step
        if np.abs(step).max() < 1e-10:
            break
    return w / scale


def fit_logistic_nonneg(X, y):
    """係数がすべて 0 以上の y ~ sigmoid(X @ w)。各列は評価値について増加なので、勝率が評価値について単調になる。
    負になった係数の列を 1 つずつ外して当てはめ直す。"""
    active = list(range(X.shape[1]))
    while True:
        w_act = fit_logistic(X[:, active], y)
        if (w_act >= 0).all() or len(active) == 1:
            w = np.zeros(X.shape[1])
            w[active] = np.maximum(w_act, 0)
            return w
        active.pop(int(np.argmin(w_act)))


def sigmoid(z):
    return 1 / (1 + np.exp(-np.clip(z, -30, 30)))


def metrics(p, y):
    p = np.clip(p, 1e-6, 1 - 1e-6)
    logloss = -np.mean(y * np.log(p) + (1 - y) * np.log(1 - p))
    brier = np.mean((p - y) ** 2)
    bins = np.minimum((p * 10).astype(int), 9)
    ece = sum(abs(p[bins == b].mean() - y[bins == b].mean()) * (bins == b).mean() for b in range(10) if (bins == b).any())
    return {'logloss': float(logloss), 'brier': float(brier), 'ece': float(ece)}


# 読み切っていない局面の特徴量 (js/winrate.js と同じ定義)。
# last, prev: 最後とその 1 つ前の深さの評価値、e: 空きマス数、k: 最後に完了した深さ。
# 奇数の深さの値は手番側に、偶数の深さの値は相手側に偏る (末端で打った側が有利に見える) ため、
# 'oe' 系は奇数の深さの値 vo と偶数の深さの値 ve を別の特徴量にする。
def _odd_even(last, prev, k):
    odd = (k % 2) == 1
    return np.where(odd, last, prev), np.where(odd, prev, last)


def _oe(last, prev, e, k):
    vo, ve = _odd_even(last, prev, k)
    return np.stack([vo, ve], 1)


def _oe_e(last, prev, e, k):
    vo, ve = _odd_even(last, prev, k)
    r = np.sqrt(e + 1)
    return np.stack([vo, ve, vo / r, ve / r], 1)


def _sq(v):
    # 符号つき平方根: 評価値の差が小さいところで傾きを大きく、大きいところで小さくする
    return np.sign(v) * np.sqrt(np.abs(v))


UNSOLVED_FEATURES = {
    'last': lambda last, prev, e, k: np.stack([last], 1),
    'avg': lambda last, prev, e, k: np.stack([(last + prev) / 2], 1),
    'avg/sqrt(e)': lambda last, prev, e, k: np.stack([(last + prev) / 2 / np.sqrt(e + 1)], 1),
    'avg,avg/sqrt(e)': lambda last, prev, e, k: np.stack([(last + prev) / 2, (last + prev) / 2 / np.sqrt(e + 1)], 1),
    'oe': _oe,
    'oe,oe/sqrt(e)': _oe_e,
    'sq(avg)': lambda last, prev, e, k: np.stack([_sq((last + prev) / 2)], 1),
    'sq(avg),sq(avg)/sqrt(e)': lambda last, prev, e, k: np.stack(
        [_sq((last + prev) / 2), _sq((last + prev) / 2) / np.sqrt(e + 1)], 1),
    'avg,sq(avg),avg/sqrt(e),sq(avg)/sqrt(e)': lambda last, prev, e, k: np.stack(
        [(last + prev) / 2, _sq((last + prev) / 2), (last + prev) / 2 / np.sqrt(e + 1), _sq((last + prev) / 2) / np.sqrt(e + 1)], 1),
}
# 読み切った局面: 深さ d の変換 g(d)
SOLVED_FORMS = {
    'lin': lambda d: d,
    'inv': lambda d: 1 / d,
    'log': lambda d: np.log(d),
}


def fit_solved(form, last, k, y):
    """読み切った局面: 勝つ側の符号ごとに (a, b) を当てはめる。戻り値 {'+': [a, b], '-': [a, b]}"""
    g = SOLVED_FORMS[form](k.astype(np.float64))
    out = {}
    for sign, key in ((1, '+'), (-1, '-')):
        m = np.sign(last) == sign
        # 勝つ側が実際に勝ったか
        won = y[m] if sign > 0 else 1 - y[m]
        out[key] = fit_logistic(np.stack([np.ones(m.sum()), g[m]], 1), won).tolist() if m.sum() > 10 else [3.0, 0.0]
    return out


def predict(unsolved_feature, w, form, solved_params, last, prev, k, e):
    solved = np.abs(last) == WIN
    z = np.zeros(len(last))
    X = UNSOLVED_FEATURES[unsolved_feature](last, prev, e, k)
    z[~solved] = X[~solved] @ w
    g = SOLVED_FORMS[form](k.astype(np.float64))
    for sign, key in ((1, '+'), (-1, '-')):
        m = solved & (np.sign(last) == sign)
        a, b = solved_params[key]
        # 読み切った局面は、勝つ側の勝率を 50% 未満にしない (当てはめた範囲より遠い決着への外挿の保険)
        z[m] = sign * np.maximum(0.0, a + b * g[m])
    return sigmoid(z)


def load(size):
    d = np.load(RESULTS / f'winrate_{size}.npz')
    keep = ~(np.isin(d['player_x'], EXCLUDE) | np.isin(d['player_o'], EXCLUDE))
    return {key: d[key][keep] for key in d.files if key != 'budget'}


def evaluate_size(size, budgets, verbose=True):
    d = load(size)
    y = (d['winner'] == d['mover']).astype(np.float64)
    test = d['game'] % 4 == 0
    e = d['empties'].astype(np.float64)
    results = []
    if verbose:
        print(f'===== {size}x{size}: {len(y)} positions from {len(set(d["game"]))} games ({test.sum()} test)')
    for budget in budgets:
        last, prev, k = value_at_budget(d, budget)
        solved = np.abs(last) == WIN
        tr = ~test
        const = metrics(np.full(test.sum(), y[tr].mean()), y[test])
        if verbose:
            print(f'  budget {budget:>7}: depth mean {k[~solved].mean() if (~solved).any() else 0:.1f} (unsolved), '
                  f'solved {solved.mean():.1%}   constant: logloss {const["logloss"]:.4f} brier {const["brier"]:.4f}')
        for uf in UNSOLVED_FEATURES:
            X = UNSOLVED_FEATURES[uf](last, prev, e, k)
            w = fit_logistic_nonneg(X[tr & ~solved], y[tr & ~solved])
            for form in SOLVED_FORMS:
                sp = fit_solved(form, last[tr & solved], k[tr & solved], y[tr & solved])
                p = predict(uf, w, form, sp, last, prev, k, e)
                m = metrics(p[test], y[test])
                mu = metrics(p[test & ~solved], y[test & ~solved]) if (test & ~solved).any() else None
                results.append({'budget': budget, 'unsolved': uf, 'solved_form': form, **m,
                                'unsolved_logloss': mu['logloss'] if mu else None, 'w': w.tolist(), 'solved': sp})
                if verbose and form == 'lin':
                    print(f'    {uf:<40} + {form}: logloss {m["logloss"]:.4f} brier {m["brier"]:.4f} ece {m["ece"]:.4f}'
                          f' | unsolved only: logloss {mu["logloss"] if mu else float("nan"):.4f}')
        if verbose:
            for form in SOLVED_FORMS:
                best = min((r for r in results if r['budget'] == budget and r['solved_form'] == form), key=lambda r: r['logloss'])
                print(f'    solved form {form:<4}: best total logloss {best["logloss"]:.4f}')
    return d, results


def calibration_table(p, y, bins=10):
    rows = []
    idx = np.minimum((p * bins).astype(int), bins - 1)
    for b in range(bins):
        m = idx == b
        if m.any():
            rows.append((b / bins, (b + 1) / bins, int(m.sum()), float(p[m].mean()), float(y[m].mean())))
    return rows


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('sizes', type=int, nargs='+')
    ap.add_argument('--budgets', type=int, nargs='+', default=[25_000, 100_000, 400_000])
    ap.add_argument('--budget', type=int, default=100_000, help='書き出す予算')
    ap.add_argument('--unsolved', default=None, help='書き出す特徴量 (省略時は全サイズ合計の対数損失が最小のもの)')
    ap.add_argument('--solved-form', default=None)
    ap.add_argument('--js', help='係数の書き出し先 (ブラウザ用 ES モジュール、例 ../js/winrate-params.js)')
    args = ap.parse_args()

    all_results = {}
    for size in args.sizes:
        _, all_results[size] = evaluate_size(size, args.budgets)

    # 全サイズで共通の特徴量・形を選ぶ (サイズごとに係数は別)
    combos = {(r['unsolved'], r['solved_form']) for r in next(iter(all_results.values())) if r['budget'] == args.budget}
    score = {c: sum(next(r['logloss'] for r in all_results[s] if r['budget'] == args.budget
                         and (r['unsolved'], r['solved_form']) == c) for s in args.sizes) for c in combos}
    uf, form = (args.unsolved or min(score, key=score.get)[0]), (args.solved_form or min(score, key=score.get)[1])
    print(f'\nselected at budget {args.budget}: unsolved={uf}, solved form={form}')

    export = {}
    for size in args.sizes:
        d = load(size)
        y = (d['winner'] == d['mover']).astype(np.float64)
        e = d['empties'].astype(np.float64)
        test = d['game'] % 4 == 0
        last, prev, k = value_at_budget(d, args.budget)
        solved = np.abs(last) == WIN
        r = next(r for r in all_results[size] if r['budget'] == args.budget and r['unsolved'] == uf and r['solved_form'] == form)
        p = predict(uf, r['w'], form, r['solved'], last, prev, k, e)
        print(f'--- {size}x{size} test: logloss {r["logloss"]:.4f} brier {r["brier"]:.4f} ece {r["ece"]:.4f}  calibration (pred -> actual):')
        for lo, hi, n, pm, ym in calibration_table(p[test], y[test]):
            print(f'      [{lo:.1f},{hi:.1f}) n={n:5d}  pred {pm:.3f}  actual {ym:.3f}')
        # 書き出す係数は全データで当てはめ直す
        X = UNSOLVED_FEATURES[uf](last, prev, e, k)
        w_all = fit_logistic_nonneg(X[~solved], y[~solved])
        sp_all = fit_solved(form, last[solved], k[solved], y[solved])
        export[str(size)] = {'w': w_all, 'solved': sp_all,
                             'test': {key: r[key] for key in ('logloss', 'brier', 'ece')},
                             'n_positions': int(len(y)), 'n_games': int(len(set(d['game'])))}
        export[str(size)]['w'] = [float(x) for x in w_all]
        # js/winrate.js の一致確認用の例 (読み切り / 読み切りでない局面を混ぜて)
        p_all = predict(uf, w_all, form, sp_all, last, prev, k, e)
        rng = np.random.default_rng(size)
        pick = np.concatenate([rng.choice(np.flatnonzero(solved), min(4, solved.sum()), replace=False),
                               rng.choice(np.flatnonzero(~solved), min(4, (~solved).sum()), replace=False)])
        export[str(size)]['examples'] = [
            {'value': int(last[i]), 'prev': int(prev[i]), 'depth': int(k[i]), 'empties': int(e[i]), 'p': float(p_all[i])}
            for i in pick]

    # 評価値が良いほど勝率が高い (単調) ことを、評価値 -1000〜1000 と空きマス 0〜サイズ² の全範囲で確かめる
    for size, ex in export.items():
        n = int(size) ** 2
        v = np.linspace(-1000, 1000, 4001)
        for empties in range(0, n + 1):
            e_arr = np.full_like(v, empties)
            z = UNSOLVED_FEATURES[uf](v, v, e_arr, np.ones_like(v)) @ np.array(ex['w'])
            if np.any(np.diff(z) < -1e-12):
                raise SystemExit(f'{size}x{size}: 勝率が評価値に対して単調でない (空きマス {empties})。別の特徴量を選ぶこと')
    print('monotonic in eval: OK for all sizes')

    if args.js:
        out = {'budget': args.budget, 'unsolved': uf, 'solved_form': form, 'excluded_players': list(EXCLUDE),
               'sizes': export}
        Path(args.js).write_text(
            '// 自動生成 (training/tools/winrate_fit.py --js)。手で編集しない。\n'
            '// budget: 解析のノード予算、unsolved: 読み切っていない局面の特徴量、solved_form: 読み切った局面の深さの変換、\n'
            '// sizes[サイズ]: w (読み切っていない局面の係数)、solved (読み切った局面の係数 {+: [a, b], -: [a, b]})、\n'
            '// test: 検証用の対局での成績\n'
            f'export const WINRATE_PARAMS = {json.dumps(out, indent=1)};\n')
        print('wrote', args.js)


if __name__ == '__main__':
    main()
