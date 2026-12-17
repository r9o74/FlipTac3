// FlipTac ルール判定 (純粋関数。DOM / ort 非依存)
// GameState は不変として扱い、更新は常に新しいオブジェクトを返す。

export const MARKS = ['X', 'O', 'Δ', '#', '&'];
export const MIN_SIZE = 3;
export const MAX_SIZE = 15;

export function createState(size, playerCount) {
    const marks = MARKS.slice(0, playerCount);
    const lastMove = {};
    for (const m of marks) lastMove[m] = null;
    return {
        size,
        marks,
        board: Array.from({ length: size }, () => Array(size).fill(null)),
        lastMove,
        eliminated: [],
        deferred: [],
        turn: 0,
        status: 'playing',
        winner: null,
        lastEvent: { eliminated: [] },
    };
}

export function currentMark(state) {
    return state.marks[state.turn];
}

export function isPerimeter(size, r, c) {
    return r === 0 || r === size - 1 || c === 0 || c === size - 1;
}

export function getPerimeterCells(size) {
    const cells = [];
    for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
            if (isPerimeter(size, r, c)) cells.push([r, c]);
        }
    }
    return cells;
}

export function isValidMove(state, mark, r, c) {
    const { size, board, lastMove } = state;
    if (r < 0 || c < 0 || r >= size || c >= size) return false;
    if (board[r][c] !== null) return false;

    const last = lastMove[mark];
    if (last === null || last === undefined) return isPerimeter(size, r, c);

    const [lr, lc] = last;
    const dr = r - lr;
    const dc = c - lc;
    // 通常移動: 8近傍
    if (Math.abs(dr) <= 1 && Math.abs(dc) <= 1) return true;
    // ジャンプ移動: 縦横に2マス、間が自分以外のマーク
    if (dr === 0 && Math.abs(dc) === 2) return isOpponentMark(board[lr][(lc + c) / 2], mark);
    if (dc === 0 && Math.abs(dr) === 2) return isOpponentMark(board[(lr + r) / 2][lc], mark);
    return false;
}

function isOpponentMark(cell, mark) {
    return cell !== null && cell !== mark;
}

export function getValidMoves(state, mark) {
    const moves = [];
    for (let r = 0; r < state.size; r++) {
        for (let c = 0; c < state.size; c++) {
            if (isValidMove(state, mark, r, c)) moves.push([r, c]);
        }
    }
    return moves;
}

export function countValidMoves(state, mark) {
    return getValidMoves(state, mark).length;
}

// 盤面と lastMove のみ更新 (手番・脱落処理はしない)。AI の先読み用。
export function placeMark(state, mark, r, c) {
    const board = state.board.map(row => row.slice());
    board[r][c] = mark;
    return { ...state, board, lastMove: { ...state.lastMove, [mark]: [r, c] } };
}

// 現在の手番のマークで着手し、脱落判定と手番交代まで行う。
// 脱落はその場で行う (仕様: 演出_仕様.md 0 章): 着手のたびに生き残っている全員を調べ、合法手が 0 の人を脱落させる。
// 同時に詰んだ人は次の手番の人から手番順に、着手した本人は最後に脱落させ、生き残りが 1 人になったら止める
// (着手した人が自分と相手を同時に詰ませたら、着手した人の勝ち)。一度合法手が 0 になった人は 0 のまま
// (8 近傍は埋まったまま、ジャンプの着地先と外周は埋まる一方) なので、勝者は「手番が回ってきたら脱落」の旧ルールと同じ。
//
// 残り 2 人の例外 (演出_仕様.md 0 章の追記): 生き残りが 2 人のとき (2 人対戦、または 3 人以上の対局で残り 2 人になったとき)、
// 着手した人が自分自身を詰ませた (相手にはまだ置ける手がある) なら、その場で脱落させない。
// 手番は相手に移り、相手が次に何かの手を打った時点で (その手の脱落判定で) 脱落させて、勝敗を確定する (とどめの演出はそのときに出る)。
// 相手を詰ませたときは、これまでどおりその場で脱落させる。生き残りの数は判定する時点で数える
// (3 人のうち 1 人を詰ませて、同時に自分も詰んだ手なら、残り 2 人になったので自分は脱落させない)。
//
// deferred: 旧ルールではまだ生き残っている脱落者 (詰んだ後、手番がまだその席を通っていない人)。
// 学習時 (旧ルール) と同じ局面を多人数 CPU に渡すために持つ (lv4-mp.js の mpPosFromState)。対局の進行には使わない。
export function applyMove(state, r, c) {
    if (state.status === 'finished') return state;
    const mark = currentMark(state);
    if (!isValidMove(state, mark, r, c)) return state;

    const next = placeMark(state, mark, r, c);
    const { marks } = state;
    const n = marks.length;
    const eliminated = [...state.eliminated];
    const justEliminated = [];
    const alive = () => marks.filter(m => !eliminated.includes(m));

    for (let k = 1; k <= n && alive().length > 1; k++) {
        const m = marks[(state.turn + k) % n];
        if (m === mark && alive().length === 2) continue; // 残り 2 人: 自分を詰ませただけなら、相手の次の手まで脱落させない
        if (eliminated.includes(m) || countValidMoves(next, m) > 0) continue;
        eliminated.push(m);
        justEliminated.push(m);
    }

    const remaining = alive();
    const finished = remaining.length <= 1;
    let turn = state.turn;
    let deferred = [];
    if (!finished) {
        // 手番が通り過ぎた席 (着手した席の次から、次の手番の席の手前まで) の脱落者は、旧ルールでも脱落する
        const passed = new Set();
        do {
            turn = (turn + 1) % n;
            if (eliminated.includes(marks[turn])) passed.add(marks[turn]);
        } while (eliminated.includes(marks[turn]));
        deferred = [...(state.deferred ?? []), ...justEliminated].filter(m => !passed.has(m));
    }
    return {
        ...next,
        eliminated,
        deferred,
        turn,
        status: finished ? 'finished' : 'playing',
        winner: finished ? (remaining[0] ?? null) : null,
        lastEvent: { eliminated: justEliminated },
    };
}
