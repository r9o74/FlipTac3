// オンライン対戦の通信 (部屋サーバーとのやりとりだけ。対局の進行は main.js)
// メッセージの形式は online-protocol.js
//
// 接続が切れたら、席のトークンを付けて自動でつなぎ直す。切れたことに気づけるよう、定期的に ping を送る。
// 席 (合言葉とトークン) は、ページの再読み込みや閉じて開き直した後に戻れるよう保存する。

import { ONLINE } from './gameConfig.js';
import { CLOSE_REPLACED, ERRORS, PING, PONG } from './online-protocol.js';

const PING_MS = 10_000;              // 生存確認の間隔。次の ping までに何も届かなければ切れたとみなす
const PROBE_MS = 5_000;              // 画面に戻ったときの生存確認の待ち時間
const RETRY_MS = [500, 1000, 2000, 4000, 5000]; // つなぎ直しの間隔 (以後は最後の値)
const RATE_LIMITED_RETRY_MS = 20_000;
const GIVE_UP_MS = 10 * 60_000;      // これだけつながらなければ諦める
const SEAT_KEY = 'fliptac.seat';
const DEAD_SEAT = [ERRORS.notFound, ERRORS.closed, ERRORS.expired]; // この席にはもう戻れない

// 手元や同じ LAN で開いたページか (location.hostname の形式)
export function isLocalHost(hostname) {
    return /^(localhost|\[::1?\]|.+\.local)$/.test(hostname)
        || /^(0\.0\.0\.0|(127|10)(\.\d+){3}|192\.168(\.\d+){2}|172\.(1[6-9]|2\d|3[01])(\.\d+){2})$/.test(hostname);
}

// hostname のページがつなぐ部屋サーバー。手元で開いたページは、公開先があっても手元のサーバーにつなぐ
export function serverUrlFor(hostname, publicUrl = ONLINE.serverUrl) {
    if (publicUrl && !isLocalHost(hostname)) return publicUrl.replace(/\/+$/, '');
    return `http://${hostname}:${ONLINE.devPort}`;
}

const serverUrl = () => serverUrlFor(location.hostname);

function socketUrl(code, token) {
    const url = `${serverUrl().replace(/^http/, 'ws')}/rooms/${encodeURIComponent(code)}/ws`;
    return token ? `${url}?token=${encodeURIComponent(token)}` : url;
}

// 部屋を作り、合言葉を返す。失敗したら Error
export async function createRoom(size) {
    let res;
    try {
        res = await fetch(`${serverUrl()}/rooms`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ size }),
        });
    } catch (err) {
        throw new Error('network');
    }
    const body = await res.json().catch(() => null);
    if (!res.ok || !body?.code) throw new Error(body?.error ?? `http-${res.status}`);
    return body.code;
}

// ---------- 席の保存 ----------
// sessionStorage: このタブの席 (再読み込みしたら自動で戻る)。localStorage: 最後の席 (タブを閉じて開き直しても戻れる)。
// 別のタブが使っている席は「戻れる席」にしない (同じブラウザの 2 つのタブで対戦できるように)

function readSeat(storageName) {
    try {
        const seat = JSON.parse(window[storageName].getItem(SEAT_KEY));
        return typeof seat?.code === 'string' && typeof seat?.token === 'string' ? seat : null;
    } catch (err) {
        return null;
    }
}

function saveSeat(seat) {
    for (const name of ['sessionStorage', 'localStorage']) {
        try {
            window[name].setItem(SEAT_KEY, JSON.stringify(seat));
        } catch (err) { /* 保存できなくても対局は続けられる */ }
    }
}

function forgetSeat(token, storageNames = ['sessionStorage', 'localStorage']) {
    for (const name of storageNames) {
        try {
            if (readSeat(name)?.token === token) window[name].removeItem(SEAT_KEY);
        } catch (err) { /* 無視 */ }
    }
}

const heldTokens = new Set(); // このタブで接続に使っているトークン
// ブラウザでだけ作る (Node のテストで読み込むと、開いたままのチャンネルがプロセスを終了させない)
const channel = typeof window !== 'undefined' && typeof BroadcastChannel === 'function' ? new BroadcastChannel(SEAT_KEY) : null;
channel?.addEventListener('message', (e) => {
    if (heldTokens.has(e.data?.ask)) channel.postMessage({ held: e.data.ask });
});

function heldElsewhere(token) {
    if (!channel) return Promise.resolve(false);
    return new Promise((resolve) => {
        const done = (held) => {
            clearTimeout(timer);
            channel.removeEventListener('message', onAnswer);
            resolve(held);
        };
        const onAnswer = (e) => { if (e.data?.held === token) done(true); };
        const timer = setTimeout(done, 250, false);
        channel.addEventListener('message', onAnswer);
        channel.postMessage({ ask: token });
    });
}

async function freeSeat(storageName) {
    const seat = readSeat(storageName);
    return seat && !(await heldElsewhere(seat.token)) ? seat : null;
}

export const tabSeat = () => freeSeat('sessionStorage');   // このタブの席 { code, token } または null
export const savedSeat = () => freeSeat('localStorage');   // 最後の席

// ---------- 接続 ----------

