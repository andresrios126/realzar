// Procesado de imágenes (JPG, PNG, HEIC del iPhone, WebP…).
import { makePlan, FrameProcessor } from './pipeline.js';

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
  const c = document.createElement('canvas');
  c.width = bmp.width; c.height = bmp.height;
  c.getContext('2d').drawImage(bmp, 0, 0);
  bmp.close?.();
  return c;
}

export async function processImage(srcCanvas, settings, signal) {
  const t0 = performance.now();
  const plan = makePlan(srcCanvas.width, srcCanvas.height, settings, 'image');
  const proc = new FrameProcessor(plan);
  const out = await proc.process(srcCanvas, signal);
  return { canvas: out, plan, seconds: (performance.now() - t0) / 1000 };
}

export function canvasToBlob(canvas, type = 'image/jpeg', quality = 0.95) {
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('No se pudo exportar la imagen.'))), type, quality));
}
