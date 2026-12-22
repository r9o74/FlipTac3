// 調整用パネル (URL に ?debug を付けたときだけ main.js が読み込む)
// - 形勢グラフ: 対局中の各局面の推定勝率 (js/winrate-graph.js。2 人戦は 1 人から見た折れ線、3 人以上は全員の積み上げ面)
// - LV4_OPTIONS (手の選び方・探索回数・温度・ランダム手の確率) をその場で変える。値は localStorage に保存する。
// - NEW AI と Lv4 が手を選ぶたびに、候補手ごとの方策 P・訪問回数 N・評価値 Q・選択確率と、完全読みの勝敗を表示する。

import { LV4_OPTIONS, LV4_DEFAULTS, SELECT_MODES, onLv4Decision, solveMoves } from './ai.js';
import { getValidMoves } from './rules.js';
import { createWinrateGraph } from './winrate-graph.js';

const STORAGE_KEY = 'fliptac.lv4tuning';
const SOLVE_MS = 3000; // 候補手の完全読みにかける時間の上限 (合計)

const MODE_LABELS = {
    visits: '① 訪問回数',
    policy: '② 方策 (探索なし)',
    q: '③ 評価値',
};
const MODE_HINTS = {
    visits: '確率 ∝ N^(1/T)。T=0 で最多訪問、T=1 で訪問回数に比例。大きいほどばらつく。',
    policy: '確率 = softmax(logit/T)。探索しない。T=0 で方策が最大の手、T=1 で方策の確率どおり。',
    q: '確率 ∝ exp(Q/T)。訪問した手だけが候補。Q は -1〜1 なので T=0.05〜0.3 あたりで効く。',
};

const CSS = `
.dbg { position: fixed; right: 8px; bottom: 8px; z-index: 9999; width: min(400px, calc(100vw - 16px));
  max-height: 80vh; overflow: auto; background: rgba(12, 12, 22, 0.94); color: #e6e6f0;
  border: 1px solid #4b6cff; border-radius: 6px; font: 12px/1.45 ui-monospace, Menlo, Consolas, monospace;
  box-shadow: 0 4px 18px rgba(0, 0, 0, 0.5); }
.dbg__head { position: sticky; top: 0; display: flex; justify-content: space-between; align-items: center;
  padding: 6px 10px; background: #1c1f3a; cursor: pointer; user-select: none; font-weight: bold; }
.dbg__body { padding: 8px 10px 10px; }
.dbg.is-collapsed .dbg__body { display: none; }
.dbg fieldset { border: 0; margin: 0 0 6px; padding: 0; }
.dbg label { display: inline-flex; align-items: center; gap: 4px; margin-right: 10px; cursor: pointer; }
.dbg .dbg__row { display: flex; align-items: center; gap: 8px; margin: 5px 0; }
.dbg .dbg__row > span:first-child { width: 7.5em; flex: none; color: #aab; }
.dbg input[type=number] { width: 6.5em; font: inherit; font-size: 13px; padding: 2px 4px; background: #0b0b14;
  color: #fff; border: 1px solid #556; border-radius: 3px; }
.dbg input[type=range] { flex: 1; min-width: 0; }
.dbg input:disabled { opacity: 0.4; }
.dbg button { font: inherit; padding: 2px 8px; background: #2a2f55; color: #fff; border: 1px solid #556;
  border-radius: 3px; cursor: pointer; }
.dbg__hint { color: #99a; margin: 2px 0 6px; }
.dbg h3 { margin: 10px 0 4px; font-size: 12px; color: #8fd3ff; border-top: 1px solid #334; padding-top: 8px; }
.dbg table { width: 100%; border-collapse: collapse; }
.dbg th, .dbg td { padding: 1px 4px; text-align: right; white-space: nowrap; }
.dbg th { color: #aab; font-weight: normal; border-bottom: 1px solid #334; }
.dbg td:first-child, .dbg th:first-child { text-align: left; }
.dbg tr.is-chosen td { background: rgba(186, 255, 61, 0.18); color: #eaffc8; }
.dbg .win { color: #7dff9a; } .dbg .lose { color: #ff7d8a; } .dbg .unk { color: #889; }
.dbg__hist { max-height: 9em; overflow: auto; }
`;

