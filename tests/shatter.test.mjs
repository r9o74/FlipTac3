import test from 'node:test';
import assert from 'node:assert/strict';
import { PATTERNS, shatterPieces, splitPolygon, area, crackPlan, shardsFromCrack } from '../js/shatter.js';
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

test('crackPlan: 段階 1 は割れ目 1 本で 2 つ、段階 2 で割れ目が 1 本以上増える。破片は隙間なくマスを覆う', () => {
    let seed = 11;
    const rand = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
    const total = (pieces) => pieces.reduce((s, p) => s + area(p), 0);
    for (let k = 0; k < 200; k++) {
        const { stages: [s1, s2] } = crackPlan(rand, { branches: [1, 2] });
        assert.equal(s1.pieces.length, 2);
        // 1 本の割れ目を、中心付近の点から両側へ走る 2 本の線で描く (同じ直線上)
        assert.equal(s1.lines.length, 2);
        assert.deepEqual(s1.lines[0].from, s1.lines[1].from);
        assert.ok(Math.abs(total(s1.pieces) - 10000) < 1e-6);

        const added = s2.lines.filter(l => l.isNew).length;
        assert.ok(added >= 1 && added <= 2, `段階 2 で増えた割れ目 ${added}`);
        assert.equal(s2.lines.length, 2 + added);
        assert.equal(s2.pieces.length, 2 + added);
        assert.ok(Math.abs(total(s2.pieces) - 10000) < 1e-6);
        assert.ok(s2.parents.every(i => i === 0 || i === 1));

        const shards = shardsFromCrack(rand, s2.pieces, { total: [5, 7] });
        assert.ok(shards.length >= 5);
        assert.ok(Math.abs(total(shards.map(x => x.poly)) - 10000) < 1e-6);
        assert.ok(shards.every(x => x.parent >= 0 && x.parent < s2.pieces.length));
    }
});
