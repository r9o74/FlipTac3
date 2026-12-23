// 調整用の定数をまとめたファイル。値を変えるときはここだけを直す。
// ここに無いもの (変えると他と食い違うため):
//   ルールの定義 (rules.js の MARKS / MIN_SIZE / MAX_SIZE)、学習側と一致させている探索の内部定数 (alphabeta.js / lv4.js)、
//   勝率への変換の係数 (winrate-params.js。training/tools/winrate_fit.py が自動生成)、
//   ルール説明のアニメーションの時間 (rules-help.js。CSS のアニメーションの長さと揃えている)

// ---------- 対局の進行 (main.js) ----------
export const GAME = Object.freeze({
    cpuThinkMs: 500,    // CPU が手を打つまでの最低の待ち時間 (ms)
});

// ---------- 演出 (fx.js / ui.js / css/style.css) ----------
// 仕様: 演出_仕様.md。時間はすべて ms。CSS のアニメーションの長さは、起動時に CSS 変数 (--fx-*) で渡す (ui.js の applyFxTiming)
export const FX = Object.freeze({
    // とどめ (相手を詰ませた手): ヒットストップ → マークを叩きつける・閃光・衝撃波・盤面の揺れ → 脱落の演出へ
    finisher: Object.freeze({
        hitStopMs: 120,   // 置いたマスのマークが大きく現れて止まる時間
        slamMs: 260,      // 叩きつけて縮む (拡大 scale → 1)
        scale: 1.6,
        flashMs: 260,     // 白い閃光
        shockwaveMs: 900, // 衝撃波 (輪) が盤面全体に広がる
        quakeMs: 480,     // 盤面の揺れ (だんだん弱まる)
        quakePx: 10,      // 揺れの最大の幅 (px)
        // 逆転の演出と同じ「脳に刻む」仕掛け: 叩きつけた瞬間に色が 2 回反転し、画面全体が揺れ、色が抜けて白黒になる
        // (打ったマスだけ色が残る)。脱落の演出が始まるところで色が戻る
        invertMs: 240,    // 色の反転 (2 回点滅)。叩きつけた瞬間 (hitStopMs) から
        screenQuakeMs: 520, // 画面全体の揺れ (盤面の揺れとは別に、ページごと揺れる)
        screenQuakePx: 12,
        totalMs: 900,     // 着手から脱落の演出が始まるまで。ここまでの間 (叩きつけて縮み終わってから) 白黒。衝撃波は脱落の演出の始まりと少し重なる
    }),
    // 脱落: 置けないことを見せる (● の周りが赤く震える) → 最後に置いたマスに ひび (小) → ひび (大) → 全部のマスが砕け散る
    //       (砕ける瞬間に色が 1 回反転して画面全体が揺れる) → 脱落色で残る
    elimination: Object.freeze({
        stuckMs: 600,      // 周りのマスが震える時間
        // 最後に置いたマスのひび。割れたビスケットのように、割れ目に沿ってマスが分かれて少しずれる (js/shatter.js の crackPlan)。
        // 砕けるときは、ずれた破片がさらに細かく割れて飛ぶ
        crackSmallAtMs: 260, // 震え始めてから ひび (小) が入るまで。割れ目 1 本で 2 つに割れる
        crackLargeAtMs: 560, // ひび (大)。割れ目が branches 本増える
        shatterAtMs: 900,    // 砕け散る (盤面にマークが無い人は stuckMs で砕ける)
        crackRunMs: 140,     // 割れ目が走る・破片がずれる時間
        crack: Object.freeze({
            branches: [1, 2],   // ひび (大) で増える割れ目の本数 [最小, 最大]
            total: [5, 7],      // 砕けるときの破片の数 [最小, 最大] (ひびで分かれた破片をさらに割る)
            drift: [0.03, 0.065], // 破片がずれる距離 (マスの幅に対する割合) [ひび (小), ひび (大)]
            tilt: [1.5, 3.5],   // 破片が傾く角度の最大 (度) [ひび (小), ひび (大)]
            line: [0.11, 0.15], // 割れ目の太さ (マスの幅に対する割合。破片の縁に半分ずつ描く) [ひび (小), ひび (大)]
            minLinePx: [4, 5],  // 割れ目の太さの最小 (px)
        }),
        // 砕ける瞬間: 色の反転 (1 回だけ。同じ手で複数人が脱落しても最初の 1 人だけ) と画面全体の揺れ
        invertMs: 160,
        screenQuakeMs: 420,
        screenQuakePx: 9,
        shatterMs: 700,    // 破片が飛び散って消えるまで
        quakeMs: 320,      // 砕ける瞬間の盤面の揺れ
        quakePx: 6,
        // 割れ方のパターン (js/shatter.js)。マスごとに weight の比でランダムに選ぶ。[最小, 最大] は破片の数などの範囲
        shatterPatterns: Object.freeze({
            radial: Object.freeze({ weight: 1, pieces: [5, 8] }),           // 中心付近から放射状に
            splinter: Object.freeze({ weight: 1, pieces: [5, 7] }),         // 不規則な線で次々に
            strips: Object.freeze({ weight: 1, cuts: [2, 3] }),             // 斜めの帯状に裂けて、1 本だけ横にも
            crumble: Object.freeze({ weight: 1, cols: [2, 3], rows: [2, 3] }), // レンガ状に細かく崩れる
            halves: Object.freeze({ weight: 1, chips: [1, 2] }),            // 大きく 2 つに割れて、角が欠ける
        }),
        staggerMs: 250,    // 同じ手で複数人が脱落したとき、2 人目以降をずらす間隔
        reducedBlinkMs: 150, // 動きを減らす設定: 赤の点滅 1 回の長さ (2 回点滅)
        reducedFadeMs: 300,  // 動きを減らす設定: 砕ける代わりに脱落色に変わるまで
    }),
    // 勝敗
    result: Object.freeze({
        waveStepMs: 80,     // 勝者のマークが光る波: 最後の手からの距離 1 マスあたりの遅れ
        waveMs: 420,        // 1 マスが光る長さ
        // 形勢バー: 勝者の側がゆっくり 100% まで伸び (溜め)、満タンの瞬間に太く光って震え、火花と「100%」が飛び出す
        gaugeFillMs: 650,   // 100% まで伸びる時間 (波と同時に始まる)
        gaugeBurstMs: 700,  // 満タンの瞬間の、太くなって震える演出の長さ
        gaugePeakPx: 12,    // そのときの最大の太さ (px)
        gaugeHeightPx: 4,   // その後の太さ (通常は 2 px)
        gaugeSparks: 28,    // バーから飛び出す火花の数
        gaugeSparkMs: 800,
        gaugePopMs: 1300,   // 「100%」の文字が飛び出して消えるまで
        bannerDelayMs: 850, // 勝ち: 演出の開始から盤面中央の文字が出るまで (満タンの少し後)
        loseBannerDelayMs: 500, // 負け: 同上
        screenFlashMs: 450, // 文字が出る瞬間、画面全体が勝者の色で光る
        boardDim: 0.55,     // 結果画面 (文字とボタン) の背景になる盤面の明るさ (1 = そのまま、小さいほど暗い。負けはもともと暗いので対象外)
        bannerMs: 520,      // 文字が叩きつけられる演出の長さ
        fireworks: 3,       // 花火の数
        fireworkSparks: 16, // 花火 1 つの粒の数
        fireworkStepMs: 260, // 花火を打ち上げる間隔
        fireworkMs: 1100,   // 花火 1 つの長さ
        // 盤面中央の文字の下に REPLAY / MENU / ANALYZE が出る (結果ダイアログは出さない)
        actionsDelayMs: 800,  // 文字が出てからボタンが出るまで (花火などを見せる時間。タップで飛ばせる)
        actionsFadeMs: 300,   // ボタンが出る演出の長さ
        actionsEnableMs: 350, // ボタンが出てから押せるようになるまで (飛ばすタップで押してしまわないため)
        fadeMs: 600,        // 負け: 盤面の彩度が落ちるまで
    }),
    // 逆転 (人間が打った手で、その人の勝率が大きく上がって不利から有利に変わった): 形勢の解析がある 2 人戦だけ。
    // 打つ前の局面と打った後の局面の勝率 (形勢バーの値) を比べ、3 つの条件をすべて満たしたら流す。
    // 色の反転 (2 回点滅) と画面の揺れ → 白黒 (打ったマスと形勢バーだけ色が残る) の中で REVERSAL! とバーが伸びる
    // → 満タンでバーが太く光って震え、火花と「+NN%」→ 色が戻る。演出のあいだ CPU は次の手を待ち、人間は打てない
    swing: Object.freeze({
        minGain: 0.2,       // 勝率がこれ以上 (0〜1。0.2 = 20 ポイント) 上がった
        fromBelow: 0.5,     // 打つ前の勝率がこれ未満 (不利) で
        toAtLeast: 0.6,     // 打った後の勝率がこれ以上 (有利)
        // チャンスの演出 (FX.chance) の後、自分の手が次の回数以内に、打った後の勝率がこの値以上になったときも流す (上の 3 条件は問わない)。1 回のチャンスにつき 1 回
        afterChance: Object.freeze({
            moves: 3,           // チャンスの演出から数える自分の手の数 (相手の手は数えない)
            reachAtLeast: 0.8,  // 打った後の勝率がこれ以上
        }),
        label: 'REVERSAL!', // 盤面に出す文字
        invertMs: 240,      // 色の反転 (2 回点滅) と、その後に白黒になるまで
        quakeMs: 420,       // 画面全体の揺れ
        quakePx: 9,
        fillMs: 520,        // 白黒の中で、形勢バーが打つ前の値から伸びる
        holdMs: 460,        // バーが伸びきって (太く光って震えて) から色が戻るまで
        textMs: 1200,       // REVERSAL! の文字が出て消えるまで
        sparks: 22,         // バーの境目から飛び出す火花の数
        waitAnalysisMs: 1500, // CPU の手番: 直前の手の解析 (演出を流すかの判定) を待つ上限
    }),
    // クリティカル (好手と悪手に分かれる局面で、好手を選んだ): 形勢の解析がある 2 人戦だけ。
    // 打つ前の局面の候補手をすべて解析し、勝率の幅が大きく (minSpread)、悪手が多く (minBadShare)、好手が少ない (maxGoodShare) のに、
    // 最善に近い手 (分析の「好手」と同じ判定) を打ったら流す。
    // 盤面が暗くなって打ったマスだけが光り、選ばなかった悪手のマスに赤い 🚫 (禁止マーク) が並ぶ → 光の筋が走って CRITICAL! が叩きつけられる。
    // 演出のあいだ CPU は次の手を待ち、人間は打てない
    critical: Object.freeze({
        minSpread: 0.4,     // 最善手と最悪手の勝率の差 (0〜1。0.4 = 40 ポイント) がこれ以上
        minBadShare: 0.4,   // 候補手のうち悪手 (最善より ANALYSIS.grade.badLoss ポイント以上悪い) の割合がこれ以上
        maxGoodShare: 0.4,  // 候補手のうち最善に近い手 (ANALYSIS.grade の nearBest 判定) の割合がこれ以下 (好手がありふれた局面では流さない)
        cooldownPlies: 8,   // 前のクリティカルから、この手数 (両者の手の合計) 以上あいたときだけ流す (終盤の読み切りで毎手出ないように)
        label: 'CRITICAL!', // 盤面に出す文字
        color: '95, 232, 255', // 文字と光の色 (RGB。分析の「好手」と同じ水色)
        dim: 0.32,          // 暗くした盤面の明るさ (1 = そのまま)
        dimMs: 90,          // 暗くなるまで
        badStepMs: 28,      // 🚫 が 1 つずつ現れる間隔
        badMaxDelayMs: 220, // 🚫 が出揃うまでの上限 (悪手が多いとき)
        quakeMs: 320,       // 画面全体の揺れ
        quakePx: 6,
        slashDelayMs: 160,  // 開始から光の筋と文字が出るまで
        slashMs: 360,       // 光の筋が盤面を横切る時間
        textMs: 1100,       // 文字が出て消えるまで
        holdMs: 820,        // 光の筋と文字が出てから、盤面の明るさが戻るまで
        sparks: 14,         // 打ったマスから飛び散る光の粒
    }),
    // チャンス (クリティカルの逆。相手の手の後、プレイヤーに逆転のチャンスが来た): 形勢の解析がある 2 人戦だけ。
    // 次のどちらかを満たしたら、相手の手の後に流す (条件の数値は逆転と同じ FX.swing。判定は analysis.js の chanceVerdict)。
    //   ① 相手の手が悪手で、その手でプレイヤーの勝率が逆転の条件を満たした (+20 ポイント以上、50% 未満 → 60% 以上)
    //   ② プレイヤーの選択肢に、逆転の条件を満たす手 (打てば逆転の演出が出る手) がある
    // 盤面が心臓の鼓動のように 2 回脈打ち、金色の枠が光る → CHANCE! (① は相手の手に ?? と形勢バーに +NN%)。
    // 演出のあいだ CPU は次の手を待ち、人間は打てない
    chance: Object.freeze({
        label: 'CHANCE!',      // 盤面に出す文字
        color: '255, 210, 61', // 文字と枠の色 (RGB。金色)
        beatMs: 600,           // 鼓動 2 回 (盤面が脈打つ) の長さ
        textDelayMs: 180,      // 開始から文字が出るまで
        textMs: 1300,          // 文字が出て消えるまで
        holdMs: 1050,          // 文字が出てから演出を終えるまで (枠の光が消える)
        stars: 12,             // 枠の周りにきらめく星の数
    }),
    // 置けるマスの光 (人間の手番の始まり): 手番の人の ● から置けるマスへ広がる
    hints: Object.freeze({
        originMs: 200,    // ● が強く光る
        stepMs: 30,       // 8 近傍を時計回りに点灯する間隔
        ringSpanMs: 240,  // 最初の 1 手: 外周を一周点灯し終えるまで (マスの数で割って間隔にする)
        jumpDelayMs: 90,  // ジャンプ先: 光の粒が飛び始めるまで
        jumpFlightMs: 170, // ジャンプ先: 光の粒が飛ぶ時間 (着いたら点灯)
        appearMs: 160,    // 1 マスが点灯する演出の長さ
    }),
});

