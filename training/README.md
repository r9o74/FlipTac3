# FlipTac 学習環境 (CPU Lv4 / NEW AI)

AlphaZero 方式 (自己対戦 + MCTS、方策・価値ネットワーク) で CPU Lv4 を学習する。
まず 5×5 で完成させ、その後に CPU 戦の全サイズ (奇数 5〜15) へ拡張する。

## 構成

```
fliptac/engine.py         ゲームエンジン (numba。2人対戦専用。盤面ストライドは MAX_SIZE=16 固定)
fliptac/search.py         αβ 探索 (negamax + 置換表) と完全解析
fliptac/bots.py           対戦用ボット: random / lv1〜lv3 (js/ai.js の移植) / αβ / solver / nn (学習済みモデル + MCTS)
fliptac/features.py       ネットワーク入力 (10 平面、手番視点) と盤面の対称変換
fliptac/model.py          方策・価値ネットワーク (全畳み込み ResNet、盤内マスク) と ONNX 書き出し
fliptac/mcts.py           複数局を同時に探索する MCTS (PUCT)
fliptac/selfplay.py       自己対戦とリプレイバッファ
fliptac/evaluate.py       評価 (正解つき局面集での正解率、基準ボットとの対戦)
tools/make_eval_set.py    正解つき評価局面集の作成 (results/eval_<size>.npz)
tools/train.py            学習ループ (再開可能)
tests/test_engine.py      js/rules.js との一致テストほか
tests/test_search.py      ソルバーと全探索の一致テストほか
tests/test_bots.py        Lv1 / Lv2 と js/ai.js の一致テストほか
tests/data/rules_vectors.json  js/rules.js で生成した乱数対局 (700局、サイズ 3〜16)
tests/data/ai_vectors.json     js/ai.js の Lv1 / Lv2 の判断 (7,272件)
tools/gen_vectors.mjs     rules_vectors.json の生成
tools/gen_ai_vectors.mjs  ai_vectors.json の生成
tools/bench_engine.py     エンジンの速度計測
tools/solve.py            初期局面の完全解析 (結果は results/solve_<size>.json)
tools/arena.py            ボット同士の総当たり戦
tools/export_onnx.py      チェックポイント → ブラウザ用 ONNX (../models/lv4_<size>x<size>.onnx)
tools/gen_lv4_vectors.py  ../js/lv4.js との一致確認ベクトル (../tests/data/lv4_vectors.json)
tools/gen_ab_vectors.py   ../js/alphabeta.js との一致確認ベクトル (../tests/data/ab_vectors.json)
fliptac/winrate.py        形勢の解析 (ノード予算つき反復深化 αβ。js/alphabeta.js の analyze と同じ)
tools/winrate_data.py     形勢グラフの較正用データ (不完全な打ち手同士の対局 → results/winrate_<size>.npz)
tools/winrate_fit.py      評価値 → 勝率 の当てはめと検証、../js/winrate-params.js の書き出し
```

多人数 (3〜5 人) 対戦用 CPU の設計と進捗は [MULTIPLAYER.md](MULTIPLAYER.md)。

ルールは `../js/rules.js` が唯一の正。rules.js または ai.js を変更したらベクトルを再生成してテストする。

## セットアップ (Mac)

```sh
cd training
uv sync              # Python 3.12 の .venv を作り、依存と fliptac パッケージ (editable) を入れる
uv run pytest -q
node tools/gen_vectors.mjs          # rules.js 変更時のみ
uv run python tools/bench_engine.py
```

PyTorch は MPS (Apple GPU) が使える。

## セットアップ (Google Colab)

`training/` と `js/rules.js` を Google Drive に置き (または GitHub から clone し)、ノートブックで:

```python
from google.colab import drive
drive.mount('/content/drive')
%cd /content/drive/MyDrive/fliptac3/training
!pip install -q -e .
!pip install -q pytest && python -m pytest -q
```

Colab のセッションは切断されるため、チェックポイントは Drive 上に保存し、再開できるようにする。

## エンジンの状態表現

状態は `int16` の1次元配列1本 (`fliptac/engine.py` 冒頭のコメント参照)。
セル番号は `r * 16 + c` で、盤面サイズによらず同じ。コピーは `s.copy()` だけで済む。

## 速度 (Apple M5、1スレッド、ランダム対局)

| サイズ | 対局/秒 | 手/秒 | 手数/局 |
|---|---|---|---|
| 3 | 607k | 5.0M | 8.2 |
| 5 | 240k | 4.3M | 17.8 |
| 7 | 154k | 4.3M | 28.0 |
| 10 | 103k | 4.4M | 42.9 |

