// オンライン対戦の取り決め (クライアントの js/online.js と部屋サーバーの server/ で共用。DOM 非依存)
//
// 流れ: POST /rooms { size } で部屋を作り、合言葉 { code } を受け取る (回数が多すぎると 429 と { error: 'rate-limited' })。
//       合言葉で WebSocket (GET /rooms/<code>/ws) に接続すると、マッチング画面 (lobby) に入る。最初に入った人がホスト。
//       ホストは CPU の席を足し引きでき、START で対局を始める (2〜5 人)。人間が 5 人そろうと 10 秒後に自動で始まる。
//       終局後は REPLAY で同じ部屋のマッチング画面に戻り、ホストがまた START する。
//       接続が切れても席は残るので、joined で受け取ったトークンを付けて (?token=…) 接続し直すと続きから遊べる。
//       持ち時間 (server/src/config.js の TIME_CONTROL) はサーバーが数え、切れたらサーバーが自動で打つ。
//       CPU の手は、ホストの端末 (ホストが切れていれば、つながっている別の人の端末) が計算して送る。
//
// 席: 席の順がマーク (X, O, Δ, #, &) の順。マッチング画面で人が抜けると後ろの席が詰まる。対局のたびに順番が 1 つずれる (先手が変わる)。
//
// サーバー → クライアント
//   { type: 'joined', token }                 席に着いた (token: この席に戻るための合い札)。続けて room が届く
//   { type: 'room', size, you, seats, startsIn }
//                                             マッチング画面の状態。you: 自分の席の番号。startsIn: 自動開始までの時間 (ms。予定が無ければ null)
//                                             seats: [{ cpu: true, level } | { cpu: false, host, connected, inLobby }]
//                                             (inLobby: false は、まだ前の対局の結果を見ている)
//   { type: 'start', you, size, seats, clock, driver }
//                                             対局開始。seats: [{ cpu, level, left, connected }]、driver: この端末が CPU の手を計算する
//   { type: 'resume', over, you, size, seats, moves, clock, driver }
//                                             席に戻った (over: false は対局中、true は終局後の結果画面)
//   { type: 'moved', ply, mark, r, c, auto, clock }
//                                             手が打たれた (ply: その手で何手目か。自分の手も届く)。
//                                             auto: false | 'timeout' (時間切れ) | 'left' (退出した席) | 'cpu' (CPU の手が届かなかった)
//   { type: 'seats', seats, driver }          対局中に席の状態が変わった (切断・復帰・退出)
//   { type: 'clock', clock }                  手番の時間を数え始めた
//   { type: 'left' }                          2 人の対局で相手が退出した (対局は中断し、部屋は閉じる)
//   { type: 'error', code }                   ERRORS のどれか。入室の失敗と、部屋の期限切れ (expired) は、この後サーバーが接続を閉じる
//   clock: { baseMs, extra: { マーク: 追加の残り }, turn: 手番のマーク, startsIn: 数え始めるまでの時間 (負なら経過) }。対局中でなければ null
// クライアント → サーバー
//   { type: 'cpu', op: 'add', level } / { op: 'remove', index } / { op: 'level', index, level }   ホストが CPU の席を変える
//   { type: 'start' }                         ホストが START を押した
//   { type: 'return' }                        終局後に REPLAY を押した (マッチング画面に戻る)
//   { type: 'move', r, c }                    自分の手
//   { type: 'cpuMove', ply, r, c }            CPU の手 (driver の端末だけ)。ply: これまでに打たれた手の数
//   { type: 'ready', ply }                    自分の手番の画面の準備ができた (演出が終わった)。ここから時間を数える
//   { type: 'leave' }                         退出する (MENU)。これを送らずに切れた場合は、席が残る
//   'ping' (JSON ではない文字列)              生存確認。サーバーは 'pong' を返す

export const PING = 'ping';
export const PONG = 'pong';
export const CLOSE_REPLACED = 4002; // 同じ席に別の接続が来たので閉じた (WebSocket の close のコード)

// 合言葉の文字: 見間違えやすい文字と、口頭で混同しやすい文字を除いた英大文字と数字
//   除外: 0 O 1 I L (見た目が似ている) / M N (口頭で紛らわしい) / Q 9 (口頭で紛らわしい)
export const CODE_CHARS = 'ABCDEFGHJKPRSTUVWXYZ2345678';
export const CODE_LENGTH = 4;

// オンライン対局の盤面サイズの範囲 (メニューのスライダーと同じ)
export const ONLINE_SIZE_MIN = 5;
export const ONLINE_SIZE_MAX = 9;

export const MAX_PLAYERS = 5; // rules.js の MARKS の数

export const ERRORS = Object.freeze({
    notFound: 'not-found',  // その合言葉の部屋が無い
    full: 'full',           // 満員 (CPU の席も数える)
    playing: 'playing',     // 対局中の部屋には入れない
    closed: 'closed',       // 閉じた部屋
    notYourTurn: 'not-your-turn',
    invalidMove: 'invalid-move',
    badMessage: 'bad-message',
    rateLimited: 'rate-limited', // 同じ IP からの部屋の作成・入室が多すぎる (しばらく待てばよい)
    expired: 'expired',          // 長い間操作がなく、部屋が消された (接続していた人にも届く)
});

// CPU のレベルの番号 (ai.js): 2 人戦は 1〜6、3 人以上は 21〜25。どれを使うかは端末の側が人数に合わせて直す (settings.js の effectiveLevel)
export function isCpuLevel(level) {
    return Number.isInteger(level) && ((level >= 1 && level <= 6) || (level >= 21 && level <= 25));
}

// START できない理由 (できるなら null)。seats: room メッセージの seats
//   'alone'   2 人に足りない (切れている人は数えない。START すると席から外れる)
//   'waiting' まだ結果画面にいる人がいる
//   'even'    偶数の盤面の CPU との 2 人戦 (後手必勝になるので、ホーム画面と同じく打てない)
export function startBlocker(size, seats) {
    const playing = seats.filter(s => s.cpu || s.connected);
    if (playing.length < 2) return 'alone';
    if (playing.some(s => !s.cpu && !s.inLobby)) return 'waiting';
    if (playing.length === 2 && playing.some(s => s.cpu) && size % 2 === 0) return 'even';
    return null;
}

// 入力された合言葉を正規化する (前後の空白・小文字を許す)。形式が合わなければ null
export function normalizeCode(input) {
    if (typeof input !== 'string') return null;
    const code = input.trim().toUpperCase();
    if (code.length !== CODE_LENGTH) return null;
    for (const ch of code) if (!CODE_CHARS.includes(ch)) return null;
    return code;
}

// randomBytes(n): 0〜255 の数を n 個返す関数 (crypto.getRandomValues で埋めた Uint8Array など)
export function generateCode(randomBytes) {
    // 256 は CODE_CHARS.length の倍数ではないので、偏らないよう端数のバイトは捨てる
    const limit = 256 - (256 % CODE_CHARS.length);
    let code = '';
    while (code.length < CODE_LENGTH) {
        for (const b of randomBytes(CODE_LENGTH * 2)) {
            if (b < limit && code.length < CODE_LENGTH) code += CODE_CHARS[b % CODE_CHARS.length];
        }
    }
    return code;
}

export function isOnlineSize(size) {
    return Number.isInteger(size) && size >= ONLINE_SIZE_MIN && size <= ONLINE_SIZE_MAX;
}
