// 部屋の状態の遷移 (純粋関数。Durable Object からも node --test からも使う)
// 部屋は不変として扱い、更新は常に新しいオブジェクトを返す。時刻 now は呼び出し側が渡す (ms)。
//
// room: {
//   size,                 盤面サイズ
//   status: 'lobby' (マッチング画面。終局後もここに戻る) | 'playing' | 'closed',
//   seats: [席, ...],      席の順がマークの順 (X, O, Δ, #, &)
//       人間: { cpu: false, token, inLobby }   token: 切れた人が同じ席に戻るための合い札。inLobby: false は前の対局の結果を見ている
//       CPU:  { cpu: true, level }
//       退出: { left: true }                  対局中に退出した席 (終局までサーバーが打つ)
//   host,                 ホストのトークン (CPU の席の変更と START ができる)
//   state, moves,         対局中の局面 (rules.js) と手順 [[行, 列], ...]
//   clock: { extra: { マーク: 追加の持ち時間の残り (ms) }, startsAt: 今の手番の時間を数え始める時刻 } (対局中だけ)
//   last: { moves, seats } 直前に終局した対局 (結果画面にいる人が開き直したときに使う)
//   autoStartAt,          自動で対局を始める時刻 (予定が無ければ null)
// }
// time: 持ち時間などの設定 (config.js の timeControl)
// connected: つながっている人のトークンの配列
//
// 接続が切れただけでは部屋は変わらない (席は残り、時計は進む)。席を空けるのは、本人が退出した (leaveRoom) ときだけ。

import { createState, currentMark, isValidMove, applyMove } from '../../js/rules.js';
import { ERRORS, MAX_PLAYERS, isCpuLevel, startBlocker } from '../../js/online-protocol.js';
import { pickAutoMove } from './auto-move.js';

const isHuman = seat => !seat.cpu && !seat.left;

export function createRoom(size) {
    return { size, status: 'lobby', seats: [], host: null, state: null, moves: [], clock: null, last: null, autoStartAt: null };
}

// トークンが示す席の番号。無ければ -1
export function seatOf(seats, token) {
    if (!token) return -1;
    return seats.findIndex(s => isHuman(s) && s.token === token);
}

// 入室して席に着く。最初の人がホスト。戻り値: { room } または { error }
export function joinRoom(room, token) {
    if (room.status === 'playing') return { error: ERRORS.playing };
    if (room.status === 'closed') return { error: ERRORS.closed };
    if (room.seats.length >= MAX_PLAYERS) return { error: ERRORS.full };
    const seats = [...room.seats, { cpu: false, token, inLobby: true }];
    return { room: { ...room, seats, host: room.host ?? token } };
}

// ホストが CPU の席を変える。edit: { op: 'add', level } | { op: 'remove', index } | { op: 'level', index, level }
export function editCpu(room, token, { op, index, level }) {
    if (room.status !== 'lobby' || token !== room.host) return { error: ERRORS.badMessage };
    if (op === 'add') {
        if (room.seats.length >= MAX_PLAYERS) return { error: ERRORS.full };
        if (!isCpuLevel(level)) return { error: ERRORS.badMessage };
        return { room: { ...room, seats: [...room.seats, { cpu: true, level }] } };
    }
    if (!Number.isInteger(index) || !room.seats[index]?.cpu) return { error: ERRORS.badMessage };
    if (op === 'remove') return { room: { ...room, seats: room.seats.filter((_, i) => i !== index) } };
    if (op === 'level' && isCpuLevel(level)) {
        return { room: { ...room, seats: room.seats.map((s, i) => (i === index ? { cpu: true, level } : s)) } };
    }
    return { error: ERRORS.badMessage };
}

// 結果画面からマッチング画面に戻る (REPLAY)
export function returnToLobby(room, token) {
    const at = seatOf(room.seats, token);
    if (room.status !== 'lobby' || at < 0 || room.seats[at].inLobby) return { room, changed: false };
    const seats = room.seats.map((s, i) => (i === at ? { ...s, inLobby: true } : s));
    return { room: { ...room, seats }, changed: true };
}

// マッチング画面に出す席の一覧
export function lobbySeats(room, connected) {
    return room.seats.map(s => (s.cpu
        ? { cpu: true, level: s.level }
        : { cpu: false, host: s.token === room.host, connected: connected.includes(s.token), inLobby: s.inLobby }));
}

export function lobbyView(room, connected, now) {
    return {
        size: room.size,
        seats: lobbySeats(room, connected),
        startsIn: room.autoStartAt === null ? null : Math.max(0, room.autoStartAt - now),
    };
}