## 学習 (`tools/train.py`)

```sh
uv run python tools/make_eval_set.py 5          # 初回のみ (約5分)
uv run python tools/train.py --run runs/5x5_a   # 同じ --run で再実行すると続きから
uv run python tools/arena.py 5 ab0.05 solver nn:runs/5x5_a/model_0100.pt:128
```

1反復 = 自己対戦 512 局 → リプレイバッファ (直近 15 万局面) から 80 ステップ学習。5反復ごとに評価して `model_XXXX.pt` を保存。
ログは `runs/<名前>/log.jsonl`。評価の項目:

- `value_acc`: 評価局面集で、価値の符号が正解の勝敗と一致した割合
- `value_acc_x_wins` / `value_acc_o_wins`: 上を、正解が X の勝ち / O の勝ちの局面に分けたもの
- `policy_acc` / `mcts_acc`: 「勝ち局面だが負けの手もある」局面で、方策 / MCTS が勝ちの手を選んだ割合 (mcts_acc は先頭 512 局面)
- `vs_ab0.05s` / `vs_solver`: [先手での勝率, 後手での勝率] (5×5 は理論上、後手は solver に勝てない)

勝ちの手の正解率の基準 (5×5、1,171 局面): random 42.3%、lv1 48.0%、lv2 72.0%、lv3 47.2%、
ab0.01s 89.2%、ab0.05s 91.5%、ab0.2s 95.5%。

ネットワーク入力 (手番のプレイヤー視点): 自分の石 / 相手の石 / 自分の駒 / 相手の駒 / 自分の合法手 / 相手の合法手 /
空きマス / 盤内マスク / 自分が未設置 / 相手が未設置。パディングの有無で出力が変わらないことをテストで確認している。

自己対戦の速度 (M5、5×5、128 シミュレーション換算): MPS で 48ch×4 ブロックが約 2.8 万局/時、64ch×6 ブロックが約 1.6 万局/時。

### 5×5 の学習結果 (2026-10-26)

| run | 設定 | 結果 |
|---|---|---|
| `runs/5x5_a` | 48ch×4 ブロック (19.7 万パラメータ)、128 sims、512 局/反復。69 反復 (約 3.5 万局、約 1.5 時間) で停止 | 手の正解率は伸びたが、自己対戦の X 勝率が 93% に偏り、「X がミスした後の局面」(正解が O の勝ち) の価値を外すようになった (62%) |
| `runs/5x5_b` | 5x5_a の 69 反復目から、`--random-move-prob 0.05 --lr 1e-3` で 60 反復 | O の勝ちの局面の価値が 62% → 77% に改善。全体の価値の正解率 88.1% |

最終モデル `runs/5x5_b/model_0060.pt` の正解率 (1,171 局面すべて): 方策のみ 88.6%、MCTS 32 sims 92.9%、128 sims 94.4%、
400 sims 95.4%、1000 sims 96.7% (参考: ab0.05s 91.5%、ab0.2s 95.5%)。探索を増やしても伸びが小さいのは、価値の誤りが残るため。

対戦 (行のボットの勝率 先手時/後手時、各 100 局。nnA = 5x5_a/model_0050、nnB = 5x5_b/model_0060、どちらも 128 sims):

```
          lv2       lv3      ab0.1    solver      nnA       nnB     total
lv2         -     56%/57%   2%/1%    26%/0%    2%/0%     3%/0%      15%
lv3     43%/44%      -      0%/0%     5%/0%    0%/0%     0%/1%       9%
ab0.1   99%/98%  100%/100%     -     56%/0%   81%/35%   74%/20%     66%
solver 100%/74%  100%/95% 100%/44%      -    100%/16%  100%/22%     75%
nnA    100%/98%  100%/100% 65%/19%   84%/0%      -      71%/13%     65%
nnB    100%/97%   99%/100% 80%/26%   78%/0%   87%/29%      -        70%
```

## 完全解析 (`tools/solve.py`)

| サイズ | 結果 | 時間 (M5) |
|---|---|---|
| 3×3 | 先手 (X) 必勝。初手は角のみ勝ち | 一瞬 |
| 4×4 | 後手 (O) 必勝 | 一瞬 |
| 5×5 | 先手 (X) 必勝。初手は外周のどこでも勝ち | 8.6 秒 (1,229 万ノード) |
| 6×6 | 後手 (O) 必勝 (Zobrist ハッシュのため、厳密には衝突がなければ) | 26 分 (23.9 億ノード) |

