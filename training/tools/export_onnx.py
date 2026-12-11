"""学習済みチェックポイントをブラウザ用 ONNX に書き出す。
使い方: uv run python tools/export_onnx.py runs/9x9_a/model_0060.pt ../models/lv4_9x9.onnx"""
import sys

import torch

from fliptac.model import Net, export_onnx

ckpt = torch.load(sys.argv[1], map_location='cpu', weights_only=False)
net = Net(**ckpt['net_config'])
net.load_state_dict(ckpt['model'])
export_onnx(net, sys.argv[2])
print('wrote', sys.argv[2])
