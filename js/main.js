// 設定管理とゲーム進行の制御 (コントローラ)

import { createState, currentMark, isValidMove, getValidMoves, applyMove } from './rules.js';
import { chooseMove, loadModel, loadLv4, loadMp, analyzePosition } from './ai.js';
import { requestAnalysis, createReview } from './analysis.js';
import { initAnalysisView, openAnalysis, closeAnalysis, requestRender as renderAnalysis } from './analysis-view.js';
import * as sound from './sound.js';
import { GAME, CPU } from './gameConfig.js';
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
// { state, seats: { マーク: { cpu, level } },
//   isCpu: 人間 1 人 vs CPU 1 人の 2 人戦か (形勢グラフ・分析で「あなた」「CPU」と呼ぶ)、humanMark / cpuMark: isCpu のときのマーク、
//   humans: 人間の席の数, locked, finishing,
//   moves: 手順 ([行, 列] の並び), cache: 局面の解析結果 (analysis.js の requestAnalysis), result: 結果ダイアログの表示,
//   review: 対局分析 (analysis.js の createReview。ANALYZE を押したときに作る) }
let game = null;

const pause = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// CPU が使うモデルを読み込む (種類は settings.js の requiredModels)
const MODEL_LOADERS = { lv3: loadModel, lv4: loadLv4, mp: loadMp };

async function startGame() {
    if (starting) return;
    starting = true;
    sound.play('button');
    sound.play('start');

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
    const seatList = activeSeats(settings);
    const state = createState(settings.size, seatList.length);
    const seats = {};
    for (const { mark, cpu, level } of seatList) seats[mark] = { cpu, level };
    const cpuMarks = seatList.filter(x => x.cpu).map(x => x.mark);
    const humanMarks = seatList.filter(x => !x.cpu).map(x => x.mark);
    const isCpu = seatList.length === 2 && cpuMarks.length === 1;
    game = {
        state, seats, isCpu, locked: false, finishing: false,
        humanMark: isCpu ? humanMarks[0] : null, cpuMark: isCpu ? cpuMarks[0] : null, humans: humanMarks.length,
        moves: [], cache: new Map(), result: null, review: null,
    };

    ui.hideResult();
    ui.buildBoard(settings.size);
    ui.showScreen('game');
    render();
    onPositionChanged(true);
    if (isCpuTurn()) runCpuTurn();
}

function isCpuTurn() {
    return game.state.status === 'playing' && game.seats[currentMark(game.state)].cpu;
}

// ---------- 形勢 (形勢バーと調整用パネルの形勢グラフ) ----------
// 2 人対戦の各局面を解析用の Worker で解析し、各マークの推定勝率を形勢バーに表示する。
// 結果は局面の順に返るので、最新の局面の結果が届くまでは 1 つ前の局面の形勢を表示する。

function stoneCount(state) {
    let n = 0;
    for (const row of state.board) for (const v of row) if (v !== null) n++;
    return n;
}

// 局面 (着手) が変わるたびに呼ぶ。newGame: 対局の開始局面
function onPositionChanged(newGame = false) {
    notifyDebug(newGame);
    analyzeCurrent(newGame);
}

function analyzeCurrent(newGame) {
    const { state } = game;
    if (state.marks.length !== 2) {
        ui.renderAdvantage(state.marks, null);
        return;
    }
    const [a, b] = state.marks;
    const ply = stoneCount(state);
    if (newGame) {
        game.advantagePly = -1;
        ui.renderAdvantage(state.marks, { [a]: 0.5, [b]: 0.5 });
    }
    if (state.status === 'finished') {
        game.advantagePly = ply;
        ui.renderAdvantage(state.marks, { [a]: state.winner === a ? 1 : 0, [b]: state.winner === b ? 1 : 0 });
        return;
    }
    const token = sessionId;
    const current = game;
    // 対局分析で使い回せるよう、結果は局面ごとに game.cache に残す
    requestAnalysis(current.cache, state, s => analyzePosition(s, { newGame })).then((result) => {
        if (token !== sessionId || current !== game) return; // メニュー復帰・リプレイ後の古い結果は捨てる
        current.lastAnalysis = { ply, result };
        debugCall('onAnalysis', { gameId: token, ply, result });
        if (ply < current.advantagePly) return;
        current.advantagePly = ply;
        const p = result.moverWinProb;
        const other = result.mark === a ? b : a;
        ui.renderAdvantage(state.marks, { [result.mark]: p, [other]: 1 - p });
    }).catch((err) => {
        console.error('形勢の解析:', err);
        if (token === sessionId) debugCall('onAnalysis', { gameId: token, ply, error: true });
    });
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
    ui.renderBoard(state, showHints ? currentMark(state) : null);
    ui.renderHud(state, labels(), thinking);
}

function onCell(r, c) {
    if (!game || game.locked || game.state.status !== 'playing') return;
    const mark = currentMark(game.state);
    if (game.seats[mark].cpu) return;
    if (!isValidMove(game.state, mark, r, c)) return;
    play(r, c);
}

