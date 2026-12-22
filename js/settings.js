// メニューの設定 (人数・席ごとのプレイヤー/CPU・盤面サイズ) の規則。純粋な関数だけで、DOM / ort には依存しない。
// 設定 s は不変として扱い、変更は新しいオブジェクトを返す。変更のたびに constrain で矛盾 (使えないサイズ・レベル) を直す。
//
//   s = { players: 2〜5, seats: [{ cpu: boolean, level: 内部のレベル番号 } × 5 (席は X, O, Δ, #, & の順)], size, soundOn, vibrateOn }
//
// 内部のレベル番号 (ai.js 冒頭を参照): 2 人戦は 1・2・3・6(メニューの Lv.4)・4(NEW AI)・5(αβ)、3 人以上は 21〜25 (多人数の NEW AI)。
// 席が使うレベルの一覧は人数で変わる (2 人戦 / 3 人以上の 2 通り)。人数を 2 ↔ 3 以上で切り替えたときは、一覧の中の相対位置で対応させる。
//
// 盤面サイズ:
//   CPU の席が無い対局: MENU.sizeMin〜sizeMax の全整数
//   2 人戦で CPU の席がある: そのうち奇数だけ (偶数は 2 人戦では後手必勝のため。仕様 2026-12-04)
//   3 人以上で CPU の席がある: 多人数のモデルがあるサイズだけ (ai.js の MP_SIZES)
// 席のレベルは、現在のサイズで使えるもの (モデルがあるサイズだけのレベルがある) の中から選ぶ。サイズが変わって使えなくなったら近いレベルにする。

import { MARKS } from './rules.js';
import { MENU } from './gameConfig.js';
import { hasModel, hasMp, isMpLevel, LV4_SIZES, MP_LEVELS, MP_SIZES, POLICY_LV4_SIZES } from './ai.js';

export const MAX_SEATS = MARKS.length;
export const PLAYER_COUNTS = [2, 3, 4, 5];

const TWO_PLAYER_LEVELS = [1, 2, 3, 6, 4, 5]; // 弱い順 (メニューの並び: 1 2 3 4(=6) NEW AI(=4) αβ(=5))
const DEFAULT_SEATS = [{ cpu: false, level: 1 }, { cpu: true, level: 1 }];

const range = (min, max) => Array.from({ length: max - min + 1 }, (_, i) => min + i);

// ---------- レベル ----------

// 人数に対するレベルの全一覧 (弱い順)
export function levelList(players) {
    return players === 2 ? TWO_PLAYER_LEVELS : MP_LEVELS;
}

// そのレベルを size で使えるか (モデルが要るレベルは、モデルがあるサイズだけ)
export function levelSupportsSize(level, size) {
    if (isMpLevel(level)) return hasMp(size);
    if (level === 3) return hasModel(size);
    if (level === 4) return LV4_SIZES.includes(size);
    if (level === 6) return POLICY_LV4_SIZES.includes(size);
    return true;
}

// 人数と盤面サイズで選べるレベル (弱い順)
export function levelsAt(players, size) {
    return levelList(players).filter(l => levelSupportsSize(l, size));
}

// 別の人数の一覧のレベルを、一覧の中の相対位置で対応させる (一覧に無いレベルは最も弱いレベル扱い)
export function convertLevel(level, fromPlayers, toPlayers) {
    const from = levelList(fromPlayers);
    const to = levelList(toPlayers);
    if (from === to) return to.includes(level) ? level : to[0];
    const i = Math.max(0, from.indexOf(level));
    return to[Math.round(i / (from.length - 1) * (to.length - 1))];
}

// level を、選べるレベルの中の最も近いもの (同じ距離なら弱い方) にする
function snapLevel(level, players, size) {
    const full = levelList(players);
    const avail = levelsAt(players, size);
    if (avail.includes(level) || avail.length === 0) return level; // このサイズに選べるレベルが無ければそのまま (CPU の席が無いときだけ起こる)
    const at = full.indexOf(level);
    let best = avail[0];
    for (const l of avail) {
        if (Math.abs(full.indexOf(l) - at) < Math.abs(full.indexOf(best) - at)) best = l;
    }
    return best;
}

