import test from 'node:test';
import assert from 'node:assert/strict';
import { WINRATE_PARAMS } from '../js/winrate-params.js';
import { moverWinProb, paramsFor, CALIBRATED_SIZES, mpCalibration, boundProbs, confinedSide, shownMoverProb } from '../js/winrate.js';
import { WINRATE_MP_PARAMS } from '../js/winrate-mp-params.js';
import { WIN_PROB } from '../js/gameConfig.js';

const WIN = 30000;

test('moverWinProb: 学習側 (winrate_fit.py) の予測と一致する', () => {
    for (const [size, params] of Object.entries(WINRATE_PARAMS.sizes)) {
        assert.ok(params.examples.length > 0);
        for (const ex of params.examples) {
            const a = { value: ex.value, prev: ex.prev, depth: ex.depth, solved: Math.abs(ex.value) === WIN };
            const p = moverWinProb(Number(size), a, ex.empties);
            assert.ok(Math.abs(p - ex.p) < 1e-9, `size ${size}: ${p} vs ${ex.p}`);
        }
    }
});

test('読み切った局面: 勝つ側は 50% 以上、決着が近いほど高い', () => {
    for (const size of CALIBRATED_SIZES) {
        let prevWin = 1;
        for (let d = 1; d <= 60; d += 2) {
            const win = moverWinProb(size, { value: WIN, prev: 0, depth: d, solved: true }, 10);
            const lose = moverWinProb(size, { value: -WIN, prev: 0, depth: d + 1, solved: true }, 10);
            assert.ok(win >= 0.5 && lose <= 0.5);
            if (WINRATE_PARAMS.solved_form === 'lin' && params(size)['+'][1] <= 0) assert.ok(win <= prevWin + 1e-12);
            prevWin = win;
        }
    }
    function params(size) { return paramsFor(size).solved; }
});

test('較正していないサイズは近いサイズの係数を使う', () => {
    const p = paramsFor(4);
    assert.equal(p.calibrated, CALIBRATED_SIZES.includes(4));
    assert.ok(CALIBRATED_SIZES.includes(p.size));
});

const close = (a, b) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < 1e-9);

test('boundProbs: 脱落した人は 0、残っている人は下限以上・上限以下、合計 1', () => {
    assert.ok(close(boundProbs([1, 0], [true, true]), [0.95, 0.05]));
    assert.ok(close(boundProbs([0.6, 0.4], [true, true]), [0.6, 0.4]));
    // 3 人のうち 1 人が脱落: 残り 2 人の下限は 5%
    assert.ok(close(boundProbs([0.999, 0, 0.001], [true, false, true]), [0.95, 0, 0.05]));
    // 5 人: 下限は 1.25%。下限より上の人どうしの比は変わらない
    const p = boundProbs([0.99, 0.01, 0, 0, 0], [true, true, true, true, true]);
    assert.ok(Math.abs(p.reduce((a, b) => a + b, 0) - 1) < 1e-9);
    assert.ok(p.every(v => v >= 0.0125 - 1e-12 && v <= 0.95 + 1e-12), String(p));
});

test('mpCalibration / boundProbs: 学習側 (winrate_mp_fit.py) の予測と一致する', () => {
    assert.equal(WIN_PROB.max, 0.95); // winrate_mp_fit.py の MAX_PROB と同じ値
    for (const [size, params] of Object.entries(WINRATE_MP_PARAMS.sizes)) {
        const { temperature, moverBias } = mpCalibration(Number(size));
        for (const ex of params.examples) {
            const e = ex.logits.map((x, i) => (ex.can[i] ? Math.exp((x + (i === 0 ? moverBias : 0)) / temperature) : 0));
            const sum = e.reduce((a, b) => a + b, 0);
            const got = boundProbs(e.map(v => v / sum), ex.can);
            assert.ok(got.every((v, i) => Math.abs(v - ex.p[i]) < 1e-6), `size ${size}: ${got} vs ${ex.p}`);
        }
    }
});

// 盤面の文字列 ('X' 'O' '.') と、両者の直前の手から、αβ の局面を作る
function posOf(rows, headX, headO, turn = 0) {
    const size = rows.length;
    const cells = Int8Array.from(rows.join(''), ch => ({ X: 1, O: 2, '.': 0 })[ch]);
    return { size, cells, head: [headX, headO].map(([r, c]) => r * size + c), turn, winner: -1 };
}

// 幅 2 の壁 (ジャンプは 1 マス先までなので越えられない) で、O は左上の 2 マスに閉じ込められている
const walled = () => posOf(['O.XX.', 'XXXX.', 'XXXX.', '.....', '.....'], [2, 3], [0, 0]);

test('confinedSide: 分断されて、行けるマスが 2 倍以上違うときだけ、狭い側の席を返す', () => {
    assert.equal(confinedSide(walled()), 1);
    // 分断されていない (開始直後)
    assert.equal(confinedSide(posOf(['X....', '.....', '.....', '.....', '....O'], [0, 0], [4, 4])), -1);
    // 分断されていても広さが同じ (11 マスずつ) なら -1
    const even = posOf(['.XXOO.', '..XO..', '..XO..', '..XO..', '..XO..', '..XO..'], [0, 1], [0, 4]);
    assert.equal(confinedSide(even), -1);
});

test('confinedSide: 相手が踏み台になれるマスがある間は、分断とはみなさない', () => {
    // X の壁の 1 マス先が空いていて、ジャンプで越えられる
    assert.equal(confinedSide(posOf(['OX...', 'XX...', '.....', '.....', '.....'], [1, 1], [0, 0])), -1);
});

test('shownMoverProb: 閉じ込められた側は 5%、読み切りが狭い側の勝ちならそちらを優先する', () => {
    const unsolved = { value: 0, prev: 0, depth: 3, solved: false };
    assert.ok(Math.abs(shownMoverProb(unsolved, walled()) - 0.95) < 1e-9);
    assert.ok(Math.abs(shownMoverProb(unsolved, { ...walled(), turn: 1 }) - 0.05) < 1e-9);
    const narrowWins = { value: WIN, prev: 0, depth: 1, solved: true };
    assert.ok(shownMoverProb(narrowWins, { ...walled(), turn: 1 }) > 0.5);
});
