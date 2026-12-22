// レート制限の対象を決める (純粋関数)

// IP アドレスを、回数を数える単位の文字列にする。
// IPv4 はそのまま。IPv6 は、先頭 64 ビット (4 ブロック) が同じなら同じ利用者とみなす
// (1 つの契約で /64 の中の膨大なアドレスを使い分けられるので、アドレスごとに数えると制限が効かない)。
// IPv4 を IPv6 の形にしたもの (::ffff:1.2.3.4) は IPv4 として扱う。分からなければ 'unknown'
export function ipKey(ip) {
    if (typeof ip !== 'string' || ip.trim() === '') return 'unknown';
    const v = ip.trim().toLowerCase().split('%')[0];
    if (!v.includes(':')) return v;
    const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return mapped[1];

    const halves = v.split('::');
    if (halves.length > 2) return v;
    const head = halves[0] === '' ? [] : halves[0].split(':');
    const tail = halves.length === 1 || halves[1] === '' ? [] : halves[1].split(':');
    const groups = halves.length === 1
        ? head
        : [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail];
    if (groups.length !== 8) return v; // 想定外の形は、そのままの文字列で数える
    return `${groups.slice(0, 4).map(g => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

// 制限の種類 (config.js の RATE_LIMITS のキー) と IP から、制限用の Durable Object の名前を作る
export function limiterName(kind, ip) {
    return `${kind}:${ipKey(ip)}`;
}
