import { hasWebGPU, loadModel, backend, resetModel } from './engine.js';
import { getJob, putJob, getBlob, putBlob, deleteBlob, clearJob, persist } from './store.js';
import { applyAdjust, DEFAULT_ADJUST } from './filters.js';
import { makePlan, FrameProcessor, SCALES, freeCanvas } from './pipeline.js';
import { loadImage, canvasToBlob } from './image.js';
import { probeVideo, grabFrame, processVideo, mergeSegments } from './video.js';

const $ = (id) => document.getElementById(id);

// ---------- Estado ----------
const ADJ_DEFS = [
  { key: 'bright', label: 'Brillo' },
  { key: 'contrast', label: 'Contraste' },
  { key: 'sat', label: 'Saturación' },
  { key: 'warm', label: 'Calidez' },
  { key: 'sharp', label: 'Nitidez', min: 0 },
];
const SCALE_KEYS = { video: ['none', 'x2', 'x4', 'p1080', 'p2160'], image: ['none', 'x2', 'x4'] };

const state = {
  mode: 'video',
  file: null,
  info: null,        // datos del vídeo
  src: null,         // canvas con la imagen o el fotograma de vista previa
  time: 0,
  settings: { scale: 'x2', ai: true, denoise: 0.5, adjust: { ...DEFAULT_ADJUST }, interpolate: false, keepAudio: true, speed: 'fast' },
  baseKey: '', base: null, proc: null, perFrame: 0,
  busy: false,
  resultUrl: null,
};

try {
  const saved = JSON.parse(localStorage.getItem('realzar.settings') || 'null');
  if (saved) Object.assign(state.settings, saved, { adjust: { ...DEFAULT_ADJUST, ...saved.adjust } });
} catch { /* sin almacenamiento */ }
const saveSettings = () => { try { localStorage.setItem('realzar.settings', JSON.stringify(state.settings)); } catch { /* */ } };

// ---------- Utilidades ----------
const fmtTime = (s) => {
  if (!isFinite(s)) return '–';
  s = Math.round(s);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? `${h} h ${m} min` : m ? `${m}:${String(r).padStart(2, '0')} min` : `${r} s`;
};
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const showError = (e) => {
  if (e) console.error(e);
  const el = $('error');
  el.textContent = e ? (e.message || String(e)) : '';
  el.hidden = !e;
};

// ---------- Indicador GPU ----------
const badge = $('badge');
function setBadge() {
  const b = backend || (hasWebGPU() ? 'webgpu' : 'wasm');
  badge.textContent = b === 'webgpu' ? 'GPU ✓' : 'Sin GPU · lento';
  badge.className = 'badge ' + (b === 'webgpu' ? 'gpu' : 'cpu');
}
setBadge();

// ---------- Modo (vídeo / imagen) ----------
function setMode(mode) {
  state.mode = mode;
  for (const b of $('modeTabs').querySelectorAll('button')) b.setAttribute('aria-selected', String(b.dataset.mode === mode));
  $('file').accept = mode === 'video' ? 'video/*' : 'image/*';
  $('pickLabel').textContent = mode === 'video' ? 'Elegir vídeo' : 'Elegir imagen';
  $('runBtn').textContent = runLabel();
  $('testBtn').hidden = mode !== 'video';
  $('fpsCard').hidden = mode !== 'video';
  $('audioCard').hidden = mode !== 'video';
  $('timeRow').hidden = mode !== 'video';
  if (!SCALE_KEYS[mode].includes(state.settings.scale)) state.settings.scale = 'x2';
  resetFile();
}
$('modeTabs').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b && !state.busy) setMode(b.dataset.mode);
});

function freePreview() {
  state.proc?.dispose();
  state.proc = null; state.base = null; state.baseKey = '';
  freeCanvas(afterCv);
}

function resetFile() {
  freePreview(); freeCanvas(state.src);
  state.file = null; state.info = null; state.src = null; state.base = null; state.baseKey = '';
  $('file').value = '';
  $('pick').hidden = false;
  $('editor').hidden = true;
  $('result').hidden = true;
  showError(null);
}
$('changeFile').onclick = () => $('file').click();