const el = {};
let decisionSeq = 0;
let history = []; // { ply, label, prob, verdict, blunder }
let lastStones = Infinity;

function loadSaved() {
    try {
        const raw = JSON.parse(localStorage.getItem(STORAGE_KEY));
        if (raw && typeof raw === 'object') applyOptions(raw);
    } catch (err) { /* 既定値のまま */ }
}

function save() {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(LV4_OPTIONS));
    } catch (err) { /* 保存できなくても動作は継続 */ }
}

// 値を検証して LV4_OPTIONS に反映する
function applyOptions(raw) {
    if (SELECT_MODES.includes(raw.mode)) LV4_OPTIONS.mode = raw.mode;
    const num = (v, min, max) => (Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : null);
    const sims = num(Math.round(raw.sims), 1, 5000);
    if (sims !== null) LV4_OPTIONS.sims = sims;
    const t = num(raw.temperature, 0, 100);
    if (t !== null) LV4_OPTIONS.temperature = t;
    const eps = num(raw.randomMoveProb, 0, 1);
    if (eps !== null) LV4_OPTIONS.randomMoveProb = eps;
}

function build() {
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);

    const root = document.createElement('section');
    root.className = 'dbg';
    root.setAttribute('aria-label', '調整パネル');
    root.innerHTML = `
      <div class="dbg__head"><span>調整パネル</span><span class="dbg__toggle">−</span></div>
      <div class="dbg__body">
        <h3 style="border-top:0;padding-top:0;margin-top:0">形勢</h3>
        <div class="dbg__graph"></div>
        <h3>演出</h3>
        <div class="dbg__row"><button type="button" class="dbg__swing">逆転の演出を試す</button></div>
        <div class="dbg__hint">対局中に押す。直前の手を打った人の逆転として流す (勝率は仮の値)。</div>
        <div class="dbg__row"><button type="button" class="dbg__critical">クリティカルの演出を試す</button></div>
        <div class="dbg__hint">対局中に押す。直前の手を打った人のクリティカルとして流す (🚫 は今置けるマスから最大 5 つ)。</div>
        <div class="dbg__row"><button type="button" class="dbg__chance">チャンスの演出を試す</button></div>
        <div class="dbg__hint">対局中に押す。今の手番の人のチャンスとして流す (直前の手があれば相手の悪手、+30% は仮の値)。</div>
        <h3>NEW AI の手の選び方 (Lv4 には効かない)</h3>
        <fieldset class="dbg__modes">
          ${SELECT_MODES.map(m => `<label><input type="radio" name="dbg-mode" value="${m}">${MODE_LABELS[m]}</label>`).join('')}
        </fieldset>
        <div class="dbg__hint dbg__mode-hint"></div>
        <div class="dbg__row"><span>探索回数 sims</span><input type="number" class="dbg__sims" min="1" max="5000" step="1"></div>
        <div class="dbg__row"><span>温度 T</span><input type="number" class="dbg__temp" min="0" step="0.01">
          <input type="range" class="dbg__temp-range" min="0" max="2" step="0.01"></div>
        <div class="dbg__row"><span>ランダム手 ε</span><input type="number" class="dbg__eps" min="0" max="1" step="0.01">
          <button type="button" class="dbg__reset">既定に戻す</button></div>
        <div class="dbg__hint">変更は次の CPU の手から有効。設定はこのブラウザに保存される。</div>
        <h3>直前の CPU の手</h3>
        <div class="dbg__summary">まだ打っていません</div>
        <table class="dbg__table"></table>
        <h3>この対局の CPU の手 <span class="dbg__blunders"></span></h3>
        <div class="dbg__hist"></div>
      </div>`;
    document.body.appendChild(root);

    const q = (sel) => root.querySelector(sel);
    Object.assign(el, {
        root, toggle: q('.dbg__toggle'), modeHint: q('.dbg__mode-hint'), sims: q('.dbg__sims'),
        temp: q('.dbg__temp'), tempRange: q('.dbg__temp-range'), eps: q('.dbg__eps'),
        summary: q('.dbg__summary'), table: q('.dbg__table'), hist: q('.dbg__hist'), blunders: q('.dbg__blunders'),
        modes: root.querySelectorAll('input[name=dbg-mode]'), graph: q('.dbg__graph'),
    });

    q('.dbg__head').addEventListener('click', () => {
        const collapsed = root.classList.toggle('is-collapsed');
        el.toggle.textContent = collapsed ? '+' : '−';
    });
    for (const radio of el.modes) radio.addEventListener('change', () => update({ mode: radio.value }));
    el.sims.addEventListener('change', () => update({ sims: Number(el.sims.value) }));
    el.temp.addEventListener('change', () => update({ temperature: Number(el.temp.value) }));
    el.tempRange.addEventListener('input', () => update({ temperature: Number(el.tempRange.value) }));
    el.eps.addEventListener('change', () => update({ randomMoveProb: Number(el.eps.value) }));
    q('.dbg__reset').addEventListener('click', () => update({ ...LV4_DEFAULTS }));
}

