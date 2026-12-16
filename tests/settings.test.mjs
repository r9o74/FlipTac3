import test from 'node:test';
import assert from 'node:assert/strict';
import {
    DEFAULTS, sanitize, setPlayers, toggleSeat, stepLevel, setSize, sizeRange, allowedSizes, levelsAt, convertLevel,
    activeSeats, requiredModels, menuView, hasCpu,
} from '../js/settings.js';
import { MP_SIZES } from '../js/ai.js';

const label = l => `L${l}`;
const human = (s, i) => (s.seats[i].cpu ? toggleSeat(s, i) : s);
const cpu = (s, i) => (s.seats[i].cpu ? s : toggleSeat(s, i));

test('既定値: 2 人戦、X がプレイヤーで O が CPU Lv.1', () => {
    const s = sanitize(null);
    assert.equal(s.players, 2);
    assert.deepEqual(activeSeats(s).map(x => [x.mark, x.cpu, x.level]), [['X', false, 1], ['O', true, 1]]);
    assert.equal(s.size, 5);
    assert.equal(s.soundOn, true);
    assert.equal(s.vibrateOn, true);
    assert.equal(sanitize({ vibrateOn: false }).vibrateOn, false);
    assert.equal(Object.isFrozen(DEFAULTS), true);
});

test('旧形式の保存値を移行する', () => {
    // 人間 1 人 vs CPU (humanFirst: 人間が X)
    let s = sanitize({ players: 1, cpuLevel: 4, humanFirst: true, size: 7, soundOn: false });
    assert.deepEqual(activeSeats(s).map(x => [x.cpu, x.level]), [[false, 4], [true, 4]]);
    assert.equal(s.size, 7);
    assert.equal(s.soundOn, false);
    s = sanitize({ players: 1, cpuLevel: 5, humanFirst: false, size: 6 });
    assert.deepEqual(activeSeats(s).map(x => [x.cpu, x.level]), [[true, 5], [false, 5]]);
    assert.equal(s.size, 7, 'CPU 戦は奇数: 6 は 5 と 7 が等距離なので大きい方');
    // 旧: 対人戦 (players 2〜5) は全員プレイヤー
    s = sanitize({ players: 4, size: 8 });
    assert.equal(s.players, 4);
    assert.ok(activeSeats(s).every(x => !x.cpu));
    assert.equal(s.size, 8);
});

test('壊れた保存値は既定値に落ちる', () => {
    for (const raw of [undefined, null, 5, 'x', [], { players: 'a', seats: 3 }, { seats: [null, 7, { cpu: 'yes', level: 99 }] }]) {
        const s = sanitize(raw);
        assert.ok(s.players >= 2 && s.players <= 5);
        assert.equal(s.seats.length, 5);
        assert.ok(s.size >= 5 && s.size <= 9);
    }
});

test('保存値の往復で同じになる', () => {
    let s = sanitize(null);
    s = setPlayers(s, 3);
    s = cpu(s, 2);
    assert.deepEqual(sanitize(JSON.parse(JSON.stringify(s))), s);
});

test('人数を変えても席ごとの設定は残る', () => {
    let s = sanitize(null);
    s = cpu(human(s, 0), 0);
    s = setPlayers(s, 5);
    assert.equal(s.players, 5);
    assert.equal(s.seats[0].cpu, true);
    s = setPlayers(s, 2);
    assert.equal(s.seats[0].cpu, true);
    assert.equal(s.seats[1].cpu, true);
});

test('2 人戦のレベルと 3 人以上のレベルは相対位置で対応する', () => {
    assert.equal(convertLevel(1, 2, 3), 21);   // 最弱 → 最弱
    assert.equal(convertLevel(5, 2, 3), 25);   // 最強 (αβ) → 最強
    assert.equal(convertLevel(25, 3, 2), 5);
    assert.equal(convertLevel(21, 3, 2), 1);
    assert.equal(convertLevel(23, 4, 4), 23);
});

test('サイズの制限: CPU の席が無ければ 5〜9 の全整数', () => {
    let s = sanitize(null);
    s = human(s, 1);
    assert.deepEqual(allowedSizes(s), [5, 6, 7, 8, 9]);
    assert.equal(sizeRange(s).note, null);
    s = setSize(s, 6);
    assert.equal(s.size, 6);
    s = setPlayers(s, 4);
    assert.equal(s.size, 6, '人数だけでは変わらない');
});

