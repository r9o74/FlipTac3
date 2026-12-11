import test from 'node:test';
import assert from 'node:assert/strict';
import {
    gradeByLoss, summarizeChoice, turningPoints, GRADES, replay, positionKey, requestAnalysis, createReview, toEval,
} from '../js/analysis.js';
import { createState, currentMark, getValidMoves, applyMove } from '../js/rules.js';

const pt = x => x / 100; // 勝率のポイント → 0〜1

test('gradeByLoss: どれを選んでも大差ない局面 (幅 5 未満) は大差なし', () => {
    assert.equal(gradeByLoss(pt(0), pt(4)), 'flat');
    assert.equal(gradeByLoss(pt(4), pt(4.9)), 'flat');
});

test('gradeByLoss: ほぼ最善なら、幅 20 以上の局面で好手、それ未満で良い', () => {
    assert.equal(gradeByLoss(pt(0), pt(30)), 'great');
    assert.equal(gradeByLoss(pt(0), pt(20)), 'great');
    assert.equal(gradeByLoss(pt(0), pt(10)), 'good');
    assert.equal(gradeByLoss(pt(1.5), pt(19)), 'good');
    assert.equal(gradeByLoss(pt(0), pt(5)), 'good');
});

test('gradeByLoss: 幅の大きい局面では、幅の 1 割以内の損失もほぼ最善', () => {
    assert.equal(gradeByLoss(pt(6), pt(60)), 'great');
    assert.equal(gradeByLoss(pt(7), pt(60)), 'normal');
});

test('gradeByLoss: 損失で 普通 / 疑問手 / 悪手', () => {
    assert.equal(gradeByLoss(pt(5), pt(30)), 'normal');
    assert.equal(gradeByLoss(pt(12), pt(30)), 'dubious');
    assert.equal(gradeByLoss(pt(20), pt(30)), 'bad');
    assert.equal(gradeByLoss(pt(45), pt(50)), 'bad');
});

test('gradeByLoss: 幅が損失の上限になるので、幅の小さい局面に重い分類は付かない', () => {
    for (let s = 5; s < 8; s += 0.5) {
        for (let l = 0; l <= s; l += 0.5) assert.ok(['good', 'normal'].includes(gradeByLoss(pt(l), pt(s))), `${l} ${s}`);
    }
});

test('gradeByLoss: 基準値を差し替えられる', () => {
    const t = { nearBestAbs: 2, nearBestRel: 0.1, greatSpread: 50, flatSpread: 5, normalLoss: 8, badLoss: 30 };
    assert.equal(gradeByLoss(pt(0), pt(30), t), 'good');
    assert.equal(gradeByLoss(pt(25), pt(40), t), 'dubious');
});

const cand = (prob, extra = {}) => ({ prob, solvedWin: false, solvedLoss: false, ...extra });

test('summarizeChoice: 損失・幅・最善手', () => {
    const c = summarizeChoice([cand(0.7), cand(0.4), cand(0.7), cand(0.2)], 1);
    assert.ok(Math.abs(c.spread - 0.5) < 1e-12);
    assert.ok(Math.abs(c.loss - 0.3) < 1e-12);
    assert.deepEqual(c.bestIndices, [0, 2]);
    assert.equal(c.grade, 'bad');
    assert.equal(summarizeChoice([cand(0.52), cand(0.5)], 0).grade, 'flat');
});

test('summarizeChoice: 例外 (一択・どれも負け・勝ちを逃した・CPU の初手)', () => {
    assert.equal(summarizeChoice([cand(0.3)], 0).grade, 'forced');
    const lost = [cand(0.1, { solvedLoss: true }), cand(0.4, { solvedLoss: true })];
    assert.equal(summarizeChoice(lost, 0).grade, 'lost');
    assert.equal(summarizeChoice(lost, 0).decided, true);
    const missed = [cand(0.9, { solvedWin: true }), cand(0.48, { solvedLoss: true })];
    assert.equal(summarizeChoice(missed, 1).grade, 'missed');
    assert.equal(summarizeChoice([cand(0.9), cand(0.1)], 1, { randomFirst: true }).grade, 'random');
});

