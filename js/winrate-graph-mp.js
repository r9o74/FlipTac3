// 3 人以上の対局の形勢グラフ (調整用パネル用。js/winrate-graph.js から使う): 対局中の各局面の、全員の推定勝率を積み上げ面で表示する。
// 勝率は ai.js の analyzeMpPosition (多人数のネットの勝率出力を較正したもの。形勢バーと同じ値)。解析は main.js が行い onAnalysis で渡す。

import { stackedChartSvg, markColor } from './winrate-chart.js';
import { DEBUG_GRAPH } from './gameConfig.js';

const DROP_ALERT = DEBUG_GRAPH.dropAlert;

const pct = p => `${Math.round(p * 100)}%`;
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const colored = (mark, text) => `<span style="color:${markColor(mark)}">${text}</span>`;

function stoneCount(state) {
    let n = 0;
    for (const row of state.board) for (const v of row) if (v !== null) n++;
    return n;
}

// el: 表示先 { now, chart, drops, note }
export function createMpGraph(el) {
    // g: { gameId, marks, names {マーク: 表示名}, cpuMarks, points[] }
    // points[ply]: { ply, movedBy, move [r,c], probs {マーク: 勝率} (未解析は null), eliminated, final, error }
    let g = null;

    function onPosition({ gameId, newGame, state, names, cpuMarks, lastMove, analyzable }) {
        if (!analyzable) {
            g = null;
            el.now.textContent = 'この盤面サイズには多人数用のモデルが無いため、形勢グラフはありません';
            el.chart.innerHTML = '';
            el.drops.innerHTML = '';
            el.note.textContent = '';
            return;
        }
        if (!g || g.gameId !== gameId || newGame) g = { gameId, marks: state.marks, names, cpuMarks, points: [] };
        const ply = stoneCount(state);
        const final = state.status === 'finished';
        g.points[ply] = {
            ply, final,
            // 時間切れで自動で打たれた手もあるので、打った人は盤面から調べる
            movedBy: lastMove ? state.board[lastMove[0]][lastMove[1]] : null, move: lastMove,
            probs: final ? Object.fromEntries(state.marks.map(m => [m, m === state.winner ? 1 : 0])) : null,
            eliminated: [...state.eliminated],
        };
        g.points.length = ply + 1;
        render();
    }

    function onAnalysis({ gameId, ply, probs, error }) {
        if (!g || g.gameId !== gameId) return;
        const point = g.points[ply];
        if (!point || point.final) return;
        if (error) point.error = true;
        else point.probs = probs;
        render();
    }

    // この手で、打った人の勝率が大きく下がったか。下がっていれば { before, after }
    function dropAt(point) {
        const prev = g.points[point.ply - 1];
        const m = point.movedBy;
        if (!m || !point.probs || !prev?.probs) return null;
        // CPU の初手は仕様でランダムなので、悪手としては示さない
        if (g.cpuMarks.includes(m) && point.ply <= g.marks.length) return null;
        const before = prev.probs[m];
        const after = point.probs[m];
        return before - after >= DROP_ALERT ? { before, after } : null;
    }

    const who = m => (g.names[m] ? `${m} (${g.names[m]})` : m);

    function render() {
        if (!g) return;
        const all = g.points.filter(Boolean);
        const known = all.filter(p => p.probs);
        const latest = known[known.length - 1];
        const last = all[all.length - 1];

        if (!latest) {
            el.now.innerHTML = `<span class="wr__sub">${last?.error ? '解析に失敗しました' : '解析中…'}</span>`;
        } else {
            const each = g.marks.map((m) => {
                const out = latest.eliminated.includes(m);
                return colored(m, `${esc(m)} <span class="wr__pct">${out ? 'OUT' : pct(latest.probs[m])}</span>`);
            });
            const waiting = last.probs ? '' : last.error ? ' (最新の局面は解析に失敗)' : ' (最新の局面を解析中…)';
            el.now.innerHTML = each.join('') + `<span class="wr__sub" style="width:100%">${latest.ply} 手目${waiting}</span>`;
        }

        const drops = known.flatMap((point) => {
            const d = dropAt(point);
            return d ? [{ point, ...d }] : [];
        });
        const outs = all.flatMap((p, i) => {
            const before = all[i - 1]?.eliminated;
            return before ? p.eliminated.filter(m => !before.includes(m)).map(mark => ({ ply: p.ply, mark })) : [];
        });
        const points = known.map(p => ({
            ply: p.ply, probs: p.probs, movedBy: p.movedBy, drop: drops.some(d => d.point === p),
            title: (p.movedBy ? `${p.ply} 手目 ${who(p.movedBy)} (${p.move[0] + 1},${p.move[1] + 1})` : `${p.ply} 手目 開始局面`)
                + '\n' + g.marks.map(m => `${m} ${p.eliminated.includes(m) ? 'OUT' : pct(p.probs[m])}`).join(' / '),
        }));
        el.chart.innerHTML = stackedChartSvg({ marks: g.marks, points, outs, maxPly: last ? last.ply : 0 })
            + '<div class="wr__sub">' + g.marks.map(m => `<span style="white-space:nowrap">${colored(m, `■ ${esc(who(m))}`)}</span>`).join(' ')
            + '<br>下の四角 = 打った人 (赤枠は勝率が大きく下がった手)、×= 脱落</div>';

        el.drops.innerHTML = drops.length
            ? `<div style="color:#aab">打った人の勝率が大きく下がった手 (${Math.round(DROP_ALERT * 100)} ポイント以上):</div>`
                + drops.map(({ point, before, after }) => `<div>${point.ply} 手目 ${esc(who(point.movedBy))} `
                    + `(${point.move[0] + 1},${point.move[1] + 1}): ${pct(before)} → ${pct(after)}</div>`).join('')
            : '';
        el.note.textContent = '推定値: 多人数用ネットの勝率出力を、人間の代わりのボット同士の対局で較正したもの (人間の対局では未検証)。'
            + '決着までは 1 人 95% が上限。';
    }

    return { onPosition, onAnalysis };
}
