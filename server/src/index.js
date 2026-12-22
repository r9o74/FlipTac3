// FlipTac 部屋サーバー (Cloudflare Workers + Durable Objects)
//
// Worker (入口):
//   POST /rooms               部屋を作り、合言葉を返す { code }
//   GET  /rooms/<code>/ws     WebSocket に切り替えて、その部屋の Durable Object に渡す
//   どちらも、同じ IP からの回数を制限する (RateLimiter。回数は config.js の RATE_LIMITS)
// Room (Durable Object。合言葉ごとに 1 つ):
//   部屋の状態は SQLite のストレージ (同期の KV API) に置く。WebSocket は Hibernation API で受けるので、
//   手を待つ間はメモリから降ろされ、実行時間の課金が止まる (メモリ上の変数は消える。状態は毎回ストレージから読む)。
//   各接続の席のトークンは WebSocket の attachment に持たせる (gone: 入れ替わった・退出した接続。以後は数えない)。
//   生存確認の ping には、DO を起こさずに自動で pong を返す (auto response)。
//   接続が切れても席は残り、席のトークン (?token=) で戻れる。
//   alarm (1 部屋に 1 つ) は、状態を保存するたびに張り直す:
//     対局中       → 今の手番をサーバーが打つ時刻 (room-logic.js の dueAt)
//     自動開始の前 → 始める時刻
//     それ以外     → 今 + 寿命 (config.js の ROOM_TTL_MS)。動いたら接続中の人に知らせて閉じ、ストレージごと消す
// RateLimiter (Durable Object。IP と制限の種類ごとに 1 つ):
//   固定窓の回数を数える。窓が終わったら alarm で記録を消す (IP ごとの記録が残り続けないように)。
// メッセージの形式は js/online-protocol.js、部屋の状態の遷移は room-logic.js。

import { DurableObject } from 'cloudflare:workers';
import { currentMark } from '../../js/rules.js';
import { CLOSE_REPLACED, ERRORS, PING, PONG, generateCode, isOnlineSize, normalizeCode } from '../../js/online-protocol.js';
import { RATE_LIMITS, roomTtlMs, timeControl } from './config.js';
import { limiterName } from './limits.js';
import {
    clockView, cpuMove, createRoom, driverToken, dueAt, dueMove, editCpu, gameSeats, joinRoom, leaveRoom, lobbyView,
    parseClientMessage, playMove, readyTurn, refreshAutoStart, resumedMatch, returnToLobby, seatOf, startMatch,
} from './room-logic.js';

const ROOM_KEY = 'room';
const WINDOW_KEY = 'window';
const CREATE_RETRIES = 5; // 合言葉が既存の部屋と重なったときに作り直す回数
const CLOSE_EXPIRED = 4001; // WebSocket を閉じるときのコード (4000 台は独自に使える)
const OPEN = 1; // WebSocket の readyState

export class Room extends DurableObject {
    constructor(ctx, env) {
        super(ctx, env);
        ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
    }

    load() {
        return this.ctx.storage.kv.get(ROOM_KEY) ?? null;
    }

    time() {
        return timeControl(Number(this.env.CLOCK_SCALE));
    }

    // 部屋を保存し、alarm を張り直す (前の alarm は上書きされる)
    async save(room) {
        this.ctx.storage.kv.put(ROOM_KEY, room);
        const ttl = kind => Date.now() + roomTtlMs(kind, Number(this.env.TTL_SCALE));
        let at;
        if (room.status === 'playing') at = dueAt(room, this.time());
        else if (room.status === 'closed') at = ttl('closed');
        else at = room.autoStartAt ?? ttl(room.last ? 'finished' : 'waiting');
        await this.ctx.storage.setAlarm(at);
    }

    // Worker から RPC で呼ぶ。この合言葉の部屋がまだ無ければ作って true、あれば false
    async init(size) {
        if (this.load()) return false;
        await this.save(createRoom(size));
        return true;
    }

    // 接続: token があれば同じ席に戻る。無ければ新しく入室する。
    // 失敗も WebSocket で伝える (接続前に 4xx を返すと、ブラウザには理由が届かない)
    async fetch(request) {
        const token = new URL(request.url).searchParams.get('token');
        return token === null ? this.join() : this.resume(token);
    }

    async join() {
        const room = this.load();
        const token = crypto.randomUUID();
        const result = room ? joinRoom(room, token) : { error: ERRORS.notFound };
        if (result.error) return rejectedSocket(result.error);
        const { client, server } = this.accept(token);
        send(server, { type: 'joined', token });
        await this.lobbyChanged(result.room);
        return new Response(null, { status: 101, webSocket: client });
    }

