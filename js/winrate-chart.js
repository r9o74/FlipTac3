// 形勢グラフの SVG (調整パネルの形勢グラフ js/winrate-graph.js と分析画面 js/analysis-view.js で共用)。
// 横軸は手数 (盤上のマークの数)、縦軸は 1 人のプレイヤーから見た勝率。50% との間を、上はそのプレイヤーのマークの色、下は相手のマークの色で塗る。

import { markIconPaths } from './mark-icons.js';

// マークの色 (css/style.css の --mc-*)。SVG の属性には var() が使えないので style で指定する
const MARK_VAR = { 'X': '--mc-X', 'O': '--mc-O', 'Δ': '--mc-delta', '#': '--mc-hash', '&': '--mc-amp' };
export const markColor = mark => (MARK_VAR[mark] ? `rgb(var(${MARK_VAR[mark]}))` : '#aab');

export const CHART_W = 380;
const FILL_OPACITY = 0.22; // 50% との間の塗りの濃さ
const M = { r: 8, t: 8, b: 16 }; // 左の余白は目盛りの文字の幅に合わせて指定する (left)

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function geometry(height, maxPly, left) {
    const maxX = Math.max(10, maxPly);
    const pw = CHART_W - left - M.r;
    const ph = height - M.t - M.b;
    return {
        maxX,
        x: ply => left + (ply / maxX) * pw,
        y: p => M.t + (1 - p) * ph,
        plyAt: vx => Math.round(((vx - left) / pw) * maxX),
    };
}

