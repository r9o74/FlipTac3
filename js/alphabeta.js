// CPU αβ: 反復深化 negamax + αβ 枝刈り + 置換表 (2人対戦専用)
// 学習側 training/fliptac/search.py と bots.py の AlphaBetaBot を JS に移したもの。
// 局面は lv4.js の Pos (cells: r*size+c, 0 = 空 / 1 = 先手 / 2 = 後手、head、turn) を使う。
// 固定深さの探索値が学習側と一致することを tests/alphabeta.test.mjs で確認している。

import { scanMoves, applyToPos } from './lv4.js';

export const WIN = 30000;
const SOLVE_DEPTH = 1000;
const EXACT = 0;
const LOWER = 1;
const UPPER = 2;
const UNREACHED = 9999;

// 置換表のキーは 2 本の 32 ビット Zobrist ハッシュ (lo で表の位置を決め、hi と lo の両方で照合する)
function mulberry32(seed) {
    return () => {
        seed = (seed + 0x6D2B79F5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return (t ^ (t >>> 14)) >>> 0;
    };
}

// 手番から見た評価値: 先に到達できる空きマスの差 × 10 + 合法手数の差 (ジャンプは無視した 8 近傍の距離)
function bfs(pos, p, dist, queue) {
    const { size, cells, head } = pos;
    dist.fill(UNREACHED);
    let qh = 0;
    let qt = 0;
    if (head[p] >= 0) {
        dist[head[p]] = 0;
        queue[qt++] = head[p];
    } else {
        for (let r = 0; r < size; r++) {
            for (let c = 0; c < size; c++) {
                if (r === 0 || c === 0 || r === size - 1 || c === size - 1) {
                    const cell = r * size + c;
                    if (cells[cell] === 0) {
                        dist[cell] = 1;
                        queue[qt++] = cell;
                    }
                }
            }
        }
    }
    while (qh < qt) {
        const cell = queue[qh++];
        const cr = Math.floor(cell / size);
        const cc = cell % size;
        const d = dist[cell] + 1;
        for (let dr = -1; dr <= 1; dr++) {
            const r = cr + dr;
            if (r < 0 || r >= size) continue;
            for (let dc = -1; dc <= 1; dc++) {
                const c = cc + dc;
                if (c < 0 || c >= size) continue;
                const next = r * size + c;
                if (cells[next] !== 0 || dist[next] <= d) continue;
                dist[next] = d;
                queue[qt++] = next;
            }
        }
    }
}

export class AlphaBeta {
    // ttBits: 置換表のエントリ数 = 2^ttBits (1 エントリ 15 バイト)
    constructor(size, { ttBits = 20, seed = 0 } = {}) {
        this.size = size;
        const area = size * size;
        const rand = mulberry32(seed + 1);
        // stone[p*area + cell]、headKey[p*(area+1) + cell] (cell = area は未設置)
        const table = (n) => Int32Array.from({ length: n }, () => rand() | 0);
        this.stoneLo = table(2 * area);
        this.stoneHi = table(2 * area);
        this.headLo = table(2 * (area + 1));
        this.headHi = table(2 * (area + 1));
        const n = 1 << ttBits;
        this.mask = n - 1;
        this.ttLo = new Int32Array(n);
        this.ttHi = new Int32Array(n);
        this.ttUsed = new Uint8Array(n);
        this.ttVal = new Int16Array(n);
        this.ttFlag = new Int8Array(n);
        this.ttDepth = new Int16Array(n);
        this.ttMove = new Int16Array(n);
        this.dist0 = new Int16Array(area);
        this.dist1 = new Int16Array(area);
        this.queue = new Int16Array(area);
        this.moveBufs = [];
        this.nodes = 0;
    }

    clear() {
        this.ttUsed.fill(0);
    }

    headIndex(p, h) {
        return p * (this.size * this.size + 1) + (h >= 0 ? h : this.size * this.size);
    }

    keyOf(pos) {
        const area = this.size * this.size;
        let lo = 0;
        let hi = 0;
        for (let i = 0; i < area; i++) {
            const v = pos.cells[i];
            if (v !== 0) {
                lo ^= this.stoneLo[(v - 1) * area + i];
                hi ^= this.stoneHi[(v - 1) * area + i];
            }
        }
        for (let p = 0; p < 2; p++) {
            lo ^= this.headLo[this.headIndex(p, pos.head[p])];
            hi ^= this.headHi[this.headIndex(p, pos.head[p])];
        }
        return [lo, hi];
    }

    evaluate(pos, p) {
        const q = 1 - p;
        bfs(pos, p, this.dist0, this.queue);
        bfs(pos, q, this.dist1, this.queue);
        let area = 0;
        const n = this.size * this.size;
        for (let i = 0; i < n; i++) {
            if (pos.cells[i] !== 0) continue;
            if (this.dist0[i] < this.dist1[i]) area++;
            else if (this.dist1[i] < this.dist0[i]) area--;
        }
        return 10 * area + scanMoves(pos, p, null) - scanMoves(pos, q, null);
    }

    store(idx, lo, hi, val, flag, depth, move) {
        this.ttUsed[idx] = 1;
        this.ttLo[idx] = lo;
        this.ttHi[idx] = hi;
        this.ttVal[idx] = val;
        this.ttFlag[idx] = flag;
        this.ttDepth[idx] = depth;
        this.ttMove[idx] = move;
    }

    // pos は探索中に書き換えて戻す。中断したら this.aborted = true で 0 を返す
    negamax(pos, depth, alpha, beta, ply, lo, hi) {
        this.nodes++;
        if (this.nodes - this.searchStart > this.nodeLimit) this.aborted = true;
        if ((this.nodes & 1023) === 0 && this.deadline !== null && performance.now() > this.deadline) {
            this.aborted = true;
        }
        if (this.aborted) return 0;

        const p = pos.turn;
        const q = 1 - p;
        const idx = lo & this.mask;
        let hashMove = -1;
        if (this.ttUsed[idx] && this.ttLo[idx] === lo && this.ttHi[idx] === hi) {
            hashMove = this.ttMove[idx];
            if (this.ttDepth[idx] >= depth && ply > 0) {
                const v = this.ttVal[idx];
                const f = this.ttFlag[idx];
                if (f === EXACT || (f === LOWER && v >= beta) || (f === UPPER && v <= alpha)) return v;
            }
        }

        if (!this.moveBufs[ply]) this.moveBufs[ply] = { moves: new Int16Array(4 * this.size), order: new Int32Array(4 * this.size) };
        const { moves, order } = this.moveBufs[ply];
        const n = scanMoves(pos, p, moves);
        if (n === 0) return -WIN;
        if (depth === 0) return this.evaluate(pos, p);

        // 手の並べ替え: 置換表の手 → 相手の合法手が少なくなる手。相手が詰む手があれば即勝ち
        const oldHead = pos.head[p];
        for (let i = 0; i < n; i++) {
            const m = moves[i];
            pos.cells[m] = p + 1;
            pos.head[p] = m;
            order[i] = scanMoves(pos, q, null);
            pos.cells[m] = 0;
            pos.head[p] = oldHead;
            if (order[i] === 0) {
                if (ply === 0) this.rootMove = m;
                this.store(idx, lo, hi, WIN, EXACT, SOLVE_DEPTH, m);
                return WIN;
            }
            if (m === hashMove) order[i] = -1;
        }
        for (let i = 1; i < n; i++) {
            for (let j = i; j > 0 && order[j] < order[j - 1]; j--) {
                const o = order[j]; order[j] = order[j - 1]; order[j - 1] = o;
                const m = moves[j]; moves[j] = moves[j - 1]; moves[j - 1] = m;
            }
        }

        const alpha0 = alpha;
        let best = -WIN - 1;
        let bestMove = moves[0];
        const hOld = this.headIndex(p, oldHead);
        const area = this.size * this.size;
        for (let i = 0; i < n; i++) {
            const m = moves[i];
            const hNew = this.headIndex(p, m);
            const cLo = lo ^ this.headLo[hOld] ^ this.stoneLo[p * area + m] ^ this.headLo[hNew];
            const cHi = hi ^ this.headHi[hOld] ^ this.stoneHi[p * area + m] ^ this.headHi[hNew];
            pos.cells[m] = p + 1;
            pos.head[p] = m;
            pos.turn = q;
            const v = 0 - this.negamax(pos, depth - 1, -beta, -alpha, ply + 1, cLo, cHi); // 0 - x: -0 を作らない
            pos.cells[m] = 0;
            pos.head[p] = oldHead;
            pos.turn = p;
            if (this.aborted) return 0;
            if (v > best) {
                best = v;
                bestMove = m;
            }
            if (v > alpha) alpha = v;
            if (alpha >= beta) break;
        }

        const flag = best <= alpha0 ? UPPER : best >= beta ? LOWER : EXACT;
        // ±WIN は深さによらず確定した値
        this.store(idx, lo, hi, best, flag, Math.abs(best) === WIN ? SOLVE_DEPTH : depth, bestMove);
        if (ply === 0) this.rootMove = bestMove;
        return best;
    }

    // 固定深さの探索。deadline (performance.now() の値) を過ぎるか、この探索のノード数が nodeLimit を超えたら中断する。
    // 戻り値: { value (手番から見た値), move, aborted }
    search(pos, depth, deadline = null, nodeLimit = Infinity) {
        if (pos.size !== this.size) throw new Error('size mismatch');
        const work = { size: pos.size, cells: pos.cells.slice(), head: pos.head.slice(), turn: pos.turn, winner: -1 };
        this.deadline = deadline;
        this.nodeLimit = nodeLimit;
        this.searchStart = this.nodes;
        this.aborted = false;
        this.rootMove = -1;
        const [lo, hi] = this.keyOf(work);
        const value = this.negamax(work, depth, -WIN - 1, WIN + 1, 0, lo, hi);
        return { value, move: this.rootMove, aborted: this.aborted };
    }

    // 手番のプレイヤーが勝てるか (完全読み)
    solve(pos) {
        const { value, move } = this.search(pos, SOLVE_DEPTH);
        return { win: value === WIN, move };
    }

    // 手番のプレイヤーの各候補手 cells が勝ちの手か負けの手かを完全読みで判定する (調整用パネル用)。
    // 戻り値: cells と同じ並びの 'win' / 'lose' / null (時間切れで不明)
    solveMoves(pos, cells, timeLimitMs) {
        const deadline = performance.now() + timeLimitMs;
        return cells.map(cell => {
            const child = applyToPos(pos, cell);
            if (child.winner >= 0) return 'win';
            if (performance.now() > deadline) return null;
            const r = this.search(child, SOLVE_DEPTH, deadline);
            if (r.aborted) return null;
            return r.value === WIN ? 'lose' : 'win'; // r.value は相手から見た値
        });
    }

    // 形勢の解析: 反復深化で合計 budget ノードまで読む (深さ 1 は必ず最後まで読む)。
    // 時間ではなくノード数で打ち切るので、機械の速さによらず同じ結果になる (勝率の較正をそのまま使える)。
    // training/fliptac/winrate.py の analyze と同じ手順。
    // 戻り値: { value: 最後に完了した深さの値, prev: その 1 つ前の深さの値 (深さ 1 なら value),
    //          depth, solved: 勝敗を読み切ったか, nodes: 打ち切った探索も含む全ノード数, history }  値は手番から見たもの
    analyze(pos, budget) {
        let empties = 0;
        for (const v of pos.cells) if (v === 0) empties++;
        const values = [];
        const history = []; // 完了した深さごとの [値, 累計ノード数]
        let used = 0;
        for (let depth = 1; depth < 256; depth++) {
            const limit = depth === 1 ? Infinity : budget - used;
            if (limit <= 0) break;
            const n0 = this.nodes;
            const r = this.search(pos, depth, null, limit);
            used += this.nodes - n0;
            if (r.aborted) break;
            values.push(r.value);
            history.push([r.value, used]);
            if (Math.abs(r.value) === WIN || depth >= empties) break;
        }
        const value = values[values.length - 1];
        return {
            value,
            prev: values.length >= 2 ? values[values.length - 2] : value,
            depth: values.length,
            solved: Math.abs(value) === WIN,
            nodes: used,
            history,
        };
    }

    // 反復深化: 1 手あたり timeLimitMs。勝敗が確定したらそこで止める。深さ 1 は時間切れでも最後まで読む
    choose(pos, timeLimitMs) {
        const start = performance.now();
        const deadline = start + timeLimitMs;
        let best = null;
        let info = { depth: 0, value: 0 };
        const nodes0 = this.nodes;
        for (let depth = 1; depth < 256; depth++) {
            if (best !== null && performance.now() >= deadline) break;
            const r = this.search(pos, depth, best === null ? null : deadline);
            if (r.aborted) break;
            best = r.move;
            info = { depth, value: r.value };
            if (Math.abs(r.value) === WIN) break;
            // 盤面の空きマスより深く読んでも同じ
            if (depth >= pos.cells.length) break;
        }
        return { move: best, ...info, nodes: this.nodes - nodes0, ms: performance.now() - start };
    }
}
