import test from 'node:test';
import assert from 'node:assert/strict';
import {
    createState, isValidMove, getValidMoves, placeMark, applyMove,
    currentMark, getPerimeterCells, countValidMoves,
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
    // X 自身も詰んでいるが、次の手番の人から順に脱落させ、着手した X は最後なので X の勝ち
    assert.deepEqual(s.eliminated, ['O', 'Δ']);
    assert.equal(s.status, 'finished');
    assert.equal(s.winner, 'X');
});

test('5人: マーク5種で生成される', () => {
    const s = createState(5, 5);
    assert.deepEqual(s.marks, ['X', 'O', 'Δ', '#', '&']);
    assert.equal(Object.keys(s.lastMove).length, 5);
});

test('3人: 詰んだ人は手番を待たずにその場で脱落する', () => {
    // Δ (0,0) の周りは (1,1) だけが空き。ジャンプ先 (0,2) (2,0) は埋まっている
    let s = createState(5, 3);
    s = set(s, [['Δ', 0, 0], ['O', 0, 1], ['O', 1, 0], ['X', 0, 2], ['X', 2, 0]]);
    s = { ...s, turn: 0 };
    s = applyMove(s, 1, 1); // X
    assert.deepEqual(s.lastEvent.eliminated, ['Δ']);
    assert.deepEqual(s.eliminated, ['Δ']);
    assert.equal(s.status, 'playing');
    assert.equal(currentMark(s), 'O');
    // 旧ルール (手番が回ってきたら脱落) では、Δ はまだ生き残っている
    assert.deepEqual(s.deferred, ['Δ']);
    // O が打つと手番が Δ の席を通り過ぎるので、旧ルールでも脱落済みになる
    s = applyMove(s, 1, 2);
    assert.equal(currentMark(s), 'X');
    assert.deepEqual(s.deferred, []);
    assert.deepEqual(s.lastEvent.eliminated, []);
});

test('2人: 自分で自分を詰ませたときは、相手の次の手で脱落する (その場では脱落しない)', () => {
    // X は (0,1) から角 (0,0) へ。周りは埋まり、(0,1) は自分のマークなので飛べず、(1,0) の先 (2,0) も埋まっている
    let s = createState(5, 2);
    s = set(s, [['X', 0, 1], ['O', 1, 1], ['O', 0, 2], ['O', 1, 0], ['O', 2, 0], ['O', 4, 4]]);
    s = { ...s, turn: 0 };
    s = applyMove(s, 0, 0);
    assert.equal(countValidMoves(s, 'X'), 0);
    assert.deepEqual(s.lastEvent.eliminated, []);
    assert.equal(s.status, 'playing');
    assert.equal(currentMark(s), 'O', '手番は相手に移る');
    // O が何か打った時点で X が脱落して終局する (とどめの対象は O の手)
    s = applyMove(s, 4, 3);
    assert.equal(s.status, 'finished');
    assert.equal(s.winner, 'O');
    assert.deepEqual(s.lastEvent.eliminated, ['X']);
});

test('2人: 自分も相手も詰んだら、着手した人の勝ち (その場で確定)', () => {
    let t = createState(3, 2);
    t = set(t, [['O', 0, 2], ['O', 1, 0], ['O', 2, 0], ['X', 0, 1], ['X', 1, 2], ['X', 1, 1], ['X', 2, 2], ['X', 0, 0]]);
    t = { ...t, turn: 0, lastMove: { ...t.lastMove, X: [1, 1] } };
    t = applyMove(t, 2, 1);
    assert.equal(countValidMoves(t, 'X'), 0);
    assert.equal(t.status, 'finished');
    assert.equal(t.winner, 'X');
});

test('3人で残り2人: 自分で自分を詰ませたときは、相手の次の手で脱落する (2人戦と同じ)', () => {
    // Δ は脱落済み。X は (0,1) から角 (0,0) へ置いて自分を詰ませる (2人戦のテストと同じ形)
    let s = { ...createState(5, 3), eliminated: ['Δ'] };
    s = set(s, [['X', 0, 1], ['O', 1, 1], ['O', 0, 2], ['O', 1, 0], ['O', 2, 0], ['O', 4, 4]]);
    s = { ...s, turn: 0 };
    s = applyMove(s, 0, 0);
    assert.equal(countValidMoves(s, 'X'), 0);
    assert.deepEqual(s.lastEvent.eliminated, []);
    assert.equal(s.status, 'playing');
    assert.equal(currentMark(s), 'O');
    s = applyMove(s, 4, 3);
    assert.equal(s.status, 'finished');
    assert.equal(s.winner, 'O');
    assert.deepEqual(s.lastEvent.eliminated, ['X']);
});

