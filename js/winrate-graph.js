// 形勢グラフ (調整用パネル用): 対局中の各局面について、人間から見た勝率を推定して折れ線で表示する。
// 勝率は ai.js の analyzePosition (αβ の解析 → js/winrate.js で確率に変換) による推定値。解析は main.js が行い onAnalysis で渡す。
// 対人戦 (2 人) では X (P1) から見た勝率。3 人以上は積み上げ面グラフ (js/winrate-graph-mp.js)。グラフの描画は js/winrate-chart.js。

import { chartSvg, markColor } from './winrate-chart.js';
import { createMpGraph } from './winrate-graph-mp.js';
import { DEBUG_GRAPH } from './gameConfig.js';

const DROP_ALERT = DEBUG_GRAPH.dropAlert; // 打った側の勝率がこれ以上下がった手を「大きく下がった手」として示す (gameConfig.js)

const CSS = `
.wr__now { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
.wr__pct { font-size: 20px; font-weight: bold; }
.wr__sub { color: #99a; }
.wr svg { display: block; width: 100%; height: auto; margin: 4px 0 2px; }
.wr__drops div { color: #ffb0b8; }
.wr .good { color: #7dff9a; } .wr .bad { color: #ff7d8a; }
`;

function stoneCount(state) {
    let n = 0;
    for (const row of state.board) for (const v of row) if (v !== null) n++;
    return n;
}

