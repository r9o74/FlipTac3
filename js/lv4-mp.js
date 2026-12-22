// 多人数 (3〜5 人) 対戦の NEW AI: 方策・勝率・順位のネットワーク + maxⁿ 型 MCTS (PUCT)
// 学習側 (training/fliptac/{engine_mp,features_mp,mcts_mp}.py) と同じ手順を JS に移したもの。
// 対応は tests/lv4-mp.test.mjs と training/tests/data/ ではなく tests/data/lv4_mp_vectors.json
// (training/tools/gen_lv4_mp_vectors.py で作る) で確認している。設計は training/MULTIPLAYER.md。
//
// 2 人用 (lv4.js) とは別のモジュール。手の選び方 (selectionProbs / sampleIndex) だけ lv4.js のものを共用する。
// 探索用の局面 (MpPos) は多人数用の軽い表現。ルールの正は rules.js で、一致は tests/lv4-mp.test.mjs で確認している。

export const MAX_PLAYERS = 5;
export const NUM_BASE_PLANES = 10;
export const SEAT_PLANES = 5;
export const NUM_PLANES = NUM_BASE_PLANES + SEAT_PLANES * (MAX_PLAYERS - 1); // 30

// 基本平面 (lv4.js / features.py と同じ): 自分の石 / 相手の石 / 自分の駒 / 相手の駒 / 自分の合法手 / 相手の合法手 /
//   空き / 盤内 / 自分が未設置 / 相手が未設置。「相手」は自分以外の全員の合算。
const P_MINE = 0, P_OPP = 1, P_MY_HEAD = 2, P_OPP_HEAD = 3, P_MY_LEGAL = 4, P_OPP_LEGAL = 5;
const P_EMPTY = 6, P_ON_BOARD = 7, P_MY_UNPLACED = 8, P_OPP_UNPLACED = 9;
// 相対席 k (1〜4) ごとの 5 平面の中の位置
const S_STONES = 0, S_HEAD = 1, S_LEGAL = 2, S_UNPLACED = 3, S_ALIVE = 4;

// 探索の定数 (mcts_mp.py の既定値。効用の幅が 2 人用の半分なので c_puct・fpu も半分)
export const C_PUCT = 0.75;
export const FPU_REDUCTION = 0.1;
export const LAMBDA = 0.1; // 効用 = 勝率 + λ × 順位スコア

// 8 近傍 (行優先) → 縦横 2 マスのジャンプ。lv4.js・学習側と同じ並び
const DR = [-1, -1, -1, 0, 0, 1, 1, 1, -2, 2, 0, 0];
const DC = [-1, 0, 1, -1, 1, -1, 0, 1, 0, 0, -2, 2];

// ---------- 探索用の局面 ----------
// MpPos: { size, np (人数), cells: Int8Array(size*size) 0 = 空, p+1 = 席 p の石,
//          head: Int16Array(np) 席ごとの直前の一手 (r*size+c。未設置は -1),
//          elim: Int16Array(np) 席ごとの脱落時の着手数 (生存中は -1。同じ手で脱落した人は同じ値),
//          turn: 手番の席 (終局後は最後に脱落した席), winner: -1 = 対局中, ply: これまでの着手数 }

// 対局の開始局面
export function newMpPos(size, np) {
    return {
        size, np, cells: new Int8Array(size * size),
        head: new Int16Array(np).fill(-1), elim: new Int16Array(np).fill(-1),
        turn: 0, winner: -1, ply: 0,
    };
}

