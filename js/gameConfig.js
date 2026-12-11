// 調整用の定数をまとめたファイル。値を変えるときはここだけを直す。
// ここに無いもの (変えると他と食い違うため):
//   ルールの定義 (rules.js の MARKS / MIN_SIZE / MAX_SIZE)、学習側と一致させている探索の内部定数 (alphabeta.js / lv4.js)、
//   勝率への変換の係数 (winrate-params.js。training/tools/winrate_fit.py が自動生成)、
//   ルール説明のアニメーションの時間 (rules-help.js。CSS のアニメーションの長さと揃えている)

// ---------- 対局の進行 (main.js) ----------
export const GAME = Object.freeze({
    cpuThinkMs: 500,    // CPU が手を打つまでの最低の待ち時間 (ms)
    resultDelayMs: 600, // 終局から結果ダイアログを出すまで (ms)
});

// ---------- CPU (ai.js) ----------
export const CPU = Object.freeze({
    // αβ (レベル 5): 1 手あたりの思考時間 (ms)
    abTimeLimitMs: 1000,
    // 対局画面の「CPU Lv.3」や結果ダイアログ・メニューのタイルに出すレベルの表示名 (内部のレベル番号 → 表示名)。
    // 1〜6 は 2 人戦、21〜25 は 3 人以上の対戦 (ai.js の MP_LEVEL_BASE + 段階の番号)
    levelLabels: Object.freeze({
        1: 'Lv.1', 2: 'Lv.2', 3: 'Lv.3', 6: 'Lv.4', 4: 'NEW AI', 5: 'αβ',
        21: 'Lv.1', 22: 'Lv.2', 23: 'Lv.3', 24: 'Lv.4', 25: 'Lv.5',
    }),
    // NEW AI (内部のレベル番号 4) の強さの既定値。調整用パネル (?debug) で一時的に変えられ、「既定に戻す」でこの値に戻る
    //   mode: 手の選び方。'visits' 訪問回数への温度 / 'policy' 方策への温度 (探索なし) / 'q' 評価値への温度
    //   sims: MCTS の探索回数 (mode = 'policy' では使わない)
    //   temperature: 温度 T。0 なら最善の手だけを打つ
    //   randomMoveProb: 合法手から一様に選ぶ確率 (ε)
    newAi: Object.freeze({ mode: 'visits', sims: 128, temperature: 0, randomMoveProb: 0 }),
    // Lv4 (メニューの「4」。内部のレベル番号 6): NEW AI と同じモデルを使い、強さを落としたもの。項目の意味は newAi と同じ。
    // temperature は盤面サイズごとの温度 T。ここにあり、かつ NEW AI のモデルがあるサイズだけ選べる。
    // 調整用パネルの設定は効かない (常にこの値)
    lv4: Object.freeze({
        mode: 'policy',
        randomMoveProb: 0,
        temperature: Object.freeze({ 5: 1.5, 7: 1.0, 9: 0.8 }),
    }),
    // 多人数 (3〜5 人) の CPU (training/MULTIPLAYER.md の NEW AI)。メニューでは Lv.1〜Lv.5 (キーは段階の番号)。
    // 項目の意味は newAi と同じ。強さは探索回数 sims で変わる (方策のみ ≪ 32 回 < 128 回 < 512 回。MULTIPLAYER.md の計測)。
    // 暫定値: 実際に遊んで調整する。モデルは盤面サイズごとに 1 つ (人数は混ぜて学習)
    mp: Object.freeze({
        1: Object.freeze({ mode: 'policy', sims: 0, temperature: 2.0, randomMoveProb: 0.15 }),
        2: Object.freeze({ mode: 'policy', sims: 0, temperature: 1.0, randomMoveProb: 0 }),
        3: Object.freeze({ mode: 'policy', sims: 0, temperature: 0, randomMoveProb: 0 }),
        4: Object.freeze({ mode: 'visits', sims: 32, temperature: 0, randomMoveProb: 0 }),
        5: Object.freeze({ mode: 'visits', sims: 256, temperature: 0, randomMoveProb: 0 }),
    }),
});

