// 部屋の自動消去の確認。寿命と持ち時間を速くしたサーバーに対して実行する (1 分ほど):
//   npx wrangler dev --port 8788 --var CLOCK_SCALE:0.1 --var TTL_SCALE:0.01
//   node scripts/expiry.mjs http://localhost:8788
// (寿命は src/config.js の ROOM_TTL_MS。0.01 倍だと 待機 9 秒 / 終局後 6 秒 / 閉じた部屋 0.6 秒)
// 確かめること: ① 誰も始めない部屋 ② 2 人とも放置した対局 (自動で打たれて終局してから消える) ③ 終局後 ④ 誰かが抜けて閉じた部屋 が、
// 期限が来ると接続中の人に expired が届いて閉じ、その後は「部屋が無い」になる。

import { createState, currentMark, getValidMoves, applyMove } from '../../js/rules.js';
import { createClient, pause } from './client.mjs';

const base = process.argv[2] ?? 'http://localhost:8788';
const { newCode, connect, startedRoom } = createClient(base);
const SCALE = 0.01;
const TTL = { waiting: 15 * 60, finished: 10 * 60, closed: 60 }; // 秒 (config.js と同じ値)
const sec = (kind) => TTL[kind] * SCALE;

const t0 = Date.now();
const at = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;
function assert(cond, message) {
    if (!cond) throw new Error(`NG: ${message}`);
    console.log(`ok [${at()}]: ${message}`);
}

async function notFound(code) {
    const c = connect(code);
    const msg = await c.next();
    return msg.type === 'error' && msg.code === 'not-found';
}

// ① 誰も始めない部屋
async function waitingRoom() {
    const code = await newCode();
    const a = connect(code);
    await a.next(); // joined
    await a.next(); // room
    const created = Date.now();
    const msg = await a.next(sec('waiting') * 1000 + 5000);
    const elapsed = (Date.now() - created) / 1000;
    assert(msg.type === 'error' && msg.code === 'expired', `① 待機中の部屋が期限切れ (${elapsed.toFixed(1)} 秒後。期待 ${sec('waiting')} 秒)`);
    assert(elapsed >= sec('waiting') - 1 && elapsed <= sec('waiting') + 4, '① 寿命どおりの時間で消えた');
    assert(await notFound(code), '① 消えた後は「部屋が無い」');
    // サーバーから閉じた接続が閉じ切るまで、ローカルの wrangler dev では 10 秒ほどかかる (アプリは待たない: expired を受けた時点で処理する)
    for (let i = 0; i < 40 && a.closeCode() === null; i++) await pause(500);
    assert(a.closeCode() === 4001, `① サーバーが接続を閉じた (コード ${a.closeCode()})`);
}

// ② 対局中の放置。部屋は消えず、持ち時間切れの自動の手で終局して、終局後の寿命で消える
async function abandonedGame() {
    const { code, a, b } = await startedRoom();
    let msg = await a.next(10000);
    let plies = 0;
    while (msg.type === 'moved') {
        assert(msg.auto && msg.ply === ++plies, `② ${plies} 手目は自動`);
        if (!msg.clock) break;
        msg = await a.next(10000);
    }
    const lobby = await a.next();
    assert(lobby.type === 'room', '② 終局するとマッチング画面の状態が届く');
    const finishedAt = Date.now();
    const expired = await a.next(sec('finished') * 1000 + 5000);
    assert(expired.type === 'error' && expired.code === 'expired',
        `② 自動で終局した ${((Date.now() - finishedAt) / 1000).toFixed(1)} 秒後に消える (${plies} 手)`);
    assert(await notFound(code), '② 消えた後は「部屋が無い」');
    void b;
}

// ③ 終局後
async function finishedRoom() {
    const { code, a, b, players } = await startedRoom();
    let state = createState(5, 2);
    while (state.status === 'playing') {
        const mark = currentMark(state);
        const [r, c] = getValidMoves(state, mark)[0];
        players[mark].send({ type: 'move', r, c });
        await a.next();
        await b.next();
        state = applyMove(state, r, c);
    }
    await a.next(); // room (マッチング画面の状態)
    await b.next();
    const finishedAt = Date.now();
    const msg = await a.next(sec('finished') * 1000 + 5000);
    const elapsed = (Date.now() - finishedAt) / 1000;
    assert(msg.type === 'error' && msg.code === 'expired', `③ 終局後の部屋が期限切れ (${elapsed.toFixed(1)} 秒後。期待 ${sec('finished')} 秒)`);
    assert(elapsed <= sec('finished') + 4, '③ 寿命どおりの時間で消えた');
    assert(await notFound(code), '③ 消えた後は「部屋が無い」');
    void b;
}

// ④ 2 人の対局で相手が抜けて閉じた部屋は、残った人に left が届いた後、すぐ (閉じた部屋の寿命で) 消える
async function closedRoom() {
    const { code, a, b } = await startedRoom();
    a.leave();
    const left = await b.next();
    assert(left.type === 'left', '④ 残った人に left が届く');
    const gone = await b.next(sec('closed') * 1000 + 5000);
    assert(gone.type === 'error' && gone.code === 'expired', `④ 閉じた部屋も消える (期待 ${sec('closed')} 秒後)`);
    assert(await notFound(code), '④ 消えた後は「部屋が無い」');
}

await Promise.all([waitingRoom(), abandonedGame(), finishedRoom(), closedRoom()]);
console.log(`\nすべて ok (${at()})`);
process.exit(0);