// ---------- Cargar archivo ----------
$('file').addEventListener('change', async () => {
  const f = $('file').files[0];
  if (!f) return;
  showError(null);
  state.file = f;
  state.base = null; state.baseKey = '';
  $('pick').hidden = true;
  $('editor').hidden = false;
  $('result').hidden = true;
  $('fileName').textContent = f.name;
  $('fileMeta').textContent = 'Leyendo…';
  setPreviewBusy('Leyendo archivo…');
  try {
    if (state.mode === 'video') {
      state.info = await probeVideo(f);
      const { width, height, duration, fps } = state.info;
      $('fileMeta').textContent = `${width}×${height} · ${clock(duration)} · ${Math.round(fps)} fps`;
      state.time = Math.min(duration * 0.1, 3);
      $('timeRange').value = String(Math.round((state.time / duration) * 1000));
      $('timeLabel').textContent = clock(state.time);
      freePreview(); freeCanvas(state.src);
      state.src = await grabFrame(state.info, state.time);
    } else {
      freePreview(); freeCanvas(state.src);
      state.src = await loadImage(f);
      const r = state.src.reduced;
      $('fileMeta').textContent = `${r ? `${r.w}×${r.h} → ${state.src.width}×${state.src.height}` : `${state.src.width}×${state.src.height}`} · ${f.size > 1e6 ? (f.size / 1e6).toFixed(1) + ' MB' : Math.ceil(f.size / 1e3) + ' KB'}`;
    }
    drawBefore();
    renderScaleChips();
    requestPreview();
  } catch (e) {
    setPreviewBusy(null);
    showError(e);
  }
});

$('timeRange').addEventListener('input', () => {
  if (!state.info) return;
  $('timeLabel').textContent = clock((+$('timeRange').value / 1000) * state.info.duration);
});
$('timeRange').addEventListener('change', async () => {
  if (!state.info) return;
  state.time = Math.min((+$('timeRange').value / 1000) * state.info.duration, Math.max(0, state.info.duration - 0.05));
  const token = ++grabToken;
  showError(null);
  previewAbort?.abort(); // detiene la vista previa con IA en curso
  try {
    while (previewRunning) await new Promise((r) => setTimeout(r, 50));
    if (token !== grabToken) return;
    setPreviewBusy('Leyendo fotograma…');
    const c = await grabFrame(state.info, state.time);
    if (token !== grabToken) { freeCanvas(c); return; } // ya se pidió otro
    freePreview(); freeCanvas(state.src);
    state.src = c;
    drawBefore();
    requestPreview();
  } catch (e) {
    if (token === grabToken) { setPreviewBusy(null); showError(e); }
  }
});
let grabToken = 0;

// ---------- Comparador antes / después ----------
const beforeCv = $('beforeCv'), afterCv = $('afterCv');
function drawBefore() {
  const s = Math.min(1, Math.sqrt(2_100_000 / (state.src.width * state.src.height)));
  beforeCv.width = Math.round(state.src.width * s); beforeCv.height = Math.round(state.src.height * s);
  beforeCv.getContext('2d').drawImage(state.src, 0, 0, beforeCv.width, beforeCv.height);
}
function setSplit(pct) {
  pct = Math.max(0, Math.min(100, pct));
  afterCv.style.clipPath = `inset(0 0 0 ${pct}%)`;
  $('divider').style.left = pct + '%';
}
{
  const div = $('divider');
  let dragging = false;
  const move = (e) => {
    if (!dragging) return;
    const r = $('compareInner').getBoundingClientRect();
    setSplit(((e.clientX - r.left) / r.width) * 100);
    e.preventDefault();
  };
  div.addEventListener('pointerdown', (e) => { dragging = true; div.setPointerCapture(e.pointerId); e.preventDefault(); });
  div.addEventListener('pointermove', move);
  div.addEventListener('pointerup', () => { dragging = false; });
  div.addEventListener('pointercancel', () => { dragging = false; });
  // Tocar la imagen también mueve la línea.
  $('compareInner').addEventListener('click', (e) => {
    if (e.target.closest('.divider')) return;
    const r = $('compareInner').getBoundingClientRect();
    setSplit(((e.clientX - r.left) / r.width) * 100);
  });
}
let zoom = 1;
$('zoomBtn').onclick = () => {
  zoom = zoom === 1 ? 2 : zoom === 2 ? 4 : 1;
  $('compareInner').style.width = zoom * 100 + '%';
  $('zoomBtn').textContent = `Zoom ${zoom}×`;
};

