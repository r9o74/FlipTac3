// 演出の順番と時間 (仕様: 演出_仕様.md)。要素やクラスの付け外しは ui.js、時間は gameConfig.js の FX。
//   着手 → とどめ (相手を詰ませたとき) → 脱落 (1 人ずつ、少しずつずらして。最後に置いたマスに ひび (小) → ひび (大) → 砕ける)
//   → 勝敗 (終局したとき)
//   2 人戦では、形勢の解析が届いた後に 逆転 / クリティカル / チャンス のどれか 1 つが割り込むことがある
// 演出のあいだ main.js は入力を止めて待つ。isAlive() が false (メニューに戻った・やり直した) になったら途中でやめる。

import * as ui from './ui.js';
import * as haptics from './haptics.js';
import { FX } from './gameConfig.js';

const pause = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// 着手の後の演出 (とどめ → 脱落)。脱落した人がいなければ何もしない。
//   state: 着手後の局面 (rules.js の applyMove の結果)。move: 置いたマス [行, 列]。mover: 置いた人のマーク
//   takenByCpu: CPU のとどめで人間が詰まされたか (振動を変える)
//   onOut(mark): 砕け散る瞬間に呼ぶ (main.js が HUD の OUT と脱落色を表示する)
export async function afterMove({ state, move, mover, takenByCpu, isAlive, onOut }) {
    const out = state.lastEvent.eliminated;
    if (out.length === 0) return;

    // とどめ: 自分以外の誰かを詰ませた手 (自分だけが詰んだ自滅の手では出さない)
    if (out.some(m => m !== mover)) {
        if (!await finisher(move, mover, takenByCpu, isAlive)) return;
    }

    const { staggerMs } = FX.elimination;
    await Promise.all(out.map((mark, i) => eliminate(state, mark, i * staggerMs, i === 0, isAlive, onOut)));
}

// とどめ: 叩きつけた瞬間 (ヒットストップが明けたとき) に色が 2 回反転して画面全体が揺れ、
// 叩きつけて縮み終わると色が抜けて白黒に (打ったマスだけ色が残る)。脱落の演出が始まるところで色が戻る。
// 途中でやめたら false
async function finisher(move, mover, takenByCpu, isAlive) {
    const { hitStopMs, slamMs, totalMs, invertMs, screenQuakeMs, screenQuakePx } = FX.finisher;
    ui.fxFinisher(move[0], move[1], mover);
    haptics.play(takenByCpu ? 'finisherTaken' : 'finisher');
    await pause(hitStopMs);
    if (!isAlive()) return false;

    ui.fxInvertHit({ invertMs, quakeMs: screenQuakeMs, quakePx: screenQuakePx });
    await pause(slamMs);
    if (!isAlive()) return false;

    ui.fxSwingMono(true, move, mover);
    await pause(Math.max(0, totalMs - hitStopMs - slamMs));
    if (!isAlive()) return false;

    ui.fxSwingMono(false);
    return true;
}

// 1 人分の脱落: 置けないことを見せる (● の周りが震える)。その間に最後に置いたマス (●) に ひび (小) → ひび (大)
// → その人のマスが全部砕け散る (● はひびと同じ割れ目で。砕ける瞬間に色が 1 回反転して画面全体が揺れる) → 脱落色で残る。
//   first: 同じ手で脱落した人のうち最初の 1 人か (色の反転と画面の揺れは最初の 1 人だけ)
async function eliminate(state, mark, delay, first, isAlive, onOut) {
    const { stuckMs, crackSmallAtMs, crackLargeAtMs, shatterAtMs, shatterMs, reducedFadeMs } = FX.elimination;
    if (delay > 0) await pause(delay);
    if (!isAlive()) return;

    const last = state.lastMove[mark];
    if (last) ui.fxStuck(neighbors(state.size, last));
    else ui.fxChipShake(mark);
    haptics.play('stuck');
    if (last) {
        await pause(crackSmallAtMs);
        if (!isAlive()) return;
        ui.fxCrack(last, 1);
        haptics.play('crack');
        await pause(crackLargeAtMs - crackSmallAtMs);
        if (!isAlive()) return;
        ui.fxCrack(last, 2);
        haptics.play('crackBig');
        await pause(shatterAtMs - crackLargeAtMs);
    } else {
        await pause(stuckMs);
    }
    if (!isAlive()) return;

    // 破片は今の見た目を複製するので、脱落色に描き替える (onOut) より先に作る
    const cells = cellsOf(state, mark);
    ui.fxShatter(cells);
    if (first && cells.length > 0) {
        const { invertMs, screenQuakeMs, screenQuakePx } = FX.elimination;
        ui.fxInvertHit({ invertMs, quakeMs: screenQuakeMs, quakePx: screenQuakePx }, true);
    }
    haptics.play('shatter');
    onOut(mark);
    await pause(ui.reducedMotion() ? reducedFadeMs : shatterMs);
}

