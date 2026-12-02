// Procesado de vídeo: decodifica, mejora cada fotograma y vuelve a codificar
// en MP4 conservando el audio. Todo ocurre en el dispositivo (WebCodecs).
import {
  Input, BlobSource, ALL_FORMATS, Output, Mp4OutputFormat, BufferTarget,
  Conversion, VideoSample, VideoSampleSink, QUALITY_HIGH, QUALITY_VERY_HIGH,
} from '../lib/mediabunny.min.mjs';
import { makePlan, FrameProcessor, freeCanvas } from './pipeline.js';

export async function probeVideo(file) {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const track = await input.getPrimaryVideoTrack();
  if (!track) throw new Error('El archivo no contiene vídeo.');
  if (!(await track.canDecode())) throw new Error('Este navegador no puede decodificar el vídeo (' + (track.codec || 'códec desconocido') + ').');
  const duration = await input.computeDuration();
  let fps = 30;
  try {
    const st = await track.computePacketStats(120);
    if (st.averagePacketRate > 0) fps = st.averagePacketRate;
  } catch { /* se queda en 30 */ }
  return { file, input, track, width: track.displayWidth, height: track.displayHeight, duration, fps };
}

const withTimeout = (p, ms, msg) => {
  let id;
  return Promise.race([p, new Promise((_, rej) => { id = setTimeout(() => rej(new Error(msg)), ms); })])
    .finally(() => clearTimeout(id));
};

// Las lecturas van de una en una: varias a la vez pueden agotar los
// decodificadores de hardware del iPhone y quedarse bloqueadas.
let grabChain = Promise.resolve();

/** Devuelve un fotograma (canvas) del instante `time` en segundos, ya rotado. */
export function grabFrame(info, time) {
  const run = async () => {
    try {
      return await withTimeout(grabWithDecoder(info, time), 10000, 'El decodificador no respondió');
    } catch (e) {
      console.warn('Lectura con WebCodecs fallida, uso el reproductor de Safari:', e);
      return await withTimeout(grabWithElement(info.file, time), 15000,
        'No se pudo leer el fotograma. Cierra la app, vuelve a abrirla y prueba otro punto del vídeo.');
    }
  };
  const p = grabChain.then(run, run);
  grabChain = p.catch(() => {});
  return p;
}

/** Alternativa: el reproductor de vídeo nativo de Safari. */
async function grabWithElement(file, time) {
  const url = URL.createObjectURL(file);
  const v = document.createElement('video');
  v.muted = true; v.playsInline = true; v.preload = 'auto';
  v.setAttribute('playsinline', '');
  try {
    const once = (ev) => new Promise((res, rej) => {
      v.addEventListener(ev, res, { once: true });
      v.addEventListener('error', () => rej(new Error('El reproductor no pudo abrir el vídeo.')), { once: true });
    });
    const loaded = once('loadeddata');
    v.src = url;
    v.load();
    // iOS a veces no carga fotogramas hasta que el vídeo se "reproduce".
    try { await v.play(); v.pause(); } catch { /* sin permiso para reproducir: seguimos */ }
    if (v.readyState < 2) await loaded;
    const seeked = once('seeked');
    v.currentTime = Math.min(Math.max(0, time), Math.max(0, v.duration - 0.05));
    await seeked;
    const c = document.createElement('canvas');
    c.width = v.videoWidth; c.height = v.videoHeight;
    c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
    return c;
  } finally {
    v.removeAttribute('src'); v.load();
    URL.revokeObjectURL(url);
  }
}

async function grabWithDecoder(info, time) {
  const sink = new VideoSampleSink(info.track);
  const t0 = await info.track.getFirstTimestamp();
  const sample = await sink.getSample(t0 + Math.max(0, time));
  if (!sample) throw new Error('No se pudo leer el fotograma.');
  const c = document.createElement('canvas');
  c.width = sample.displayWidth; c.height = sample.displayHeight;
  sample.draw(c.getContext('2d'), 0, 0, c.width, c.height);
  sample.close();
  return c;
}

