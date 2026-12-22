// 設定管理とゲーム進行の制御 (コントローラ)

import { createState, currentMark, isValidMove, getValidMoves, applyMove, MARKS } from './rules.js';
import { chooseMove, loadModel, loadLv4, loadMp, hasMp, analyzePosition, analyzeMpPosition } from './ai.js';
import { requestAnalysis, createReview, isReversal, judgeCritical, judgeChance, toEval } from './analysis.js';
import { evenProb, aliveCount } from './winrate.js';
import { initAnalysisView, openAnalysis, closeAnalysis, requestRender as renderAnalysis } from './analysis-view.js';
import * as sound from './sound.js';
import * as haptics from './haptics.js';
import * as fx from './fx.js';
import { GAME, CPU, FX } from './gameConfig.js';
import {
    sanitize, setPlayers, toggleSeat, stepLevel, setSize, activeSeats, requiredModels, modelsFor, levelsAt, effectiveLevel, menuView,
} from './settings.js';
import * as ui from './ui.js';
import * as online from './online.js';
import { ERRORS, ONLINE_SIZE_MAX, ONLINE_SIZE_MIN, normalizeCode, startBlocker } from './online-protocol.js';

const STORAGE_KEY = 'fliptac.settings';

// ---------- 設定 ----------
// 設定の形と規則 (人数・席ごとのプレイヤー/CPU とレベル・盤面サイズの制限) は settings.js

function loadSettings() {
    try {
        const raw = JSON.parse(localStorage.getItem(STORAGE_KEY));
        if (raw && typeof raw === 'object') return sanitize(raw);
    } catch (err) { /* 使えない環境では既定値 */ }
    return sanitize({});
}

function saveSettings() {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    } catch (err) { /* 保存できなくても動作は継続 */ }
}

let settings = loadSettings();

function updateMenu() {
    ui.renderMenu(menuView(settings, levelLabel));
}

// next: 新しい設定 (settings.js の操作の結果)
function changeSettings(next) {
    settings = next;
    saveSettings();
    updateMenu();
}

// ---------- ゲーム進行 ----------

let sessionId = 0;
let starting = false;
// { state, seats: { マーク: { cpu, level, remote: オンライン対戦の他の人の席か, left: 退出した席, connected: つながっている } }, shownOut: 脱落の演出が済んだマーク (HUD の OUT と盤面の脱落色に使う),
//   winShown: 勝利の演出で形勢バーが満タンになった (HUD の勝者に WIN! を出す),
//   movers: 各手を打ったマーク (moves と同じ並び), probs: 局面ごとの勝率 { マーク: 0〜1 } (添字は着手数),
//   alive: 局面ごとの、脱落していない人数 (添字は着手数), barProbs: 形勢バーに出す最新の勝率 (終局後は null),
//   pendingAnalysis: 最新の局面の解析 (結果とクリティカルの判定を処理し終えたら解決する),
//   swingFx: 流れている逆転・クリティカル・チャンスの演出 (終わったら解決する), criticalPly: 最後にクリティカルを流した着手数,
//   chance: 流したチャンスの演出 { player: チャンスが来た人, prob: そのときの勝率, ownPlies: その後のその人の手の着手数 (最大 FX.swing.afterChance.moves 個) } (逆転の追加条件に使う),
//   effectPly: 最後に逆転・クリティカル・チャンスのどれかを流した着手数 (1 つの手で 2 つ流さないため),
//   isCpu: 人間 1 人 vs CPU 1 人の 2 人戦か (形勢グラフ・分析で「あなた」「CPU」と呼ぶ)、humanMark / cpuMark: isCpu のときのマーク、
//   humans: 人間の席の数, locked, finishing,
//   moves: 手順 ([行, 列] の並び), cache: 局面の解析結果 (analysis.js の requestAnalysis), result: 勝敗の文字とボタンの表示,
//   review: 対局分析 (analysis.js の createReview。ANALYZE を押したときに作る),
//   online: オンライン対戦の接続 (下の「オンライン対戦」の session。ローカルの対局なら null) }
let game = null;

const pause = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// CPU が使うモデルを読み込む (種類は settings.js の requiredModels)
const MODEL_LOADERS = { lv3: loadModel, lv4: loadLv4, mp: loadMp };
const loadModelsFor = (levels, size) => Promise.all(modelsFor(levels).map(m => MODEL_LOADERS[m](size)));

// ボタンを押したときの効果音と振動
function press() {
    sound.play('button');
    haptics.play('button');
}

async function startGame() {
    if (starting) return;
    starting = true;
    sound.play('button');
    sound.play('start');
    haptics.play('start');

    const models = requiredModels(settings);
    if (models.length > 0) {
        ui.setStartLoading(true);
        try {
            await Promise.all(models.map(m => MODEL_LOADERS[m](settings.size)));
        } catch (err) {
            console.error(err);
            ui.showMessage('MODEL LOAD ERROR', `AIモデルの読み込みに失敗しました。\n${err.message}`);
            return;
        } finally {
            ui.setStartLoading(false);
            starting = false;
        }
    }
    starting = false;
    beginGame();
}

// 対局の構成: { size, seatList: [{ mark, cpu, level, remote }] (席の順), online: オンライン対戦の session (ローカルなら null) }
function localSetup() {
    return { size: settings.size, seatList: activeSeats(settings), online: null };
}

// moves: 途中まで打たれた手順 (オンライン対戦で席に戻ったとき)。演出なしで盤面に置いてから始める
function beginGame(setup = localSetup(), moves = []) {
    sessionId++;
    closeAnalysis();
    ui.clearFx();
    const { size, seatList } = setup;
    const state = createState(size, seatList.length);
    const seats = {};
    for (const { mark, cpu, level, remote = false, left = false, connected = true } of seatList) {
        seats[mark] = { cpu, level, remote, left, connected };
    }
    const cpuMarks = seatList.filter(x => x.cpu).map(x => x.mark);
    const humanMarks = seatList.filter(x => !x.cpu && !x.remote).map(x => x.mark);
    const isCpu = seatList.length === 2 && cpuMarks.length === 1;
    game = {
        state, seats, isCpu, locked: false, finishing: false, shownOut: [], winShown: false,
        humanMark: isCpu ? humanMarks[0] : null, cpuMark: isCpu ? cpuMarks[0] : null, humans: humanMarks.length,
        moves: [], cache: new Map(), result: null, review: null,
        movers: [], probs: [], alive: [], barProbs: null, pendingAnalysis: null, swingFx: null, criticalPly: null, effectPly: null, chance: null,
        online: setup.online,
    };

    for (const [r, c] of moves) {
        game.movers.push(currentMark(game.state));
        game.state = applyMove(game.state, r, c);
        game.moves.push([r, c]);
    }
    game.shownOut = [...game.state.eliminated];

    ui.buildBoard(size);
    ui.showScreen('game');
    ui.setNetStatus('');
    render();
    renderClock();
    onPositionChanged(true);
    if (game.state.status === 'finished') finishGame(moves.at(-1));
    else startTurn();
}

// 手番の始まり: CPU なら考えさせ、人間なら置けるマスを光らせる (オンライン対戦は startOnlineTurn)
function startTurn() {
    if (game.online) {
        startOnlineTurn();
    } else if (isCpuTurn()) {
        runCpuTurn();
    } else {
        game.locked = false;
        render();
        ui.fxHints(game.state, currentMark(game.state));
    }
}