    // 席に戻る。トークンが合わなければ、部屋の有無にかかわらず not-found (合言葉の総当たりの手がかりにしない)
    async resume(token) {
        const room = this.load();
        if (!room || seatOf(room.seats, token) < 0) return rejectedSocket(ERRORS.notFound);
        if (room.status === 'closed') return rejectedSocket(ERRORS.closed);
        // 同じ席の古い接続 (切れたことにまだ気づいていないもの・別のタブ) は閉じる
        for (const old of this.sockets()) {
            if (attached(old).token !== token) continue;
            old.serializeAttachment({ token, gone: true });
            old.close(CLOSE_REPLACED, 'replaced');
        }
        const { client, server } = this.accept(token);
        const match = resumedMatch(room, token);
        if (match) {
            const connected = this.connected();
            send(server, {
                type: 'resume', over: match.over, you: match.index, size: room.size,
                seats: gameSeats(match.seats, connected), moves: match.moves,
                clock: clockView(room, Date.now(), this.time()),
                driver: !match.over && driverToken(room, connected) === token,
            });
        }
        if (room.status === 'playing') this.sendSeats(room, server);
        else await this.lobbyChanged(room, { save: false });
        return new Response(null, { status: 101, webSocket: client });
    }

    accept(token) {
        const [client, server] = Object.values(new WebSocketPair());
        this.ctx.acceptWebSocket(server);
        server.serializeAttachment({ token });
        return { client, server };
    }

    // マッチング画面の状態が変わった (入退室・接続・CPU の席): 自動開始の予定を見直して、全員に送る。
    // save: false なら、部屋の中身が変わらない限り保存しない (寿命を延ばさない)
    async lobbyChanged(room, { save = true, except = null } = {}) {
        const now = Date.now();
        const connected = this.connected(except);
        const { room: next, changed } = refreshAutoStart(room, connected, now, this.time());
        if (save || changed) await this.save(next);
        const view = lobbyView(next, connected, now);
        for (const ws of this.sockets(except)) {
            // まだ結果画面にいる人にも送る (端末の側で控えておく)
            send(ws, { type: 'room', you: seatOf(next.seats, attached(ws).token), ...view });
        }
    }

    // 対局中の席の状態 (接続・退出) を送る。except: 送らない接続 (戻ってきた本人には resume を送ってある)
    sendSeats(room, except = null) {
        const connected = this.connected();
        const seats = gameSeats(room.seats, connected);
        const driver = driverToken(room, connected);
        for (const ws of this.sockets(except)) send(ws, { type: 'seats', seats, driver: attached(ws).token === driver });
    }

    async start(room) {
        const now = Date.now();
        const time = this.time();
        const connected = this.connected();
        const result = startMatch(room, connected, now, time);
        if (result.error) return false;
        const next = result.room;
        await this.save(next);
        const seats = gameSeats(next.seats, connected);
        const driver = driverToken(next, connected);
        for (const ws of this.sockets()) {
            const { token } = attached(ws);
            const you = seatOf(next.seats, token);
            if (you < 0) continue;
            send(ws, { type: 'start', you, size: next.size, seats, clock: clockView(next, now, time), driver: token === driver });
        }
        return true;
    }

    async webSocketMessage(ws, message) {
        const { token, gone } = attached(ws);
        if (gone) return;
        const msg = parseClientMessage(message);
        if (!token || !msg) {
            send(ws, { type: 'error', code: ERRORS.badMessage });
            return;
        }
        const room = this.load();
        if (!room) return;
        const reject = (code) => send(ws, { type: 'error', code });
        const now = Date.now();
        const time = this.time();

        if (msg.type === 'move' || msg.type === 'cpuMove') {
            // alarm より先に、時間切れの後の手が届いた: サーバーが打つ
            const late = dueMove(room, now, Math.random, time);
            if (late) return this.commitMove(late);
            if (msg.type === 'cpuMove' && driverToken(room, this.connected()) !== token) return reject(ERRORS.notYourTurn);
            const result = msg.type === 'move'
                ? playMove(room, token, msg.r, msg.c, now, time)
                : cpuMove(room, msg.ply, msg.r, msg.c, now, time);
            if (result.error) return reject(result.error);
            return this.commitMove({ ...result, mark: currentMark(room.state), r: msg.r, c: msg.c, auto: false });
        }
        if (msg.type === 'ready') {
            const result = readyTurn(room, token, msg.ply, now);
            if (!result.changed) return;
            await this.save(result.room);
            return this.broadcast({ type: 'clock', clock: clockView(result.room, now, time) });
        }
        if (msg.type === 'cpu') {
            const result = editCpu(room, token, msg);
            return result.error ? reject(result.error) : this.lobbyChanged(result.room);
        }
        if (msg.type === 'start') {
            if (token !== room.host || !(await this.start(room))) reject(ERRORS.badMessage);
            return;
        }
        if (msg.type === 'return') {
            const result = returnToLobby(room, token);
            return this.lobbyChanged(result.room, { save: result.changed });
        }
        return this.onLeave(ws, token, room);
    }

