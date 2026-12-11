import test from 'node:test';
import assert from 'node:assert/strict';
import {
    createState, isValidMove, getValidMoves, placeMark, applyMove,
    currentMark, getPerimeterCells,
} from '../js/rules.js';

const set = (state, cells) => {
    let s = state;
    for (const [mark, r, c] of cells) s = placeMark(s, mark, r, c);
    return s;
};

test('初手: 外周のみ可', () => {
    const s = createState(5, 2);
    assert.equal(isValidMove(s, 'X', 0, 2), true);
    assert.equal(isValidMove(s, 'X', 4, 4), true);
    assert.equal(isValidMove(s, 'X', 2, 2), false);
    assert.equal(isValidMove(s, 'X', 1, 1), false);
});

test('初手: 埋まっている外周は不可', () => {
    const s = placeMark(createState(5, 2), 'O', 0, 2);
    assert.equal(isValidMove(s, 'X', 0, 2), false);
});

test('外周セルの数は 4n-4', () => {
    assert.equal(getPerimeterCells(5).length, 16);
    assert.equal(getPerimeterCells(3).length, 8);
    assert.equal(getPerimeterCells(10).length, 36);
});

test('通常移動: 8近傍の空きマス', () => {
    const s = placeMark(createState(5, 2), 'X', 2, 2);
    assert.equal(getValidMoves(s, 'X').length, 8);
    assert.equal(isValidMove(s, 'X', 2, 2), false);
    assert.equal(isValidMove(s, 'X', 2, 4), false);
    assert.equal(isValidMove(s, 'X', 4, 4), false);
});

test('盤面外への移動は不可', () => {
    const s = placeMark(createState(3, 2), 'X', 0, 0);
    assert.equal(isValidMove(s, 'X', -1, 0), false);
    assert.equal(isValidMove(s, 'X', 0, 3), false);
});

test('ジャンプ: 縦横のみ、間が相手のマークのときだけ', () => {
    const base = createState(5, 3);
    // 間が相手 (O)
    let s = set(base, [['O', 2, 3], ['X', 2, 2]]);
    assert.equal(isValidMove(s, 'X', 2, 4), true);
    // 間が空
    s = set(base, [['X', 2, 2]]);
    assert.equal(isValidMove(s, 'X', 2, 4), false);
    // 間が自分
    s = set(base, [['X', 2, 3], ['X', 2, 2]]);
    assert.equal(isValidMove(s, 'X', 2, 4), false);
    // 斜めは不可
    s = set(base, [['O', 3, 3], ['X', 2, 2]]);
    assert.equal(isValidMove(s, 'X', 4, 4), false);
    // 縦
    s = set(base, [['Δ', 3, 2], ['X', 2, 2]]);
    assert.equal(isValidMove(s, 'X', 4, 2), true);
    // 着地先が埋まっていれば不可
    s = set(base, [['O', 2, 3], ['O', 2, 4], ['X', 2, 2]]);
    assert.equal(isValidMove(s, 'X', 2, 4), false);
});

test('ジャンプ: 脱落者のマークも飛び越え対象', () => {
    let s = createState(5, 3);
    s = { ...s, eliminated: ['Δ'] };
    s = set(s, [['Δ', 2, 3], ['X', 2, 2]]);
    assert.equal(isValidMove(s, 'X', 2, 4), true);
});

test('applyMove: 手番が交代し lastMove が更新される', () => {
    let s = createState(5, 2);
    s = applyMove(s, 0, 0);
    assert.equal(currentMark(s), 'O');
    assert.deepEqual(s.lastMove.X, [0, 0]);
    assert.equal(s.board[0][0], 'X');
});

test('applyMove: 不正な手は状態を変えない', () => {
    const s = createState(5, 2);
    assert.equal(applyMove(s, 2, 2), s);
});

test('applyMove: 元の状態を破壊しない', () => {
    const s = createState(5, 2);
    applyMove(s, 0, 0);
    assert.equal(s.board[0][0], null);
    assert.equal(s.turn, 0);
});

test('2人: 相手に合法手がなくなると終局 (3x3)', () => {
    // X が (0,0)、O が (0,1) 相当の状況を直接作る
    let s = createState(3, 2);
    // O: 角 (2,2) に置く。X: (0,0) に置く。O の手番で O は (2,2) から移動可能なので継続。
    s = applyMove(s, 0, 0); // X
    assert.equal(s.status, 'playing');
    // O が動けなくなる盤面を構築: O を (0,2) に置き、周囲を埋める
    let t = createState(3, 2);
    t = set(t, [['O', 0, 2], ['X', 0, 1], ['X', 1, 2], ['X', 1, 1], ['X', 2, 2]]);
    t = { ...t, turn: 0 };
    // X が (2,1) に置くと O は隣接 (0,1)(1,1)(1,2) がすべて埋まり、
    // ジャンプ先 (0,0): (0,1) 越え可能 → 合法手あり
    let u = applyMove(t, 2, 1);
    assert.equal(u.status, 'playing');
    assert.deepEqual(u.lastEvent.eliminated, []);
    // (0,0) を先に埋めておけばジャンプも不可 → O 脱落で X の勝ち
    let v = set(t, [['X', 0, 0]]);
    v = { ...v, turn: 0, lastMove: { ...v.lastMove, X: [1, 1] } };
    v = applyMove(v, 2, 1);
    assert.equal(v.status, 'finished');
    assert.equal(v.winner, 'X');
    assert.deepEqual(v.lastEvent.eliminated, ['O']);
});

test('終局後の applyMove は何もしない', () => {
    const s = { ...createState(5, 2), status: 'finished', winner: 'X' };
    assert.equal(applyMove(s, 0, 0), s);
});

test('3人: 脱落者をスキップして進行、連続脱落で終局', () => {
    // 3x3 で Δ と O が動けない状況を作る
    let s = createState(3, 3);
    s = set(s, [
        ['Δ', 0, 0], ['O', 2, 2],
        ['X', 0, 1], ['X', 1, 0], ['X', 1, 1], ['X', 1, 2], ['X', 2, 0], ['X', 2, 1], ['X', 0, 2],
    ]);
    s = { ...s, turn: 0, lastMove: { ...s.lastMove, X: [0, 2] } };
    // 盤面は全て埋まっている状態から、X が最後の空きを置く必要があるので空きを1つ作る
    s.board[0][2] = null;
    s = applyMove(s, 0, 2);
    // Δ (0,0) 周囲は全て埋まり、ジャンプ先もなし → 脱落。O (2,2) も同様。
    assert.deepEqual(s.eliminated.sort(), ['O', 'Δ'].sort());
    assert.equal(s.status, 'finished');
    assert.equal(s.winner, 'X');
});

test('5人: マーク5種で生成される', () => {
    const s = createState(5, 5);
    assert.deepEqual(s.marks, ['X', 'O', 'Δ', '#', '&']);
    assert.equal(Object.keys(s.lastMove).length, 5);
});