// 人間が 5 人そろって全員がマッチング画面にいれば、自動開始の予定を入れる。崩れたら取り消す
export function refreshAutoStart(room, connected, now, time) {
    const ready = room.status === 'lobby' && room.seats.length === MAX_PLAYERS
        && room.seats.every(s => !s.cpu && s.inLobby && connected.includes(s.token));
    if (ready === (room.autoStartAt !== null)) return { room, changed: false };
    return { room: { ...room, autoStartAt: ready ? now + time.autoStartMs : null }, changed: true };
}

// 次の手番を数え始める時刻。人間は画面の準備を (上限つきで) 待つ
function turnStart(seat, now, time) {
    return isHuman(seat) ? now + time.syncMs : now;
}

// 対局を始める (ホストの START・自動開始)。切れている人は席から外れる。戻り値: { room } または { error }
export function startMatch(room, connected, now, time) {
    if (room.status !== 'lobby' || startBlocker(room.size, lobbySeats(room, connected))) return { error: ERRORS.badMessage };
    const seats = room.seats.filter(s => s.cpu || connected.includes(s.token));
    const host = seatOf(seats, room.host) >= 0 ? room.host : seats.find(isHuman)?.token ?? null;
    const state = createState(room.size, seats.length);
    return {
        room: {
            ...room,
            status: 'playing',
            seats,
            host,
            state,
            moves: [],
            last: null,
            autoStartAt: null,
            clock: { extra: Object.fromEntries(state.marks.map(m => [m, time.extraMs])), startsAt: turnStart(seats[0], now, time) },
        },
    };
}

// 今の手番をサーバーが打つ時刻: 人間は持ち時間切れ (と通信の猶予)、退出した席はすぐ、CPU は手が届かないとき
export function dueAt(room, time) {
    const seat = room.seats[room.state.turn];
    const { startsAt, extra } = room.clock;
    if (seat.left) return startsAt + time.autoMs;
    if (seat.cpu) return startsAt + time.cpuMs;
    return startsAt + time.baseMs + extra[currentMark(room.state)] + time.graceMs;
}

// クライアントに送る時計。対局中でなければ null
export function clockView(room, now, time) {
    if (room.status !== 'playing') return null;
    return { baseMs: time.baseMs, extra: { ...room.clock.extra }, turn: currentMark(room.state), startsIn: room.clock.startsAt - now };
}

// 対局中の席の一覧 (クライアントに送る)
export function gameSeats(seats, connected) {
    return seats.map((s) => {
        if (s.left) return { left: true };
        return s.cpu ? { cpu: true, level: s.level } : { connected: connected.includes(s.token) };
    });
}

// CPU の手を計算する端末: ホスト。切れていれば、席の順で最初のつながっている人
export function driverToken(room, connected) {
    if (seatOf(room.seats, room.host) >= 0 && connected.includes(room.host)) return room.host;
    return room.seats.find(s => isHuman(s) && connected.includes(s.token))?.token ?? null;
}

// 手番の人の画面の準備ができた (演出が終わった): ここから時間を数える。戻り値: { room, changed }
export function readyTurn(room, token, ply, now) {
    const unchanged = { room, changed: false };
    if (room.status !== 'playing' || ply !== room.moves.length || now >= room.clock.startsAt) return unchanged;
    if (seatOf(room.seats, token) !== room.state.turn) return unchanged;
    return { room: { ...room, clock: { ...room.clock, startsAt: now } }, changed: true };
}

// 終局: マッチング画面に戻す。退出した席を除き、順番を 1 つずらして (先手が変わる) 全員を結果画面扱いにする
function finishMatch(room, moves) {
    const seats = room.seats.filter(s => !s.left).map(s => (s.cpu ? s : { ...s, inLobby: false }));
    return {
        ...room,
        status: 'lobby',
        seats: [...seats.slice(1), ...seats.slice(0, 1)],
        state: null,
        moves: [],
        clock: null,
        last: { moves, seats: room.seats },
    };
}

// 手を進めて、打った人の追加の持ち時間を left にする。戻り値: { room, ply }
function advance(room, r, c, left, now, time) {
    const mark = currentMark(room.state);
    const state = applyMove(room.state, r, c);
    const moves = [...room.moves, [r, c]];
    if (state.status === 'finished') return { room: finishMatch(room, moves), ply: moves.length };
    const clock = { extra: { ...room.clock.extra, [mark]: left }, startsAt: turnStart(room.seats[state.turn], now, time) };
    return { room: { ...room, state, moves, clock }, ply: moves.length };
}

