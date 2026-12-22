// ルール説明 (3 ページ)。
// 説明用の盤面は対局画面と同じセルの見た目 (.cell--valid / .cell--last など) で描き、
// ページごとの手順をループ再生する。盤面は rules.js で組み立てるので、光るマスは実際のルールと一致する。

import { createState, placeMark, isValidMove } from './rules.js';
import { setMarkIcon } from './mark-icons.js';

const SIZE = 5;
const MARK_CLASS = { 'X': 'mark-X', 'O': 'mark-O' };
const LABEL = { 'X': 'P1', 'O': 'P2' };
const FADE_MS = 300;
const RING_STEP_MS = 45;
const GAP_MS = 500;          // 動作と動作のあいだの間
const PLACE_MS = 300;        // 置く演出の長さ (CSS の demo-place)
const APPEAR_MS = 350;       // 光るマスが出る演出の長さ (CSS の demo-appear)
const SHAKE_MS = 400;        // 振動の長さ (CSS の demo-shake)
const SHAKE_STEP_MS = 300;   // 振動させるマスをずらす間隔
const AFTER_PLACE_MS = PLACE_MS + GAP_MS; // 置いてから光り始めるまで
const RING_MS = (4 * (SIZE - 1) - 1) * RING_STEP_MS + APPEAR_MS; // 外周を一周して光り終わるまで

// moves: [[mark, r, c], ...] を順に置いた局面
function position(moves) {
    let s = createState(SIZE, 2);
    for (const [m, r, c] of moves) s = placeMark(s, m, r, c);
    return s;
}

// ---------- ページ定義 ----------
// frame: { ms, state, turn, hint, ring, faint, fx, arrow: [[r,c],[r,c]], out, win, banner, still }
//   out:   OUT にするマーク (盤面のマークも脱落の見た目 .cell--dead にする)
//   banner: 盤面の上に出す結果ダイアログ (対局終了時と同じ見た目。ボタンは無し)
//   fx:    { 'r,c': class } または { 'r,c': [class, 開始を遅らせる ms] }
//   hint:  光らせる (置けるマスを出す) マーク
//   ring:  光るマスを外周に沿って順に出す
//   faint: fx の付いていない光るマスを薄くする
//   still: 動きを減らす設定のときに静止画として出すフレーム

const P1_MOVES = [['X', 4, 1], ['O', 0, 4], ['X', 3, 2], ['O', 1, 4], ['X', 2, 2]];
const P2_BASE = position([['X', 3, 0], ['O', 0, 2], ['X', 2, 0], ['O', 1, 2], ['X', 2, 1], ['O', 2, 2]]);
const P3_BEFORE = position([['X', 0, 2], ['O', 2, 0], ['X', 0, 1], ['O', 1, 0], ['X', 0, 0]]);
const P3_AFTER = placeMark(P3_BEFORE, 'O', 1, 1);

