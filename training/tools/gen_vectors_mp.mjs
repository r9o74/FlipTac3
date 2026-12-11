// js/rules.js で 2〜5 人の乱数対局を行い、多人数エンジン (fliptac/engine_mp.py) の一致テスト用ベクトルを書き出す。
// 使い方: node tools/gen_vectors_mp.mjs  (training/ で実行)
// 出力: tests/data/rules_mp_vectors.json

import { writeFileSync, mkdirSync } from 'node:fs';
import { createState, getValidMoves, applyMove, currentMark } from '../../js/rules.js';

// 再現性のための固定シード PRNG (mulberry32)
function mulberry32(seed) {
    return () => {
        seed = (seed + 0x6D2B79F5) | 0;
        let t = seed;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

// [サイズ, 人数] ごとの対局数。学習で使う 5〜9 の 3〜5 人を厚く。
const PLAN = [];
for (let size = 3; size <= 15; size++) {
    for (let players = 2; players <= 5; players++) {
        let games = size <= 4 ? 30 : size <= 9 ? 40 : 4;
        if (players === 2) games = Math.ceil(games / 4);
        PLAN.push([size, players, games]);
    }
}

const SEED = 20261211;
const rand = mulberry32(SEED);
const flat = (size, moves) => moves.map(([r, c]) => r * size + c);
const games = [];

for (const [size, players, count] of PLAN) {
    for (let g = 0; g < count; g++) {
        let state = createState(size, players);
        // plies[i]: 着手前の局面での全員の合法手 (脱落者を含む)、着手、着手後の手番・脱落者 (席番号、脱落順)・勝者
        const plies = [];
        while (state.status === 'playing') {
            const legal = state.marks.map(m => flat(size, getValidMoves(state, m)));
            const own = getValidMoves(state, currentMark(state));
            const [r, c] = own[Math.floor(rand() * own.length)];
            state = applyMove(state, r, c);
            plies.push({
                legal,
                move: r * size + c,
                turn: state.turn,
                eliminated: state.eliminated.map(m => state.marks.indexOf(m)),
                winner: state.winner === null ? -1 : state.marks.indexOf(state.winner),
            });
        }
        games.push({ size, players, plies });
    }
}

mkdirSync(new URL('../tests/data/', import.meta.url), { recursive: true });
const out = new URL('../tests/data/rules_mp_vectors.json', import.meta.url);
writeFileSync(out, JSON.stringify({ seed: SEED, games }));
console.log(`${games.length} games, ${games.reduce((a, g) => a + g.plies.length, 0)} plies -> ${out.pathname}`);
