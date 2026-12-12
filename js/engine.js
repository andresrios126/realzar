// Motor de IA: Real-ESRGAN (realesr-general-x4v3) ejecutado con ONNX Runtime Web.
// Usa la GPU del dispositivo (WebGPU) si está disponible; si no, la CPU (WASM, lento).
import * as ort from '../lib/ort.webgpu.bundle.min.mjs';

ort.env.wasm.wasmPaths = new URL('../lib/', import.meta.url).href;
ort.env.wasm.numThreads = 1; // GitHub Pages no permite aislamiento cross-origin
ort.env.logLevel = 'error';

const MODEL_FP32 = new URL('../models/realesr-general-x4v3.onnx', import.meta.url).href;
// Media precisión: ~2× más rápida en GPUs que la admiten (las de Apple sí).
const MODEL_FP16 = new URL('../models/realesr-general-x4v3-fp16.onnx', import.meta.url).href;
export const AI_SCALE = 4;

// Imágenes pequeñas se procesan enteras; las grandes, por bloques ("tiles")
// con un margen solapado para que no se noten las uniones.
// Bloques grandes = menos pasadas y menos tiempo perdido entre ellas.
const WHOLE_MAX_PIXELS = 540 * 960;
const TILE = 384;
const PAD = 12;

let sessionPromise = null;
export let backend = null;
export let precision = null;

// ?cpu en la URL fuerza la CPU (útil para diagnosticar).
const FORCE_CPU = typeof location !== 'undefined' && new URLSearchParams(location.search).has('cpu');

export function hasWebGPU() {
  return !FORCE_CPU && typeof navigator !== 'undefined' && !!navigator.gpu;
}

/** Descarta la sesión actual (se vuelve a crear en el siguiente uso). */
export async function resetModel() {
  const p = sessionPromise;
  sessionPromise = null;
  try { (await p)?.release?.(); } catch { /* ya no sirve */ }
}

async function supportsF16() {
  try {
    const adapter = await navigator.gpu.requestAdapter();
    return !!adapter?.features.has('shader-f16');
  } catch { return false; }
}

// Entrada de prueba fija y medias esperadas (por canal y cuadrante) calculadas
// con el modelo original en fp32.
const SELF_TEST_EXPECTED = [0.4746, 0.5752, 0.5776, 0.4739, 0.5363, 0.4022, 0.4085, 0.5148, 0.4262, 0.494, 0.4874, 0.4342];
async function selfTest(session) {
  const n = 16, inp = new Float32Array(3 * n * n);
  for (let c = 0; c < 3; c++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++)
    inp[c * n * n + y * n + x] = ((x + y * 3 + c * 7) % 17) / 16;
  const out = await runModel(session, inp, n, n, 0.5);
  const N = n * 4, half = N / 2;
  let k = 0;
  for (let c = 0; c < 3; c++) for (let qy = 0; qy < 2; qy++) for (let qx = 0; qx < 2; qx++) {
    let sum = 0;
    for (let y = qy * half; y < (qy + 1) * half; y++) for (let x = qx * half; x < (qx + 1) * half; x++) sum += out[c * N * N + y * N + x];
    const mean = sum / (half * half);
    if (!Number.isFinite(mean) || Math.abs(mean - SELF_TEST_EXPECTED[k++]) > 0.01) return false;
  }
  return true;
}

const fetchModel = async (url) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error('No se pudo descargar el modelo (' + res.status + ')');
  return new Uint8Array(await res.arrayBuffer());
};

export function loadModel(onStatus = () => {}) {
  if (!sessionPromise) {
    sessionPromise = (async () => {
      const candidates = [];
      if (hasWebGPU()) {
        if (await supportsF16()) candidates.push({ ep: 'webgpu', url: MODEL_FP16, prec: 'fp16' });
        candidates.push({ ep: 'webgpu', url: MODEL_FP32, prec: 'fp32' });
      }
      candidates.push({ ep: 'wasm', url: MODEL_FP32, prec: 'fp32' });
      for (const c of candidates) {
        try {
          onStatus('Descargando modelo de IA…');
          const bytes = await fetchModel(c.url);
          onStatus(c.ep === 'webgpu' ? 'Preparando la GPU…' : 'Preparando la CPU…');
          const s = await ort.InferenceSession.create(bytes, {
            executionProviders: [c.ep],
            graphOptimizationLevel: 'all',
          });
          // Comprobación: algunas GPUs dan resultados erróneos (sobre todo en fp16).
          if (!(await selfTest(s))) throw new Error('resultado incorrecto en ' + c.prec);
          backend = c.ep;
          precision = c.prec;
          return s;
        } catch (e) {
          console.warn('No se pudo usar ' + c.ep + '/' + c.prec, e);
        }
      }
      throw new Error('Este navegador no puede ejecutar el modelo de IA.');
    })();
    sessionPromise.catch(() => { sessionPromise = null; });
  }
  return sessionPromise;
}

