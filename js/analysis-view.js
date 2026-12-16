// 分析画面 (#analysis-screen) の描画と操作。分析の中身は js/analysis.js の createReview。仕様: 分析機能_要件定義.md
// ステップ k (0〜n-1) は「k+1 手目を選ぶ局面」。盤面は k 手目を打った後の局面で、手番側の候補手に評価を重ねる。
// ステップ n は終局の局面。

import { chartSvg, plyFromClientX, markColor } from './winrate-chart.js';
import { ANALYSIS_BUDGET } from './winrate.js';
import { ANALYSIS } from './gameConfig.js';

const $ = (id) => document.getElementById(id);

const MARK_CLASS = { 'X': 'mark-X', 'O': 'mark-O', 'Δ': 'mark-delta', '#': 'mark-hash', '&': 'mark-amp' };
const CHART = { height: 120, left: 40 };
const VIEW = ANALYSIS.view; // 表示の定数 (gameConfig.js)
const GRADE_INFO = ANALYSIS.grades; // 分類の表示名と色 (gameConfig.js)
const SUMMARY_COLUMNS = Object.keys(GRADE_INFO).filter(g => GRADE_INFO[g].counted);

// 分類ごとの説明 (MOVE 欄に出す)
const T = ANALYSIS.grade;
const GRADE_NOTES = {
    great: `手の選び方で勝率が ${T.greatSpread} ポイント以上変わる局面で、最善 (またはほぼ最善) を選びました`,
    good: '最善 (またはほぼ最善) を選びました',
    flat: `どの手を選んでも勝率の差が ${T.flatSpread} ポイント未満の局面です`,
    missed: '読み切りで勝てる手がありました (悪手として数えます)',
    forced: '打てる手が 1 つだけでした (内訳に数えません)',
    lost: 'どの手を打っても読み切りで負けでした (内訳に数えません)',
    random: 'CPU の初手は仕様でランダムです (内訳に数えません)',
};

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const pct = p => `${Math.round(p * 100)}%`;
const pts = d => `${Math.round(d * 100)}`;
const coord = ([r, c]) => `(${r + 1},${c + 1})`;

const el = {};
let review = null;
let names = {};   // マーク → 表示名 (あなた / CPU / P1 / P2)
let view = null;  // グラフの縦軸の勝率を表示する側のマーク
let current = 0;  // 表示中のステップ
let cells = [];
let renderQueued = false;
let handlers = { onBack() { }, onPress() { } };

// ---------- 色 ----------

function hslToRgb(h, s, l) {
    const k = n => (n + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    const f = n => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
    return [f(0), f(8), f(4)].map(v => Math.round(v * 255));
}

// 候補手の色: 最善に近いほど緑、最悪に近いほど赤。選択肢の幅が小さいほど灰色に近づける
function evalRgb(prob, best, worst) {
    const spread = best - worst;
    const t = spread > 0 ? (prob - worst) / spread : 1;
    const k = Math.min(1, (spread * 100) / VIEW.colorFullSpread);
    return hslToRgb(120 * t, 0.85 * k, 0.6).join(',');
}

// ---------- 初期化 ----------

// h: { onBack, onPress }
export function initAnalysisView(h) {
    handlers = h;
    Object.assign(el, {
        screen: $('analysis-screen'), progress: $('an-progress'), chart: $('an-chart'), info: $('an-info'),
        board: $('an-board'), legendPlayed: $('an-legend-played'), move: $('an-move'), summary: $('an-summary'), turning: $('an-turning'),
        first: $('an-first'), prev: $('an-prev'), next: $('an-next'), last: $('an-last'),
    });
    $('an-budget').textContent = ANALYSIS_BUDGET.toLocaleString('en-US');
    $('analysis-back').addEventListener('click', () => handlers.onBack());
    const nav = (btn, to) => btn.addEventListener('click', () => { handlers.onPress(); go(to()); });
    nav(el.first, () => 0);
    nav(el.prev, () => current - 1);
    nav(el.next, () => current + 1);
    nav(el.last, () => review.n);

    el.chart.addEventListener('click', (e) => {
        const svg = el.chart.querySelector('svg');
        if (!svg || !review) return;
        const ply = plyFromClientX(svg, e.clientX, review.n, CHART);
        if (ply !== null) go(stepOfPoint(ply));
    });
    el.turning.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-ply]');
        if (!btn) return;
        handlers.onPress();
        go(Number(btn.dataset.ply));
        el.chart.scrollIntoView({ block: 'start', behavior: 'smooth' });
    });

    document.addEventListener('keydown', (e) => {
        if (el.screen.hidden || !review || document.querySelector('.overlay:not([hidden])')) return;
        const to = { ArrowLeft: current - 1, ArrowRight: current + 1, Home: 0, End: review.n }[e.key];
        if (to === undefined) return;
        e.preventDefault();
        go(to);
    });
}