function neighbors(size, [r, c]) {
    const out = [];
    for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
            const rr = r + dr;
            const cc = c + dc;
            if ((dr || dc) && rr >= 0 && cc >= 0 && rr < size && cc < size) out.push([rr, cc]);
        }
    }
    return out;
}

function cellsOf(state, mark) {
    const out = [];
    state.board.forEach((row, r) => row.forEach((v, c) => { if (v === mark) out.push([r, c]); }));
    return out;
}

// 勝敗の演出。終わったら (または画面を触ったら) 戻る。この後に main.js が結果ダイアログを出す。
//   勝ち: 勝者のマークが波のように光り、形勢バーが 100% まで伸びる (溜め) → 満タンで太く光って震え、火花と「100%」
//         (HUD の勝者は WIN!) → 盤面中央の文字・画面の光・花火
//   負け: 盤面とバーが暗くなり、文字が静かに出る
//   lastMove: 最後に置かれたマス。title / titleMark: 盤面中央の文字とその色 (結果ダイアログのタイトルと同じ)
//   lose: 人間が 1 人の対局で、その人が負けた
//   (title は盤面中央の文字。ボタンはこの後に ui.showResultActions で同じ文字の下に出す)
//   onGaugeFull(): 形勢バーが満タンになる瞬間に呼ぶ (main.js が HUD に WIN! を出す)。onBanner(): 文字が出る瞬間 (効果音用)
export async function result({ state, lastMove, title, titleMark, lose, isAlive, onGaugeFull, onBanner }) {
    const { gaugeFillMs, bannerDelayMs, loseBannerDelayMs, actionsDelayMs } = FX.result;
    const timers = [];
    const later = (ms, fn) => timers.push(setTimeout(() => { if (isAlive()) fn(); }, ms));
    let gaugeShown = false;
    let bannerShown = false;
    const gaugeFull = (burst) => {
        gaugeShown = true;
        ui.fxGaugeFull(burst);
        if (burst) haptics.play('gaugeFull');
        onGaugeFull();
    };
    const banner = () => {
        bannerShown = true;
        if (lose) {
            ui.fxBanner(title, titleMark, { lose: true });
            haptics.play('lose');
        } else {
            ui.fxBanner(title, titleMark);
            ui.fxScreenFlash(state.winner);
            ui.fxFireworks(state.winner);
            haptics.play('win');
        }
        onBanner();
    };

    ui.fxGaugeFill(state.marks, state.winner, lose);
    if (lose) {
        ui.fxLoseFade();
        later(loseBannerDelayMs, banner);
    } else {
        ui.fxWinWave(state, state.winner, lastMove);
        later(gaugeFillMs, () => gaugeFull(true));
        later(bannerDelayMs, banner);
    }
    // 文字が出てから actionsDelayMs 経つか、触って飛ばしたら戻る (この後に main.js がボタンを出す)。
    // 飛ばしたときは、まだの演出を最後の見た目にする (バーは満タンの見た目だけ。文字は出す)
    const skipped = await waitOrTap((lose ? loseBannerDelayMs : bannerDelayMs) + actionsDelayMs);
    timers.forEach(clearTimeout);
    if (skipped && isAlive()) {
        if (!lose && !gaugeShown) gaugeFull(false);
        if (!bannerShown) banner();
    }
}

