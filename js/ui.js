// DOM 操作・描画。ゲーム状態は持たず、渡された値を描画するだけ。

import { currentMark, isValidMove, isPerimeter, MARKS } from './rules.js';
import { setupRulesHelp } from './rules-help.js';
import { shatterPieces, area, centroid, crackPlan, shardsFromCrack } from './shatter.js';
import { ADVANTAGE_BAR, FX } from './gameConfig.js';
import { setMarkIcon } from './mark-icons.js';
import { evenProb } from './winrate.js';

const $ = (id) => document.getElementById(id);

const MARK_CLASS = { 'X': 'mark-X', 'O': 'mark-O', 'Δ': 'mark-delta', '#': 'mark-hash', '&': 'mark-amp' };
const MARK_CLASSES = Object.values(MARK_CLASS);

const el = {
    menuScreen: $('menu-screen'),
    gameScreen: $('game-screen'),
    matchScreen: $('match-screen'),
    matchCode: $('match-code'),
    matchCount: $('match-count'),
    matchSize: $('match-size'),
    matchSeats: $('match-seats'),
    matchStatus: $('match-status'),
    matchStart: $('match-start'),
    matchNote: $('match-note'),
    matchLeave: $('match-leave'),
    analysisScreen: $('analysis-screen'),
    playersGroup: $('players-group'),
    seats: $('seats'),
    slider: $('size-slider'),
    sizeDisplay: $('size-display'),
    sizeMin: $('size-min'),
    sizeMax: $('size-max'),
    sizeNote: $('size-note'),
    startButton: $('start-button'),
    soundButtons: [$('sound-toggle-menu'), $('sound-toggle-game'), $('sound-toggle-analysis'), $('sound-toggle-match')],
    vibrateButtons: [$('vibrate-toggle-menu'), $('vibrate-toggle-game')],
    hud: $('hud'),
    advantageBar: $('advantage-bar'),
    advantageFx: $('adv-fx'),
    board: $('board'),
    toast: $('toast'),
    rulesOverlay: $('rules-overlay'),
    rulesClose: $('rules-close'),
    rulesBody: $('rules-body'),
    messageOverlay: $('message-overlay'),
    messageTitle: $('message-title'),
    messageBody: $('message-body'),
    messageOk: $('message-ok'),
    messageCancel: $('message-cancel'),
    onlineButton: $('online-button'),
    onlineOverlay: $('online-overlay'),
    onlineEntry: $('online-entry'),
    onlineCreate: $('online-create'),
    onlineSize: $('online-size-slider'),
    onlineSizeDisplay: $('online-size-display'),
    onlineSizeMin: $('online-size-min'),
    onlineSizeMax: $('online-size-max'),
    onlineJoinForm: $('online-join-form'),
    onlineJoin: $('online-join'),
    onlineCode: $('online-code'),
    onlineStatus: $('online-status'),
    onlineClose: $('online-close'),
    clocks: $('clocks'),
    netStatus: $('net-status'),
};

let cells = [];
let boardSize = 0;
let fxLayer = null;
let toastTimer = null;
let rulesOpener = null;
let rulesHelp = null;

// ---------- 初期化 ----------

// handlers: onPlayers(人数), onSeatToggle(席), onSeatLevel(席, +1 | -1), onSize, onStart, onCell, onHome, onSound, onVibrate,
//           onRulesOpen, onReplay, onResultMenu, onAnalyze, onPress,
//           onOnlineOpen, onOnlineSize(盤面サイズ), onOnlineCreate, onOnlineJoin(入力された合言葉), onOnlineClose,
//           onMatchAdd, onMatchRemove(席), onMatchLevel(席, +1 | -1), onMatchStart, onMatchLeave (マッチング画面)
const RESULT_ACTIONS = { replay: 'onReplay', menu: 'onResultMenu', analyze: 'onAnalyze' };