// r: createReview の結果。opts: { names, view }
export function openAnalysis(r, opts) {
    if (review !== r) {
        review = r;
        names = opts.names;
        view = opts.view;
        current = 0;
        buildBoard(r.size);
    }
    review.setFocus(current);
    review.start();
    render();
}

export function closeAnalysis() {
    review?.stop();
}

// 解析が進んだとき (createReview の onUpdate) に呼ぶ
export function requestRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => {
        renderQueued = false;
        if (review && !el.screen.hidden) render();
    });
}

function go(k) {
    if (!review) return;
    const next = Math.max(0, Math.min(review.n, k));
    if (next === current) return;
    current = next;
    review.setFocus(current);
    render();
}

// ---------- 盤面 ----------

function buildBoard(size) {
    el.board.style.setProperty('--size', size);
    el.board.classList.toggle('an-board--colors', size > VIEW.numberMaxSize);
    el.board.replaceChildren();
    cells = [];
    for (let i = 0; i < size * size; i++) {
        const cell = document.createElement('div');
        cell.className = 'cell';
        cell.innerHTML = '<span class="cell__face"><span class="cell__mark"></span><span class="cell__eval"></span>'
            + '<span class="cell__frame"></span><span class="cell__badge"></span></span>';
        el.board.appendChild(cell);
        cells.push({ cell, mark: cell.querySelector('.cell__mark'), evalText: cell.querySelector('.cell__eval') });
    }
}

function renderBoard(state, st) {
    const size = state.size;
    const lastCells = new Set();
    for (const m of state.marks) {
        const last = state.lastMove[m];
        if (last) lastCells.add(last[0] * size + last[1]);
    }
    const cand = new Map(); // マス → 候補手
    let best = -Infinity;
    let worst = Infinity;
    if (st) {
        st.cands.forEach((c, i) => cand.set(c.move[0] * size + c.move[1], { ...c, i }));
        for (const c of st.cands) {
            if (c.prob === null) continue;
            best = Math.max(best, c.prob);
            worst = Math.min(worst, c.prob);
        }
    }
    const numbers = size <= VIEW.numberMaxSize;
    for (let i = 0; i < cells.length; i++) {
        const { cell, mark, evalText } = cells[i];
        const piece = state.board[Math.floor(i / size)][i % size];
        let klass = 'cell';
        let text = '';
        let ev = '';
        const c = cand.get(i);
        if (piece) {
            klass += ` ${MARK_CLASS[piece]} ${lastCells.has(i) ? 'cell--last' : 'cell--old'}`;
            // いま手を選んでいない側のマークは暗くする (どちらの手を評価しているかを分かりやすく)
            if (st && piece !== st.mover) klass += ' an-dim';
        } else if (c) {
            klass += ` an-cand ${MARK_CLASS[st.mover]}`;
            if (c.i === st.playedIndex) klass += ' is-played';
            if (c.prob === null) {
                klass += ' is-pending';
            } else {
                ev = evalRgb(c.prob, best, worst);
                if (numbers) text = String(Math.round(c.prob * 100));
                if (c.prob === best && st.complete) klass += ' is-best';
            }
        }
        if (cell.className !== klass) cell.className = klass;
        if (mark.textContent !== (piece ?? '')) mark.textContent = piece ?? '';
        if (evalText.textContent !== text) evalText.textContent = text;
        cell.style.setProperty('--ev', ev || null);
    }
    el.legendPlayed.className = `an-legend__played ${st ? MARK_CLASS[st.mover] : ''}`;
    el.legendPlayed.hidden = !st;
    el.board.setAttribute('aria-label', st ? `${st.ply + 1} 手目を選ぶ局面` : '終局の局面');
}

// ---------- 描画 ----------

const markTag = m => `<span class="an-mark ${MARK_CLASS[m]}">${esc(m)}</span>`;
const who = m => `${markTag(m)} ${esc(names[m])}`;
const gradeTag = g => `<span class="an-grade" style="color:${GRADE_INFO[g].color}">${GRADE_INFO[g].label}</span>`;

function solvedText(c, mover) {
    if (!c.ev || !c.ev.solved) return '';
    if (c.ev.final) return c.ev.winner === mover ? ' 勝ち' : ' 負け';
    return c.solvedWin ? ' 読み切り勝ち' : ' 読み切り負け';
}

function render() {
    const n = review.n;
    const st = current < n ? review.step(current) : null;
    const state = review.states[current];

    const { done, total } = review.progress();
    el.progress.textContent = done < total ? `解析中 ${done} / ${total}` : '解析完了';
    el.progress.classList.toggle('is-busy', done < total);

    const sum = review.summary();
    const turning = new Set(sum ? sum.turning : []);
    renderChart(turning);
    renderInfo(state, st);
    renderBoard(state, st);
    renderMove(st);
    renderSummary(sum);
    renderTurning(sum);

    el.first.disabled = el.prev.disabled = current === 0;
    el.next.disabled = el.last.disabled = current === n;
}

