import test from 'node:test';
import assert from 'node:assert/strict';
import {
    CODE_CHARS, CODE_LENGTH, ERRORS, MAX_PLAYERS, generateCode, isCpuLevel, normalizeCode, isOnlineSize, startBlocker,
} from '../js/online-protocol.js';
// (CODE_CHARS の値は下のテストで確かめる)
import {
    clockView, cpuMove, createRoom, driverToken, dueAt, dueMove, editCpu, gameSeats, joinRoom, leaveRoom, lobbySeats, lobbyView,
    parseClientMessage, playMove, readyTurn, refreshAutoStart, resumedMatch, returnToLobby, seatOf, startMatch,
} from '../server/src/room-logic.js';
import { isSuicidal, pickAutoMove } from '../server/src/auto-move.js';
import { applyMove, createState, currentMark, getValidMoves } from '../js/rules.js';
import { ROOM_TTL_MS, RATE_LIMITS, TIME_CONTROL, roomTtlMs, timeControl } from '../server/src/config.js';
import { ipKey, limiterName } from '../server/src/limits.js';
import { effectiveLevel } from '../js/settings.js';
import { serverUrlFor } from '../js/online.js';

test('合言葉: 正規化 (小文字・前後の空白を許し、形式外は null)', () => {
    assert.equal(normalizeCode(' ab2c '), 'AB2C');
    assert.equal(normalizeCode('ABC'), null);
    assert.equal(normalizeCode('ABCDE'), null);
    assert.equal(normalizeCode('AB0C'), null); // 0 は使わない
    assert.equal(normalizeCode('ABIC'), null); // I は使わない
    for (const ch of 'OL019MNQ') assert.equal(normalizeCode(`AB${ch}C`), null, `${ch} は使わない`);
    assert.equal(normalizeCode(null), null);
});

test('合言葉: 使える文字は口頭で混同しやすいものを除いた 27 文字', () => {
    assert.equal(CODE_CHARS.length, 27);
    assert.equal(new Set(CODE_CHARS).size, 27);
    assert.equal(CODE_CHARS, 'ABCDEFGHJKPRSTUVWXYZ2345678');
});

test('合言葉: 生成した合言葉は使える文字だけで、正規化を通る', () => {
    let seed = 0;
    const bytes = n => Uint8Array.from({ length: n }, () => (seed = (seed * 73 + 41) % 256));
    for (let i = 0; i < 200; i++) {
        const code = generateCode(bytes);
        assert.equal(code.length, CODE_LENGTH);
        assert.ok([...code].every(ch => CODE_CHARS.includes(ch)));
        assert.equal(normalizeCode(code), code);
    }
});

test('合言葉: 端数のバイト (243 以上。256 を 27 で割った余りを除いた範囲の外) は使わない', () => {
    // 最初の呼び出しは捨てられるバイトだけ。次の呼び出しで埋まる
    let calls = 0;
    const bytes = n => (calls++ === 0 ? new Uint8Array(n).fill(250) : new Uint8Array(n).fill(0));
    assert.equal(generateCode(bytes), CODE_CHARS[0].repeat(CODE_LENGTH));
});

test('盤面サイズ: 5〜9 の整数のみ', () => {
    assert.ok(isOnlineSize(5) && isOnlineSize(9) && isOnlineSize(6));
    assert.ok(!isOnlineSize(4) && !isOnlineSize(10) && !isOnlineSize(5.5) && !isOnlineSize('5'));
});

const TIME = timeControl();
const T0 = 1_000_000;

// 人間 humans 人 (トークンは t0, t1, …。t0 がホスト) と、CPU を cpus 席置いた部屋
function lobbyRoom(humans, cpus = 0, size = 5) {
    let room = createRoom(size);
    for (let i = 0; i < humans; i++) room = joinRoom(room, `t${i}`).room;
    for (let i = 0; i < cpus; i++) room = editCpu(room, 't0', { op: 'add', level: 1 }).room;
    return room;
}
const tokens = room => room.seats.filter(s => s.token).map(s => s.token);
const started = (humans = 2, cpus = 0, size = 5) => {
    const room = lobbyRoom(humans, cpus, size);
    return startMatch(room, tokens(room), T0, TIME).room;
};
const play = (room, token, r, c, now = T0) => playMove(room, token, r, c, now, TIME);
const tokenOnTurn = room => room.seats[room.state.turn].token;