function update(patch) {
    applyOptions({ ...LV4_OPTIONS, ...patch });
    save();
    renderControls();
}

function renderControls() {
    const { mode, sims, temperature, randomMoveProb } = LV4_OPTIONS;
    for (const radio of el.modes) radio.checked = radio.value === mode;
    el.modeHint.textContent = MODE_HINTS[mode];
    el.sims.value = String(sims);
    el.sims.disabled = mode === 'policy';
    el.temp.value = String(temperature);
    el.tempRange.max = mode === 'q' ? '0.5' : '2';
    el.tempRange.value = String(temperature);
    el.eps.value = String(randomMoveProb);
}

const cellLabel = (cell, size) => `(${Math.floor(cell / size) + 1},${cell % size + 1})`;
const pct = (x) => `${(x * 100).toFixed(1)}%`;
const signed = (x) => (x === null || x === undefined ? '-' : `${x >= 0 ? '+' : ''}${x.toFixed(2)}`);
const VERDICT = { win: ['勝ち', 'win'], lose: ['負け', 'lose'] };
const verdictHtml = (v) => (v === undefined ? '<span class="unk">…</span>'
    : v === null ? '<span class="unk">?</span>' : `<span class="${VERDICT[v][1]}">${VERDICT[v][0]}</span>`);

function stoneCount(state) {
    return state.board.flat().filter(x => x !== null).length;
}

