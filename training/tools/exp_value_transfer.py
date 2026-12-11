"""実験: 知識の移転 (探索なし) — 5×5 で学習した価値ネットワークは、他のサイズで「どちらが勝ちそうか」を見分けられるか。

局面と正解は形勢グラフの較正用データ (results/winrate_<size>.npz: 不完全なプレイヤー同士の対局の局面と実際の勝敗)。
npz には局面そのものは入っていないので、tools/winrate_data.py と同じ乱数で対局を再生して局面を復元する
(再生した対局の長さと勝者が記録と一致することを確かめる)。較正の検証用と同じ対局 (game % 4 == 0) だけを使う。

比べる予測:
  nn5_value   5×5 モデルの価値出力 (探索なし)
  ab_depth1   αβ の深さ 1 の評価値 (手作りの評価関数: 先に届くマス数の差 + 合法手数の差)
  ab_25k      形勢グラフと同じ推定 (αβ 2.5 万ノードの解析 + 較正した変換)。検証用の対局なので較正には使っていない
指標: AUC (手番側が勝った局面ほど高い値を付けられているか。0.5 = 当て推量、1 = 完全に見分ける。値の目盛りに依存しない)

使い方: uv run python tools/exp_value_transfer.py
出力: ../experiments/value_transfer.json"""
import json
import sys
import time
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from winrate_data import make_player  # noqa: E402
from winrate_fit import EXCLUDE, predict, value_at_budget  # noqa: E402

from fliptac.engine import I_TURN, I_WINNER, apply_move, new_state  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
RESULTS = Path(__file__).resolve().parents[1] / 'results'
MODEL = Path(__file__).resolve().parents[1] / 'runs' / '5x5_b' / 'model_0060.pt'
OUT = ROOT / 'experiments' / 'value_transfer.json'
SIZES = [5, 7, 9, 11, 13, 15]


def winrate_params():
    text = (ROOT / 'js' / 'winrate-params.js').read_text()
    start = text.index('{', text.index('WINRATE_PARAMS ='))
    return json.loads(text[start:text.rindex('}') + 1])


def replay(task):
    """winrate_data.run と同じ乱数で対局を再生し、(game, plies, winner, 全局面) を返す"""
    size, games = task
    out = []
    for g in games:
        rng = np.random.default_rng(1000003 * size + g)
        players = [make_player(size, rng, 2 * g), make_player(size, rng, 2 * g + 1)]
        s = new_state(size)
        positions = []
        while s[I_WINNER] < 0:
            positions.append(s)
            s = apply_move(s, players[s[I_TURN]].choose(s))
        out.append((g, len(positions), int(s[I_WINNER]), np.stack(positions)))
    return out


def auc(score, y):
    """Mann-Whitney の U による AUC (同順位は平均順位)"""
    order = np.argsort(score, kind='mergesort')
    ranks = np.empty(len(score))
    s = score[order]
    i = 0
    while i < len(s):
        j = i
        while j + 1 < len(s) and s[j + 1] == s[i]:
            j += 1
        ranks[order[i:j + 1]] = (i + j) / 2 + 1
        i = j + 1
    pos = y == 1
    n1, n0 = pos.sum(), (~pos).sum()
    return float((ranks[pos].sum() - n1 * (n1 + 1) / 2) / (n1 * n0))


def bootstrap_auc(score, y, games, n=300, seed=0):
    """対局単位のブートストラップによる AUC の 95% 区間 (同じ対局の局面は独立でないため)"""
    rng = np.random.default_rng(seed)
    ids = np.unique(games)
    by_game = {g: np.flatnonzero(games == g) for g in ids}
    vals = []
    for _ in range(n):
        idx = np.concatenate([by_game[g] for g in rng.choice(ids, len(ids))])
        if len(np.unique(y[idx])) == 2:
            vals.append(auc(score[idx], y[idx]))
    return float(np.percentile(vals, 2.5)), float(np.percentile(vals, 97.5))


def nn_values(states, size):
    import torch
    from fliptac.features import NUM_PLANES, encode
    from fliptac.model import Net
    ckpt = torch.load(MODEL, map_location='cpu', weights_only=False)
    model = Net(**ckpt['net_config']).eval()
    model.load_state_dict(ckpt['model'])
    feat = np.zeros((len(states), NUM_PLANES, size, size), dtype=np.float32)
    for i, s in enumerate(states):
        encode(s, feat[i])
    with torch.no_grad():
        _, v = model(torch.from_numpy(feat))
    return v.numpy().astype(np.float64)  # 手番から見た値 (-1〜1)


def main():
    params = winrate_params()
    t0 = time.time()
    rows = []
    for size in SIZES:
        d = np.load(RESULTS / f'winrate_{size}.npz')
        keep = (~(np.isin(d['player_x'], EXCLUDE) | np.isin(d['player_o'], EXCLUDE))) & (d['game'] % 4 == 0)
        d = {k: d[k][keep] for k in d.files if k != 'budget'}
        games = sorted(set(d['game'].tolist()))
        chunks = [games[i::10] for i in range(10)]
        with ProcessPoolExecutor(10) as pool:
            played = {g: (n, w, pos) for part in pool.map(replay, [(size, c) for c in chunks]) for g, n, w, pos in part}
        states = []
        for g, ply, length, winner in zip(d['game'], d['ply'], d['length'], d['winner']):
            n, w, pos = played[int(g)]
            assert n == length and w == winner, f'replay mismatch: size {size} game {g}'
            states.append(pos[ply])
        y = (d['winner'] == d['mover']).astype(np.int64)

        v_nn = nn_values(states, size)
        v_d1 = d['values'][:, 0].astype(np.float64)
        last, prev, k = value_at_budget(d, params['budget'])
        p = params['sizes'][str(size)]
        p_ab = predict(params['unsolved'], np.array(p['w']), params['solved_form'], p['solved'], last, prev, k,
                       d['empties'].astype(np.float64))
        row = {'size': size, 'positions': len(y), 'games': len(games), 'mover_win_rate': float(y.mean())}
        for name, score in (('nn5_value', v_nn), ('ab_depth1', v_d1), ('ab_25k', p_ab)):
            row[name] = {'auc': auc(score, y), 'ci': bootstrap_auc(score, y, d['game'])}
        # 価値出力の符号で勝敗を当てた割合 (目盛りの合わなさの影響を受ける参考値)
        row['nn5_value']['sign_accuracy'] = float(((v_nn > 0) == (y == 1)).mean())
        row['nn5_value']['mean_abs'] = float(np.abs(v_nn).mean())
        rows.append(row)
        print(f'{size}x{size}: {len(y)} positions / {len(games)} games, AUC nn5 {row["nn5_value"]["auc"]:.3f} '
              f'depth1 {row["ab_depth1"]["auc"]:.3f} ab25k {row["ab_25k"]["auc"]:.3f} ({time.time() - t0:.0f}s)',
              flush=True)
    OUT.parent.mkdir(exist_ok=True)
    OUT.write_text(json.dumps({'model': str(MODEL.relative_to(ROOT)), 'budget': params['budget'],
                               'excluded_players': list(EXCLUDE), 'rows': rows}, indent=1))
    print('wrote', OUT)


if __name__ == '__main__':
    main()
