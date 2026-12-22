// 形勢 (勝率) の推定: αβ の解析結果 (AlphaBeta.analyze) を、手番のプレイヤーが勝つ確率に変換する。
// 係数は training/tools/winrate_fit.py が、不完全なプレイヤー同士の対局の実際の勝敗に当てはめたもの
// (js/winrate-params.js に書き出される)。モデルの説明は winrate_fit.py の先頭を参照。
//   読み切っていない局面: P = sigmoid(w · 特徴量)。係数は 0 以上なので、評価値が良いほど勝率が高い
//   読み切った局面: 完全読みで勝ちでも人間が勝ち切れるとは限らないので、決着までの手数 d が多いほど 50% に近づける
//     P(勝つ側が勝つ) = sigmoid(max(0, a + b * g(d)))

//
// 画面に出す勝率は、較正の後に仕上げをする (2 人用と多人数用で共通の boundProbs): 決着までは 1 人の勝率を上限までにする。
// 2 人用はさらに、分断されて明らかに狭い側を下限にする (confinedSide)。

import { WINRATE_PARAMS } from './winrate-params.js';
import { WINRATE_MP_PARAMS } from './winrate-mp-params.js';
import { WIN_PROB } from './gameConfig.js';

export const ANALYSIS_BUDGET = WINRATE_PARAMS.budget;

// training/tools/winrate_fit.py の UNSOLVED_FEATURES / SOLVED_FORMS と同じ定義
// last, prev: 最後とその 1 つ前の深さの評価値、e: 空きマス数、k: 最後に完了した深さ
const sq = v => Math.sign(v) * Math.sqrt(Math.abs(v)); // 符号つき平方根
const oddEven = (last, prev, k) => (k % 2 === 1 ? [last, prev] : [prev, last]);
const UNSOLVED_FEATURES = {
    'last': (last, prev, e, k) => [last],
    'avg': (last, prev, e, k) => [(last + prev) / 2],
    'avg/sqrt(e)': (last, prev, e, k) => [(last + prev) / 2 / Math.sqrt(e + 1)],
    'avg,avg/sqrt(e)': (last, prev, e, k) => [(last + prev) / 2, (last + prev) / 2 / Math.sqrt(e + 1)],
    'oe': (last, prev, e, k) => oddEven(last, prev, k),
    'oe,oe/sqrt(e)': (last, prev, e, k) => {
        const [vo, ve] = oddEven(last, prev, k);
        const r = Math.sqrt(e + 1);
        return [vo, ve, vo / r, ve / r];
    },
    'sq(avg)': (last, prev, e, k) => [sq((last + prev) / 2)],
    'sq(avg),sq(avg)/sqrt(e)': (last, prev, e, k) => [sq((last + prev) / 2), sq((last + prev) / 2) / Math.sqrt(e + 1)],
    'avg,sq(avg),avg/sqrt(e),sq(avg)/sqrt(e)': (last, prev, e, k) => {
        const avg = (last + prev) / 2;
        const r = Math.sqrt(e + 1);
        return [avg, sq(avg), avg / r, sq(avg) / r];
    },
};
const SOLVED_FORMS = {
    lin: d => d,
    inv: d => 1 / d,
    log: d => Math.log(d),
};

// 係数を較正したサイズ。それ以外 (対人戦の 3 や偶数) は最も近いサイズの係数を使う
export const CALIBRATED_SIZES = Object.keys(WINRATE_PARAMS.sizes).map(Number).sort((a, b) => a - b);

export function paramsFor(size) {
    const nearest = CALIBRATED_SIZES.reduce((a, b) => (Math.abs(b - size) < Math.abs(a - size) ? b : a));
    return { size: nearest, calibrated: nearest === size, ...WINRATE_PARAMS.sizes[String(nearest)] };
}

const sigmoid = z => 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));

// a: AlphaBeta.analyze の結果 ({ value, prev, depth, solved })、empties: 空きマス数 → 手番のプレイヤーが勝つ確率
export function moverWinProb(size, a, empties) {
    const params = paramsFor(size);
    if (a.solved) {
        const sign = a.value > 0 ? 1 : -1;
        const [ca, cb] = params.solved[sign > 0 ? '+' : '-'];
        return sigmoid(sign * Math.max(0, ca + cb * SOLVED_FORMS[WINRATE_PARAMS.solved_form](a.depth)));
    }
    const x = UNSOLVED_FEATURES[WINRATE_PARAMS.unsolved](a.value, a.prev, empties, a.depth);
    let z = 0;
    for (let i = 0; i < x.length; i++) z += params.w[i] * x[i];
    return sigmoid(z);
}

// ---------- 3 人以上の較正 ----------
// 多人数のネットの勝率出力は、そのままでは自信過剰なので、温度で割ってから softmax する (lv4-mp.js の seatWinProbs)。
// サイズによっては手番の席を高く見積もるので、割る前に手番の席のロジットに moverBias を足す (7×7 だけ)。
// どちらも training/tools/winrate_mp_fit.py が、人間の代わりの打ち手の対局の実際の勝敗に当てはめたもの。
// 較正していないサイズは最も近いサイズの値を使う。戻り値: { temperature, moverBias }
export function mpCalibration(size) {
    const sizes = Object.keys(WINRATE_MP_PARAMS.sizes).map(Number).sort((a, b) => a - b);
    const nearest = sizes.reduce((a, b) => (Math.abs(b - size) < Math.abs(a - size) ? b : a));
    const { temperature, moverBias } = WINRATE_MP_PARAMS.sizes[String(nearest)];
    return { temperature, moverBias };
}