function isCpuTurn() {
    return game.state.status === 'playing' && game.seats[currentMark(game.state)].cpu;
}

// オンライン対戦の相手の手番か
function isRemoteTurn() {
    return game.state.status === 'playing' && game.seats[currentMark(game.state)].remote;
}

// この端末で操作する人の席か (CPU でもオンラインの相手でもない)
function isLocalHuman(mark) {
    const seat = game.seats[mark];
    return !seat.cpu && !seat.remote;
}

// ---------- 形勢 (形勢バーと調整用パネルの形勢グラフ) ----------
// 各局面の各マークの推定勝率を形勢バーに表示する。最新の局面の結果が届くまでは 1 つ前の局面の形勢を表示する。
//   2 人対戦: 解析用の Worker で αβ 解析する (結果は局面の順に返る)
//   3 人以上: 多人数のネットの勝率出力を使う (モデルがあるサイズだけ。他のサイズではバーを出さない)
// 逆転・クリティカル・チャンスの判定は、残り人数の等分を 50% とした勝率 (winrate.js の evenProb) で、人数によらず同じ基準にかける

function stoneCount(state) {
    let n = 0;
    for (const row of state.board) for (const v of row) if (v !== null) n++;
    return n;
}

// 局面 (着手) が変わるたびに呼ぶ。newGame: 対局の開始局面
//   played: 直前の着手 { before: 打つ前の局面, move: [行, 列] } (クリティカルの判定に使う。開始局面では無い)
function onPositionChanged(newGame = false, played = null) {
    notifyDebug(newGame);
    analyzeCurrent(newGame, played);
}

// 人数に合わせた解析 (対局分析と共通)
function analyzeAny(state, opts) {
    return state.marks.length > 2 ? analyzeMpPosition(state) : analyzePosition(state, opts);
}

const canAnalyze = state => state.marks.length === 2 || hasMp(state.size);

function analyzeCurrent(newGame, played) {
    const { state } = game;
    game.pendingAnalysis = null;
    if (!canAnalyze(state)) {
        ui.renderAdvantage(state.marks, null);
        return;
    }
    const ply = stoneCount(state);
    if (newGame) {
        game.advantagePly = -1;
        game.barProbs = Object.fromEntries(state.marks.map(m => [m, 1 / state.marks.length]));
        showAdvantage(game);
    }
    if (state.status === 'finished') {
        // 終局の形勢 (100%) は、勝敗の演出の中でバーを伸ばして見せる (fx.js の result)。それまでは 1 つ前の形勢のまま
        game.advantagePly = ply;
        game.barProbs = null;
        return;
    }
    const token = sessionId;
    const current = game;
    current.alive[ply] = aliveCount(state);
    // 対局分析で使い回せるよう、結果は局面ごとに game.cache に残す
    game.pendingAnalysis = requestAnalysis(current.cache, state, s => analyzeAny(s, { newGame })).then((result) => {
        if (token !== sessionId || current !== game) return; // メニュー復帰・リプレイ後の古い結果は捨てる
        const probs = toEval(state, result).prob;
        const found = state.marks.length > 2 ? { probs } : { result }; // 調整用パネルに渡す形
        current.lastAnalysis = { ply, ...found };
        debugCall('onAnalysis', { gameId: token, ply, ...found });
        current.probs[ply] = probs; // 結果は局面の順に届くので、1 つ前の局面の勝率はもうある
        if (ply < current.advantagePly) return;
        current.advantagePly = ply;
        current.barProbs = probs;
        const swing = reversalAt(current, ply, probs);
        if (swing) playSwing(current, swing, probs, ply);
        else showAdvantage(current);
    }).then(async () => {
        if (!played) return;
        await criticalAt(current, ply, played, token);
        await chanceAt(current, ply, played, token);
    }).catch((err) => {
        console.error('形勢の解析:', err);
        if (token === sessionId) debugCall('onAnalysis', { gameId: token, ply, error: true });
    });
}

// 脱落が出た手では、砕ける演出で OUT が表示されるまで (afterMove の onOut)、バーを 1 つ前のままにする
function showAdvantage(g) {
    if (!g.barProbs || g.state.eliminated.some(m => !g.shownOut.includes(m))) return;
    ui.renderAdvantage(g.state.marks, g.barProbs);
}

// 直前の手で誰かが脱落したか (脱落の演出があるので、逆転などの演出は出さない)
const eliminatedNow = g => g.state.lastEvent.eliminated.length > 0;

// 演出の対象の手か。この端末の人間が打った手 (プレイヤーが全員 CPU の観戦なら CPU の手も)。オンライン対戦の相手の手は CPU と同じ扱い
function showsFxFor(g, mover) {
    if (!mover) return false;
    const seat = g.seats[mover];
    return !((seat.cpu || seat.remote) && g.humans > 0);
}

// 着手数 ply の局面に至った手 (ply 手目) が、逆転の演出を流す手か。流すなら { mover, move, gain }
// 対象の手 (showsFxFor) で、打った人の勝率 (1 つ前の局面 → この局面) が gameConfig.js の FX.swing の条件を満たしたとき。
// 最新の局面の結果だけで判定する (解析が遅れて次の手が打たれた後なら流さない)
function reversalAt(g, ply, probs) {
    const mover = g.movers[ply - 1];
    if (!showsFxFor(g, mover)) return null;
    if (g.state.status !== 'playing' || stoneCount(g.state) !== ply || eliminatedNow(g)) return null;
    const before = g.probs[ply - 1]?.[mover];
    const after = probs[mover];
    const move = g.moves[ply - 1];
    const players = g.alive[ply - 1];
    if (isReversal(before, after, FX.swing, players)) return { mover, move, gain: after - before };
    // チャンスの演出の後、自分の手が FX.swing.afterChance.moves 手以内に勝率 reachAtLeast に届いたとき (1 回のチャンスにつき 1 回)。
    // 上がり幅は、チャンスのときの勝率から数える
    const c = g.chance;
    if (c && c.player === mover && c.ownPlies.includes(ply) && evenProb(after, players) >= FX.swing.afterChance.reachAtLeast) {
        g.chance = null;
        return { mover, move, gain: after - c.prob };
    }
    return null;
}

// 着手数 ply の局面に至った手 (ply 手目) が、クリティカルの演出を流す手か。流すなら流す。
// 対象の手で、打つ前の局面の候補手をすべて解析して、好手と悪手に分かれる局面で好手を選んだとき (analysis.js の judgeCritical)。
// 終局の手 (勝利の演出がある)・逆転の演出が流れているとき・前のクリティカルに近いときは流さない。
// 解析を待つあいだに次の手が打たれていたら流さない
async function criticalAt(g, ply, played, token) {
    const mover = g.movers[ply - 1];
    const stale = () => token !== sessionId || g !== game || stoneCount(g.state) !== ply || g.swingFx || g.effectPly === ply;
    if (!showsFxFor(g, mover) || g.state.status !== 'playing' || eliminatedNow(g) || stale()) return;
    if (g.criticalPly !== null && ply - g.criticalPly < FX.critical.cooldownPlies) return;
    const verdict = await judgeCritical({ cache: g.cache, before: played.before, move: played.move, analyze: s => analyzeAny(s), opts: FX.critical });
    if (!verdict || stale()) return;
    g.criticalPly = ply;
    playCritical(g, { move: played.move, bad: verdict.cells }, ply);
}

