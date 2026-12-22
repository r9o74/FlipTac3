import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createState, applyMove, getValidMoves, currentMark } from '../js/rules.js';
import {
    NUM_PLANES, MAX_PLAYERS, newMpPos, mpPosFromState, scanMoves, applyToPos, encode, search,
    terminalUtility, utilitiesFromOutputs, seatWinProbs,
} from '../js/lv4-mp.js';

// training/tools/gen_lv4_mp_vectors.py が作る (Python の engine_mp / features_mp / mcts_mp の出力)
const vectors = JSON.parse(readFileSync(new URL('./data/lv4_mp_vectors.json', import.meta.url)));

// 探索用の局面 (学習側と同じ旧ルール: 手番が回ってきたら脱落) を、終局まで乱数で進める
function playOut(pos, rand) {
    const buf = new Int16Array(4 * pos.size);
    while (pos.winner < 0) {
        const n = scanMoves(pos, pos.turn, buf);
        pos = applyToPos(pos, buf[Math.floor(rand() * n)]);
    }
    return pos;
}

// rules.js は詰んだ人をその場で脱落させる。探索用の局面は旧ルールのままなので、
// 「旧ルールでもすでに脱落 + state.deferred = rules.js の脱落者」で、勝者は同じになる
test('MpPos: 合法手・脱落・勝者が rules.js と一致する (2〜5 人の乱数対局)', () => {
    let seed = 777;
    const rand = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
    for (const size of [5, 6, 7, 9]) {
        for (let players = 2; players <= MAX_PLAYERS; players++) {
            for (let game = 0; game < 12; game++) {
                let state = createState(size, players);
                let pos = newMpPos(size, players);
                while (state.status === 'playing') {
                    assert.equal(pos.turn, state.turn);
                    const buf = new Int16Array(4 * size);
                    // 全員の合法手 (手番でない人・脱落した人も含む) が一致する
                    state.marks.forEach((m, p) => {
                        const expected = getValidMoves(state, m).map(([r, c]) => r * size + c).sort((a, b) => a - b);
                        const n = scanMoves(pos, p, buf);
                        assert.deepEqual(Array.from(buf.subarray(0, n)).sort((a, b) => a - b), expected);
                    });
                    // 状態から作り直した局面も、手で進めた局面と同じ (脱落の順序番号を除く)
                    const rebuilt = mpPosFromState(state);
                    assert.deepEqual(rebuilt.cells, pos.cells);
                    assert.deepEqual(rebuilt.head, pos.head);
                    assert.deepEqual(rebuilt.elim.map(e => e >= 0), pos.elim.map(e => e >= 0));

                    const moves = getValidMoves(state, currentMark(state));
                    const [r, c] = moves[Math.floor(rand() * moves.length)];
                    state = applyMove(state, r, c);
                    pos = applyToPos(pos, r * size + c);
                    const posOut = [...pos.elim.keys()].filter(p => pos.elim[p] >= 0);
                    for (const p of posOut) assert.ok(state.eliminated.includes(state.marks[p]));
                    if (state.status === 'finished') {
                        // 旧ルールではまだ続くことがある (勝負が決まった後の手)。最後まで進めても勝者は同じ
                        if (pos.winner < 0) pos = playOut(pos, rand);
                        assert.equal(pos.winner, state.marks.indexOf(state.winner));
                    } else {
                        assert.equal(pos.winner, -1);
                        assert.equal(pos.turn, state.turn);
                        assert.deepEqual(state.deferred.map(m => state.marks.indexOf(m)).sort(),
                            state.eliminated.map(m => state.marks.indexOf(m)).filter(p => !posOut.includes(p)).sort());
                    }
                }
            }
        }
    }
});

// Python の対局の着手を、rules.js 側で合法性を確認しながら再生し、探索用の局面も同じ手で進める
function replay(c) {
    let state = createState(c.size, c.players);
    let pos = newMpPos(c.size, c.players);
    for (const [r, col] of c.history) {
        assert.ok(getValidMoves(state, currentMark(state)).some(([a, b]) => a === r && b === col));
        state = applyMove(state, r, col);
        pos = applyToPos(pos, r * c.size + col);
    }
    return { state, pos };
}

test('encode: 学習側 (features_mp.py) と同じ入力平面', () => {
    for (const c of vectors.cases) {
        const { pos } = replay(c);
        assert.equal(pos.turn, c.turn);
        const got = encode(pos);
        assert.equal(got.length, NUM_PLANES * c.size * c.size);
        assert.deepEqual(Array.from(got), c.planes);
    }
});

// 学習側 (mcts_mp.py) と同じ疑似ネットワーク。相対席 r の効用 = min(その席の合法手数 / 16, 1)
const stub = async (pos) => {
    const { size, np } = pos;
    const area = size * size;
    const planes = encode(pos);
    const logits = new Float32Array(area);
    for (let i = 0; i < area; i++) logits[i] = ((i * 7) % 13) / 4;
    const utils = new Array(np).fill(0);
    for (let r = 0; r < np; r++) {
        const plane = r === 0 ? 4 : 10 + 5 * (r - 1) + 2;
        let n = 0;
        for (let i = 0; i < area; i++) n += planes[plane * area + i];
        utils[r] = Math.min(n / 16, 1);
    }
    return { logits, utils };
};

test('MCTS (maxⁿ): 学習側と訪問回数が一致する', async () => {
    for (const c of vectors.cases) {
        const { pos } = replay(c);
        const res = await search(pos, stub, { sims: vectors.sims, lam: vectors.lam });
        assert.deepEqual(res.moves.map(m => [Math.floor(m / c.size), m % c.size]), c.moves);
        assert.deepEqual(res.visits, c.visits);
    }
});

