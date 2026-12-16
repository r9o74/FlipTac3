// 形勢グラフの SVG (調整パネルの形勢グラフ js/winrate-graph.js と分析画面 js/analysis-view.js で共用)。
// 横軸は手数 (盤上のマークの数)、縦軸は 1 人のプレイヤーから見た勝率。50% との間を、上はそのプレイヤーのマークの色、下は相手のマークの色で塗る。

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