const PAGES = [
    {
        head: '光ってるマスに置ける',
        text: '自分が最後に置いたマークの周り8マスです',
        dim: 'O',
        // 対局画面と同じく、置いたら次の番の人の置けるマスが光る。
        // 動作ごとに 0.5 秒の間を空ける (光り終わり → 置く、置く → 光り始め)
        frames: [
            { ms: 600, state: position([]), turn: 'X' },
            { ms: RING_MS + GAP_MS, state: position([]), turn: 'X', hint: 'X', ring: true },
            { ms: AFTER_PLACE_MS + RING_MS + GAP_MS, state: position(P1_MOVES.slice(0, 1)), turn: 'O', hint: 'O', ring: true },
            { ms: AFTER_PLACE_MS + APPEAR_MS + GAP_MS, state: position(P1_MOVES.slice(0, 2)), turn: 'X', hint: 'X' },
            { ms: AFTER_PLACE_MS + APPEAR_MS + GAP_MS, state: position(P1_MOVES.slice(0, 3)), turn: 'O', hint: 'O' },
            { ms: AFTER_PLACE_MS + APPEAR_MS + GAP_MS, state: position(P1_MOVES.slice(0, 4)), turn: 'X', hint: 'X', still: true },
            // 最新の X の上に置いて、間を空けて終わり
            { ms: PLACE_MS + GAP_MS, state: position(P1_MOVES.slice(0, 5)), turn: 'O' },
        ],
    },
    {
        head: '相手のマークは飛び越せる',
        text: '1マスまで飛び越えて置けます',
        frames: [
            { ms: 600, state: P2_BASE, turn: 'X' },
            { ms: 1100, state: P2_BASE, turn: 'X', hint: 'X', faint: true, fx: { '2,3': 'demo-target' } },
            {
                ms: 1200, state: P2_BASE, turn: 'X', hint: 'X', faint: true, fx: { '2,3': 'demo-target' },
                arrow: [[2, 1], [2, 3]], still: true,
            },
            { ms: 2000, state: placeMark(P2_BASE, 'X', 2, 3), turn: 'O' },
        ],
    },
    {
        head: '置けなくなったらアウト',
        text: '最後に残った人の勝ちです',
        // O が置いた瞬間に X は置けなくなり、手番を待たずにその場で脱落する (対局画面と同じ)
        frames: [
            { ms: 700, state: P3_BEFORE, turn: 'O' },
            { ms: PLACE_MS + GAP_MS / 2, state: P3_AFTER },
            // ● の周りの 3 マスを時計回りに 1 つずつ振動させる (置けない)
            {
                ms: SHAKE_STEP_MS * 2 + SHAKE_MS + GAP_MS, state: P3_AFTER,
                fx: { '0,1': ['demo-shake', 0], '1,1': ['demo-shake', SHAKE_STEP_MS], '1,0': ['demo-shake', SHAKE_STEP_MS * 2] },
            },
            { ms: 900, state: P3_AFTER, out: ['X'] },
            { ms: 2200, state: P3_AFTER, out: ['X'], win: 'O', banner: 'O WINS!', still: true },
        ],
    },
];

// 外周を左上から時計回りにたどったときの順番
function ringIndex(r, c) {
    const n = SIZE - 1;
    if (r === 0) return c;
    if (c === n) return n + r;
    if (r === n) return 2 * n + (n - c);
    return 3 * n + (n - r);
}

// ---------- DOM ----------

const SVG_NS = 'http://www.w3.org/2000/svg';

