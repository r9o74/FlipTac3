// αβ 探索を UI スレッドの外で行う Web Worker。
// 受信 { id, pos, timeLimitMs }                  → 送信 { id, move, depth, value, nodes, ms }
// 受信 { id, type: 'solve', pos, cells, timeLimitMs } → 送信 { id, results: ['win' | 'lose' | null, ...] }
// 受信 { id, type: 'analyze', pos, budget, reset }   → 送信 { id, value, prev, depth, solved, nodes, history }
//   (reset: 新しい対局なので置換表を空にしてから解析する)
// エラー時は { id, error }
import { AlphaBeta } from './alphabeta.js';

const searchers = new Map(); // 盤面サイズごと (置換表を手をまたいで再利用する)

self.onmessage = (e) => {
    const { id, type, pos, cells, timeLimitMs, budget, reset } = e.data;
    try {
        if (!searchers.has(pos.size)) searchers.set(pos.size, new AlphaBeta(pos.size));
        const ab = searchers.get(pos.size);
        if (type === 'solve') {
            self.postMessage({ id, results: ab.solveMoves(pos, cells, timeLimitMs) });
        } else if (type === 'analyze') {
            if (reset) ab.clear();
            self.postMessage({ id, ...ab.analyze(pos, budget) });
        } else {
            self.postMessage({ id, ...ab.choose(pos, timeLimitMs) });
        }
    } catch (err) {
        self.postMessage({ id, error: String(err) });
    }
};
