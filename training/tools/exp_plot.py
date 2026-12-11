"""experiments/ の計測結果 (transfer.json, compute.json, js_latency.json) をグラフにする。

使い方: uv run python tools/exp_plot.py
出力: ../experiments/*.png (あるデータの分だけ作る)"""
import json
import math
import os
from pathlib import Path

import matplotlib

matplotlib.use('Agg')
import matplotlib.pyplot as plt  # noqa: E402

EXP = Path(os.environ.get('EXP_DIR', Path(__file__).resolve().parents[2] / 'experiments'))

# 色: 系列は固定順 (青・橙・緑系)。文字は系列色にしない
SERIES = ['#257de0', '#f47230', '#00b894']
INK = '#191919'
INK2 = '#666666'
GRID = '#e7e7e7'
AXIS = '#c2c2c2'

plt.rcParams.update({
    'font.family': ['.Hiragino Kaku Gothic Interface', 'DejaVu Sans'],
    'font.size': 10, 'axes.edgecolor': AXIS, 'axes.labelcolor': INK2, 'axes.titlecolor': INK,
    'axes.titlesize': 11, 'axes.grid': True, 'grid.color': GRID, 'grid.linewidth': 0.8,
    'axes.spines.top': False, 'axes.spines.right': False, 'xtick.color': INK2, 'ytick.color': INK2,
    'legend.frameon': False, 'legend.labelcolor': INK, 'figure.dpi': 150, 'savefig.bbox': 'tight',
    'lines.linewidth': 2, 'lines.markersize': 6,
})

BOT_LABELS = {
    'nn5_mcts128': '5×5 モデル + MCTS 128 回 (Lv4)',
    'nn5_policy': '5×5 モデルの方策のみ (探索なし)',
    'search_mcts128': '知識なし + MCTS 128 回 (対照)',
}
OPP_LABELS = {'lv2': '相手: 旧 Lv2', 'ab20k': '相手: αβ (1 手 2 万ノード)'}
SIDE_LABELS = {'first': '先手', 'second': '後手'}


def wilson(k, n, z=1.96):
    """二項比率の 95% 信頼区間 (Wilson)"""
    if n == 0:
        return 0.0, 1.0
    p = k / n
    d = 1 + z * z / n
    c = (p + z * z / (2 * n)) / d
    h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return max(0.0, c - h), min(1.0, c + h)


def pool(rows, size, bot, opp, side=None):
    sel = [r for r in rows if r['size'] == size and r['bot'] == bot and r['opponent'] == opp
           and (side is None or r['bot_side'] == side)]
    return sum(r['wins'] for r in sel), sum(r['games'] for r in sel)


def winrate_panel(ax, rows, sizes, opp, side=None, label_ends=True):
    for i, bot in enumerate(BOT_LABELS):
        xs, ps, lo, hi = [], [], [], []
        for s in sizes:
            k, n = pool(rows, s, bot, opp, side)
            if n == 0:
                continue
            a, b = wilson(k, n)
            xs.append(s)
            ps.append(100 * k / n)
            lo.append(100 * a)
            hi.append(100 * b)
        ax.fill_between(xs, lo, hi, color=SERIES[i], alpha=0.12, linewidth=0)
        ax.plot(xs, ps, color=SERIES[i], marker='o', label=BOT_LABELS[bot])
    ax.axhline(50, color=INK2, linewidth=1, linestyle=(0, (4, 3)))
    ax.set_xticks(sizes, [f'{s}×{s}' for s in sizes])
    ax.set_ylim(-3, 103)
    ax.set_yticks([0, 25, 50, 75, 100], ['0%', '25%', '50%', '75%', '100%'])


