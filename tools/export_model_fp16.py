"""Variante fp16 (más rápida en GPUs que la admiten). Entradas y salida en fp32."""
import sys, numpy as np, torch, torch.nn.functional as F
from export_model import A, B, N_CONV, SRVGGDni, reference

class SRVGGDni16(SRVGGDni):
    def w(self, key, d):
        name = key.replace('.', '_')
        a = getattr(self, 'a_' + name); b = getattr(self, 'b_' + name)
        return b + (a - b) * d

    def forward(self, x, denoise):
        d = denoise.reshape(()).half()
        x = x.half()
        base = F.interpolate(x, scale_factor=4.0, mode='nearest')
        out = x
        for i in range(N_CONV):
            idx = i * 2
            out = F.conv2d(out, self.w(f'body.{idx}.weight', d), self.w(f'body.{idx}.bias', d), padding=1)
            if i < N_CONV - 1:
                out = F.prelu(out, self.w(f'body.{idx + 1}.weight', d))
        out = F.pixel_shuffle(out, 4) + base
        return out.float()

out_path = sys.argv[1]
m = SRVGGDni16().eval()
torch.onnx.export(m, (torch.rand(1, 3, 32, 40), torch.tensor([0.5])), out_path, opset_version=17, dynamo=False,
    do_constant_folding=False, input_names=['input', 'denoise'], output_names=['output'],
    dynamic_axes={'input': {2: 'h', 3: 'w'}, 'output': {2: 'H', 3: 'W'}})
import onnxruntime as ort
s = ort.InferenceSession(out_path)
for dv in (0.0, 0.7):
    x = torch.rand(1, 3, 40, 56)
    got = s.run(None, {'input': x.numpy(), 'denoise': np.array([dv], np.float32)})[0]
    ref = reference(x, dv).detach().numpy()
    print(f'denoise={dv}: max diff {np.abs(got-ref).max():.4f} mean {np.abs(got-ref).mean():.5f}')
