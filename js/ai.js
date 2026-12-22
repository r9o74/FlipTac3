// CPU ロジック。内部のレベル番号とメニューのボタン (左から):
//   1, 2, 3 → 「1」「2」「3」 / 6 → 「4」(Lv4: NEW AI のモデルの方策のみ) / 4 → 「NEW AI」 / 5 → 「αβ」
// コード中の lv4 / LV4_ という名前は、歴史的な理由で NEW AI (レベル 4) を指す。メニューの Lv4 は POLICY_LV4_。
// 状態は書き換えず、先読みは placeMark で得た新しい状態に対して行う。

import { getValidMoves, getPerimeterCells, countValidMoves, placeMark, currentMark } from './rules.js';
import { posFromState, search, selectionProbs, sampleIndex, makeEvaluator, SELECT_MODES } from './lv4.js';
import * as mp from './lv4-mp.js';
import { AlphaBeta } from './alphabeta.js';
import { ANALYSIS_BUDGET, shownMoverProb, paramsFor, mpCalibration, boundProbs } from './winrate.js';
import { CPU } from './gameConfig.js';

const MODEL_PATHS = {
    5: 'models/fliptac_model_5x5.onnx',
    7: 'models/fliptac_model_7x7.onnx',
};
const sessions = { 5: null, 7: null };

export function hasModel(size) {
    return size in MODEL_PATHS;
}

export async function loadModel(size) {
    if (!hasModel(size)) throw new Error(`No AI model for ${size}x${size}`);
    if (sessions[size]) return;
    if (typeof ort === 'undefined') throw new Error('onnxruntime-web (ort) is not loaded');
    // URL を ort に直接渡すと 404 で応答が止まることがあるため、自前で取得して検証する
    const res = await fetch(MODEL_PATHS[size]);
    if (!res.ok) throw new Error(`${res.status} ${MODEL_PATHS[size]}`);
    sessions[size] = await ort.InferenceSession.create(new Uint8Array(await res.arrayBuffer()));
}

// Lv4 (NEW AI): 盤面サイズごとに学習したモデル (training/ で学習し tools/export_onnx.py で書き出したもの)。
// ネットワークの構造は共通 (入力の盤面サイズは可変)。学習済みのサイズだけ選べる。
//   5×5: training/runs/5x5_b/model_0060.pt
//   7×7: training/runs/7x7_a/model_0130.pt (5×5 のモデルから始めて学習)
//   9×9: training/runs/9x9_a/model_0060.pt (7×7 のモデルから始めて学習)
const LV4_MODEL_PATHS = {
    5: 'models/lv4_5x5.onnx',
    7: 'models/lv4_7x7.onnx',
    9: 'models/lv4_9x9.onnx',
};
export const LV4_SIZES = Object.keys(LV4_MODEL_PATHS).map(Number).sort((a, b) => a - b);
// 強さの調整 (調整用パネル js/debug-panel.js から書き換える)。既定値と各項目の意味は gameConfig.js の CPU.newAi
//   mode は lv4.js の selectionProbs の手の選び方
export const LV4_DEFAULTS = CPU.newAi;
export const LV4_OPTIONS = { ...LV4_DEFAULTS };
export { SELECT_MODES };
// Lv4 が手を選ぶたびに呼ばれる (調整用パネルの表示用)
let lv4Listener = null;
export function onLv4Decision(fn) {
    lv4Listener = fn;
}
const lv4Evaluators = {}; // 盤面サイズ → 評価関数 (読み込み済みのもの)

export function hasLv4(size) {
    return LV4_SIZES.includes(size);
}

export async function loadLv4(size) {
    if (!hasLv4(size)) throw new Error(`No Lv4 model for ${size}x${size}`);
    if (lv4Evaluators[size]) return;
    if (typeof ort === 'undefined') throw new Error('onnxruntime-web (ort) is not loaded');
    const path = LV4_MODEL_PATHS[size];
    const res = await fetch(path);
    if (!res.ok) throw new Error(`${res.status} ${path}`);
    const session = await ort.InferenceSession.create(new Uint8Array(await res.arrayBuffer()));
    lv4Evaluators[size] = makeEvaluator(session, ort);
}

