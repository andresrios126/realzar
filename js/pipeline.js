// Cadena de procesado de un fotograma / imagen:
// fuente → (IA x4) → tamaño final → color y nitidez.
import { upscale4x, AI_SCALE } from './engine.js';
import { applyAdjust } from './filters.js';

// Safari en iPhone limita cada canvas a ~16,7 MP y TODOS juntos a ~384 MB.
// Con varios canvases del tamaño de la salida vivos a la vez, 8,3 MP (4K) es
// el máximo seguro.
export const MAX_CANVAS_PIXELS = 8_300_000;
const VIDEO_MAX_LONG = 3840, VIDEO_MAX_SHORT = 2160;
const VIDEO_AI_OUT_PIXELS = 1920 * 1080;

export const SCALES = {
  none: { label: 'Igual', factor: 1 },
  x2: { label: '×2', factor: 2 },
  x4: { label: '×4', factor: 4 },
  p1080: { label: '1080p', short: 1080 },
  p2160: { label: '4K', short: 2160 },
};

const even = (n) => Math.max(2, Math.round(n / 2) * 2);

/**
 * Calcula tamaños de salida y de entrada a la IA.
 * @param {'video'|'image'} kind
 */
export function makePlan(sw, sh, { scale = 'x2', ai = true, denoise = 0.5, adjust, speed = 'fast' } = {}, kind = 'image') {
  const sc = SCALES[scale] || SCALES.x2;
  let f = sc.factor ?? sc.short / Math.min(sw, sh);
  if (kind === 'video') {
    const long = Math.max(sw, sh), short = Math.min(sw, sh);
    f = Math.min(f, VIDEO_MAX_LONG / long, VIDEO_MAX_SHORT / short);
  }
  f = Math.min(f, Math.sqrt(MAX_CANVAS_PIXELS / (sw * sh)));
  let outW = Math.round(sw * f), outH = Math.round(sh * f);
  if (kind === 'video') { outW = even(outW); outH = even(outH); }
  const limited = sc.factor ? f < sc.factor - 0.01 : f < sc.short / Math.min(sw, sh) - 0.01;

  let aiW = 0, aiH = 0;
  if (ai) {
    // La IA siempre multiplica x4 y luego se ajusta al tamaño final. Cuanto más
    // pequeña es su entrada, más rápido (el coste crece con los píxeles):
    //  - fast: entrada ≈ salida/4 (sin reducir la original más de la mitad)
    //  - balanced: entrada ≈ salida/2 (el resultado se afina al reducirlo)
    //  - max: la imagen original completa
    const srcLong = Math.max(sw, sh), outLong = Math.max(outW, outH);
    let aiLong;
    if (speed === 'max') aiLong = srcLong;
    else if (speed === 'balanced') aiLong = Math.min(srcLong, Math.max(Math.ceil(outLong / 2), Math.ceil(srcLong / 2)));
    else aiLong = Math.min(srcLong, Math.max(Math.ceil(outLong / 4), Math.ceil(srcLong / 2)));
    let s = aiLong / srcLong;
    // En vídeo se procesan cientos de fotogramas seguidos: la salida de la IA se
    // limita a ~2 MP (1080p) para no agotar la memoria del iPhone. Si se pide
    // 4K, el resto del aumento se hace al redimensionar.
    const aiOutMax = kind === 'video' ? VIDEO_AI_OUT_PIXELS : MAX_CANVAS_PIXELS;
    s = Math.min(s, Math.sqrt(aiOutMax / (AI_SCALE * AI_SCALE * sw * sh)));
    aiW = Math.max(1, Math.round(sw * s));
    aiH = Math.max(1, Math.round(sh * s));
  }
  return { sw, sh, outW, outH, ai, aiW, aiH, denoise, adjust, limited };
}

export function freeCanvas(c) {
  if (c) { c.width = 0; c.height = 0; }
}

function canvas2d(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  if (!g) throw new Error('No hay memoria suficiente para esta resolución. Prueba con una más baja.');
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
  return [c, g];
}

/** Reutiliza canvases entre fotogramas para no agotar la memoria. */
export class FrameProcessor {
  constructor(plan) {
    this.plan = plan;
    [this.out, this.outCtx] = canvas2d(plan.outW, plan.outH);
    if (plan.ai) {
      [this.aiIn, this.aiInCtx] = canvas2d(plan.aiW, plan.aiH);
      [this.aiOut, this.aiOutCtx] = canvas2d(plan.aiW * AI_SCALE, plan.aiH * AI_SCALE);
    }
  }

  /** @returns {Promise<HTMLCanvasElement>} el canvas de salida (se reutiliza en la siguiente llamada) */
  async process(source, signal) {
    await this.base(source, signal);
    applyAdjust(this.out, this.plan.adjust);
    return this.out;
  }

  /** Libera la memoria de los canvases (Safari no lo hace solo a tiempo). */
  dispose() {
    for (const c of [this.out, this.aiIn, this.aiOut]) freeCanvas(c);
  }

  /** IA + cambio de tamaño, sin ajustes de color. */
  async base(source, signal, onProgress) {
    const p = this.plan;
    let src = source;
    if (p.ai) {
      this.aiInCtx.drawImage(source, 0, 0, p.aiW, p.aiH);
      const img = this.aiInCtx.getImageData(0, 0, p.aiW, p.aiH);
      const up = await upscale4x(img, { denoise: p.denoise, signal, onProgress });
      this.aiOutCtx.putImageData(up, 0, 0);
      src = this.aiOut;
    }
    this.outCtx.drawImage(src, 0, 0, p.outW, p.outH);
    return this.out;
  }
}
