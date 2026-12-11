// DOM 操作・描画。ゲーム状態は持たず、渡された値を描画するだけ。

import { currentMark, isValidMove, MARKS } from './rules.js';
import { setupRulesHelp } from './rules-help.js';
import { ADVANTAGE_BAR } from './gameConfig.js';

const $ = (id) => document.getElementById(id);

const MARK_CLASS = { 'X': 'mark-X', 'O': 'mark-O', 'Δ': 'mark-delta', '#': 'mark-hash', '&': 'mark-amp' };
const MARK_CLASSES = Object.values(MARK_CLASS);

const el = {
    menuScreen: $('menu-screen'),
    gameScreen: $('game-screen'),
    analysisScreen: $('analysis-screen'),
    playersGroup: $('players-group'),
    seats: $('seats'),
    slider: $('size-slider'),
    sizeDisplay: $('size-display'),
    sizeMin: $('size-min'),
    sizeMax: $('size-max'),
    sizeNote: $('size-note'),
    startButton: $('start-button'),
    soundButtons: [$('sound-toggle-menu'), $('sound-toggle-game'), $('sound-toggle-analysis')],
    hud: $('hud'),
    advantageBar: $('advantage-bar'),
    board: $('board'),
    toast: $('toast'),
    resultOverlay: $('result-overlay'),
    resultTitle: $('result-title'),
    resultSub: $('result-sub'),
    analyzeButton: $('analyze-button'),
    rulesOverlay: $('rules-overlay'),
    rulesClose: $('rules-close'),
    rulesBody: $('rules-body'),
    messageOverlay: $('message-overlay'),
    messageTitle: $('message-title'),
    messageBody: $('message-body'),
    messageOk: $('message-ok'),
};

let cells = [];
let boardSize = 0;
let toastTimer = null;
let rulesOpener = null;
let rulesHelp = null;

// ---------- 初期化 ----------

// handlers: onPlayers(人数), onSeatToggle(席), onSeatLevel(席, +1 | -1), onSize, onStart, onCell, onHome, onSound,
//           onRulesOpen, onReplay, onResultMenu, onAnalyze, onPress
export function bindEvents(h) {
    el.playersGroup.addEventListener('click', (e) => {
        const btn = e.target.closest('button');
        if (btn && !btn.disabled) h.onPlayers(Number(btn.dataset.value));
    });
    buildSeats();
    el.seats.addEventListener('click', (e) => {
        const btn = e.target.closest('button');
        const seat = btn?.closest('.seat');
        if (!btn || btn.disabled || !seat) return;
        const i = Number(seat.dataset.seat);
        if (btn.classList.contains('seat__toggle')) h.onSeatToggle(i);
        else if (btn.dataset.dir) h.onSeatLevel(i, Number(btn.dataset.dir));
    });

    el.slider.addEventListener('input', () => h.onSize(Number(el.slider.value)));
    el.startButton.addEventListener('click', h.onStart);

    el.board.addEventListener('click', (e) => {
        const cell = e.target.closest('.cell');
        if (cell) h.onCell(Number(cell.dataset.r), Number(cell.dataset.c));
    });

    $('return-to-menu').addEventListener('click', h.onHome);
    el.soundButtons.forEach(b => b.addEventListener('click', h.onSound));
    rulesHelp = setupRulesHelp(el.rulesBody, h.onPress);
    $('rules-open-menu').addEventListener('click', (e) => openRules(e.currentTarget, h));
    $('rules-open-game').addEventListener('click', (e) => openRules(e.currentTarget, h));
    el.rulesClose.addEventListener('click', () => closeRules(h));
    el.rulesOverlay.addEventListener('click', (e) => { if (e.target === el.rulesOverlay) closeRules(h); });
    el.messageOk.addEventListener('click', () => { h.onPress(); hideMessage(); });

    $('replay-button').addEventListener('click', h.onReplay);
    $('result-menu-button').addEventListener('click', h.onResultMenu);
    el.analyzeButton.addEventListener('click', h.onAnalyze);

    document.addEventListener('keydown', (e) => {
        if (!el.messageOverlay.hidden) {
            if (e.key === 'Escape') hideMessage();
            return;
        }
        if (el.rulesOverlay.hidden) return;
        if (e.key === 'Escape' || e.key === 'Backspace') {
            e.preventDefault();
            closeRules(h);
        } else if (e.key === 'ArrowLeft') {
            e.preventDefault();
            rulesHelp.prev();
        } else if (e.key === 'ArrowRight') {
            e.preventDefault();
            rulesHelp.next();
        }
    });
}