// rules.js の状態から MpPos を作る。脱落の着手数は rules.js が持たないので、すでに脱落した人は脱落した順の番号
// (0, 1, …) で代用する。探索の中で使うのは「生存中か」と、終局の順位 (λ の項) だけで、探索中に脱落する人の値は
// 局面の着手数 (盤上の石の数) 以降なので、すでに脱落した人より後になる。
// rules.js は詰んだ人をその場で脱落させるが、学習側 (と applyToPos) は手番が回ってきたときに脱落させる。
// 学習時と同じ局面にするため、旧ルールではまだ生き残っている人 (state.deferred) は生存中として扱う。
export function mpPosFromState(state) {
    const { size, board, lastMove, marks } = state;
    const deferred = state.deferred ?? [];
    const eliminated = state.eliminated.filter(m => !deferred.includes(m));
    const cells = new Int8Array(size * size);
    let stones = 0;
    for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
            const i = marks.indexOf(board[r][c]) + 1; // 空 (null) は 0
            cells[r * size + c] = i;
            if (i > 0) stones++;
        }
    }
    return {
        size, np: marks.length, cells,
        head: Int16Array.from(marks, m => (lastMove[m] ? lastMove[m][0] * size + lastMove[m][1] : -1)),
        elim: Int16Array.from(marks, m => eliminated.indexOf(m)),
        turn: state.turn,
        winner: state.status === 'finished' ? marks.indexOf(state.winner) : -1,
        ply: Math.max(stones, eliminated.length),
    };
}

// 席 p の合法手を out (Int16Array) に書き込み、その数を返す。out が null なら数えるだけ。
// 手番かどうか・脱落済みかどうかは問わない。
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
            // ジャンプ: 間のマスが自分以外の石 (脱落した人の石を含む)
            const mid = cells[(lr + DR[k] / 2) * size + lc + DC[k] / 2];
            if (mid === 0 || mid === p + 1) continue;
        }
        if (out) out[n] = cell;
        n++;
    }
    return n;
}

function aliveCount(pos) {
    let n = 0;
    for (let p = 0; p < pos.np; p++) if (pos.elim[p] < 0) n++;
    return n;
}

// 手番の席が cell に打った新しい局面 (engine_mp.apply_move / rules.js applyMove と同じ手順)。
// 手番を進め、合法手の無い人を脱落させる。生存者が 1 人になれば終局。
export function applyToPos(pos, cell) {
    const { np } = pos;
    const p = pos.turn;
    const cells = pos.cells.slice();
    cells[cell] = p + 1;
    const head = pos.head.slice();
    head[p] = cell;
    const elim = pos.elim.slice();
    const next = { size: pos.size, np, cells, head, elim, turn: p, winner: -1, ply: pos.ply + 1 };
    let turn = p;
    while (aliveCount(next) > 1) {
        turn = (turn + 1) % np;
        while (elim[turn] >= 0) turn = (turn + 1) % np;
        if (scanMoves(next, turn, null) > 0) break;
        elim[turn] = next.ply;
    }
    next.turn = turn;
    if (aliveCount(next) <= 1) next.winner = elim.findIndex(e => e < 0);
    return next;
}