// 今の手番の合法手を 1 つ打つ (CPU・退出した席も含む)
function step(room) {
    const [r, c] = getValidMoves(room.state, currentMark(room.state))[0];
    const seat = room.seats[room.state.turn];
    if (seat.left) return dueMove(room, Number.MAX_SAFE_INTEGER, () => 0, TIME).room;
    if (seat.cpu) return cpuMove(room, room.moves.length, r, c, T0, TIME).room;
    return play(room, seat.token, r, c).room;
}
function toEnd(room) {
    while (room.status === 'playing') room = step(room);
    return room;
}

test('入室: 最初の人がホスト。満員は full (CPU も数える)、対局中は playing、閉じた部屋は closed', () => {
    const one = lobbyRoom(1);
    assert.equal(one.host, 't0');
    assert.equal(one.status, 'lobby');
    const two = joinRoom(one, 'x').room;
    assert.equal(two.host, 't0', 'ホストは変わらない');
    assert.equal(one.seats.length, 1, '元の部屋は変えない');
    assert.equal(joinRoom(lobbyRoom(5), 'x').error, ERRORS.full);
    assert.equal(joinRoom(lobbyRoom(1, 4), 'x').error, ERRORS.full);
    assert.equal(joinRoom(started(), 'x').error, ERRORS.playing);
    assert.equal(joinRoom({ ...one, status: 'closed' }, 'x').error, ERRORS.closed);
});

test('席: トークンで自分の席が分かる。違う・空のトークンは -1', () => {
    const room = lobbyRoom(2, 1);
    assert.equal(seatOf(room.seats, 't1'), 1);
    assert.equal(seatOf(room.seats, 'nope'), -1);
    assert.equal(seatOf(room.seats, ''), -1);
    assert.equal(seatOf(room.seats, undefined), -1);
});

test('CPU の席: ホストだけが、マッチング画面で、追加・削除・レベル変更できる', () => {
    let room = lobbyRoom(2);
    assert.equal(editCpu(room, 't1', { op: 'add', level: 1 }).error, ERRORS.badMessage, 'ホストでない');
    assert.equal(editCpu(room, 't0', { op: 'add', level: 99 }).error, ERRORS.badMessage);
    room = editCpu(room, 't0', { op: 'add', level: 1 }).room;
    assert.deepEqual(room.seats[2], { cpu: true, level: 1 });
    room = editCpu(room, 't0', { op: 'level', index: 2, level: 23 }).room;
    assert.equal(room.seats[2].level, 23);
    assert.equal(editCpu(room, 't0', { op: 'level', index: 2, level: 7 }).error, ERRORS.badMessage);
    assert.equal(editCpu(room, 't0', { op: 'remove', index: 1 }).error, ERRORS.badMessage, '人間の席は外せない');
    assert.equal(editCpu(room, 't0', { op: 'remove', index: 9 }).error, ERRORS.badMessage);
    assert.equal(editCpu(room, 't0', { op: 'swap', index: 2 }).error, ERRORS.badMessage);
    assert.equal(editCpu(room, 't0', { op: 'remove', index: 2 }).room.seats.length, 2);
    assert.equal(editCpu(lobbyRoom(1, 4), 't0', { op: 'add', level: 1 }).error, ERRORS.full);
    assert.equal(editCpu(started(), 't0', { op: 'add', level: 1 }).error, ERRORS.badMessage, '対局中');
});

test('CPU のレベル: 2 人戦と多人数の番号を受け付け、端末が人数と盤面サイズに合わせて直す', () => {
    for (const level of [1, 2, 3, 4, 5, 6, 21, 25]) assert.ok(isCpuLevel(level), String(level));
    for (const level of [0, 7, 20, 26, 1.5, '1', undefined]) assert.ok(!isCpuLevel(level), String(level));
    assert.equal(effectiveLevel(1, 3, 5), 21, '2 人戦の一番弱いレベル → 多人数の一番弱いレベル');
    assert.equal(effectiveLevel(25, 2, 5), 5);
    assert.equal(effectiveLevel(22, 4, 8), 22);
    assert.notEqual(effectiveLevel(3, 2, 9), 3, '9×9 にはモデルが無いレベルは、近いレベルにする');
});