def plot_transfer():
    path = EXP / 'transfer.json'
    if not path.exists():
        return []
    data = json.loads(path.read_text())
    rows = data['rows']
    sizes = sorted({r['size'] for r in rows})
    n_side = data['games_per_side']

    # 1) 先後をまとめた勝率
    fig, axes = plt.subplots(1, 2, figsize=(11, 4.2), sharey=True)
    for ax, opp in zip(axes, OPP_LABELS):
        winrate_panel(ax, rows, sizes, opp)
        ax.set_title(OPP_LABELS[opp], loc='left')
        ax.set_xlabel('盤面サイズ')
    axes[0].set_ylabel('勝率 (先手・後手の合計)')
    handles, labels = axes[0].get_legend_handles_labels()
    fig.legend(handles, labels, loc='upper center', ncol=3, bbox_to_anchor=(0.5, 1.07))
    fig.suptitle(f'5×5 で学習したモデルを追加学習なしで他サイズに使ったときの勝率 '
                 f'(各点 {2 * n_side} 局、帯は 95% 信頼区間)', y=1.14, color=INK, fontsize=12)
    out1 = EXP / 'transfer_winrate.png'
    fig.savefig(out1)
    plt.close(fig)

    # 2) 先手・後手別
    fig, axes = plt.subplots(2, 2, figsize=(11, 7.6), sharex=True, sharey=True)
    for r, opp in enumerate(OPP_LABELS):
        for c, side in enumerate(SIDE_LABELS):
            ax = axes[r][c]
            winrate_panel(ax, rows, sizes, opp, side)
            ax.set_title(f'{OPP_LABELS[opp]} · ボットが{SIDE_LABELS[side]}', loc='left')
        axes[r][0].set_ylabel('勝率')
    for ax in axes[1]:
        ax.set_xlabel('盤面サイズ')
    handles, labels = axes[0][0].get_legend_handles_labels()
    fig.legend(handles, labels, loc='upper center', ncol=3, bbox_to_anchor=(0.5, 1.04))
    fig.suptitle(f'先手・後手別の勝率 (各点 {n_side} 局、帯は 95% 信頼区間)', y=1.08, color=INK, fontsize=12)
    out2 = EXP / 'transfer_winrate_by_side.png'
    fig.savefig(out2)
    plt.close(fig)
    return [out1, out2]


def plot_compute():
    path = EXP / 'compute.json'
    if not path.exists():
        return []
    data = json.loads(path.read_text())
    rows = sorted(data['rows'], key=lambda r: r['size'])
    sizes = [r['size'] for r in rows]
    labels = [f'{s}×{s}' for s in sizes]
    scale = 512 / rows[0]['selfplay_games']  # 1 反復 = 512 局に換算
    nn = [r['selfplay_nn_s'] * scale / 60 for r in rows]
    other = [r['selfplay_other_s'] * scale / 60 for r in rows]
    train = [r['train_s'] / 60 for r in rows]

    fig, axes = plt.subplots(1, 2, figsize=(11, 4.2), gridspec_kw={'width_ratios': [1.35, 1]})
    ax = axes[0]
    x = range(len(sizes))
    w = 0.62
    parts = [('自己対戦: NN の評価 (GPU)', nn), ('自己対戦: 探索・ルール処理 (CPU)', other),
             (f'学習 {data["steps_per_iter"]} ステップ', train)]
    bottom = [0.0] * len(sizes)
    for i, (name, vals) in enumerate(parts):
        ax.bar(x, vals, w, bottom=bottom, color=SERIES[i], label=name, edgecolor='white', linewidth=1.5)
        bottom = [b + v for b, v in zip(bottom, vals)]
    for xi, total, r in zip(x, bottom, rows):
        ax.text(xi, total, f'{total:.1f} 分', ha='center', va='bottom', color=INK, fontsize=9)
    ax.set_xticks(list(x), labels)
    ax.set_ylabel('1 反復あたりの時間 (分)')
    ax.set_xlabel('盤面サイズ')
    ax.set_title(f'学習 1 反復 (自己対戦 512 局 + 学習) の時間', loc='left')
    ax.grid(axis='x', visible=False)
    ax.set_axisbelow(True)
    ax.legend(loc='upper left')
    ax.set_ylim(0, max(bottom) * 1.15)

    ax = axes[1]
    plies = [r['selfplay_mean_plies'] for r in rows]
    ax.plot(sizes, plies, color=SERIES[0], marker='o')
    for s, p in zip(sizes, plies):
        ax.annotate(f'{p:.0f}', (s, p), textcoords='offset points', xytext=(0, 7), ha='center', color=INK, fontsize=9)
    ax.set_xticks(sizes, labels)
    ax.set_ylabel('1 局の平均手数')
    ax.set_xlabel('盤面サイズ')
    ax.set_title('自己対戦 1 局の長さ', loc='left')
    ax.set_ylim(0, max(plies) * 1.15)
    fig.suptitle(f'学習の計算時間 ({data["device"].upper()}、同時 {data["parallel"]} 局、MCTS {data["sims"]} 回、'
                 f'バッチ {data["batch"]}、48ch × 4 ブロック)', y=1.02, color=INK, fontsize=12)
    out = EXP / 'compute_training.png'
    fig.savefig(out)
    plt.close(fig)
    return [out]


