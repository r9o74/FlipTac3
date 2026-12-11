// js/ai.js の Lv1 / Lv2 の判断を書き出す (Python 移植版の一致テスト用)。
// 使い方: node tools/gen_ai_vectors.mjs  (training/ で実行)
// 出力: tests/data/ai_vectors.json

import { writeFileSync, mkdirSync } from 'node:fs';
import { createState, getValidMoves, applyMove, currentMark } from '../../js/rules.js';
import { chooseMove } from '../../js/ai.js';

function mulberry32(seed) {
    return () => {
        seed = (seed + 0x6D2B79F5) | 0;
        let t = seed;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const SEED = 20261027;
const rand = mulberry32(SEED);
const games = [];

for (let size = 3; size <= 10; size++) {
    for (let g = 0; g < (size === 5 ? 120 : 30); g++) {
        let state = createState(size, 2);
        const moves = [];
        // decisions[i]: moves[0..i) を打った局面で、手番のマークに対する Lv1 / Lv2 の手
        const decisions = [];
        while (state.status === 'playing') {
            const mark = currentMark(state);
            if (state.lastMove[mark] !== null) {
                const lv1 = await chooseMove(state, mark, 1);
                const lv2 = await chooseMove(state, mark, 2);
                decisions.push({ ply: moves.length, lv1: lv1[0] * size + lv1[1], lv2: lv2[0] * size + lv2[1] });
            }
            const legal = getValidMoves(state, mark);
            const [r, c] = legal[Math.floor(rand() * legal.length)];
            moves.push(r * size + c);
            state = applyMove(state, r, c);
        }
        games.push({ size, moves, decisions });
    }
}

mkdirSync(new URL('../tests/data/', import.meta.url), { recursive: true });
const out = new URL('../tests/data/ai_vectors.json', import.meta.url);
writeFileSync(out, JSON.stringify({ seed: SEED, games }));
console.log(`${games.length} games, ${games.reduce((a, g) => a + g.decisions.length, 0)} decisions -> ${out.pathname}`);