    async commitMove({ room, ply, mark, r, c, auto }) {
        await this.save(room);
        this.broadcast({ type: 'moved', ply, mark, r, c, auto, clock: clockView(room, Date.now(), this.time()) });
        if (room.status === 'lobby') await this.lobbyChanged(room, { save: false }); // 終局してマッチング画面に戻った
    }

    // 本人が退出した (MENU)
    async onLeave(ws, token, room) {
        ws.serializeAttachment({ token, gone: true });
        const result = leaveRoom(room, token, Date.now());
        if (result.kind === 'lobby') {
            await this.lobbyChanged(result.room);
        } else if (result.kind !== 'none') {
            await this.save(result.room);
            if (result.kind === 'auto') this.sendSeats(result.room);
            else this.broadcast({ type: 'left' });
        }
        ws.close(1000, 'left');
    }

    async webSocketClose(ws) {
        await this.onDisconnect(ws);
    }

    async webSocketError(ws) {
        await this.onDisconnect(ws);
    }

    // 退出を告げずに接続が切れた: 席は残し、残りの人に知らせる
    async onDisconnect(ws) {
        const { token, gone } = attached(ws);
        if (!token || gone) return;
        ws.serializeAttachment({ token, gone: true });
        if (this.sockets(ws).some(other => attached(other).token === token)) return;
        const room = this.load();
        if (!room || room.status === 'closed') return; // 期限切れで消えた後の切断など
        if (room.status === 'playing') this.sendSeats(room, ws);
        else await this.lobbyChanged(room, { save: false, except: ws });
    }

    // 対局中なら手番を打つ。マッチング画面なら自動開始。それ以外は部屋の寿命
    async alarm() {
        const room = this.load();
        if (!room) return;
        const now = Date.now();
        if (room.status === 'playing') {
            const due = dueMove(room, now, Math.random, this.time());
            if (due) await this.commitMove(due);
            else await this.save(room); // 早く起きた: 張り直す
        } else if (room.status === 'lobby' && room.autoStartAt !== null) {
            if (now < room.autoStartAt) await this.save(room);
            else if (!(await this.start(room))) await this.lobbyChanged({ ...room, autoStartAt: null });
        } else {
            await this.expire();
        }
    }

    // 寿命が来た (最後の操作からその寿命だけ、誰も操作しなかった)。
    // 先にストレージを消してから接続を閉じる (閉じると webSocketClose が呼ばれるが、そのとき部屋は無いので何もしない)
    async expire() {
        const sockets = this.ctx.getWebSockets();
        await this.ctx.storage.deleteAll(); // 互換性日付が 2026-02-24 以降なら、alarm も一緒に消える
        for (const ws of sockets) {
            send(ws, { type: 'error', code: ERRORS.expired });
            try {
                ws.close(CLOSE_EXPIRED, ERRORS.expired);
            } catch {
                // すでに閉じている
            }
        }
    }

    // 生きている接続 (getWebSockets は閉じかけの接続も返すので除く)
    sockets(except = null) {
        return this.ctx.getWebSockets().filter(ws => ws !== except && ws.readyState === OPEN && !attached(ws).gone);
    }

    // つながっている人のトークン
    connected(except = null) {
        return this.sockets(except).map(ws => attached(ws).token);
    }

    broadcast(msg, except = null) {
        for (const ws of this.sockets(except)) send(ws, msg);
    }
}

function attached(ws) {
    return ws.deserializeAttachment() ?? {};
}