// ---------- ネットワーク入力 (手番の席から見た相対席順) ----------
// 先頭 10 平面は 2 人用と同じ意味、その後に相対席 k = 1〜4 (k 人後に手番が来る席。脱落した席も詰めない) ごとに 5 平面:
// 石 / 駒位置 / 合法手 (今その席の手番だとした場合) / 未設置 / 生存。人数が足りない席と、脱落した席の石以外は 0。
export function encode(pos, out = new Float32Array(NUM_PLANES * pos.size * pos.size)) {
    const { size, np, cells, head, elim } = pos;
    const area = size * size;
    out.fill(0);
    const me = pos.turn;
    for (let i = 0; i < area; i++) {
        out[P_ON_BOARD * area + i] = 1;
        const v = cells[i];
        if (v === 0) {
            out[P_EMPTY * area + i] = 1;
        } else if (v === me + 1) {
            out[P_MINE * area + i] = 1;
        } else {
            out[P_OPP * area + i] = 1;
            const k = (v - 1 - me + np) % np;
            out[(NUM_BASE_PLANES + SEAT_PLANES * (k - 1) + S_STONES) * area + i] = 1;
        }
    }
    const buf = new Int16Array(4 * size);
    for (let k = 0; k < np; k++) {
        const p = (me + k) % np;
        const alive = elim[p] < 0;
        if (k > 0 && !alive) continue;
        const unplaced = head[p] < 0;
        let headPlane, legalPlane;
        if (k === 0) {
            headPlane = P_MY_HEAD;
            legalPlane = P_MY_LEGAL;
            if (unplaced) out.fill(1, P_MY_UNPLACED * area, (P_MY_UNPLACED + 1) * area);
        } else {
            const base = NUM_BASE_PLANES + SEAT_PLANES * (k - 1);
            headPlane = base + S_HEAD;
            legalPlane = base + S_LEGAL;
            out.fill(1, (base + S_ALIVE) * area, (base + S_ALIVE + 1) * area);
            if (unplaced) {
                out.fill(1, (base + S_UNPLACED) * area, (base + S_UNPLACED + 1) * area);
                out.fill(1, P_OPP_UNPLACED * area, (P_OPP_UNPLACED + 1) * area);
            }
        }
        if (head[p] >= 0) {
            out[headPlane * area + head[p]] = 1;
            if (k > 0) out[P_OPP_HEAD * area + head[p]] = 1;
        }
        const n = scanMoves(pos, p, buf);
        for (let i = 0; i < n; i++) {
            out[legalPlane * area + buf[i]] = 1;
            if (k > 0) out[P_OPP_LEGAL * area + buf[i]] = 1;
        }
    }
    return out;
}

// ---------- 効用 ----------

// 終局した局面の各席の効用: 勝者 1 + λ × 順位スコア (engine_mp.placements と同じ定義。同時に脱落した人は同順位)。
// 戻り値: 席ごとの配列 (長さ np)
export function terminalUtility(pos, lam = LAMBDA) {
    const { np, elim, winner } = pos;
    const key = Array.from(elim, e => (e < 0 ? 1 << 30 : e));
    const out = new Array(np);
    for (let p = 0; p < np; p++) {
        let worse = 0;
        let ties = 0;
        for (let q = 0; q < np; q++) {
            if (key[q] < key[p]) worse++;
            else if (key[q] === key[p] && q !== p) ties++;
        }
        out[p] = lam * (worse + ties / 2) / (np - 1);
        if (p === winner) out[p] += 1.0;
    }
    return out;
}

// ---------- MCTS ----------

