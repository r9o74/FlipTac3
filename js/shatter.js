// 脱落の演出で、マスが砕ける形 (割れ方のパターン)。DOM に依存しない。
// マスを 0〜100 (%) の正方形とし、隙間も重なりも無い凸多角形に分ける。各多角形が 1 枚の破片になる (ui.js の fxShatter)。
// パターンの種類と選ばれやすさ・破片の数は gameConfig.js の FX.elimination.shatterPatterns。

const SQUARE = [[0, 0], [100, 0], [100, 100], [0, 100]];

const between = (rand, [lo, hi]) => lo + Math.floor(rand() * (hi - lo + 1));
const jitter = (rand, w) => (rand() - 0.5) * 2 * w;

export function area(poly) {
    let s = 0;
    for (let i = 0; i < poly.length; i++) {
        const [x1, y1] = poly[i];
        const [x2, y2] = poly[(i + 1) % poly.length];
        s += x1 * y2 - x2 * y1;
    }
    return Math.abs(s) / 2;
}

export function centroid(poly) {
    let x = 0;
    let y = 0;
    for (const p of poly) { x += p[0]; y += p[1]; }
    return [x / poly.length, y / poly.length];
}

const MIN_AREA = 40; // これより小さい破片は作らない (マスの 0.4%)

// 凸多角形を、点 p を通る向き a (ラジアン) の直線で 2 つに分ける。横切らない・小さすぎるなら null
export function splitPolygon(poly, [px, py], a) {
    const dx = Math.cos(a);
    const dy = Math.sin(a);
    const side = ([x, y]) => dx * (y - py) - dy * (x - px);
    const left = [];
    const right = [];
    for (let i = 0; i < poly.length; i++) {
        const cur = poly[i];
        const next = poly[(i + 1) % poly.length];
        const sc = side(cur);
        const sn = side(next);
        if (sc >= 0) left.push(cur);
        if (sc <= 0) right.push(cur);
        if ((sc > 0 && sn < 0) || (sc < 0 && sn > 0)) {
            const t = sc / (sc - sn);
            const pt = [cur[0] + (next[0] - cur[0]) * t, cur[1] + (next[1] - cur[1]) * t];
            left.push(pt);
            right.push(pt);
        }
    }
    if (left.length < 3 || right.length < 3 || area(left) < MIN_AREA || area(right) < MIN_AREA) return null;
    return [left, right];
}

// 直線が横切る破片をすべて分ける
function cutAll(pieces, p, a) {
    return pieces.flatMap(piece => splitPolygon(piece, p, a) ?? [piece]);
}

// ---------- パターン ----------

// マスの外周上の点 (中心から見た角度 a の向き)
function edgePoint(a) {
    const dx = Math.cos(a);
    const dy = Math.sin(a);
    const t = 0.5 / Math.max(Math.abs(dx), Math.abs(dy));
    return [50 + dx * t * 100, 50 + dy * t * 100];
}

// 中心付近から放射状に割れる
function radial(rand, { pieces }) {
    const n = between(rand, pieces);
    const c = [50 + jitter(rand, 12), 50 + jitter(rand, 12)];
    const start = rand() * Math.PI * 2;
    const cuts = Array.from({ length: n }, (_, k) => start + ((k + 0.2 + rand() * 0.6) * Math.PI * 2) / n);
    // 正方形の角の向き (π/4 + kπ/2)。切れ目の角度は 0〜6π に収まるので、3 周ぶんを角度の順に並べておく
    const corners = Array.from({ length: 12 }, (_, k) => ((2 * k + 1) * Math.PI) / 4);
    const out = [];
    for (let k = 0; k < n; k++) {
        const a0 = cuts[k];
        const a1 = k + 1 < n ? cuts[k + 1] : cuts[0] + Math.PI * 2;
        const poly = [c, edgePoint(a0)];
        for (const corner of corners) {
            if (corner > a0 && corner < a1) poly.push(edgePoint(corner));
        }
        poly.push(edgePoint(a1));
        out.push(poly);
    }
    return out;
}