// ---------- 画面切替 / メニュー ----------

// name: 'menu' | 'game' | 'analysis'
export function showScreen(name) {
    el.menuScreen.hidden = name !== 'menu';
    el.gameScreen.hidden = name !== 'game';
    el.analysisScreen.hidden = name !== 'analysis';
    window.scrollTo(0, 0);
}

function setRadio(group, predicate) {
    for (const btn of group.querySelectorAll('button')) {
        const on = predicate(btn);
        btn.classList.toggle('is-active', on);
        btn.setAttribute('aria-checked', String(on));
    }
}

// 席のタイル (最大人数ぶんを 1 度だけ作り、人数に応じて出し入れする。押している最中の要素を作り直さないため)。
// タイルの大きさは人数によらず同じ。並べ方は CSS (.seats[data-players])
// レベルの矢印: 1 マス単位のドット絵 (9×5) の塗りつぶした三角形。3 倍の大きさで描いて輪郭をにじませない
function triangle(up) {
    let d = '';
    for (let r = 0; r < 5; r++) {
        const y = up ? r : 4 - r;
        d += `M${4 - r} ${y}h${2 * r + 1}v1h-${2 * r + 1}z`;
    }
    return `<svg viewBox="0 0 9 5" width="27" height="15" shape-rendering="crispEdges" aria-hidden="true"><path d="${d}" fill="currentColor"/></svg>`;
}
const ARROW = { up: triangle(true), down: triangle(false) };
let seatEls = [];

function buildSeats() {
    seatEls = MARKS.map((mark, i) => {
        const seat = document.createElement('div');
        seat.className = `pix seat ${MARK_CLASS[mark]}`;
        seat.dataset.seat = String(i);
        seat.innerHTML = '<div class="pix__face seat__face">'
            + '<button class="seat__toggle" type="button"></button>'
            + '<span class="seat__mark"></span>'
            + '<span class="seat__label"></span>'
            + '<span class="seat__step">'
            + `<button class="seat__arrow" type="button" data-dir="1">${ARROW.up}</button>`
            + `<button class="seat__arrow" type="button" data-dir="-1">${ARROW.down}</button>`
            + '</span></div>';
        seat.querySelector('.seat__mark').textContent = mark;
        el.seats.appendChild(seat);
        return {
            seat,
            toggle: seat.querySelector('.seat__toggle'),
            label: seat.querySelector('.seat__label'),
            step: seat.querySelector('.seat__step'),
            up: seat.querySelector('[data-dir="1"]'),
            down: seat.querySelector('[data-dir="-1"]'),
        };
    });
}

// view: settings.js の menuView の結果
export function renderMenu(view) {
    setRadio(el.playersGroup, b => Number(b.dataset.value) === view.players);
    el.seats.dataset.players = String(view.players);
    seatEls.forEach((s, i) => {
        const v = view.seats[i];
        s.seat.hidden = !v;
        if (!v) return;
        s.seat.classList.toggle('is-cpu', v.cpu);
        s.seat.classList.toggle('is-player', !v.cpu);
        s.label.textContent = v.cpu ? v.levelLabel : 'PLAYER';
        s.toggle.setAttribute('aria-pressed', String(v.cpu));
        s.toggle.setAttribute('aria-label', v.cpu
            ? `${v.mark} CPU ${v.levelLabel} (押すとプレイヤーに切り替え)` : `${v.mark} プレイヤー (押すとCPUに切り替え)`);
        s.step.hidden = !v.cpu;
        s.up.disabled = !v.canUp;
        s.down.disabled = !v.canDown;
        s.up.setAttribute('aria-label', `${v.mark} のCPUを強くする`);
        s.down.setAttribute('aria-label', `${v.mark} のCPUを弱くする`);
    });

    const { range } = view;
    el.slider.min = String(range.min);
    el.slider.max = String(range.max);
    el.slider.step = String(range.step);
    el.slider.value = String(view.size);
    el.slider.disabled = range.min === range.max;
    el.sizeDisplay.textContent = `${view.size}×${view.size}`;
    el.sizeMin.textContent = `${range.min}×${range.min}`;
    el.sizeMax.textContent = `${range.max}×${range.max}`;
    const note = SIZE_NOTES[range.note] ?? '';
    el.sizeNote.textContent = note;
    el.sizeNote.hidden = !note;
}