// メニューの Lv4 (レベル 6): NEW AI のモデルを gameConfig.js の CPU.lv4 の設定 (盤面サイズごとの温度) で使う
export const POLICY_LV4_LEVEL = 6;
export const POLICY_LV4_SIZES = LV4_SIZES.filter(size => size in CPU.lv4.temperature);

export function policyLv4Options(size) {
    const { mode, randomMoveProb, temperature } = CPU.lv4;
    return { mode, sims: 0, temperature: temperature[size], randomMoveProb };
}

// 多人数 (3〜5 人) の NEW AI (レベル 21〜25 = MP_LEVEL_BASE + メニューの Lv.1〜5): 盤面サイズごとに 1 モデル (人数は混ぜて学習)。
// 強さは gameConfig.js の CPU.mp。設計は training/MULTIPLAYER.md。モデルが完成したサイズからここに足す。
//   (学習済みのチェックポイントは training/runs/ の mp5_b・mp6_a・mp7_a・mp8_a・mp9_a。書き出しは tools/export_onnx_mp.py)
//   5×5: mp5_b/model_0140.pt  6×6: mp6_a/model_0030.pt  7×7: mp7_a/model_0070.pt
//   8×8: mp8_a/model_0010.pt  9×9: mp9_a/model_0020.pt
const MP_MODEL_PATHS = {
    5: 'models/mp_5x5.onnx',
    6: 'models/mp_6x6.onnx',
    7: 'models/mp_7x7.onnx',
    8: 'models/mp_8x8.onnx',
    9: 'models/mp_9x9.onnx',
};
export const MP_SIZES = Object.keys(MP_MODEL_PATHS).map(Number).sort((a, b) => a - b);
export const MP_LEVEL_BASE = 20;
export const MP_LEVELS = Object.keys(CPU.mp).map(n => MP_LEVEL_BASE + Number(n));
const mpEvaluators = {}; // 盤面サイズ → 評価関数 (読み込み済みのもの)

export function hasMp(size) {
    return MP_SIZES.includes(size);
}

export function isMpLevel(level) {
    return MP_LEVELS.includes(level);
}

const mpLoading = {}; // 盤面サイズ → 読み込み中の Promise (CPU の準備と形勢の解析が重なっても 1 回だけ読む)

export async function loadMp(size) {
    if (!hasMp(size)) throw new Error(`No multiplayer model for ${size}x${size}`);
    if (mpEvaluators[size]) return;
    mpLoading[size] ??= createMpEvaluator(size).finally(() => { delete mpLoading[size]; });
    await mpLoading[size];
}

async function createMpEvaluator(size) {
    if (typeof ort === 'undefined') throw new Error('onnxruntime-web (ort) is not loaded');
    const path = MP_MODEL_PATHS[size];
    const res = await fetch(path);
    if (!res.ok) throw new Error(`${res.status} ${path}`);
    const session = await ort.InferenceSession.create(new Uint8Array(await res.arrayBuffer()));
    mpEvaluators[size] = oneAtATime(mp.makeEvaluator(session, ort));
}

// CPU の探索と形勢の解析は同じセッションを使う。onnxruntime-web はセッションの同時実行を保証しないので、順番に流す
function oneAtATime(evaluate) {
    let tail = Promise.resolve();
    return (pos) => {
        const result = tail.then(() => evaluate(pos));
        tail = result.catch(() => { });
        return result;
    };
}

// 3 人以上の対戦の形勢: 対局中の局面について、多人数のネットの勝率出力 (探索なし) を較正・仕上げして、各マークの推定勝率を出す。
// 多人数の CPU がいない対局ではモデルが未読み込みなので、ここで読み込む。戻り値: { マーク: 勝率 } (合計 1)
// 推論は画面のスレッドで動くので、候補手や分析でまとめて頼まれても固まらないように、1 局面ごとに画面に処理を返す
let mpAnalysisTail = Promise.resolve();
export function analyzeMpPosition(state) {
    const result = mpAnalysisTail.then(() => new Promise(resolve => setTimeout(resolve, 0))).then(() => evaluateMpPosition(state));
    mpAnalysisTail = result.catch(() => { });
    return result;
}

