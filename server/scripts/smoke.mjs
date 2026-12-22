// 部屋サーバーの通しの確認。先に `npm run dev` で起動しておく。
//   node scripts/smoke.mjs [サーバーの URL (既定 http://localhost:8787)]
// マッチング画面 (入室・CPU の席・ホストの START)、対局、終局後の再戦、CPU の手の送信、途中退出、
// 切れた接続の復帰 (席のトークン) を確かめる。持ち時間切れ・自動開始は clock.mjs。

import { createState, currentMark, getValidMoves, applyMove } from '../../js/rules.js';
import { createClient, pause } from './client.mjs';

const base = process.argv[2] ?? 'http://localhost:8787';
const { createRoom, newCode, connect, lobby, startedRoom } = createClient(base);

function assert(cond, message) {
    if (!cond) throw new Error(`NG: ${message}`);
    console.log(`ok: ${message}`);
}

const randomMove = (state) => {
    const moves = getValidMoves(state, currentMark(state));
    return moves[Math.floor(Math.random() * moves.length)];
};

// 全員の接続に同じ内容の moved が届くことを確かめて、局面を進める
async function expectMoved(conns, state, r, c) {
    const mark = currentMark(state);
    let msg;
    for (const conn of conns) {
        msg = await conn.next();
        if (msg.type !== 'moved' || msg.mark !== mark || msg.r !== r || msg.c !== c) {
            throw new Error(`NG: 着手の配信が合わない ${JSON.stringify(msg)}`);
        }
    }
    return { state: applyMove(state, r, c), msg };
}

function stoneCount(state) {
    return state.board.flat().filter(v => v !== null).length;
}

// players の人は自分の接続で、それ以外 (CPU) は driver の接続で、終局までランダムな合法手を打つ
async function playToEnd({ conns, players, driver }, state) {
    while (state.status === 'playing') {
        const mark = currentMark(state);
        const [r, c] = randomMove(state);
        if (players[mark]) players[mark].send({ type: 'move', r, c });
        else driver.send({ type: 'cpuMove', ply: stoneCount(state), r, c });
        ({ state } = await expectMoved(conns, state, r, c));
    }
    return state;
}

// --- 部屋の作成 ---
assert((await createRoom(4)).status === 400, 'サイズが範囲外なら作れない');
const created = await createRoom(5);
assert(created.status === 200 && /^[ABCDEFGHJKPRSTUVWXYZ2-8]{4}$/.test(created.body.code), `部屋を作れた (${created.body.code})`);
const { code } = created.body;

const ghost = connect(code === 'ZZZZ' ? 'YYYY' : 'ZZZZ');
const ghostMsg = await ghost.next();
assert(ghostMsg.type === 'error' && ghostMsg.code === 'not-found', '存在しない合言葉は not-found');

// --- マッチング画面 ---
const a = connect(code.toLowerCase()); // 小文字でも入れる
const aJoined = await a.next();
const aRoom = await a.next();
assert(aJoined.type === 'joined' && aJoined.token, '入室すると席のトークンが届く');
assert(aRoom.type === 'room' && aRoom.size === 5 && aRoom.you === 0 && aRoom.seats[0].host, '最初の人がホスト');
const b = connect(code);
await b.next();
const bRoom = await b.next();
assert(bRoom.you === 1 && !bRoom.seats[1].host && bRoom.seats.length === 2, '2 人目が入室');
assert((await a.next()).seats.length === 2, 'ホストにも人が増えたことが届く');

b.send({ type: 'cpu', op: 'add', level: 1 });
assert((await b.next()).code === 'bad-message', 'ホスト以外は CPU を足せない');
b.send({ type: 'start' });
assert((await b.next()).code === 'bad-message', 'ホスト以外は START できない');
a.send({ type: 'cpu', op: 'add', level: 1 });
assert((await a.next()).seats[2].cpu, 'ホストは CPU を足せる');
await b.next();
a.send({ type: 'cpu', op: 'level', index: 2, level: 22 });
assert((await a.next()).seats[2].level === 22, 'CPU のレベルを変えられる');
await b.next();
a.send({ type: 'cpu', op: 'remove', index: 2 });
assert((await a.next()).seats.length === 2, 'CPU を外せる');
await b.next();

