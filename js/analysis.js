// 対局分析 (ANALYZE) の中核。DOM に依存しない (tests/analysis.test.mjs でテストする)。
// - 局面の解析結果のキャッシュ (同じ局面は 1 回だけ解析する。対局中の形勢の解析結果も引き継ぐ)
// - 手順の再生、各手の候補手の評価、打った手の分類、ターニングポイントの抽出
// - 解析の順番の管理 (表示中の局面を優先し、残りは裏で順に解析する)
// 局面の解析そのもの (αβ → 勝率) は呼び出し側から analyze 関数として渡す (ブラウザでは ai.js の analyzePosition)。
// 仕様: 分析機能_要件定義.md

import { createState, currentMark, getValidMoves, applyMove } from './rules.js';
import { ANALYSIS } from './gameConfig.js';

// ---------- 局面のキーと解析結果のキャッシュ ----------

// 盤面・各マークの直前の手・手番・状態が同じなら同じ局面
export function positionKey(state) {
    const board = state.board.map(row => row.map(v => v ?? '.').join('')).join('/');
    const heads = state.marks.map(m => (state.lastMove[m] ? state.lastMove[m].join(',') : '-')).join(';');
    return `${state.size}|${board}|${heads}|${state.turn}|${state.status}`;
}

// cache: Map (局面のキー → { promise, result, error })。analyze(state) は Promise を返す。
// 同じ局面の解析中・解析済みなら、その結果を使う
export function requestAnalysis(cache, state, analyze) {
    const key = positionKey(state);
    let entry = cache.get(key);
    if (!entry) {
        entry = { promise: null, result: null, error: null };
        entry.promise = Promise.resolve().then(() => analyze(state)).then(
            (result) => { entry.result = result; return result; },
            (err) => { entry.error = err; throw err; },
        );
        entry.promise.catch(() => { }); // 失敗は entry.error で扱う
        cache.set(key, entry);
    }
    return entry.promise;
}

// ---------- 局面の評価 ----------

// 局面の評価を、マークごとの勝率に直したもの。
// result: analyzePosition の戻り値 (局面の手番から見た値)。終局の局面では使わない (null でよい)
// 戻り値: { prob: { マーク: 勝率 }, solved, winner (読み切り / 終局で勝つ側。不明なら null), final, depth }
export function toEval(state, result) {
    const [a, b] = state.marks;
    if (state.status === 'finished') {
        const w = state.winner;
        return { prob: { [a]: w === a ? 1 : 0, [b]: w === b ? 1 : 0 }, solved: true, winner: w, final: true, depth: 0 };
    }
    const mover = currentMark(state);
    const other = mover === a ? b : a;
    const p = result.moverWinProb;
    return {
        prob: { [mover]: p, [other]: 1 - p },
        solved: result.solved,
        winner: result.solved ? (result.value > 0 ? mover : other) : null,
        final: false,
        depth: result.depth,
    };
}

// ---------- 打った手の分類 ----------

// 分類の順 (表示順)。基準値・表示名・色は gameConfig.js の ANALYSIS。仕様: 分析機能_要件定義.md 5.3
export const GRADES = Object.keys(ANALYSIS.grades);

// loss: 最善手の評価 − 打った手の評価、spread: 最善手の評価 − 最も悪い候補手の評価 (どちらも 0〜1)
// t: 基準値 (ポイント。既定は gameConfig.js の ANALYSIS.grade)
export function gradeByLoss(loss, spread, t = ANALYSIS.grade) {
    const L = loss * 100;
    const S = spread * 100;
    if (S < t.flatSpread) return 'flat';
    if (L < t.nearBestAbs || L <= t.nearBestRel * S) return S >= t.greatSpread ? 'great' : 'good';
    if (L < t.normalLoss) return 'normal';
    if (L < t.badLoss) return 'dubious';
    return 'bad';
}

// 1 回の手の選択のまとめ。
// cands: [{ prob (打った側から見た勝率), solvedWin, solvedLoss }]、playedIndex: 打った手の添字
// randomFirst: CPU の初手 (仕様でランダム)
// 戻り値: { best, worst, spread, loss, bestIndices, grade, decided (全候補の勝敗が読み切りで同じ) }
export function summarizeChoice(cands, playedIndex, { randomFirst = false } = {}) {
    const probs = cands.map(c => c.prob);
    const best = Math.max(...probs);
    const worst = Math.min(...probs);
    const spread = best - worst;
    const played = cands[playedIndex];
    const loss = best - played.prob;
    const bestIndices = probs.flatMap((p, i) => (p === best ? [i] : []));
    const allLoss = cands.every(c => c.solvedLoss);
    const allWin = cands.every(c => c.solvedWin);
    let grade;
    if (randomFirst) grade = 'random';
    else if (cands.length === 1) grade = 'forced';
    else if (allLoss) grade = 'lost';
    else if (played.solvedLoss && cands.some(c => c.solvedWin)) grade = 'missed';
    else grade = gradeByLoss(loss, spread);
    return { best, worst, spread, loss, bestIndices, grade, decided: allLoss || allWin };
}

// ---------- ターニングポイント ----------

// choices: [{ ply, count (候補手の数), spread (0〜1), decided, randomFirst }]
// 選択肢の幅が minSpread (ポイント) 以上の局面から、幅の大きい順に max 個を選び、手数の順に返す。既定は gameConfig.js
export function turningPoints(choices, { minSpread = ANALYSIS.turning.minSpread, max = ANALYSIS.turning.max } = {}) {
    return choices
        .filter(c => c.count > 1 && !c.decided && !c.randomFirst && c.spread * 100 >= minSpread)
        .sort((a, b) => b.spread - a.spread || a.ply - b.ply)
        .slice(0, max)
        .sort((a, b) => a.ply - b.ply);
}