// 不規則な線で、大きい破片から次々に割れる
function splinter(rand, { pieces }) {
    const n = between(rand, pieces);
    let out = [SQUARE];
    for (let tries = 0; out.length < n && tries < 60; tries++) {
        out.sort((p, q) => area(q) - area(p));
        const [g0, g1] = centroid(out[0]);
        const halves = splitPolygon(out[0], [g0 + jitter(rand, 10), g1 + jitter(rand, 10)], rand() * Math.PI);
        if (halves) out = [...halves, ...out.slice(1)];
    }
    return out;
}

// 斜めのほぼ平行な割れ目で帯状に裂け、1 本だけ横にも割れる
function strips(rand, { cuts }) {
    const n = between(rand, cuts);
    const a = rand() * Math.PI;
    const [nx, ny] = [Math.cos(a + Math.PI / 2), Math.sin(a + Math.PI / 2)];
    let out = [SQUARE];
    for (let k = 0; k < n; k++) {
        const offset = -36 + (72 * (k + 0.5)) / n + jitter(rand, 6);
        out = cutAll(out, [50 + nx * offset, 50 + ny * offset], a + jitter(rand, 0.15));
    }
    const i = Math.floor(rand() * out.length);
    const cross = splitPolygon(out[i], centroid(out[i]), a + Math.PI / 2 + jitter(rand, 0.4));
    if (cross) out.splice(i, 1, ...cross);
    return out;
}

// 縦に割れた列が、それぞれ別の高さで横に割れる (レンガ状に細かく崩れる)
function crumble(rand, { cols, rows }) {
    const nc = between(rand, cols);
    let columns = [SQUARE];
    for (let k = 1; k < nc; k++) {
        columns = cutAll(columns, [(100 * k) / nc + jitter(rand, 7), 50], Math.PI / 2 + jitter(rand, 0.12));
    }
    return columns.flatMap((column) => {
        const nr = between(rand, rows);
        let out = [column];
        for (let k = 1; k < nr; k++) {
            out = cutAll(out, [centroid(column)[0], (100 * k) / nr + jitter(rand, 9)], jitter(rand, 0.25));
        }
        return out;
    });
}

// 大きく 2 つに割れ、角が小さく欠ける
function halves(rand, { chips }) {
    const a = rand() * Math.PI;
    let out = splitPolygon(SQUARE, [50 + jitter(rand, 12), 50 + jitter(rand, 12)], a) ?? [SQUARE];
    const n = between(rand, chips);
    for (let k = 0; k < n; k++) {
        const i = Math.floor(rand() * out.length);
        const piece = out[i];
        const g = centroid(piece);
        const v = piece[Math.floor(rand() * piece.length)];
        // 角 v の手前を、g → v に垂直な向きで切り落とす
        const p = [g[0] + (v[0] - g[0]) * 0.6, g[1] + (v[1] - g[1]) * 0.6];
        const cut = splitPolygon(piece, p, Math.atan2(v[1] - g[1], v[0] - g[0]) + Math.PI / 2 + jitter(rand, 0.5));
        if (cut) out.splice(i, 1, ...cut);
    }
    return out;
}

export const PATTERNS = { radial, splinter, strips, crumble, halves };

// patterns: { 名前: { weight, ...破片の数の範囲 } }。重みに応じて 1 つ選んで割る
export function shatterPieces(patterns, rand = Math.random) {
    const entries = Object.entries(patterns).filter(([name, p]) => PATTERNS[name] && p.weight > 0);
    let pick = rand() * entries.reduce((s, [, p]) => s + p.weight, 0);
    for (const [name, params] of entries) {
        pick -= params.weight;
        if (pick < 0) return { name, pieces: PATTERNS[name](rand, params) };
    }
    const [name, params] = entries.at(-1);
    return { name, pieces: PATTERNS[name](rand, params) };
}

