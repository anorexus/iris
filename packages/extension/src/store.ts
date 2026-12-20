/** Tiny IndexedDB store for the latest capture (too large for chrome.storage.session). */
import type { Capture } from '@iris/ir/types';

export type Stored = { ok: true; capture: Capture } | { ok: false; error: string; url?: string; at: string };

const DB = 'iris';
const STORE = 'captures';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveLast(v: Stored): Promise<void> {
  const db = await open();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(v, 'last');
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

export async function loadLast(): Promise<Stored | undefined> {
  const db = await open();
  const v = await new Promise<Stored | undefined>((resolve, reject) => {
    const req = db.transaction(STORE).objectStore(STORE).get('last');
    req.onsuccess = () => resolve(req.result as Stored | undefined);
    req.onerror = () => reject(req.error);
  });
  db.close();
  return v;
}
