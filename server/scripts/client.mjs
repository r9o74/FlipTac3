// 確認用スクリプト (smoke / clock / expiry) で共用する、部屋の作成と接続

import { MARKS } from '../../js/rules.js';

export const pause = (ms) => new Promise(r => setTimeout(r, ms));

export function createClient(base) {
    const wsBase = base.replace(/^http/, 'ws');

    async function createRoom(size = 5) {
        const res = await fetch(`${base}/rooms`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ size }),
        });
        return { status: res.status, body: await res.json() };
    }

    async function newCode(size) {
        const { status, body } = await createRoom(size);
        if (status !== 200) throw new Error(`部屋を作れなかった: ${status} ${JSON.stringify(body)}`);
        return body.code;
    }

    // 接続して、届いたメッセージを順に取り出せるようにする。token: 席に戻る場合
    function connect(code, token) {
        const query = token === undefined ? '' : `?token=${encodeURIComponent(token)}`;
        const ws = new WebSocket(`${wsBase}/rooms/${code}/ws${query}`);
        const inbox = [];
        const waiters = [];
        let closeCode = null;
        ws.addEventListener('message', (e) => {
            const msg = e.data === 'pong' ? { type: 'pong' } : JSON.parse(e.data);
            const w = waiters.shift();
            if (w) w(msg); else inbox.push(msg);
        });
        ws.addEventListener('close', (e) => { closeCode = e.code; });
        const conn = {
            ws,
            closeCode: () => closeCode,
            send: msg => ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg)),
            close: () => ws.close(1000),                          // 退出を告げずに切る (回線が切れたのと同じ扱い)
            leave: () => { conn.send({ type: 'leave' }); ws.close(1000); }, // MENU
            next(timeoutMs = 3000) {
                if (inbox.length) return Promise.resolve(inbox.shift());
                return new Promise((resolve, reject) => {
                    // 時間切れになったら待ち受けを外す (残すと、次に届くメッセージを取りこぼす)
                    const waiter = (msg) => { clearTimeout(timer); resolve(msg); };
                    const timer = setTimeout(() => {
                        const i = waiters.indexOf(waiter);
                        if (i >= 0) waiters.splice(i, 1);
                        reject(new Error('timeout'));
                    }, timeoutMs);
                    waiters.push(waiter);
                });
            },
            // ms のあいだに何も届かないことを確かめる
            async quiet(ms = 300) {
                try {
                    const msg = await conn.next(ms);
                    return JSON.stringify(msg);
                } catch {
                    return null;
                }
            },
        };
        return conn;
    }

    // 部屋を作って humans 人が入り、全員のマッチング画面の状態を受け取るところまで進める。
    // conns[0] がホスト。tokens は conns と同じ順。room はホストに最後に届いた状態
    async function lobby(size = 5, humans = 2) {
        const code = await newCode(size);
        const conns = [];
        const tokens = [];
        let room = null;
        for (let i = 0; i < humans; i++) {
            const c = connect(code);
            const joined = await c.next();
            await c.next(); // room
            for (const other of conns) room = await other.next();
            conns.push(c);
            tokens.push(joined.token);
        }
        return { code, conns, tokens, room };
    }

    // lobby の後、ホストが CPU を足して START するところまで進める。
    // players: { マーク: 接続 }、markTokens: { マーク: トークン }、starts: conns と同じ順の start
    async function startedRoom(size = 5, humans = 2, cpus = 0) {
        const { code, conns, tokens } = await lobby(size, humans);
        for (let i = 0; i < cpus; i++) {
            conns[0].send({ type: 'cpu', op: 'add', level: 1 });
            for (const c of conns) await c.next();
        }
        conns[0].send({ type: 'start' });
        const starts = [];
        for (const c of conns) starts.push(await c.next());
        const marks = starts.map(m => MARKS[m.you]);
        return {
            code, conns, tokens, starts, start: starts[0], a: conns[0], b: conns[1],
            players: Object.fromEntries(marks.map((m, i) => [m, conns[i]])),
            markTokens: Object.fromEntries(marks.map((m, i) => [m, tokens[i]])),
        };
    }

    return { createRoom, newCode, connect, lobby, startedRoom };
}