test('START できない理由: 2 人未満・結果画面の人がいる・偶数サイズの CPU との 2 人戦', () => {
    const human = { cpu: false, connected: true, inLobby: true };
    const cpu = { cpu: true, level: 1 };
    assert.equal(startBlocker(5, [human]), 'alone');
    assert.equal(startBlocker(5, [human, { ...human, connected: false }]), 'alone', '切れている人は数えない');
    assert.equal(startBlocker(5, [human, { ...human, inLobby: false }]), 'waiting');
    assert.equal(startBlocker(5, [human, { ...human, inLobby: false, connected: false }, cpu]), null, '切れた人は待たない');
    assert.equal(startBlocker(6, [human, cpu]), 'even');
    assert.equal(startBlocker(5, [human, cpu]), null);
    assert.equal(startBlocker(6, [human, human]), null, '人間どうしは偶数でもよい');
    assert.equal(startBlocker(6, [human, cpu, cpu]), null, '3 人以上は偶数でもよい');
});

test('開始: 席の人数で対局を作る。切れている人は外れ、追加の持ち時間は全員ぶん', () => {
    const room = lobbyRoom(3, 1);
    const result = startMatch(room, ['t0', 't2'], T0, TIME).room;
    assert.equal(result.status, 'playing');
    assert.deepEqual(result.seats.map(s => s.token ?? 'cpu'), ['t0', 't2', 'cpu']);
    assert.deepEqual(result.state.marks, ['X', 'O', 'Δ']);
    assert.deepEqual(result.clock, { extra: { X: 60000, O: 60000, 'Δ': 60000 }, startsAt: T0 + TIME.syncMs });
    assert.deepEqual(started(5).state.marks, ['X', 'O', 'Δ', '#', '&']);
    assert.equal(startMatch(lobbyRoom(1), ['t0'], T0, TIME).error, ERRORS.badMessage);
    assert.equal(startMatch(started(), ['t0', 't1'], T0, TIME).error, ERRORS.badMessage, '対局中');
    // ホストが切れたまま始まった場合 (自動開始の直前に切れたなど) は、残った人がホスト
    assert.equal(startMatch(room, ['t1', 't2'], T0, TIME).room.host, 't1');
    // 先頭が CPU なら、数え始めを待たない
    const cpuFirst = { ...room, seats: [room.seats[3], ...room.seats.slice(0, 3)] };
    assert.equal(startMatch(cpuFirst, ['t0'], T0, TIME).room.clock.startsAt, T0);
});

test('自動開始: 人間が 5 人、全員がつながってマッチング画面にいる間だけ予定が入る', () => {
    const five = lobbyRoom(5);
    const all = tokens(five);
    const armed = refreshAutoStart(five, all, T0, TIME);
    assert.equal(armed.changed, true);
    assert.equal(armed.room.autoStartAt, T0 + 10000);
    assert.equal(refreshAutoStart(armed.room, all, T0 + 3000, TIME).changed, false, '予定は延びない');
    assert.equal(refreshAutoStart(armed.room, all.slice(1), T0, TIME).room.autoStartAt, null, '切れたら取り消す');
    assert.equal(refreshAutoStart(lobbyRoom(4, 1), ['t0', 't1', 't2', 't3'], T0, TIME).room.autoStartAt, null, 'CPU は数えない');
    const watching = { ...five, seats: five.seats.map((s, i) => (i ? s : { ...s, inLobby: false })) };
    assert.equal(refreshAutoStart(watching, all, T0, TIME).room.autoStartAt, null);
    assert.equal(lobbyView(armed.room, all, T0 + 4000).startsIn, 6000);
    assert.equal(startMatch(armed.room, all, T0 + 10000, TIME).room.autoStartAt, null);
});

test('マッチング画面の表示: ホスト・接続・結果画面の人が分かる (トークンは含めない)', () => {
    const room = lobbyRoom(2, 1);
    assert.deepEqual(lobbySeats(room, ['t0']), [
        { cpu: false, host: true, connected: true, inLobby: true },
        { cpu: false, host: false, connected: false, inLobby: true },
        { cpu: true, level: 1 },
    ]);
    assert.ok(!JSON.stringify(lobbyView(room, ['t0'], T0)).includes('t1'));
});

