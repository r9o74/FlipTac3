// 対局分析 (ANALYZE) の中核。DOM に依存しない (tests/analysis.test.mjs でテストする)。
// - 局面の解析結果のキャッシュ (同じ局面は 1 回だけ解析する。対局中の形勢の解析結果も引き継ぐ)
// - 手順の再生、各手の候補手の評価、打った手の分類、ターニングポイントの抽出
// - 解析の順番の管理 (表示中の局面を優先し、残りは裏で順に解析する)
// 局面の解析そのもの (勝率の推定) は呼び出し側から analyze 関数として渡す
// (ブラウザでは、2 人対戦は ai.js の analyzePosition、3 人以上は analyzeMpPosition)。
// 3 人以上の勝率は、残り人数の等分を 50% とした値 (winrate.js の evenProb) にしてから、2 人対戦と同じ基準にかける。
// 仕様: 分析機能_要件定義.md

import { createState, currentMark, getValidMoves, applyMove } from './rules.js';
import { ANALYSIS } from './gameConfig.js';
import { evenProb, aliveCount } from './winrate.js';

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
// result: analyzePosition の戻り値 (局面の手番から見た値)。3 人以上は analyzeMpPosition の戻り値 ({ マーク: 勝率 })。
//   終局の局面では使わない (null でよい)
// 戻り値: { prob: { マーク: 勝率 }, solved, winner (読み切り / 終局で勝つ側。不明なら null), final, depth }
export function toEval(state, result) {
    if (state.status === 'finished') {
        const w = state.winner;
        return { prob: Object.fromEntries(state.marks.map(m => [m, w === m ? 1 : 0])), solved: true, winner: w, final: true, depth: 0 };
    }
    if (state.marks.length > 2) return { prob: { ...result }, solved: false, winner: null, final: false, depth: 0 };
    const [a, b] = state.marks;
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

// 候補手 1 つ (打った後の局面の評価 ev。未解析なら null) を、打った側 mover から見た値にする
function candidateOf(ev, mover) {
    return {
        ev,
        prob: ev ? ev.prob[mover] : null,
        solvedWin: !!ev && ev.solved && ev.winner === mover,
        solvedLoss: !!ev && ev.solved && ev.winner !== null && ev.winner !== mover,
    };
}

// ---------- 打った手の分類 ----------

// 分類の順 (表示順)。基準値・表示名・色は gameConfig.js の ANALYSIS。仕様: 分析機能_要件定義.md 5.3
export const GRADES = Object.keys(ANALYSIS.grades);

// ほぼ最善か (L, S はポイント): 最善との差が小さい (絶対値、または選択肢の幅に対する割合)
const isNearBest = (L, S, t = ANALYSIS.grade) => L < t.nearBestAbs || L <= t.nearBestRel * S;

// loss: 最善手の評価 − 打った手の評価、spread: 最善手の評価 − 最も悪い候補手の評価 (どちらも 0〜1)
// t: 基準値 (ポイント。既定は gameConfig.js の ANALYSIS.grade)
export function gradeByLoss(loss, spread, t = ANALYSIS.grade) {
    const L = loss * 100;
    const S = spread * 100;
    if (S < t.flatSpread) return 'flat';
    if (isNearBest(L, S, t)) return S >= t.greatSpread ? 'great' : 'good';
    if (L < t.normalLoss) return 'normal';
    if (L < t.badLoss) return 'dubious';
    return 'bad';
}

// 1 回の手の選択のまとめ。
// cands: [{ prob (打った側から見た勝率), solvedWin, solvedLoss }]、playedIndex: 打った手の添字
// randomFirst: CPU の初手 (仕様でランダム)。players: 選ぶ局面の、脱落していない人数
// 戻り値: { best, worst (勝率), spread, loss (分類に使う値。2 人戦の尺度), shownSpread, shownLoss (勝率の差そのまま),
//           bestIndices, grade, decided (全候補の勝敗が読み切りで同じ) }
export function summarizeChoice(cands, playedIndex, { randomFirst = false, players = 2 } = {}) {
    const probs = cands.map(c => c.prob);
    const best = Math.max(...probs);
    const worst = Math.min(...probs);
    const played = cands[playedIndex];
    const spread = evenProb(best, players) - evenProb(worst, players);
    const loss = evenProb(best, players) - evenProb(played.prob, players);
    const bestIndices = probs.flatMap((p, i) => (p === best ? [i] : []));
    const allLoss = cands.every(c => c.solvedLoss);
    const allWin = cands.every(c => c.solvedWin);
    let grade;
    if (randomFirst) grade = 'random';
    else if (cands.length === 1) grade = 'forced';
    else if (allLoss) grade = 'lost';
    else if (played.solvedLoss && cands.some(c => c.solvedWin)) grade = 'missed';
    else grade = gradeByLoss(loss, spread);
    return {
        best, worst, spread, loss, shownSpread: best - worst, shownLoss: best - played.prob,
        bestIndices, grade, decided: allLoss || allWin,
    };
}

// ---------- ターニングポイント ----------

// 転機指数 (turning_point_index): そのターンがどれだけ勝敗の分かれ目だったか。0〜100 (ポイント)
//   spread: 選択肢の幅 S (0〜1)。どの手を選ぶかで勝率がどれだけ変わり得たか
//   swing: そのターンによる勝率の変動 (0〜1)。打つ前の局面と打った後の局面の勝率の差 (絶対値)
// S と変動の幾何平均。どちらかが 0 なら 0 (選択肢が広いだけ / 勝率が動いただけでは高くならない)
export function turningPointIndex(spread, swing) {
    return 100 * Math.sqrt(Math.max(0, spread) * Math.max(0, swing));
}

// choices: [{ ply, count (候補手の数), spread (0〜1), swing (0〜1), decided, randomFirst }]
// 各ターンの転機指数を求め、minIndex 以上のものを指数の大きい順に max 個選び、手数の順に返す (各要素に index を付ける)。既定は gameConfig.js
export function turningPoints(choices, { minIndex = ANALYSIS.turning.minIndex, max = ANALYSIS.turning.max } = {}) {
    return choices
        .filter(c => c.count > 1 && !c.decided && !c.randomFirst)
        .map(c => ({ ...c, index: turningPointIndex(c.spread, c.swing) }))
        .filter(c => c.index >= minIndex)
        .sort((a, b) => b.index - a.index || a.ply - b.ply)
        .slice(0, max)
        .sort((a, b) => a.ply - b.ply);
}

// ---------- 対局全体の分析 ----------

// moves: 各手の [行, 列] から、局面の並び (0 手目 = 開始局面 … n 手目 = 終局) を作る
export function replay(size, moves, players = 2) {
    let state = createState(size, players);
    const states = [state];
    for (const [r, c] of moves) {
        const next = applyMove(state, r, c);
        if (next === state) throw new Error(`replay: ${states.length} 手目 (${r},${c}) は打てない手`);
        state = next;
        states.push(state);
    }
    return states;
}

// 終わった対局の分析。
//   size, moves, players: 盤面サイズ・手順・人数
//   analyze(state): 局面を解析する関数 (Promise)。cache: requestAnalysis のキャッシュ (対局中のものを引き継ぐ)
//   randomFirstMarks: 初手がランダムな CPU のマーク (配列。CPU の席が無ければ空)
//   onUpdate(): 解析が 1 つ進むたびに呼ばれる
// 局面 k (= k 手目を打った後) で k+1 手目を選ぶ。ステップ k = 0 … n-1 が手の選択、ステップ n が終局。
export function createReview({ size, moves, analyze, players = 2, cache = new Map(), randomFirstMarks = [], onUpdate = () => { } }) {
    const states = replay(size, moves, players);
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
        steps.push({ ply: k, state, mover, legal, children, playedIndex, randomFirst, players: aliveCount(state) });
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
        const cands = st.legal.map((move, i) => ({
            move, ...candidateOf(evalOf(st.children[i]), st.mover),
            failed: !evalOf(st.children[i]) && isDone(st.children[i]),
        }));
        const complete = cands.every(c => c.prob !== null);
        const choice = complete ? summarizeChoice(cands, st.playedIndex, { randomFirst: st.randomFirst, players: st.players }) : null;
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
            // そのターンによる勝率の変動 = 打つ前の局面と打った後の局面 (グラフの隣り合う 2 点) の勝率の差
            const before = evalOf(states[s.ply]);
            const after = evalOf(states[s.ply + 1]);
            const known = before && after;
            const swing = known ? Math.abs(evenProb(after.prob[s.mover], s.players) - evenProb(before.prob[s.mover], s.players)) : 0;
            const shownSwing = known ? Math.abs(after.prob[s.mover] - before.prob[s.mover]) : 0;
            choices.push({ ply: s.ply, count: s.cands.length, spread: s.choice.spread, swing, shownSwing, decided: s.choice.decided, randomFirst: s.randomFirst });
        }
        const turning = turningPoints(choices);
        return { counts, turning: turning.map(c => c.ply), turningInfo: Object.fromEntries(turning.map(c => [c.ply, { index: c.index, swing: c.shownSwing }])) };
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

// ---------- 逆転の演出の判定 ----------

// 打った人の勝率 (0〜1) が before → after に変わった手で、逆転の演出 (fx.js の swing) を流すか。
// opts: { minGain, fromBelow, toAtLeast } (gameConfig.js の FX.swing)。どちらかの勝率が分からなければ流さない。
// players: 打つ前の局面の、脱落していない人数
export function isReversal(before, after, { minGain, fromBelow, toAtLeast }, players = 2) {
    if (!Number.isFinite(before) || !Number.isFinite(after)) return false;
    const from = evenProb(before, players);
    const to = evenProb(after, players);
    return to - from >= minGain && from < fromBelow && to >= toAtLeast;
}

// ---------- クリティカルの演出の判定 ----------

// 好手と悪手に分かれる局面で好手を選んだか。cands: summarizeChoice と同じ候補手 ({ prob, solvedWin, solvedLoss })、playedIndex: 打った手の添字
// opts: { minSpread, minBadShare, maxGoodShare } (gameConfig.js の FX.critical)
// 満たすなら { choice (summarizeChoice の結果), bad: 悪手の添字の配列 }、満たさなければ null。
//   - 分析の「好手」(ほぼ最善で、選択肢の幅が greatSpread 以上) で、どの手でも勝敗が同じ局面 (decided) ではない
//   - 勝率の幅が minSpread 以上
//   - 悪手 (最善より badLoss ポイント以上悪い) が候補手の minBadShare 以上、最善に近い手が maxGoodShare 以下
export function criticalChoice(cands, playedIndex, { minSpread, minBadShare, maxGoodShare }, players = 2) {
    if (cands.length < 2 || cands.some(c => !Number.isFinite(c.prob))) return null;
    const choice = summarizeChoice(cands, playedIndex, { players });
    if (choice.grade !== 'great' || choice.decided || choice.spread < minSpread) return null;
    const S = choice.spread * 100;
    const bad = [];
    let good = 0;
    cands.forEach((c, i) => {
        const L = (evenProb(choice.best, players) - evenProb(c.prob, players)) * 100;
        if (L >= ANALYSIS.grade.badLoss) bad.push(i);
        if (isNearBest(L, S)) good++;
    });
    if (bad.length / cands.length < minBadShare || good / cands.length > maxGoodShare) return null;
    return { choice, bad };
}

// 局面 state で、手番の人が置けるマスをすべて打ってみて、打った後の局面を解析する (キャッシュを使う)。
// 戻り値: { mover, players: 脱落していない人数, legal: 置けるマス, cands: 候補手 (summarizeChoice と同じ形、mover から見た勝率) }。
// 解析に失敗したら null
export async function analyzeCandidates({ cache, state, analyze }) {
    if (state.status !== 'playing') return null;
    const mover = currentMark(state);
    const legal = getValidMoves(state, mover);
    const children = legal.map(([r, c]) => applyMove(state, r, c));
    try {
        await Promise.all(children.filter(s => s.status === 'playing').map(s => requestAnalysis(cache, s, analyze)));
    } catch (err) {
        console.error('候補手の解析:', err);
        return null;
    }
    const cands = children.map((s) => {
        if (s.status !== 'playing') return candidateOf(toEval(s, null), mover);
        const e = cache.get(positionKey(s));
        return candidateOf(e?.result ? toEval(s, e.result) : null, mover);
    });
    return { mover, players: aliveCount(state), legal, cands };
}

const indexOfMove = (legal, [r, c]) => legal.findIndex(([lr, lc]) => lr === r && lc === c);

// 局面 before で move を打った選択が、クリティカルか。候補手を打った後の局面をすべて解析して判定する。
// 戻り値: criticalChoice の結果に { cells: 悪手のマス [[行, 列], …] } を付けたもの。違えば null (解析に失敗したときも null)
export async function judgeCritical({ cache, before, move, analyze, opts }) {
    const found = await analyzeCandidates({ cache, state: before, analyze });
    if (!found) return null;
    const playedIndex = indexOfMove(found.legal, move);
    if (playedIndex < 0) return null;
    const verdict = criticalChoice(found.cands, playedIndex, opts, found.players);
    return verdict && { ...verdict, cells: verdict.bad.map(i => found.legal[i]) };
}

// ---------- チャンスの演出の判定 ----------

// 相手の手の後、プレイヤー (次の手番の人) に逆転のチャンスが来たか。勝率はすべてプレイヤーから見た値 (0〜1)。
//   oppGrade: 相手が打った手の分類 (summarizeChoice の grade。分からなければ null)
//   before / after: 相手が打つ前 / 打った後の局面の勝率。options: プレイヤーが置ける各マスを打った後の勝率
//   opts: 逆転の条件 { minGain, fromBelow, toAtLeast } (gameConfig.js の FX.swing)
// パターン ①: 相手の手が悪手 (勝ち逃しを含む) で、その手でプレイヤーの勝率が逆転の条件を満たした (isReversal(before, after))
// パターン ②: プレイヤーの選択肢に、逆転の条件を満たす手がある (isReversal(after, その手を打った後))
// どちらかを満たせば { blunder: ① か, gain: ① の上がり幅, reversals: ② の手の添字の配列 }、どちらも満たさなければ null
//   oppPlayers / players: 相手が打つ前 / 打った後の局面の、脱落していない人数
export function chanceVerdict({ oppGrade, before, after, options, players = 2, oppPlayers = players }, opts) {
    const blunder = (oppGrade === 'bad' || oppGrade === 'missed') && isReversal(before, after, opts, oppPlayers);
    const reversals = options.flatMap((p, i) => (isReversal(after, p, opts, players) ? [i] : []));
    if (!blunder && reversals.length === 0) return null;
    return { blunder, gain: blunder ? after - before : 0, reversals };
}

// 相手 (直前に打った人) が局面 before から move を打って局面 state になったときのチャンスの判定 (chanceVerdict)。
// probBefore / probAfter: プレイヤー (state の手番の人) の、before / state の勝率 (形勢の解析の値)。
// 相手の候補手 (① で悪手かを見る) とプレイヤーの候補手 (②) を解析する。
// 戻り値: chanceVerdict の結果に { cells: ② の手のマス } を付けたもの。違えば null (解析に失敗したときも null)
export async function judgeChance({ cache, before, move, state, probBefore, probAfter, analyze, opts }) {
    if (state.status !== 'playing' || !Number.isFinite(probAfter)) return null;
    const oppPlayers = aliveCount(before);
    const players = aliveCount(state);
    const [opp, mine] = await Promise.all([
        // ① の判定に相手の候補手が要るのは、勝率が逆転の条件を満たしたときだけ
        isReversal(probBefore, probAfter, opts, oppPlayers) ? analyzeCandidates({ cache, state: before, analyze }) : null,
        analyzeCandidates({ cache, state, analyze }),
    ]);
    if (!mine) return null;
    let oppGrade = null;
    if (opp) {
        const playedIndex = indexOfMove(opp.legal, move);
        if (playedIndex >= 0 && opp.cands.every(c => c.prob !== null)) oppGrade = summarizeChoice(opp.cands, playedIndex, { players: oppPlayers }).grade;
    }
    const options = mine.cands.map(c => c.prob);
    const verdict = chanceVerdict({ oppGrade, before: probBefore, after: probAfter, options, players, oppPlayers }, opts);
    return verdict && { ...verdict, cells: verdict.reversals.map(i => mine.legal[i]) };
}