// 着手数 ply の局面に至った手 (ply 手目。相手の手) の後、次の手番の人 (プレイヤー) にチャンスの演出を流すか。流すなら流す。
// プレイヤーが演出の対象 (showsFxFor) で、次のどちらかを満たしたとき (analysis.js の judgeChance。条件の数値は逆転と同じ FX.swing):
//   ① 相手の手が悪手で、その手でプレイヤーの勝率が逆転の条件を満たした  ② プレイヤーの選択肢に、逆転の条件を満たす手がある
// 終局の局面・この手で逆転やクリティカルを流したとき・解析を待つあいだにプレイヤーが打ったときは流さない
async function chanceAt(g, ply, played, token) {
    if (g.state.status !== 'playing' || eliminatedNow(g)) return;
    const player = currentMark(g.state);
    const stale = () => token !== sessionId || g !== game || stoneCount(g.state) !== ply || g.swingFx || g.effectPly === ply;
    if (player === g.movers[ply - 1] || !showsFxFor(g, player) || stale()) return;
    const probBefore = g.probs[ply - 1]?.[player];
    const probAfter = g.probs[ply]?.[player];
    const verdict = await judgeChance({
        cache: g.cache, before: played.before, move: played.move, state: g.state, probBefore, probAfter,
        analyze: s => analyzeAny(s), opts: FX.swing,
    });
    if (!verdict || stale()) return;
    g.chance = { player, prob: probAfter, ownPlies: [] };
    playChance(g, { player, oppMove: played.move, blunder: verdict.blunder, gain: verdict.gain, probs: g.probs[ply] }, ply);
}

// 逆転・クリティカル・チャンスの演出を流す。終わるまで g.swingFx に入れておく (CPU の手と人間の入力はそれを待つ)。
// ply: どの手の演出か (調整用パネルから試すときは無し)
function playFx(g, run, ply = null) {
    if (ply !== null) g.effectPly = ply;
    const token = sessionId;
    const isAlive = () => token === sessionId && g === game;
    g.swingFx = run(isAlive)
        .catch(err => console.error('演出:', err))
        .finally(() => { g.swingFx = null; });
    return g.swingFx;
}

function playSwing(g, swing, probs, ply) {
    return playFx(g, isAlive => fx.swing({ marks: g.state.marks, probs, isAlive, ...swing }), ply);
}

function playCritical(g, args, ply) {
    return playFx(g, isAlive => fx.critical({ isAlive, ...args }), ply);
}

function playChance(g, args, ply) {
    return playFx(g, isAlive => fx.chance({ marks: g.state.marks, isAlive, ...args }), ply);
}

// 調整用パネル (?debug) への通知
let debugHooks = null;
function debugCall(name, arg) {
    if (!debugHooks) return;
    try {
        debugHooks[name](arg);
    } catch (err) {
        console.error('debug panel:', err);
    }
}

function notifyDebug(newGame = false) {
    if (!game) return;
    debugCall('onPosition', {
        gameId: sessionId, newGame, state: game.state,
        isCpu: game.isCpu, humanMark: game.humanMark, cpuMark: game.cpuMark,
        // 以下は 3 人以上の形勢グラフ用
        names: labels(), cpuMarks: game.state.marks.filter(m => game.seats[m].cpu), lastMove: game.moves.at(-1) ?? null,
        analyzable: hasMp(game.state.size),
    });
}

// CPU のレベルの表示名 (gameConfig.js の CPU.levelLabels)
function levelLabel(level) {
    return CPU.levelLabels[level] ?? '';
}

// 手番表示 (HUD) の各席の名前。人間が 1 人だけなら YOU、複数なら P1, P2, …。CPU は 4 人以上だと幅が足りないのでレベルのみ。
// オンライン対戦の他の人は、2 人なら RIVAL、3 人以上なら席の順で P1〜P5。退出した席は LEFT
function labels() {
    const out = {};
    const many = game.state.marks.length >= 4;
    let human = 0;
    for (const [i, m] of game.state.marks.entries()) {
        const seat = game.seats[m];
        if (seat.left) out[m] = 'LEFT';
        else if (seat.remote) out[m] = game.state.marks.length > 2 ? `P${i + 1}` : 'RIVAL';
        else if (seat.cpu) out[m] = many ? levelLabel(seat.level) : `CPU ${levelLabel(seat.level)}`;
        else out[m] = game.humans === 1 ? 'YOU' : `P${++human}`;
    }
    return out;
}

function render() {
    const { state } = game;
    const thinking = isCpuTurn() || isRemoteTurn();
    const showHints = state.status === 'playing' && !game.locked;
    ui.renderBoard(state, showHints ? currentMark(state) : null, game.shownOut);
    ui.renderHud(state, labels(), thinking, game.shownOut, game.winShown ? state.winner : null);
}

function onCell(r, c) {
    if (!game || game.locked || game.swingFx || game.state.status !== 'playing' || game.online?.linked === false) return;
    const mark = currentMark(game.state);
    if (!isLocalHuman(mark)) return;
    if (!isValidMove(game.state, mark, r, c)) {
        haptics.play('invalid');
        return;
    }
    if (game.online) sendOnlineMove(r, c);
    else play(r, c);
}

// auto: オンライン対戦でサーバーが自動で打った手 (時間切れなど。打った人の演出 = 逆転・クリティカルは出さない)
function play(r, c, { auto = false } = {}) {
    const mover = currentMark(game.state);
    const before = game.state;
    game.state = applyMove(game.state, r, c);
    game.moves.push([r, c]);
    game.movers.push(auto ? null : mover);
    const chance = game.chance;
    if (chance && mover === chance.player && chance.ownPlies.length < FX.swing.afterChance.moves) chance.ownPlies.push(stoneCount(game.state));
    game.locked = true; // 演出が終わるまで止める (startTurn で解除)
    sound.play('mark');
    haptics.play(isLocalHuman(mover) ? 'place' : 'placeCpu');
    render();
    onPositionChanged(false, { before, move: [r, c] });
    afterMove(mover, [r, c]);
}

// 着手の後: とどめ・脱落の演出を流してから、終局なら勝敗へ、続くなら次の手番へ
async function afterMove(mover, move) {
    const token = sessionId;
    const current = game;
    const isAlive = () => token === sessionId && current === game;
    const { state } = game;
    const victims = state.lastEvent.eliminated.filter(m => m !== mover);
    await fx.afterMove({
        state, move, mover, isAlive,
        takenByCpu: !isLocalHuman(mover) && victims.some(isLocalHuman),
        onOut: (mark) => {
            game.shownOut = [...game.shownOut, mark];
            render();
            showAdvantage(current);
            ui.showToast(`${mark} OUT!`, mark);
        },
    });
    if (!isAlive()) return;

    if (state.status === 'finished') finishGame(move);
    else startTurn();
}

async function finishGame(lastMove) {
    const token = sessionId;
    const current = game;
    game.locked = true;
    ui.closeConfirm(); // 対局を中断するかの確認を出したまま終局した
    render();
    const { winner } = game.state;
    let lose = false;
    if (game.humans === 1) {
        // 人間が 1 人だけ (CPU 戦・オンライン対戦): その人が勝ったか。CPU のレベルを副題に出す
        const won = isLocalHuman(winner);
        lose = !won;
        game.result = { title: won ? 'YOU WIN!' : 'YOU LOSE…', mark: won ? 'Δ' : 'X', sub: cpuSummary() };
    } else {
        game.result = { title: `${winner} WINS!`, mark: winner };
    }
    const isAlive = () => token === sessionId && current === game;
    await fx.result({
        state: game.state, lastMove, title: game.result.title, titleMark: game.result.mark, lose, isAlive,
        onGaugeFull: () => {
            game.winShown = true;
            render();
        },
        onBanner: () => sound.play('win'),
    });
    if (!isAlive()) return;
    showResultActions();
}