def plot_latency():
    path = EXP / 'js_latency.json'
    if not path.exists():
        return []
    data = json.loads(path.read_text())
    names = {'web_wasm_1thread': 'onnxruntime-web (wasm・1 スレッド、ブラウザと同じ)',
             'node_cpu_1thread': 'onnxruntime-node (ネイティブ・1 スレッド、参考)'}
    fig, ax = plt.subplots(figsize=(7.5, 4.2))
    top = 0
    for i, (key, label) in enumerate(names.items()):
        rows = data['backends'][key]
        sizes = [r['size'] for r in rows]
        ms = [r['move_ms_median'] for r in rows]
        top = max(top, max(ms))
        ax.plot(sizes, ms, color=SERIES[i], marker='o', label=label)
        for s, m in zip(sizes, ms):
            ax.annotate(f'{m:.0f}', (s, m), textcoords='offset points', xytext=(0, 7 if i == 0 else -15), ha='center',
                        color=INK, fontsize=9)
    ax.set_xticks(sizes, [f'{s}×{s}' for s in sizes])
    ax.set_ylim(0, top * 1.2)
    ax.set_ylabel('1 手の思考時間 (ミリ秒、中央値)')
    ax.set_xlabel('盤面サイズ')
    ax.legend(loc='upper left')
    ax.set_title(f'Lv4 (MCTS {data["sims"]} 回) の 1 手の思考時間 — Node で計測、各 {data["positions_per_size"]} 局面',
                 loc='left')
    out = EXP / 'js_latency.png'
    fig.savefig(out)
    plt.close(fig)
    return [out]


def plot_value_transfer():
    path = EXP / 'value_transfer.json'
    if not path.exists():
        return []
    data = json.loads(path.read_text())
    rows = sorted(data['rows'], key=lambda r: r['size'])
    sizes = [r['size'] for r in rows]
    names = {'nn5_value': '5×5 モデルの価値出力 (探索なし)',
             'ab_depth1': 'αβ 深さ 1 (手作りの評価関数)',
             'ab_25k': 'αβ 2.5 万ノード + 較正 (形勢グラフと同じ)'}
    fig, ax = plt.subplots(figsize=(7.5, 4.4))
    for i, (key, label) in enumerate(names.items()):
        auc = [r[key]['auc'] for r in rows]
        lo = [r[key]['ci'][0] for r in rows]
        hi = [r[key]['ci'][1] for r in rows]
        ax.fill_between(sizes, lo, hi, color=SERIES[i], alpha=0.12, linewidth=0)
        ax.plot(sizes, auc, color=SERIES[i], marker='o', label=label)
    for s, r in zip(sizes, rows):
        ax.annotate(f'{r["nn5_value"]["auc"]:.2f}', (s, r['nn5_value']['auc']), textcoords='offset points',
                    xytext=(0, -15), ha='center', color=INK, fontsize=9)
    ax.axhline(0.5, color=INK2, linewidth=1, linestyle=(0, (4, 3)))
    ax.text(sizes[0] - 0.2, 0.505, '当て推量 (0.5)', ha='left', va='bottom', color=INK2, fontsize=9)
    ax.set_xticks(sizes, [f'{s}×{s}' for s in sizes])
    ax.set_ylim(0.45, 0.85)
    ax.set_ylabel('AUC (勝つ側をどれだけ見分けられるか)')
    ax.set_xlabel('盤面サイズ')
    ax.legend(loc='upper left', bbox_to_anchor=(0, -0.14), ncol=2)
    n = sum(r['positions'] for r in rows)
    ax.set_title(f'形勢判断の移転: 不完全なプレイヤー同士の対局 {n:,} 局面の勝敗を予測 (帯は 95% 区間)', loc='left')
    out = EXP / 'transfer_value.png'
    fig.savefig(out)
    plt.close(fig)
    return [out]