// ---------- Controles ----------
function renderScaleChips() {
  const box = $('scaleChips');
  box.innerHTML = '';
  for (const k of SCALE_KEYS[state.mode]) {
    const b = document.createElement('button');
    b.textContent = SCALES[k].label;
    b.setAttribute('aria-pressed', String(state.settings.scale === k));
    b.onclick = () => { state.settings.scale = k; saveSettings(); renderScaleChips(); requestPreview(); };
    box.appendChild(b);
  }
  updateOutSize();
}

function currentPlan() {
  if (!state.src) return null;
  return makePlan(state.src.width, state.src.height, state.settings, state.mode);
}

function updateOutSize() {
  const p = currentPlan();
  if (!p) return;
  let t = `Resultado: ${p.outW}×${p.outH}`;
  if (p.limited) t += ' (máximo posible en este dispositivo)';
  $('outSize').textContent = t;
}

$('aiToggle').checked = state.settings.ai;
$('aiToggle').onchange = () => {
  state.settings.ai = $('aiToggle').checked;
  $('denoiseRow').hidden = !state.settings.ai;
  $('speedRow').hidden = !state.settings.ai;
  saveSettings(); requestPreview();
};
$('denoiseRow').hidden = !state.settings.ai;
$('speedRow').hidden = !state.settings.ai;
const SPEEDS = {
  fast: ['Rápida', 'La más rápida. Muy buena para la mayoría de vídeos y fotos.'],
  balanced: ['Equilibrada', 'Algo más de detalle; tarda unas 2–4 veces más.'],
  max: ['Máxima', 'Todo el detalle posible; la más lenta.'],
};
function renderSpeedChips() {
  const box = $('speedChips');
  box.innerHTML = '';
  for (const [k, [label]] of Object.entries(SPEEDS)) {
    const b = document.createElement('button');
    b.textContent = label;
    b.setAttribute('aria-pressed', String(state.settings.speed === k));
    b.onclick = () => { state.settings.speed = k; saveSettings(); renderSpeedChips(); requestPreview(); };
    box.appendChild(b);
  }
  $('speedHint').textContent = (SPEEDS[state.settings.speed] || SPEEDS.fast)[1];
}
if (!SPEEDS[state.settings.speed]) state.settings.speed = 'fast';
renderSpeedChips();
$('denoise').value = String(Math.round(state.settings.denoise * 100));
const showDenoise = () => { $('denoiseVal').textContent = $('denoise').value + '%'; };
showDenoise();
$('denoise').oninput = showDenoise;
$('denoise').onchange = () => { state.settings.denoise = +$('denoise').value / 100; saveSettings(); requestPreview(); };

const adjBox = $('adjSliders');
for (const d of ADJ_DEFS) {
  const lab = document.createElement('label');
  lab.className = 'slider';
  lab.innerHTML = `<span>${d.label} <b></b></span><input type="range" min="${d.min ?? -100}" max="100" step="1">`;
  const input = lab.querySelector('input'), val = lab.querySelector('b');
  const show = () => { const v = +input.value; val.textContent = (v > 0 && d.min === undefined ? '+' : '') + v; };
  input.value = String(Math.round((state.settings.adjust[d.key] || 0) * 100));
  show();
  input.addEventListener('input', () => {
    show();
    state.settings.adjust[d.key] = +input.value / 100;
    scheduleAdjust();
  });
  input.addEventListener('change', saveSettings);
  input.dataset.key = d.key;
  adjBox.appendChild(lab);
}
$('resetAdj').onclick = () => {
  state.settings.adjust = { ...DEFAULT_ADJUST };
  for (const i of adjBox.querySelectorAll('input')) { i.value = '0'; i.dispatchEvent(new Event('input')); }
  saveSettings();
};