test('着手: 手番・合法手を検証する', () => {
    const room = started();
    assert.equal(play(room, 't1', 0, 0).error, ERRORS.notYourTurn);
    assert.equal(play(room, 'nope', 0, 0).error, ERRORS.notYourTurn);
    assert.equal(play(room, 't0', 2, 2).error, ERRORS.invalidMove);
    assert.equal(play(room, 't0', '0', 0).error, ERRORS.badMessage);
    assert.equal(play(room, 't0', 0.5, 0).error, ERRORS.badMessage);
    const first = play(room, 't0', 0, 0);
    assert.equal(first.ply, 1);
    assert.deepEqual(first.room.moves, [[0, 0]]);
    assert.equal(room.moves.length, 0, '元の部屋は変えない');
    assert.equal(play(toEnd(room), 't0', 0, 1).error, ERRORS.closed);
});

test('CPU の手: CPU の手番で、手数が合うときだけ受け付ける', () => {
    let room = started(1, 2);
    assert.equal(cpuMove(room, 0, 0, 0, T0, TIME).error, ERRORS.notYourTurn, '人間の手番');
    room = play(room, 't0', 0, 0).room;
    assert.equal(room.clock.startsAt, T0, 'CPU の手番は画面の準備を待たない');
    const [r, c] = getValidMoves(room.state, 'O')[0];
    assert.equal(cpuMove(room, 0, r, c, T0, TIME).error, ERRORS.notYourTurn, '古い手数');
    assert.equal(cpuMove(room, 1, 0, 0, T0, TIME).error, ERRORS.invalidMove);
    const next = cpuMove(room, 1, r, c, T0 + 30000, TIME).room;
    assert.equal(next.moves.length, 2);
    assert.equal(next.clock.extra.O, 60000, 'CPU の持ち時間は減らない');
});

test('持ち時間: ベース 10 秒 + 追加 60 秒', () => {
    assert.equal(TIME_CONTROL.baseMs, 10000);
    assert.equal(TIME_CONTROL.extraMs, 60000);
    assert.equal(dueAt(started(), TIME), T0 + TIME.syncMs + 70000 + TIME.graceMs);
});

test('持ち時間: ベースから先に使う。ベースは手番ごとに戻り、追加は減ったまま', () => {
    let room = started();
    const begin = room.clock.startsAt;
    room = play(room, 't0', 0, 0, begin + 9999).room;
    assert.equal(room.clock.extra.X, 60000);
    assert.equal(room.clock.startsAt, begin + 9999 + TIME.syncMs, '次の手番の時計');
    room = play(room, 't1', 4, 4, room.clock.startsAt + 25000).room;
    assert.equal(room.clock.extra.O, 45000);
    assert.equal(room.clock.extra.X, 60000);
    room = play(room, 't0', 0, 1, room.clock.startsAt + 1000).room;
    assert.equal(dueAt(room, TIME), room.clock.startsAt + 10000 + 45000 + TIME.graceMs);
    // 数え始める前 (演出中) に打てば減らない
    room = play(room, 't1', 4, 3, room.clock.startsAt - 100).room;
    assert.equal(room.clock.extra.O, 45000);
});

test('持ち時間: ready が来たら、そこから数える (自分の手番・今の手数のときだけ、1 回だけ)', () => {
    const room = started();
    assert.equal(readyTurn(room, 't1', 0, T0 + 100).changed, false, '手番でない人');
    assert.equal(readyTurn(room, 't0', 1, T0 + 100).changed, false, '手数が違う (古い知らせ)');
    const ready = readyTurn(room, 't0', 0, T0 + 100);
    assert.equal(ready.changed, true);
    assert.equal(ready.room.clock.startsAt, T0 + 100);
    assert.equal(readyTurn(ready.room, 't0', 0, T0 + 3000).changed, false, '数え始めた後は延ばせない');
    assert.equal(readyTurn(room, 't0', 0, T0 + TIME.syncMs + 1).changed, false, '上限を過ぎたら変わらない');
});