def plot_train_7x7():
    """7×7 の学習の伸び (チェックポイントごとの対 αβ 勝率) と、9×9 への移転 (5×5 モデルと 7×7 モデルの比較)"""
    path, path9, path_t = EXP / 'train_7x7.json', EXP / 'transfer_7to9.json', EXP / 'transfer.json'
    if not (path.exists() and path9.exists() and path_t.exists()):
        return []
    data = json.loads(path.read_text())
    rows = data['rows']

    def rate(rs):
        k, n = sum(r['wins'] for r in rs), sum(r['games'] for r in rs)
        lo, hi = wilson(k, n)
        return 100 * k / n, 100 * lo, 100 * hi

    fig, axes = plt.subplots(1, 2, figsize=(11.5, 4.4), gridspec_kw={'width_ratios': [1.35, 1]})
    # 左: 反復ごとの対 αβ 勝率 (7×7 のモデル = 橙。探索なしは破線・白抜き)
    ax = axes[0]
    labels = list(dict.fromkeys(r['model'] for r in rows))
    its = [int(m[2:]) for m in labels]
    for kind, style, name in (('mcts128', dict(linestyle='-', marker='o'), 'モデル + MCTS 128 回 (Lv4 と同じ)'),
                              ('policy', dict(linestyle=(0, (4, 2)), marker='o', markerfacecolor='white'),
                               'モデルの方策のみ (探索なし)')):
        pts = [rate([r for r in rows if r['model'] == m and r['kind'] == kind and r['opponent'] == 'ab20k'])
               for m in labels]
        ax.fill_between(its, [p[1] for p in pts], [p[2] for p in pts], color=SERIES[1], alpha=0.12, linewidth=0)
        ax.plot(its, [p[0] for p in pts], color=SERIES[1], label=name, **style)
        for it, p in zip(its, pts):
            if it in (0, its[-1]):
                ax.annotate(f'{p[0]:.0f}%', (it, p[0]), textcoords='offset points', xytext=(0, 8), ha='center',
                            color=INK, fontsize=9)
    ax.axhline(50, color=INK2, linewidth=1, linestyle=(0, (4, 3)))
    ax.set_xticks(its)
    ax.set_xlim(-5, its[-1] + 5)
    ax.set_ylim(-3, 103)
    ax.set_yticks([0, 25, 50, 75, 100], ['0%', '25%', '50%', '75%', '100%'])
    ax.set_xlabel('学習の反復数 (0 = 5×5 のモデルそのまま)')
    ax.set_ylabel('対 αβ (1 手 2 万ノード) の勝率')
    ax.set_title(f'7×7 の学習の伸び (各点 {2 * data["games_per_side"]} 局)', loc='left')
    ax.legend(loc='lower right')

    # 右: 9×9 での勝率 (追加学習なし)。知識なし / 5×5 モデル / 7×7 モデル (いずれも MCTS 128 回)
    ax = axes[1]
    t = json.loads(path_t.read_text())['rows']
    r9 = json.loads(path9.read_text())['rows']
    series = [
        ('知識なし + MCTS (対照)', SERIES[2], lambda o: [r for r in t if r['size'] == 9 and r['bot'] == 'search_mcts128'
                                                       and r['opponent'] == o]),
        ('5×5 のモデル + MCTS', SERIES[0], lambda o: [r for r in t if r['size'] == 9 and r['bot'] == 'nn5_mcts128'
                                                   and r['opponent'] == o]),
        ('7×7 のモデル + MCTS', SERIES[1], lambda o: [r for r in r9 if r['kind'] == 'mcts128' and r['opponent'] == o]),
    ]
    opps = [('lv2', '対 旧 Lv2'), ('ab20k', '対 αβ (2 万ノード)')]
    w = 0.26
    for i, (name, color, sel) in enumerate(series):
        for j, (opp, _) in enumerate(opps):
            p, lo, hi = rate(sel(opp))
            x = j + (i - 1) * w
            ax.bar(x, p, w - 0.03, color=color, label=name if j == 0 else None)
            ax.errorbar(x, p, yerr=[[p - lo], [hi - p]], color=INK2, linewidth=1, capsize=0)
            ax.text(x, hi + 1.5, f'{p:.0f}', ha='center', va='bottom', color=INK, fontsize=9)
    ax.set_xticks(range(len(opps)), [o[1] for o in opps])
    ax.set_ylim(0, 105)
    ax.set_yticks([0, 25, 50, 75, 100], ['0%', '25%', '50%', '75%', '100%'])
    ax.grid(axis='x', visible=False)
    ax.set_axisbelow(True)
    ax.set_ylabel('9×9 での勝率')
    ax.set_title('9×9 への移転 (追加学習なし、各 200 局)', loc='left')
    ax.legend(loc='upper left', bbox_to_anchor=(0, -0.08), ncol=2)
    fig.suptitle('5×5 のモデルから始めた 7×7 の学習 (130 反復、約 5 時間) と、9×9 への移転 (線・縦棒は 95% 信頼区間)',
                 y=1.02, color=INK, fontsize=12)
    out = EXP / 'train_7x7.png'
    fig.savefig(out)
    plt.close(fig)
    return [out]