test('サイズの制限: 2 人戦で CPU の席があれば奇数のみ', () => {
    let s = human(sanitize(null), 1);
    s = setSize(s, 6);
    assert.equal(s.size, 6);
    s = cpu(s, 1);                       // 6 → 奇数 (5 か 7。等距離は大きい方)
    assert.equal(s.size, 7);
    assert.deepEqual(sizeRange(s), { min: 5, max: 9, step: 2, note: 'odd' });
    assert.equal(setSize(s, 8).size, 9);
    assert.equal(setSize(s, 6).size, 7);
});

test('サイズの制限: 3 人以上で CPU の席があれば多人数のモデルがあるサイズのみ', () => {
    let s = setPlayers(sanitize(null), 3);
    s = human(s, 1);
    s = setSize(s, 8);
    assert.equal(s.size, 8);
    s = cpu(s, 1);
    assert.ok(MP_SIZES.includes(s.size));
    assert.equal(sizeRange(s).note, 'model');
    assert.deepEqual(allowedSizes(s), [5, 6, 7, 8, 9].filter(n => MP_SIZES.includes(n)));
    // 5〜9 の全サイズにモデルがあり、偶数サイズも選べる (2 人戦の CPU は奇数のみ)
    assert.deepEqual(MP_SIZES, [5, 6, 7, 8, 9]);
    assert.equal(setSize(s, 6).size, 6);
    assert.equal(setSize(s, 9).size, 9);
});

test('レベル: 席ごとに 1 段階ずつ動かし、端で止まる', () => {
    let s = cpu(sanitize(null), 1);
    s = setSize(s, 5);
    assert.deepEqual(levelsAt(2, 5), [1, 2, 3, 6, 4, 5]);
    assert.equal(stepLevel(s, 1, -1), s, '最弱から下へは動かない');
    s = stepLevel(s, 1, +1);
    assert.equal(s.seats[1].level, 2);
    for (let i = 0; i < 10; i++) s = stepLevel(s, 1, +1);
    assert.equal(s.seats[1].level, 5, '最強で止まる');
    assert.equal(stepLevel(s, 0, +1), s, 'プレイヤーの席は動かない');
    assert.equal(stepLevel(s, 4, +1), s, '人数外の席は動かない');
});

test('レベル: サイズで使えないレベルは近いレベルになる (Lv.3 は 5・7 のみ、NEW AI は 5・7・9)', () => {
    assert.deepEqual(levelsAt(2, 9), [1, 2, 6, 4, 5]);
    assert.deepEqual(levelsAt(2, 6), [1, 2, 5]);
    let s = cpu(sanitize(null), 0);
    s = setSize(s, 7);
    s = { ...s, seats: s.seats.map((x, i) => (i === 1 ? { cpu: true, level: 3 } : x)) };
    s = setSize(s, 9);
    assert.equal(s.seats[1].level, 2, 'Lv.3 → 9×9 に無いので近い Lv.2 (等距離は弱い方)');
    s = setSize(s, 7);
    assert.equal(s.seats[1].level, 2, '戻っても自動では戻らない');
});

test('menuView: 人数分の席だけ返し、矢印の有無を示す', () => {
    let s = setPlayers(sanitize(null), 5);
    s = cpu(s, 3);
    s = setSize(s, 5);
    const v = menuView(s, label);
    assert.equal(v.seats.length, 5);
    assert.deepEqual(v.seats.map(x => x.mark), ['X', 'O', 'Δ', '#', '&']);
    const seat = v.seats[3];
    assert.equal(seat.cpu, true);
    assert.equal(seat.canDown, false);
    assert.equal(seat.canUp, true);
    assert.equal(seat.levelLabel, label(seat.level));
    assert.equal(v.seats[0].canUp, false);
    assert.equal(v.size, s.size);
});

test('requiredModels: CPU の席が使うモデルだけ', () => {
    let s = sanitize(null);
    assert.deepEqual(requiredModels(s), []);                   // Lv.1 はモデル不要
    s = { ...s, seats: s.seats.map((x, i) => (i === 1 ? { cpu: true, level: 3 } : x)) };
    assert.deepEqual(requiredModels(s), ['lv3']);
    s = { ...s, seats: s.seats.map((x, i) => (i === 0 ? { cpu: true, level: 6 } : x)) };
    assert.deepEqual(requiredModels(s).sort(), ['lv3', 'lv4']);
    s = setPlayers(sanitize(null), 4);
    assert.deepEqual(requiredModels(cpu(s, 2)), ['mp']);
    assert.equal(hasCpu(human(s, 1)), false);
});