test('持ち時間: クライアントに送る時計', () => {
    const room = started();
    assert.deepEqual(clockView(room, T0 + 1000, TIME), { baseMs: 10000, extra: { X: 60000, O: 60000 }, turn: 'X', startsIn: TIME.syncMs - 1000 });
    assert.equal(clockView(room, T0 + TIME.syncMs + 2000, TIME).startsIn, -2000);
    assert.equal(clockView(toEnd(room), T0, TIME), null);
});

test('時間切れ: 猶予を過ぎるまでは打たない。打ったら追加は 0 になり、次からはベースだけ', () => {
    const room = started();
    const due = dueAt(room, TIME);
    assert.equal(dueMove(room, due - TIME.graceMs, Math.random, TIME), null, '通信の猶予の間');
    assert.equal(dueMove(room, due - 1, Math.random, TIME), null);
    const late = dueMove(room, due, () => 0, TIME);
    assert.equal(late.mark, 'X');
    assert.equal(late.auto, 'timeout');
    assert.equal(late.ply, 1);
    assert.deepEqual(late.room.moves, [[late.r, late.c]]);
    assert.equal(late.room.clock.extra.X, 0);
    assert.equal(late.room.clock.extra.O, 60000);
    assert.equal(dueMove(toEnd(room), Number.MAX_SAFE_INTEGER, Math.random, TIME), null);
    const next = play(late.room, 't1', ...getValidMoves(late.room.state, 'O')[0], late.room.clock.startsAt).room;
    assert.equal(dueAt(next, TIME), next.clock.startsAt + 10000 + TIME.graceMs);
});

test('CPU の手が届かない: しばらく待ってから、サーバーが打つ', () => {
    const room = play(started(1, 2), 't0', 0, 0).room;
    assert.equal(dueAt(room, TIME), T0 + TIME.cpuMs);
    assert.equal(dueMove(room, T0 + TIME.cpuMs - 1, Math.random, TIME), null);
    assert.equal(dueMove(room, T0 + TIME.cpuMs, Math.random, TIME).auto, 'cpu');
});

test('CPU の手を計算する端末: ホスト。切れていれば、つながっている別の人', () => {
    const room = started(3, 1);
    assert.equal(driverToken(room, ['t2', 't0', 't1']), 't0');
    assert.equal(driverToken(room, ['t2', 't1']), 't1');
    assert.equal(driverToken(room, []), null);
});

test('終局: マッチング画面に戻り、順番が 1 つずれる。結果画面の人は REPLAY で戻る', () => {
    const done = toEnd(started(2, 1));
    assert.equal(done.status, 'lobby');
    assert.equal(done.state, null);
    assert.equal(done.clock, null);
    assert.deepEqual(done.seats.map(s => s.token ?? 'cpu'), ['t1', 'cpu', 't0'], '先手が変わる');
    assert.equal(done.host, 't0', 'ホストは変わらない');
    assert.ok(done.seats.filter(s => s.token).every(s => !s.inLobby));
    assert.equal(startMatch(done, ['t0', 't1'], T0, TIME).error, ERRORS.badMessage, '全員が戻るまで始められない');

    let room = returnToLobby(done, 't0').room;
    assert.equal(room.seats[2].inLobby, true);
    assert.equal(returnToLobby(room, 't0').changed, false);
    assert.equal(returnToLobby(room, 'nope').changed, false);
    room = returnToLobby(room, 't1').room;
    const again = startMatch(room, ['t0', 't1'], T0, TIME).room;
    assert.deepEqual(again.state.marks, ['X', 'O', 'Δ']);
    assert.deepEqual(again.clock.extra, { X: 60000, O: 60000, 'Δ': 60000 }, '追加の持ち時間は対局ごとに戻る');
    assert.equal(again.last, null);
});

test('席に戻る: 対局中なら局面、結果画面にいたなら終局した対局、マッチング画面なら無し', () => {
    const room = play(started(2), 't0', 0, 0).room;
    assert.deepEqual(resumedMatch(room, 't1'), { over: false, index: 1, seats: room.seats, moves: [[0, 0]] });
    assert.equal(resumedMatch(room, 'nope'), null);
    const done = toEnd(room);
    const resumed = resumedMatch(done, 't1');
    assert.equal(resumed.over, true);
    assert.equal(resumed.index, 1, '終局した対局のときの席の番号 (順番をずらす前)');
    assert.deepEqual(resumed.moves.slice(0, 1), [[0, 0]]);
    assert.equal(resumedMatch(returnToLobby(done, 't1').room, 't1'), null);
    assert.equal(resumedMatch(lobbyRoom(2), 't0'), null);
});