// 保存やオンラインの部屋にあるレベルを、今の人数と盤面サイズで使えるレベルに直す
export function effectiveLevel(level, players, size) {
    return snapLevel(convertLevel(level, isMpLevel(level) ? 3 : 2, players === 2 ? 2 : 3), players === 2 ? 2 : 3, size);
}

// ---------- サイズ ----------

export function hasCpu(s) {
    return s.seats.slice(0, s.players).some(seat => seat.cpu);
}

// 選べる盤面サイズ (昇順)
export function allowedSizes(s) {
    const all = range(MENU.sizeMin, MENU.sizeMax);
    if (!hasCpu(s)) return all;
    const sizes = s.players === 2 ? all.filter(n => n % 2 === 1) : all.filter(n => MP_SIZES.includes(n));
    return sizes.length ? sizes : [MENU.sizeMin];
}

// スライダーの範囲。note: 範囲が狭められている理由 (null なら制限なし)
//   'odd' 2 人戦の CPU は奇数のみ / 'model' 多人数の CPU はモデルのあるサイズのみ
export function sizeRange(s) {
    const sizes = allowedSizes(s);
    const note = !hasCpu(s) ? null : s.players === 2 ? 'odd' : 'model';
    return { min: sizes[0], max: sizes[sizes.length - 1], step: sizes.length > 1 ? sizes[1] - sizes[0] : 1, note };
}

function snapSize(size, sizes) {
    return sizes.reduce((a, b) => (Math.abs(b - size) <= Math.abs(a - size) ? b : a));
}

// ---------- 整合 ----------

// 使えないサイズ・レベルを直す (等距離なら大きいサイズ)
export function constrain(s) {
    const sizes = allowedSizes(s);
    const size = snapSize(Math.min(MENU.sizeMax, Math.max(MENU.sizeMin, s.size)), sizes);
    const seats = s.seats.map(seat => ({ cpu: seat.cpu, level: snapLevel(seat.level, s.players, size) }));
    return { ...s, size, seats };
}

export const DEFAULTS = Object.freeze({
    players: 2,
    seats: Object.freeze(range(0, MAX_SEATS - 1).map(i => Object.freeze({ ...(DEFAULT_SEATS[i] ?? { cpu: false, level: 1 }) }))),
    size: 5,
    soundOn: true,
    vibrateOn: true,
});

function freshSeats() {
    return DEFAULTS.seats.map(seat => ({ ...seat }));
}