async function runCpuTurn() {
    const token = sessionId;
    game.locked = true;
    render();

    const { state } = game;
    const cpuMark = currentMark(state);
    let move = null;
    try {
        [move] = await Promise.all([chooseMove(state, cpuMark, game.seats[cpuMark].level), pause(GAME.cpuThinkMs)]);
    } catch (err) {
        console.error('CPU move failed, falling back to random:', err);
    }
    if (token !== sessionId) return; // メニュー復帰・リプレイ後の古い結果は破棄
    // 直前の手 (人間の手) の解析と、それで始まる逆転・クリティカルの演出を待つ (CPU の手が演出に重ならないように)
    await Promise.race([game.pendingAnalysis ?? Promise.resolve(), pause(FX.swing.waitAnalysisMs)]);
    if (game.swingFx) await game.swingFx;
    if (token !== sessionId) return;

    if (!move || !isValidMove(state, cpuMark, move[0], move[1])) {
        const moves = getValidMoves(state, cpuMark);
        if (moves.length === 0) {
            console.error('CPU has no valid moves but the game is still running');
            game.locked = false;
            render();
            return;
        }
        move = moves[Math.floor(Math.random() * moves.length)];
    }
    play(move[0], move[1]);
}

// 盤面中央の勝敗の文字の下に、副題とボタン (REPLAY / MENU / ANALYZE) を出す。
// オンライン対戦の REPLAY はマッチング画面に戻る。副題には他の人の様子も出す
function showResultActions() {
    ui.showResultActions({ canAnalyze: canAnalyze(game.state), subtitle: game.result.sub });
    if (game.online) {
        game.online.actionsShown = true;
        refreshReplayStatus();
    }
}

// 結果ダイアログの副題: 対戦した CPU のレベル (2 種類まで。それ以上は人数だけ)
function cpuSummary() {
    const levels = Object.values(game.seats).filter(seat => seat.cpu).map(seat => levelLabel(seat.level));
    const unique = [...new Set(levels)];
    return unique.length <= 2 ? unique.join(' / ') : `CPU ×${levels.length}`;
}

// ---------- 対局分析 ----------

function startAnalysis() {
    if (!game || game.state.status !== 'finished' || !canAnalyze(game.state)) return;
    if (!game.review) {
        game.review = createReview({
            size: game.state.size,
            moves: game.moves,
            players: game.state.marks.length,
            analyze: s => analyzeAny(s),
            cache: game.cache,
            randomFirstMarks: game.state.marks.filter(m => game.seats[m].cpu),
            onUpdate: renderAnalysis,
        });
    }
    // 3 人以上で人間が 1 人なら、その人を「あなた」と呼び、グラフや情報欄の勝率もその人のものを出す。
    // CPU はレベルを添えない (2 人戦の分析と同じ。サマリーの表の名前の列が狭い)
    const multi = game.state.marks.length > 2;
    const solo = multi && game.humans === 1 ? game.state.marks.find(isLocalHuman) : null;
    const names = {};
    for (const [m, label] of Object.entries(labels())) {
        names[m] = m === solo ? 'あなた'
            : multi && game.seats[m].cpu ? 'CPU'
                : !game.isCpu ? label : m === game.humanMark ? 'あなた' : 'CPU';
    }
    ui.showScreen('analysis');
    const view = game.online ? game.online.mark : game.isCpu ? game.humanMark : solo ?? game.state.marks[0];
    openAnalysis(game.review, { names, view });
}

function leaveAnalysis() {
    closeAnalysis();
    ui.showScreen('game');
    ui.focusResultAnalyze();
}

function backToMenu() {
    sessionId++;
    closeAnalysis();
    ui.clearFx();
    (game?.online ?? matching)?.conn.leave(); // オンライン対戦なら部屋から退出する
    matching = null;
    game = null;
    renderClock();
    ui.setNetStatus('');
    ui.closeConfirm();
    ui.showScreen('menu');
}

// 対局画面のホームボタン。オンラインの対局中は、相手がいるので確かめてから中断する
function onHomeButton() {
    press();
    const session = game?.online;
    if (!session || session.ended || game.state.status !== 'playing') {
        backToMenu();
        return;
    }
    ui.showMessage('LEAVE MATCH?', 'オンラインでの対局中です。\n対局を中断しホーム画面に戻りますか？', { onConfirm: backToMenu });
}

// ---------- オンライン対戦 ----------
// 部屋を作る / 合言葉で入る (ダイアログ) → マッチング画面 → ホストの START (人間が 5 人なら自動) で対局。
// 終局後は REPLAY で同じ部屋のマッチング画面に戻る。MENU は部屋から退出する。
// 手はサーバーが検証して全員に配る。自分の手もサーバーから届いてから盤面に置く (盤面が食い違わないように)。
// CPU の手は、サーバーに driver と指定された端末 (ホスト) が計算して送る。
// 持ち時間はサーバーが数えて、切れたら自動で打つ。こちらは届いた時計を表示し、手番の演出が終わったら ready を送る。
// 接続が切れたら online.js がつなぎ直し、席に戻ると局面 (resume) かマッチング画面の状態 (room) が届く。ページを開き直した場合も同じ。
//
// session: 1 つの接続 { conn, code, token, linked: サーバーとつながっている,
//   room: 最後に届いたマッチング画面の状態, autoStartAt: 自動開始の時刻 (この端末の時計。予定が無ければ null), loading: START を押してモデルを読み込み中,
//   以下は対局ごと: mark: 自分のマーク, driver: CPU の手を計算する端末か, cpuPly: CPU の手を計算し始めた手数, queue: 届いて未処理の着手,
//   ready: 次の着手を置ける状態か, pumping, actionsShown: 結果のボタンを出したか,
//   ended: 対局中に続けられなくなって、その理由を知らせ済みか, clock: サーバーの時計 (startsAt はこの端末の時刻) }
// lobby: 入口のダイアログの状態 { session, busy, waiting, status, prefill } (閉じているときは null)
// matching: マッチング画面を表示している session (表示していなければ null)
let lobby = null;
let matching = null;

const ONLINE_ERROR_TEXT = {
    [ERRORS.notFound]: 'その合言葉の部屋はありません',
    [ERRORS.full]: 'その部屋は満員です',
    [ERRORS.playing]: 'その部屋は対局中です',
    [ERRORS.closed]: 'その部屋は終わっています',
    [ERRORS.rateLimited]: '操作が多すぎます。少し待ってからお試しください',
    [ERRORS.expired]: '長い間操作がなかったため、部屋は閉じられました',
    badCode: '合言葉は英数字 4 文字です',
    gone: '前の対局には戻れません',
    busy: '混み合っています。もう一度お試しください',
    network: 'サーバーに接続できませんでした',
};

