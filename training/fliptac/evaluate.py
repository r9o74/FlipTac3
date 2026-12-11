# 学習中のモデルの評価
# - 正解つき局面集 (ソルバーで勝敗と勝ちの手を求めたもの) に対する正解率
# - 基準ボットとの対戦 (複数局を同時に進め、NN 側の探索をまとめて行う)

import numpy as np

from fliptac.bots import AlphaBetaBot, RandomBot, sorted_moves
from fliptac.engine import I_HEAD, I_TURN, I_WINNER, MAX_MOVES, MAX_SIZE, N_CELLS, apply_move, legal_moves, new_state
from fliptac.features import NUM_PLANES, P_MY_LEGAL, encode_batch
from fliptac.mcts import BatchedMCTS, choose_move
from fliptac.search import Searcher


def build_eval_set(size, n_positions, seed=0, noise=0.3, time_limit=0.005):
    """αβ 同士 (確率 noise でランダムな手) の対局から局面を集め、ソルバーで正解をつける。
    合法手が 2 つ以上の局面だけを使う。"""
    rng = np.random.default_rng(seed)
    bots = [AlphaBetaBot(size, time_limit=time_limit, seed=seed + i) for i in range(2)]
    rand = RandomBot(seed)
    solver = Searcher(size, tt_bits=24)
    states, wins, win_masks, n_legal, n_win = [], [], [], [], []
    while len(states) < n_positions:
        s = new_state(size)
        while s[I_WINNER] < 0 and len(states) < n_positions:
            p = s[I_TURN]
            moves = sorted_moves(s, p)
            if len(moves) >= 2:
                mask = np.zeros(N_CELLS, dtype=np.bool_)
                for m in moves:
                    child = apply_move(s, m)
                    mask[m] = child[I_WINNER] >= 0 or not solver.solve(child)[0]
                states.append(s.copy())
                wins.append(mask.any())
                win_masks.append(mask)
                n_legal.append(len(moves))
                n_win.append(int(mask.sum()))
            bot = rand if rng.random() < noise else bots[p]
            s = apply_move(s, bot.choose(s))
    return {'size': size, 'states': np.stack(states), 'win': np.array(wins), 'win_mask': np.stack(win_masks),
            'n_legal': np.array(n_legal), 'n_win': np.array(n_win)}


def _evaluate_chunks(evaluator, states, size, chunk=512):
    logits, values = [], []
    for i in range(0, len(states), chunk):
        feat = np.zeros((len(states[i:i + chunk]), NUM_PLANES, size, size), dtype=np.float32)
        encode_batch(states[i:i + chunk], feat)
        lg, v = evaluator(feat)
        lg = np.where(feat[:, P_MY_LEGAL].reshape(len(feat), -1) > 0, lg, -np.inf)
        logits.append(lg)
        values.append(v)
    return np.concatenate(logits), np.concatenate(values)


def eval_on_set(evaluator, data, mcts_sims=0, max_mcts=512):
    """value_acc: 価値の符号が勝敗と一致した割合 (全局面。正解が X の勝ち / O の勝ちの局面別にも出す)
    policy_acc: 「勝ち局面だが負けの手もある」局面で、方策の最大の手が勝ちの手だった割合
    mcts_acc: 同じ局面で、MCTS (mcts_sims 回) の最多訪問の手が勝ちの手だった割合 (先頭 max_mcts 局面)"""
    size = int(data['size'])
    states, win, win_mask = data['states'], data['win'], data['win_mask']
    logits, values = _evaluate_chunks(evaluator, states, size)
    correct = (values > 0) == win
    x_wins = (states[:, I_TURN] == 0) == win
    result = {'value_acc': float(correct.mean()),
              'value_acc_x_wins': float(correct[x_wins].mean()),   # 正解が「X の勝ち」の局面
              'value_acc_o_wins': float(correct[~x_wins].mean())}  # 正解が「O の勝ち」の局面

    critical = np.flatnonzero(win & (data['n_win'] < data['n_legal']))
    best = logits[critical].argmax(1)
    cells = (best // size) * MAX_SIZE + best % size
    result['policy_acc'] = float(np.mean(win_mask[critical, cells]))
    result['n_critical'] = int(len(critical))

    if mcts_sims > 0:
        idx = critical[:max_mcts]
        mcts = BatchedMCTS(len(idx), mcts_sims, max_size=size)
        mcts.search(states[idx], np.ones(len(idx), dtype=np.bool_), evaluator, size)
        hits = []
        for g, i in enumerate(idx):
            moves, visits, priors = mcts.root_moves(g)
            hits.append(win_mask[i, choose_move(moves, visits, priors, 0, None)])
        result['mcts_acc'] = float(np.mean(hits))
    return result


def play_match(evaluator, opponent, size, sims, games_per_side, rng):
    """NN (MCTS sims 回) と opponent の対局。両者の初手 (外周) はランダム。
    (NN 先手での勝ち数, NN 後手での勝ち数) を返す。"""
    n = 2 * games_per_side
    nn_player = np.array([0] * games_per_side + [1] * games_per_side)
    states = np.stack([new_state(size) for _ in range(n)])
    active = np.ones(n, dtype=np.bool_)
    mcts = BatchedMCTS(n, sims, max_size=size)
    buf = np.empty(MAX_MOVES, dtype=np.int16)

    def advance(g, move):
        states[g] = apply_move(states[g], move)
        if states[g][I_WINNER] >= 0:
            active[g] = False

    while active.any():
        # 相手の手番と NN の初手を、NN が探索する局面になるまで進める
        for g in np.flatnonzero(active):
            while active[g]:
                s = states[g]
                p = s[I_TURN]
                if p != nn_player[g]:
                    advance(g, opponent.choose(s))
                elif s[I_HEAD + p] < 0:
                    k = legal_moves(s, p, buf)
                    advance(g, buf[rng.integers(k)])
                else:
                    break
        if not active.any():
            break
        mcts.search(states, active, evaluator, size)
        for g in np.flatnonzero(active):
            moves, visits, priors = mcts.root_moves(g)
            advance(g, choose_move(moves, visits, priors, 0, rng))

    winners = states[:, I_WINNER]
    return int((winners[:games_per_side] == 0).sum()), int((winners[games_per_side:] == 1).sum())
