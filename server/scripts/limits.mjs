// レート制限の確認 (同じ IP からの部屋の作成・入室の回数)。
//   node scripts/limits.mjs [サーバーの URL (既定 http://localhost:8787)]
// 注意: 制限の回数は 1 分間の窓で数えるので、実行すると、この IP からの作成と入室が 1 分ほど制限される
// (開発中のサーバーなら、1 分待てば元に戻る)。回数は src/config.js の RATE_LIMITS と同じ値で比べる。

import { RATE_LIMITS } from '../src/config.js';

const base = process.argv[2] ?? 'http://localhost:8787';
const wsBase = base.replace(/^http/, 'ws');

function assert(cond, message) {
    if (!cond) throw new Error(`NG: ${message}`);
    console.log(`ok: ${message}`);
}

async function create() {
    const res = await fetch(`${base}/rooms`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ size: 5 }),
    });
    return { status: res.status, retryAfter: res.headers.get('Retry-After'), body: await res.json() };
}

// 入室を 1 回試して、最初に届いたメッセージの code を返す
function tryJoin(code) {
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(`${wsBase}/rooms/${code}/ws`);
        const timer = setTimeout(() => reject(new Error('timeout')), 5000);
        ws.addEventListener('message', (e) => {
            clearTimeout(timer);
            const msg = JSON.parse(e.data);
            ws.close(1000);
            resolve(msg.code ?? msg.type);
        });
        ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('websocket error')); });
    });
}

// --- 部屋の作成 ---
const { limit: createLimit } = RATE_LIMITS.createRoom;
const results = [];
for (let i = 0; i < createLimit + 3; i++) results.push(await create());
const okCount = results.filter(r => r.status === 200).length;
const limited = results.filter(r => r.status === 429);
assert(okCount <= createLimit && okCount >= createLimit - 2, `部屋の作成は ${createLimit} 回まで通る (通った回数: ${okCount}。この前に別の作成をしていれば、少なくなる)`);
assert(limited.length >= 3, `それを超えると 429 (${limited.length} 回)`);
assert(limited[0].body.error === 'rate-limited', '本体は { error: "rate-limited" }');
assert(Number(limited[0].retryAfter) >= 1 && Number(limited[0].retryAfter) <= 60, `Retry-After が付く (${limited[0].retryAfter} 秒)`);

// --- 入室 (存在しない合言葉への試行も数える) ---
const { limit: joinLimit } = RATE_LIMITS.joinRoom;
const codes = [];
for (let i = 0; i < joinLimit + 5; i++) codes.push(await tryJoin('ZZZZ'));
const notFound = codes.filter(c => c === 'not-found').length;
const rateLimited = codes.filter(c => c === 'rate-limited').length;
assert(notFound >= joinLimit - 3 && notFound <= joinLimit, `入室の試行は ${joinLimit} 回まで通る (not-found が ${notFound} 回)`);
assert(rateLimited >= 5, `それを超えると rate-limited (${rateLimited} 回)`);

// 形式の合わない合言葉は、数えずに not-found
assert(await tryJoin('AB') === 'not-found', '形式の合わない合言葉は、制限中でも not-found (数えない)');

console.log('\nすべて ok (制限は 1 分ほどで元に戻ります)');
process.exit(0);
