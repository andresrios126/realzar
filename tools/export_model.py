"""Exporta Real-ESRGAN general-x4v3 (SRVGGNetCompact) a ONNX con control de
denoise en tiempo de ejecucion: W = d*W_general + (1-d)*W_wdn (igual que el
'dni' de Real-ESRGAN). Pesos guardados en fp16 para reducir la descarga.

Uso: descarga realesr-general-x4v3.pth y realesr-general-wdn-x4v3.pth (release
v0.2.5.0 de Real-ESRGAN) en dl/ y ejecuta:
    python export_model.py ../models/realesr-general-x4v3.onnx
"""
import sys
import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

A = torch.load('dl/realesr-general-x4v3.pth', map_location='cpu')['params']
B = torch.load('dl/realesr-general-wdn-x4v3.pth', map_location='cpu')['params']
N_CONV = 34  # 0,2,...,66


class SRVGGDni(nn.Module):
    def __init__(self):
        super().__init__()
        for k in A:
            name = k.replace('.', '_')
            self.register_buffer('a_' + name, A[k].half())
            self.register_buffer('b_' + name, B[k].half())

    def w(self, key, d):
        name = key.replace('.', '_')
        a = getattr(self, 'a_' + name).float()
        b = getattr(self, 'b_' + name).float()
        return b + (a - b) * d

    def forward(self, x, denoise):
        d = denoise.reshape(())
        base = F.interpolate(x, scale_factor=4.0, mode='nearest')
        out = x
        for i in range(N_CONV):
            idx = i * 2
            out = F.conv2d(out, self.w(f'body.{idx}.weight', d), self.w(f'body.{idx}.bias', d), padding=1)
            if i < N_CONV - 1:
                slope = self.w(f'body.{idx + 1}.weight', d)
                out = F.prelu(out, slope)
        out = F.pixel_shuffle(out, 4)
        return out + base


def reference(x, d):
    """Implementacion directa en fp32 para validar."""
    sd = {k: d * A[k] + (1 - d) * B[k] for k in A}
    out = x
    for i in range(N_CONV):
        idx = i * 2
        out = F.conv2d(out, sd[f'body.{idx}.weight'], sd[f'body.{idx}.bias'], padding=1)
        if i < N_CONV - 1:
            out = F.prelu(out, sd[f'body.{idx + 1}.weight'])
    return F.pixel_shuffle(out, 4) + F.interpolate(x, scale_factor=4.0, mode='nearest')


if __name__ == '__main__':
    out_path = sys.argv[1]
    m = SRVGGDni().eval()
    x = torch.rand(1, 3, 32, 40)
    d = torch.tensor([0.5])
    torch.onnx.export(
        m, (x, d), out_path, opset_version=17, dynamo=False, do_constant_folding=False,
        input_names=['input', 'denoise'], output_names=['output'],
        dynamic_axes={'input': {2: 'h', 3: 'w'}, 'output': {2: 'H', 3: 'W'}},
    )
    import onnxruntime as ort
    s = ort.InferenceSession(out_path)
    for dv in (0.0, 0.5, 1.0):
        x = torch.rand(1, 3, 48, 64)
        got = s.run(None, {'input': x.numpy(), 'denoise': np.array([dv], np.float32)})[0]
        ref = reference(x, dv).detach().numpy()
        print(f'denoise={dv}: max abs diff {np.abs(got - ref).max():.5f}, shape {got.shape}')
