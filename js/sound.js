// 効果音 (Web Audio API)。毎回新しい SourceNode を作るため、複数同時再生ができる。
// 読み込み失敗・未対応環境では何もせず無音で動作する。

const FILES = {
    button: 'audio/push_button.mp3',
    start: 'audio/start_game.mp3',
    mark: 'audio/mark.mp3',
    win: 'audio/win.mp3',
};

let ctx = null;
let loading = null;
let enabled = true;
const buffers = {};

async function loadBuffers() {
    await Promise.all(Object.entries(FILES).map(async ([name, url]) => {
        try {
            const res = await fetch(url);
            if (!res.ok) throw new Error(`${res.status} ${url}`);
            buffers[name] = await ctx.decodeAudioData(await res.arrayBuffer());
        } catch (err) {
            console.warn('[sound] failed to load', url, err);
        }
    }));
}

// 最初のユーザー操作の中で呼ぶ (自動再生制限のため)
export function unlock() {
    try {
        if (!ctx) {
            const AC = window.AudioContext || window.webkitAudioContext;
            if (!AC) return;
            ctx = new AC();
        }
        if (ctx.state === 'suspended') ctx.resume();
        if (!loading) loading = loadBuffers();
    } catch (err) {
        console.warn('[sound] unavailable', err);
    }
}

export function setEnabled(value) {
    enabled = value;
}

export function play(name) {
    if (!enabled || !ctx) return;
    const buffer = buffers[name];
    if (!buffer) return;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    source.start();
}