test('MCTS: 状態から作った局面でも (脱落順の近似を除き) 同じ探索ができる', async () => {
    // mpPosFromState の局面で、一手で勝てる手を見つけられること
    let seed = 99;
    const rand = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
    let found = 0;
    for (let game = 0; game < 200 && found < 5; game++) {
        let state = createState(5, 3);
        while (state.status === 'playing') {
            const mark = currentMark(state);
            const moves = getValidMoves(state, mark);
            const wins = moves.filter(([r, c]) => applyMove(state, r, c).winner === mark);
            if (wins.length > 0 && wins.length < moves.length) {
                const uniform = async (pos) => ({ logits: new Float32Array(25), utils: new Array(pos.np).fill(0.5) });
                const res = await search(mpPosFromState(state), uniform, { sims: 64 });
                const best = res.moves[res.visits.indexOf(Math.max(...res.visits))];
                assert.ok(wins.some(([r, c]) => r * 5 + c === best), '一手で勝てる手を選ぶ');
                found++;
                break;
            }
            const [r, c] = moves[Math.floor(rand() * moves.length)];
            state = applyMove(state, r, c);
        }
    }
    assert.ok(found >= 3);
});

test('terminalUtility: 勝者 1 + λ × 順位スコア (同時に脱落した人は同順位)', () => {
    // 5 人: 席 1 → 席 3 が同時に脱落、席 2 が最後に脱落、席 0 は生存して勝者、席 4 が最初に脱落
    const pos = { np: 5, elim: Int16Array.from([-1, 9, 12, 9, 3]), winner: 0 };
    const u = terminalUtility(pos, 0.1);
    // 順位スコア: 席 4 → 0、席 1・3 → (1 + 0.5) / 4、席 2 → 3 / 4、席 0 → 4 / 4
    assert.ok(Math.abs(u[4] - 0) < 1e-12);
    assert.ok(Math.abs(u[1] - 0.1 * 1.5 / 4) < 1e-12);
    assert.ok(Math.abs(u[3] - u[1]) < 1e-12);
    assert.ok(Math.abs(u[2] - 0.1 * 3 / 4) < 1e-12);
    assert.ok(Math.abs(u[0] - 1.1) < 1e-12);
});

test('utilitiesFromOutputs: 生存中の席だけで softmax する', () => {
    // 席 (手番から見て) 0・1・2 の 3 人。相対席 1 は脱落済み
    const pos = { np: 3, turn: 0, elim: Int16Array.from([-1, 5, -1]) };
    const u = utilitiesFromOutputs(pos, [0, 100, 0, 0, 0], [0, 0, 0, 0, 0], 0);
    assert.ok(Math.abs(u[0] - 0.5) < 1e-12 && Math.abs(u[2] - 0.5) < 1e-12);
    assert.equal(u[1], 0);
    // 手番が席 2 のとき、相対席 1 は絶対席 0 (生存中)
    const pos2 = { np: 3, turn: 2, elim: Int16Array.from([-1, 5, -1]) };
    const v = utilitiesFromOutputs(pos2, [0, 0, 0, 0, 0], [0.5, 0.5, 0.5, 0, 0], 0.1);
    assert.ok(Math.abs(v[0] - (0.5 + 0.05)) < 1e-12);
    assert.ok(Math.abs(v[1] - (0.5 + 0.05)) < 1e-12); // 絶対席 0
    assert.ok(Math.abs(v[2] - 0.05) < 1e-12);         // 絶対席 1 は脱落済み
});

test('seatWinProbs: 絶対席の順に返し、脱落した席と置けるマスが無い席は 0', () => {
    // 5×5、3 人。席 1 は左上の角に閉じ込められている (脱落の記録はまだ無い = rules.js の deferred と同じ状態)
    const pos = newMpPos(5, 3);
    const put = (p, i) => { pos.cells[i] = p + 1; };
    put(1, 0);
    for (const i of [1, 2, 5, 6, 10]) put(0, i);
    put(1, 12); // ジャンプの着地先 (0,2)・(2,0) は埋まっている
    pos.head[0] = 10;
    pos.head[1] = 0;
    pos.turn = 2;
    // 相対席 0 (= 席 2) のロジットを ln 3 にする → 席 2 : 席 0 = 3 : 1
    const probs = seatWinProbs(pos, [Math.log(3), 0, 100, 0, 0]);
    assert.ok(Math.abs(probs[0] - 0.25) < 1e-12);
    assert.equal(probs[1], 0);
    assert.ok(Math.abs(probs[2] - 0.75) < 1e-12);
    // 脱落した席も 0
    pos.elim[0] = 3;
    assert.deepEqual(seatWinProbs(pos, [0, 0, 0, 0, 0]), [0, 0, 1]);
});

test('seatWinProbs: 較正の温度で割り、手番の席にだけ moverBias を足す', () => {
    const pos = newMpPos(5, 3);
    pos.turn = 1;
    // ロジットはすべて 0。手番 (席 1) に -T ln 2 を足すと、席 1 : 他 = 1 : 2
    const probs = seatWinProbs(pos, [0, 0, 0, 0, 0], { temperature: 2, moverBias: -2 * Math.log(2) });
    assert.ok([0.4, 0.2, 0.4].every((v, i) => Math.abs(probs[i] - v) < 1e-12), String(probs));
});