test('退出 (マッチング画面): 席が空き、後ろが詰まる。ホストが抜けたら次の人がホスト', () => {
    const result = leaveRoom(lobbyRoom(3, 1), 't0', T0);
    assert.equal(result.kind, 'lobby');
    assert.equal(result.room.status, 'lobby');
    assert.equal(result.room.host, 't1');
    assert.equal(result.room.seats.length, 3);
    assert.equal(seatOf(result.room.seats, 't0'), -1, '退出した席には戻れない');
    const alone = leaveRoom(lobbyRoom(1, 2), 't0', T0);
    assert.equal(alone.kind, 'empty', 'CPU だけが残る部屋は閉じる');
    assert.equal(alone.room.status, 'closed');
    assert.equal(leaveRoom(lobbyRoom(2), 'nope', T0).kind, 'none');
});

test('退出 (2 人の対局): 中断して部屋を閉じる', () => {
    const result = leaveRoom(started(), 't0', T0);
    assert.equal(result.kind, 'abort');
    assert.equal(result.room.status, 'closed');
    assert.equal(result.room.clock, null);
    assert.equal(leaveRoom(result.room, 't1', T0).kind, 'none');
});

test('退出 (3 人以上の対局): その席はサーバーがすぐに打ち、対局は続く。終局すると席は消える', () => {
    const playing = started(3);
    const result = leaveRoom(playing, 't0', T0 + 100);
    assert.equal(result.kind, 'auto');
    assert.equal(result.room.status, 'playing');
    assert.deepEqual(result.room.seats[0], { left: true });
    assert.equal(result.room.host, 't1');
    assert.equal(result.room.clock.startsAt, T0 + 100, '手番の人が抜けたら、そこから数える');
    assert.equal(dueAt(result.room, TIME), T0 + 100 + TIME.autoMs);
    const moved = dueMove(result.room, T0 + 100 + TIME.autoMs, () => 0, TIME);
    assert.equal(moved.auto, 'left');
    assert.equal(moved.room.clock.extra.X, 60000);
    assert.deepEqual(gameSeats(result.room.seats, ['t1']), [{ left: true }, { connected: true }, { connected: false }]);
    const done = toEnd(result.room);
    assert.equal(done.seats.length, 2);
    assert.equal(leaveRoom(started(1, 2), 't0', T0).kind, 'empty', '人がいなくなれば閉じる');
});

test('席の上限は 5', () => {
    assert.equal(MAX_PLAYERS, 5);
});

// 合法手をランダムに打って、途中の局面をいくつも作る (再現できる乱数)
function samplePositions(size, games, seed = 1) {
    let x = seed;
    const random = () => (x = (x * 48271) % 2147483647) / 2147483647;
    const positions = [];
    for (let g = 0; g < games; g++) {
        let state = createState(size, 2);
        while (state.status === 'playing') {
            positions.push(state);
            const moves = getValidMoves(state, currentMark(state));
            state = applyMove(state, ...moves[Math.floor(random() * moves.length)]);
        }
    }
    return positions;
}

// 「打った後、相手がどこに置いても自分の負けが決まる」を、定義のとおりに確かめる
function losesWhateverOpponentDoes(state, [r, c]) {
    const me = currentMark(state);
    const next = applyMove(state, r, c);
    if (next.status === 'finished') return next.winner !== me;
    return getValidMoves(next, currentMark(next))
        .map(m => applyMove(next, ...m))
        .every(after => after.status === 'finished' && after.winner !== me);
}