// --- 対局と、終局後の再戦 ---
a.send({ type: 'start' });
const aStart = await a.next();
const bStart = await b.next();
assert(aStart.type === 'start' && aStart.you === 0 && bStart.you === 1 && aStart.seats.length === 2, '2 人に start が届き、席の順がマークの順');
assert(aStart.driver === true && bStart.driver === false, 'CPU の手の担当はホスト');
assert((await connect(code).next()).code === 'playing', '対局中の部屋には入れない');

b.send({ type: 'move', r: 0, c: 0 });
assert((await b.next()).code === 'not-your-turn', '手番でない人の手は not-your-turn');
a.send({ type: 'move', r: 2, c: 2 });
assert((await a.next()).code === 'invalid-move', '置けないマスは invalid-move');
a.send({ type: 'hello' });
assert((await a.next()).code === 'bad-message', '知らない形式は bad-message');

const end1 = await playToEnd({ conns: [a, b], players: { X: a, O: b } }, createState(5, 2));
const aAfter = await a.next();
const bAfter = await b.next();
assert(aAfter.type === 'room' && bAfter.type === 'room', `終局まで打てた (勝者 ${end1.winner})。マッチング画面の状態が届く`);
assert(aAfter.you === 1 && bAfter.you === 0, '順番が 1 つずれる (先手が変わる)');
assert(aAfter.seats.every(s => !s.inLobby), '全員がまだ結果画面');
a.send({ type: 'move', r: 0, c: 0 });
assert((await a.next()).code === 'closed', '終局後の手は closed');
a.send({ type: 'start' });
assert((await a.next()).code === 'bad-message', '結果画面の人がいる間は START できない');
a.send({ type: 'return' });
assert((await a.next()).seats[1].inLobby, 'REPLAY でマッチング画面に戻る');
await b.next();
b.send({ type: 'return' });
await a.next();
await b.next();
a.send({ type: 'start' });
const aStart2 = await a.next();
assert(aStart2.type === 'start' && aStart2.you === 1 && (await b.next()).you === 0, '再戦では b が先手');
await playToEnd({ conns: [a, b], players: { X: b, O: a } }, createState(5, 2));
await a.next(); // room
await b.next();

// --- 終局後に MENU (退出) ---
b.leave();
const alone = await a.next();
assert(alone.type === 'room' && alone.seats.length === 1 && alone.seats[0].host, '終局後に抜けた人は席が空き、残った人は部屋に残る');
a.leave();
await pause(200);
assert((await connect(code).next()).code === 'closed', '全員が抜けた部屋には入れない (closed)');

// --- マッチング画面の満員・切断・復帰・ホストの退出 ---
{
    const { code, conns, tokens } = await lobby(6, 3);
    const [h, p, q] = conns;
    h.send({ type: 'cpu', op: 'add', level: 1 });
    h.send({ type: 'cpu', op: 'add', level: 1 });
    for (const c of conns) {
        await c.next();
        await c.next();
    }
    assert((await connect(code).next()).code === 'full', 'CPU を含めて 5 席なら満員');

    q.close();
    const offline = await h.next();
    assert(offline.seats[2].connected === false, '切れた人は接続なしと分かる');
    await p.next();
    const q2 = connect(code, tokens[2]);
    const back = await q2.next();
    assert(back.type === 'room' && back.you === 2 && back.seats[2].connected, 'トークンで同じ席に戻れる');
    await h.next();
    await p.next();
    assert((await connect(code, 'wrong-token').next()).code === 'not-found', '違うトークンは not-found');

    h.leave();
    const next = await p.next();
    assert(next.seats.length === 4 && next.you === 0 && next.seats[0].host, 'ホストが抜けると次の人がホストになる');
    await q2.next();
    p.leave();
    await q2.next();
    q2.leave();
}