function onDecision(info) {
    const { state, mark, options, result, probs, chosen } = info;
    const size = state.size;
    const stones = stoneCount(state);
    if (stones < lastStones) {
        history = []; // 新しい対局
    }
    lastStones = stones;
    const seq = ++decisionSeq;

    // 候補手: 選択確率 → 訪問回数 → 方策の順に並べる
    let rows;
    if (result) {
        rows = result.moves.map((cell, k) => ({
            cell, p: result.priors[k], n: result.visits[k], q: result.q[k], prob: probs[k],
        }));
        rows.sort((a, b) => b.prob - a.prob || b.n - a.n || b.p - a.p);
    } else {
        // ランダム手・合法手が1つ: 探索していないので、合法手を並べて完全読みだけ表示する
        rows = getValidMoves(state, mark).map(([r, c]) => ({ cell: r * size + c, p: null, n: null, q: null, prob: null }));
        rows.sort((a, b) => (b.cell === chosen) - (a.cell === chosen));
    }
    const entry = {
        ply: stones + 1, label: cellLabel(chosen, size),
        prob: result ? probs[result.moves.indexOf(chosen)] : null,
        how: info.random ? 'ランダム手' : info.forced ? '合法手が1つ' : null,
        verdict: undefined, blunder: false,
    };
    history.push(entry);

    const modeText = MODE_LABELS[options.mode];
    const head = info.random ? `ランダム手 (ε=${options.randomMoveProb}) で ${entry.label}`
        : info.forced ? `合法手が1つだけ: ${entry.label}`
            : `${modeText}, T=${options.temperature}${options.mode === 'policy' ? '' : `, sims=${options.sims}`}`
              + ` → ${entry.label} (選択確率 ${pct(entry.prob)})`;
    const value = result ? `局面の評価 (CPU 視点): ${signed(result.rootValue)}` : '';
    el.summary.innerHTML = `<div>CPU=${mark}, ${stones + 1} 手目: ${head}</div><div>${value}</div>`
        + '<div class="dbg__solve">完全読み: <span class="unk">…</span></div>';

    const renderTable = (verdicts) => {
        el.table.innerHTML = '<tr><th>手 (行,列)</th><th>方策 P</th><th>訪問 N</th><th>評価 Q</th><th>選択確率</th><th>完全読み</th></tr>'
            + rows.map((r, i) => `<tr class="${r.cell === chosen ? 'is-chosen' : ''}"><td>${r.cell === chosen ? '▶ ' : ''}${cellLabel(r.cell, size)}</td>`
                + `<td>${r.p === null ? '-' : pct(r.p)}</td><td>${r.n ?? '-'}</td><td>${signed(r.q)}</td>`
                + `<td>${r.prob === null ? '-' : pct(r.prob)}</td><td>${verdictHtml(verdicts?.[i])}</td></tr>`).join('');
    };
    renderTable(null);
    renderHistory();

    // 各候補手が勝ちの手か負けの手かを、αβ の完全読みで判定する (時間内に読み切れなければ ?)
    solveMoves(state, mark, rows.map(r => r.cell), SOLVE_MS).then((verdicts) => {
        const chosenVerdict = verdicts[rows.findIndex(r => r.cell === chosen)];
        const canWin = verdicts.includes('win');
        const allKnown = !verdicts.includes(null);
        entry.verdict = chosenVerdict;
        entry.blunder = canWin && chosenVerdict === 'lose';
        if (seq !== decisionSeq) {
            renderHistory();
            return; // 表は次の手のものに置き換わっている
        }
        renderTable(verdicts);
        const solveEl = el.summary.querySelector('.dbg__solve');
        solveEl.innerHTML = canWin
            ? (entry.blunder ? '完全読み: CPU 勝ちの局面だったが<span class="lose">負けの手を選んだ (悪手)</span>'
                : chosenVerdict === 'win' ? '完全読み: <span class="win">CPU 勝ちの局面で勝ちの手を選んだ</span>'
                    : '完全読み: CPU 勝ちの局面 (選んだ手は読み切れず)')
            : allKnown ? '完全読み: <span class="lose">CPU 負けの局面 (どの手でも負け)</span>'
                : '完全読み: <span class="unk">時間内に読み切れず</span>';
        renderHistory();
    }).catch((err) => {
        console.error(err);
        el.summary.querySelector('.dbg__solve').textContent = '完全読み: エラー';
    });
}

function renderHistory() {
    const blunders = history.filter(h => h.blunder).length;
    el.blunders.textContent = history.length ? `(悪手 ${blunders} 回)` : '';
    el.hist.innerHTML = history.map(h => `<div>${h.ply} 手目 ${h.label}`
        + `${h.how ? ` [${h.how}]` : h.prob !== null ? ` ${pct(h.prob)}` : ''} ${verdictHtml(h.verdict)}`
        + `${h.blunder ? ' <span class="lose">← 悪手</span>' : ''}</div>`).join('');
}

// main.js に渡すフック: onPosition (対局の各局面)、onAnalysis (その局面の形勢の解析結果)
// api: { testSwing, testCritical, testChance } (main.js の関数。パネルのボタンから呼ぶ)
export function init(api = {}) {
    loadSaved();
    build();
    el.root.querySelector('.dbg__swing').addEventListener('click', () => api.testSwing?.());
    el.root.querySelector('.dbg__critical').addEventListener('click', () => api.testCritical?.());
    el.root.querySelector('.dbg__chance').addEventListener('click', () => api.testChance?.());
    renderControls();
    onLv4Decision(onDecision);
    const graph = createWinrateGraph(el.graph);
    return { onPosition: graph.onPosition, onAnalysis: graph.onAnalysis };
}
