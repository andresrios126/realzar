// Pantalla de inicio: avisa si hay un vídeo a medias o terminado sin guardar.
import { getJob } from './store.js';

// Salida de emergencia: ?reset también funciona desde el inicio.
if (new URLSearchParams(location.search).has('reset')) location.replace('mejorar/?reset');

(async () => {
  try {
    const job = await getJob();
    const el = document.getElementById('pendingJob');
    if (job && el) {
      el.textContent = job.status === 'done'
        ? 'Vídeo listo para guardar'
        : `Vídeo a medias · ${Math.round((job.done / job.nSeg) * 100)}%`;
      el.hidden = false;
    }
  } catch { /* sin almacenamiento */ }
})();

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
