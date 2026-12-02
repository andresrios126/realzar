// Procesado de imágenes (JPG, PNG, HEIC del iPhone, WebP…).
import { makePlan, FrameProcessor, MAX_CANVAS_PIXELS, freeCanvas } from './pipeline.js';

export async function loadImage(file) {
  let bmp;
  try {
    bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    // Algunos formatos solo se pueden decodificar con <img>.
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      bmp = await createImageBitmap(img);
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  // Las fotos del iPhone (24–48 MP) no caben en un canvas de Safari: se reducen.
  const s = Math.min(1, Math.sqrt(MAX_CANVAS_PIXELS / (bmp.width * bmp.height)));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
  const g = c.getContext('2d');
  if (!g) throw new Error('La imagen es demasiado grande para este dispositivo.');
  g.imageSmoothingQuality = 'high';
  g.drawImage(bmp, 0, 0, c.width, c.height);
  c.reduced = s < 1 ? { w: bmp.width, h: bmp.height } : null;
  bmp.close?.();
  return c;
}

export async function processImage(srcCanvas, settings, signal) {
  const t0 = performance.now();
  const plan = makePlan(srcCanvas.width, srcCanvas.height, settings, 'image');
  const proc = new FrameProcessor(plan);
  const out = await proc.process(srcCanvas, signal);
  // (el que llama se queda con `out`; los demás canvases se liberan)
  freeCanvas(proc.aiIn); freeCanvas(proc.aiOut);
  return { canvas: out, plan, seconds: (performance.now() - t0) / 1000 };
}

export function canvasToBlob(canvas, type = 'image/jpeg', quality = 0.95) {
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('No se pudo exportar la imagen.'))), type, quality));
}