// ---------- ひび (脱落した人が最後に置いたマス。ui.js の fxCrack) ----------
// 割れたビスケットのように、段階ごとに割れ目が増えてマスが分かれる。分かれた破片は少しずつずれる (ずらすのは ui.js)。
//   段階 1: 中心付近を通る 1 本の割れ目で 2 つに割れる
//   段階 2: 割れ目が branches 本 ([最小, 最大]) 増える (大きい破片から、既にある割れ目から枝分かれするように)
//   砕けるとき (shardsFromCrack): 段階 2 の破片をさらに細かく割って飛ばす
// 返り値 stages[k] = { pieces: 多角形の配列, parents: 1 つ前の段階の何番目の破片から割れたか, lines: 割れ目 }
//   lines: [{ from: [x, y], to: [x, y], isNew }]。from から to へ走る。isNew: この段階で入った割れ目
export function crackPlan(rand, { branches }) {
    // 1 本目: 中心付近の点から両側の端へ走る
    let first = null;
    let p = [50, 50];
    let a = 0;
    for (let tries = 0; !first && tries < 20; tries++) {
        p = [50 + jitter(rand, 12), 50 + jitter(rand, 12)];
        a = rand() * Math.PI;
        first = splitPolygon(SQUARE, p, a);
    }
    if (!first) {
        p = [50, 50];
        a = 0;
        first = splitPolygon(SQUARE, p, a);
    }
    const [e1, e2] = sharedPoints(first[0], first[1]);
    const stage1 = {
        pieces: first,
        parents: [0, 0],
        lines: [{ from: p, to: e1, isNew: true }, { from: p, to: e2, isNew: true }],
    };

    // 2 本目以降: 大きい破片を、その中心付近を通る線で割る。1 本目の割れ目に近い端から走る
    const [dx, dy] = [Math.cos(a), Math.sin(a)];
    const offFirst = ([x, y]) => Math.abs(dx * (y - p[1]) - dy * (x - p[0]));
    let pieces = first.map((poly, i) => ({ poly, parent: i }));
    const lines = stage1.lines.map(l => ({ ...l, isNew: false }));
    const n = between(rand, branches);
    for (let added = 0, tries = 0; added < n && tries < 40; tries++) {
        const order = pieces.map((_, i) => i).sort((i, j) => area(pieces[j].poly) - area(pieces[i].poly));
        const i = order[Math.min(order.length - 1, Math.floor(rand() * 2))];
        const [g0, g1] = centroid(pieces[i].poly);
        const halves = splitPolygon(pieces[i].poly, [g0 + jitter(rand, 10), g1 + jitter(rand, 10)], rand() * Math.PI);
        if (!halves) continue;
        let [f, t] = sharedPoints(halves[0], halves[1]);
        if (offFirst(t) < offFirst(f)) [f, t] = [t, f];
        lines.push({ from: f, to: t, isNew: true });
        const parent = pieces[i].parent;
        pieces = [...pieces.slice(0, i), { poly: halves[0], parent }, { poly: halves[1], parent }, ...pieces.slice(i + 1)];
        added++;
    }
    const stage2 = { pieces: pieces.map(x => x.poly), parents: pieces.map(x => x.parent), lines };
    return { stages: [stage1, stage2] };
}

// 段階 2 の破片を、さらに細かく割る (全部で total 枚 [最小, 最大] になるまで、大きい破片から)。
// 返り値: [{ poly, parent: 段階 2 の何番目の破片か }]
export function shardsFromCrack(rand, pieces, { total }) {
    const want = between(rand, total);
    let out = pieces.map((poly, parent) => ({ poly, parent }));
    for (let tries = 0; out.length < want && tries < 60; tries++) {
        out.sort((x, y) => area(y.poly) - area(x.poly));
        const [g0, g1] = centroid(out[0].poly);
        const halves = splitPolygon(out[0].poly, [g0 + jitter(rand, 10), g1 + jitter(rand, 10)], rand() * Math.PI);
        if (halves) out = [...halves.map(poly => ({ poly, parent: out[0].parent })), ...out.slice(1)];
    }
    return out;
}

// 2 つに分けた多角形が共有する 2 点 (割れ目の両端)。splitPolygon は同じ点 (同じ配列) を両方に入れる
function sharedPoints(left, right) {
    const shared = left.filter(v => right.includes(v));
    if (shared.length <= 2) return [shared[0], shared[1] ?? shared[0]];
    // 頂点を通って割れたときは 3 点以上になることがある。いちばん離れた 2 点を両端にする
    let best = [shared[0], shared[1]];
    let d = -1;
    for (const u of shared) {
        for (const v of shared) {
            const e = Math.hypot(u[0] - v[0], u[1] - v[1]);
            if (e > d) { d = e; best = [u, v]; }
        }
    }
    return best;
}