// ---------- 人数の換算 ----------

// 残り n 人の局面の勝率 p を、2 人戦の尺度に換算する: 等分 (1/n) が 50% になる (n = 2 ならそのまま)。
// 形勢バーの明るさ・逆転などの演出・手の分類は、この値を 2 人戦と同じ基準にかける
export function evenProb(p, n) {
    return n > 2 ? p * (n - 1) / (p * (n - 1) + (1 - p)) : p;
}

// 脱落していない人数
export const aliveCount = state => state.marks.length - state.eliminated.length;

// ---------- 仕上げ ----------

// probs: 席ごとの勝率 (合計 1)、alive: 席ごとの、脱落していないか。脱落した席は 0 にし、残っている n 人は
// 下限 (1 - max) / (n - 1) 以上にする (= 1 人の勝率は max 以下)。下限に満たない分は、他の人から比例して引く。
export function boundProbs(probs, alive, max = WIN_PROB.max) {
    const n = alive.filter(Boolean).length;
    if (n < 2) return probs.map((_, i) => (alive[i] ? 1 : 0));
    const floor = (1 - max) / (n - 1);
    const low = new Set(); // 下限に張り付く席
    for (;;) {
        const free = probs.map((p, i) => (alive[i] && !low.has(i) ? p : 0));
        const sum = free.reduce((a, b) => a + b, 0);
        const scale = (1 - low.size * floor) / sum;
        const under = free.flatMap((p, i) => (alive[i] && !low.has(i) && p * scale < floor ? [i] : []));
        if (under.length === 0) return probs.map((_, i) => (!alive[i] ? 0 : low.has(i) ? floor : free[i] * scale));
        for (const i of under) low.add(i);
    }
}

// ---------- 2 人用: 分断の判定 ----------
// pos: { size, cells (r*size+c。0 = 空 / 1 = 先手 / 2 = 後手), head, turn } (lv4.js の posFromState)

const STEPS = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1], [-2, 0], [2, 0], [0, -2], [0, 2]];

// 席 p がこの先たどり着ける空きマス (今いるマスは含まない)。ジャンプの踏み台は、相手の石か、相手がたどり着ける空きマス (other)
function reachable(pos, p, other) {
    const { size, cells, head } = pos;
    const seen = new Set();
    if (head[p] >= 0) {
        seen.add(head[p]);
    } else {
        for (let i = 0; i < size * size; i++) {
            const r = Math.floor(i / size);
            const c = i % size;
            if (cells[i] === 0 && (r === 0 || c === 0 || r === size - 1 || c === size - 1)) seen.add(i);
        }
    }
    for (const cell of seen) { // 走査中に足したマスも順に調べる
        const r = Math.floor(cell / size);
        const c = cell % size;
        for (const [dr, dc] of STEPS) {
            const nr = r + dr;
            const nc = c + dc;
            if (nr < 0 || nc < 0 || nr >= size || nc >= size) continue;
            const next = nr * size + nc;
            if (cells[next] !== 0 || seen.has(next)) continue;
            if (Math.abs(dr) === 2 || Math.abs(dc) === 2) {
                const mid = (r + dr / 2) * size + c + dc / 2;
                if (!(cells[mid] === 2 - p || (cells[mid] === 0 && other.has(mid)))) continue;
            }
            seen.add(next);
        }
    }
    seen.delete(head[p]);
    return seen;
}

// 2 人のたどり着けるマスが重ならず、広い側が狭い側の WIN_PROB.confinedRatio 倍以上あるとき、狭い側の席 (0 / 1)。
// それ以外は -1。この条件なら、人間の代わりの打ち手の対局で狭い側が勝つのは 9% 以下 (training/README.md)
export function confinedSide(pos) {
    let a = new Set();
    let b = new Set();
    for (;;) { // 相手の行けるマスが増えると踏み台も増えるので、変わらなくなるまで繰り返す
        const na = reachable(pos, 0, b);
        const nb = reachable(pos, 1, na);
        if (na.size === a.size && nb.size === b.size) break;
        a = na;
        b = nb;
    }
    for (const cell of a) if (b.has(cell)) return -1;
    if (a.size > b.size && a.size >= WIN_PROB.confinedRatio * b.size) return 1;
    if (b.size > a.size && b.size >= WIN_PROB.confinedRatio * a.size) return 0;
    return -1;
}

// 画面に出す 2 人用の勝率 (手番のプレイヤーが勝つ確率)。a: AlphaBeta.analyze の結果、pos: その局面
export function shownMoverProb(a, pos) {
    let empties = 0;
    for (const v of pos.cells) if (v === 0) empties++;
    let p = moverWinProb(pos.size, a, empties);
    const narrow = confinedSide(pos);
    // まれに狭い側が勝ちと読み切ることがある。そのときは読み切りを優先する
    const solvedWinner = a.solved ? (a.value > 0 ? pos.turn : 1 - pos.turn) : -1;
    if (narrow >= 0 && narrow !== solvedWinner) p = narrow === pos.turn ? 0 : 1;
    return boundProbs([p, 1 - p], [true, true])[0];
}