export function bindEvents(h) {
    applyFxTiming();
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
        // 盤面中央の文字の下のボタン (結果)
        const btn = e.target.closest('.fx-btn');
        if (btn) {
            if (!btn.disabled) h[RESULT_ACTIONS[btn.dataset.act]]();
            return;
        }
        // 勝敗の文字を押すと、出たときのノイズ (色ずれ・スキャンライン) がもう一度流れる
        const bannerText = e.target.closest('.fx-banner__text');
        if (bannerText) {
            fxBannerNoise(bannerText);
            return;
        }
        const cell = e.target.closest('.cell');
        if (cell) h.onCell(Number(cell.dataset.r), Number(cell.dataset.c));
    });

    $('return-to-menu').addEventListener('click', h.onHome);
    el.soundButtons.forEach(b => b.addEventListener('click', h.onSound));
    el.vibrateButtons.forEach(b => b.addEventListener('click', h.onVibrate));
    rulesHelp = setupRulesHelp(el.rulesBody, h.onPress);
    $('rules-open-menu').addEventListener('click', (e) => openRules(e.currentTarget, h));
    $('rules-open-game').addEventListener('click', (e) => openRules(e.currentTarget, h));
    el.rulesClose.addEventListener('click', () => closeRules(h));
    el.rulesOverlay.addEventListener('click', (e) => { if (e.target === el.rulesOverlay) closeRules(h); });
    el.messageOk.addEventListener('click', () => {
        const confirm = messageConfirm;
        h.onPress();
        hideMessage();
        confirm?.();
    });
    el.messageCancel.addEventListener('click', () => { h.onPress(); hideMessage(); });

    el.onlineButton.addEventListener('click', h.onOnlineOpen);
    el.onlineSize.addEventListener('input', () => h.onOnlineSize(Number(el.onlineSize.value)));
    el.onlineCreate.addEventListener('click', h.onOnlineCreate);
    el.onlineJoinForm.addEventListener('submit', (e) => {
        e.preventDefault();
        h.onOnlineJoin(el.onlineCode.value);
    });
    el.onlineCode.addEventListener('input', () => {
        el.onlineCode.value = el.onlineCode.value.toUpperCase();
    });
    el.onlineClose.addEventListener('click', h.onOnlineClose);

    buildMatchSeats();
    el.matchSeats.addEventListener('click', (e) => {
        const btn = e.target.closest('button');
        const seat = btn?.closest('.seat');
        if (!btn || btn.disabled || !seat) return;
        const i = Number(seat.dataset.seat);
        if (btn.classList.contains('seat__toggle')) h.onMatchAdd();
        else if (btn.classList.contains('seat__remove')) h.onMatchRemove(i);
        else if (btn.dataset.dir) h.onMatchLevel(i, Number(btn.dataset.dir));
    });
    el.matchStart.addEventListener('click', h.onMatchStart);
    el.matchLeave.addEventListener('click', h.onMatchLeave);

    document.addEventListener('keydown', (e) => {
        if (!el.messageOverlay.hidden) {
            if (e.key === 'Escape') hideMessage();
            return;
        }
        if (!el.onlineOverlay.hidden) {
            if (e.key === 'Escape') h.onOnlineClose();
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

// name: 'menu' | 'match' | 'game' | 'analysis'
export function showScreen(name) {
    el.menuScreen.hidden = name !== 'menu';
    el.matchScreen.hidden = name !== 'match';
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

// available: 振動できる環境か (できなければボタンを出さない)
export function setVibrateIcon(on, available) {
    for (const b of el.vibrateButtons) {
        b.hidden = !available;
        b.classList.toggle('is-muted', !on);
        b.setAttribute('aria-pressed', String(on));
    }
}

function showLoading(button, loading) {
    button.classList.toggle('is-loading', loading);
    button.querySelector('.start__text').textContent = loading ? 'LOADING' : 'START';
}

export function setStartLoading(loading) {
    showLoading(el.startButton, loading);
    el.startButton.disabled = loading;
}

// ---------- マッチング画面 (オンライン対戦の部屋) ----------

let matchEls = [];

// 席のタイル 5 枚 (ホーム画面の席と同じ見た目)。空いた次の 1 枚は、ホストには CPU を足すボタンになる
function buildMatchSeats() {
    matchEls = MARKS.map((mark, i) => {
        const seat = document.createElement('div');
        seat.dataset.seat = String(i);
        seat.innerHTML = '<div class="pix__face seat__face">'
            + '<button class="seat__toggle" type="button"></button>'
            + '<span class="seat__tag">HOST</span>'
            + '<span class="seat__mark"></span>'
            + '<span class="seat__label"></span>'
            + '<span class="seat__step">'
            + `<button class="seat__arrow" type="button" data-dir="1">${ARROW.up}</button>`
            + `<button class="seat__arrow" type="button" data-dir="-1">${ARROW.down}</button>`
            + '</span>'
            + '<button class="seat__remove" type="button">×</button></div>';
        el.matchSeats.appendChild(seat);
        const q = sel => seat.querySelector(sel);
        return {
            seat, mark,
            add: q('.seat__toggle'), tag: q('.seat__tag'), glyph: q('.seat__mark'), label: q('.seat__label'),
            step: q('.seat__step'), up: q('[data-dir="1"]'), down: q('[data-dir="-1"]'), remove: q('.seat__remove'),
        };
    });
}

// view: { code, size, count: 席の数, slots: 5 枚のタイル (null は出さない),
//           { type: 'add' } | { type: 'cpu', levelLabel, editable, canUp, canDown } | { type: 'human', me, host, away: '' | 'OFFLINE' | 'RESULT' }
//         status: 上の 1 行 (接続の状態・自動開始まで), isHost, canStart, loading, note: START の下の 1 行 }
export function renderMatch(view) {
    el.matchCode.textContent = view.code;
    el.matchSize.textContent = view.size ? `BOARD ${view.size}×${view.size}` : '';
    el.matchCount.textContent = `${view.count}/${MARKS.length}`;
    el.matchSeats.dataset.players = String(view.slots.filter(Boolean).length);
    matchEls.forEach((s, i) => {
        const v = view.slots[i];
        s.seat.hidden = !v;
        if (!v) return;
        const add = v.type === 'add';
        const cpu = v.type === 'cpu';
        const klass = `pix seat ${add ? 'is-add' : `${MARK_CLASS[s.mark]} ${cpu ? 'is-cpu' : 'is-player'}`}`
            + (v.me ? ' is-me' : '') + (v.away ? ' is-away' : '');
        if (s.seat.className !== klass) s.seat.className = klass;
        s.add.hidden = !add;
        s.add.setAttribute('aria-label', 'CPU を追加');
        s.tag.hidden = !v.host;
        s.glyph.textContent = add ? '+' : s.mark;
        s.label.textContent = add ? 'CPU' : cpu ? v.levelLabel : v.away || (v.me ? 'YOU' : 'PLAYER');
        const editable = cpu && v.editable;
        s.step.hidden = !editable;
        s.remove.hidden = !editable;
        if (!editable) return;
        s.up.disabled = !v.canUp;
        s.down.disabled = !v.canDown;
        s.up.setAttribute('aria-label', `${s.mark} のCPUを強くする`);
        s.down.setAttribute('aria-label', `${s.mark} のCPUを弱くする`);
        s.remove.setAttribute('aria-label', `${s.mark} のCPUを外す`);
    });
    el.matchStatus.textContent = view.status;
    el.matchStart.hidden = !view.isHost;
    showLoading(el.matchStart, view.loading);
    el.matchStart.disabled = !view.canStart || view.loading;
    el.matchNote.textContent = view.note;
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
            cells.push({ cell, face: cell.firstElementChild, mark: cell.querySelector('.cell__mark'), text: null, klass: '' });
        }
    }
    // 演出 (破片・衝撃波・文字・花火) を重ねる層。盤面の上にぴったり重ね、押す操作は下のマスに通す
    fxLayer = document.createElement('div');
    fxLayer.className = 'board-fx';
    fxLayer.setAttribute('aria-hidden', 'true');
    el.board.appendChild(fxLayer);
}

// hintMark: 設置可能マスを表示するマーク (null なら表示しない)
// dead: 脱落したマークとして (彩度を落として) 表示するマーク。脱落の演出が済んだものだけを渡す
export function renderBoard(state, hintMark, dead = state.eliminated) {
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
                klass += ` ${MARK_CLASS[piece]} ${dead.includes(piece) ? 'cell--dead' : lastCells.has(i) ? 'cell--last' : 'cell--old'}`;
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
// outMarks: OUT と表示するマーク (脱落の演出が済んだもの)。winMark: WIN! と表示するマーク (勝利の演出で形勢バーが満タンになった後)
export function renderHud(state, labels, thinking, outMarks = state.eliminated, winMark = null) {
    const turnMark = state.status === 'playing' ? currentMark(state) : null;
    el.hud.replaceChildren();
    for (const mark of state.marks) {
        const out = outMarks.includes(mark);
        const isTurn = mark === turnMark;
        const win = mark === winMark;
        const chip = document.createElement('div');
        chip.dataset.mark = mark;
        chip.className = `pix chip ${MARK_CLASS[mark]}`
            + (isTurn ? ' is-turn' : '') + (isTurn && thinking ? ' is-thinking' : '') + (out ? ' is-out' : '')
            + (win ? ' is-win' : '');
        const label = out ? 'OUT' : win ? 'WIN!' : isTurn ? (thinking ? 'THINK' : 'TURN') : labels[mark];
        chip.innerHTML = '<span class="pix__face"><span class="chip__mark"></span><span class="chip__label"></span></span>';
        setMarkIcon(chip.querySelector('.chip__mark'), mark);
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
    // 明るさは、残っている人数の等分 (1/n) が 2 人戦の 50% と同じになるように換算する (2 人なら勝率そのまま)
    const n = Math.max(2, marks.filter(m => probs[m] > 0).length);
    for (const seg of bar.children) {
        const mark = seg.dataset.mark;
        const p = probs[mark];
        const even = evenProb(p, n);
        const t = (Math.min(ADV_HIGH, Math.max(ADV_LOW, even)) - ADV_LOW) / (ADV_HIGH - ADV_LOW);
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

let messageConfirm = null; // 確認のダイアログで OK を押したときに呼ぶ (お知らせなら null)

// onConfirm: 渡すと確認のダイアログになる (CANCEL が出る。OK で onConfirm を呼ぶ)。
// 表示中にもう一度呼ぶと、後の内容に置き換わる (前の確認は取り消し)
export function showMessage(title, body, { onConfirm = null } = {}) {
    messageConfirm = onConfirm;
    el.messageTitle.textContent = title;
    el.messageBody.textContent = body;
    el.messageCancel.hidden = !onConfirm;
    el.messageOverlay.hidden = false;
    (onConfirm ? el.messageCancel : el.messageOk).focus(); // 確認では、うっかり Enter で進まないように CANCEL を選んでおく
}

function hideMessage() {
    el.messageOverlay.hidden = true;
    messageConfirm = null;
}

// 確認のダイアログが出ていれば取り消す (確認する必要が無くなったとき)
export function closeConfirm() {
    if (messageConfirm) hideMessage();
}

// オンライン対戦のダイアログ (部屋を作る / 合言葉で入る)。view: null なら閉じる。
//   { size: 作る部屋の盤面サイズ (sizeMin〜sizeMax), status: 下の 1 行の文字, waiting: status を待機中の表示 (点滅) にするか,
//     busy: 通信中 (ボタンを押せなくする) }
export function renderOnline(view) {
    const wasHidden = el.onlineOverlay.hidden;
    el.onlineOverlay.hidden = !view;
    if (!view) return;
    el.onlineSize.min = String(view.sizeMin);
    el.onlineSize.max = String(view.sizeMax);
    el.onlineSize.value = String(view.size);
    el.onlineSize.disabled = !!view.busy;
    el.onlineSizeDisplay.textContent = `${view.size}×${view.size}`;
    el.onlineSizeMin.textContent = `${view.sizeMin}×${view.sizeMin}`;
    el.onlineSizeMax.textContent = `${view.sizeMax}×${view.sizeMax}`;
    el.onlineCreate.disabled = !!view.busy;
    el.onlineJoin.disabled = !!view.busy;
    el.onlineCode.disabled = !!view.busy;
    el.onlineStatus.textContent = view.status ?? '';
    el.onlineStatus.classList.toggle('is-waiting', !!view.waiting);
    el.onlineClose.querySelector('.pix__face').textContent = view.busy ? 'CANCEL' : 'CLOSE';
    if (wasHidden) {
        el.onlineCode.value = '';
        el.onlineCreate.focus();
    }
    if (view.prefill && !el.onlineCode.value) el.onlineCode.value = view.prefill;
}

// ---------- オンライン対戦の持ち時間と接続の状態 (盤面の下) ----------

// list: [{ mark, name, base: ベースの残り (手番でなければ空), extra: '+追加の残り', active: 手番, low: 残りわずか }] (席の順)。null なら隠す
export function renderClocks(list) {
    el.clocks.hidden = !list;
    if (!list) return;
    if (el.clocks.children.length !== list.length) {
        el.clocks.replaceChildren(...list.map(() => {
            const node = document.createElement('div');
            node.innerHTML = '<span class="clock__mark"></span><span class="clock__name"></span>'
                + '<span class="clock__time"><span class="clock__base"></span><span class="clock__extra"></span></span>';
            return node;
        }));
    }
    list.forEach((c, i) => {
        const node = el.clocks.children[i];
        const klass = `clock ${MARK_CLASS[c.mark]}${c.active ? ' is-active' : ''}${c.low ? ' is-low' : ''}`;
        if (node.className !== klass) node.className = klass;
        const [markNode, nameNode, timeNode] = node.children;
        const [baseNode, extraNode] = timeNode.children;
        setMarkIcon(markNode, c.mark);
        for (const [target, text] of [[nameNode, c.name], [baseNode, c.base], [extraNode, c.extra]]) {
            if (target.textContent !== text) target.textContent = text;
        }
    });
}

export function setNetStatus(text) {
    el.netStatus.textContent = text;
    el.netStatus.hidden = !text;
}

// ---------- 演出 (順番と時間の管理は fx.js。ここは要素とクラスの付け外しだけ) ----------
// 演出のクラスはマス本体 (.cell__face) と演出の層 (.board-fx) に付ける。renderBoard はマスの className を
// 書き換えるので、そこには付けない。時間は gameConfig.js の FX (CSS には CSS 変数 --fx-* で渡す)

export function reducedMotion() {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

// FX の時間を CSS 変数にする (CSS のアニメーションの長さを gameConfig.js だけで変えられるように)
function applyFxTiming() {
    const root = document.documentElement.style;
    const ms = (name, v) => root.setProperty(name, `${v}ms`);
    const { finisher: f, elimination: e, result: r, hints: h } = FX;
    ms('--fx-hitstop', f.hitStopMs);
    ms('--fx-slam', f.slamMs);
    root.setProperty('--fx-slam-scale', String(f.scale));
    ms('--fx-flash', f.flashMs);
    ms('--fx-shockwave', f.shockwaveMs);
    ms('--fx-stuck', e.stuckMs);
    ms('--fx-shatter', e.shatterMs);
    ms('--fx-crack-run', e.crackRunMs);
    ms('--fx-wave', r.waveMs);
    ms('--fx-banner', r.bannerMs);
    ms('--fx-firework', r.fireworkMs);
    ms('--fx-fade', r.fadeMs);
    ms('--fx-gauge-fill', r.gaugeFillMs);
    ms('--fx-gauge-burst', r.gaugeBurstMs);
    root.setProperty('--fx-gauge-peak', `${r.gaugePeakPx}px`);
    root.setProperty('--fx-gauge-height', `${r.gaugeHeightPx}px`);
    ms('--fx-gauge-spark', r.gaugeSparkMs);
    ms('--fx-gauge-pop', r.gaugePopMs);
    ms('--fx-screen-flash', r.screenFlashMs);
    ms('--fx-actions-fade', r.actionsFadeMs);
    root.setProperty('--fx-result-dim', String(r.boardDim));
    ms('--fx-swing-invert', FX.swing.invertMs);
    root.setProperty('--fx-crit-dim', String(FX.critical.dim));
    ms('--fx-crit-dim-ms', FX.critical.dimMs);
    ms('--fx-chance-beat', FX.chance.beatMs);
    ms('--fx-chance-text', FX.chance.textMs);
    ms('--fx-swing-fill', FX.swing.fillMs);
    ms('--fx-swing-text', FX.swing.textMs);
    ms('--fx-origin', h.originMs);
    ms('--fx-appear', h.appearMs);
    ms('--fx-jump', h.jumpFlightMs);
}

const fxTimers = new WeakMap();

// el に klass を付けてアニメーションを最初から再生し、ms 後に外す
function flashClass(el_, klass, ms) {
    const timers = fxTimers.get(el_) ?? {};
    clearTimeout(timers[klass]);
    el_.classList.remove(klass);
    void el_.offsetWidth;
    el_.classList.add(klass);
    timers[klass] = setTimeout(() => el_.classList.remove(klass), ms);
    fxTimers.set(el_, timers);
}

function cellAt(r, c) {
    return cells[r * boardSize + c];
}

// マスの中心 (演出の層の座標) と大きさ
function cellBox(r, c) {
    const { cell } = cellAt(r, c);
    const w = cell.offsetWidth;
    return { x: cell.offsetLeft + w / 2, y: cell.offsetTop + cell.offsetHeight / 2, w, left: cell.offsetLeft, top: cell.offsetTop };
}

function fxElement(klass, mark) {
    const node = document.createElement('div');
    node.className = klass + (mark ? ` ${MARK_CLASS[mark]}` : '');
    fxLayer.appendChild(node);
    return node;
}

function removeLater(node, ms) {
    setTimeout(() => node.remove(), ms);
}

// 演出をすべて消す (対局を離れる・やり直すとき)
export function clearFx() {
    fxLayer?.replaceChildren();
    cracks.clear();
    el.advantageFx.replaceChildren();
    el.advantageBar.classList.remove('fx-charge', 'fx-full', 'fx-burst', 'fx-dim', ...MARK_CLASSES);
    document.querySelectorAll('.fx-screen-flash').forEach(x => x.remove());
    clearTimeout(toastTimer);
    el.toast.hidden = true;
    el.board.classList.remove('fx-quake', 'fx-lose', 'fx-result', 'fx-mono', 'fx-crit', 'fx-heartbeat');
    el.advantageBar.classList.remove('fx-chance');
    el.hud.classList.remove('fx-mono');
    el.gameScreen.classList.remove('fx-quake');
    document.querySelectorAll('.fx-invert').forEach(x => x.remove());
    el.advantageBar.classList.remove('fx-surge', 'fx-swing-charge');
    for (const seg of el.advantageBar.children) seg.classList.remove('is-surge');
    for (const entry of cells) {
        entry.face.className = 'cell__face';
        entry.face.style.removeProperty('--d');
        entry.cell.style.removeProperty('z-index');
    }
    for (const chip of el.hud.children) chip.classList.remove('fx-chip-shake');
}

// ---- とどめ ----

// 置いたマスのマークが大きく現れて止まり (ヒットストップ)、叩きつけられて縮む。閃光・衝撃波・盤面の揺れ
export function fxFinisher(r, c, mark) {
    const { hitStopMs, slamMs, flashMs, shockwaveMs, quakeMs, quakePx } = FX.finisher;
    const entry = cellAt(r, c);
    entry.cell.style.zIndex = '3'; // 拡大したマークを隣のマスより前に出す
    flashClass(entry.face, 'fx-slam', hitStopMs + slamMs);
    setTimeout(() => entry.cell.style.removeProperty('z-index'), hitStopMs + slamMs);
    if (reducedMotion()) return;

    setTimeout(() => {
        removeLater(fxElement('fx-flash'), flashMs);
        // 衝撃波: 置いたマスを中心に、盤面の一番遠い角まで届く輪
        const { x, y } = cellBox(r, c);
        const W = el.board.clientWidth;
        const H = el.board.clientHeight;
        const radius = Math.hypot(Math.max(x, W - x), Math.max(y, H - y));
        const ring = fxElement('fx-ring', mark);
        ring.style.cssText = `left:${x - radius}px;top:${y - radius}px;width:${radius * 2}px;height:${radius * 2}px;`;
        removeLater(ring, shockwaveMs);
        fxQuake(quakeMs, quakePx);
    }, hitStopMs);
}

// 盤面全体の揺れ (だんだん弱まる)。px: 最大の幅
export function fxQuake(ms, px) {
    if (reducedMotion()) return;
    el.board.style.setProperty('--fx-quake', `${ms}ms`);
    el.board.style.setProperty('--fx-quake-px', `${px}px`);
    flashClass(el.board, 'fx-quake', ms);
}

// ---- 脱落 ----

// 詰んだ人の ● の周り 8 マス (盤外は除く) が赤く光って震える。動きを減らす設定では赤の点滅 2 回
export function fxStuck(around) {
    const { stuckMs, reducedBlinkMs } = FX.elimination;
    for (const [r, c] of around) {
        const { face } = cellAt(r, c);
        if (reducedMotion()) {
            for (let k = 0; k < 2; k++) {
                setTimeout(() => face.classList.add('fx-red'), k * 2 * reducedBlinkMs);
                setTimeout(() => face.classList.remove('fx-red'), (k * 2 + 1) * reducedBlinkMs);
            }
        } else {
            flashClass(face, 'fx-stuck', stuckMs);
        }
    }
}

// 盤面にマークの無い人 (外周が埋まって 1 手も置けなかった人) の代わりに、HUD のチップを震わせる
export function fxChipShake(mark) {
    const chip = [...el.hud.children].find(x => x.dataset.mark === mark);
    if (chip && !reducedMotion()) flashClass(chip, 'fx-chip-shake', FX.elimination.stuckMs);
}

// 最後に置いたマスに入るひび。割れたビスケットのように、割れ目に沿ってマスが分かれ、破片が少しずつずれて傾く。
//   stage 1 (小): 割れ目 1 本で 2 つに割れる。stage 2 (大): 割れ目が増え (既にある割れ目から枝分かれ)、ずれが大きくなる
// 割れ方は js/shatter.js の crackPlan。破片はマスの複製を多角形で切り抜いたもの (砕け散る破片と同じ仕組み) で、
// 割れ目は破片ごとに縁へ半分ずつ描く (黒い割れ目と明るい欠け口)。元のマスは隠し、fxShatter が破片を砕いて飛ばす
const cracks = new Map(); // 'r,c' → { plan, node, stage, offsets: [{ x, y, rot }] (今の段階の破片ごとのずれ) }
const SVG_NS = 'http://www.w3.org/2000/svg';

const polygonCss = (poly) => `polygon(${poly.map(([x, y]) => `${x.toFixed(1)}% ${y.toFixed(1)}%`).join(',')})`;

// マスの複製 (演出のクラスは付けない)
function cellCopy(cell) {
    const copy = cell.cloneNode(true);
    copy.firstElementChild.className = 'cell__face';
    copy.removeAttribute('aria-label');
    copy.tabIndex = -1;
    copy.disabled = true;
    return copy;
}

// 割れ目の線 (破片の中に置き、破片の多角形で切り抜かれる)。lines: crackPlan の lines。
//   run: この段階で入った割れ目を走らせる (それ以外は最初から端まで)
function crackSvg(lines, w, stage, run) {
    const { line, minLinePx } = FX.elimination.crack;
    const width = Math.max(minLinePx[stage - 1], w * line[stage - 1]);
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${w} ${w}`);
    svg.style.setProperty('--crack-w', `${width.toFixed(1)}px`);
    const fresh = [];
    for (const { from, to, isNew } of lines) {
        for (const klass of ['fx-crack__halo', 'fx-crack__core']) {
            const path = document.createElementNS(SVG_NS, 'path');
            path.setAttribute('class', klass);
            path.setAttribute('d', `M${(from[0] * w) / 100} ${(from[1] * w) / 100}L${(to[0] * w) / 100} ${(to[1] * w) / 100}`);
            path.setAttribute('pathLength', '1');
            if (run && isNew) fresh.push(path);
            else path.style.strokeDashoffset = '0';
            svg.appendChild(path);
        }
    }
    return { svg, fresh };
}

export function fxCrack([r, c], stage) {
    const E = FX.elimination;
    const key = `${r},${c}`;
    const { cell, face } = cellAt(r, c);
    const { left, top, w } = cellBox(r, c);
    let crack = cracks.get(key);
    if (!crack) {
        const node = fxElement('fx-crack');
        node.style.cssText = `left:${left}px;top:${top}px;width:${w}px;height:${w}px;`;
        crack = { plan: crackPlan(Math.random, E.crack), node, offsets: [] };
        cracks.set(key, crack);
        face.classList.add('fx-cracked'); // 元のマスは隠す (破片が代わりに見える)
    }
    const { pieces, parents, lines } = crack.plan.stages[stage - 1];
    const still = reducedMotion();
    const { drift, tilt } = E.crack;
    // ずれ: マスの中心から破片の中心の向きへ。傾きはランダム
    const offsets = pieces.map((poly) => {
        if (still) return { x: 0, y: 0, rot: 0 };
        const [gx, gy] = centroid(poly);
        const len = Math.hypot(gx - 50, gy - 50) || 1;
        const d = w * drift[stage - 1];
        return {
            x: ((gx - 50) / len) * d,
            y: ((gy - 50) / len) * d,
            rot: (Math.random() < 0.5 ? -1 : 1) * tilt[stage - 1] * (0.5 + Math.random() * 0.5),
        };
    });
    const place = (node, { x, y, rot }) => { node.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${rot.toFixed(1)}deg)`; };

    const nodes = [];
    const fresh = [];
    crack.node.replaceChildren();
    pieces.forEach((poly, i) => {
        const [gx, gy] = centroid(poly);
        const piece = document.createElement('div');
        piece.className = 'fx-crack__piece';
        piece.style.clipPath = polygonCss(poly);
        piece.style.transformOrigin = `${gx.toFixed(1)}% ${gy.toFixed(1)}%`;
        // 1 つ前の段階で、この破片が属していた破片の位置から動き出す
        place(piece, stage > 1 ? crack.offsets[parents[i]] ?? { x: 0, y: 0, rot: 0 } : { x: 0, y: 0, rot: 0 });
        const lineSvg = crackSvg(lines, w, stage, true);
        piece.append(cellCopy(cell), lineSvg.svg);
        crack.node.appendChild(piece);
        nodes.push(piece);
        fresh.push(...lineSvg.fresh);
    });
    void crack.node.offsetWidth; // ずれる前の位置・走る前の割れ目から動かす
    nodes.forEach((piece, i) => place(piece, offsets[i]));
    for (const path of fresh) path.style.strokeDashoffset = '0';
    crack.offsets = offsets;
    crack.stage = stage;
    if (!still) flashClass(crack.node, stage >= 2 ? 'fx-crack-hit-big' : 'fx-crack-hit', 260);
}

// 砕け散る破片: マスの複製を、割れ方のパターン (js/shatter.js。マスごとにランダム) の多角形で切り抜いて飛ばす。
// 小さい破片ほど遠くへ飛んでよく回り、大きい破片は近くに重く落ちる。盤面全体も揺れる。
// 呼ぶ前のマスの見た目を複製するので、脱落色への描き替え (renderBoard) はこの後に呼ぶ。
// ひびが入ったマス (fxCrack) は、ひびで分かれてずれた破片が、さらに細かく割れて今の位置から飛ぶ (割れ目の線も一緒に飛ぶ)
export function fxShatter(targets) {
    const planned = new Map();
    for (const [r, c] of targets) {
        const crack = cracks.get(`${r},${c}`);
        if (!crack) continue;
        crack.node.remove();
        cracks.delete(`${r},${c}`);
        cellAt(r, c).face.classList.remove('fx-cracked');
        planned.set(`${r},${c}`, crack);
    }
    if (reducedMotion()) return;
    const { shatterMs, shatterPatterns, quakeMs, quakePx } = FX.elimination;
    if (targets.length > 0) fxQuake(quakeMs, quakePx);
    for (const [r, c] of targets) {
        const { cell } = cellAt(r, c);
        const box = cellBox(r, c);
        const crack = planned.get(`${r},${c}`);
        const stage = crack?.stage ?? 0;
        const shards = crack
            ? shardsFromCrack(Math.random, crack.plan.stages[stage - 1].pieces, FX.elimination.crack)
            : shatterPieces(shatterPatterns).pieces.map(poly => ({ poly, parent: -1 }));
        for (const { poly, parent } of shards) {
            const start = crack?.offsets[parent] ?? { x: 0, y: 0, rot: 0 };
            const [gx, gy] = centroid(poly);
            // 飛ぶ向き: マスの中心から破片の中心へ (ほぼ中心の破片は上寄りのランダムな向き)
            let dir = Math.atan2(gy - 50, gx - 50);
            if (Math.hypot(gx - 50, gy - 50) < 6) dir = -Math.PI / 2 + (Math.random() - 0.5) * 2;
            dir += (Math.random() - 0.5) * 0.5;
            const size = Math.min(1.6, Math.max(0.6, 0.35 / Math.sqrt(area(poly) / 10000))); // 小さいほど大きい (0.6〜1.6)
            const dist = box.w * size * (0.6 + Math.random() * 0.4);
            const fall = box.w * (0.45 + Math.random() * 0.35) * (2.2 - size) * 0.7;
            const rot = (Math.random() < 0.5 ? -1 : 1) * (40 + Math.random() * 160) * size;
            const shard = fxElement('fx-shard');
            shard.style.cssText = `left:${(box.left + start.x).toFixed(1)}px;top:${(box.top + start.y).toFixed(1)}px;`
                + `width:${box.w}px;height:${box.w}px;rotate:${start.rot.toFixed(1)}deg;`
                + `clip-path:${polygonCss(poly)};`
                + `--cx:${(Math.cos(dir) * box.w * 0.05).toFixed(1)}px;--cy:${(Math.sin(dir) * box.w * 0.05).toFixed(1)}px;`
                + `--dx:${(Math.cos(dir) * dist).toFixed(1)}px;--dy:${(Math.sin(dir) * dist).toFixed(1)}px;`
                + `--fall:${fall.toFixed(1)}px;--rot:${Math.round(rot)}deg;`
                + `transform-origin:${gx.toFixed(1)}% ${gy.toFixed(1)}%;`;
            shard.appendChild(cellCopy(cell)); // 震えなどの演出のクラスは複製しない
            if (crack) shard.appendChild(crackSvg(crack.plan.stages[stage - 1].lines, box.w, stage, false).svg);
            removeLater(shard, shatterMs);
        }
    }
}

// ---- 置けるマスの光 ----

// 時計回り (左上から) の 8 近傍の順
const CLOCKWISE = [[-1, -1], [-1, 0], [-1, 1], [0, 1], [1, 1], [1, 0], [1, -1], [0, -1]];

// 外周を左上から時計回りにたどったときの順番
function ringIndex(r, c) {
    const n = boardSize - 1;
    if (r === 0) return c;
    if (c === n) return n + r;
    if (r === n) return 2 * n + (n - c);
    return 3 * n + (n - r);
}

// renderBoard で置けるマスを出した直後に呼ぶ。手番の人の ● が光り、そこから置けるマスへ光が広がる。
// 最初の 1 手 (● が無い) は外周を時計回りに。光っている途中でも置ける
export function fxHints(state, mark) {
    if (reducedMotion()) return;
    const { originMs, stepMs, ringSpanMs, jumpDelayMs, jumpFlightMs, appearMs } = FX.hints;
    const last = state.lastMove[mark];
    const appear = (r, c, delay) => {
        const { face } = cellAt(r, c);
        face.style.setProperty('--d', `${Math.round(delay)}ms`);
        flashClass(face, 'fx-appear', delay + appearMs);
    };

    if (!last) {
        const ring = [];
        for (let r = 0; r < boardSize; r++) {
            for (let c = 0; c < boardSize; c++) {
                if (isPerimeter(boardSize, r, c) && isValidMove(state, mark, r, c)) ring.push([r, c]);
            }
        }
        const step = ringSpanMs / Math.max(1, 4 * (boardSize - 1));
        for (const [r, c] of ring) appear(r, c, ringIndex(r, c) * step);
        return;
    }

    const [lr, lc] = last;
    flashClass(cellAt(lr, lc).face, 'fx-origin', originMs);
    let k = 0;
    for (const [dr, dc] of CLOCKWISE) {
        const r = lr + dr;
        const c = lc + dc;
        if (isValidMove(state, mark, r, c)) appear(r, c, originMs / 4 + k++ * stepMs);
    }
    // ジャンプ先: ● から弧を描いて光の粒が飛び、着いたら点灯
    for (const [dr, dc] of [[-2, 0], [0, 2], [2, 0], [0, -2]]) {
        const r = lr + dr;
        const c = lc + dc;
        if (!isValidMove(state, mark, r, c)) continue;
        const from = cellBox(lr, lc);
        const to = cellBox(r, c);
        const lift = from.w * 0.9;
        // 弧は進む向きの左側 (縦に跳ぶときは横、横に跳ぶときは上) にふくらませる
        const mx = (from.x + to.x) / 2 + (dr !== 0 ? lift * Math.sign(dr) * -1 : 0);
        const my = (from.y + to.y) / 2 - (dc !== 0 ? lift : 0);
        const spark = fxElement('fx-spark', mark);
        spark.style.offsetPath = `path("M ${from.x} ${from.y} Q ${mx} ${my} ${to.x} ${to.y}")`;
        spark.style.animationDelay = `${jumpDelayMs}ms`;
        removeLater(spark, jumpDelayMs + jumpFlightMs);
        appear(r, c, jumpDelayMs + jumpFlightMs);
    }
}

// ---- 勝敗 ----

// 最後の手のマスから距離の順に、勝者のマークが波のように光る
export function fxWinWave(state, winner, from) {
    if (reducedMotion()) return;
    const { waveStepMs, waveMs } = FX.result;
    for (let r = 0; r < boardSize; r++) {
        for (let c = 0; c < boardSize; c++) {
            if (state.board[r][c] !== winner) continue;
            const d = from ? Math.max(Math.abs(r - from[0]), Math.abs(c - from[1])) : 0;
            const { face } = cellAt(r, c);
            face.style.setProperty('--d', `${d * waveStepMs}ms`);
            flashClass(face, 'fx-win-wave', d * waveStepMs + waveMs);
        }
    }
}

// 負け: 盤面全体の彩度を落とす
export function fxLoseFade() {
    el.board.classList.add('fx-lose');
}

// 勝ちの文字のノイズ (色ずれと左右の揺れ・スキャンラインのちらつき) を最初から流し直す。
// CSS アニメーションは同じ名前のままでは流し直せないので、同じ内容で名前だけ違う 2 つ (noise-a / noise-b) を交互に付ける。
// 負けの文字には効かない (CSS が .is-lose を除いている)
function fxBannerNoise(text) {
    if (reducedMotion()) return;
    const next = text.classList.contains('noise-a') ? 'noise-b' : 'noise-a';
    text.classList.remove('noise-a', 'noise-b');
    text.classList.add(next);
}

// 盤面の中央に大きな文字 (YOU WIN! など)。lose: 負けの見た目 (グリッチ)。
// 文字の下に副題 (CPU のレベル) とボタン (REPLAY / MENU / ANALYZE) を置く (どちらも showResultActions が出すまで隠れている)。
// 結果ダイアログは無く、勝敗の表示とボタンはこの 1 つにまとまっている
export function fxBanner(text, mark, { lose = false } = {}) {
    const banner = fxElement(`fx-banner${lose ? ' is-lose' : ''}`, mark);
    el.board.classList.add('fx-result'); // 背景の盤面を少し暗くする
    // 文字は内側の glyph に入れる。ノイズ (色ずれ) のアニメーションだけを流し直せるように、出現のアニメーションとは別の要素にしてある
    const label = document.createElement('span');
    label.className = 'fx-banner__text';
    label.dataset.text = text;
    const glyph = document.createElement('span');
    glyph.className = 'fx-banner__glyph';
    glyph.textContent = text;
    label.appendChild(glyph);
    const sub = document.createElement('p');
    sub.className = 'fx-banner__sub';
    sub.hidden = true;
    const actions = document.createElement('div');
    actions.className = 'fx-banner__actions';
    for (const [act, name, klass] of [['replay', 'REPLAY', ' fx-btn--primary'], ['menu', 'MENU', ''], ['analyze', 'ANALYZE', ' fx-btn--wide']]) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `fx-btn${klass}`;
        btn.dataset.act = act;
        btn.textContent = name;
        btn.disabled = true;
        actions.appendChild(btn);
    }
    banner.append(label, sub, actions);
}

// 盤面中央の文字の下に、副題とボタンを出す。押せるようになるまで少し待つ (飛ばすタップで押してしまわないため)。
// canAnalyze: ANALYZE を出すか (2 人の対局のみ)。canReplay: REPLAY を出すか。
// subtitle: CPU 戦で戦った CPU のレベル (空なら出さない)
export function showResultActions({ canAnalyze = false, canReplay = true, subtitle = '' } = {}) {
    const banner = fxLayer?.querySelector('.fx-banner');
    if (!banner) return;
    const sub = banner.querySelector('.fx-banner__sub');
    sub.textContent = subtitle;
    sub.hidden = !subtitle;
    banner.querySelector('[data-act="analyze"]').hidden = !canAnalyze;
    banner.querySelector('[data-act="replay"]').hidden = !canReplay;
    banner.classList.add('is-actions');
    setTimeout(() => {
        if (!banner.isConnected) return;
        banner.querySelectorAll('.fx-btn').forEach((b) => { b.disabled = false; });
        if (!el.gameScreen.hidden) banner.querySelector('.fx-btn:not([hidden])')?.focus();
    }, FX.result.actionsEnableMs);
}

// 結果のボタンの上の副題を変える (空なら隠す)。オンライン対戦で他の人の様子を出すのに使う
export function setResultSub(text) {
    const sub = fxLayer?.querySelector('.fx-banner__sub');
    if (!sub) return;
    sub.textContent = text;
    sub.hidden = !text;
}

// 分析画面から戻ったとき: ANALYZE にフォーカス
export function focusResultAnalyze() {
    const btn = fxLayer?.querySelector('.fx-btn[data-act="analyze"]');
    if (btn && !btn.hidden && !btn.disabled) btn.focus();
}

// ドット絵の花火 (勝者の色と白の四角い粒)
export function fxFireworks(mark) {
    if (reducedMotion()) return;
    const { fireworks, fireworkSparks, fireworkStepMs, fireworkMs } = FX.result;
    const W = el.board.clientWidth;
    const H = el.board.clientHeight;
    for (let k = 0; k < fireworks; k++) {
        setTimeout(() => {
            if (!fxLayer.isConnected) return;
            const x = W * (0.2 + Math.random() * 0.6);
            const y = H * (0.15 + Math.random() * 0.45);
            const reach = Math.min(W, H) * (0.18 + Math.random() * 0.08);
            for (let i = 0; i < fireworkSparks; i++) {
                const a = (i / fireworkSparks) * Math.PI * 2 + Math.random() * 0.2;
                const dist = reach * (0.7 + Math.random() * 0.3);
                const px = fxElement(`fx-px${i % 3 === 0 ? ' is-white' : ''}`, mark);
                px.style.cssText = `left:${x}px;top:${y}px;--dx:${(Math.cos(a) * dist).toFixed(1)}px;--dy:${(Math.sin(a) * dist).toFixed(1)}px;`;
                removeLater(px, fireworkMs);
            }
        }, k * fireworkStepMs);
    }
}

// ---- 形勢バー (勝敗) ----

// 勝者の側が 100% までゆっくり伸びる (溜め)。lose: 負けの見た目 (伸びた後に暗くなる)。
// 多人数戦などで形勢バーを出していなかった対局では、等分から伸ばす
export function fxGaugeFill(marks, winner, lose) {
    const bar = el.advantageBar;
    bar.classList.remove(...MARK_CLASSES);
    bar.classList.add(MARK_CLASS[winner], 'fx-charge');
    if (bar.classList.contains('is-off')) {
        renderAdvantage(marks, Object.fromEntries(marks.map(m => [m, 1 / marks.length])));
        void bar.offsetWidth; // 等分の幅を反映させてから伸ばす
    }
    renderAdvantage(marks, Object.fromEntries(marks.map(m => [m, m === winner ? 1 : 0])));
    if (lose) bar.classList.add('fx-dim');
}

// 100% になった瞬間: バーが太く光って震え、光の筋が走る。火花と「100%」の文字が飛び出す。
// burst = false なら (演出を飛ばしたとき) 太く光った最後の見た目だけにする
export function fxGaugeFull(burst = true) {
    const bar = el.advantageBar;
    bar.classList.add('fx-full');
    if (!burst || reducedMotion()) return;
    const { gaugeBurstMs, gaugeSparks } = FX.result;
    flashClass(bar, 'fx-burst', gaugeBurstMs);
    const markClass = [...bar.classList].find(k => MARK_CLASSES.includes(k));
    const W = el.advantageFx.clientWidth;
    spawnGaugeSparks(markClass, gaugeSparks, () => Math.random() * W);
    gaugePop('100%', markClass);
}

// 形勢バーから火花を飛ばす (多くは上の HUD の方へ)。x(): 火花ごとの横の位置 (px)
function spawnGaugeSparks(markClass, count, x) {
    const layer = el.advantageFx;
    for (let i = 0; i < count; i++) {
        const spark = document.createElement('div');
        spark.className = `fx-gauge-spark ${markClass}${i % 3 === 0 ? ' is-white' : ''}`;
        const up = Math.random() < 0.7;
        const dx = (Math.random() - 0.5) * 60;
        const dy = (up ? -1 : 1) * (14 + Math.random() * 46);
        spark.style.cssText = `left:${x().toFixed(1)}px;--dx:${dx.toFixed(1)}px;--dy:${dy.toFixed(1)}px;`
            + `animation-delay:${Math.round(Math.random() * 120)}ms;`;
        layer.appendChild(spark);
        removeLater(spark, FX.result.gaugeSparkMs + 120);
    }
}

// 形勢バーの上に飛び出して消える文字 (100% など)。left: 横の位置 (px。省略で中央)
function gaugePop(text, markClass, left = null) {
    const pop = document.createElement('div');
    pop.className = `fx-gauge-pop ${markClass}`;
    pop.textContent = text;
    if (left !== null) pop.style.left = `${left.toFixed(1)}px`;
    el.advantageFx.appendChild(pop);
    removeLater(pop, FX.result.gaugePopMs);
}

// 画面全体が一瞬、勝者の色で光る (盤面中央の文字が出る瞬間)
export function fxScreenFlash(mark) {
    if (reducedMotion()) return;
    const flash = document.createElement('div');
    flash.className = `fx-screen-flash ${MARK_CLASS[mark]}`;
    el.gameScreen.appendChild(flash);
    removeLater(flash, FX.result.screenFlashMs);
}

// ---- 逆転 (人間が打った手で、その人の勝率が大きく上がって不利から有利に変わった。順番と時間は fx.js の swing) ----

// 画面全体の色が 2 回反転し (ネガ)、画面全体が揺れる。逆転ととどめ (と、脱落で砕ける瞬間に 1 回だけ) で使う
//   cfg: { invertMs: 反転の長さ, quakeMs: 画面の揺れの長さ, quakePx: 揺れの幅 } (gameConfig.js の FX.swing / FX.finisher)
//   once: 反転は 1 回だけ (脱落で砕ける瞬間。とどめの反転から間もないので、点滅を増やしすぎない)
export function fxInvertHit({ invertMs, quakeMs, quakePx }, once = false) {
    if (reducedMotion()) return;
    const invert = document.createElement('div');
    invert.className = once ? 'fx-invert fx-invert--once' : 'fx-invert';
    invert.style.setProperty('--fx-swing-invert', `${invertMs}ms`);
    document.body.appendChild(invert);
    removeLater(invert, invertMs);
    el.gameScreen.style.setProperty('--fx-quake', `${quakeMs}ms`);
    el.gameScreen.style.setProperty('--fx-quake-px', `${quakePx}px`);
    flashClass(el.gameScreen, 'fx-quake', quakeMs);
}

// 白黒にする (on = false で色を戻す)。盤面のマスと HUD が白黒になり、打ったマス (origin) と打った人のチップ、
// 形勢バー・演出の層 (文字・火花) だけ色が残る。逆転ととどめで使う
export function fxSwingMono(on, origin = null, mover = null) {
    el.board.classList.toggle('fx-mono', on);
    el.hud.classList.toggle('fx-mono', on);
    for (const entry of cells) entry.face.classList.remove('fx-swing-origin');
    for (const chip of el.hud.children) chip.classList.toggle('fx-keep', on && chip.dataset.mark === mover);
    if (on && origin) cellAt(origin[0], origin[1]).face.classList.add('fx-swing-origin');
}

// 盤面に REVERSAL! が斜めに叩きつけられて、流れて消える
export function fxSwingText(mark) {
    if (reducedMotion()) return;
    const box = fxElement('fx-swing-text', mark);
    const label = document.createElement('span');
    label.textContent = FX.swing.label;
    box.appendChild(label);
    removeLater(box, FX.swing.textMs);
}

// 形勢バー: 打った人の色で光り、その人の側が打つ前の値から新しい値まで伸びる
export function fxSwingBar(marks, mover, probs) {
    const bar = el.advantageBar;
    bar.classList.remove(...MARK_CLASSES);
    bar.classList.add(MARK_CLASS[mover], 'fx-surge', 'fx-swing-charge');
    renderAdvantage(marks, probs);
    for (const seg of bar.children) seg.classList.toggle('is-surge', seg.dataset.mark === mover);
}

// 演出の火花と数字を出す位置 (バーの左端からの割合): mark の区間の伸びる側の端。左端の人は右の端、右端の人は左の端、
// 間の人は中央 (2 人なら 2 つの区間の境目)
function segmentEdge(marks, probs, mark) {
    const i = marks.indexOf(mark);
    const start = marks.slice(0, i).reduce((sum, m) => sum + probs[m], 0);
    return i === 0 ? probs[mark] : i === marks.length - 1 ? start : start + probs[mark] / 2;
}

// 伸びきった瞬間: バーが太くなって震え、光の筋が走り、境目から火花と「+NN%」(上がった勝率) が飛び出す
export function fxSwingBurst(marks, mover, probs, gain) {
    if (reducedMotion()) return;
    const bar = el.advantageBar;
    flashClass(bar, 'fx-burst', FX.result.gaugeBurstMs);
    const W = el.advantageFx.clientWidth;
    const edge = segmentEdge(marks, probs, mover) * W;
    spawnGaugeSparks(MARK_CLASS[mover], FX.swing.sparks, () => edge + (Math.random() - 0.5) * 24);
    if (gain >= 0.01) gaugePop(`+${Math.round(gain * 100)}%`, MARK_CLASS[mover], Math.min(W - 28, Math.max(28, edge)));
}

// 逆転の演出を終える (色を戻し、バーを通常の見た目に)
export function fxSwingEnd() {
    fxSwingMono(false);
    const bar = el.advantageBar;
    bar.classList.remove('fx-surge', 'fx-swing-charge', 'fx-burst', ...MARK_CLASSES);
    for (const seg of bar.children) seg.classList.remove('is-surge');
}

// ---- クリティカル (好手と悪手に分かれる局面で、好手を選んだ。順番と時間は fx.js の critical) ----

// 盤面が暗くなり、打ったマスだけが光る。選ばなかった悪手のマス (bad: [[行, 列], …]) に赤い 🚫 (禁止マーク) が順に現れる。画面が少し揺れる
export function fxCriticalStart(move, bad) {
    const { color, badStepMs, badMaxDelayMs, quakeMs, quakePx } = FX.critical;
    el.board.style.setProperty('--crit', color);
    el.board.classList.add('fx-crit');
    if (move) {
        cellAt(move[0], move[1]).face.classList.add('fx-crit-origin');
        const { x, y, w } = cellBox(move[0], move[1]);
        const ring = fxElement('fx-ring fx-crit-ring');
        ring.style.cssText = `--mc:${color};left:${x - w * 1.6}px;top:${y - w * 1.6}px;width:${w * 3.2}px;height:${w * 3.2}px;animation-duration:560ms;`;
        removeLater(ring, 600);
    }
    const step = Math.min(badStepMs, badMaxDelayMs / Math.max(1, bad.length));
    bad.forEach(([r, c], i) => {
        const { face } = cellAt(r, c);
        face.style.setProperty('--crit-d', `${Math.round(i * step)}ms`);
        face.classList.add('fx-crit-bad');
    });
    if (reducedMotion()) return;
    el.gameScreen.style.setProperty('--fx-quake', `${quakeMs}ms`);
    el.gameScreen.style.setProperty('--fx-quake-px', `${quakePx}px`);
    flashClass(el.gameScreen, 'fx-quake', quakeMs);
}

// 光の筋が盤面を斜めに横切り、CRITICAL! が叩きつけられる (下に、避けた悪手の数)。打ったマスから光の粒が飛び散る
export function fxCriticalSlash(move, badCount) {
    if (reducedMotion()) return;
    const { color, slashMs, textMs, sparks, label } = FX.critical;
    const slash = fxElement('fx-crit-slash');
    slash.style.cssText = `--mc:${color};--fx-crit-slash:${slashMs}ms;`;
    removeLater(slash, slashMs + 50);

    const box = fxElement('fx-crit-text');
    box.style.cssText = `--mc:${color};--fx-crit-text:${textMs}ms;`;
    const main = document.createElement('span');
    main.className = 'fx-crit-text__main';
    main.textContent = label;
    main.dataset.text = label;
    const sub = document.createElement('span');
    sub.className = 'fx-crit-text__sub';
    sub.textContent = `${badCount} ${badCount === 1 ? 'TRAP' : 'TRAPS'} AVOIDED`;
    box.append(main, sub);
    removeLater(box, textMs);

    if (!move) return;
    const { x, y, w } = cellBox(move[0], move[1]);
    for (let i = 0; i < sparks; i++) {
        const angle = (i / sparks) * Math.PI * 2 + Math.random() * 0.4;
        const dist = w * (1.2 + Math.random() * 1.8);
        const spark = fxElement('fx-crit-spark');
        spark.style.cssText = `--mc:${color};left:${x}px;top:${y}px;--dx:${Math.cos(angle) * dist}px;--dy:${Math.sin(angle) * dist}px;`;
        removeLater(spark, 700);
    }
}

// クリティカルの演出を終える (盤面の明るさを戻す)
export function fxCriticalEnd() {
    el.board.classList.remove('fx-crit');
    for (const entry of cells) {
        entry.face.classList.remove('fx-crit-origin', 'fx-crit-bad');
        entry.face.style.removeProperty('--crit-d');
    }
}

// ---- チャンス (相手の手の後、プレイヤーに逆転のチャンスが来た。順番と時間は fx.js の chance) ----

// 盤面が 2 回脈打ち (鼓動)、金色の枠が光る。プレイヤーのチップが光る。
// blunder (パターン ①) なら、相手が打ったマス (oppMove) に ?? が付き、形勢バーが光って「+NN%」(gain) が飛び出す
export function fxChanceStart({ marks, player, oppMove, blunder, gain, probs }) {
    const { color, beatMs } = FX.chance;
    const frame = fxElement('fx-chance-frame');
    frame.style.setProperty('--mc', color);
    for (const chip of el.hud.children) chip.classList.toggle('fx-chance-chip', chip.dataset.mark === player);
    if (blunder && oppMove) {
        const { x, y, w } = cellBox(oppMove[0], oppMove[1]);
        const qq = fxElement('fx-chance-qq');
        qq.textContent = '??';
        qq.style.cssText = `left:${x}px;top:${y - w * 0.5}px;font-size:${Math.max(12, w * 0.42)}px;`;
    }
    if (blunder && probs) {
        el.advantageBar.classList.add('fx-chance');
        el.advantageBar.style.setProperty('--crit', color);
        if (!reducedMotion()) {
            const W = el.advantageFx.clientWidth;
            const edge = segmentEdge(marks, probs, player) * W;
            gaugePop(`+${Math.round(gain * 100)}%`, MARK_CLASS[player], Math.min(W - 28, Math.max(28, edge)));
        }
    }
    if (reducedMotion()) return;
    flashClass(el.board, 'fx-heartbeat', beatMs);
}

// CHANCE! が弾んで現れ、下に理由 (① 相手の悪手 / ② 逆転の手がある)。枠の周りに星がきらめく
export function fxChanceText(blunder) {
    if (reducedMotion()) return;
    const { color, label, textMs, stars } = FX.chance;
    const box = fxElement('fx-chance-text');
    box.style.cssText = `--mc:${color};`;
    const main = document.createElement('span');
    main.className = 'fx-chance-text__main';
    main.textContent = label;
    const sub = document.createElement('span');
    sub.className = 'fx-chance-text__sub';
    sub.textContent = blunder ? 'OPPONENT BLUNDER' : 'A REVERSAL MOVE EXISTS';
    box.append(main, sub);
    removeLater(box, textMs);

    // 星: 盤面の外周のあたりに散らばる
    for (let i = 0; i < stars; i++) {
        const star = fxElement('fx-chance-star');
        const t = Math.random() * 4;
        const side = Math.floor(t);
        const u = (t - side) * 100;
        const [left, top] = [[u, 0], [100, u], [100 - u, 100], [0, 100 - u]][side];
        star.style.cssText = `--mc:${color};left:${left}%;top:${top}%;animation-delay:${Math.round(Math.random() * 500)}ms;`;
        removeLater(star, 1200);
    }
}

// チャンスの演出を終える (枠・?? を消し、チップと形勢バーを通常の見た目に)
export function fxChanceEnd() {
    fxLayer?.querySelectorAll('.fx-chance-frame, .fx-chance-qq').forEach(x => x.remove());
    for (const chip of el.hud.children) chip.classList.remove('fx-chance-chip');
    el.advantageBar.classList.remove('fx-chance');
}