// root: #rules-body。onTurn: ページを切り替えたとき (効果音用)
export function setupRulesHelp(root, onTurn) {
    root.innerHTML = `
        <div class="rules">
            <div class="rules__stage" aria-hidden="true">
                <div class="hud rules__hud"></div>
                <div class="rules__board-wrap">
                    <div class="board rules__board" style="--size:${SIZE}"></div>
                    <svg class="rules__arrow" hidden>
                        <defs>
                            <marker id="rules-arrowhead" viewBox="0 0 10 10" refX="6" refY="5"
                                markerWidth="5" markerHeight="5" orient="auto-start-reverse">
                                <path d="M0 0 L10 5 L0 10 z" />
                            </marker>
                        </defs>
                        <path class="rules__arrow-path" pathLength="1" marker-end="url(#rules-arrowhead)" />
                    </svg>
                    <div class="rules__banner">
                        <div class="pix dialog"><div class="pix__face dialog__face">
                            <h2 class="dialog__title dialog__title--result mark-delta"></h2>
                        </div></div>
                    </div>
                </div>
            </div>
            <div class="rules__copy" aria-live="polite">
                <h3 class="rules__head"></h3>
                <p class="rules__text"></p>
            </div>
            <div class="rules__nav">
                <button class="rules__tri rules__tri--prev" type="button" aria-label="前のページ"><span></span></button>
                <span class="rules__dots" role="img"></span>
                <button class="rules__tri rules__tri--next" type="button" aria-label="次のページ"><span></span></button>
            </div>
        </div>`;

    const q = (s) => root.querySelector(s);
    const stage = q('.rules__stage');
    const hud = q('.rules__hud');
    const boardEl = q('.rules__board');
    const arrow = q('.rules__arrow');
    const arrowPath = q('.rules__arrow-path');
    const banner = q('.rules__banner');
    const bannerTitle = q('.rules__banner .dialog__title');
    const head = q('.rules__head');
    const text = q('.rules__text');
    const dots = q('.rules__dots');
    const prevBtn = q('.rules__tri--prev');
    const nextBtn = q('.rules__tri--next');

    const cells = [];
    for (let i = 0; i < SIZE * SIZE; i++) {
        const cell = document.createElement('div');
        cell.className = 'cell';
        cell.innerHTML = '<span class="cell__face"><span class="cell__mark"></span>'
            + '<span class="cell__frame"></span><span class="cell__badge"></span></span>';
        boardEl.appendChild(cell);
        cells.push({ cell, mark: cell.querySelector('.cell__mark') });
    }

    const chips = {};
    for (const m of ['X', 'O']) {
        const chip = document.createElement('div');
        chip.innerHTML = '<span class="pix__face"><span class="chip__mark"></span><span class="chip__label"></span></span>';
        setMarkIcon(chip.querySelector('.chip__mark'), m);
        hud.appendChild(chip);
        chips[m] = { chip, label: chip.querySelector('.chip__label') };
    }

    for (let i = 0; i < PAGES.length; i++) dots.appendChild(document.createElement('span'));

    let page = 0;
    let timer = null;
    let prevBoard = null;
    let prevValid = new Set();

    const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    function renderFrame(f, p) {
        const s = f.state;
        const placedNow = prevBoard !== null && s.board.some((row, r) => row.some((v, c) => v && !prevBoard[r][c]));
        const lastCells = new Set();
        for (const m of s.marks) {
            const last = s.lastMove[m];
            if (last) lastCells.add(last[0] * SIZE + last[1]);
        }
        const valid = new Set();
        const appear = [];

        for (let r = 0; r < SIZE; r++) {
            for (let c = 0; c < SIZE; c++) {
                const i = r * SIZE + c;
                const { cell, mark } = cells[i];
                const piece = s.board[r][c];
                const [fx, fxDelay] = [f.fx?.[`${r},${c}`]].flat();
                let k = 'cell';
                cell.style.removeProperty('--d');

                if (piece) {
                    k += ` ${MARK_CLASS[piece]} ${f.out?.includes(piece) ? 'cell--dead' : lastCells.has(i) ? 'cell--last' : 'cell--old'}`;
                    if (prevBoard && !prevBoard[r][c]) k += ' demo-place';
                    if (p.dim === piece) k += ' demo-dim';
                } else if (f.hint && isValidMove(s, f.hint, r, c)) {
                    // 光らせるマークが変わったら (X の番 → O の番) 光り直す
                    const key = `${f.hint}:${i}`;
                    valid.add(key);
                    k += ` ${MARK_CLASS[f.hint]} cell--valid`;
                    if (!prevValid.has(key)) {
                        appear.push(cell);
                        const delay = (placedNow ? AFTER_PLACE_MS : 0) + (f.ring ? ringIndex(r, c) * RING_STEP_MS : 0);
                        if (delay > 0) cell.style.setProperty('--d', `${delay}ms`);
                    }
                    if (f.faint && !fx) k += ' demo-faint';
                }
                if (fx) {
                    k += ` ${fx}`;
                    if (fxDelay) cell.style.setProperty('--d', `${fxDelay}ms`);
                }

                cell.className = k;
                mark.textContent = piece ?? '';
            }
        }

        // 光る演出を最初から再生する。前のフレームから付いたままのクラスでは再生し直されないので、
        // いったん外した状態をブラウザに反映させてから付ける
        if (appear.length) {
            void boardEl.offsetWidth;
            for (const cell of appear) cell.classList.add('demo-appear');
        }

        for (const m of ['X', 'O']) {
            const out = f.out?.includes(m);
            const win = f.win === m;
            const lit = f.turn === m || win;
            chips[m].chip.className = `pix chip ${MARK_CLASS[m]}` + (lit ? ' is-turn' : '') + (out ? ' is-out' : '')
                + (win ? ' is-win' : '');
            chips[m].label.textContent = out ? 'OUT' : win ? 'WIN!' : f.turn === m ? 'TURN' : LABEL[m];
        }

        drawBanner(f.banner);
        drawArrow(f.arrow);
        prevBoard = s.board;
        prevValid = valid;
    }

    // 盤面の上の大きな文字。出すたびに演出を最初から再生する
    function drawBanner(text_) {
        banner.classList.remove('is-on');
        if (!text_) return;
        bannerTitle.textContent = text_;
        void banner.offsetWidth;
        banner.classList.add('is-on');
    }

    // 弧を描く矢印。セルの実際の位置から座標を取る
    function drawArrow(ends) {
        // SVG 要素には hidden プロパティが無いので属性を直接切り替える
        arrow.toggleAttribute('hidden', !ends);
        if (!ends) return;
        const box = boardEl.getBoundingClientRect();
        const center = ([r, c]) => {
            const b = cells[r * SIZE + c].cell.getBoundingClientRect();
            return [b.left - box.left + b.width / 2, b.top - box.top + b.height / 2, b.height];
        };
        const [x1, y1, h] = center(ends[0]);
        const [x2, y2] = center(ends[1]);
        arrow.setAttribute('viewBox', `0 0 ${box.width} ${box.height}`);
        const lift = h * 1.1;
        arrowPath.setAttribute('d', `M ${x1} ${y1 - h * 0.3} Q ${(x1 + x2) / 2} ${Math.min(y1, y2) - lift} ${x2} ${y2 - h * 0.3}`);
        // アニメーションを最初から再生し直す
        arrow.classList.remove('is-drawing');
        void arrow.getBoundingClientRect();
        arrow.classList.add('is-drawing');
    }

    function play(i) {
        const p = PAGES[page];
        if (i >= p.frames.length) {
            stage.classList.add('is-fading');
            timer = setTimeout(() => {
                stage.classList.remove('is-fading');
                play(0);
            }, FADE_MS);
            return;
        }
        if (i === 0) { prevBoard = null; prevValid = new Set(); }
        renderFrame(p.frames[i], p);
        timer = setTimeout(() => play(i + 1), p.frames[i].ms);
    }

    function showPage(n) {
        clearTimeout(timer);
        page = n;
        const p = PAGES[page];
        head.textContent = p.head;
        text.textContent = p.text;
        dots.setAttribute('aria-label', `${page + 1} / ${PAGES.length}`);
        [...dots.children].forEach((d, i) => d.classList.toggle('is-active', i === page));
        // 押したボタンが無効になるとフォーカスが外れるので、反対側のボタンへ移す
        const focused = document.activeElement;
        prevBtn.disabled = page === 0;
        nextBtn.disabled = page === PAGES.length - 1;
        if (focused === prevBtn && prevBtn.disabled) nextBtn.focus();
        if (focused === nextBtn && nextBtn.disabled) prevBtn.focus();
        stage.classList.remove('is-fading');

        if (reducedMotion()) {
            prevBoard = null;
            prevValid = new Set();
            renderFrame(p.frames.find(f => f.still) ?? p.frames.at(-1), p);
        } else {
            play(0);
        }
    }

    // delta だけページを移動する。移動したら true
    function go(delta) {
        const n = page + delta;
        if (n < 0 || n >= PAGES.length) return false;
        showPage(n);
        onTurn?.();
        return true;
    }

    prevBtn.addEventListener('click', () => go(-1));
    nextBtn.addEventListener('click', () => go(1));

    return {
        start: () => showPage(0),
        stop: () => clearTimeout(timer),
        prev: () => go(-1),
        next: () => go(1),
    };
}
