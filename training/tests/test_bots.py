import json
from pathlib import Path

from fliptac.bots import AlphaBetaBot, Lv1Bot, Lv2Bot, Lv3Bot, MctsBot, SolverBot
from fliptac.engine import I_TURN, I_WINNER, apply_move, cell_of, is_valid, new_state

VECTORS = Path(__file__).parent / 'data' / 'ai_vectors.json'


def to_cell(size, x):
    return cell_of(*divmod(x, size))


def test_lv1_lv2_match_ai_js():
    games = json.loads(VECTORS.read_text())['games']
    lv1, lv2 = Lv1Bot(), Lv2Bot()
    checked = 0
    for game in games:
        size = game['size']
        decisions = {d['ply']: d for d in game['decisions']}
        s = new_state(size)
        for ply, x in enumerate(game['moves']):
            if ply in decisions:
                d = decisions[ply]
                assert lv1.choose(s) == to_cell(size, d['lv1']), f'lv1 size={size} ply={ply}'
                assert lv2.choose(s) == to_cell(size, d['lv2']), f'lv2 size={size} ply={ply}'
                checked += 1
            s = apply_move(s, to_cell(size, x))
    assert checked > 5000


def test_mcts_bot_plays_legal_games(tmp_path):
    import torch
    from fliptac.model import Net
    net = Net(channels=8, blocks=1)
    path = tmp_path / 'net.pt'
    torch.save({'model': net.state_dict(), 'net_config': net.config}, path)
    for sims in (0, 8):
        bot = MctsBot(path, 5, sims=sims)
        s = new_state(5)
        while s[I_WINNER] < 0:
            m = bot.choose(s)
            assert is_valid(s, s[I_TURN], m)
            s = apply_move(s, m)


def test_bots_play_legal_games():
    for size in (5, 7):
        bots = [Lv3Bot(size, seed=1), AlphaBetaBot(size, time_limit=0.01, tt_bits=16)]
        if size == 5:
            bots.append(SolverBot(size, tt_bits=20))
        for bot in bots:
            s = new_state(size)
            while s[I_WINNER] < 0:
                m = bot.choose(s)
                assert is_valid(s, s[I_TURN], m), bot.name
                s = apply_move(s, m)
