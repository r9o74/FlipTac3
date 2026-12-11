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

// 現在の手番のマークで着手し、手番交代と脱落判定まで行う。
export function applyMove(state, r, c) {
    if (state.status === 'finished') return state;
    const mark = currentMark(state);
    if (!isValidMove(state, mark, r, c)) return state;

    let next = placeMark(state, mark, r, c);
    const eliminated = [...state.eliminated];
    const justEliminated = [];
    const active = () => next.marks.filter(m => !eliminated.includes(m));

    let turn = state.turn;
    while (active().length > 1) {
        do {
            turn = (turn + 1) % next.marks.length;
        } while (eliminated.includes(next.marks[turn]));

        if (countValidMoves(next, next.marks[turn]) > 0) break;
        eliminated.push(next.marks[turn]);
        justEliminated.push(next.marks[turn]);
    }

    const remaining = active();
    const finished = remaining.length <= 1;
    return {
        ...next,
        eliminated,
        turn,
        status: finished ? 'finished' : 'playing',
        winner: finished ? (remaining[0] ?? null) : null,
        lastEvent: { eliminated: justEliminated },
    };
}
