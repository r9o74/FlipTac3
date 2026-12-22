// 持ち時間の確認。持ち時間を 10 倍速くしたサーバーに対して実行する (50 秒ほど):
//   npx wrangler dev --port 8788 --var CLOCK_SCALE:0.1 --var TTL_SCALE:0.01
//   node scripts/clock.mjs http://localhost:8788
// (持ち時間は src/config.js の TIME_CONTROL。0.1 倍だと ベース 1 秒・追加 6 秒・数え始めの上限 0.5 秒)
// 確かめること: ① 放置すると自動で打たれ、追加を使い切った後はベースだけになる ② 考えた時間だけ追加が減る
// ③ 2 人とも放置した対局は、自滅手を避けた自動の手で終局まで進む ④ 切れている人の時計も進み、戻ると局面が分かる
// ⑤ CPU の手が届かないとき・退出した席は、サーバーが打つ ⑥ 人間が 5 人そろうと自動で始まる

import { createState, currentMark, getValidMoves, applyMove } from '../../js/rules.js';
import { isSuicidal } from '../src/auto-move.js';
import { createClient, pause } from './client.mjs';

const base = process.argv[2] ?? 'http://localhost:8788';
const { connect, lobby, startedRoom } = createClient(base);
const CPU = 2000;
const AUTO_START = 1000;
const BASE = 1000;
const EXTRA = 6000;
const SYNC = 500;

const t0 = Date.now();
function assert(cond, message) {
    if (!cond) throw new Error(`NG: ${message}`);
    console.log(`ok [${((Date.now() - t0) / 1000).toFixed(1)}s]: ${message}`);
}
const near = (value, expected, slack = 400) => Math.abs(value - expected) <= slack;

// ① と ③: 2 人とも何もしない
async function silentGame() {
    const { a, b, start } = await startedRoom();
    assert(start.clock.baseMs === BASE && start.clock.extra.X === EXTRA, '持ち時間が 10 倍速くなっている');
    let state = createState(5, 2);
    let last = Date.now();
    let suicidalChosen = 0;
    while (state.status === 'playing') {
        const msg = await a.next(SYNC + BASE + EXTRA + 3000);
        await b.next();
        if (msg.type !== 'moved' || msg.auto !== 'timeout') throw new Error(`NG: 自動の手が来ない ${JSON.stringify(msg)}`);
        const elapsed = Date.now() - last;
        last = Date.now();
        const moves = getValidMoves(state, currentMark(state));
        if (isSuicidal(state, msg.r, msg.c) && moves.some(m => !isSuicidal(state, ...m))) suicidalChosen++;
        state = applyMove(state, msg.r, msg.c);
        if (msg.ply <= 2) assert(near(elapsed, SYNC + BASE + EXTRA), `① ${msg.ply} 手目は持ち時間を全部使って自動で打たれる (${elapsed} ms)`);
        if (msg.ply === 3) assert(near(elapsed, SYNC + BASE), `① 追加を使い切った後はベースだけ (${elapsed} ms)`);
        if (msg.ply === 1) assert(msg.clock.extra.X === 0 && msg.clock.extra.O === EXTRA, '① 時間切れの人の追加は 0 になる');
    }
    assert(suicidalChosen === 0, `③ 自動の手だけで終局した。避けられる自滅手は打っていない`);
}

// ② 考えた時間だけ追加が減る。数え始めの前に打てば減らない
async function thinking() {
    const { a, b, players } = await startedRoom();
    let state = createState(5, 2);
    async function move(mark) {
        const [r, c] = getValidMoves(state, mark)[0];
        players[mark].send({ type: 'move', r, c });
        const msg = await a.next();
        await b.next();
        state = applyMove(state, r, c);
        return msg;
    }
    async function ready(mark, ply) {
        players[mark].send({ type: 'ready', ply });
        await a.next();
        await b.next();
    }
    let msg = await move('X'); // すぐに打つ
    assert(msg.clock.extra.X === EXTRA && !msg.auto, '② 数え始める前に打てば減らない');
    await ready('O', 1);
    await pause(500);
    msg = await move('O');
    assert(msg.clock.extra.O === EXTRA, '② ベースの範囲内なら追加は減らない');
    await ready('X', 2);
    await pause(BASE + 2000);
    msg = await move('X');
    assert(near(msg.clock.extra.X, EXTRA - 2000, 300), `② ベースを超えた分だけ追加が減る (残り ${msg.clock.extra.X} ms)`);
    a.leave();
    b.close();
}

// ④ 切れている人の手番
async function disconnected() {
    const { code, players, markTokens: tokens } = await startedRoom();
    const gone = players.X;
    const other = players.O;
    gone.close();
    const presence = await other.next();
    assert(presence.type === 'seats' && !presence.seats[0].connected, '④ 切断が相手に届く');
    const moved = await other.next(SYNC + BASE + EXTRA + 3000);
    assert(moved.type === 'moved' && moved.auto && moved.mark === 'X', '④ 切れている人の時計も進み、時間切れで自動で打たれる');
    const back = connect(code, tokens.X);
    const resume = await back.next();
    assert(resume.type === 'resume' && !resume.over && resume.moves.length === 1 && resume.clock.turn === 'O' && resume.clock.extra.X === 0,
        '④ 戻ると、打たれた手と残りの持ち時間が分かる');
    back.leave();
    await other.next(); // seats (戻った)
    assert((await other.next()).type === 'left', '④ 退出すると left が届く');
    other.close();
}

// ⑤ CPU の手が届かないときと、退出した席は、サーバーが打つ
async function fallback() {
    const { a, b, start } = await startedRoom(5, 2, 1);
    assert(start.driver === true, '⑤ ホストが CPU の手を計算する端末');
    let state = createState(5, 3);
    for (const conn of [a, b]) {
        const [r, c] = getValidMoves(state, currentMark(state))[0];
        conn.send({ type: 'move', r, c });
        await a.next();
        await b.next();
        state = applyMove(state, r, c);
    }
    let since = Date.now();
    const cpu = await a.next(CPU + 3000);
    await b.next();
    assert(cpu.type === 'moved' && cpu.auto === 'cpu' && near(Date.now() - since, CPU), `⑤ CPU の手が届かなければ、しばらくしてサーバーが打つ (${Date.now() - since} ms)`);
    a.leave();
    const seats = await b.next();
    assert(seats.type === 'seats' && seats.seats[0].left && seats.driver === true, '⑤ 退出した席が分かり、残った人が CPU の担当になる');
    since = Date.now();
    const auto = await b.next(3000);
    assert(auto.type === 'moved' && auto.auto === 'left' && auto.mark === 'X' && Date.now() - since < 800, `⑤ 退出した席はすぐに打たれる (${Date.now() - since} ms)`);
    b.leave();
}

// ⑥ 人間が 5 人そろうと、自動で始まる
async function autoStart() {
    const { conns, room } = await lobby(7, 5);
    assert(room.seats.length === 5 && near(room.startsIn, AUTO_START, 200), `⑥ 5 人そろうと自動開始の予定が出る (${room.startsIn} ms)`);
    const since = Date.now();
    const starts = await Promise.all(conns.map(c => c.next(AUTO_START + 3000)));
    assert(starts.every(m => m.type === 'start') && near(Date.now() - since, AUTO_START), `⑥ 時間が来ると全員に start (${Date.now() - since} ms)`);
    for (const c of conns) c.close();
}

await Promise.all([silentGame(), thinking(), disconnected(), fallback(), autoStart()]);
console.log(`\nすべて ok`);
process.exit(0);