// 部屋に接続する。token: 席に戻るときの合い札 (新しく入室するなら null)。
// handlers: onMessage(メッセージ)、onStatus('reconnecting' | 'open') 切れてつなぎ直している / 戻った、
//           onClose('lost' | 'replaced') つながらなくなった (replaced: 別のタブなどが同じ席に接続した)。
//           入室の失敗は、onClose の前に error のメッセージが届く
// 戻り値: { send(メッセージ), close(), leave() }。close は接続を閉じるだけ、leave は退出を告げて席を捨てる。どちらも onClose を呼ばない
export function connect(code, { token = null, onMessage, onStatus = () => {}, onClose }) {
    let ws = null;
    let dead = false;
    let awaiting = false;   // ping (または接続) の返事待ち
    let lostAt = null;      // 切れた時刻 (つながっている間は null)
    let retries = 0;
    let retryTimer = null;
    let retryAfter = null;  // 次のつなぎ直しまでの時間を指定する (回数の制限を受けたとき)

    function open() {
        retryTimer = null;
        awaiting = false;
        const sock = new WebSocket(socketUrl(code, token));
        ws = sock;
        sock.addEventListener('message', (e) => {
            if (sock !== ws || dead) return;
            awaiting = false;
            if (e.data === PONG) return;
            let msg;
            try {
                msg = JSON.parse(e.data);
            } catch {
                return;
            }
            receive(msg);
        });
        sock.addEventListener('close', (e) => {
            if (sock === ws && !dead) lost(e.code);
        });
    }

    function receive(msg) {
        // 席に着いている (joined) / 戻れた (マッチング画面なら room、対局・結果画面なら resume)
        if (msg.type === 'joined' || msg.type === 'room' || msg.type === 'resume') {
            if (msg.token) token = msg.token;
            if (token) {
                heldTokens.add(token);
                saveSeat({ code, token });
            }
            if (lostAt !== null) {
                lostAt = null;
                retries = 0;
                onStatus('open');
            }
        }
        if (token && msg.type === 'error' && msg.code === ERRORS.rateLimited) {
            retryAfter = RATE_LIMITED_RETRY_MS; // つなぎ直しが多すぎる: 間をあけてやり直す
            return;
        }
        if (token && (msg.type === 'left' || (msg.type === 'error' && DEAD_SEAT.includes(msg.code)))) {
            forgetSeat(token);
            heldTokens.delete(token);
            token = null;
        }
        onMessage(msg);
    }

    function lost(closeCode) {
        ws = null;
        if (closeCode === CLOSE_REPLACED) {
            forgetSeat(token, ['sessionStorage']); // このタブは再読み込みしても戻らない
            finish('replaced');
            return;
        }
        if (!token || (lostAt !== null && Date.now() - lostAt > GIVE_UP_MS)) {
            finish('lost');
            return;
        }
        if (lostAt === null) {
            lostAt = Date.now();
            onStatus('reconnecting');
        }
        const delay = retryAfter ?? RETRY_MS[Math.min(retries, RETRY_MS.length - 1)];
        retryAfter = null;
        retries++;
        retryTimer = setTimeout(open, delay);
    }

    // 返事が無い接続を捨てる (close のイベントは、回線が切れていると長く届かないので待たない)
    function drop() {
        const sock = ws;
        ws = null;
        sock.close();
        lost(0);
    }

    function ping() {
        awaiting = true;
        ws.send(PING);
    }

    function heartbeat() {
        if (!ws) return;
        if (awaiting) drop();
        else if (ws.readyState === WebSocket.OPEN) ping();
        else awaiting = true; // 接続中: 次の回までにつながらなければ捨てる
    }

    // 画面に戻った・回線が戻った: すぐにつなぎ直す。つながっているはずなら確かめる
    function probe() {
        if (document.visibilityState === 'hidden') return;
        if (retryTimer !== null) {
            clearTimeout(retryTimer);
            open();
        } else if (ws?.readyState === WebSocket.OPEN) {
            const sock = ws;
            ping();
            setTimeout(() => { if (!dead && sock === ws && awaiting) drop(); }, PROBE_MS);
        }
    }

    const offline = () => { if (ws && token) drop(); };

    function dispose() {
        dead = true;
        heldTokens.delete(token);
        clearInterval(pingTimer);
        clearTimeout(retryTimer);
        document.removeEventListener('visibilitychange', probe);
        window.removeEventListener('online', probe);
        window.removeEventListener('offline', offline);
    }

    function finish(reason) {
        dispose();
        onClose(reason);
    }

    const pingTimer = setInterval(heartbeat, PING_MS);
    document.addEventListener('visibilitychange', probe);
    window.addEventListener('online', probe);
    window.addEventListener('offline', offline);
    if (token) heldTokens.add(token);
    open();

    return {
        send(msg) {
            if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
        },
        close() {
            if (dead) return;
            dispose();
            ws?.close(1000);
        },
        leave() {
            if (dead) return;
            const sock = ws;
            dispose();
            if (token) forgetSeat(token);
            const sendLeave = (s) => {
                s.send(JSON.stringify({ type: 'leave' }));
                s.close(1000);
            };
            if (sock?.readyState === WebSocket.OPEN) sendLeave(sock);
            else if (sock?.readyState === WebSocket.CONNECTING) sock.addEventListener('open', () => sendLeave(sock));
            else if (token) {
                // つなぎ直しの途中: 退出を告げるためだけに接続する (回線が切れていれば届かない)
                const last = new WebSocket(socketUrl(code, token));
                last.addEventListener('open', () => sendLeave(last));
            }
        },
    };
}