// 盤面サイズの範囲が狭められている理由 (settings.js の sizeRange の note)
const SIZE_NOTES = { odd: 'CPU戦は奇数サイズのみ', model: 'CPU対応サイズのみ' };

export function setSoundIcon(on) {
    for (const b of el.soundButtons) b.classList.toggle('is-muted', !on);
}

export function setStartLoading(loading) {
    el.startButton.classList.toggle('is-loading', loading);
    el.startButton.disabled = loading;
    el.startButton.querySelector('.start__text').textContent = loading ? 'LOADING' : 'START';
}

// ---------- 盤面 ----------

export function buildBoard(size) {
    boardSize = size;
    el.board.style.setProperty('--size', size);
    el.board.replaceChildren();
    cells = [];
    for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
            const cell = document.createElement('button');
            cell.type = 'button';
            cell.className = 'cell';
            cell.dataset.r = r;
            cell.dataset.c = c;
            cell.innerHTML = '<span class="cell__face"><span class="cell__mark"></span>'
                + '<span class="cell__frame"></span><span class="cell__badge"></span></span>';
            el.board.appendChild(cell);
            cells.push({ cell, mark: cell.querySelector('.cell__mark'), text: null, klass: '' });
        }
    }
}

// hintMark: 設置可能マスを表示するマーク (null なら表示しない)
export function renderBoard(state, hintMark) {
    const lastCells = new Set();
    for (const m of state.marks) {
        const last = state.lastMove[m];
        if (last) lastCells.add(last[0] * boardSize + last[1]);
    }

    for (let r = 0; r < boardSize; r++) {
        for (let c = 0; c < boardSize; c++) {
            const i = r * boardSize + c;
            const entry = cells[i];
            const piece = state.board[r][c];
            let klass = 'cell';
            let valid = false;

            if (piece) {
                klass += ` ${MARK_CLASS[piece]} ${lastCells.has(i) ? 'cell--last' : 'cell--old'}`;
            } else if (hintMark && isValidMove(state, hintMark, r, c)) {
                valid = true;
                klass += ` ${MARK_CLASS[hintMark]} cell--valid`;
            }

            if (entry.klass !== klass) {
                entry.cell.className = klass;
                entry.klass = klass;
            }
            const text = piece ?? '';
            if (entry.text !== text) {
                entry.mark.textContent = text;
                entry.cell.setAttribute('aria-label', `R${r + 1} C${c + 1} ${piece ?? '空'}`);
                entry.text = text;
            }
            entry.cell.tabIndex = valid ? 0 : -1;
        }
    }
}

// ---------- HUD ----------

// labels: { [mark]: 'P1' | 'CPU' | 'YOU' ... }   thinking: CPU 思考中か
export function renderHud(state, labels, thinking) {
    const turnMark = state.status === 'playing' ? currentMark(state) : null;
    el.hud.replaceChildren();
    for (const mark of state.marks) {
        const out = state.eliminated.includes(mark);
        const isTurn = mark === turnMark;
        const chip = document.createElement('div');
        chip.className = `pix chip ${MARK_CLASS[mark]}`
            + (isTurn ? ' is-turn' : '') + (isTurn && thinking ? ' is-thinking' : '') + (out ? ' is-out' : '');
        const label = out ? 'OUT' : isTurn ? (thinking ? 'THINK' : 'TURN') : labels[mark];
        chip.innerHTML = '<span class="pix__face"><span class="chip__mark"></span><span class="chip__label"></span></span>';
        chip.querySelector('.chip__mark').textContent = mark;
        chip.querySelector('.chip__label').textContent = label;
        el.hud.appendChild(chip);
    }
}

// ---------- 形勢バー ----------