// START できない理由 (online-protocol.js の startBlocker)
const START_BLOCKER_TEXT = {
    alone: 'あと 1 人以上必要です',
    waiting: '結果画面の人を待っています',
    even: '偶数サイズでは CPU と 2 人で対戦できません',
};

function onlineErrorText(code) {
    return ONLINE_ERROR_TEXT[code] ?? ONLINE_ERROR_TEXT.network;
}

// 部屋を作るときの盤面サイズ (ダイアログのスライダー)。最後に選んだ値を覚えておく。初めてなら、ホーム画面で選んでいるサイズ
const ONLINE_SIZE_KEY = 'fliptac.onlineSize';

function clampOnlineSize(n) {
    return Math.min(ONLINE_SIZE_MAX, Math.max(ONLINE_SIZE_MIN, Math.round(n)));
}

function loadOnlineSize() {
    try {
        const saved = Number(localStorage.getItem(ONLINE_SIZE_KEY));
        if (Number.isInteger(saved) && saved >= ONLINE_SIZE_MIN && saved <= ONLINE_SIZE_MAX) return saved;
    } catch (err) { /* 使えない環境ではホーム画面のサイズ */ }
    return clampOnlineSize(settings.size);
}

let onlineSizeValue = loadOnlineSize();

function changeOnlineSize(n) {
    if (!lobby || lobby.busy || !Number.isFinite(n)) return;
    const size = clampOnlineSize(n);
    if (size === onlineSizeValue) return;
    onlineSizeValue = size;
    try {
        localStorage.setItem(ONLINE_SIZE_KEY, String(size));
    } catch (err) { /* 保存できなくても動作は継続 */ }
    haptics.play('slider');
    setLobby({ ...lobby });
}

function setLobby(next) {
    lobby = next;
    ui.renderOnline(lobby && { ...lobby, size: onlineSizeValue, sizeMin: ONLINE_SIZE_MIN, sizeMax: ONLINE_SIZE_MAX });
}

async function openOnline() {
    press();
    setLobby({});
    // 前の対局の席が残っていれば、合言葉を入れておく (JOIN で戻れる)
    const opened = lobby;
    const seat = await online.savedSeat();
    if (seat && lobby === opened) setLobby({ prefill: seat.code, status: '前の対局に戻るには JOIN' });
}

function closeOnline() {
    if (!lobby) return;
    press();
    lobby.session?.conn.leave();
    setLobby(null);
}

async function createOnlineRoom() {
    if (!lobby || lobby.busy) return;
    press();
    const pending = { busy: true, waiting: true, status: 'CREATING...' };
    setLobby(pending);
    let code;
    try {
        code = await online.createRoom(onlineSizeValue);
    } catch (err) {
        if (err.message !== ERRORS.rateLimited) console.error('online:', err); // 回数の制限は想定内 (画面に出すだけ)
        if (lobby === pending) setLobby({ status: onlineErrorText(err.message) });
        return;
    }
    if (lobby !== pending) return; // 待っている間に閉じられた
    connectRoom(code);
}

async function joinOnlineRoom(input) {
    if (!lobby || lobby.busy) return;
    press();
    const code = normalizeCode(input);
    if (!code) {
        setLobby({ status: onlineErrorText('badCode') });
        return;
    }
    const pending = { busy: true, waiting: true, status: 'JOINING...' };
    setLobby(pending);
    const seat = await online.savedSeat();
    if (lobby !== pending) return;
    // この合言葉の席が残っていれば、その席に戻る
    connectRoom(code, { token: seat?.code === code ? seat.token : null });
}

// ページを開き直した (再読み込み) とき、このタブの席があれば戻る
async function resumeTabSeat() {
    const seat = await online.tabSeat();
    if (seat && !lobby && !game && !matching) connectRoom(seat.code, { token: seat.token, resuming: true });
}

// token: 席に戻る場合の合い札。resuming: ページを開き直して自動で戻っている
function connectRoom(code, { token = null, resuming = false } = {}) {
    const session = {
        conn: null, code, token, linked: true, room: null, autoStartAt: null, loading: false,
        mark: null, driver: false, cpuPly: null, queue: [], ready: false, pumping: false,
        actionsShown: false, ended: false, clock: null,
    };
    session.conn = online.connect(code, {
        token,
        onMessage: msg => onOnlineMessage(session, msg),
        onStatus: status => onOnlineStatus(session, status),
        onClose: reason => onOnlineClosed(session, reason),
    });
    setLobby({ session, busy: true, waiting: true, status: resuming ? 'RECONNECTING...' : 'JOINING...' });
}

function onOnlineMessage(session, msg) {
    if (msg.type === 'room') {
        session.room = msg;
        session.autoStartAt = msg.startsIn === null ? null : Date.now() + msg.startsIn;
    }
    if (game?.online === session) onGameMessage(session, msg);
    else if (matching === session) onMatchingMessage(session, msg);
    else if (lobby?.session === session) onEntryMessage(session, msg);
}

function onOnlineStatus(session, status) {
    session.linked = status === 'open';
    if (game?.online === session) {
        if (session.linked) return; // この後に届く resume で局面を合わせる
        game.locked = true;
        render();
        updateNetStatus();
    } else if (matching === session) {
        renderMatching();
    } else if (lobby?.session === session && !session.linked) {
        setLobby({ ...lobby, status: 'RECONNECTING...' });
    }
}

// 入口のダイアログで待っているときのメッセージ
function onEntryMessage(session, msg) {
    if (msg.type === 'room') {
        setLobby(null);
        showMatching(session);
    } else if (msg.type === 'start') {
        setLobby(null);
        startOnlineGame(session, msg);
    } else if (msg.type === 'resume') {
        setLobby(null);
        syncOnlineGame(session, msg);
    } else if (msg.type === 'left') {
        session.conn.close();
        setLobby({ status: onlineErrorText(ERRORS.closed) });
    } else if (msg.type === 'error') {
        session.conn.close();
        const gone = session.token && (msg.code === ERRORS.notFound || msg.code === ERRORS.closed);
        setLobby({ status: onlineErrorText(gone ? 'gone' : msg.code) });
    }
}

// ---------- マッチング画面 ----------

function showMatching(session) {
    matching = session;
    session.loading = false;
    ui.showScreen('match');
    renderMatching();
}

function onMatchingMessage(session, msg) {
    if (msg.type === 'room') {
        renderMatching();
    } else if (msg.type === 'start') {
        matching = null;
        startOnlineGame(session, msg);
    } else if (msg.type === 'resume') {
        // REPLAY を押した直後に切れた場合は、結果の局面が届くので、もう一度伝える
        if (msg.over) session.conn.send({ type: 'return' });
        else {
            matching = null;
            syncOnlineGame(session, msg);
        }
    } else if (msg.type === 'left' || (msg.type === 'error' && [ERRORS.closed, ERRORS.expired, ERRORS.notFound].includes(msg.code))) {
        const code = msg.type === 'left' ? ERRORS.closed : msg.code === ERRORS.notFound ? 'gone' : msg.code;
        leaveOnlineToMenu('ROOM CLOSED', `${onlineErrorText(code)}。`);
    } else if (msg.type === 'error') {
        console.error('online:', msg.code);
        renderMatching();
    }
}

// この端末がホストなら true
function isHost(room) {
    return !!room?.seats[room.you]?.host;
}

// CPU のレベルは、今の人数と盤面サイズで使えるものに直して使う (部屋には番号だけが残っている)
function cpuLevelIn(room, level) {
    return effectiveLevel(level, Math.max(2, room.seats.length), room.size);
}