async function evaluateMpPosition(state) {
    if (state.marks.length < 3 || state.status !== 'playing') throw new Error('analyzeMpPosition: 3 人以上の対局中の局面のみ');
    await loadMp(state.size);
    const pos = mp.mpPosFromState(state);
    const { win } = await mpEvaluators[state.size](pos);
    // 脱落していない人は、置けるマスが無くても決着までは下限を残す (boundProbs)
    const alive = state.marks.map(mark => !state.eliminated.includes(mark));
    const probs = boundProbs(mp.seatWinProbs(pos, win, mpCalibration(state.size)), alive);
    return Object.fromEntries(state.marks.map((mark, i) => [mark, probs[i]]));
}

// αβ (レベル 5): 反復深化 αβ 探索。1 手あたり timeLimitMs まで読む (5×5 は多くの局面で終局まで読み切る)
export const AB_LEVEL = 5;
export const AB_OPTIONS = { timeLimitMs: CPU.abTimeLimitMs };

// αβ 探索を行う Web Worker (js/alphabeta-worker.js) への窓口。Worker が使えない環境では画面のスレッドで実行する。
// CPU の手 (と調整用パネルの完全読み) 用と、形勢の解析用で別々の Worker を使い、並行して動かす。
class SearchWorker {
    constructor(name) {
        this.name = name;
        this.worker = null;
        this.failed = false;
        this.nextId = 0;
        this.pending = new Map();
        this.local = new Map(); // Worker が使えない環境用の探索器 (盤面サイズごと)
    }

    getWorker() {
        if (this.worker || this.failed) return this.worker;
        try {
            this.worker = new Worker(new URL('./alphabeta-worker.js', import.meta.url), { type: 'module' });
            this.worker.onmessage = (e) => {
                const pending = this.pending.get(e.data.id);
                if (!pending) return;
                this.pending.delete(e.data.id);
                if (e.data.error) pending.reject(new Error(e.data.error));
                else pending.resolve(e.data);
            };
            this.worker.onerror = (e) => {
                console.error(`${this.name} worker error:`, e.message);
                for (const p of this.pending.values()) p.reject(new Error(`${this.name} worker error`));
                this.pending.clear();
            };
        } catch (err) {
            console.warn(`Web Worker を使えないため ${this.name} を画面のスレッドで実行します:`, err);
            this.failed = true;
            this.worker = null;
        }
        return this.worker;
    }

    // msg を Worker に送る。Worker が使えなければ local(探索器) を実行する
    async request(size, msg, local) {
        const worker = this.getWorker();
        if (worker) {
            const id = ++this.nextId;
            return new Promise((resolve, reject) => {
                this.pending.set(id, { resolve, reject });
                worker.postMessage({ id, ...msg });
            });
        }
        if (!this.local.has(size)) this.local.set(size, new AlphaBeta(size));
        return local(this.local.get(size));
    }
}

const cpuSearch = new SearchWorker('αβ');
const analysisSearch = new SearchWorker('形勢解析');

async function abRequest(size, msg, local) {
    return cpuSearch.request(size, msg, local);
}

// 形勢の解析 (2 人対戦の形勢バー・形勢グラフ・分析): 対局中の 2 人対戦の局面について、手番のプレイヤーが勝つ確率を推定する。
// 解析用の Worker で、ノード数 ANALYSIS_BUDGET まで反復深化 αβ で読み、js/winrate.js で確率に変換する。
// newGame: 新しい対局の最初の局面 (置換表を空にする)
// 戻り値: { mark: 手番, moverWinProb, value, prev, depth, solved, nodes, ms, calibrated }
export async function analyzePosition(state, { newGame = false } = {}) {
    if (state.marks.length !== 2 || state.status !== 'playing') throw new Error('analyzePosition: 2 人対戦の対局中の局面のみ');
    const mark = currentMark(state);
    const pos = posFromState(state, mark);
    const budget = ANALYSIS_BUDGET;
    const t0 = performance.now();
    const a = await analysisSearch.request(state.size, { type: 'analyze', pos, budget, reset: newGame }, (ab) => {
        if (newGame) ab.clear();
        return ab.analyze(pos, budget);
    });
    return {
        mark, ...a, ms: performance.now() - t0,
        moverWinProb: shownMoverProb(a, pos),
        calibrated: paramsFor(state.size).calibrated,
    };
}