const pct = p => `${Math.round(p * 100)}%`;
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function createWinrateGraph(container) {
    if (!document.querySelector('style[data-wr]')) {
        const style = document.createElement('style');
        style.dataset.wr = '';
        style.textContent = CSS;
        document.head.appendChild(style);
    }
    container.classList.add('wr');
    container.innerHTML = '<div class="wr__now">対局を始めると表示します</div><div class="wr__chart"></div>'
        + '<div class="wr__drops"></div><div class="dbg__hint wr__note"></div>';
    const el = {
        now: container.querySelector('.wr__now'), chart: container.querySelector('.wr__chart'),
        drops: container.querySelector('.wr__drops'), note: container.querySelector('.wr__note'),
    };

    // g: { gameId, view (勝率を表示する側のマーク), names {マーク: 表示名}, size, points[] }
    // points[ply]: { ply, prob (view から見た勝率), mover (この局面の手番), movedBy, move [r,c], solved,
    //                solvedFor (読み切りで勝つ側のマーク), depth, value, ms, final, pending }
    let g = null;
    const multi = createMpGraph(el); // 3 人以上の対局の表示 (g は null のまま)

    function onPosition(position) {
        const { gameId, newGame, state, isCpu, humanMark, cpuMark } = position;
        if (state.marks.length !== 2) {
            g = null;
            multi.onPosition(position);
            return;
        }
        if (!g || g.gameId !== gameId || newGame) {
            const [a, b] = state.marks;
            g = {
                gameId, size: state.size, points: [],
                view: isCpu ? humanMark : a,
                names: isCpu ? { [humanMark]: 'あなた', [cpuMark]: 'CPU' } : { [a]: a, [b]: b },
                cpu: isCpu ? cpuMark : null,
                label: isCpu ? 'あなたの勝率' : `${a} の勝率`,
            };
        }
        const game = g;
        const ply = stoneCount(state);
        const mover = state.marks[state.turn];
        const movedBy = ply > 0 ? state.marks.find(m => m !== mover) : null;
        const point = {
            ply, mover, movedBy, move: movedBy ? state.lastMove[movedBy] : null,
            prob: null, pending: true, final: state.status === 'finished',
        };
        game.points[ply] = point;
        game.points.length = ply + 1; // 巻き戻しは無いが、念のため後ろを捨てる

        if (point.final) {
            // 終局: 勝者が確定
            Object.assign(point, { pending: false, prob: state.winner === game.view ? 1 : 0, solved: true, solvedFor: state.winner, depth: 0 });
            render();
            return;
        }
        render();
    }

    // main.js が解析した結果を受け取る。a: ai.js の analyzePosition の戻り値 (局面 ply の手番 a.mark から見た値)。
    // error: 解析に失敗した
    function onAnalysis(analysis) {
        const { gameId, ply, result: a, error } = analysis;
        if (!g) {
            multi.onAnalysis(analysis);
            return;
        }
        if (g.gameId !== gameId) return;
        const point = g.points[ply];
        if (!point || point.final) return;
        if (error) {
            point.pending = false;
            point.error = true;
            render();
            return;
        }
        const other = Object.keys(g.names).find(m => m !== a.mark);
        Object.assign(point, {
            pending: false, prob: a.mark === g.view ? a.moverWinProb : 1 - a.moverWinProb,
            solved: a.solved, solvedFor: a.solved ? (a.value > 0 ? a.mark : other) : null,
            depth: a.depth, value: a.value, ms: a.ms, calibrated: a.calibrated,
        });
        render();
    }

    // view から見た勝率を、打った側 (who) から見た勝率に直す
    const probFor = (p, who) => (who === g.view ? p : 1 - p);

    function drops() {
        const out = [];
        const pts = g.points;
        for (let i = 1; i < pts.length; i++) {
            const a = pts[i - 1];
            const b = pts[i];
            if (!a || !b || a.prob === null || b.prob === null || !b.movedBy) continue;
            const before = probFor(a.prob, b.movedBy);
            const after = probFor(b.prob, b.movedBy);
            // CPU の初手は仕様でランダムなので、悪手としては示さない
            const cpuFirst = b.movedBy === g.cpu && b.ply <= 2;
            if (before - after >= DROP_ALERT && !cpuFirst) out.push({ point: b, before, after });
        }
        return out;
    }

    function render() {
        if (!g) return;
        const pts = g.points.filter(Boolean);
        const latest = [...pts].reverse().find(p => p.prob !== null);
        const last = pts[pts.length - 1];

        // 現在の勝率
        if (!latest) {
            el.now.innerHTML = `<span>${g.label}</span><span class="wr__sub">解析中…</span>`;
        } else {
            const cls = latest.prob >= 0.5 ? 'good' : 'bad';
            let solved = '';
            if (latest.final) {
                solved = `終局: ${esc(g.names[latest.solvedFor])}の勝ち`;
            } else if (latest.solved) {
                solved = `読み切り: ${esc(g.names[latest.solvedFor])}の勝ち (最善なら ${latest.depth} 手以内)`;
            }
            const evalText = latest.solved ? '' : ` · 評価値 ${latest.value > 0 ? '+' : ''}${latest.value} (${esc(g.names[latest.mover])}から)`;
            const detail = latest.final ? '' : `深さ ${latest.depth}${evalText} · ${Math.round(latest.ms)} ms`;
            el.now.innerHTML = `<span>${g.label}</span><span class="wr__pct ${cls}">${pct(latest.prob)}</span>`
                + `<span class="wr__sub">${latest.ply} 手目${last.pending ? ' (最新の局面を解析中…)' : ''}</span>`
                + (solved ? `<div style="width:100%">${solved}</div>` : '')
                + (detail ? `<div class="wr__sub" style="width:100%">${detail}</div>` : '');
        }

        el.chart.innerHTML = chartHtml(pts);

        const ds = drops();
        el.drops.innerHTML = ds.length
            ? '<div style="color:#aab">勝率が大きく下がった手 (20 ポイント以上):</div>' + ds.map(({ point, before, after }) =>
                `<div>${point.ply} 手目 ${esc(g.names[point.movedBy])} (${point.move[0] + 1},${point.move[1] + 1}): `
                + `${pct(before)} → ${pct(after)}</div>`).join('')
            : '';
        const uncal = pts.find(p => p.calibrated === false);
        el.note.textContent = '推定値: Lv2 や αβ 系の不完全な打ち手同士の対局の勝敗で較正したもの。'
            + '読み切り = 双方が最善を尽くせば勝敗が確定 (それでも人間が勝ち切れるとは限らないので 100% にはしない)。'
            + (uncal ? ` このサイズは未較正のため、近いサイズの係数を使用。` : '');
    }

    function chartHtml(pts) {
        const known = pts.filter(p => p.prob !== null);
        const dropSet = new Set(drops().map(d => d.point));
        const points = known.map(p => ({
            ply: p.ply, prob: p.prob, solved: p.solved,
            color: p.movedBy ? markColor(p.movedBy) : '#aab',
            ring: dropSet.has(p) ? '#ff4d5e' : null,
            title: `${p.ply} 手目` + (p.movedBy ? ` ${g.names[p.movedBy]} (${p.move[0] + 1},${p.move[1] + 1})` : ' 開始局面')
                + `: ${g.label} ${pct(p.prob)}` + (p.final ? ' (終局)' : p.solved ? ` (読み切り: ${g.names[p.solvedFor]}の勝ち)` : ` 深さ ${p.depth}`),
        }));
        const maxPly = pts.length ? pts[pts.length - 1].ply : 0;
        const other = Object.keys(g.names).find(m => m !== g.view);
        const legend = m => `<span style="color:${markColor(m)}">● ${esc(g.names[m])}${g.names[m] === m ? '' : ` (${esc(m)})`}が打った後</span> `;
        return chartSvg({ points, maxPly, topMark: g.view, bottomMark: other, idPrefix: 'wr' })
            + '<div class="wr__sub">' + legend(g.view) + legend(other)
            + '□ 読み切り ◯ 勝率が大きく下がった手</div>';
    }

    return { onPosition, onAnalysis };
}