function renderMatching() {
    const session = matching;
    if (!session) return;
    const room = session.room;
    const host = isHost(room);
    const seats = room?.seats ?? [];
    const levels = room ? levelsAt(Math.max(2, seats.length), room.size) : [];
    const slots = MARKS.map((mark, i) => {
        const seat = seats[i];
        if (!seat) return i === seats.length && host && session.linked ? { type: 'add' } : null;
        if (seat.cpu) {
            const level = cpuLevelIn(room, seat.level);
            const k = levels.indexOf(level);
            return { type: 'cpu', levelLabel: levelLabel(level), editable: host && session.linked, canUp: k < levels.length - 1, canDown: k > 0 };
        }
        return { type: 'human', me: i === room.you, host: seat.host, away: !seat.connected ? 'OFFLINE' : !seat.inLobby ? 'RESULT' : '' };
    });
    const blocker = room ? startBlocker(room.size, seats) : 'alone';
    const countdown = session.autoStartAt === null ? '' : `AUTO START IN ${Math.max(0, Math.ceil((session.autoStartAt - Date.now()) / 1000))}`;
    const dropped = seats.some(s => !s.cpu && !s.connected);
    ui.renderMatch({
        code: session.code, size: room?.size, count: seats.length, slots,
        status: !session.linked ? 'RECONNECTING...' : countdown,
        isHost: host,
        canStart: host && session.linked && !blocker,
        loading: session.loading,
        note: !room ? '' : blocker ? (host || blocker !== 'alone' ? START_BLOCKER_TEXT[blocker] : 'ホストの開始を待っています')
            : !host ? 'ホストの開始を待っています' : dropped ? 'OFFLINE の人は、開始すると部屋から外れます' : '',
    });
}

function addOnlineCpu() {
    press();
    matching?.conn.send({ type: 'cpu', op: 'add', level: 1 });
}

function removeOnlineCpu(index) {
    press();
    matching?.conn.send({ type: 'cpu', op: 'remove', index });
}

function stepOnlineCpu(index, dir) {
    press();
    const room = matching?.room;
    const seat = room?.seats[index];
    if (!seat?.cpu) return;
    const levels = levelsAt(Math.max(2, room.seats.length), room.size);
    const next = levels[levels.indexOf(cpuLevelIn(room, seat.level)) + dir];
    if (next !== undefined) matching.conn.send({ type: 'cpu', op: 'level', index, level: next });
}

// ホストの START。CPU がいれば、先にモデルを読み込んでおく (CPU の手はこの端末が計算する)
async function startMatching() {
    const session = matching;
    const room = session?.room;
    if (!room || !isHost(room) || session.loading || startBlocker(room.size, room.seats)) return;
    sound.play('button');
    haptics.play('button');
    const levels = room.seats.filter(s => s.cpu).map(s => cpuLevelIn(room, s.level));
    session.loading = true;
    renderMatching();
    try {
        await loadModelsFor(levels, room.size);
    } catch (err) {
        console.error(err);
        ui.showMessage('MODEL LOAD ERROR', `AIモデルの読み込みに失敗しました。\n${err.message}`);
        return;
    } finally {
        session.loading = false;
        if (matching === session) renderMatching();
    }
    if (matching === session) session.conn.send({ type: 'start' });
}

// REPLAY: 同じ部屋のマッチング画面に戻る
function returnToRoom() {
    const session = game.online;
    if (game.state.status !== 'finished' || !session.actionsShown || !session.linked) return;
    session.conn.send({ type: 'return' });
    sessionId++;
    closeAnalysis();
    ui.clearFx();
    game = null;
    renderClock();
    ui.setNetStatus('');
    ui.closeConfirm();
    const me = session.room?.seats[session.room.you];
    if (me) me.inLobby = true; // サーバーの返事を待たずに表示する
    showMatching(session);
}

// ---------- オンラインの対局 ----------

// 対局を始める (START・自動開始・席に戻って局面を作り直すとき)。席の順が対局ごとにずれるので、マークは毎回 msg から読む
function startOnlineGame(session, msg, moves = []) {
    const count = msg.seats.length;
    const seatList = msg.seats.map((seat, i) => ({
        mark: MARKS[i],
        cpu: !!seat.cpu,
        level: seat.cpu ? effectiveLevel(seat.level, count, msg.size) : null,
        remote: !seat.cpu && i !== msg.you,
        left: !!seat.left,
        connected: !!seat.cpu || !!seat.connected,
    }));
    Object.assign(session, {
        mark: MARKS[msg.you], driver: !!msg.driver, cpuPly: null, queue: [], ready: false,
        actionsShown: false, ended: false, clock: toClock(msg.clock), loading: false, autoStartAt: null,
    });
    sound.play('start');
    haptics.play('start');
    beginGame({ size: msg.size, seatList, online: session }, moves);
    // CPU の手を計算する端末は、先にモデルを読み込んでおく
    if (session.driver) loadModelsFor(seatList.filter(s => s.cpu).map(s => s.level), msg.size).catch(err => console.error(err));
}

// 席に戻った: サーバーの局面に合わせる。こちらの盤面がそのまま続きならそのまま、違えば作り直す
function syncOnlineGame(session, msg) {
    session.linked = true;
    const g = game?.online === session ? game : null;
    const known = g ? [...g.moves, ...session.queue.map(m => [m.r, m.c])] : [];
    const same = g !== null && session.mark === MARKS[msg.you] && g.state.marks.length === msg.seats.length
        && known.length === msg.moves.length && known.every(([r, c], i) => msg.moves[i][0] === r && msg.moves[i][1] === c);
    if (same) {
        session.clock = toClock(msg.clock);
        session.cpuPly = null; // 切れている間に送った CPU の手は届いていないので、計算し直す
        if (!msg.over) updateSeats(session, msg);
    } else {
        startOnlineGame(session, msg, msg.moves);
    }
    updateNetStatus();
    renderClock();
    if (game.state.status === 'finished') refreshReplayStatus();
    else if (same && session.ready && session.queue.length === 0) startOnlineTurn(); // 止めていた入力を戻す
}

// 対局中の席の状態 (切断・復帰・退出、CPU の手を計算する端末)
function updateSeats(session, msg) {
    msg.seats.forEach((seat, i) => {
        const current = game.seats[MARKS[i]];
        if (!current) return;
        if (seat.left && !current.left) ui.showToast(`${MARKS[i]} LEFT`, MARKS[i]);
        current.left = !!seat.left;
        current.connected = !!seat.cpu || !!seat.connected;
    });
    if (session.driver !== !!msg.driver) {
        session.driver = !!msg.driver;
        session.cpuPly = null;
    }
}