// ---------- 対局全体の分析 ----------

// moves: 各手の [行, 列] から、局面の並び (0 手目 = 開始局面 … n 手目 = 終局) を作る
export function replay(size, moves) {
    let state = createState(size, 2);
    const states = [state];
    for (const [r, c] of moves) {
        const next = applyMove(state, r, c);
        if (next === state) throw new Error(`replay: ${states.length} 手目 (${r},${c}) は打てない手`);
        state = next;
        states.push(state);
    }
    return states;
}

// 終わった 2 人対局の分析。
//   size, moves: 盤面サイズと手順
//   analyze(state): 局面を解析する関数 (Promise)。cache: requestAnalysis のキャッシュ (対局中のものを引き継ぐ)
//   randomFirstMarks: 初手がランダムな CPU のマーク (配列。CPU の席が無ければ空)
//   onUpdate(): 解析が 1 つ進むたびに呼ばれる
// 局面 k (= k 手目を打った後) で k+1 手目を選ぶ。ステップ k = 0 … n-1 が手の選択、ステップ n が終局。
export function createReview({ size, moves, analyze, cache = new Map(), randomFirstMarks = [], onUpdate = () => { } }) {
    const states = replay(size, moves);
    const n = moves.length;

    // 各ステップの候補手と、打った後の局面
    const steps = [];
    for (let k = 0; k < n; k++) {
        const state = states[k];
        const mover = currentMark(state);
        const legal = getValidMoves(state, mover);
        const [pr, pc] = moves[k];
        const playedIndex = legal.findIndex(([r, c]) => r === pr && c === pc);
        const children = legal.map(([r, c], i) => (i === playedIndex ? states[k + 1] : applyMove(state, r, c)));
        const randomFirst = randomFirstMarks.includes(mover) && state.lastMove[mover] === null;
        steps.push({ ply: k, state, mover, legal, children, playedIndex, randomFirst });
    }

    // 解析が必要な局面 (対局中のもの) を重複なく。進捗の分母
    const needed = new Map();
    const addNeeded = (s) => { if (s.status === 'playing') needed.set(positionKey(s), s); };
    states.forEach(addNeeded);
    for (const st of steps) st.children.forEach(addNeeded);

    const entryOf = s => cache.get(positionKey(s));
    const isDone = (s) => {
        if (s.status !== 'playing') return true;
        const e = entryOf(s);
        return !!e && (e.result !== null || e.error !== null);
    };

    // 局面の評価 (未解析・解析失敗なら null)
    function evalOf(s) {
        if (s.status !== 'playing') return toEval(s, null);
        const e = entryOf(s);
        return e && e.result ? toEval(s, e.result) : null;
    }

    // ステップ k の情報。候補手の評価が揃っていれば choice (summarizeChoice の結果) も付ける
    function step(k) {
        const st = steps[k];
        if (!st) return null;
        const cands = st.legal.map((move, i) => {
            const ev = evalOf(st.children[i]);
            return {
                move, ev,
                prob: ev ? ev.prob[st.mover] : null,
                solvedWin: !!ev && ev.solved && ev.winner === st.mover,
                solvedLoss: !!ev && ev.solved && ev.winner !== null && ev.winner !== st.mover,
                failed: !ev && isDone(st.children[i]),
            };
        });
        const complete = cands.every(c => c.prob !== null);
        const choice = complete ? summarizeChoice(cands, st.playedIndex, { randomFirst: st.randomFirst }) : null;
        return { ...st, cands, complete, choice, pending: cands.some(c => c.prob === null && !c.failed) };
    }

    // 解析の順番: 表示中のステップの候補手 → 各局面 (グラフ) → 表示中のステップ以降の候補手 → それより前の候補手
    let focus = 0;
    function* order() {
        if (steps[focus]) yield* steps[focus].children;
        yield* states;
        for (let i = 1; i <= steps.length; i++) yield* steps[(focus + i) % steps.length].children;
    }
    function nextTarget() {
        for (const s of order()) if (!isDone(s)) return s;
        return null;
    }

    let running = false;
    let stopped = true;
    async function pump() {
        if (running) return;
        running = true;
        try {
            while (!stopped) {
                const s = nextTarget();
                if (!s) break;
                try {
                    await requestAnalysis(cache, s, analyze);
                } catch (err) {
                    console.error('分析:', err);
                }
                if (!stopped) onUpdate();
            }
        } finally {
            running = false;
        }
    }

    // 全体のまとめ (全局面の解析が済むまでは null)
    function summary() {
        if (progress().done < needed.size) return null;
        const all = steps.map((_, k) => step(k));
        const counts = {};
        // counts[マーク]: 分類ごとの数
        for (const m of states[0].marks) counts[m] = Object.fromEntries(GRADES.map(g => [g, 0]));
        const choices = [];
        for (const s of all) {
            if (!s.choice) continue;
            counts[s.mover][s.choice.grade]++;
            choices.push({ ply: s.ply, count: s.cands.length, spread: s.choice.spread, decided: s.choice.decided, randomFirst: s.randomFirst });
        }
        return { counts, turning: turningPoints(choices).map(c => c.ply) };
    }

    function progress() {
        let done = 0;
        for (const s of needed.values()) if (isDone(s)) done++;
        return { done, total: needed.size };
    }

    return {
        size, moves, states, n,
        marks: states[0].marks,
        step,
        evalOf,
        progress,
        summary,
        // ステップ k を優先して解析する
        setFocus(k) {
            focus = Math.max(0, Math.min(n - 1, k));
            if (!stopped) pump();
        },
        start() {
            stopped = false;
            pump();
        },
        stop() {
            stopped = true;
        },
    };
}