function checkMove(room, r, c) {
    if (!Number.isInteger(r) || !Number.isInteger(c)) return ERRORS.badMessage;
    return isValidMove(room.state, currentMark(room.state), r, c) ? null : ERRORS.invalidMove;
}

// 人間の着手。戻り値: { room, ply } または { error }。持ち時間が切れているかは、呼ぶ前に dueMove で確かめる
export function playMove(room, token, r, c, now, time) {
    if (room.status !== 'playing') return { error: ERRORS.closed };
    if (seatOf(room.seats, token) !== room.state.turn) return { error: ERRORS.notYourTurn };
    const error = checkMove(room, r, c);
    if (error) return { error };
    const mark = currentMark(room.state);
    const elapsed = Math.max(0, now - room.clock.startsAt);
    const left = Math.max(0, room.clock.extra[mark] - Math.max(0, elapsed - time.baseMs));
    return advance(room, r, c, left, now, time);
}

// CPU の手 (端末が計算したもの)。ply: その端末が見ていた手数
export function cpuMove(room, ply, r, c, now, time) {
    if (room.status !== 'playing') return { error: ERRORS.closed };
    if (!room.seats[room.state.turn].cpu || ply !== room.moves.length) return { error: ERRORS.notYourTurn };
    const error = checkMove(room, r, c);
    if (error) return { error };
    return advance(room, r, c, room.clock.extra[currentMark(room.state)], now, time);
}

// サーバーが打つ時刻 (dueAt) を過ぎていれば打つ。戻り値: { room, ply, mark, r, c, auto } または null
export function dueMove(room, now, random, time) {
    if (room.status !== 'playing' || now < dueAt(room, time)) return null;
    const seat = room.seats[room.state.turn];
    const mark = currentMark(room.state);
    const [r, c] = pickAutoMove(room.state, random);
    const auto = seat.left ? 'left' : seat.cpu ? 'cpu' : 'timeout';
    const left = auto === 'timeout' ? 0 : room.clock.extra[mark];
    return { ...advance(room, r, c, left, now, time), mark, r, c, auto };
}

// 退出 (MENU)。戻り値: { room, kind }
//   'none'  席が無い (何もしない)
//   'lobby' マッチング画面の席が空いた
//   'abort' 2 人の対局で退出した: 対局は中断し、部屋は閉じる
//   'auto'  3 人以上の対局で退出した: その席はサーバーが打つ
//   'empty' 人がいなくなった: 部屋は閉じる
export function leaveRoom(room, token, now) {
    const at = seatOf(room.seats, token);
    if (at < 0 || room.status === 'closed') return { room, kind: 'none' };
    const playing = room.status === 'playing';
    const auto = playing && room.seats.length > 2;
    const seats = auto ? room.seats.map((s, i) => (i === at ? { left: true } : s)) : room.seats.filter((_, i) => i !== at);
    const nextHost = seats.find(isHuman)?.token ?? null;
    const host = room.host === token ? nextHost : room.host;
    const closed = { ...room, seats, host, status: 'closed', clock: null, autoStartAt: null };
    if (nextHost === null) return { room: closed, kind: 'empty' };
    if (playing && !auto) return { room: closed, kind: 'abort' };
    if (!auto) return { room: { ...room, seats, host }, kind: 'lobby' };
    const clock = room.state.turn === at ? { ...room.clock, startsAt: now } : room.clock;
    return { room: { ...room, seats, host, clock }, kind: 'auto' };
}

// 席に戻った人に見せる対局。対局中か、結果画面にいたなら { over, index, seats, moves }。マッチング画面なら null
export function resumedMatch(room, token) {
    const at = seatOf(room.seats, token);
    if (at < 0) return null;
    if (room.status === 'playing') return { over: false, index: at, seats: room.seats, moves: room.moves };
    if (room.seats[at].inLobby || !room.last) return null;
    return { over: true, index: seatOf(room.last.seats, token), seats: room.last.seats, moves: room.last.moves };
}

const PLAIN_TYPES = ['leave', 'return', 'start'];

// 届いたメッセージ (文字列) を読む。形式が合わなければ null
export function parseClientMessage(text) {
    if (typeof text !== 'string' || text.length > 200) return null;
    let msg;
    try {
        msg = JSON.parse(text);
    } catch {
        return null;
    }
    if (!msg || typeof msg !== 'object') return null;
    const { type, r, c, ply, op, index, level } = msg;
    if (type === 'move') return { type, r, c };
    if (type === 'cpuMove') return { type, ply, r, c };
    if (type === 'ready') return { type, ply };
    if (type === 'cpu') return { type, op, index, level };
    return PLAIN_TYPES.includes(type) ? { type } : null;
}