**偶数サイズは後手必勝 (点対称の真似戦略)。** O は X の手の点対称の位置に打ち続ければ必ず勝てる。
偶数の盤には中心のマスが無いので、点対称の位置は常に空いている。隣接は点対称で保たれ、X が O の石を飛び越えれば、
O は点対称の位置にある X の石を飛び越えられる。外周の点対称は外周。よって O は常に応手でき、先に動けなくなるのは X。
4×4・6×6 の解析結果と一致する。8×8・10×10 も同様に後手必勝。

## 基準ボットの強さ (5×5、`tools/arena.py`)

行のボットの勝率 (先手時/後手時)、各50局。両者の初手はランダム。

```
            random        lv1        lv2        lv3     ab0.02      ab0.1     solver    total
random           -   52%/46%    24%/28%    30%/44%     0%/0%      0%/0%      6%/0%        19%
lv1       54%/48%           -   22%/38%    44%/44%     2%/0%      0%/0%      4%/0%        21%
lv2       72%/76%    62%/78%           -   34%/60%     6%/2%      0%/0%     38%/0%        36%
lv3       56%/70%    56%/56%    40%/66%           -    0%/2%      0%/0%      2%/0%        29%
ab0.02   100%/100%  100%/98%    98%/94%    98%/100%          -   66%/12%    60%/0%        77%
ab0.1    100%/100%  100%/100%  100%/100%  100%/100%   88%/34%           -   64%/0%        82%
solver   100%/94%   100%/96%   100%/62%   100%/98%   100%/40%   100%/36%           -      86%
```

- solver は先手なら必ず勝つ。後手 (理論上負け) での勝率は、相手のミスをどれだけ咎められるかを表す。
- solver の後手時の手は勝ちの手を探すだけで、負け局面での粘りは最適化していない。

## ブラウザへの組み込み (Lv4)

```sh
uv run python tools/export_onnx.py runs/5x5_b/model_0060.pt ../models/lv4_5x5.onnx   # モデル更新時
uv run python tools/export_onnx.py runs/7x7_a/model_0130.pt ../models/lv4_7x7.onnx
uv run python tools/export_onnx.py runs/9x9_a/model_0060.pt ../models/lv4_9x9.onnx
uv run python tools/gen_lv4_vectors.py                                           # engine / features / mcts を変えたとき
node --test ../tests/*.test.mjs                                                  # js/lv4.js と学習側の一致を確認
```

`../js/lv4.js` は engine・features・MCTS の JS 移植。疑似ネットワークでの訪問回数が Python と完全一致すること、
実モデル (onnxruntime-node) で 37 局面すべての訪問回数が Python と一致することを確認済み。
Python 側の特徴量・MCTS を変えたら js/lv4.js も合わせる。対応サイズとモデルのファイルは `../js/ai.js` の `LV4_MODEL_PATHS`。

## 形勢グラフの較正

```sh
uv run python tools/winrate_data.py 9 --games 1500        # サイズごと (5〜15 の奇数)。数分〜十数分
uv run python tools/winrate_fit.py 5 7 9 11 13 15 --js ../js/winrate-params.js
node --test ../tests/*.test.mjs
```

対局単位で 3/4 を学習、1/4 を検証に使い、検証用の対数損失・Brier スコア・較正誤差 (ECE) を表示する。
評価関数・探索・解析の予算を変えたら、データを作り直して当てはめ直す。

### 較正の結果 (2026-12-04)

データ: サイズごとに 1,000〜3,000 局、1 局 6 局面 (random / Lv1 を含む対局は除外)。解析の予算は 25,000 ノード
(2.5 万・10 万・40 万で精度はほぼ同じだったため、最も速いものを採用)。

モデル: 読み切っていない局面は `avg, sq(avg), avg/√e, sq(avg)/√e` (avg = 最後の 2 つの深さの評価値の平均、sq = 符号つき平方根、
e = 空きマス数) のロジスティック回帰 (係数は 0 以上で、評価値について単調)。読み切った局面は 勝つ側の勝率 = sigmoid(max(0, a + b·d))
(d = 読み切った深さ)。

| サイズ | 検証局面 | 対数損失 (定数予測 0.693) | Brier | ECE | 読み切りの割合 |
|---|---|---|---|---|---|
| 5 | 3,342 | 0.547 | 0.184 | 1.2% | 68% |
| 7 | 2,136 | 0.544 | 0.184 | 2.0% | 40% |
| 9 | 1,728 | 0.574 | 0.196 | 3.2% | 24% |
| 11 | 1,290 | 0.564 | 0.193 | 2.4% | 15% |
| 13 | 1,128 | 0.593 | 0.206 | 2.4% | 10% |
| 15 | 1,110 | 0.580 | 0.201 | 2.9% | 7% |