// グラフの点 j は j 手目を打った後の局面の勝率。盤面のステップ k (k+1 手目を選ぶ局面) は、
// その手を打った後の点 k+1 と対応する。点の色はその手を選んだ (打った) 側のマークの色、点 0 (開始局面) は灰色。
// ステップ n (終局の局面) は最後の点 n に対応させる
const pointOfStep = k => Math.min(k + 1, review.n);
const stepOfPoint = j => Math.max(0, j - 1);

function renderChart(turning) {
    const points = [];
    for (let ply = 0; ply <= review.n; ply++) {
        const ev = review.evalOf(review.states[ply]);
        if (!ev) continue;
        const st = ply > 0 ? review.step(ply - 1) : null;
        points.push({
            ply, prob: ev.prob[view], solved: ev.solved,
            color: st ? markColor(st.mover) : '#aab',
            ring: st && turning.has(st.ply) ? VIEW.turningColor : null,
            title: (st ? `${ply} 手目 ${names[st.mover]} ${coord(review.moves[ply - 1])} を打った後` : '開始局面')
                + `: ${names[view]}の勝率 ${pct(ev.prob[view])}`,
        });
    }
    el.chart.innerHTML = chartSvg({ points, maxPly: review.n, cursor: pointOfStep(current), topMark: view, bottomMark: other(view), idPrefix: 'an', ariaLabel: `${names[view]}の勝率の推移`, ...CHART })
        + `<div class="an-chart__legend"><span style="color:${markColor(view)}">● ${esc(names[view])}が打った後</span>`
        + `<span style="color:${markColor(other(view))}">● ${esc(names[other(view)])}が打った後</span>`
        + `<span style="color:#aab">● 開始</span>`
        + `<span style="color:${VIEW.turningColor}">◯ ターニングポイント</span><span>□ 読み切り</span></div>`;
}

const other = m => review.marks.find(x => x !== m);

function renderInfo(state, st) {
    const ev = review.evalOf(state);
    // 手の選択のステップでは「選ぶ前 → 選んだ後」(選んだ後がグラフの縦線の点)
    const after = st ? review.evalOf(review.states[st.ply + 1]) : null;
    let rate = '解析中…';
    if (ev && (!st || after)) {
        rate = `${esc(names[view])}の勝率 ` + (st ? `${pct(ev.prob[view])} → <b>${pct(after.prob[view])}</b>` : `<b>${pct(ev.prob[view])}</b>`);
    }
    let left;
    if (st) {
        left = `<b>${st.ply + 1}</b> / ${review.n} 手目 ${who(st.mover)}の番`;
    } else {
        left = `終局 (${review.n} 手) ${who(state.winner)}の勝ち`;
    }
    let solved = '';
    if (ev && ev.solved && !ev.final) solved = `<div class="an-sub">読み切り: ${esc(names[ev.winner])}の勝ち (最善なら ${ev.depth} 手以内)</div>`;
    el.info.innerHTML = `<div class="an-info__row"><span>${left}</span><span>${rate}</span></div>${solved}`;
}