test('turningPoints: 幅の大きい順に最大 5 つを選び、手数の順に並べる', () => {
    const choices = [
        { ply: 0, count: 16, spread: 0.9, decided: false, randomFirst: true },
        { ply: 3, count: 1, spread: 0.9, decided: false },
        { ply: 4, count: 5, spread: 0.35 },
        { ply: 5, count: 5, spread: 0.29 },
        { ply: 6, count: 5, spread: 0.8, decided: true },
        { ply: 7, count: 5, spread: 0.5 },
        { ply: 8, count: 5, spread: 0.6 },
        { ply: 9, count: 5, spread: 0.4 },
        { ply: 10, count: 5, spread: 0.45 },
        { ply: 11, count: 5, spread: 0.7 },
    ];
    assert.deepEqual(turningPoints(choices).map(c => c.ply), [7, 8, 9, 10, 11]);
});

// ランダムな 2 人対局の手順
function randomGame(size, seed) {
    let x = seed;
    const rand = () => ((x = (x * 1103515245 + 12345) % 2147483648) / 2147483648);
    let s = createState(size, 2);
    const moves = [];
    while (s.status === 'playing') {
        const legal = getValidMoves(s, currentMark(s));
        const m = legal[Math.floor(rand() * legal.length)];
        moves.push(m);
        s = applyMove(s, m[0], m[1]);
    }
    return { moves, final: s };
}

test('replay: 手順から局面の並びを作る。打てない手はエラー', () => {
    const { moves, final } = randomGame(5, 7);
    const states = replay(5, moves);
    assert.equal(states.length, moves.length + 1);
    assert.equal(positionKey(states.at(-1)), positionKey(final));
    assert.throws(() => replay(5, [[2, 2]]));
});

test('positionKey: 直前の手が違えば別の局面', () => {
    let a = createState(5, 2);
    a = applyMove(a, 0, 0); a = applyMove(a, 4, 4); a = applyMove(a, 0, 1);
    let b = createState(5, 2);
    b = applyMove(b, 0, 1); b = applyMove(b, 4, 4); b = applyMove(b, 0, 0);
    assert.deepEqual(a.board, b.board);
    assert.notEqual(positionKey(a), positionKey(b));
});

// 偽の解析: 手番の空きマス数などから決まる値を返す (同じ局面には同じ値)
let calls = 0;
function fakeAnalyze(state) {
    calls++;
    const key = positionKey(state);
    let h = 0;
    for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return Promise.resolve({ moverWinProb: (h % 1000) / 1000, solved: false, value: 0, depth: 3 });
}

test('requestAnalysis: 同じ局面は 1 回だけ解析する', async () => {
    const cache = new Map();
    calls = 0;
    const s = applyMove(createState(5, 2), 0, 0);
    const [r1, r2] = await Promise.all([requestAnalysis(cache, s, fakeAnalyze), requestAnalysis(cache, s, fakeAnalyze)]);
    assert.equal(calls, 1);
    assert.equal(r1, r2);
});

test('createReview: 全局面を解析し、打った手の評価がグラフの次の局面と一致する', async () => {
    const { moves } = randomGame(5, 11);
    let done;
    const finished = new Promise(resolve => { done = resolve; });
    const review = createReview({
        size: 5, moves, analyze: fakeAnalyze, randomFirstMarks: ['O'],
        onUpdate: () => { const p = review.progress(); if (p.done === p.total) done(); },
    });
    review.start();
    await finished;
    review.stop();
    for (let k = 0; k < review.n; k++) {
        const st = review.step(k);
        assert.ok(st.complete && st.choice);
        const next = review.evalOf(review.states[k + 1]);
        assert.equal(st.cands[st.playedIndex].prob, next.prob[st.mover]);
    }
    // O の初手はランダム扱い
    assert.equal(review.step(1).choice.grade, 'random');
    const sum = review.summary();
    assert.ok(sum);
    const count = c => GRADES.reduce((a, g) => a + c[g], 0);
    const total = count(sum.counts.X) + count(sum.counts.O);
    assert.equal(total, review.n);
});

test('createReview: 表示中のステップの候補手を先に解析する', async () => {
    const { moves } = randomGame(7, 3);
    const order = [];
    const review = createReview({
        size: 7, moves,
        analyze: (s) => { order.push(positionKey(s)); return fakeAnalyze(s); },
    });
    const k = Math.floor(review.n / 2);
    review.setFocus(k);
    review.start();
    await new Promise(r => setTimeout(r, 50));
    review.stop();
    const childKeys = new Set(review.step(k).children.filter(c => c.status === 'playing').map(positionKey));
    const first = order.slice(0, childKeys.size);
    assert.ok(first.every(key => childKeys.has(key)));
});

test('toEval: 終局の局面は勝者 100%', () => {
    const { final } = randomGame(5, 5);
    const ev = toEval(final, null);
    assert.equal(ev.prob[final.winner], 1);
    assert.ok(ev.final && ev.solved);
});
