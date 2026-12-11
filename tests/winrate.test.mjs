import test from 'node:test';
import assert from 'node:assert/strict';
import { WINRATE_PARAMS } from '../js/winrate-params.js';
import { moverWinProb, paramsFor, CALIBRATED_SIZES } from '../js/winrate.js';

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
