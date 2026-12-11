// CPU Lv4 (NEW AI): 方策・価値ネットワーク + MCTS (PUCT)
// 学習側 (training/fliptac/{engine,features,mcts}.py) と同じ手順を JS に移したもの。
// 対応は tests/lv4.test.mjs と training の tests/data/lv4_vectors.json で確認している。
//
// 探索用の局面 (Pos) は 2人対戦専用の軽い表現。ルールの正は rules.js で、
// Pos の合法手・着手が rules.js と一致することを tests/lv4.test.mjs で確認している。

export const NUM_PLANES = 10;

// ---------- 探索用の局面 ----------
// board: Int8Array(size*size)  0 = 空, 1 = 先手 (marks[0]), 2 = 後手 (marks[1])
// head[p]: プレイヤー p の直前の一手のセル番号 (r*size+c。未設置は -1)
// turn: 手番のプレイヤー (0/1)。winner: -1 = 対局中

// 8近傍 (行優先) → 縦横2マスのジャンプ。学習側の並びと同じ (同数の訪問回数の同率を同じ順で解くため)
const DR = [-1, -1, -1, 0, 0, 1, 1, 1, -2, 2, 0, 0];
const DC = [-1, 0, 1, -1, 1, -1, 0, 1, 0, 0, -2, 2];

// rules.js の状態から Pos を作る。mark の手番であること (marks は2つ) が前提。
export function posFromState(state, mark) {
    if (state.marks.length !== 2) throw new Error('Lv4 is for 2 players');
    const { size, board, lastMove, marks } = state;
    const cells = new Int8Array(size * size);
    for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
            const i = marks.indexOf(board[r][c]);
            cells[r * size + c] = i + 1; // 空 (null) は -1 + 1 = 0
        }
    }
    const head = marks.map(m => (lastMove[m] ? lastMove[m][0] * size + lastMove[m][1] : -1));
    return { size, cells, head, turn: marks.indexOf(mark), winner: -1 };
}

// プレイヤー p の合法手を out (Int16Array) に書き込み、その数を返す。out が null なら数えるだけ。
export function scanMoves(pos, p, out) {
    const { size, cells, head } = pos;
    let n = 0;
    const h = head[p];
    if (h < 0) {
        for (let r = 0; r < size; r++) {
            for (let c = 0; c < size; c++) {
                if (r === 0 || c === 0 || r === size - 1 || c === size - 1) {
                    const cell = r * size + c;
                    if (cells[cell] === 0) {
                        if (out) out[n] = cell;
                        n++;
                    }
                }
            }
        }
        return n;
    }
    const lr = Math.floor(h / size);
    const lc = h % size;
    for (let k = 0; k < 12; k++) {
        const r = lr + DR[k];
        const c = lc + DC[k];
        if (r < 0 || c < 0 || r >= size || c >= size) continue;
        const cell = r * size + c;
        if (cells[cell] !== 0) continue;
        if (k >= 8) {
            // ジャンプ: 間のマスが自分以外のマーク
            const mid = cells[(lr + DR[k] / 2) * size + lc + DC[k] / 2];
            if (mid === 0 || mid === p + 1) continue;
        }
        if (out) out[n] = cell;
        n++;
    }
    return n;
}

// 手番のプレイヤーが cell に打った新しい局面。次の手番に合法手が無ければ打った側の勝ち。
export function applyToPos(pos, cell) {
    const p = pos.turn;
    const cells = pos.cells.slice();
    cells[cell] = p + 1;
    const head = pos.head.slice();
    head[p] = cell;
    const next = { size: pos.size, cells, head, turn: 1 - p, winner: -1 };
    if (scanMoves(next, 1 - p, null) === 0) next.winner = p;
    return next;
}