// 保存された値 (壊れていたり、古い形式だったりする) から設定を作る。
// 古い形式: { players: 1 (CPU 戦) / 2〜5 (対人戦), cpuLevel, humanFirst, size }
export function sanitize(raw) {
    raw = raw && typeof raw === 'object' ? raw : {};
    const s = {
        players: DEFAULTS.players, seats: freshSeats(), size: DEFAULTS.size,
        soundOn: DEFAULTS.soundOn, vibrateOn: DEFAULTS.vibrateOn,
    };
    if (typeof raw.soundOn === 'boolean') s.soundOn = raw.soundOn;
    if (typeof raw.vibrateOn === 'boolean') s.vibrateOn = raw.vibrateOn;
    if (Number.isInteger(raw.size)) s.size = raw.size;

    if (Array.isArray(raw.seats)) {
        if (PLAYER_COUNTS.includes(raw.players)) s.players = raw.players;
        raw.seats.slice(0, MAX_SEATS).forEach((r, i) => {
            if (!r || typeof r !== 'object') return;
            if (typeof r.cpu === 'boolean') s.seats[i].cpu = r.cpu;
            const known = [...TWO_PLAYER_LEVELS, ...MP_LEVELS];
            if (known.includes(r.level)) s.seats[i].level = r.level;
        });
        // 席のレベルが今の人数の一覧に無ければ (保存後にレベルの一覧が変わった場合など) 一覧の中で対応させる
        const list = levelList(s.players);
        for (const seat of s.seats) {
            if (!list.includes(seat.level)) seat.level = convertLevel(seat.level, s.players === 2 ? 3 : 2, s.players);
        }
    } else if (Number.isInteger(raw.players)) {
        if (raw.players === 1) {
            // 旧: 人間 1 人 vs CPU。humanFirst なら人間が X
            const level = TWO_PLAYER_LEVELS.includes(raw.cpuLevel) ? raw.cpuLevel : 1;
            const human = { cpu: false, level }, cpu = { cpu: true, level };
            s.seats[0] = raw.humanFirst === true ? human : cpu;
            s.seats[1] = raw.humanFirst === true ? cpu : human;
        } else if (PLAYER_COUNTS.includes(raw.players)) {
            s.players = raw.players;
            for (let i = 0; i < MAX_SEATS; i++) s.seats[i].cpu = false;
        }
    }
    return constrain(s);
}

// ---------- 操作 ----------

export function setPlayers(s, players) {
    if (!PLAYER_COUNTS.includes(players) || players === s.players) return s;
    const seats = s.seats.map(seat => ({ cpu: seat.cpu, level: convertLevel(seat.level, s.players, players) }));
    return constrain({ ...s, players, seats });
}

// 席 i のプレイヤー / CPU を切り替える
export function toggleSeat(s, i) {
    if (i < 0 || i >= s.players) return s;
    const seats = s.seats.map((seat, j) => (j === i ? { ...seat, cpu: !seat.cpu } : seat));
    return constrain({ ...s, seats });
}

// 席 i のレベルを dir (+1 = 強く、-1 = 弱く) に 1 段階動かす。端では動かない
export function stepLevel(s, i, dir) {
    if (i < 0 || i >= s.players || !s.seats[i].cpu) return s;
    const avail = levelsAt(s.players, s.size);
    const k = avail.indexOf(s.seats[i].level) + (dir > 0 ? 1 : -1);
    if (k < 0 || k >= avail.length) return s;
    const seats = s.seats.map((seat, j) => (j === i ? { ...seat, level: avail[k] } : seat));
    return constrain({ ...s, seats });
}

export function setSize(s, size) {
    return constrain({ ...s, size });
}

// ---------- 参照 ----------

// 対局に出る席 (人数ぶん)。mark はその席のマーク
export function activeSeats(s) {
    return s.seats.slice(0, s.players).map((seat, i) => ({ mark: MARKS[i], cpu: seat.cpu, level: seat.level }));
}

// レベルの CPU が使うモデルの種類 (読み込みが要るもの): 'lv3' / 'lv4' / 'mp'
export function modelsFor(levels) {
    const need = new Set();
    for (const level of levels) {
        if (isMpLevel(level)) need.add('mp');
        else if (level === 3) need.add('lv3');
        else if (level === 4 || level === 6) need.add('lv4');
    }
    return [...need];
}

// CPU の席が使うモデルの種類
export function requiredModels(s) {
    return modelsFor(activeSeats(s).filter(seat => seat.cpu).map(seat => seat.level));
}

// メニューの表示用。levelLabel は gameConfig.js の CPU.levelLabels
export function menuView(s, levelLabel) {
    const avail = levelsAt(s.players, s.size);
    return {
        players: s.players,
        size: s.size,
        range: sizeRange(s),
        seats: activeSeats(s).map((seat) => {
            const k = avail.indexOf(seat.level);
            return {
                ...seat,
                levelLabel: levelLabel(seat.level),
                canUp: seat.cpu && k < avail.length - 1,
                canDown: seat.cpu && k > 0,
            };
        }),
    };
}