// --- 3 人 (CPU 1) の対局: CPU の手の送信、担当の引き継ぎ、途中退出 ---
{
    const { code, a, b, players, tokens } = await startedRoom(6, 2, 1);
    let state = createState(6, 3);
    for (const conn of [a, b]) {
        const [r, c] = randomMove(state);
        conn.send({ type: 'move', r, c });
        ({ state } = await expectMoved([a, b], state, r, c));
    }
    const [r, c] = randomMove(state);
    b.send({ type: 'cpuMove', ply: 2, r, c });
    assert((await b.next()).code === 'not-your-turn', '担当でない端末の CPU の手は受け付けない');
    a.send({ type: 'cpuMove', ply: 1, r, c });
    assert((await a.next()).code === 'not-your-turn', '手数の合わない CPU の手は受け付けない');
    a.send({ type: 'cpuMove', ply: 2, r, c });
    ({ state } = await expectMoved([a, b], state, r, c));
    assert(true, '担当の端末が送った CPU の手が全員に届く');

    a.close();
    const seats = await b.next();
    assert(seats.type === 'seats' && !seats.seats[0].connected && seats.driver, 'ホストが切れると、残った人が CPU の担当になる');
    const a2 = connect(code, tokens[0]);
    const resume = await a2.next();
    assert(resume.type === 'resume' && !resume.over && resume.you === 0 && resume.moves.length === 3, '対局中の席に戻ると局面が分かる');
    assert(resume.driver === true && resume.clock.turn === 'X', '戻ったホストが担当に戻る');
    assert((await b.next()).driver === false, '代わりの人は担当を外れる');

    // 同じ席にもう 1 つつなぐと、古い方は閉じる
    const a3 = connect(code, tokens[0]);
    assert((await a3.next()).type === 'resume', '同じ席に後からつないだ方が使える');
    assert((await b.next()).type === 'seats', '残りの人には席の状態が届くだけ');
    for (let i = 0; i < 40 && a2.closeCode() === null; i++) await pause(500);
    assert(a2.closeCode() === 4002, `古い接続は閉じる (コード ${a2.closeCode()})`);

    a3.leave();
    const left = await b.next();
    assert(left.type === 'seats' && left.seats[0].left && left.driver, '3 人以上の対局で抜けても、対局は続く');
    assert((await connect(code, tokens[0]).next()).code === 'not-found', '退出した席には戻れない');
    const auto = await b.next(5000);
    assert(auto.type === 'moved' && auto.auto === 'left' && auto.mark === 'X', '退出した席はサーバーが打つ');
    state = applyMove(state, auto.r, auto.c);
    while (state.status === 'playing') {
        const mark = currentMark(state);
        if (mark === 'X') { // 退出した席: サーバーが打つのを待つ
            const msg = await b.next(5000);
            state = applyMove(state, msg.r, msg.c);
            continue;
        }
        const [r, c] = randomMove(state);
        if (players[mark]) players[mark].send({ type: 'move', r, c });
        else b.send({ type: 'cpuMove', ply: stoneCount(state), r, c });
        ({ state } = await expectMoved([b], state, r, c));
    }
    const after = await b.next();
    assert(after.type === 'room' && after.seats.length === 2, `終局すると退出した席は消える (勝者 ${state.winner})`);
    b.leave();
}

// --- 2 人の対局の途中退出 ---
{
    const { code, a, b, tokens } = await startedRoom(5);
    a.leave();
    assert((await b.next()).type === 'left', '2 人の対局で相手が退出すると left が届く');
    assert((await connect(code, tokens[1]).next()).code === 'closed', '残った人が戻ろうとすると closed');
    b.close();
    await pause(200);
    assert((await connect(code).next()).code === 'closed', '中断した部屋には入れない (closed)');
}

// --- ping ---
{
    const code = await newCode(5);
    const c = connect(code);
    await c.next();
    await c.next();
    c.send('ping');
    assert((await c.next()).type === 'pong', 'ping には pong が返る');
    c.leave();
}

console.log('\nすべて ok');
process.exit(0);