分かったこと:
- 5×5 の序盤 (読み切れない局面) は評価値がほとんど役に立たない (この打ち手同士では実際にほぼ五分)。
- 読み切った局面でも、勝つ側が実際に勝つ割合は決着までの手数とともに下がる (5×5: 2 手で 98%、15 手で 53%)。
- 奇数・偶数の深さの評価値の偏りを別の特徴量にしても改善しなかった。評価値の符号つき平方根を加えると 9〜13 の較正が改善した。
- 解析時間 (Node、M5): 1 局面あたり中央値 5×5 で 2ms、9×9 で 16ms、15×15 で 81ms。

### 表示の仕上げ (2026-12-23)

`js/winrate.js` で、較正の後に行う。2 人用と多人数用で共通の上限・下限 (`boundProbs`。決着まで 1 人 95% まで) と、
2 人用の分断の判定 (`confinedSide`)。

分断 (両者の行ける空きマスが重ならない) した局面で、狭い側が実際に勝った割合 (打ち手は較正と同じ、5・7・9、各 1,500 局):

| 広い側 / 狭い側のマス数 | 5×5 | 7×7 | 9×9 |
|---|---|---|---|
| 1.5 倍未満 | 20% | 18〜32% | 24〜33% |
| 1.5〜2 倍 | 2〜7% | 10〜14% | 10〜13% |
| 2〜3 倍 | 4% | 5〜9% | 5〜6% |
| 3 倍以上 | 0% | 1% 以下 | 1% 以下 |

2 倍以上を「明らかに狭い」とし、狭い側を 5% にする。分断されていない読み切り局面の下限は、較正の値のまま (5×5 で約 11%、9×9 で約 5%)。

## 多人数戦の形勢の較正

```sh
uv run python tools/winrate_mp_data.py 5 runs/mp5_b/model_0140.pt --games 6000   # サイズごと (5〜9)。約 1 分
uv run python tools/winrate_mp_fit.py 5 6 7 8 9 --js ../js/winrate-mp-params.js
node --test ../tests/*.test.mjs
```

ネットの勝率ロジットを温度 T で割ってから、勝てる席だけで softmax する (T はサイズごとの定数)。
7×7 は、割る前に手番の席のロジットに定数 b を足す (下の「手番の偏り」)。
モデルを差し替えたら、そのサイズのデータを作り直して当てはめ直す。

打ち手は人間の代わりで、7 割がネットの方策 (温度 0.3〜3、乱数 0〜15%)、3 割が 1 手読み (乱数 10〜40%)。
人数は 3・4・5 を均等に混ぜ、1 局 8 局面。**人間の対局では確かめていない。**

検証用の対局 (各 12,000 局面) での成績 (上下限を付ける前):

| サイズ | モデル | T | 対数損失 T=1 → 較正 | ECE T=1 → 較正 |
|---|---|---|---|---|
| 5 | mp5_b/model_0140 | 1.71 | 1.107 → 1.084 | 2.5% → 0.7% |
| 6 | mp6_a/model_0030 | 1.59 | 1.088 → 1.071 | 1.8% → 0.8% |
| 7 | mp7_a/model_0070 | 1.50 (b = −0.26) | 1.103 → 1.086 | 1.8% → 0.5% |
| 8 | mp8_a/model_0010 | 2.08 | 1.148 → 1.078 | 4.2% → 0.4% |
| 9 | mp9_a/model_0020 | 1.77 | 1.124 → 1.089 | 2.5% → 0.7% |

盤面の埋まり具合や人数で T を変えても、改善はほぼ無かった。

**手番の偏り** (2026-12-23): 7×7 のモデルは手番の席の勝率を実際より高く出す (予測 30.8%、実際 28.3%。b を足すと 28.1%)。
打った直後にその人の勝率が下がる幅は、平均 4.6pt → 1.1pt、終盤 (残り 4 割) は 7.1pt → 4.6pt になった (方策どうしの 200 局)。
他のサイズは b を当てはめても対数損失がほぼ変わらないので入れていない (`winrate_mp_fit.py` の `MOVER_BIAS_SIZES`)。
勝率が 1 手ごとに往復する動き (隣り合う変化の相関 -0.4 前後) は、この補正では変わらない。
