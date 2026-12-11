// js/rules.js で乱数対局を行い、エンジン一致テスト用のベクトルを書き出す。
// 使い方: node tools/gen_vectors.mjs  (training/ で実行)
// 出力: tests/data/rules_vectors.json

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

// サイズごとの対局数。5×5 を厚く、学習で使わない大きいサイズは薄く。
const GAMES = { 3: 60, 4: 60, 5: 300, 6: 60, 7: 60, 8: 40, 9: 30, 10: 30 };
for (let n = 11; n <= 16; n++) GAMES[n] = 10;

const rand = mulberry32(20261026);
const flat = (size, moves) => moves.map(([r, c]) => r * size + c);
const games = [];

for (const [sizeStr, count] of Object.entries(GAMES)) {
    const size = Number(sizeStr);
    for (let g = 0; g < count; g++) {
        let state = createState(size, 2);
        // plies[i]: 着手前の局面での X / O の合法手、着手、着手後の手番・勝者
        const plies = [];
        while (state.status === 'playing') {
            const legalX = getValidMoves(state, 'X');
            const legalO = getValidMoves(state, 'O');
            const own = currentMark(state) === 'X' ? legalX : legalO;
            const [r, c] = own[Math.floor(rand() * own.length)];
            state = applyMove(state, r, c);
            plies.push({
                legal: [flat(size, legalX), flat(size, legalO)],
                move: r * size + c,
                turn: state.turn,
                winner: state.winner === null ? -1 : state.marks.indexOf(state.winner),
            });
        }
        games.push({ size, plies });
    }
}

mkdirSync(new URL('../tests/data/', import.meta.url), { recursive: true });
const out = new URL('../tests/data/rules_vectors.json', import.meta.url);
writeFileSync(out, JSON.stringify({ seed: 20261026, games }));
console.log(`${games.length} games, ${games.reduce((a, g) => a + g.plies.length, 0)} plies -> ${out.pathname}`);
