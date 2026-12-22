// サーバーが代わりに打つ手を選ぶ (持ち時間切れ・退出した席・CPU の手が届かないとき。純粋関数)
//
// 自滅手 (打った後、相手が次の手番にどこに置いても自分の負けが決まる手) を除いた中から、ランダムに選ぶ。
// 自滅手しか無ければ、打てる手すべてから選ぶ。
// (典型は自分の置ける場所を無くす手。3 人以上ではその場で脱落し、残り 2 人なら相手が何か打った時点で負けになる: rules.js の applyMove)
// 「負け」は、自分が脱落する (終局なら自分が勝者でない) こと。

import { applyMove, currentMark, getValidMoves } from '../../js/rules.js';

export function isSuicidal(state, r, c) {
    const mover = currentMark(state);
    const lost = s => (s.status === 'finished' ? s.winner !== mover : s.eliminated.includes(mover));
    const next = applyMove(state, r, c);
    if (lost(next)) return true;
    if (next.status === 'finished') return false;
    return getValidMoves(next, currentMark(next)).every(([or, oc]) => lost(applyMove(next, or, oc)));
}

// random: 0 以上 1 未満の数を返す関数
export function pickAutoMove(state, random) {
    const moves = getValidMoves(state, currentMark(state));
    const safe = moves.filter(([r, c]) => !isSuicidal(state, r, c));
    const pool = safe.length > 0 ? safe : moves;
    return pool[Math.floor(random() * pool.length)];
}
