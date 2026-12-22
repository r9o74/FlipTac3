// 設定管理とゲーム進行の制御 (コントローラ)

import { createState, currentMark, isValidMove, getValidMoves, applyMove } from './rules.js';
import { chooseMove, loadModel, loadLv4, loadMp, hasMp, analyzePosition, analyzeMpPosition } from './ai.js';
import { requestAnalysis, createReview, isReversal, judgeCritical, judgeChance, toEval } from './analysis.js';
import { evenProb, aliveCount } from './winrate.js';
import { initAnalysisView, openAnalysis, closeAnalysis, requestRender as renderAnalysis } from './analysis-view.js';
import * as sound from './sound.js';
import * as haptics from './haptics.js';
import * as fx from './fx.js';
import { GAME, CPU, FX } from './gameConfig.js';
import { sanitize, setPlayers, toggleSeat, stepLevel, setSize, activeSeats, requiredModels, menuView } from './settings.js';
import * as ui from './ui.js';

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
// { state, seats: { マーク: { cpu, level } }, shownOut: 脱落の演出が済んだマーク (HUD の OUT と盤面の脱落色に使う),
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
//   review: 対局分析 (analysis.js の createReview。ANALYZE を押したときに作る) }
let game = null;

const pause = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// CPU が使うモデルを読み込む (種類は settings.js の requiredModels)
const MODEL_LOADERS = { lv3: loadModel, lv4: loadLv4, mp: loadMp };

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

function beginGame() {
    sessionId++;
    closeAnalysis();
    ui.clearFx();
    const seatList = activeSeats(settings);
    const state = createState(settings.size, seatList.length);
    const seats = {};
    for (const { mark, cpu, level } of seatList) seats[mark] = { cpu, level };
    const cpuMarks = seatList.filter(x => x.cpu).map(x => x.mark);
    const humanMarks = seatList.filter(x => !x.cpu).map(x => x.mark);
    const isCpu = seatList.length === 2 && cpuMarks.length === 1;
    game = {
        state, seats, isCpu, locked: false, finishing: false, shownOut: [], winShown: false,
        humanMark: isCpu ? humanMarks[0] : null, cpuMark: isCpu ? cpuMarks[0] : null, humans: humanMarks.length,
        moves: [], cache: new Map(), result: null, review: null,
        movers: [], probs: [], alive: [], barProbs: null, pendingAnalysis: null, swingFx: null, criticalPly: null, effectPly: null, chance: null,
    };

    ui.buildBoard(settings.size);
    ui.showScreen('game');
    render();
    onPositionChanged(true);
    startTurn();
}

// 手番の始まり: CPU なら考えさせ、人間なら置けるマスを光らせる
function startTurn() {
    if (isCpuTurn()) {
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

// 演出の対象の手か。人間が打った手 (プレイヤーが全員 CPU の観戦なら CPU の手も)
function showsFxFor(g, mover) {
    return !!mover && !(g.seats[mover].cpu && g.humans > 0);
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

// 手番表示 (HUD) の各席の名前。人間が 1 人だけなら YOU、複数なら P1, P2, …。CPU は 4 人以上だと幅が足りないのでレベルのみ
function labels() {
    const out = {};
    const many = game.state.marks.length >= 4;
    let human = 0;
    for (const m of game.state.marks) {
        const seat = game.seats[m];
        if (seat.cpu) out[m] = many ? levelLabel(seat.level) : `CPU ${levelLabel(seat.level)}`;
        else out[m] = game.humans === 1 ? 'YOU' : `P${++human}`;
    }
    return out;
}

function render() {
    const { state } = game;
    const thinking = isCpuTurn();
    const showHints = state.status === 'playing' && !game.locked;
    ui.renderBoard(state, showHints ? currentMark(state) : null, game.shownOut);
    ui.renderHud(state, labels(), thinking, game.shownOut, game.winShown ? state.winner : null);
}

function onCell(r, c) {
    if (!game || game.locked || game.swingFx || game.state.status !== 'playing') return;
    const mark = currentMark(game.state);
    if (game.seats[mark].cpu) return;
    if (!isValidMove(game.state, mark, r, c)) {
        haptics.play('invalid');
        return;
    }
    play(r, c);
}

function play(r, c) {
    const mover = currentMark(game.state);
    const before = game.state;
    game.state = applyMove(game.state, r, c);
    game.moves.push([r, c]);
    game.movers.push(mover);
    const chance = game.chance;
    if (chance && mover === chance.player && chance.ownPlies.length < FX.swing.afterChance.moves) chance.ownPlies.push(stoneCount(game.state));
    game.locked = true; // 演出が終わるまで止める (startTurn で解除)
    sound.play('mark');
    haptics.play(game.seats[mover].cpu ? 'placeCpu' : 'place');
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
        takenByCpu: game.seats[mover].cpu && victims.some(m => !game.seats[m].cpu),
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
    render();
    const { winner } = game.state;
    let lose = false;
    if (game.humans === 1) {
        // 人間が 1 人だけ (CPU 戦): その人が勝ったか。CPU のレベルを副題に出す
        const won = !game.seats[winner].cpu;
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

// 盤面中央の勝敗の文字の下に、副題とボタン (REPLAY / MENU / ANALYZE) を出す
function showResultActions() {
    ui.showResultActions({ canAnalyze: canAnalyze(game.state), subtitle: game.result.sub });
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
    const solo = multi && game.humans === 1 ? game.state.marks.find(m => !game.seats[m].cpu) : null;
    const names = {};
    for (const [m, label] of Object.entries(labels())) {
        names[m] = m === solo ? 'あなた'
            : multi && game.seats[m].cpu ? 'CPU'
                : !game.isCpu ? label : m === game.humanMark ? 'あなた' : 'CPU';
    }
    ui.showScreen('analysis');
    const view = game.isCpu ? game.humanMark : solo ?? game.state.marks[0];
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
    game = null;
    ui.showScreen('menu');
}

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
    onHome: () => { press(); backToMenu(); },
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
    onReplay: () => { press(); beginGame(); },
    onResultMenu: () => { press(); backToMenu(); },
    onAnalyze: () => { press(); startAnalysis(); },
    onPress: press,
});

initAnalysisView({
    onBack: () => { press(); leaveAnalysis(); },
    onPress: press,
});

updateMenu();
ui.showScreen('menu');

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
