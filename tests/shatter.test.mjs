import test from 'node:test';
import assert from 'node:assert/strict';
import { PATTERNS, shatterPieces, splitPolygon, area } from '../js/shatter.js';
import { FX } from '../js/gameConfig.js';

const SQUARE = [[0, 0], [100, 0], [100, 100], [0, 100]];

test('splitPolygon: 2 つに分けた面積の合計は元と同じ。横切らない直線は null', () => {
    const [a, b] = splitPolygon(SQUARE, [50, 30], 0.3);
    assert.ok(Math.abs(area(a) + area(b) - 10000) < 1e-6);
    assert.equal(splitPolygon(SQUARE, [50, -10], 0), null);
});

test('どのパターンも、マスを隙間なく (面積の合計 = マス) 複数の破片に分ける', () => {
    let seed = 99;
    const rand = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
    for (const name of Object.keys(PATTERNS)) {
        const params = FX.elimination.shatterPatterns[name];
        assert.ok(params, `gameConfig.js に ${name} の設定がある`);
        for (let k = 0; k < 300; k++) {
            const pieces = PATTERNS[name](rand, params);
            assert.ok(pieces.length >= 2, `${name}: 破片が 2 枚以上`);
            const total = pieces.reduce((s, p) => s + area(p), 0);
            assert.ok(Math.abs(total - 10000) < 1e-3, `${name}: 面積の合計 ${total}`);
            for (const p of pieces) {
                assert.ok(p.length >= 3);
                for (const [x, y] of p) assert.ok(x >= -1e-9 && x <= 100 + 1e-9 && y >= -1e-9 && y <= 100 + 1e-9);
            }
        }
    }
});

test('shatterPieces: 重みに応じてパターンを選ぶ (重み 0 は選ばない)', () => {
    let seed = 7;
    const rand = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
    const seen = new Set();
    for (let k = 0; k < 500; k++) seen.add(shatterPieces(FX.elimination.shatterPatterns, rand).name);
    assert.deepEqual([...seen].sort(), Object.keys(PATTERNS).sort());
    const only = { ...FX.elimination.shatterPatterns, radial: { ...FX.elimination.shatterPatterns.radial, weight: 0 } };
    for (let k = 0; k < 200; k++) assert.notEqual(shatterPieces(only, rand).name, 'radial');
});