// ---------- 振動 (haptics.js) ----------
// Vibration API (Android の Chrome など) は強さを指定できないので、強さは長さと刻み方で表す。
// パターンは [振動, 休み, 振動, …] (ms)。空の配列は振動しない。
// iPhone (Vibration API が無い) は、iosTap に入っている名前のときだけ短い 1 回を鳴らす (長さ・パターンは指定できない)
export const HAPTICS = Object.freeze({
    patterns: Object.freeze({
        button: [8],            // ボタン (ホーム画面の設定・ルール・結果ダイアログなど)
        slider: [5],            // 盤面サイズのスライダーの値が変わった
        start: [20, 40, 30],    // START
        place: [15],            // 人間がマークを置いた
        placeCpu: [],           // CPU がマークを置いた (観戦中に震え続けないよう振動しない)
        invalid: [10, 40, 10],  // 置けないマスを押した
        finisher: [0, 120, 240, 60, 90, 60, 50], // とどめ (ヒットストップの 120 ms は止めて、重い 1 発 → 色が反転して揺れる余韻 → もう 1 発)
        finisherTaken: [0, 120, 260],    // CPU のとどめで人間が詰まされた (finisher の代わり。鈍く長い 1 発)
        stuck: [15, 25, 15, 25, 15], // 脱落: 周りのマスが震える
        gaugeFull: [40],        // 勝ち: 形勢バーが 100% になった瞬間
        critical: [30, 30, 30, 70, 110], // クリティカル: 打った瞬間のコツコツ → 文字が叩きつけられる重い 1 発 (slashDelayMs = 160 ms に合わせる)
        chance: [40, 110, 70],  // チャンス: ドクン、ドクン (盤面の鼓動に合わせる)
        swingHit: [90],         // 逆転: 色が反転する瞬間 (重い 1 発)
        swingBurst: [30, 40, 60], // 逆転: 形勢バーが伸びきった瞬間
        crack: [18],            // 脱落: ひび (小)
        crackBig: [35],         // 脱落: ひび (大)
        shatter: [90, 40, 50],  // 脱落: 砕け散る (色が反転して画面が揺れる。重い 1 発 → 余韻)
        win: [80, 60, 80, 60, 250],
        lose: [200],
    }),
    iosTap: Object.freeze(['start', 'place', 'finisher', 'finisherTaken', 'crackBig', 'shatter', 'gaugeFull', 'swingHit', 'swingBurst', 'critical', 'chance', 'win', 'lose']),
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

// ---------- オンライン対戦 (online.js) ----------
export const ONLINE = Object.freeze({
    // 公開した部屋サーバー (server/) の URL (例: 'https://fliptac-rooms.<アカウント>.workers.dev')。公開ページはここにつなぐ。
    // 手元や同じ LAN で開いたページと、ここが空のときは、ページと同じホストの 8787 番 (server/ の npm run dev) につなぐ
    serverUrl: 'https://fliptac-rooms.orthoxylenec8h10.workers.dev',
    devPort: 8787,
});

// ---------- 形勢バー (ui.js) ----------
// マークの区間の明るさ: 勝率が low 以下で最も暗く (マーク色 × dim)、high 以上でマーク色そのもの。間は線形
// low と high は 2 人戦の勝率。3 人以上が残っている局面では、等分 (1/n) が 0.5 になるように換算してから比べる (ui.js)
export const ADVANTAGE_BAR = Object.freeze({
    low: 0.2,
    high: 0.8,
    dim: 0.3,
});

// ---------- 勝率の仕上げ (winrate.js。形勢バー・形勢グラフ・分析。2 人用と多人数用で共通) ----------
export const WIN_PROB = Object.freeze({
    max: 0.95,          // 決着までの 1 人の勝率の上限。残り n 人の下限は (1 - max) / (n - 1) (2 人なら 5%)。脱落した人は 0
    confinedRatio: 2,   // 2 人用: 分断されて、広い側の行けるマスがこの倍以上なら、狭い側を下限にする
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
    // ターニングポイント: 各ターンの転機指数 (S とそのターンによる勝率の変動の幾何平均、ポイント) が
    // minIndex 以上のものから、指数の大きい順に最大 max 個
    turning: Object.freeze({
        minIndex: 15,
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