async function alphaBeta(state, mark) {
    const moves = getValidMoves(state, mark);
    if (moves.length === 0) return null;
    if (moves.length === 1) return moves[0];
    const pos = posFromState(state, mark);
    const { timeLimitMs } = AB_OPTIONS;
    const result = await abRequest(state.size, { pos, timeLimitMs }, ab => ab.choose(pos, timeLimitMs));
    console.debug(`αβ: depth ${result.depth}, value ${result.value}, ${result.nodes} nodes, ${Math.round(result.ms)} ms`);
    return [Math.floor(result.move / state.size), result.move % state.size];
}

// 調整用パネル用: mark の手番で、各候補手 cells (r*size+c) が勝ちの手か負けの手かを完全読みで判定する。
// 戻り値: cells と同じ並びの 'win' / 'lose' / null (時間内に読み切れず不明)
export async function solveMoves(state, mark, cells, timeLimitMs = 3000) {
    const pos = posFromState(state, mark);
    const msg = { type: 'solve', pos, cells, timeLimitMs };
    const { results } = await abRequest(state.size, msg, ab => ({ results: ab.solveMoves(pos, cells, timeLimitMs) }));
    return results;
}

const randomOf = (list) => list[Math.floor(Math.random() * list.length)];

function opponentOf(state, mark) {
    return state.marks.find(m => m !== mark);
}

function firstMove(state) {
    const cells = getPerimeterCells(state.size).filter(([r, c]) => state.board[r][c] === null);
    return cells.length > 0 ? randomOf(cells) : null;
}

function lv1(state, mark) {
    const moves = getValidMoves(state, mark);
    if (moves.length === 0) return null;
    const opp = opponentOf(state, mark);

    const scored = moves.map(move => ({
        move,
        count: countValidMoves(placeMark(state, mark, move[0], move[1]), opp),
    }));
    const min = Math.min(...scored.map(s => s.count));
    const best = scored.filter(s => s.count === min).map(s => s.move);
    if (best.length === 1) return best[0];

    const oppLast = state.lastMove[opp];
    if (!oppLast) return best[0];

    let nearest = best[0];
    let minDist = Infinity;
    for (const [r, c] of best) {
        const dist = (oppLast[0] - r) ** 2 + (oppLast[1] - c) ** 2;
        if (dist < minDist) {
            minDist = dist;
            nearest = [r, c];
        }
    }
    return nearest;
}

const boardValuesCache = {};

// 旧版の generateBoardValues をそのまま移植 (オフセットの意図は「後でやること」参照)
function boardValues(size) {
    if (boardValuesCache[size]) return boardValuesCache[size];
    const values = Array.from({ length: size }, () => Array(size).fill(0));
    const center = (size - 1) / 2;
    let maxValue = 0;
    for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
            const dist = Math.sqrt((r - center) ** 2 + (c - center) ** 2);
            values[r][c] = Math.round(10 * (center - dist));
            if (values[r][c] > maxValue) maxValue = values[r][c];
        }
    }
    for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
            values[r][c] = Math.max(0, values[r][c] + Math.abs(maxValue - 20));
        }
    }
    boardValuesCache[size] = values;
    return values;
}

function lv2(state, mark) {
    const moves = getValidMoves(state, mark);
    if (moves.length === 0) return null;
    if (moves.length === 1) return moves[0];

    const values = boardValues(state.size);
    const opp = opponentOf(state, mark);
    let best = null;
    let maxScore = -Infinity;
    for (const [r, c] of moves) {
        const next = placeMark(state, mark, r, c);
        const score = values[r][c] * 3
            - countValidMoves(next, opp) * 7
            + countValidMoves(next, mark) * 5;
        if (score > maxScore) {
            maxScore = score;
            best = [r, c];
        }
    }
    return best ?? randomOf(moves);
}

