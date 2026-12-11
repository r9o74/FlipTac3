"""多人数用の学習済みチェックポイントをブラウザ用 ONNX に書き出し、PyTorch と出力が一致することを確かめる。
使い方: uv run python tools/export_onnx_mp.py runs/mp5_a/model_0100.pt ../models/mp_5x5.onnx 5
出力: policy [B, H*W], win [B, 5] (相対席の勝者ロジット), placement [B, 5]。占有の出力は書き出さない。"""
import sys

import numpy as np
import onnxruntime as ort
import torch

from fliptac.bots_mp import load_net
from fliptac.engine_mp import I_SIZE
from fliptac.features_mp import NUM_PLANES, encode_batch
from fliptac.model_mp import TorchEvaluatorMP, export_onnx
from fliptac.selfplay_mp import SelfPlayConfigMP, self_play

src, dst, size = sys.argv[1], sys.argv[2], int(sys.argv[3]) if len(sys.argv) > 3 else 5
net = load_net(src)
export_onnx(net, dst)

# 確認: 自己対戦の局面で PyTorch と ONNX の出力を比べる (第 3 引数は盤面サイズ、既定 5)
recs = self_play(TorchEvaluatorMP(net, 'cpu'), SelfPlayConfigMP(size=size, n_parallel=16, sims=8), 16,
                 np.random.default_rng(0))
states = np.concatenate([r.states for r in recs])
size = int(states[0, I_SIZE])
x = np.zeros((len(states), NUM_PLANES, size, size), dtype=np.float32)
encode_batch(states, x)
out = ort.InferenceSession(dst).run(None, {'input': x})
with torch.inference_mode():
    ref = net(torch.from_numpy(x))
diff = [float(np.abs(a - b.numpy()).max()) for a, b in zip(out, ref)]
assert max(diff) < 1e-3, diff
print(f'wrote {dst} (checked {len(states)} positions, max diff {max(diff):.2e})')
