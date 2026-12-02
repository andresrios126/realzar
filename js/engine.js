// Motor de IA: Real-ESRGAN (realesr-general-x4v3) ejecutado con ONNX Runtime Web.
// Usa la GPU del dispositivo (WebGPU) si está disponible; si no, la CPU (WASM, lento).
import * as ort from '../lib/ort.webgpu.bundle.min.mjs';

ort.env.wasm.wasmPaths = new URL('../lib/', import.meta.url).href;
ort.env.wasm.numThreads = 1; // GitHub Pages no permite aislamiento cross-origin
ort.env.logLevel = 'error';

const MODEL_URL = new URL('../models/realesr-general-x4v3.onnx', import.meta.url).href;
export const AI_SCALE = 4;

// Imágenes pequeñas se procesan enteras; las grandes, por bloques ("tiles")
// con un margen solapado para que no se noten las uniones.
const WHOLE_MAX_PIXELS = 360 * 640;
const TILE = 256;
const PAD = 12;

let sessionPromise = null;
export let backend = null;

// ?cpu en la URL fuerza la CPU (útil para diagnosticar).
const FORCE_CPU = typeof location !== 'undefined' && new URLSearchParams(location.search).has('cpu');

export function hasWebGPU() {
  return !FORCE_CPU && typeof navigator !== 'undefined' && !!navigator.gpu;
}

export function loadModel(onStatus = () => {}) {
  if (!sessionPromise) {
    sessionPromise = (async () => {
      onStatus('Descargando modelo de IA…');
      const res = await fetch(MODEL_URL);
      if (!res.ok) throw new Error('No se pudo descargar el modelo (' + res.status + ')');
      const bytes = new Uint8Array(await res.arrayBuffer());
      const providers = hasWebGPU() ? ['webgpu', 'wasm'] : ['wasm'];
      for (const ep of providers) {
        try {
          onStatus(ep === 'webgpu' ? 'Preparando la GPU…' : 'Preparando la CPU…');
          const s = await ort.InferenceSession.create(bytes, {
            executionProviders: [ep],
            graphOptimizationLevel: 'all',
          });
          backend = ep;
          return s;
        } catch (e) {
          console.warn('No se pudo usar ' + ep, e);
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