function play(r, c) {
    game.state = applyMove(game.state, r, c);
    game.moves.push([r, c]);
    sound.play('mark');
    render();
    onPositionChanged();
    afterMove();
}

function afterMove() {
    const { state } = game;
    for (const mark of state.lastEvent.eliminated) ui.showToast(`${mark} OUT!`, mark);

    if (state.status === 'finished') {
        finishGame();
    } else if (isCpuTurn()) {
        runCpuTurn();
    }
}

function finishGame() {
    const token = sessionId;
    game.locked = true;
    render();
    setTimeout(() => {
        if (token !== sessionId) return;
        const { winner } = game.state;
        if (game.humans === 1) {
            // 人間が 1 人だけ (CPU 戦): その人が勝ったか。CPU のレベルを副題に出す
            const won = !game.seats[winner].cpu;
            game.result = { title: won ? 'YOU WIN!' : 'YOU LOSE…', mark: won ? 'Δ' : 'X', sub: cpuSummary() };
        } else {
            game.result = { title: `${winner} WINS!`, mark: winner };
        }
        showResultDialog();
        sound.play('win');
    }, GAME.resultDelayMs);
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
    game.locked = false;
    play(move[0], move[1]);
}

function showResultDialog(focusAnalyze = false) {
    const canAnalyze = game.state.marks.length === 2;
    ui.showResult(game.result.title, game.result.mark, { canAnalyze, focusAnalyze, subtitle: game.result.sub });
}

// 結果ダイアログの副題: 対戦した CPU のレベル (2 種類まで。それ以上は人数だけ)
function cpuSummary() {
    const levels = Object.values(game.seats).filter(seat => seat.cpu).map(seat => levelLabel(seat.level));
    const unique = [...new Set(levels)];
    return unique.length <= 2 ? unique.join(' / ') : `CPU ×${levels.length}`;
}

// ---------- 対局分析 ----------

function startAnalysis() {
    if (!game || game.state.status !== 'finished' || game.state.marks.length !== 2) return;
    if (!game.review) {
        game.review = createReview({
            size: game.state.size,
            moves: game.moves,
            analyze: s => analyzePosition(s),
            cache: game.cache,
            randomFirstMarks: game.state.marks.filter(m => game.seats[m].cpu),
            onUpdate: renderAnalysis,
        });
    }
    const names = {};
    for (const [m, label] of Object.entries(labels())) {
        names[m] = !game.isCpu ? label : m === game.humanMark ? 'あなた' : 'CPU';
    }
    ui.hideResult();
    ui.showScreen('analysis');
    openAnalysis(game.review, { names, view: game.isCpu ? game.humanMark : game.state.marks[0] });
}

function leaveAnalysis() {
    closeAnalysis();
    ui.showScreen('game');
    showResultDialog(true);
}

function backToMenu() {
    sessionId++;
    closeAnalysis();
    game = null;
    ui.hideResult();
    ui.showScreen('menu');
}

// ---------- 起動 ----------

sound.setEnabled(settings.soundOn);
ui.setSoundIcon(settings.soundOn);

// 最初のユーザー操作で AudioContext を有効化 (自動再生制限)
document.addEventListener('pointerdown', () => sound.unlock(), { once: true, capture: true });

ui.bindEvents({
    onPlayers: (n) => { sound.play('button'); changeSettings(setPlayers(settings, n)); },
    onSeatToggle: (i) => { sound.play('button'); changeSettings(toggleSeat(settings, i)); },
    onSeatLevel: (i, dir) => { sound.play('button'); changeSettings(stepLevel(settings, i, dir)); },
    onSize: (n) => changeSettings(setSize(settings, n)),
    onStart: startGame,
    onCell,
    onHome: () => { sound.play('button'); backToMenu(); },
    onSound: () => {
        settings = { ...settings, soundOn: !settings.soundOn };
        sound.setEnabled(settings.soundOn);
        ui.setSoundIcon(settings.soundOn);
        saveSettings();
        sound.play('button');
    },
    onRulesOpen: () => sound.play('button'),
    onReplay: () => { sound.play('button'); beginGame(); },
    onResultMenu: () => { sound.play('button'); backToMenu(); },
    onAnalyze: () => { sound.play('button'); startAnalysis(); },
    onPress: () => sound.play('button'),
});

initAnalysisView({
    onBack: () => { sound.play('button'); leaveAnalysis(); },
    onPress: () => sound.play('button'),
});

updateMenu();
ui.showScreen('menu');

// URL に ?debug を付けると調整用パネル (Lv4 の強さ調整・形勢グラフ) を表示する
if (new URLSearchParams(location.search).has('debug')) {
    import('./debug-panel.js').then((m) => {
        debugHooks = m.init();
        // 読み込み前に始まった対局があれば、その局面から表示する
        notifyDebug(true);
        const last = game?.lastAnalysis;
        if (last && last.ply === stoneCount(game.state)) debugCall('onAnalysis', { gameId: sessionId, ...last });
    }).catch(err => console.error('debug panel:', err));
}