// 同じ IP からの回数を数える (固定窓)。Worker から RPC で呼ぶ
export class RateLimiter extends DurableObject {
    // 戻り値: { ok: true } または { ok: false, retryAfterMs }。制限を超えた呼び出しは数えない
    async hit(limit, windowMs) {
        const now = Date.now();
        let window = this.ctx.storage.kv.get(WINDOW_KEY);
        if (!window || now - window.start >= windowMs) window = { start: now, count: 0 };
        if (window.count >= limit) return { ok: false, retryAfterMs: window.start + windowMs - now };
        window.count++;
        this.ctx.storage.kv.put(WINDOW_KEY, window);
        if (window.count === 1) await this.ctx.storage.setAlarm(window.start + windowMs); // 窓が終わったら記録を消す
        return { ok: true };
    }

    async alarm() {
        await this.ctx.storage.deleteAll();
    }
}

function send(ws, msg) {
    try {
        ws.send(JSON.stringify(msg));
    } catch {
        // 閉じかけの接続には送れない。気にしない
    }
}

// 入室を断る。接続を受けて error を送り、閉じる (Room の入室の失敗と同じ形。ブラウザに理由が届く)
function rejectedSocket(code) {
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept();
    server.send(JSON.stringify({ type: 'error', code }));
    server.close(4000, code);
    return new Response(null, { status: 101, webSocket: client });
}

// ---------- Worker (入口) ----------

export default {
    async fetch(request, env) {
        const url = new URL(request.url);
        const origin = request.headers.get('Origin');
        if (!isAllowedOrigin(origin, env)) return new Response('forbidden', { status: 403 });
        const cors = corsHeaders(origin);

        if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

        if (url.pathname === '/rooms' && request.method === 'POST') {
            return createRoomResponse(request, env, cors);
        }

        const match = url.pathname.match(/^\/rooms\/([^/]+)\/ws$/);
        if (match && request.method === 'GET') {
            if (request.headers.get('Upgrade') !== 'websocket') return new Response('expected websocket', { status: 426 });
            // 形式の合わない合言葉は、制限も Room も呼ばずに断る (呼ぶと課金される)
            const code = normalizeCode(safeDecode(match[1]));
            if (!code) return rejectedSocket(ERRORS.notFound);
            const kind = url.searchParams.has('token') ? 'resumeRoom' : 'joinRoom';
            if (!(await withinLimit(env, request, kind)).ok) return rejectedSocket(ERRORS.rateLimited);
            return env.ROOMS.getByName(code).fetch(request);
        }

        return new Response('not found', { status: 404, headers: cors });
    },
};

function safeDecode(text) {
    try {
        return decodeURIComponent(text);
    } catch {
        return '';
    }
}

// 同じ IP からの kind (config.js の RATE_LIMITS のキー) の回数が制限内か。戻り値: { ok, retryAfterMs }
// 制限の仕組み自体が失敗したときは、遊べなくならないよう通す
async function withinLimit(env, request, kind) {
    const { limit, windowMs } = RATE_LIMITS[kind];
    try {
        const name = limiterName(kind, request.headers.get('CF-Connecting-IP'));
        return await env.LIMITERS.getByName(name).hit(limit, windowMs);
    } catch (err) {
        console.error('rate limiter failed:', err);
        return { ok: true };
    }
}

async function createRoomResponse(request, env, cors) {
    let body;
    try {
        body = await request.json();
    } catch {
        body = null;
    }
    const size = body?.size;
    if (!isOnlineSize(size)) return json({ error: 'bad-size' }, 400, cors);

    const limited = await withinLimit(env, request, 'createRoom');
    if (!limited.ok) {
        const retryAfter = String(Math.max(1, Math.ceil(limited.retryAfterMs / 1000)));
        return json({ error: ERRORS.rateLimited }, 429, { ...cors, 'Retry-After': retryAfter });
    }

    for (let i = 0; i < CREATE_RETRIES; i++) {
        const code = generateCode(n => crypto.getRandomValues(new Uint8Array(n)));
        if (await env.ROOMS.getByName(code).init(size)) return json({ code }, 200, cors);
    }
    return json({ error: 'busy' }, 503, cors);
}

function json(data, status, headers) {
    return new Response(JSON.stringify(data), { status, headers: { ...headers, 'Content-Type': 'application/json' } });
}

// ALLOWED_ORIGINS (wrangler.jsonc の vars): 許可するページの Origin をカンマ区切りで。空ならすべて許可 (開発用)
function isAllowedOrigin(origin, env) {
    const list = (env.ALLOWED_ORIGINS ?? '').split(',').map(s => s.trim()).filter(Boolean);
    if (list.length === 0) return true;
    return origin !== null && list.includes(origin);
}

function corsHeaders(origin) {
    return {
        'Access-Control-Allow-Origin': origin ?? '*',
        'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '86400',
        Vary: 'Origin',
    };
}