def plot_train_9x9():
    """9×9 の学習 (7×7 のモデルから開始) の伸び: チェックポイントごとの対 αβ 勝率"""
    path = EXP / 'train_9x9.json'
    if not path.exists():
        return []
    data = json.loads(path.read_text())
    rows = data['rows']

    def rate(rs):
        k, n = sum(r['wins'] for r in rs), sum(r['games'] for r in rs)
        lo, hi = wilson(k, n)
        return 100 * k / n, 100 * lo, 100 * hi

    fig, ax = plt.subplots(figsize=(7.5, 4.4))
    labels = list(dict.fromkeys(r['model'] for r in rows))
    its = [int(m[2:]) for m in labels]
    for kind, style, name in (('mcts128', dict(linestyle='-', marker='o'), 'モデル + MCTS 128 回 (Lv4 と同じ)'),
                              ('policy', dict(linestyle=(0, (4, 2)), marker='o', markerfacecolor='white'),
                               'モデルの方策のみ (探索なし)')):
        pts = [rate([r for r in rows if r['model'] == m and r['kind'] == kind and r['opponent'] == 'ab20k'])
               for m in labels]
        ax.fill_between(its, [p[1] for p in pts], [p[2] for p in pts], color=SERIES[0], alpha=0.12, linewidth=0)
        ax.plot(its, [p[0] for p in pts], color=SERIES[0], label=name, **style)
        for it, p in zip(its, pts):
            ax.annotate(f'{p[0]:.0f}%', (it, p[0]), textcoords='offset points', xytext=(0, 8), ha='center',
                        color=INK, fontsize=9)
    ax.axhline(50, color=INK2, linewidth=1, linestyle=(0, (4, 3)))
    ax.set_xticks(its)
    ax.set_xlim(-3, its[-1] + 3)
    ax.set_ylim(-3, 103)
    ax.set_yticks([0, 25, 50, 75, 100], ['0%', '25%', '50%', '75%', '100%'])
    ax.set_xlabel('学習の反復数 (0 = 7×7 のモデルそのまま。1 反復 ≈ 5.5 分)')
    ax.set_ylabel('対 αβ (1 手 2 万ノード) の勝率')
    ax.set_title(f'9×9 の学習の伸び — 7×7 のモデルから開始 (各点 {2 * data["games_per_side"]} 局、帯は 95% 信頼区間)',
                 loc='left')
    ax.legend(loc='lower right')
    out = EXP / 'train_9x9.png'
    fig.savefig(out)
    plt.close(fig)
    return [out]


def main():
    for out in plot_transfer() + plot_value_transfer() + plot_compute() + plot_latency() + plot_train_7x7() + plot_train_9x9():
        print('wrote', out)


if __name__ == '__main__':
    main()