// ---------- メニュー (settings.js / ui.js) ----------
export const MENU = Object.freeze({
    sizeMin: 5,   // 盤面サイズのスライダー (ルールの範囲は rules.js の MIN_SIZE〜MAX_SIZE)
    sizeMax: 9,
});

// ---------- 形勢バー (ui.js) ----------
// マークの区間の明るさ: 勝率が low 以下で最も暗く (マーク色 × dim)、high 以上でマーク色そのもの。間は線形
export const ADVANTAGE_BAR = Object.freeze({
    low: 0.2,
    high: 0.8,
    dim: 0.3,
});

// ---------- 対局分析 (analysis.js / analysis-view.js) ----------
// 勝率の差は「ポイント」(0〜100) で書く。仕様: 分析機能_要件定義.md 5.3 / 5.4
//   損失 L = 最善手の勝率 − 選んだ手の勝率
//   選択肢の幅 S = 最善手の勝率 − 最も悪い候補手の勝率
export const ANALYSIS = Object.freeze({
    // 選んだ手の分類 (上から順に判定する)
    //   ほぼ最善 = L < nearBestAbs または L ≤ S × nearBestRel
    //   大差なし: S < flatSpread (どれを選んでも大局に影響しない。最初に判定する)
    //   好手: ほぼ最善 かつ S ≥ greatSpread
    //   良い: ほぼ最善 (S < greatSpread)
    //   普通: L < normalLoss
    //   疑問手: L < badLoss
    //   悪手: L ≥ badLoss (読み切りで勝てる手があったのに負ける手を選んだ「勝ち逃し」も悪手に数える)
    grade: Object.freeze({
        nearBestAbs: 2,
        nearBestRel: 0.1, // 割合 (ポイントではない)
        greatSpread: 20,
        flatSpread: 5,
        normalLoss: 8,
        badLoss: 20,
    }),
    // ターニングポイント: S が minSpread 以上の局面から、S の大きい順に最大 max 個
    turning: Object.freeze({
        minSpread: 30,
        max: 5,
        nearBest: 10, // 一覧で「有力な手」として並べる、最善との差の上限
    }),
    // 分析画面の表示
    view: Object.freeze({
        numberMaxSize: 10,   // 盤面サイズがこれより大きい (11×11 以上) と、候補手の勝率を数字で出さず色だけ
        colorFullSpread: 20, // 候補手の色: S がこれ以上で色がはっきり付き、小さいほど灰色に近づく
        listMax: 5,          // 候補手の一覧に出す数 (選んだ手は必ず出す)
        turningColor: '#ffd23d',
    }),
    // 分類の表示名と色 (SUMMARY の列は counted のもの。それ以外は内訳の外に注記する)
    grades: Object.freeze({
        great: { label: '好手', color: '#5fe8ff', counted: true },
        good: { label: '良い', color: '#7dff9a', counted: true },
        normal: { label: '普通', color: '#d6d6ec', counted: true },
        flat: { label: '大差なし', color: '#9a9ab8', counted: true },
        dubious: { label: '疑問手', color: '#ffd23d', counted: true },
        bad: { label: '悪手', color: '#ff5c6c', counted: true },
        missed: { label: '勝ち逃し', color: '#ff5c6c', counted: false }, // 悪手の列に含めて数える
        forced: { label: '一択', color: '#a6a6c4', counted: false },
        lost: { label: '負け確定', color: '#a6a6c4', counted: false },
        random: { label: 'ランダム', color: '#a6a6c4', counted: false },
    }),
});

// ---------- 調整用パネルの形勢グラフ (winrate-graph.js) ----------
export const DEBUG_GRAPH = Object.freeze({
    // 打った側の勝率がこれ以上下がった手を「大きく下がった手」として示す (0〜1)。分析の悪手と同じ基準
    dropAlert: ANALYSIS.grade.badLoss / 100,
});