$('fpsToggle').checked = state.settings.interpolate;
$('fpsToggle').onchange = () => { state.settings.interpolate = $('fpsToggle').checked; saveSettings(); updateEstimate(); };

$('audioToggle').checked = state.settings.keepAudio !== false;
$('audioToggle').onchange = () => { state.settings.keepAudio = $('audioToggle').checked; saveSettings(); };

// ---------- Vista previa ----------
function runLabel() {
  return state.mode === 'video' ? 'Mejorar vídeo' : 'Guardar imagen mejorada';
}

function setPreviewBusy(text, frac) {
  $('previewBusy').hidden = !text;
  const hasFrac = typeof frac === 'number';
  $('previewBar').hidden = !hasFrac;
  if (hasFrac) $('previewBar').firstElementChild.style.width = (frac * 100).toFixed(1) + '%';
  if (text) $('previewBusyText').textContent = text;
  // El botón también muestra el estado (la vista previa puede quedar fuera de pantalla).
  const btn = $('runBtn');
  btn.disabled = !!text;
  btn.textContent = text ? (hasFrac ? `Procesando… ${Math.round(frac * 100)}%` : 'Procesando…') : runLabel();
  if (state.mode === 'video') $('testBtn').disabled = !!text;
}

/** Devuelve un callback de progreso que muestra % y tiempo restante. */
function progressReporter(label) {
  const t0 = performance.now();
  return (f) => {
    const el = (performance.now() - t0) / 1000;
    let txt = `${label} ${Math.round(f * 100)}%`;
    if (f > 0.04 && f < 1 && el > 1.5) txt += ` · quedan ${fmtTime((el / f) * (1 - f))}`;
    setPreviewBusy(txt, f);
  };
}

let previewRunning = false, previewDirty = false, previewAbort = null;
function requestPreview() {
  updateOutSize();
  previewDirty = true;
  if (!previewRunning) runPreview();
}

async function runPreview() {
  previewRunning = true;
  try {
    while (previewDirty && state.src) {
      previewDirty = false;
      const plan = currentPlan();
      const key = [plan.outW, plan.outH, plan.ai, plan.aiW, plan.denoise, state.time, state.file?.name].join('|');
      if (key !== state.baseKey) {
        if (plan.ai) {
          setPreviewBusy('Preparando IA…');
          await loadModel((s) => setPreviewBusy(s));
          setBadge();
        }
        setPreviewBusy(plan.ai ? 'Mejorando con IA…' : 'Generando vista previa…');
        freePreview();
        const proc = new FrameProcessor(plan);
        state.proc = proc;
        // Primera ejecución en GPU incluye compilación: se mide la segunda si es rápida.
        const t0 = performance.now();
        previewAbort = new AbortController();
        await proc.base(state.src, previewAbort.signal, plan.ai ? progressReporter('Mejorando con IA…') : undefined);
        state.perFrame = (performance.now() - t0) / 1000;
        if (plan.ai && state.mode === 'video' && state.perFrame < 8) {
          const t1 = performance.now();
          await proc.base(state.src, previewAbort.signal, progressReporter('Midiendo velocidad…'));
          state.perFrame = (performance.now() - t1) / 1000;
        }
        state.base = proc.out;
        state.baseKey = key;
        if (state.mode === 'image' && performance.now() - t0 > 8000) notifyDone('Imagen lista ✨', 'Tu imagen ya está mejorada.');
      }
      paintAfter();
      updateEstimate();
    }
  } catch (e) {
    if (e.name !== 'AbortError') showError(e);
  } finally {
    setPreviewBusy(null);
    previewRunning = false;
    previewAbort = null;
  }
}

function paintAfter() {
  if (!state.base) return;
  afterCv.width = state.base.width; afterCv.height = state.base.height;
  afterCv.getContext('2d').drawImage(state.base, 0, 0);
  applyAdjust(afterCv, state.settings.adjust);
  $('previewInfo').textContent = `${afterCv.width}×${afterCv.height}`;
}

let adjRaf = 0;
function scheduleAdjust() {
  if (adjRaf) return;
  adjRaf = requestAnimationFrame(() => { adjRaf = 0; paintAfter(); });
}