// 逆転の演出 (人間が打った手で、その人の勝率が大きく上がって不利から有利に変わったとき。判定は main.js)。
//   色の反転 (2 回) と画面の揺れ → 白黒の中、REVERSAL! と形勢バーが伸びる → 伸びきってバーが太く光って震え、
//   火花と「+NN%」→ 色が戻る。終わったら戻る (main.js はそれまで CPU の手と人間の入力を止める)。
//   marks: 盤面のマーク。mover: 打った人。move: 打ったマス (調整用パネルから試すときは null でよい)
//   probs: 打った後の勝率 { マーク: 0〜1 }。gain: 上がった勝率 (0〜1)
export async function swing({ marks, mover, move, probs, gain, isAlive }) {
    const { invertMs, fillMs, holdMs } = FX.swing;
    const reduced = ui.reducedMotion();
    haptics.play('swingHit');
    ui.fxInvertHit(FX.swing);
    await pause(reduced ? 0 : invertMs);
    if (!isAlive()) return;

    ui.fxSwingMono(true, move, mover);
    ui.fxSwingText(mover);
    ui.fxSwingBar(marks, mover, probs);
    await pause(fillMs);
    if (!isAlive()) return;

    ui.fxSwingBurst(marks, mover, probs, gain);
    haptics.play('swingBurst');
    await pause(holdMs);
    if (!isAlive()) return;
    ui.fxSwingEnd();
}

// クリティカルの演出 (好手と悪手に分かれる局面で、人間が好手を選んだとき。判定は main.js)。
//   盤面が暗くなって打ったマスだけが光り、選ばなかった悪手のマスに 🚫 が並ぶ → 光の筋が走って CRITICAL! が叩きつけられる
//   → 盤面の明るさが戻る。終わったら戻る (main.js はそれまで CPU の手と人間の入力を止める)。
//   move: 打ったマス (調整用パネルから試すときは null でもよい)。bad: 選ばなかった悪手のマス [[行, 列], …]
export async function critical({ move, bad, isAlive }) {
    const { slashDelayMs, holdMs } = FX.critical;
    haptics.play('critical');
    ui.fxCriticalStart(move, bad);
    await pause(slashDelayMs);
    if (!isAlive()) return;

    ui.fxCriticalSlash(move, bad.length);
    await pause(holdMs);
    if (!isAlive()) return;
    ui.fxCriticalEnd();
}

// チャンスの演出 (クリティカルの逆。相手の手の後、プレイヤーに逆転のチャンスが来たとき。判定は main.js)。
//   盤面が 2 回脈打ち (鼓動) 金色の枠が光る (① なら相手の手に ?? と形勢バーに「+NN%」) → CHANCE! と理由 → 枠の光が消える。
//   終わったら戻る (main.js はそれまで CPU の手と人間の入力を止める)。
//   marks: 盤面のマーク。player: チャンスが来た人 (次の手番)。oppMove: 相手が打ったマス (調整用パネルから試すときは null でもよい)
//   blunder: パターン ① (相手の悪手) か。gain: ① で上がった勝率。probs: 相手が打った後の勝率 { マーク: 0〜1 }
export async function chance({ marks, player, oppMove, blunder, gain, probs, isAlive }) {
    const { textDelayMs, holdMs } = FX.chance;
    haptics.play('chance');
    ui.fxChanceStart({ marks, player, oppMove, blunder, gain, probs });
    await pause(textDelayMs);
    if (!isAlive()) return;

    ui.fxChanceText(blunder);
    await pause(holdMs);
    if (!isAlive()) return;
    ui.fxChanceEnd();
}

// ms 経つか、画面を触る (キーを押す) まで待つ。触ったら true、時間切れなら false
function waitOrTap(ms) {
    return new Promise((resolve) => {
        const done = (value) => {
            clearTimeout(timer);
            document.removeEventListener('pointerdown', onTap, true);
            document.removeEventListener('keydown', onTap, true);
            resolve(value);
        };
        const onTap = () => done(true);
        const timer = setTimeout(() => done(false), ms);
        document.addEventListener('pointerdown', onTap, true);
        document.addEventListener('keydown', onTap, true);
    });
}
