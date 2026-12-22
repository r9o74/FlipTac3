import test from 'node:test';
import assert from 'node:assert/strict';
import { stackedChartSvg, CHART_W } from '../js/winrate-chart.js';
import { markIconPaths } from '../js/mark-icons.js';

// 面の path (data-mark ごと) の頂点。前半が上の境界 (左 → 右)、後半が下の境界 (右 → 左)
function bands(svg) {
    return Object.fromEntries([...svg.matchAll(/<path data-mark="(.+?)" d="M(.+?)Z"/g)].map(([, mark, d]) => {
        const pts = d.split('L').map(s => s.split(',').map(Number));
        const half = pts.length / 2;
        return [mark, { upper: pts.slice(0, half), lower: pts.slice(half).reverse() }];
    }));
}

test('stackedChartSvg: 上から席の順に積み、すき間なく全体を埋める', () => {
    const marks = ['X', 'O', 'Δ'];
    const points = [
        { ply: 0, probs: { X: 0.5, O: 0.3, 'Δ': 0.2 } },
        { ply: 1, probs: { X: 0.1, O: 0.9, 'Δ': 0 } },
    ];
    const b = bands(stackedChartSvg({ marks, points, maxPly: 1 }));
    assert.deepEqual(Object.keys(b), marks);
    for (let i = 0; i < points.length; i++) {
        const total = b['Δ'].lower[i][1] - b.X.upper[i][1]; // グラフ全体の高さ
        assert.ok(total > 0);
        assert.equal(b.X.lower[i][1], b.O.upper[i][1]);
        assert.equal(b.O.lower[i][1], b['Δ'].upper[i][1]);
        for (const m of marks) {
            assert.ok(Math.abs((b[m].lower[i][1] - b[m].upper[i][1]) / total - points[i].probs[m]) < 0.002, `${m} ${i}`);
        }
    }
});

test('stackedChartSvg: 局面が 1 つでも面に幅があり、0 個なら面を描かない。脱落は同じ手なら縦線 1 本', () => {
    const marks = ['X', 'O', 'Δ'];
    const one = stackedChartSvg({ marks, points: [{ ply: 0, probs: { X: 0.4, O: 0.3, 'Δ': 0.3 } }], maxPly: 0 });
    const { upper } = bands(one).X;
    assert.ok(upper[1][0] > upper[0][0]);
    assert.equal(bands(stackedChartSvg({ marks, points: [], maxPly: 0 })).X, undefined);

    const out = stackedChartSvg({ marks, points: [], outs: [{ ply: 5, mark: 'O' }, { ply: 5, mark: 'Δ' }], maxPly: 8 });
    assert.equal(out.match(/stroke-dasharray/g).length, 1);
    // 脱落のラベルは、手番表示と同じ線画のマークと ×
    assert.ok(out.includes(markIconPaths('O')) && out.includes(markIconPaths('Δ')) && out.includes(`viewBox="0 0 ${CHART_W} 160"`));
    assert.equal(out.match(/>×<\/text>/g).length, 2);
    // 線画の無いマークは文字で出す
    assert.ok(stackedChartSvg({ marks: ['&'], points: [], outs: [{ ply: 1, mark: '&' }], maxPly: 8 }).includes('&amp;×'));
});

test('stackedChartSvg: 脱落の文字は重ならず、右端からはみ出さない', () => {
    const outs = [{ ply: 46, mark: 'X' }, { ply: 47, mark: 'O' }, { ply: 47, mark: 'Δ' }];
    const svg = stackedChartSvg({ marks: ['X', 'O', 'Δ'], points: [], outs, maxPly: 47 });
    const xs = [...svg.matchAll(/<text x="([\d.]+)" y="10"/g)].map(m => Number(m[1]));
    assert.equal(xs.length, 3);
    assert.ok(xs.every((v, i) => (i === 0 || v - xs[i - 1] >= 15.9) && v <= CHART_W - 4), String(xs));
});