/**
 * Procesa el vídeo completo.
 * @param {object} settings {scale, ai, denoise, adjust, interpolate, start, end}
 * @param {(p:{progress:number, frames:number, fps:number, eta:number})=>void} onProgress
 */
export async function processVideo(file, settings, onProgress, signal) {
  const info = await probeVideo(file);
  const plan = makePlan(info.width, info.height, settings, 'video');
  const proc = new FrameProcessor(plan);
  const interpolate = !!settings.interpolate;
  const keepAudio = settings.keepAudio !== false;

  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: 'in-memory' }),
    target: new BufferTarget(),
  });

  // Para la interpolación guardamos el fotograma anterior ya procesado.
  let prev = null, prevCtx = null, prevTs = null;
  let mid = null, midCtx = null;
  if (interpolate) {
    prev = document.createElement('canvas'); prev.width = plan.outW; prev.height = plan.outH;
    prevCtx = prev.getContext('2d');
    mid = document.createElement('canvas'); mid.width = plan.outW; mid.height = plan.outH;
    midCtx = mid.getContext('2d');
  }

  const t0 = performance.now();
  let frames = 0;
  const start = settings.start || 0;
  const end = settings.end || info.duration;
  const total = Math.max(1, Math.round((end - start) * info.fps));

  const conversion = await Conversion.init({
    input: info.input,
    output,
    trim: settings.start || settings.end ? { start, end } : undefined,
    video: {
      allowTransformationMetadata: false, // rota los píxeles de verdad
      forceTranscode: true,
      processedWidth: plan.outW,
      processedHeight: plan.outH,
      codec: 'avc',
      quality: plan.outW * plan.outH > 2_100_000 ? QUALITY_HIGH : QUALITY_VERY_HIGH,
      keyFrameInterval: 2,
      process: async (sample) => {
        if (signal?.aborted) throw new DOMException('Cancelado', 'AbortError');
        const src = sample.toCanvasImageSource();
        const out = await proc.process(src, signal);
        const ts = sample.timestamp, dur = sample.duration || 1 / info.fps;
        frames++;
        const el = (performance.now() - t0) / 1000;
        const rate = frames / el;
        onProgress?.({ progress: Math.min(1, frames / total), frames, total, fps: rate, eta: Math.max(0, (total - frames) / rate) });

        if (!interpolate) return out;

        const res = [];
        if (prevTs !== null) {
          // Fotograma intermedio: fusión 50/50 del anterior y el actual.
          midCtx.globalAlpha = 1;
          midCtx.drawImage(prev, 0, 0);
          midCtx.globalAlpha = 0.5;
          midCtx.drawImage(out, 0, 0);
          midCtx.globalAlpha = 1;
          const mts = (prevTs + ts) / 2;
          res.push(new VideoSample(mid, { timestamp: mts, duration: ts - mts }));
        }
        const half = dur / 2;
        res.push(new VideoSample(out, { timestamp: ts, duration: half }));
        prevCtx.drawImage(out, 0, 0);
        prevTs = ts;
        return res;
      },
    },
    audio: keepAudio ? { codec: 'aac' } : { discard: true },
  });

  if (!conversion.isValid) {
    const r = conversion.discardedTracks.map((d) => d.track.type + ': ' + d.reason).join(', ');
    throw new Error('No se puede convertir este vídeo en este dispositivo (' + r + ').');
  }
  const lostAudio = keepAudio && conversion.discardedTracks.some((d) => d.track.type === 'audio');

  const abort = () => conversion.cancel();
  signal?.addEventListener('abort', abort, { once: true });
  try {
    await conversion.execute();
  } finally {
    signal?.removeEventListener('abort', abort);
    proc.dispose();
    freeCanvas(prev); freeCanvas(mid);
  }
  if (signal?.aborted) throw new DOMException('Cancelado', 'AbortError');

  const blob = new Blob([output.target.buffer], { type: 'video/mp4' });
  return { blob, plan, frames, lostAudio, keepAudio, seconds: (performance.now() - t0) / 1000 };
}