function updateEstimate() {
  const el = $('estimate');
  if (state.mode !== 'video' || !state.info || !state.perFrame) { el.textContent = ''; return; }
  const frames = state.info.duration * state.info.fps;
  // Codificar y decodificar añade algo de tiempo por fotograma.
  const per = state.perFrame + 0.02 + (state.settings.interpolate ? 0.01 : 0);
  el.textContent = `≈ ${state.perFrame.toFixed(2)} s por fotograma · tiempo estimado del vídeo completo: ${fmtTime(frames * per)}`;
}

// ---------- Procesar ----------
let abortCtl = null, wakeLock = null;
async function keepAwake(on) {
  try {
    if (on && 'wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen');
    else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch { /* no disponible */ }
}
document.addEventListener('visibilitychange', () => { if (state.busy && document.visibilityState === 'visible') keepAwake(true); });

function setBusy(on, title) {
  state.busy = on;
  $('editor').hidden = on;
  $('progress').hidden = !on;
  if (title) $('progTitle').textContent = title;
  $('progBar').style.width = '0%';
  $('progText').textContent = '';
  keepAwake(on);
}

$('cancelBtn').onclick = () => abortCtl?.abort();
$('testBtn').onclick = () => runVideo(true);
$('runBtn').onclick = () => (state.mode === 'video' ? startVideoJob() : runImage());

async function runVideo(test) {
  if (!state.file) return;
  showError(null);
  prepareAlerts();
  abortCtl = new AbortController();
  freePreview();
  setBusy(true, test ? 'Probando 3 segundos…' : 'Mejorando vídeo…');
  try {
    if (state.settings.ai) await loadModel((s) => { $('progText').textContent = s; });
    const opts = { ...state.settings };
    if (test) { opts.start = state.time; opts.end = Math.min(state.info.duration, state.time + 3); }
    const r = await processVideo(state.file, opts, (p) => {
      $('progBar').style.width = (p.progress * 100).toFixed(1) + '%';
      $('progText').textContent = `${Math.round(p.progress * 100)}% · fotograma ${p.frames}/${p.total} · ${p.fps.toFixed(2)} fps · quedan ${fmtTime(p.eta)}`;
    }, abortCtl.signal);
    showResult(r.blob, 'video', `${r.plan.outW}×${r.plan.outH} · ${(r.blob.size / 1e6).toFixed(1)} MB · ${fmtTime(r.seconds)}`
      + (!r.keepAudio ? ' · sin audio' : r.lostAudio ? ' · sin audio (no compatible)' : ''));
  } catch (e) {
    if (e.name !== 'AbortError') showError(e);
    $('editor').hidden = false;
  } finally {
    setBusy(false);
    $('editor').hidden = !$('result').hidden;
    requestPreview();
  }
}

// ---------- Vídeo por tramos (continúa al volver a la app) ----------
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const whenVisible = () => (document.visibilityState === 'visible' ? Promise.resolve() : new Promise((r) => {
  const f = () => { if (document.visibilityState === 'visible') { document.removeEventListener('visibilitychange', f); r(); } };
  document.addEventListener('visibilitychange', f);
}));
let jobRunning = false;

async function startVideoJob() {
  if (!state.file || !state.info) return;
  showError(null);
  prepareAlerts();
  const info = state.info;
  // Tramos de ~40 s de trabajo: si iOS cierra la app, como mucho se repite uno.
  const per = (state.settings.ai ? Math.max(0.01, state.perFrame || 0.5) : 0.01) + 0.02;
  const segFrames = Math.min(900, Math.max(30, Math.round(40 / per)));
  let segDur = Math.min(info.duration, Math.max(1, segFrames / info.fps));
  const forced = +new URLSearchParams(location.search).get('seg'); // diagnóstico
  if (forced > 0) segDur = Math.min(info.duration, forced);
  const job = {
    id: Date.now().toString(36), name: state.file.name, settings: JSON.parse(JSON.stringify(state.settings)),
    duration: info.duration, fps: info.fps, segDur, nSeg: Math.max(1, Math.ceil(info.duration / segDur - 1e-6)),
    done: 0, status: 'running', started: Date.now(),
  };
  setBusy(true, 'Preparando…');
  $('progText').textContent = 'Guardando una copia en el teléfono para poder continuar si sales de la app…';
  try {
    await clearJob();
    await persist();
    await putBlob(job.id + ':src', state.file);
    await putJob(job);
  } catch (e) {
    console.warn('Sin espacio para guardar el progreso', e);
    $('progText').textContent = 'No hay espacio para guardar el progreso: no salgas de la app hasta que termine.';
    await wait(3000);
    setBusy(false);
    return runVideo(false);
  }
  runJob(job, state.file);
}

/** Límites del tramo i. Con "Más fluidez" cada tramo empieza un fotograma
 * antes, para poder crear el fotograma intermedio de la unión. */
function segRange(job, i) {
  const realStart = i * job.segDur;
  const end = Math.min(job.duration, (i + 1) * job.segDur);
  if (!job.settings.interpolate || i === 0) return { start: realStart, end, emitFrom: 0 };
  const start = Math.max(0, realStart - 1.5 / job.fps);
  return { start, end, emitFrom: realStart - 0.5 / job.fps - start };
}

function showJobProgress(job, i, segFrac, t0, startDone) {
  const frac = Math.min(1, (i + segFrac) / job.nSeg);
  const doneNow = i - startDone + segFrac;
  const el = (performance.now() - t0) / 1000;
  const eta = doneNow > 0.02 ? (el / doneNow) * (job.nSeg - i - segFrac) : NaN;
  $('progBar').style.width = (frac * 100).toFixed(1) + '%';
  $('progText').textContent = `${Math.round(frac * 100)}% · parte ${i + 1} de ${job.nSeg}` + (isFinite(eta) ? ` · quedan ${fmtTime(eta)}` : '');
}

async function runJob(job, file) {
  if (jobRunning) return;
  jobRunning = true;
  showError(null);
  abortCtl = new AbortController();
  const signal = abortCtl.signal;
  freePreview();
  setBusy(true, job.done ? 'Continuando donde lo dejaste…' : 'Mejorando vídeo…');
  currentJob = job;
  job.running = true;
  job.bg = document.visibilityState === 'hidden';
  await putJob(job).catch(() => {});
  $('progHint').textContent = 'Si sales de la app se pausa, y al volver continúa sola donde se quedó.';
  try {
    if (job.settings.ai) await loadModel((s) => { $('progText').textContent = s; });
    const t0 = performance.now(), startDone = job.done;
    while (job.done < job.nSeg) {
      const i = job.done;
      const { start, end, emitFrom } = segRange(job, i);
      for (let tries = 1; ; tries++) {
        try {
          await whenVisible();
          const r = await processVideo(file, { ...job.settings, start, end, emitFrom, keepAudio: false },
            (p) => showJobProgress(job, i, p.progress, t0, startDone), signal);
          await putBlob(`${job.id}:seg${i}`, r.blob);
          job.size = [r.plan.outW, r.plan.outH];
          break;
        } catch (e) {
          if (signal.aborted) throw e;
          console.warn(`Parte ${i + 1} falló (intento ${tries})`, e);
          if (tries >= 3) throw e;
          // Lo normal: iOS pausó la app y se perdió la GPU. Se rehace esta parte.
          $('progText').textContent = 'Reanudando…';
          await whenVisible();
          await wait(800);
          await resetModel();
          if (job.settings.ai) await loadModel();
        }
      }
      job.done++;
      await putJob(job);
    }

    $('progTitle').textContent = 'Uniendo el vídeo…';
    const segs = [], starts = [];
    for (let i = 0; i < job.nSeg; i++) { segs.push(await getBlob(`${job.id}:seg${i}`)); starts.push(segRange(job, i).start); }
    const keepAudio = job.settings.keepAudio !== false;
    const m = await mergeSegments(segs, starts, file, keepAudio, (f) => { $('progBar').style.width = (f * 100).toFixed(1) + '%'; });
    job.status = 'done';
    job.running = false;
    job.info = `${job.size[0]}×${job.size[1]} · ${(m.blob.size / 1e6).toFixed(1)} MB · ${fmtTime((Date.now() - job.started) / 1000)}`
      + (!keepAudio ? ' · sin audio' : m.hasAudio ? '' : ' · sin audio (no compatible)');
    try {
      await putBlob(job.id + ':result', m.blob);
      for (let i = 0; i < job.nSeg; i++) await deleteBlob(`${job.id}:seg${i}`);
      await deleteBlob(job.id + ':src');
      await putJob(job);
    } catch (e) { console.warn('No se pudo guardar el resultado', e); }
    showResult(m.blob, 'video', job.info, job.name, true);
    notifyDone('Vídeo listo ✨', `«${job.name}» ya está mejorado.`);
  } catch (e) {
    if (signal.aborted) await clearJob();
    else showError(new Error('Se detuvo: ' + (e.message || e) + '. Tu progreso está guardado: cierra la app y vuelve a abrirla para continuar.'));
  } finally {
    jobRunning = false;
    if (currentJob === job) {
      currentJob = null;
      if (job.status !== 'done' && !signal.aborted) { job.running = false; putJob(job).catch(() => {}); }
    }
    $('progHint').textContent = 'Mantén la app abierta y la pantalla encendida hasta que termine.';
    setBusy(false);
    if (!$('result').hidden || !state.src) $('editor').hidden = true;
    if ($('result').hidden && !state.src) $('pick').hidden = false;
    if (state.src) requestPreview();
  }
}

// Al abrir la app: continuar un vídeo a medias o mostrar uno ya terminado.
async function resumePending() {
  // ?reset en la URL: borra cualquier trabajo pendiente (salida de emergencia).
  if (new URLSearchParams(location.search).has('reset')) {
    await clearJob();
    try { localStorage.removeItem('realzar.settings'); } catch { /* */ }
    history.replaceState(null, '', location.pathname);
    return;
  }
  const job = await getJob();
  if (!job) return;
  if (job.status === 'done') {
    const b = await getBlob(job.id + ':result').catch(() => null);
    if (b) showResult(b, 'video', job.info, job.name, true);
    else await clearJob();
    return;
  }
  const file = await getBlob(job.id + ':src').catch(() => null);
  if (!file) { await clearJob(); return; }
  // Si la app se cerró estando abierta (no porque salieras), lo más probable es
  // que se quedara sin memoria: NO se reanuda sola, para no entrar en un bucle.
  // (Trabajos de versiones anteriores no tienen estos datos: se tratan igual.)
  const crashed = job.running !== false && !job.bg;
  if (crashed) {
    const pct = Math.round((job.done / job.nSeg) * 100);
    $('resumeText').textContent = `«${job.name}» se quedó al ${pct}%. La app se cerró mientras lo procesaba, `
      + 'probablemente por falta de memoria. Puedes intentar continuar o descartarlo y probar con una resolución menor '
      + '(p. ej. 1080p) o sin «Más fluidez».';
    $('resumeCard').hidden = false;
    $('pick').hidden = true;
    $('resumeJobBtn').onclick = () => { $('resumeCard').hidden = true; prepareAlerts(); runJob(job, file); };
    $('discardJobBtn').onclick = async () => { await clearJob(); $('resumeCard').hidden = true; resetFile(); };
    return;
  }
  $('pick').hidden = true;
  runJob(job, file);
}

// Saber si una interrupción fue por salir de la app (normal) o por un cierre.
let currentJob = null;
document.addEventListener('visibilitychange', () => {
  if (!currentJob) return;
  currentJob.bg = document.visibilityState === 'hidden';
  putJob(currentJob).catch(() => {});
});

// ---------- Avisos al terminar ----------
let audioCtx = null;
function prepareAlerts() {
  // Se llama al pulsar un botón: iOS solo permite sonido y permisos tras un toque.
  try { audioCtx ||= new (window.AudioContext || window.webkitAudioContext)(); audioCtx.resume(); } catch { /* sin sonido */ }
  try { if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission(); } catch { /* */ }
}
document.addEventListener('pointerdown', () => {
  try { audioCtx ||= new (window.AudioContext || window.webkitAudioContext)(); audioCtx.resume(); } catch { /* */ }
}, { once: true });

function chime() {
  if (!audioCtx) return;
  const t = audioCtx.currentTime;
  [[880, 0], [1320, 0.16]].forEach(([f, d]) => {
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.frequency.value = f; o.type = 'sine';
    g.gain.setValueAtTime(0.0001, t + d);
    g.gain.exponentialRampToValueAtTime(0.25, t + d + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + d + 0.45);
    o.connect(g).connect(audioCtx.destination);
    o.start(t + d); o.stop(t + d + 0.5);
  });
}

function clearBadge() { try { navigator.clearAppBadge?.(); } catch { /* */ } }

async function notifyDone(title, body) {
  chime();
  try { await navigator.setAppBadge?.(1); } catch { /* */ }
  try {
    if ('Notification' in window && Notification.permission === 'granted') {
      const reg = await navigator.serviceWorker?.getRegistration();
      if (reg) await reg.showNotification(title, { body, icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', tag: 'realzar' });
      else new Notification(title, { body, icon: 'icons/icon-192.png' });
    }
  } catch (e) { console.warn('Sin notificación', e); }
}

async function runImage() {
  if (!state.src) return;
  showError(null);
  // Espera a que la vista previa (que ya es la imagen final) esté al día.
  requestPreview();
  while (previewRunning) await new Promise((r) => setTimeout(r, 100));
  if (!state.base) return;
  const isPng = /png$/i.test(state.file.type);
  const blob = await canvasToBlob(afterCv, isPng ? 'image/png' : 'image/jpeg', 0.95);
  showResult(blob, 'image', `${afterCv.width}×${afterCv.height} · ${(blob.size / 1e6).toFixed(1)} MB`);
}

function outName(kind, name) {
  const base = (name || state.file?.name || 'archivo').replace(/\.[^.]+$/, '');
  if (kind === 'video') return `${base}-mejorado.mp4`;
  return `${base}-mejorado.${/png$/i.test(state.file?.type || '') ? 'png' : 'jpg'}`;
}

let resultBlob = null;
// El resultado de un vídeo se guarda en el teléfono por si la app se cierra
// antes de guardarlo. Una vez guardado (o al salir de esta pantalla) se borra,
// para que no vuelva a aparecer al entrar.
let resultPersisted = false;
async function forgetResult() {
  if (!resultPersisted) return;
  resultPersisted = false;
  await clearJob();
}

function showResult(blob, kind, info, name, persisted = false) {
  resultPersisted = persisted;
  if (state.resultUrl) URL.revokeObjectURL(state.resultUrl);
  resultBlob = blob;
  state.resultUrl = URL.createObjectURL(blob);
  const media = $('resultMedia');
  media.innerHTML = '';
  const el = document.createElement(kind === 'video' ? 'video' : 'img');
  el.src = state.resultUrl;
  if (kind === 'video') { el.controls = true; el.playsInline = true; el.loop = true; }
  media.appendChild(el);
  $('resultInfo').textContent = info;
  const a = $('downloadBtn');
  a.href = state.resultUrl;
  a.download = outName(kind, name);
  $('pick').hidden = true;
  $('result').hidden = false;
  $('editor').hidden = true;
  $('saveBtn').onclick = async () => {
    clearBadge();
    const file = new File([resultBlob], a.download, { type: resultBlob.type });
    if (navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file] });
        forgetResult(); // guardado o compartido: ya no hace falta conservarlo
        $('savedNote').hidden = false;
      } catch (e) { if (e.name !== 'AbortError') showError(e); }
    } else {
      a.click();
      await forgetResult();
      $('savedNote').hidden = false;
    }
  };
  a.onclick = () => { forgetResult().then(() => { $('savedNote').hidden = false; }); };
  $('savedNote').hidden = true;
}
$('backBtn').onclick = async () => {
  clearBadge();
  await forgetResult();
  $('result').hidden = true;
  if (state.src) $('editor').hidden = false; else resetFile();
};

setMode('video');
resumePending();

// ---------- Modo sin conexión ----------
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register(new URL('../sw.js', import.meta.url), { scope: new URL('../', import.meta.url).pathname }).catch(() => {});
}
