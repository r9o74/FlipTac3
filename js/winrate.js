// 形勢 (勝率) の推定: αβ の解析結果 (AlphaBeta.analyze) を、手番のプレイヤーが勝つ確率に変換する。
// 係数は training/tools/winrate_fit.py が、不完全なプレイヤー同士の対局の実際の勝敗に当てはめたもの
// (js/winrate-params.js に書き出される)。モデルの説明は winrate_fit.py の先頭を参照。
//   読み切っていない局面: P = sigmoid(w · 特徴量)。係数は 0 以上なので、評価値が良いほど勝率が高い
//   読み切った局面: 完全読みで勝ちでも人間が勝ち切れるとは限らないので、決着までの手数 d が多いほど 50% に近づける
//     P(勝つ側が勝つ) = sigmoid(max(0, a + b * g(d)))

import { WINRATE_PARAMS } from './winrate-params.js';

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