async function lv3(state, mark) {
    const { size, board } = state;
    const session = sessions[size];
    if (!session) throw new Error(`ONNX session for ${size}x${size} is not loaded`);

    const opp = opponentOf(state, mark);
    const area = size * size;
    const input = new Float32Array(3 * area);
    for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
            const i = r * size + c;
            if (board[r][c] === mark) input[i] = 1;
            if (board[r][c] === opp) input[area + i] = 1;
        }
    }
    input.fill(1, 2 * area); // ch2: 常に自分の手番 (旧版と同じ定数)

    const results = await session.run({ input: new ort.Tensor('float32', input, [1, 3, size, size]) });
    const q = results.output.data;

    const moves = getValidMoves(state, mark);
    if (moves.length === 0) return null;
    let best = moves[0];
    for (const move of moves) {
        if (q[move[0] * size + move[1]] > q[best[0] * size + best[1]]) best = move;
    }
    return best;
}

// NEW AI のモデルで手を選ぶ。options は LV4_OPTIONS と同じ形 (NEW AI は LV4_OPTIONS、メニューの Lv4 は policyLv4Options)
async function modelMove(state, mark, options) {
    const evaluate = lv4Evaluators[state.size];
    if (!evaluate) throw new Error(`Lv4 model for ${state.size}x${state.size} is not loaded`);
    const moves = getValidMoves(state, mark);
    if (moves.length === 0) return null;
    const notify = (info) => {
        try {
            lv4Listener?.({ state, mark, options, ...info });
        } catch (err) {
            console.error(err);
        }
    };
    if (moves.length === 1) {
        notify({ forced: true, chosen: moves[0][0] * state.size + moves[0][1] });
        return moves[0];
    }
    if (Math.random() < options.randomMoveProb) {
        const move = randomOf(moves);
        notify({ random: true, chosen: move[0] * state.size + move[1] });
        return move;
    }

    const sims = options.mode === 'policy' ? 0 : Math.max(1, options.sims);
    const result = await search(posFromState(state, mark), evaluate, { sims });
    const probs = selectionProbs(result, options.mode, options.temperature);
    const cell = result.moves[sampleIndex(probs)];
    notify({ result, probs, chosen: cell });
    return [Math.floor(cell / state.size), cell % state.size];
}

// 多人数の NEW AI で手を選ぶ。options は CPU.mp の 1 段階分と同じ形
async function mpMove(state, mark, options) {
    const evaluate = mpEvaluators[state.size];
    if (!evaluate) throw new Error(`Multiplayer model for ${state.size}x${state.size} is not loaded`);
    const moves = getValidMoves(state, mark);
    if (moves.length === 0) return null;
    if (moves.length === 1) return moves[0];
    if (Math.random() < options.randomMoveProb) return randomOf(moves);

    const sims = options.mode === 'policy' ? 0 : Math.max(1, options.sims);
    const result = await mp.search(mp.mpPosFromState(state), evaluate, { sims });
    const probs = selectionProbs(result, options.mode, options.temperature);
    const cell = result.moves[sampleIndex(probs)];
    return [Math.floor(cell / state.size), cell % state.size];
}

// 戻り値: [row, col] または null (合法手なし)
export async function chooseMove(state, mark, level) {
    if (state.lastMove[mark] === null) return firstMove(state);
    if (isMpLevel(level)) return mpMove(state, mark, CPU.mp[level - MP_LEVEL_BASE]);
    if (level === 1) return lv1(state, mark);
    if (level === 2) return lv2(state, mark);
    if (level === 3) return lv3(state, mark);
    if (level === POLICY_LV4_LEVEL) return modelMove(state, mark, policyLv4Options(state.size));
    if (level === 4) return modelMove(state, mark, { ...LV4_OPTIONS });
    if (level === AB_LEVEL) return alphaBeta(state, mark);
    throw new Error(`Unknown CPU level: ${level}`);
}