test('自動の手: 自滅手を除いた中から選ぶ (乱数の値がどれでも)', () => {
    let mixed = 0;
    let onlySuicide = 0;
    for (const state of samplePositions(5, 60)) {
        const moves = getValidMoves(state, currentMark(state));
        const safe = moves.filter(m => !losesWhateverOpponentDoes(state, m));
        for (const m of moves) assert.equal(isSuicidal(state, ...m), losesWhateverOpponentDoes(state, m));
        const pool = safe.length > 0 ? safe : moves;
        const picked = new Set(pool.map((_, i) => pickAutoMove(state, () => i / pool.length).join()));
        assert.deepEqual(picked, new Set(pool.map(m => m.join())), '候補のすべてが、そしてそれだけが選ばれる');
        if (safe.length > 0 && safe.length < moves.length) mixed++;
        if (safe.length === 0) onlySuicide++;
    }
    assert.ok(mixed > 0, '自滅手とそうでない手が混ざる局面を通った');
    assert.ok(onlySuicide > 0, '自滅手しかない局面を通った');
});

test('自動の手: 自分の置き場を無くす手は自滅手', () => {
    // 自分の合法手が 0 になる手を打てる局面を探して、それが除かれることを確かめる
    const found = samplePositions(5, 60).flatMap((state) => {
        const me = currentMark(state);
        return getValidMoves(state, me)
            .filter(([r, c]) => {
                const next = applyMove(state, r, c);
                return next.status === 'playing' && getValidMoves(next, me).length === 0;
            })
            .map(move => ({ state, move }));
    });
    assert.ok(found.length > 0);
    for (const { state, move } of found) assert.equal(isSuicidal(state, ...move), true);
});

test('自動の手 (3 人以上): 自分が脱落する手・次の人がどこに置いても脱落する手を避ける', () => {
    const lost = (s, me) => (s.status === 'finished' ? s.winner !== me : s.eliminated.includes(me));
    let x = 7;
    const random = () => (x = (x * 48271) % 2147483647) / 2147483647;
    let avoided = 0;
    for (let g = 0; g < 40; g++) {
        let state = createState(5, 3 + (g % 3));
        while (state.status === 'playing') {
            const me = currentMark(state);
            const moves = getValidMoves(state, me);
            const bad = moves.filter((m) => {
                const next = applyMove(state, ...m);
                if (lost(next, me)) return true;
                if (next.status === 'finished') return false;
                return getValidMoves(next, currentMark(next)).every(o => lost(applyMove(next, ...o), me));
            });
            for (const m of moves) assert.equal(isSuicidal(state, ...m), bad.includes(m));
            if (bad.length > 0 && bad.length < moves.length) {
                avoided++;
                assert.ok(!bad.map(String).includes(String(pickAutoMove(state, random))));
            }
            state = applyMove(state, ...moves[Math.floor(random() * moves.length)]);
        }
    }
    assert.ok(avoided > 0);
});

test('メッセージ: 決まった種類だけを受け付け、壊れた・長すぎる・知らない形式は null', () => {
    assert.deepEqual(parseClientMessage('{"type":"move","r":1,"c":2}'), { type: 'move', r: 1, c: 2 });
    assert.deepEqual(parseClientMessage('{"type":"cpuMove","ply":4,"r":1,"c":2}'), { type: 'cpuMove', ply: 4, r: 1, c: 2 });
    assert.deepEqual(parseClientMessage('{"type":"ready","ply":3}'), { type: 'ready', ply: 3 });
    assert.deepEqual(parseClientMessage('{"type":"cpu","op":"add","level":1}'), { type: 'cpu', op: 'add', index: undefined, level: 1 });
    for (const type of ['start', 'return', 'leave']) {
        assert.deepEqual(parseClientMessage(JSON.stringify({ type, extra: 1 })), { type });
    }
    assert.equal(parseClientMessage('{"type":"rematch"}'), null);
    assert.equal(parseClientMessage('{"type":"hello"}'), null);
    assert.equal(parseClientMessage('not json'), null);
    assert.equal(parseClientMessage('null'), null);
    assert.equal(parseClientMessage(new ArrayBuffer(4)), null);
    assert.equal(parseClientMessage(JSON.stringify({ type: 'move', r: 1, c: 2, pad: 'x'.repeat(300) })), null);
});

