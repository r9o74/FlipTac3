import test from 'node:test';
import assert from 'node:assert/strict';
import {
    gradeByLoss, summarizeChoice, turningPoints, turningPointIndex, GRADES, replay, positionKey, requestAnalysis, createReview, toEval,
    isReversal, criticalChoice, judgeCritical, chanceVerdict, judgeChance,
} from '../js/analysis.js';
import { FX } from '../js/gameConfig.js';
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

test('turningPointIndex: S と勝率の変動の幾何平均 (ポイント)', () => {
    assert.equal(turningPointIndex(0.4, 0.4), 40);
    assert.equal(turningPointIndex(0.64, 0.01), 8);
    assert.equal(turningPointIndex(0.9, 0), 0);
    assert.equal(turningPointIndex(0, 0.9), 0);
});

test('turningPoints: 転機指数の大きい順に最大 5 つを選び、手数の順に並べる', () => {
    const choices = [
        { ply: 0, count: 16, spread: 0.9, swing: 0.9, decided: false, randomFirst: true },
        { ply: 3, count: 1, spread: 0.9, swing: 0.9, decided: false },
        { ply: 4, count: 5, spread: 0.35, swing: 0.35 },
        { ply: 5, count: 5, spread: 0.9, swing: 0.01 },   // 幅が大きいだけ (指数 9)
        { ply: 6, count: 5, spread: 0.8, swing: 0.8, decided: true },
        { ply: 7, count: 5, spread: 0.5, swing: 0.5 },
        { ply: 8, count: 5, spread: 0.6, swing: 0.6 },
        { ply: 9, count: 5, spread: 0.4, swing: 0.4 },
        { ply: 10, count: 5, spread: 0.45, swing: 0.45 },
        { ply: 11, count: 5, spread: 0.7, swing: 0.7 },
        { ply: 12, count: 5, spread: 0.2, swing: 0.9 },   // 指数 42: 幅は小さいが勝率が大きく動いた
    ];
    assert.deepEqual(turningPoints(choices).map(c => c.ply), [7, 8, 10, 11, 12]);
    assert.equal(turningPoints(choices).find(c => c.ply === 7).index, 50);
    assert.deepEqual(turningPoints([{ ply: 1, count: 5, spread: 0.3, swing: 0.01 }]), []);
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

test('isReversal: 不利から有利へ大きく上がった手だけ (gameConfig.js の FX.swing の既定値)', () => {
    const opts = FX.swing;
    assert.equal(isReversal(0.3, 0.7, opts), true);
    assert.equal(isReversal(0.45, 1, opts), true, '読み切りで勝ちになった');
    assert.equal(isReversal(0.45, 0.62, opts), false, '上がり幅が足りない');
    assert.equal(isReversal(0.55, 0.95, opts), false, 'もともと有利');
    assert.equal(isReversal(0.2, 0.55, opts), false, '打った後も有利と言えない');
    assert.equal(isReversal(0.7, 0.3, opts), false, '下がった');
    assert.equal(isReversal(undefined, 0.9, opts), false, '打つ前の勝率が分からない');
});

const plain = prob => ({ prob, solvedWin: false, solvedLoss: false });

test('criticalChoice: 好手と悪手に分かれる局面で好手を選んだときだけ (gameConfig.js の FX.critical の既定値)', () => {
    const opts = FX.critical;
    const cands = [0.9, 0.2, 0.1, 0.15, 0.3].map(plain);
    const hit = criticalChoice(cands, 0, opts);
    assert.ok(hit);
    assert.deepEqual(hit.bad, [1, 2, 3, 4]);
    assert.equal(criticalChoice(cands, 4, opts), null, '悪手を選んだ');
    assert.equal(criticalChoice([0.9, 0.9, 0.89, 0.2].map(plain), 0, opts), null, '好手がありふれている');
    assert.equal(criticalChoice([0.6, 0.55, 0.5, 0.45].map(plain), 0, opts), null, '幅が小さい');
    assert.equal(criticalChoice([0.9, 0.5, 0.88, 0.85].map(plain), 0, opts), null, '悪手が少ない');
    assert.equal(criticalChoice([plain(0.5)], 0, opts), null, '一択');
    const allWin = [0.99, 0.98, 0.97].map(p => ({ prob: p, solvedWin: true, solvedLoss: false }));
    assert.equal(criticalChoice(allWin, 0, opts), null, 'どれを選んでも勝ち');
});

test('judgeCritical: 打つ前の局面の候補手をすべて解析して判定する。悪手のマスを返す', async () => {
    // 左上 (0,0) に置くと勝てて、ほかのマスに置くと負ける偽の解析
    const analyze = async s => ({ moverWinProb: s.board[0][0] ? 0.05 : 0.8, solved: false, value: 0, depth: 3 });
    const before = createState(5, 2);
    const opts = FX.critical;
    const cache = new Map();
    const hit = await judgeCritical({ cache, before, move: [0, 0], analyze, opts });
    assert.ok(hit);
    assert.equal(hit.cells.length, getValidMoves(before, currentMark(before)).length - 1);
    assert.ok(hit.cells.every(([r, c]) => r !== 0 || c !== 0));
    assert.equal(await judgeCritical({ cache, before, move: [0, 1], analyze, opts }), null, '悪手を打った');
    assert.equal(await judgeCritical({ cache, before, move: [2, 2], analyze, opts }), null, '打てない手');
    const failing = async () => { throw new Error('解析できない'); };
    assert.equal(await judgeCritical({ cache: new Map(), before, move: [0, 0], analyze: failing, opts }), null, '解析に失敗したら流さない');
});

test('chanceVerdict: ① 相手の悪手で逆転の条件を満たした / ② 逆転の条件を満たす手がある (どちらかで発生)', () => {
    const opts = FX.swing;
    const one = chanceVerdict({ oppGrade: 'bad', before: 0.3, after: 0.7, options: [0.6, 0.7] }, opts);
    assert.equal(one.blunder, true);
    assert.ok(Math.abs(one.gain - 0.4) < 1e-9);
    assert.deepEqual(one.reversals, []);
    assert.equal(chanceVerdict({ oppGrade: 'missed', before: 0.3, after: 0.7, options: [] }, opts).blunder, true, '勝ち逃しも悪手');
    assert.equal(chanceVerdict({ oppGrade: 'dubious', before: 0.3, after: 0.7, options: [0.7] }, opts), null, '悪手でなければ ① にならない');
    assert.equal(chanceVerdict({ oppGrade: 'bad', before: 0.3, after: 0.45, options: [0.4] }, opts), null, '勝率が逆転の条件を満たさない');
    const two = chanceVerdict({ oppGrade: 'good', before: 0.5, after: 0.4, options: [0.3, 0.65, null, 1] }, opts);
    assert.equal(two.blunder, false);
    assert.deepEqual(two.reversals, [1, 3]);
    assert.equal(chanceVerdict({ oppGrade: null, before: 0.5, after: 0.55, options: [0.9] }, opts), null, '今の勝率が 50% 以上なら ② にならない');
});

test('judgeChance: 相手の候補手とプレイヤーの候補手を解析して判定し、② の手のマスを返す', async () => {
    const opts = FX.swing;
    let before = createState(5, 2);
    before = applyMove(before, 0, 0); // X
    const move = getValidMoves(before, currentMark(before))[0]; // O の手
    const state = applyMove(before, move[0], move[1]);
    const player = currentMark(state); // X
    const target = getValidMoves(state, player)[0];
    // X が target に置いた局面だけ X の勝ち (手番の O から見て 0.1)、ほかは 0.6 (X から見て 0.4)
    const analyze = async s => ({ moverWinProb: s.board[target[0]][target[1]] === player ? 0.1 : 0.6, solved: false, value: 0, depth: 3 });
    const hit = await judgeChance({ cache: new Map(), before, move, state, probBefore: 0.5, probAfter: 0.4, analyze, opts });
    assert.ok(hit);
    assert.equal(hit.blunder, false);
    assert.deepEqual(hit.cells, [target]);
    const none = async () => ({ moverWinProb: 0.6, solved: false, value: 0, depth: 3 });
    assert.equal(await judgeChance({ cache: new Map(), before, move, state, probBefore: 0.5, probAfter: 0.4, analyze: none, opts }), null);
});

// ---------- 3 人以上 (勝率は残り人数の等分を 50% とした値で判定する) ----------

test('toEval: 3 人以上は解析結果 (マークごとの勝率) をそのまま使い、終局は勝者 100%', () => {
    const state = createState(5, 3);
    const probs = { X: 0.5, O: 0.3, 'Δ': 0.2 };
    assert.deepEqual(toEval(state, probs).prob, probs);
    const done = toEval({ ...state, status: 'finished', winner: 'O' }, null);
    assert.deepEqual(done.prob, { X: 0, O: 1, 'Δ': 0 });
    assert.equal(done.winner, 'O');
});

test('summarizeChoice: players を渡すと、換算した値で分類する。表示用の差はそのまま', () => {
    // 5 人の 25% → 10% は、2 人戦の尺度では 57% → 31%
    const c = summarizeChoice([cand(0.25), cand(0.1)], 1, { players: 5 });
    assert.equal(c.grade, 'bad');
    assert.ok(Math.abs(c.shownLoss - 0.15) < 1e-12);
    assert.ok(Math.abs(c.shownSpread - 0.15) < 1e-12);
    assert.ok(c.loss > 0.26 && c.loss < 0.27);
    assert.equal(c.best, 0.25);
    assert.equal(summarizeChoice([cand(0.25), cand(0.1)], 1).grade, 'dubious'); // 2 人戦の尺度なら 15 ポイントの損
});

test('isReversal: players を渡すと、等分からの上がり方で判定する', () => {
    assert.equal(isReversal(0.1, 0.35, FX.swing), false); // 2 人戦なら 35% はまだ不利
    assert.equal(isReversal(0.1, 0.35, FX.swing, 5), true); // 5 人の 35% は 2 人戦の 68%
    assert.equal(isReversal(0.2, 0.45, FX.swing, 4), true);
    assert.equal(isReversal(0.34, 0.6, FX.swing, 3), false); // 打つ前がもう有利 (等分以上)
});

test('createReview: 3 人対局の全局面を解析して、手を分類する', async () => {
    const size = 5;
    let state = createState(size, 3);
    const moves = [];
    while (state.status === 'playing' && moves.length < 60) {
        const move = getValidMoves(state, currentMark(state))[0];
        moves.push(move);
        state = applyMove(state, ...move);
    }
    assert.equal(state.status, 'finished');
    assert.equal(replay(size, moves, 3).at(-1).winner, state.winner);
    const analyze = async s => Object.fromEntries(s.marks.map(m => [m, s.eliminated.includes(m) ? 0 : 1 / (3 - s.eliminated.length)]));
    let done;
    const finished = new Promise(resolve => { done = resolve; });
    const review = createReview({
        size, moves, players: 3, analyze,
        onUpdate: () => { const p = review.progress(); if (p.done === p.total) done(); },
    });
    review.start();
    await finished;
    review.stop();
    const summary = review.summary();
    assert.deepEqual(Object.keys(summary.counts), review.marks);
    assert.equal(review.marks.length, 3);
    for (let k = 0; k < review.n; k++) assert.ok(review.step(k).choice, `${k}`);
});

test('judgeCritical: 3 人以上でも候補手を解析する', async () => {
    const before = [[0, 0], [0, 4], [4, 0]].reduce((s, m) => applyMove(s, ...m), createState(5, 3));
    const moves = getValidMoves(before, 'X');
    assert.ok(moves.length >= 3);
    // 1 手目の候補だけ良く、他は大きく悪い
    const good = moves[0];
    const analyze = async s => {
        const x = s.lastMove.X?.[0] === good[0] && s.lastMove.X?.[1] === good[1] ? 0.6 : 0.1;
        return { X: x, O: (1 - x) / 2, 'Δ': (1 - x) / 2 };
    };
    const found = await judgeCritical({ cache: new Map(), before, move: good, analyze, opts: FX.critical });
    assert.equal(found.cells.length, moves.length - 1);
});