async function runModel(session, chw, w, h, denoise) {
  const feeds = {
    input: new ort.Tensor('float32', chw, [1, 3, h, w]),
    denoise: new ort.Tensor('float32', new Float32Array([denoise]), [1]),
  };
  const out = await session.run(feeds);
  const t = out.output;
  const data = await t.getData();
  t.dispose?.();
  return data; // Float32Array [1,3,4h,4w]
}

// Copia una región (con bordes replicados) del RGBA de entrada a un tensor CHW 0..1.
function extractTile(src, sw, sh, x0, y0, w, h) {
  const plane = w * h;
  const out = new Float32Array(plane * 3);
  const inv = 1 / 255;
  for (let y = 0; y < h; y++) {
    const sy = Math.min(sh - 1, Math.max(0, y0 + y));
    const row = sy * sw;
    for (let x = 0; x < w; x++) {
      const sx = Math.min(sw - 1, Math.max(0, x0 + x));
      const si = (row + sx) * 4;
      const di = y * w + x;
      out[di] = src[si] * inv;
      out[plane + di] = src[si + 1] * inv;
      out[2 * plane + di] = src[si + 2] * inv;
    }
  }
  return out;
}

// Escribe la parte útil del resultado (sin márgenes) en el RGBA de salida.
function writeTile(dst, dw, res, rw, rh, offX, offY, dx, dy, cw, ch) {
  const plane = rw * rh;
  for (let y = 0; y < ch; y++) {
    const ry = (offY + y) * rw + offX;
    let di = ((dy + y) * dw + dx) * 4;
    for (let x = 0; x < cw; x++) {
      const ri = ry + x;
      dst[di] = res[ri] * 255 + 0.5;
      dst[di + 1] = res[plane + ri] * 255 + 0.5;
      dst[di + 2] = res[2 * plane + ri] * 255 + 0.5;
      dst[di + 3] = 255;
      di += 4;
    }
  }
}

const yieldToUI = () => new Promise((r) => setTimeout(r, 0));

/**
 * Escala x4 con IA.
 * @param {ImageData} img imagen de entrada
 * @param {{denoise:number, signal?:AbortSignal, onProgress?:(f:number)=>void}} opts denoise 0..1
 * @returns {Promise<ImageData>} imagen 4 veces más grande
 */
export async function upscale4x(img, { denoise = 0.5, signal, onProgress } = {}) {
  const session = await loadModel();
  const { width: w, height: h, data: src } = img;
  const W = w * AI_SCALE, H = h * AI_SCALE;
  const out = new ImageData(W, H);
  const dst = out.data;

  if (w * h <= WHOLE_MAX_PIXELS) {
    const res = await runModel(session, extractTile(src, w, h, 0, 0, w, h), w, h, denoise);
    writeTile(dst, W, res, W, H, 0, 0, 0, 0, W, H);
    onProgress?.(1);
    return out;
  }

  const size = TILE + 2 * PAD;
  const RS = size * AI_SCALE;
  const total = Math.ceil(w / TILE) * Math.ceil(h / TILE);
  let done = 0;
  onProgress?.(0);
  for (let ty = 0; ty < h; ty += TILE) {
    for (let tx = 0; tx < w; tx += TILE) {
      if (signal?.aborted) throw new DOMException('Cancelado', 'AbortError');
      const cw = Math.min(TILE, w - tx), ch = Math.min(TILE, h - ty);
      const tile = extractTile(src, w, h, tx - PAD, ty - PAD, size, size);
      const res = await runModel(session, tile, size, size, denoise);
      writeTile(dst, W, res, RS, RS, PAD * AI_SCALE, PAD * AI_SCALE,
        tx * AI_SCALE, ty * AI_SCALE, cw * AI_SCALE, ch * AI_SCALE);
      onProgress?.(++done / total);
      await yieldToUI();
    }
  }
  return out;
}