function newNode(pos) {
    return {
        pos, expanded: false, n: 0,
        value: new Float32Array(pos.np), // 評価した時の各席 (絶対席) の効用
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
    let mx = -1e30;
    for (let k = 0; k < n; k++) mx = Math.max(mx, logits[node.moves[k]]);
    let total = 0;
    for (let k = 0; k < n; k++) {
        const p = Math.exp(logits[node.moves[k]] - mx);
        node.priors[k] = p; // Float32 に丸められる。合計は丸める前の値 (学習側と同じ)
        total += p;
    }
    for (let k = 0; k < n; k++) node.priors[k] /= total;
    node.expanded = true;
}

function selectChild(node, cPuct, fpuReduction) {
    const sqrtN = Math.sqrt(Math.max(node.n, 1));
    // 未訪問の子の Q は、このノードの評価での手番の人の効用から fpuReduction を引いた値
    const fpu = node.value[node.pos.turn] - fpuReduction;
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

// evaluate(pos) → Promise<{ logits: Float32Array (r*size+c), utils: 手番から見た相対席ごとの効用 (長さ np 以上) }>
// 戻り値: 根の合法手 moves と、各手の訪問回数 visits・事前確率 priors・平均効用 q (根の手番の人から見た値)。
// lv4.js の search と同じ形なので、selectionProbs / sampleIndex がそのまま使える。
export async function search(rootPos, evaluate, { sims = 128, cPuct = C_PUCT, fpuReduction = FPU_REDUCTION, lam = LAMBDA } = {}) {
    const root = newNode(rootPos);
    // 1 回目は根の展開。その後 sims 回のシミュレーションで根の子の訪問回数の合計が sims になる
    for (let sim = 0; sim <= sims; sim++) {
        const path = [];
        let node = root;
        while (node.pos.winner < 0 && node.expanded) {
            const k = selectChild(node, cPuct, fpuReduction);
            path.push([node, k]);
            if (!node.children[k]) node.children[k] = newNode(applyToPos(node.pos, node.moves[k]));
            node = node.children[k];
        }
        let v; // 絶対席ごとの効用
        if (node.pos.winner >= 0) {
            v = terminalUtility(node.pos, lam);
        } else {
            const { logits, utils } = await evaluate(node.pos);
            expand(node, logits);
            // ネットワークの出力は手番から見た相対席。絶対席に直す
            const { np, turn } = node.pos;
            v = new Array(np);
            for (let r = 0; r < np; r++) v[(turn + r) % np] = utils[r];
            for (let p = 0; p < np; p++) node.value[p] = v[p];
        }
        node.n++;
        for (let d = path.length - 1; d >= 0; d--) {
            const [parent, k] = path[d];
            parent.childN[k]++;
            parent.childW[k] += v[parent.pos.turn];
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
        // 根の手番の人から見た局面の評価値。探索なし (sims = 0) ならネットワークの評価そのもの
        rootValue: sumN > 0 ? sumW / sumN : root.value[rootPos.turn],
    };
}

// ---------- ネットワーク (ONNX) ----------

// 勝率: 生存中の席だけで softmax。席は手番から見た相対席 (席 0 = 手番の人)。
// 効用 = 勝率 + λ × 順位スコア。戻り値は長さ np の配列
export function utilitiesFromOutputs(pos, win, placement, lam = LAMBDA) {
    const { np, elim, turn } = pos;
    const alive = Array.from({ length: np }, (_, r) => elim[(turn + r) % np] < 0);
    let mx = -Infinity;
    for (let r = 0; r < np; r++) if (alive[r]) mx = Math.max(mx, win[r]);
    let total = 0;
    const e = Array.from({ length: np }, (_, r) => {
        const x = alive[r] ? Math.exp(win[r] - mx) : 0;
        total += x;
        return x;
    });
    return e.map((x, r) => x / total + lam * placement[r]);
}

// 形勢バー用: ネットの勝率ロジット win (相対席) から、各席 (絶対席) の推定勝率 (合計 1、順位スコアは足さない) を出す。
// 脱落した席と、置けるマスが無い席は 0。MpPos は旧ルール (手番が回ってきたら脱落) なので、rules.js ではすでに脱落した人
// (state.deferred) や、残り 2 人で自分を詰ませた人も「生存中」だが、置けるマスは増えないので勝つことはない。
// calibration: 較正の値 { temperature, moverBias } (winrate.js の mpCalibration)。省略するとネットそのまま
export function seatWinProbs(pos, win, { temperature = 1, moverBias = 0 } = {}) {
    const { np, elim, turn } = pos;
    const seats = Array.from({ length: np }, (_, p) => p);
    const canWin = seats.map(p => elim[p] < 0 && scanMoves(pos, p, null) > 0);
    const logit = p => (win[(p - turn + np) % np] + (p === turn ? moverBias : 0)) / temperature;
    const mx = Math.max(...seats.filter(p => canWin[p]).map(logit));
    const e = seats.map(p => (canWin[p] ? Math.exp(logit(p) - mx) : 0));
    const total = e.reduce((a, b) => a + b, 0);
    return e.map(x => x / total);
}

// ort のセッションから evaluate 関数を作る。ort は ort.Tensor を持つ名前空間 (ブラウザでは window.ort)。
export function makeEvaluator(session, ort, lam = LAMBDA) {
    return async (pos) => {
        const input = new ort.Tensor('float32', encode(pos), [1, NUM_PLANES, pos.size, pos.size]);
        const out = await session.run({ input });
        return { logits: out.policy.data, win: out.win.data, utils: utilitiesFromOutputs(pos, out.win.data, out.placement.data, lam) };
    };
}