test('3人で3人とも残っているときは、自分を詰ませたらその場で脱落する', () => {
    let s = createState(5, 3);
    s = set(s, [['X', 0, 1], ['O', 1, 1], ['O', 0, 2], ['O', 1, 0], ['O', 2, 0], ['O', 4, 4], ['Δ', 4, 0]]);
    s = applyMove({ ...s, turn: 0 }, 0, 0);
    assert.deepEqual(s.lastEvent.eliminated, ['X']);
    assert.equal(s.status, 'playing');
    assert.equal(currentMark(s), 'O');
});

test('3人: 1人を詰ませて同時に自分も詰んだら、残り2人なので自分は相手の次の手まで残る', () => {
    // Δ (4,0) は (3,0)(3,1)(4,1) が埋まり、ジャンプ先 (2,0)(4,2) も埋まっている。X は角 (0,0) に置いて自分も詰む
    let s = createState(5, 3);
    s = set(s, [
        ['X', 0, 1], ['O', 1, 1], ['O', 0, 2], ['O', 1, 0], ['O', 2, 0], ['O', 4, 4],
        ['Δ', 4, 0], ['O', 3, 0], ['O', 3, 1], ['O', 4, 1], ['O', 4, 2],
    ]);
    assert.equal(countValidMoves(s, 'Δ'), 0);
    s = applyMove({ ...s, turn: 0 }, 0, 0);
    assert.deepEqual(s.lastEvent.eliminated, ['Δ']);
    assert.equal(s.status, 'playing');
    assert.equal(currentMark(s), 'O');
    s = applyMove(s, 4, 3);
    assert.equal(s.winner, 'O');
    assert.deepEqual(s.lastEvent.eliminated, ['X']);
});

// 旧ルール (2026-12 まで): 手番が回ってきた人に合法手が無ければ脱落させる
function applyMoveOld(state, r, c) {
    const mark = currentMark(state);
    const next = placeMark(state, mark, r, c);
    const eliminated = [...state.eliminated];
    const active = () => next.marks.filter(m => !eliminated.includes(m));
    let turn = state.turn;
    while (active().length > 1) {
        do {
            turn = (turn + 1) % next.marks.length;
        } while (eliminated.includes(next.marks[turn]));
        if (countValidMoves(next, next.marks[turn]) > 0) break;
        eliminated.push(next.marks[turn]);
    }
    const remaining = active();
    const finished = remaining.length <= 1;
    return { ...next, eliminated, turn, status: finished ? 'finished' : 'playing', winner: finished ? remaining[0] : null };
}

test('その場で脱落させても、勝者と手番の順は旧ルールと同じ (乱数対局)', () => {
    let seed = 2026;
    const rand = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
    const pick = (s) => {
        const moves = getValidMoves(s, currentMark(s));
        return moves[Math.floor(rand() * moves.length)];
    };
    for (let size = 3; size <= 9; size++) {
        for (let players = 2; players <= 5; players++) {
            for (let game = 0; game < 60; game++) {
                let now = createState(size, players);
                let old = now;
                while (now.status === 'playing') {
                    assert.equal(old.status, 'playing');
                    assert.equal(now.turn, old.turn);
                    // 旧ルールでまだ生き残っている脱落者 = deferred
                    assert.deepEqual([...now.deferred].sort(), now.eliminated.filter(m => !old.eliminated.includes(m)).sort());
                    const [r, c] = pick(now);
                    now = applyMove(now, r, c);
                    old = applyMoveOld(old, r, c);
                }
                // 旧ルールは勝負が決まった後も続くことがある。最後まで進めても勝者は同じ
                while (old.status === 'playing') {
                    const [r, c] = pick(old);
                    old = applyMoveOld(old, r, c);
                }
                assert.equal(now.winner, old.winner);
            }
        }
    }
});

test('2人: 相手を詰ませる手は、その場で脱落させる (とどめ)', () => {
    // O が角 (0,0) で詰む盤面。X が (2,2) から (1,1) に置くと O は動けなくなり、X にはまだ置ける手がある
    let s = createState(5, 2);
    s = set(s, [['O', 0, 0], ['X', 0, 1], ['X', 1, 0], ['X', 0, 2], ['X', 2, 0], ['X', 2, 2]]);
    s = applyMove({ ...s, turn: 0 }, 1, 1);
    assert.equal(s.status, 'finished');
    assert.equal(s.winner, 'X');
    assert.deepEqual(s.lastEvent.eliminated, ['O']);
});
