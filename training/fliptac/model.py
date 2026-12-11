# 方策・価値ネットワーク (全畳み込み ResNet)
# - 盤面サイズに依存する層を持たない (入力の H, W は任意)。
# - 盤外のセルは各層で 0 に保ち、正規化とプーリングは盤内のセルだけで計算する。
#   これにより、同じ局面ならパディングの有無・量によらず出力が一致する (tests/test_model.py)。

import torch
import torch.nn as nn
import torch.nn.functional as F

from fliptac.features import NUM_PLANES, P_ON_BOARD


class MaskedBatchNorm(nn.Module):
    """盤内のセルだけで統計を取る BatchNorm。推論時は通常の BatchNorm と同じ (ONNX でも単純な乗算・加算)。"""

    def __init__(self, ch, momentum=0.05, eps=1e-5):
        super().__init__()
        self.weight = nn.Parameter(torch.ones(ch))
        self.bias = nn.Parameter(torch.zeros(ch))
        self.register_buffer('running_mean', torch.zeros(ch))
        self.register_buffer('running_var', torch.ones(ch))
        self.momentum = momentum
        self.eps = eps

    def forward(self, x, mask):
        if self.training:
            n = mask.sum()
            mean = (x * mask).sum((0, 2, 3)) / n
            var = (((x - mean[None, :, None, None]) * mask) ** 2).sum((0, 2, 3)) / n
            with torch.no_grad():
                self.running_mean.lerp_(mean, self.momentum)
                self.running_var.lerp_(var, self.momentum)
        else:
            mean, var = self.running_mean, self.running_var
        scale = self.weight * torch.rsqrt(var + self.eps)
        shift = self.bias - mean * scale
        return (x * scale[None, :, None, None] + shift[None, :, None, None]) * mask


def global_pool(x, mask, area):
    # x は ReLU 後 (≥ 0) かつ盤外が 0 なので、max は盤内の max と一致する
    mean = x.sum((2, 3)) / area
    mx = x.amax((2, 3))
    return torch.cat([mean, mx], dim=1)


class ResBlock(nn.Module):
    """3×3 畳み込み 2 層の残差ブロック。間に盤面全体のプーリングから作るチャンネルごとのバイアスを足す。"""

    def __init__(self, ch):
        super().__init__()
        self.conv1 = nn.Conv2d(ch, ch, 3, padding=1, bias=False)
        self.bn1 = MaskedBatchNorm(ch)
        self.pool_fc = nn.Linear(2 * ch, ch)
        self.conv2 = nn.Conv2d(ch, ch, 3, padding=1, bias=False)
        self.bn2 = MaskedBatchNorm(ch)

    def forward(self, x, mask, area):
        h = F.relu(self.bn1(self.conv1(x), mask))
        h = (h + self.pool_fc(global_pool(h, mask, area))[:, :, None, None]) * mask
        h = self.bn2(self.conv2(h), mask)
        return F.relu(x + h)


class Net(nn.Module):
    def __init__(self, channels=64, blocks=6, head_channels=32):
        super().__init__()
        self.config = {'channels': channels, 'blocks': blocks, 'head_channels': head_channels}
        self.stem = nn.Conv2d(NUM_PLANES, channels, 3, padding=1, bias=False)
        self.stem_bn = MaskedBatchNorm(channels)
        self.blocks = nn.ModuleList(ResBlock(channels) for _ in range(blocks))
        self.policy_conv = nn.Conv2d(channels, head_channels, 1, bias=False)
        self.policy_bn = MaskedBatchNorm(head_channels)
        self.policy_out = nn.Conv2d(head_channels, 1, 1)
        self.value_conv = nn.Conv2d(channels, head_channels, 1, bias=False)
        self.value_bn = MaskedBatchNorm(head_channels)
        self.value_fc1 = nn.Linear(2 * head_channels, 64)
        self.value_fc2 = nn.Linear(64, 1)

    def forward(self, x):
        """x: [B, NUM_PLANES, H, W] → (方策ロジット [B, H*W], 価値 [B] (手番から見た勝ち +1 / 負け -1))
        ロジットは合法手でない手も含む。使う側で合法手だけに絞る。"""
        mask = x[:, P_ON_BOARD:P_ON_BOARD + 1]
        area = mask.sum((2, 3))
        h = F.relu(self.stem_bn(self.stem(x), mask))
        for block in self.blocks:
            h = block(h, mask, area)

        p = F.relu(self.policy_bn(self.policy_conv(h), mask))
        logits = self.policy_out(p).flatten(1)

        v = F.relu(self.value_bn(self.value_conv(h), mask))
        v = F.relu(self.value_fc1(global_pool(v, mask, area)))
        value = torch.tanh(self.value_fc2(v)).squeeze(1)
        return logits, value


def masked_logits(logits, legal):
    # legal: [B, H*W] (0/1)。合法手以外を大きな負の値にする
    return logits.masked_fill(legal == 0, -1e9)


def export_onnx(model, path):
    """ブラウザ用に書き出す。入力 input [B, NUM_PLANES, H, W] (H, W は可変) → policy [B, H*W], value [B]"""
    model = model.cpu().eval()
    x = torch.zeros(2, NUM_PLANES, 5, 5)
    x[:, P_ON_BOARD] = 1
    torch.onnx.export(
        model, (x,), str(path), input_names=['input'], output_names=['policy', 'value'],
        dynamic_axes={'input': {0: 'batch', 2: 'height', 3: 'width'},
                      'policy': {0: 'batch', 1: 'cells'}, 'value': {0: 'batch'}},
        opset_version=17, dynamo=False,
    )