function renderMove(st) {
    if (!st) {
        el.move.innerHTML = '<div class="an-sub">終局しました。グラフか手送りで局面を選んでください。</div>';
        return;
    }
    const played = st.cands[st.playedIndex];
    const ch = st.choice;
    let head = `<div class="an-move__head"><span>${st.ply + 1} 手目 ${who(st.mover)}</span>`
        + (ch ? gradeTag(ch.grade) : '<span class="an-sub">解析中…</span>') + '</div>';
    const lines = [];
    const playedProb = played.prob !== null ? pct(played.prob) : '…';
    let bestText = '';
    if (ch) {
        const bestMoves = ch.bestIndices.map(i => coord(st.cands[i].move)).join(' ');
        bestText = ch.bestIndices.includes(st.playedIndex) ? ' (最善)' : ` · 最善 ${bestMoves} ${pct(ch.best)}`;
    }
    lines.push(`<div>選んだ手 ${coord(played.move)} ${playedProb}${bestText}</div>`);
    if (ch && st.cands.length > 1) {
        lines.push(`<div class="an-sub">損失 ${pts(ch.loss)} ポイント · 選択肢の幅 ${pts(ch.spread)} ポイント (${st.cands.length} 手)</div>`);
    }
    if (ch) {
        const note = GRADE_NOTES[ch.grade];
        if (note) lines.push(`<div class="an-sub">${note}</div>`);
    }

    // 候補手の一覧 (評価の高い順。上位 VIEW.listMax 手と選んだ手)
    const sorted = st.cands.map((c, i) => ({ ...c, i })).sort((a, b) => (b.prob ?? -1) - (a.prob ?? -1));
    const shown = sorted.filter((c, rank) => rank < VIEW.listMax || c.i === st.playedIndex);
    const rows = shown.map((c) => {
        const tags = [];
        if (ch && ch.bestIndices.includes(c.i)) tags.push('<span class="an-tag an-tag--best">最善</span>');
        if (c.i === st.playedIndex) tags.push(`<span class="an-tag an-tag--played ${MARK_CLASS[st.mover]}">選んだ手</span>`);
        const bar = c.prob !== null ? `<span class="an-cands__bar" style="width:${(c.prob * 100).toFixed(1)}%;background:rgb(${evalRgb(c.prob, ch ? ch.best : c.prob, ch ? ch.worst : c.prob)})"></span>` : '';
        return `<li><span class="an-cands__move">${coord(c.move)}</span><span class="an-cands__track">${bar}</span>`
            + `<span class="an-cands__prob">${c.prob !== null ? pct(c.prob) : c.failed ? '?' : '…'}</span>`
            + `<span class="an-cands__tags">${esc(solvedText(c, st.mover))}${tags.join('')}</span></li>`;
    });
    const rest = st.cands.length - shown.length;
    el.move.innerHTML = head + lines.join('')
        + `<ol class="an-cands">${rows.join('')}</ol>`
        + (rest > 0 ? `<div class="an-sub">ほか ${rest} 手</div>` : '');
}

function renderSummary(sum) {
    if (!sum) {
        el.summary.innerHTML = '<div class="an-sub">全体の解析が終わると表示します</div>';
        return;
    }
    const order = [view, other(view)];
    const head = '<tr><th></th>' + SUMMARY_COLUMNS.map(g => `<th style="color:${GRADE_INFO[g].color}">${GRADE_INFO[g].label}</th>`).join('') + '</tr>';
    const rows = order.map((m) => {
        const c = sum.counts[m];
        const cols = SUMMARY_COLUMNS.map(g => `<td>${g === 'bad' ? c.bad + c.missed : c[g]}</td>`).join('');
        return `<tr><th>${who(m)}</th>${cols}</tr>`;
    });
    const notes = order.flatMap((m) => {
        const c = sum.counts[m];
        const parts = [];
        if (c.missed) parts.push(`勝ち逃し ${c.missed} (悪手に含む)`);
        if (c.forced) parts.push(`一択 ${c.forced}`);
        if (c.lost) parts.push(`負け確定 ${c.lost}`);
        if (c.random) parts.push(`ランダム ${c.random}`);
        return parts.length ? [`<div class="an-sub">${esc(names[m])}: ${parts.join(' · ')}</div>`] : [];
    });
    el.summary.innerHTML = `<table class="an-table">${head}${rows.join('')}</table>${notes.join('')}`;
}

function renderTurning(sum) {
    if (!sum) {
        el.turning.innerHTML = '<div class="an-sub">全体の解析が終わると表示します</div>';
        return;
    }
    if (!sum.turning.length) {
        el.turning.innerHTML = `<div class="an-sub">転機指数が ${ANALYSIS.turning.minIndex} 以上の局面はありませんでした</div>`;
        return;
    }
    el.turning.innerHTML = sum.turning.map((k) => {
        const st = review.step(k);
        const ch = st.choice;
        const sorted = st.cands.map((c, i) => ({ ...c, i })).sort((a, b) => b.prob - a.prob);
        const good = sorted.filter(c => c.prob >= ch.best - ANALYSIS.turning.nearBest / 100).slice(0, 3);
        const restCount = st.cands.length - good.length;
        const restMax = sorted[good.length]?.prob;
        const played = st.cands[st.playedIndex];
        return `<button type="button" class="an-tp${k === current ? ' is-current' : ''}" data-ply="${k}">`
            + `<span class="an-tp__head"><span>${k + 1} 手目 ${who(st.mover)}</span>${gradeTag(ch.grade)}</span>`
            + `<span class="an-sub">転機指数 ${sum.turningInfo[k].index.toFixed(0)} · 幅 ${pts(ch.spread)} · 勝率の変動 ${pts(sum.turningInfo[k].swing)} ポイント (選択肢 ${st.cands.length} 手)</span>`
            + `<span>有力な手 ${good.map(c => `${coord(c.move)} ${pct(c.prob)}`).join('、')}</span>`
            + (restCount > 0 ? `<span class="an-sub">ほか ${restCount} 手は ${pct(restMax)} 以下</span>` : '')
            + `<span>選んだ手 ${coord(played.move)} ${pct(played.prob)}</span>`
            + '</button>';
    }).join('');
}