// points: [{ ply, prob, color, solved, title, ring (輪の色。null なら無し) }] (prob が分かっている点のみ)
// maxPly: 横軸の右端の手数 (10 未満なら 10)。cursor: 縦線を引く手数 (null なら無し)
// topMark, bottomMark: 50% より上 / 下を塗る色のマーク (上は勝率を表すプレイヤー、下は相手)
// idPrefix: clipPath の id の接頭辞 (同じページに複数のグラフがあっても重ならないように)
// height, left: グラフの高さと左の余白 (viewBox の単位。幅は CHART_W)
export function chartSvg({ points, maxPly, height = 140, left = 28, cursor = null, topMark = null, bottomMark = null, idPrefix = 'wrc', ariaLabel = '形勢グラフ' }) {
    const { maxX, x, y } = geometry(height, maxPly, left);
    const parts = [];
    for (const v of [0, 0.25, 0.5, 0.75, 1]) {
        parts.push(`<line x1="${left}" x2="${CHART_W - M.r}" y1="${y(v)}" y2="${y(v)}" stroke="${v === 0.5 ? '#667' : '#2a2d44'}"`
            + `${v === 0.5 ? ' stroke-dasharray="4 3"' : ''}/>`);
        parts.push(`<text class="wrc__axis" x="${left - 4}" y="${y(v) + 3}" text-anchor="end">${v * 100}%</text>`);
    }
    const step = maxX <= 20 ? 5 : maxX <= 60 ? 10 : 20;
    for (let t = 0; t <= maxX; t += step) {
        parts.push(`<text class="wrc__axis" x="${x(t)}" y="${height - 4}" text-anchor="middle">${t}</text>`);
    }
    if (cursor !== null) {
        parts.push(`<line x1="${x(cursor)}" x2="${x(cursor)}" y1="${M.t}" y2="${y(0)}" stroke="rgba(255,255,255,0.55)" stroke-width="1.2"/>`);
    }
    if (points.length) {
        const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(p.ply).toFixed(1)},${y(p.prob).toFixed(1)}`).join('');
        const area = `${line}L${x(points[points.length - 1].ply).toFixed(1)},${y(0.5)}L${x(points[0].ply).toFixed(1)},${y(0.5)}Z`;
        parts.push(`<clipPath id="${idPrefix}-top"><rect x="0" y="0" width="${CHART_W}" height="${y(0.5)}"/></clipPath>`
            + `<clipPath id="${idPrefix}-bot"><rect x="0" y="${y(0.5)}" width="${CHART_W}" height="${height}"/></clipPath>`);
        parts.push(`<path d="${area}" style="fill:${markColor(topMark)};fill-opacity:${FILL_OPACITY}" clip-path="url(#${idPrefix}-top)"/>`);
        parts.push(`<path d="${area}" style="fill:${markColor(bottomMark)};fill-opacity:${FILL_OPACITY}" clip-path="url(#${idPrefix}-bot)"/>`);
        parts.push(`<path d="${line}" fill="none" stroke="#8fd3ff" stroke-width="1.6"/>`);
        for (const p of points) {
            const cx = x(p.ply);
            const cy = y(p.prob);
            const title = p.title ? `<title>${esc(p.title)}</title>` : '';
            if (p.ring) parts.push(`<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="5.5" fill="none" style="stroke:${p.ring}" stroke-width="1.5"/>`);
            parts.push(p.solved
                ? `<rect x="${(cx - 2.6).toFixed(1)}" y="${(cy - 2.6).toFixed(1)}" width="5.2" height="5.2" style="fill:#0c0c16;stroke:${p.color};stroke-width:1.4">${title}</rect>`
                : `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="2.6" style="fill:${p.color}">${title}</circle>`);
        }
    }
    return `<svg viewBox="0 0 ${CHART_W} ${height}" role="img" aria-label="${esc(ariaLabel)}">${parts.join('')}</svg>`;
}

// グラフ上の位置 (clientX) → 手数 (0〜maxPly)
export function plyFromClientX(svg, clientX, maxPly, { height = 140, left = 28 } = {}) {
    const rect = svg.getBoundingClientRect();
    if (!rect.width) return null;
    const vx = ((clientX - rect.left) / rect.width) * CHART_W;
    const ply = geometry(height, maxPly, left).plyAt(vx);
    return Math.max(0, Math.min(maxPly, ply));
}

const OUT_LABEL_W = 16; // 脱落の文字 (マーク×) の間隔

// 3 人以上用の積み上げ面グラフ (調整パネルと分析画面で共用)。各手数の縦の幅が勝率の内訳 (合計 100%)。上から marks の順 (形勢バーの左から右と同じ)。
// points: [{ ply, probs: { マーク: 勝率 }, movedBy, drop (打った人の勝率が大きく下がった手), title }] (解析できた局面のみ。ply の昇順)
// outs: [{ ply, mark }] (脱落した手数。縦線と「マーク×」を描く)。maxPly: 横軸の右端の手数 (10 未満なら 10)
// cursor: 縦線を引く手数 (null なら無し)。rings: [{ ply, color }] (打った人の色の四角を輪で囲む)
export function stackedChartSvg({ marks, points, outs = [], maxPly, height = 160, left = 28, cursor = null, rings = [], ariaLabel = '形勢グラフ' }) {
    const top = 14;
    const ph = height - top - 24; // 下は、打った人の色の帯と手数の目盛り
    const maxX = Math.max(10, maxPly);
    const x = ply => left + (ply / maxX) * (CHART_W - left - M.r);
    const y = share => top + (1 - share) * ph;
    const at = (px, share) => `${px.toFixed(1)},${y(share).toFixed(1)}`;
    const parts = [];

    // 1 局面だけのときは面の幅が 0 になるので、少し幅を持たせる
    const xs = points.length === 1 ? [x(points[0].ply) - 1.5, x(points[0].ply) + 1.5] : points.map(p => x(p.ply));
    const cols = points.length === 1 ? [points[0], points[0]] : points;
    let above = cols.map(() => 0); // 上の席までの合計
    if (points.length) {
        for (const mark of marks) {
            const below = cols.map((p, i) => above[i] + p.probs[mark]);
            const upper = above.map((s, i) => at(xs[i], 1 - s));
            const lower = below.map((s, i) => at(xs[i], 1 - s)).reverse();
            parts.push(`<path data-mark="${esc(mark)}" d="M${upper.join('L')}L${lower.join('L')}Z"`
                + ` style="fill:${markColor(mark)};fill-opacity:0.62" stroke="#0c0c16" stroke-width="0.8"/>`);
            above = below;
        }
    }
    for (const v of [0, 0.25, 0.5, 0.75, 1]) {
        parts.push(`<line x1="${left}" x2="${CHART_W - M.r}" y1="${y(v)}" y2="${y(v)}" stroke="rgba(255,255,255,0.16)"/>`);
        parts.push(`<text class="wrc__axis" x="${left - 4}" y="${y(v) + 3}" text-anchor="end">${v * 100}%</text>`);
    }
    const step = maxX <= 20 ? 5 : maxX <= 60 ? 10 : 20;
    for (let t = 0; t <= maxX; t += step) {
        parts.push(`<text class="wrc__axis" x="${x(t)}" y="${height - 3}" text-anchor="middle">${t}</text>`);
    }

    if (cursor !== null) {
        parts.push(`<line class="wrc__cursor" x1="${x(cursor)}" x2="${x(cursor)}" y1="${top}" y2="${y(0)}" stroke="#fff" stroke-width="1.6"/>`);
    }
    for (const { ply, color } of rings) {
        parts.push(`<circle cx="${x(ply).toFixed(1)}" cy="${y(0) + 5.5}" r="5.5" fill="none" style="stroke:${color}" stroke-width="1.5"/>`);
    }
    for (const ply of new Set(outs.map(o => o.ply))) {
        parts.push(`<line x1="${x(ply)}" x2="${x(ply)}" y1="${top}" y2="${y(0)}" stroke="rgba(255,255,255,0.8)" stroke-dasharray="3 3"/>`);
    }
    // 「マーク×」は縦線の上に置き、重なるときは間を空ける (左から右へ押し出した後、右端からはみ出す分を左へ戻す)
    const labels = outs.map(o => ({ ...o, at: x(o.ply) })).sort((a, b) => a.ply - b.ply);
    for (let i = 1; i < labels.length; i++) labels[i].at = Math.max(labels[i].at, labels[i - 1].at + OUT_LABEL_W);
    for (let i = labels.length - 1; i >= 0; i--) {
        labels[i].at = Math.min(labels[i].at, i === labels.length - 1 ? CHART_W - 9 : labels[i + 1].at - OUT_LABEL_W);
    }
    for (const { mark, at: px } of labels) {
        const color = markColor(mark);
        const paths = markIconPaths(mark);
        if (!paths) {
            parts.push(`<text x="${px.toFixed(1)}" y="${top - 4}" text-anchor="middle" font-size="10" style="fill:${color}">${esc(mark)}×</text>`);
            continue;
        }
        // 16×16 の線画を 9.6 の大きさで置き、右に × を添える
        parts.push(`<g transform="translate(${(px - 8.5).toFixed(1)},${top - 12.5}) scale(0.6)" fill="none" stroke-width="3" style="stroke:${color}">${paths}</g>`
            + `<text x="${(px + 4.5).toFixed(1)}" y="${top - 4}" text-anchor="middle" font-size="10" style="fill:${color}">×</text>`);
    }

    for (const p of points) {
        const cx = x(p.ply);
        if (p.movedBy) {
            parts.push(`<rect x="${(cx - 2.5).toFixed(1)}" y="${y(0) + 3}" width="5" height="5" style="fill:${markColor(p.movedBy)}"`
                + `${p.drop ? ' stroke="#ff4d5e" stroke-width="2"' : ''}/>`);
        }
        const w = (CHART_W - left - M.r) / maxX;
        parts.push(`<rect x="${(cx - w / 2).toFixed(1)}" y="${top}" width="${w.toFixed(1)}" height="${ph + 10}" fill="transparent">`
            + `${p.title ? `<title>${esc(p.title)}</title>` : ''}</rect>`);
    }
    return `<svg viewBox="0 0 ${CHART_W} ${height}" role="img" aria-label="${esc(ariaLabel)}">${parts.join('')}</svg>`;
}
