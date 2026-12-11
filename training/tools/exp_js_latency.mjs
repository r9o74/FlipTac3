// 実験: ブラウザ側 Lv4 (js/lv4.js の MCTS + ONNX) の 1 手あたりの思考時間を盤面サイズごとに測る。
// Node で計測する (ブラウザの代わり)。onnxruntime の 2 つの実装で測る:
//   web  : onnxruntime-web の wasm (ブラウザで使っているもの。1 スレッド)
//   node : onnxruntime-node のネイティブ実行 (1 スレッド)。参考値
// モデルは models/lv4_5x5.onnx (5×5 で学習。入力の盤面サイズは可変なので、重みと計算量はサイズによらず同じ構造)。
// 局面は両者ランダムに打った対局から、序盤〜終盤まで広く取る。
//
// 使い方 (onnxruntime-web / onnxruntime-node を入れたディレクトリを ORT_DIR で渡す):
//   ORT_DIR=/path/to/node_project node training/tools/exp_js_latency.mjs [--positions 24] [--sims 128]
// 出力: experiments/js_latency.json
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import { scanMoves, applyToPos, search, makeEvaluator } from '../../js/lv4.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MODEL = path.join(ROOT, 'models/lv4_5x5.onnx');
const OUT = path.join(ROOT, 'experiments/js_latency.json');

const args = process.argv.slice(2);
const opt = (name, def) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? Number(args[i + 1]) : def;
};
const N_POS = opt('positions', 24);
const SIMS = opt('sims', 128);
const SIZES = [5, 7, 9, 11, 13, 15];

if (!process.env.ORT_DIR) throw new Error('ORT_DIR (onnxruntime-web と onnxruntime-node を入れたディレクトリ) を指定してください');
const req = createRequire(path.join(process.env.ORT_DIR, 'package.json'));

// 決まった乱数 (mulberry32)
function rng(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

// ランダム対局から局面を集める (終局していない局面だけ)
function positions(size, n, seed) {
    const rand = rng(seed);
    const out = [];
    const buf = new Int16Array(4 * size * size);
    while (out.length < n) {
        let pos = { size, cells: new Int8Array(size * size), head: [-1, -1], turn: 0, winner: -1 };
        const game = [];
        while (pos.winner < 0) {
            game.push(pos);
            const k = scanMoves(pos, pos.turn, buf);
            pos = applyToPos(pos, buf[Math.floor(rand() * k)]);
        }
        // 1 局から序盤・中盤・終盤を 1 つずつ
        for (const f of [0.15, 0.5, 0.85]) if (out.length < n) out.push(game[Math.floor(f * (game.length - 1))]);
    }
    return out;
}

const median = xs => {
    const s = [...xs].sort((a, b) => a - b);
    return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

async function bench(label, ort, sessionOptions) {
    const session = await ort.InferenceSession.create(new Uint8Array(readFileSync(MODEL)), sessionOptions);
    const evaluate = makeEvaluator(session, ort);
    const rows = [];
    for (const size of SIZES) {
        const ps = positions(size, N_POS, size);
        for (let i = 0; i < 2; i++) await search(ps[i], evaluate, { sims: 16 }); // 準備運転
        // NN 1 回の時間
        const evalMs = [];
        for (const p of ps) {
            const t = performance.now();
            await evaluate(p);
            evalMs.push(performance.now() - t);
        }
        // 1 手 (MCTS SIMS 回) の時間
        const moveMs = [];
        for (const p of ps) {
            const t = performance.now();
            await search(p, evaluate, { sims: SIMS });
            moveMs.push(performance.now() - t);
        }
        const row = {
            size, positions: ps.length, eval_ms_median: median(evalMs), move_ms_median: median(moveMs),
            move_ms_max: Math.max(...moveMs), move_ms_min: Math.min(...moveMs),
        };
        rows.push(row);
        console.log(`${label} ${size}x${size}: NN ${row.eval_ms_median.toFixed(2)} ms, move ${row.move_ms_median.toFixed(0)} ms `
            + `(${row.move_ms_min.toFixed(0)}–${row.move_ms_max.toFixed(0)})`);
    }
    return rows;
}

const web = req('onnxruntime-web');
web.env.wasm.numThreads = 1;
const node = req('onnxruntime-node');
const result = {
    sims: SIMS, positions_per_size: N_POS, node: process.version, cpu: os.cpus()[0].model,
    ort_web: web.env.versions?.web ?? null, ort_node: node.env?.versions?.node ?? null,
    backends: {
        web_wasm_1thread: await bench('web(wasm)', web, { executionProviders: ['wasm'] }),
        node_cpu_1thread: await bench('node(cpu)', node, { intraOpNumThreads: 1, interOpNumThreads: 1 }),
    },
};
mkdirSync(path.dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(result, null, 1));
console.log('wrote', OUT);