function onGameMessage(session, msg) {
    if (msg.type === 'moved') {
        session.clock = toClock(msg.clock);
        session.queue.push(msg);
        pumpOnline();
    } else if (msg.type === 'clock') {
        session.clock = toClock(msg.clock);
        renderClock();
    } else if (msg.type === 'start') {
        startOnlineGame(session, msg);
    } else if (msg.type === 'resume') {
        syncOnlineGame(session, msg);
    } else if (msg.type === 'seats') {
        updateSeats(session, msg);
        render();
        renderClock();
        updateNetStatus();
        if (session.ready && session.driver && isCpuTurn()) sendCpuMove(game);
    } else if (msg.type === 'room') {
        refreshReplayStatus(); // 終局後: 他の人がマッチング画面に戻った・抜けた
    } else if (msg.type === 'left' || (msg.type === 'error' && msg.code === ERRORS.closed)) {
        // closed は、切れている間に相手が退出した場合に、戻ろうとして届く
        if (game.state.status === 'playing') stopOnlineGame('RIVAL LEFT', '相手が退出しました。');
        else leaveOnlineToMenu('ROOM CLOSED', `${onlineErrorText(ERRORS.closed)}。`);
    } else if (msg.type === 'error' && (msg.code === ERRORS.expired || msg.code === ERRORS.notFound)) {
        // expired: 長い間操作がなくてサーバーが部屋を消した。notFound: 切れている間に消えていた
        const body = onlineErrorText(msg.code === ERRORS.expired ? msg.code : 'gone') + '。';
        if (game.state.status === 'playing') stopOnlineGame('ROOM EXPIRED', body);
        else leaveOnlineToMenu('ROOM EXPIRED', body);
    } else if (msg.type === 'error') {
        // 手番違い・置けないマス (通常は起きない: 送る前に確かめている)。もう一度打てるようにする
        console.error('online: server rejected the message:', msg.code);
        if (game.state.status === 'playing' && isLocalHuman(currentMark(game.state)) && session.ready) {
            game.locked = false;
            render();
            ui.fxHints(game.state, currentMark(game.state));
        }
    }
}

function onOnlineClosed(session, reason) {
    const [title, body] = reason === 'replaced'
        ? ['OPENED ELSEWHERE', '別のタブでこの対局を開いたため、こちらの接続を終了しました。']
        : ['DISCONNECTED', 'サーバーとの接続が切れました。'];
    if (game?.online === session) {
        if (session.ended) return; // 理由は知らせ済み (相手が抜けた・期限切れなど)。その後の切断では重ねて知らせない
        if (game.state.status === 'playing') stopOnlineGame(title, body);
        else leaveOnlineToMenu(title, body); // 終局後は部屋に戻れないのでメニューに戻る
    } else if (matching === session) {
        leaveOnlineToMenu(title, body);
    } else if (lobby?.session === session) {
        setLobby({ status: onlineErrorText('network') });
    }
}

// 部屋にいられなくなった: メニューに戻って、理由を知らせる
function leaveOnlineToMenu(title, body) {
    backToMenu();
    ui.showMessage(title, body);
}

// 結果のボタンの副題: 他の人の様子 (切断・マッチング画面で待っている)
function refreshReplayStatus() {
    const session = game?.online;
    if (!session || !session.actionsShown) return;
    const room = session.room;
    const others = room ? room.seats.filter((s, i) => !s.cpu && i !== room.you) : [];
    const away = others.length === 1 && !others[0].connected;
    const waiting = others.some(s => s.connected && s.inLobby);
    ui.setResultSub(away ? 'RIVAL DISCONNECTED...'
        : waiting ? (others.length === 1 ? 'RIVAL WANTS A REPLAY!' : 'PLAYERS ARE WAITING!')
            : game.result.sub);
}

// 対局中に続けられなくなった (相手が抜けた・接続が切れた)。終局後なら何もしない
function stopOnlineGame(title, body) {
    if (game.state.status !== 'playing' || game.online.ended) return; // 最初の理由を出したままにする
    game.online.ended = true;
    game.online.queue = [];
    game.online.ready = false;
    game.locked = true;
    render();
    renderClock();
    ui.setNetStatus('');
    ui.showMessage(title, body);
}

// 手番の始まり (オンライン対戦): 自分の手番なら置けるマスを光らせ、CPU の手番で担当なら考える。届いている着手があれば置く
function startOnlineTurn() {
    const mine = isLocalHuman(currentMark(game.state));
    game.locked = !mine || !game.online.linked;
    render();
    updateNetStatus();
    if (!game.locked) ui.fxHints(game.state, currentMark(game.state));
    game.online.ready = true;
    if (mine) reportReady(game);
    else if (game.online.driver && isCpuTurn()) sendCpuMove(game);
    pumpOnline();
}

// 直前の手の解析と、それで始まる逆転などの演出を待つ
async function settled(g) {
    await Promise.race([g.pendingAnalysis ?? Promise.resolve(), pause(FX.swing.waitAnalysisMs)]);
    if (g.swingFx) await g.swingFx;
}

// 自分の手番の準備ができた (直前の手の解析と演出が終わった) ことをサーバーに知らせる。サーバーはここから時間を数える
async function reportReady(g) {
    const ply = g.moves.length;
    await settled(g);
    if (g === game && g.moves.length === ply) g.online.conn.send({ type: 'ready', ply });
}

// CPU の手を計算してサーバーに送る (盤面には、届き返してから置く)。同じ局面では 1 回だけ
async function sendCpuMove(g) {
    const session = g.online;
    const ply = g.moves.length;
    if (session.cpuPly === ply) return;
    session.cpuPly = ply;
    const { state } = g;
    const mark = currentMark(state);
    const { level } = g.seats[mark];
    let move = null;
    try {
        await loadModelsFor([level], state.size);
        [move] = await Promise.all([chooseMove(state, mark, level), pause(GAME.cpuThinkMs)]);
    } catch (err) {
        console.error('CPU move failed, falling back to random:', err);
    }
    await settled(g);
    if (g !== game || g.moves.length !== ply || !session.driver || session.cpuPly !== ply) return;
    if (!move || !isValidMove(state, mark, move[0], move[1])) {
        const moves = getValidMoves(state, mark);
        move = moves[Math.floor(Math.random() * moves.length)];
    }
    session.conn.send({ type: 'cpuMove', ply, r: move[0], c: move[1] });
}

// 自分の手をサーバーに送る。届き返すまで盤面は止めておく
function sendOnlineMove(r, c) {
    game.locked = true;
    render();
    game.online.conn.send({ type: 'move', r, c });
}

// 届いた着手を順に置く。前の手の演出が終わってから (startOnlineTurn で ready になってから) 置く。
// 他の人の手は、CPU の手と同じく、直前の手の解析と逆転などの演出を待ってから置く
async function pumpOnline() {
    const g = game;
    const session = g?.online;
    if (!session || session.pumping) return;
    session.pumping = true;
    try {
        while (g === game && session.ready && session.queue.length > 0) {
            const msg = session.queue[0];
            if (msg.mark !== session.mark) await settled(g);
            else if (g.swingFx) await g.swingFx;
            if (g !== game || !session.ready || session.queue[0] !== msg) break;
            session.queue.shift();
            const mark = currentMark(g.state);
            if (msg.ply !== g.moves.length + 1 || msg.mark !== mark || !isValidMove(g.state, mark, msg.r, msg.c)) {
                console.error('online: out of sync', msg, g.moves);
                stopOnlineGame('SYNC ERROR', '盤面が食い違ったため、対局を中断しました。');
                break;
            }
            session.ready = false;
            if (msg.auto === 'timeout') ui.showToast('TIME UP!', msg.mark);
            play(msg.r, msg.c, { auto: !!msg.auto });
        }
    } finally {
        session.pumping = false;
    }
    // 置いている間に盤面が作り直された (席に戻った・次の対局) 場合も、残っている着手を置く
    if (game?.online === session && session.ready && session.queue.length > 0) pumpOnline();
}