test('部屋の寿命: 状態ごとの時間。倍率で縮められる。知らない状態は closed と同じ', () => {
    for (const status of ['waiting', 'finished', 'closed']) assert.equal(roomTtlMs(status), ROOM_TTL_MS[status]);
    assert.equal(roomTtlMs('finished', 0.5), ROOM_TTL_MS.finished / 2);
    assert.equal(roomTtlMs('waiting', 0.01), Math.round(ROOM_TTL_MS.waiting * 0.01));
    assert.equal(roomTtlMs('waiting', NaN), ROOM_TTL_MS.waiting, '倍率が不正なら等倍');
    assert.equal(roomTtlMs('waiting', 0), ROOM_TTL_MS.waiting);
    assert.equal(roomTtlMs('nonsense'), ROOM_TTL_MS.closed);
    assert.ok(roomTtlMs('closed', 1e-12) >= 1, '0 ms にはしない');
});

test('部屋の寿命: 閉じた部屋は短い。対局中は寿命ではなく持ち時間で進む', () => {
    assert.ok(ROOM_TTL_MS.closed < ROOM_TTL_MS.finished);
    assert.equal(ROOM_TTL_MS.playing, undefined);
});

test('レート制限の設定: 部屋の作成より入室の回数の方が多く、どちらも 1 分あたり', () => {
    assert.ok(RATE_LIMITS.createRoom.limit >= 3, '遊んでいて引っかからない回数');
    assert.ok(RATE_LIMITS.joinRoom.limit >= RATE_LIMITS.createRoom.limit);
    assert.equal(RATE_LIMITS.createRoom.windowMs, 60000);
    assert.equal(RATE_LIMITS.joinRoom.windowMs, 60000);
    assert.ok(RATE_LIMITS.resumeRoom.limit >= 30, '切れるたびの再接続で引っかからない回数');
});

test('IP: IPv4 はそのまま、IPv6 は先頭 64 ビットで 1 つにまとめる', () => {
    assert.equal(ipKey('203.0.113.7'), '203.0.113.7');
    assert.equal(ipKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd'), '2001:db8:1:2::/64');
    assert.equal(ipKey('2001:db8:1:2:1:2:3:4'), ipKey('2001:0db8:0001:0002:ffff:eeee:dddd:cccc'), '同じ /64 は同じ');
    assert.notEqual(ipKey('2001:db8:1:2::1'), ipKey('2001:db8:1:3::1'), '/64 が違えば別');
    assert.equal(ipKey('2001:db8::1'), '2001:db8:0:0::/64', ':: を展開して数える');
    assert.equal(ipKey('::1'), '0:0:0:0::/64');
    assert.equal(ipKey('::ffff:203.0.113.7'), '203.0.113.7', 'IPv4 を IPv6 の形にしたものは IPv4');
    assert.equal(ipKey('FE80::1%en0'), 'fe80:0:0:0::/64', '大文字とゾーン ID');
});

test('IP: 分からないときは unknown、想定外の形はそのまま (勝手にまとめない)', () => {
    assert.equal(ipKey(undefined), 'unknown');
    assert.equal(ipKey(null), 'unknown');
    assert.equal(ipKey(''), 'unknown');
    assert.equal(ipKey('1:2:3'), '1:2:3');
    assert.equal(ipKey('1::2::3'), '1::2::3');
});

test('制限の名前: 種類と IP の組み合わせ', () => {
    assert.equal(limiterName('createRoom', '203.0.113.7'), 'createRoom:203.0.113.7');
    assert.notEqual(limiterName('createRoom', '203.0.113.7'), limiterName('joinRoom', '203.0.113.7'));
    assert.equal(limiterName('joinRoom', null), 'joinRoom:unknown');
});

test('接続先: 公開ページは公開サーバー、手元のページは手元のサーバー', () => {
    const url = 'https://rooms.example.workers.dev';
    assert.equal(serverUrlFor('user.github.io', `${url}/`), url);
    for (const host of ['localhost', '127.0.0.1', '[::1]', '[::]', '0.0.0.0', '192.168.1.5', '10.0.0.2', '172.20.1.1', 'mac.local']) {
        assert.equal(serverUrlFor(host, url), `http://${host}:8787`, host);
    }
    for (const host of ['172.32.0.1', '10.example.com', 'localhost.example.com']) {
        assert.equal(serverUrlFor(host, url), url, host);
    }
    assert.equal(serverUrlFor('user.github.io', ''), 'http://user.github.io:8787');
});
