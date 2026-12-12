// Almacenamiento local (IndexedDB) para que un trabajo largo sobreviva aunque
// iOS cierre la app. Todo se queda en el teléfono.
const DB_NAME = 'realzar';
const STORES = ['jobs', 'blobs'];

let dbp = null;
function db() {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => { for (const s of STORES) if (!req.result.objectStoreNames.contains(s)) req.result.createObjectStore(s); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    dbp.catch(() => { dbp = null; });
  }
  return dbp;
}

async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(store, mode);
    const r = fn(t.objectStore(store));
    t.oncomplete = () => resolve(r?.result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Almacenamiento cancelado'));
  });
}

export const getJob = () => tx('jobs', 'readonly', (s) => s.get('current')).catch(() => null);
export const putJob = (job) => tx('jobs', 'readwrite', (s) => s.put(job, 'current'));
export const getBlob = (key) => tx('blobs', 'readonly', (s) => s.get(key));
export const deleteBlob = (key) => tx('blobs', 'readwrite', (s) => s.delete(key));
export const putBlob = (key, blob) => tx('blobs', 'readwrite', (s) => s.put(blob, key));

/** Borra el trabajo actual y todos sus archivos. */
export async function clearJob() {
  try {
    await tx('jobs', 'readwrite', (s) => s.delete('current'));
    await tx('blobs', 'readwrite', (s) => s.clear());
  } catch { /* nada que borrar */ }
}

/** Pide a Safari que no borre estos datos si el teléfono anda justo de espacio. */
export async function persist() {
  try { await navigator.storage?.persist?.(); } catch { /* opcional */ }
}
