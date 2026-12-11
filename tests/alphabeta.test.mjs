import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createState, applyMove, getValidMoves, currentMark } from '../js/rules.js';
import { posFromState } from '../js/lv4.js';
import { AlphaBeta, WIN } from '../js/alphabeta.js';

const vectors = JSON.parse(readFileSync(new URL('./data/ab_vectors.json', import.meta.url)));

function replay(c) {
    let state = createState(c.size, 2);
    for (const [r, col] of c.history) {
        assert.ok(getValidMoves(state, currentMark(state)).some(([a, b]) => a === r && b === col));
        state = applyMove(state, r, col);
    }
    return state;
}

const isLegal = (state, cell) => getValidMoves(state, currentMark(state))
    .some(([r, c]) => r * state.size + c === cell);

test('評価関数と固定深さの探索値が学習側 (search.py) と一致する', () => {
    for (const c of vectors.cases) {
        const state = replay(c);
        const pos = posFromState(state, currentMark(state));
        assert.equal(new AlphaBeta(c.size, { ttBits: 14 }).evaluate(pos, pos.turn), c.eval);
        c.values.forEach((expected, i) => {
            const r = new AlphaBeta(c.size, { ttBits: 14 }).search(pos, i + 1);
            assert.equal(r.value, expected, `size ${c.size} depth ${i + 1}`);
            assert.ok(isLegal(state, r.move));
        });
    }
});

test('完全読みの勝敗が学習側と一致する', () => {
    for (const c of vectors.cases.filter(c => 'solve' in c)) {
        const state = replay(c);
        const pos = posFromState(state, currentMark(state));
        const { win, move } = new AlphaBeta(c.size, { ttBits: 18 }).solve(pos);
        assert.equal(win, c.solve);
        assert.ok(isLegal(state, move));
    }
});

test('反復深化: 置換表を使い回しても合法手を返し、勝ち局面では勝ちを読み切る', () => {
    const ab = new AlphaBeta(5, { ttBits: 16 });
    for (const c of vectors.cases.filter(c => c.size === 5)) {
        const state = replay(c);
        const pos = posFromState(state, currentMark(state));
        const r = ab.choose(pos, 30);
        assert.ok(isLegal(state, r.move));
        assert.ok(r.depth >= 1);
        if (c.solve && Math.abs(r.value) === WIN) assert.equal(r.value, WIN);
    }
});

test('solveMoves: 勝ちの手があることと、局面の完全読みの勝敗が一致する', () => {
    const ab = new AlphaBeta(5, { ttBits: 18 });
    for (const c of vectors.cases.filter(c => c.size === 5 && 'solve' in c)) {
        const state = replay(c);
        const mark = currentMark(state);
        const cells = getValidMoves(state, mark).map(([r, col]) => r * 5 + col);
        const verdicts = ab.solveMoves(posFromState(state, mark), cells, 60000);
        assert.ok(!verdicts.includes(null));
        assert.equal(verdicts.includes('win'), c.solve);
    }
});

test('analyze (形勢の解析): 深さごとの値が学習側 (winrate.py) と一致する', () => {
    let maxNodeRatio = 0;
    for (const c of vectors.cases) {
        const state = replay(c);
        const pos = posFromState(state, currentMark(state));
        const r = new AlphaBeta(c.size).analyze(pos, vectors.analyze_budget);
        const py = c.analyze;
        // 置換表の位置の決め方が違うのでノード数はわずかに違い、予算の境目で完了する深さが 1 つずれることがある
        assert.ok(Math.abs(r.depth - py.length) <= 1, `size ${c.size}: depth ${r.depth} vs ${py.length}`);
        const k = Math.min(r.depth, py.length);
        const pyLast = py[k - 1][0];
        const pyPrev = k >= 2 ? py[k - 2][0] : pyLast;
        if (k === r.depth) {
            assert.equal(r.value, pyLast);
            assert.equal(r.prev, pyPrev);
        }
        assert.equal(r.solved, Math.abs(r.value) === WIN);
        // 共通して完了した深さまでの値と累計ノード数
        for (let i = 0; i < k; i++) assert.equal(r.history[i][0], py[i][0]);
        maxNodeRatio = Math.max(maxNodeRatio, Math.abs(r.history[k - 1][1] / py[k - 1][1] - 1));
    }
    assert.ok(maxNodeRatio < 0.1, `node count differs by ${maxNodeRatio}`);
});