// 勝率が low 以下のマークは最も暗く (マーク色 × dim)、high 以上はマーク色そのもの。間は線形 (gameConfig.js)
const { low: ADV_LOW, high: ADV_HIGH, dim: ADV_DIM } = ADVANTAGE_BAR;

function markRgb(mark) {
    const probe = document.createElement('span');
    probe.className = MARK_CLASS[mark];
    probe.hidden = true;
    document.body.appendChild(probe);
    const rgb = getComputedStyle(probe).getPropertyValue('--mc').split(',').map(x => Number(x.trim()));
    probe.remove();
    return rgb.length === 3 && rgb.every(Number.isFinite) ? rgb : [200, 200, 200];
}

const markRgbCache = {};

// marks: 区間の並び (左から)。probs: { マーク: 勝率 } (合計 1)。null ならバーを隠す (場所は残す)
export function renderAdvantage(marks, probs) {
    const bar = el.advantageBar;
    if (!probs) {
        bar.classList.add('is-off');
        bar.replaceChildren();
        return;
    }
    bar.classList.remove('is-off');
    if (bar.children.length !== marks.length || [...bar.children].some((seg, i) => seg.dataset.mark !== marks[i])) {
        bar.replaceChildren(...marks.map((mark) => {
            const seg = document.createElement('div');
            seg.className = 'adv-bar__seg';
            seg.dataset.mark = mark;
            seg.style.width = `${100 / marks.length}%`;
            return seg;
        }));
    }
    for (const seg of bar.children) {
        const mark = seg.dataset.mark;
        const p = probs[mark];
        const t = (Math.min(ADV_HIGH, Math.max(ADV_LOW, p)) - ADV_LOW) / (ADV_HIGH - ADV_LOW);
        const k = ADV_DIM + (1 - ADV_DIM) * t;
        markRgbCache[mark] ??= markRgb(mark);
        const [r, g, b] = markRgbCache[mark].map(c => Math.round(c * k * 0.8));
        seg.style.width = `${(p * 100).toFixed(2)}%`;
        seg.style.backgroundColor = `rgb(${r}, ${g}, ${b})`;
    }
    bar.setAttribute('aria-label', '形勢 ' + marks.map(m => `${m} ${Math.round(probs[m] * 100)}%`).join('、'));
}

// ---------- トースト / ダイアログ ----------

export function showToast(text, mark) {
    clearTimeout(toastTimer);
    el.toast.classList.remove(...MARK_CLASSES);
    if (mark) el.toast.classList.add(MARK_CLASS[mark]);
    el.toast.textContent = text;
    el.toast.hidden = false;
    toastTimer = setTimeout(() => { el.toast.hidden = true; }, 1200);
}

// canAnalyze: ANALYZE ボタンを出すか (2 人の対局のみ)。focusAnalyze: 分析画面から戻ったときは ANALYZE にフォーカス
// subtitle: タイトルの下の小さい行 (CPU 戦で戦った CPU のレベル)。空なら行ごと隠す
export function showResult(title, mark, { canAnalyze = false, focusAnalyze = false, subtitle = '' } = {}) {
    el.resultTitle.classList.remove(...MARK_CLASSES);
    if (mark) el.resultTitle.classList.add(MARK_CLASS[mark]);
    el.resultTitle.textContent = title;
    el.resultSub.textContent = subtitle;
    el.resultSub.hidden = !subtitle;
    el.analyzeButton.hidden = !canAnalyze;
    el.resultOverlay.hidden = false;
    (focusAnalyze && canAnalyze ? el.analyzeButton : $('replay-button')).focus();
}

export function hideResult() {
    el.resultOverlay.hidden = true;
    el.toast.hidden = true;
}

function openRules(opener, h) {
    rulesOpener = opener;
    h.onRulesOpen();
    el.rulesOverlay.hidden = false;
    rulesHelp.start();
    el.rulesClose.focus();
}

function closeRules(h) {
    if (el.rulesOverlay.hidden) return;
    h.onPress();
    el.rulesOverlay.hidden = true;
    rulesHelp.stop();
    rulesOpener?.focus();
}

export function showMessage(title, body) {
    el.messageTitle.textContent = title;
    el.messageBody.textContent = body;
    el.messageOverlay.hidden = false;
    el.messageOk.focus();
}

function hideMessage() {
    el.messageOverlay.hidden = true;
}