// ---------- ネットワーク入力 (手番のプレイヤー視点) ----------
// 平面: 自分の石 / 相手の石 / 自分の駒 / 相手の駒 / 自分の合法手 / 相手の合法手 / 空き / 盤内 / 自分が未設置 / 相手が未設置
export function encode(pos, out = new Float32Array(NUM_PLANES * pos.size * pos.size)) {
    const { size, cells, head } = pos;
    const area = size * size;
    out.fill(0);
    const p = pos.turn;
    const q = 1 - p;
    const myUnplaced = head[p] < 0;
    const oppUnplaced = head[q] < 0;
    for (let i = 0; i < area; i++) {
        out[7 * area + i] = 1;
        if (cells[i] === p + 1) out[i] = 1;
        else if (cells[i] === q + 1) out[area + i] = 1;
        else out[6 * area + i] = 1;
        if (myUnplaced) out[8 * area + i] = 1;
        if (oppUnplaced) out[9 * area + i] = 1;
    }
    if (head[p] >= 0) out[2 * area + head[p]] = 1;
    if (head[q] >= 0) out[3 * area + head[q]] = 1;
    const buf = new Int16Array(4 * size);
    for (let j = 0; j < 2; j++) {
        const n = scanMoves(pos, j === 0 ? p : q, buf);
        for (let k = 0; k < n; k++) out[(4 + j) * area + buf[k]] = 1;
    }
    return out;
}

// ---------- MCTS ----------

const FPU_REDUCTION = 0.2;
const C_PUCT = 1.5;

function newNode(pos) {
    return {
        pos, expanded: false, value: 0, n: 0,
        moves: null, priors: null, childN: null, childW: null, children: null,
    };
}

// 合法手だけの softmax で子を作る。値は Float32 に丸める (学習側と同じ精度)。
function expand(node, logits) {
    const { pos } = node;
    const moves = new Int16Array(4 * pos.size);
    const n = scanMoves(pos, pos.turn, moves);
    node.moves = moves.subarray(0, n);
    node.priors = new Float32Array(n);
    node.childN = new Int32Array(n);
    node.childW = new Float32Array(n);
    node.children = new Array(n).fill(null);
    let mx = -Infinity;
    for (let k = 0; k < n; k++) mx = Math.max(mx, logits[node.moves[k]]);
    let total = 0;
    for (let k = 0; k < n; k++) {
        const p = Math.fround(Math.exp(logits[node.moves[k]] - mx));
        node.priors[k] = p;
        total += p;
    }
    for (let k = 0; k < n; k++) node.priors[k] /= total;
    node.expanded = true;
}

function selectChild(node, cPuct, fpuReduction) {
    const sqrtN = Math.sqrt(Math.max(node.n, 1));
    const fpu = node.value - fpuReduction;
    let bestK = 0;
    let bestScore = -1e30;
    for (let k = 0; k < node.moves.length; k++) {
        const n = node.childN[k];
        const q = n > 0 ? node.childW[k] / n : fpu;
        const score = q + cPuct * node.priors[k] * sqrtN / (1 + n);
        if (score > bestScore) {
            bestScore = score;
            bestK = k;
        }
    }
    return bestK;
}

// evaluate(pos) → Promise<{ logits: Float32Array (r*size+c), value }>  value は pos の手番から見た勝ちやすさ (-1〜1)
// 戻り値: 根の合法手 moves と、各手の訪問回数 visits・事前確率 priors・平均評価値 q (根の手番から見た値)。
export async function search(rootPos, evaluate, { sims = 128, cPuct = C_PUCT, fpuReduction = FPU_REDUCTION } = {}) {
    const root = newNode(rootPos);
    // 1回目は根の展開。その後 sims 回のシミュレーションで根の子の訪問回数の合計が sims になる
    for (let sim = 0; sim <= sims; sim++) {
        const path = [];
        let node = root;
        while (node.pos.winner < 0 && node.expanded) {
            const k = selectChild(node, cPuct, fpuReduction);
            path.push([node, k]);
            if (!node.children[k]) node.children[k] = newNode(applyToPos(node.pos, node.moves[k]));
            node = node.children[k];
        }
        let v;
        if (node.pos.winner >= 0) {
            v = -1; // 終局: 手番のプレイヤー (動けない側) の負け
        } else {
            const { logits, value } = await evaluate(node.pos);
            expand(node, logits);
            node.value = value;
            v = node.value;
        }
        node.n++;
        for (let d = path.length - 1; d >= 0; d--) {
            const [parent, k] = path[d];
            v = -v;
            parent.childN[k]++;
            parent.childW[k] += v;
            parent.n++;
        }
    }
    let sumN = 0;
    let sumW = 0;
    for (let k = 0; k < root.moves.length; k++) {
        sumN += root.childN[k];
        sumW += root.childW[k];
    }
    return {
        moves: Array.from(root.moves),
        visits: Array.from(root.childN),
        priors: Array.from(root.priors),
        q: Array.from(root.childN, (n, k) => (n > 0 ? root.childW[k] / n : null)),
        // 根の手番から見た局面の評価値。探索なし (sims = 0) ならネットワークの価値そのもの
        rootValue: sumN > 0 ? sumW / sumN : root.value,
    };
}