// 接続の状態を、盤面の下に出す
function updateNetStatus() {
    const session = game?.online;
    if (!session || session.ended) return;
    const { marks, status } = game.state;
    const away = status !== 'playing' ? [] : marks.filter((m) => {
        const seat = game.seats[m];
        return seat.remote && !seat.left && !seat.connected;
    });
    ui.setNetStatus(!session.linked ? 'RECONNECTING...'
        : away.length === 0 ? '' : marks.length > 2 ? `DISCONNECTED: ${away.join(' ')}` : 'RIVAL DISCONNECTED...');
}

// サーバーの時計を、この端末の時刻に直す
function toClock(clock) {
    return clock ? { ...clock, startsAt: Date.now() + clock.startsIn } : null;
}

const CLOCK_LOW_MS = 5000; // 残りがこれ以下なら赤く点滅させる

// 持ち時間の表示 (人間の席だけ)。手番の人は「ベース+追加」が減っていく。他の人は追加の残りだけ。
// ベースは使い切ってから追加が減る。数え始める前 (演出中) は減らない
function renderClock() {
    const session = game?.online;
    const clock = session?.clock;
    if (!clock || session.ended || game.state.status !== 'playing') {
        ui.renderClocks(null);
        return;
    }
    const names = labels();
    const elapsed = Math.max(0, Date.now() - clock.startsAt);
    const humans = game.state.marks.filter(m => !game.seats[m].cpu && !game.seats[m].left);
    ui.renderClocks(humans.map((mark) => {
        const active = mark === clock.turn;
        const base = active ? Math.max(0, clock.baseMs - elapsed) : 0;
        const extra = Math.max(0, clock.extra[mark] - (active ? Math.max(0, elapsed - clock.baseMs) : 0));
        const sec = ms => Math.ceil(ms / 1000);
        return {
            mark, name: names[mark], active,
            base: active ? String(sec(base)) : '',
            extra: `+${sec(extra)}`,
            low: active && base + extra <= CLOCK_LOW_MS,
        };
    }));
}

setInterval(() => {
    if (game?.online) renderClock();
    else if (matching?.autoStartAt) renderMatching();
}, 200);

// ---------- 起動 ----------

sound.setEnabled(settings.soundOn);
ui.setSoundIcon(settings.soundOn);
haptics.setEnabled(settings.vibrateOn);
ui.setVibrateIcon(settings.vibrateOn, haptics.supported());

// 最初のユーザー操作で AudioContext を有効化 (自動再生制限)
document.addEventListener('pointerdown', () => sound.unlock(), { once: true, capture: true });

ui.bindEvents({
    onPlayers: (n) => { press(); changeSettings(setPlayers(settings, n)); },
    onSeatToggle: (i) => { press(); changeSettings(toggleSeat(settings, i)); },
    onSeatLevel: (i, dir) => { press(); changeSettings(stepLevel(settings, i, dir)); },
    onSize: (n) => {
        const before = settings.size;
        changeSettings(setSize(settings, n));
        if (settings.size !== before) haptics.play('slider');
    },
    onStart: startGame,
    onCell,
    onHome: onHomeButton,
    onSound: () => {
        settings = { ...settings, soundOn: !settings.soundOn };
        sound.setEnabled(settings.soundOn);
        ui.setSoundIcon(settings.soundOn);
        saveSettings();
        press();
    },
    onVibrate: () => {
        settings = { ...settings, vibrateOn: !settings.vibrateOn };
        haptics.setEnabled(settings.vibrateOn);
        ui.setVibrateIcon(settings.vibrateOn, haptics.supported());
        saveSettings();
        press(); // ON にしたときは、この振動で確かめられる
    },
    onRulesOpen: press,
    onReplay: () => { press(); if (game?.online) returnToRoom(); else beginGame(); },
    onResultMenu: () => { press(); backToMenu(); },
    onAnalyze: () => { press(); startAnalysis(); },
    onPress: press,
    onOnlineOpen: openOnline,
    onOnlineSize: changeOnlineSize,
    onOnlineCreate: createOnlineRoom,
    onOnlineJoin: joinOnlineRoom,
    onOnlineClose: closeOnline,
    onMatchAdd: addOnlineCpu,
    onMatchRemove: removeOnlineCpu,
    onMatchLevel: stepOnlineCpu,
    onMatchStart: startMatching,
    onMatchLeave: () => { press(); backToMenu(); },
});

initAnalysisView({
    onBack: () => { press(); leaveAnalysis(); },
    onPress: press,
});

updateMenu();
ui.showScreen('menu');
resumeTabSeat();

const canTestFx = () => !!game && canAnalyze(game.state) && game.state.status === 'playing' && !game.swingFx;

// 調整用パネルの「逆転の演出を試す」: 対局中に、直前の手を打った人 (まだ誰も打っていなければ先手) の逆転として流す。
// 勝率は仮の値 (打った人 85%、残りは他の人で等分)。終わったら形勢バーを本当の値に戻す
function testSwing() {
    if (!canTestFx()) return;
    const g = game;
    const { marks, eliminated } = g.state;
    const mover = g.movers.at(-1) ?? marks[0];
    const others = marks.filter(m => m !== mover && !eliminated.includes(m));
    const before = g.probs[stoneCount(g.state)]?.[mover] ?? 0.35;
    const probs = Object.fromEntries(marks.map(m => [m, m === mover ? 0.85 : others.includes(m) ? 0.15 / others.length : 0]));
    playSwing(g, { mover, move: g.moves.at(-1) ?? null, gain: Math.max(0, 0.85 - Math.min(before, 0.45)) }, probs).then(() => {
        const real = g.probs[stoneCount(g.state)];
        if (g === game && real) ui.renderAdvantage(marks, real);
    });
}

// 調整用パネルの「クリティカルの演出を試す」: 対局中に、直前の手を打った人のクリティカルとして流す。
// 悪手のマスは、今の手番の人が置けるマスから最大 5 つ (仮)
function testCritical() {
    if (!canTestFx()) return;
    const g = game;
    const bad = getValidMoves(g.state, currentMark(g.state)).slice(0, 5);
    playCritical(g, { move: g.moves.at(-1) ?? null, bad });
}

// 調整用パネルの「チャンスの演出を試す」: 対局中に、今の手番の人のチャンスとして流す。
// 直前の手があればパターン ① (相手の悪手。上がり幅は仮の 30 ポイント)、無ければ ②
function testChance() {
    if (!canTestFx()) return;
    const g = game;
    const player = currentMark(g.state);
    const oppMove = g.moves.at(-1) ?? null;
    const probs = g.probs[stoneCount(g.state)] ?? Object.fromEntries(g.state.marks.map(m => [m, 1 / g.state.marks.length]));
    playChance(g, { player, oppMove, blunder: !!oppMove, gain: 0.3, probs });
}

// URL に ?debug を付けると調整用パネル (Lv4 の強さ調整・形勢グラフ) を表示する
if (new URLSearchParams(location.search).has('debug')) {
    import('./debug-panel.js').then((m) => {
        debugHooks = m.init({ testSwing, testCritical, testChance });
        // 読み込み前に始まった対局があれば、その局面から表示する
        notifyDebug(true);
        const last = game?.lastAnalysis;
        if (last && last.ply === stoneCount(game.state)) debugCall('onAnalysis', { gameId: sessionId, ...last });
    }).catch(err => console.error('debug panel:', err));
}
