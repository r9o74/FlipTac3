import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createState, applyMove, getValidMoves, currentMark } from '../js/rules.js';
import { posFromState, scanMoves, applyToPos, encode, search, pickMove, NUM_PLANES } from '../js/lv4.js';

const vectors = JSON.parse(readFileSync(new URL('./data/lv4_vectors.json', import.meta.url)));

// 乱数対局で rules.js と同じ合法手・勝敗になるか
test('Pos: 合法手と終局判定が rules.js と一致する', () => {
    let seed = 12345;
    const rand = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
    for (const size of [3, 4, 5, 6, 7, 9, 10, 15]) {
        for (let game = 0; game < 30; game++) {
            let state = createState(size, 2);
            let pos = posFromState(state, 'X');
            while (state.status === 'playing') {
                const mark = currentMark(state);
                const expected = getValidMoves(state, mark).map(([r, c]) => r * size + c).sort((a, b) => a - b);
                const buf = new Int16Array(4 * size);
                const n = scanMoves(pos, pos.turn, buf);
                assert.deepEqual(Array.from(buf.subarray(0, n)).sort((a, b) => a - b), expected);
                // 状態から作り直した Pos も、手で進めた Pos と同じ
                assert.deepEqual(posFromState(state, mark).cells, pos.cells);
                assert.deepEqual(posFromState(state, mark).head, pos.head);

                const cell = expected[Math.floor(rand() * expected.length)];
                state = applyMove(state, Math.floor(cell / size), cell % size);
                pos = applyToPos(pos, cell);
                // Pos は旧ルール (手番が回ってきたら脱落)。自分で自分を詰ませた手では rules.js だけがその場で終局する。
                // そのときも、Pos を最後まで進めれば勝者は同じ
                if (pos.winner >= 0) assert.equal(state.status, 'finished');
                if (state.status === 'finished') {
                    while (pos.winner < 0) {
                        const k = scanMoves(pos, pos.turn, buf);
                        pos = applyToPos(pos, buf[Math.floor(rand() * k)]);
                    }
                    assert.equal(pos.winner, state.marks.indexOf(state.winner));
                }
            }
        }
    }
});

function replay(c) {
    let state = createState(c.size, 2);
    for (const [r, col] of c.history) {
        // Python の対局の着手を、rules.js 側で合法性を確認しながら再生する
        assert.ok(getValidMoves(state, currentMark(state)).some(([a, b]) => a === r && b === col));
        state = applyMove(state, r, col);
    }
    return state;
}

test('encode: 学習側 (features.py) と同じ入力平面', () => {
    for (const c of vectors.cases) {
        const state = replay(c);
        const pos = posFromState(state, currentMark(state));
        const got = encode(pos);
        assert.equal(got.length, NUM_PLANES * c.size * c.size);
        assert.deepEqual(Array.from(got), c.planes);
    }
});

// 学習側 (mcts.py) と同じ疑似ネットワークで探索し、訪問回数・選ぶ手が一致するか
const stub = async (pos) => {
    const size = pos.size;
    const planes = encode(pos);
    const area = size * size;
    let mine = 0;
    let opp = 0;
    for (let i = 0; i < area; i++) {
        mine += planes[4 * area + i];
        opp += planes[5 * area + i];
    }
    const logits = new Float32Array(area);
    for (let i = 0; i < area; i++) logits[i] = ((i * 7) % 13) / 4;
    return { logits, value: Math.max(-1, Math.min(1, (mine - opp) / 16)) };
};

test('MCTS: 学習側と訪問回数・選ぶ手が一致する', async () => {
    for (const c of vectors.cases) {
        const state = replay(c);
        const pos = posFromState(state, currentMark(state));
        const res = await search(pos, stub, { sims: vectors.sims });
        assert.deepEqual(res.moves.map(m => [Math.floor(m / c.size), m % c.size]), c.moves);
        assert.deepEqual(res.visits, c.visits);
        const best = pickMove(res);
        assert.deepEqual([Math.floor(best / c.size), best % c.size], c.best);
    }
});

test('pickMove: 温度つきは訪問回数に比例して選ぶ', () => {
    const r = { moves: [10, 11, 12], visits: [0, 3, 1], priors: [0.5, 0.3, 0.2] };
    assert.equal(pickMove(r, 0), 11);
    assert.equal(pickMove(r, 1, () => 0.0), 11);   // 先頭 (訪問 0) は選ばれない
    assert.equal(pickMove(r, 1, () => 0.99), 12);
});

test('selectionProbs: ① 訪問回数への温度', async () => {
    const { selectionProbs } = await import('../js/lv4.js');
    const r = { moves: [1, 2, 3], visits: [0, 30, 10], priors: [0.2, 0.5, 0.3], q: [null, 0.5, 0.1] };
    assert.deepEqual(selectionProbs(r, 'visits', 0), [0, 1, 0]);
    const p1 = selectionProbs(r, 'visits', 1);
    assert.ok(Math.abs(p1[1] - 0.75) < 1e-12 && Math.abs(p1[2] - 0.25) < 1e-12 && p1[0] === 0);
    const p2 = selectionProbs(r, 'visits', 2); // √30 : √10
    assert.ok(Math.abs(p2[1] / p2[2] - Math.sqrt(3)) < 1e-9);
});

test('selectionProbs: ② 方策への温度 (= softmax(logit/T))', async () => {
    const { selectionProbs } = await import('../js/lv4.js');
    const logits = [0.3, 1.2, -0.5];
    const softmax = (xs) => { const e = xs.map(Math.exp); const t = e.reduce((a, b) => a + b); return e.map(x => x / t); };
    const r = { moves: [1, 2, 3], visits: [0, 0, 0], priors: softmax(logits), q: [null, null, null] };
    assert.deepEqual(selectionProbs(r, 'policy', 0), [0, 1, 0]);
    for (const T of [0.5, 1, 3]) {
        const got = selectionProbs(r, 'policy', T);
        softmax(logits.map(x => x / T)).forEach((x, k) => assert.ok(Math.abs(got[k] - x) < 1e-9));
    }
});

test('selectionProbs: ③ 評価値への温度 (訪問した手のみ)', async () => {
    const { selectionProbs } = await import('../js/lv4.js');
    const r = { moves: [1, 2, 3], visits: [0, 30, 10], priors: [0.6, 0.3, 0.1], q: [null, 0.2, 0.4] };
    assert.deepEqual(selectionProbs(r, 'q', 0), [0, 1, 0]); // T=0 は最多訪問
    const p = selectionProbs(r, 'q', 0.1);
    assert.equal(p[0], 0);
    assert.ok(Math.abs(p[2] / p[1] - Math.exp(2)) < 1e-9);
});

test('sampleIndex: 確率 0 の手は選ばない', async () => {
    const { sampleIndex } = await import('../js/lv4.js');
    assert.equal(sampleIndex([0, 1, 0], () => 0), 1);
    assert.equal(sampleIndex([0, 0.5, 0.5, 0], () => 0.999999), 2);
    assert.equal(sampleIndex([0.25, 0.75], () => 0.3), 1);
});
