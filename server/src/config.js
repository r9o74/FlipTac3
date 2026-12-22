// 持ち時間・部屋の寿命・レート制限の設定 (調整するときはここだけを直す)

// 手番の持ち時間 (雀魂と同じ仕組み)。手番ごとに baseMs があり (毎回戻る)、使い切ると extraMs (対局を通して減るだけ) から引く。
// 手番の最初の持ち時間は baseMs + 追加の残り。両方使い切ると、サーバーが自動で打つ (auto-move.js)。再戦のたびに追加は元に戻る。
export const TIME_CONTROL = Object.freeze({
    baseMs: 10 * 1000,
    extraMs: 60 * 1000,
    syncMs: 5 * 1000,  // 手番が移ってから数え始めるまでの待ちの上限。手番の人の画面の準備 (演出) ができた知らせが来れば、そこから数える
    graceMs: 500,      // 通信の遅れの猶予。持ち時間が切れてから、この時間の後に自動で打つ
    cpuMs: 20 * 1000,  // CPU の手番で、端末から手が届くのを待つ上限 (過ぎたらサーバーが打つ)
    autoMs: 1200,      // 退出した席の手番で、サーバーが打つまでの間
    autoStartMs: 10 * 1000, // 人間が 5 人そろってから自動で始めるまで
});

// scale: 動作確認用の倍率 (env.CLOCK_SCALE。`wrangler dev --var CLOCK_SCALE:0.1` で 10 倍速くなる)
export function timeControl(scale = 1) {
    const k = scale > 0 ? scale : 1;
    return Object.fromEntries(Object.entries(TIME_CONTROL).map(([key, ms]) => [key, Math.round(ms * k)]));
}

// 部屋の寿命: 最後の操作 (入室・着手・再戦の申し込み・退出) からこの時間がたつと、部屋を消す。
// 対局中の部屋には寿命が無い (誰も操作しなくても、持ち時間が切れるたびに自動で打たれて終局し、finished の寿命で消える)。
// 接続している人には知らせて閉じる (部屋の状態はストレージごと消える。再び同じ合言葉で入ると「部屋が無い」になる)。
// 消すのは alarm (Durable Object の指定時刻に起こす機能) で行う。操作のたびに時刻を延ばす。
export const ROOM_TTL_MS = Object.freeze({
    waiting: 15 * 60 * 1000,    // 最初の対局の前のマッチング画面 (合言葉を伝えて、集まるのを待つ時間)
    finished: 10 * 60 * 1000,   // 終局後 (結果や分析を見る、次の対局を始めるまで)
    closed: 60 * 1000,          // 閉じた部屋 (中断した・人がいなくなった)
});

// 同じ IP からの回数の制限 (固定窓: windowMs のあいだに limit 回まで)。
// 通常の遊び方 (部屋を何度か作る・合言葉を打ち間違える) では引っかからない値にしている。
// 入室は、合言葉の総当たり (27 文字 4 桁 = 約 53 万通り) を遅くするためのもの。
// 学校や会社のように 1 つの IP を大勢で使う場所では、人数が多いと引っかかりうる
export const RATE_LIMITS = Object.freeze({
    createRoom: { limit: 10, windowMs: 60 * 1000 },
    joinRoom: { limit: 30, windowMs: 60 * 1000 },
    resumeRoom: { limit: 60, windowMs: 60 * 1000 }, // 席のトークンでの再接続 (切れるたびに自動で繰り返すので多め)
});

// kind の部屋の寿命 (ms)。scale: 動作確認用の倍率 (env.TTL_SCALE。`wrangler dev --var TTL_SCALE:0.01` で 100 倍速くなる)
export function roomTtlMs(kind, scale = 1) {
    const base = ROOM_TTL_MS[kind] ?? ROOM_TTL_MS.closed;
    return Math.max(1, Math.round(base * (scale > 0 ? scale : 1)));
}