// ---------- 手の選び方 ----------
// mode:
//   'visits' ① 訪問回数への温度   確率 ∝ N^(1/T)          (T = 0: 最多訪問)
//   'policy' ② 方策への温度       確率 = softmax(logit / T) (探索なし。T = 0: 方策が最大の手)
//   'q'      ③ 評価値への温度     確率 ∝ exp(Q / T)        (訪問した手のみ。T = 0: 最多訪問)
// 戻り値: result.moves と同じ並びの選択確率
export const SELECT_MODES = ['visits', 'policy', 'q'];

function bestByVisits({ visits, priors }) {
    let best = 0;
    for (let k = 1; k < visits.length; k++) {
        if (visits[k] > visits[best] || (visits[k] === visits[best] && priors[k] > priors[best])) best = k;
    }
    return best;
}

function bestByPrior({ priors }) {
    let best = 0;
    for (let k = 1; k < priors.length; k++) if (priors[k] > priors[best]) best = k;
    return best;
}

function oneHot(n, k) {
    const p = new Array(n).fill(0);
    p[k] = 1;
    return p;
}

export function selectionProbs(result, mode = 'visits', temperature = 0) {
    const { visits, priors, q } = result;
    const n = visits.length;
    const T = temperature;
    // 重みは「最大の手との比」を対数で計算して桁あふれを防ぐ
    let logW;
    if (mode === 'policy') {
        if (T <= 0) return oneHot(n, bestByPrior(result));
        const mx = Math.max(...priors);
        logW = priors.map(p => (p > 0 ? Math.log(p / mx) / T : -Infinity));
    } else if (mode === 'q') {
        if (T <= 0 || !visits.some(v => v > 0)) return oneHot(n, bestByVisits(result));
        const mx = Math.max(...q.filter(x => x !== null));
        logW = q.map(x => (x === null ? -Infinity : (x - mx) / T));
    } else {
        if (T <= 0 || !visits.some(v => v > 0)) return oneHot(n, bestByVisits(result));
        const mx = Math.max(...visits);
        logW = visits.map(v => (v > 0 ? Math.log(v / mx) / T : -Infinity));
    }
    const w = logW.map(x => Math.exp(x));
    const total = w.reduce((a, b) => a + b, 0);
    return w.map(x => x / total);
}

// 確率に従って添字を1つ選ぶ
export function sampleIndex(probs, rand = Math.random) {
    let x = rand();
    let last = 0;
    for (let k = 0; k < probs.length; k++) {
        if (probs[k] <= 0) continue;
        last = k;
        x -= probs[k];
        if (x < 0) return k;
    }
    return last;
}

// 訪問回数から手を選ぶ (① の省略形)。temperature = 0 なら最多訪問 (同数なら事前確率の高い方、さらに同じなら先の手)。
export function pickMove(result, temperature = 0, rand = Math.random) {
    return result.moves[sampleIndex(selectionProbs(result, 'visits', temperature), rand)];
}

// ort のセッションから evaluate 関数を作る。ort は ort.Tensor を持つ名前空間 (ブラウザでは window.ort)。
export function makeEvaluator(session, ort) {
    return async (pos) => {
        const input = new ort.Tensor('float32', encode(pos), [1, NUM_PLANES, pos.size, pos.size]);
        const out = await session.run({ input });
        return { logits: out.policy.data, value: out.value.data[0] };
    };
}
