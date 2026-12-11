# 多人数戦の方策・価値ネットワーク (model.py の部品を共有する全畳み込み ResNet)
# 出力 (席はすべて手番から見た相対席。席 0 = 手番の人):
#   policy     [B, H*W]          手のロジット (合法手でない手も含む。使う側で絞る)
#   win        [B, MAX_PLAYERS]  勝者のロジット。生存中の席だけで softmax して勝率にする (win_probs)
#   placement  [B, MAX_PLAYERS]  各席の順位スコア (0〜1、engine_mp.placements) の予測 (sigmoid 済み)
#   ownership  [B, 6, H*W]       最終盤面で各マスを埋めている席 (0〜4) / 空き (5) のロジット。学習時の補助目標のみ
# 2 人用のチェックポイントから from_two_player() で重みを移植できる (MULTIPLAYER.md「ネットワーク」)。

import torch
import torch.nn as nn
import torch.nn.functional as F

from fliptac.engine_mp import MAX_PLAYERS
from fliptac.features import NUM_PLANES as NUM_PLANES_2P
from fliptac.features_mp import NUM_PLANES, P_ON_BOARD
from fliptac.model import MaskedBatchNorm, ResBlock, global_pool

OWNERSHIP_CLASSES = MAX_PLAYERS + 1


class NetMP(nn.Module):
    def __init__(self, channels=48, blocks=4, head_channels=32):
        super().__init__()
        self.config = {'channels': channels, 'blocks': blocks, 'head_channels': head_channels}
        # 2 人用 Net と同じ名前の層は形も同じ (stem の入力チャンネル数を除く)。重みの移植のため名前を揃えている
        self.stem = nn.Conv2d(NUM_PLANES, channels, 3, padding=1, bias=False)
        self.stem_bn = MaskedBatchNorm(channels)
        self.blocks = nn.ModuleList(ResBlock(channels) for _ in range(blocks))
        self.policy_conv = nn.Conv2d(channels, head_channels, 1, bias=False)
        self.policy_bn = MaskedBatchNorm(head_channels)
        self.policy_out = nn.Conv2d(head_channels, 1, 1)
        self.value_conv = nn.Conv2d(channels, head_channels, 1, bias=False)
        self.value_bn = MaskedBatchNorm(head_channels)
        self.value_fc1 = nn.Linear(2 * head_channels, 64)
        self.win_fc = nn.Linear(64, MAX_PLAYERS)
        self.place_fc = nn.Linear(64, MAX_PLAYERS)
        self.own_conv = nn.Conv2d(channels, head_channels, 1, bias=False)
        self.own_bn = MaskedBatchNorm(head_channels)
        self.own_out = nn.Conv2d(head_channels, OWNERSHIP_CLASSES, 1)

    def trunk(self, x):
        mask = x[:, P_ON_BOARD:P_ON_BOARD + 1]
        area = mask.sum((2, 3))
        h = F.relu(self.stem_bn(self.stem(x), mask))
        for block in self.blocks:
            h = block(h, mask, area)
        return h, mask, area

    def heads(self, h, mask, area):
        p = F.relu(self.policy_bn(self.policy_conv(h), mask))
        logits = self.policy_out(p).flatten(1)
        v = F.relu(self.value_bn(self.value_conv(h), mask))
        v = F.relu(self.value_fc1(global_pool(v, mask, area)))
        return logits, self.win_fc(v), torch.sigmoid(self.place_fc(v))

    def forward(self, x):
        """推論用 (ONNX もこの形): x [B, NUM_PLANES, H, W] → (policy, win, placement)"""
        h, mask, area = self.trunk(x)
        return self.heads(h, mask, area)

    def forward_train(self, x):
        """学習用: (policy, win, placement, ownership [B, OWNERSHIP_CLASSES, H*W])"""
        h, mask, area = self.trunk(x)
        logits, win, place = self.heads(h, mask, area)
        o = F.relu(self.own_bn(self.own_conv(h), mask))
        own = self.own_out(o).flatten(2)
        return logits, win, place, own


def alive_mask(x):
    """入力 x から相対席ごとの生存フラグ [B, MAX_PLAYERS] (席 0 は常に 1。人数が足りない席は 0)"""
    from fliptac.features_mp import S_ALIVE, seat_plane
    alive = [torch.ones(x.shape[0], device=x.device)]
    for k in range(1, MAX_PLAYERS):
        alive.append(x[:, seat_plane(k, S_ALIVE)].amax((1, 2)))
    return torch.stack(alive, dim=1)


def win_probs(win_logits, alive):
    """生存中の席だけで softmax した勝率 [B, MAX_PLAYERS]"""
    return torch.softmax(win_logits.masked_fill(alive == 0, -1e9), dim=1)


def from_two_player(state_dict_2p, config):
    """2 人用 Net の重みから NetMP を作る。
    - 追加した入力チャンネル (席別の平面) の重みは 0。2 人戦の局面では 2 人用と同じ方策を出す
    - 勝率: 席 0 のロジット = 2 × 旧価値の線形出力、他の席 = 0。2 人戦では softmax が (旧価値 + 1) / 2 に一致する
      (tanh(x) = 2σ(2x) − 1 のため)
    - 順位・占有の出力は新規 (順位は 0、占有は既定の初期化)"""
    net = NetMP(**config)
    own = net.state_dict()
    for k, v in state_dict_2p.items():
        if k == 'stem.weight':
            w = torch.zeros_like(own[k])
            w[:, :NUM_PLANES_2P] = v
            own[k] = w
        elif k.startswith('value_fc2.'):
            continue
        else:
            assert own[k].shape == v.shape, k
            own[k] = v.clone()
    own['win_fc.weight'] = torch.zeros_like(own['win_fc.weight'])
    own['win_fc.bias'] = torch.zeros_like(own['win_fc.bias'])
    own['win_fc.weight'][0] = 2 * state_dict_2p['value_fc2.weight'][0]
    own['win_fc.bias'][0] = 2 * state_dict_2p['value_fc2.bias'][0]
    own['place_fc.weight'] = torch.zeros_like(own['place_fc.weight'])
    own['place_fc.bias'] = torch.zeros_like(own['place_fc.bias'])
    net.load_state_dict(own)
    return net


def export_onnx(model, path):
    """ブラウザ用: 入力 input [B, NUM_PLANES, H, W] → policy [B, H*W], win [B, 5], placement [B, 5]"""
    model = model.cpu().eval()
    x = torch.zeros(2, NUM_PLANES, 5, 5)
    x[:, P_ON_BOARD] = 1
    torch.onnx.export(
        model, (x,), str(path), input_names=['input'], output_names=['policy', 'win', 'placement'],
        dynamic_axes={'input': {0: 'batch', 2: 'height', 3: 'width'},
                      'policy': {0: 'batch', 1: 'cells'}, 'win': {0: 'batch'}, 'placement': {0: 'batch'}},
        opset_version=17, dynamo=False,
    )


class TorchEvaluatorMP:
    """MCTS (mcts_mp) から呼ばれる評価関数。numpy の入力 → (方策ロジット, 相対席ごとの効用) を numpy で返す。
    効用 = 勝率 (生存中の席で softmax) + lam × 順位スコア"""

    def __init__(self, model, device, lam=0.1):
        self.model = model
        self.device = device
        self.lam = lam

    def __call__(self, feat):
        with torch.inference_mode():
            x = torch.from_numpy(feat).to(self.device)
            logits, win, place = self.model(x)
            util = win_probs(win, alive_mask(x)) + self.lam * place
        return logits.float().cpu().numpy(), util.float().cpu().numpy()
