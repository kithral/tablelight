// Scene persistence in IndexedDB + JSON import/export.

const DB_NAME = 'tabletop-map';
const STORE = 'scenes';
const LIBRARY = 'library'; // effects library, shared by every scene (DB version 2)

let dbPromise = null;
function openDb() {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 2);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(LIBRARY)) db.createObjectStore(LIBRARY, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => { dbPromise = null; reject(req.error); };
  });
  return dbPromise;
}

async function tx(mode, fn, store = STORE) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const result = fn(t.objectStore(store));
    t.oncomplete = () => resolve(result?.result);
    t.onerror = () => reject(t.error);
  });
}

// record: { id, name, updated, scene (no binary), assets: {id: {mime, blob}}, fog: Blob|null }
export async function saveScene(scene, assets, fogBytes) {
  const rec = {
    id: scene.id,
    name: scene.name,
    updated: Date.now(),
    scene: structuredClone(scene),
    assets: Object.fromEntries(
      [...usedAssetIds(scene)].filter((id) => assets.has(id)).map((id) => {
        const a = assets.get(id);
        return [id, { mime: a.mime, blob: new Blob([a.bytes], { type: a.mime }) }];
      }),
    ),
    fog: fogBytes ? new Blob([fogBytes], { type: 'image/png' }) : null,
  };
  await tx('readwrite', (s) => s.put(rec));
}

export async function listScenes() {
  const all = await tx('readonly', (s) => s.getAll());
  return all.map((r) => ({ id: r.id, name: r.name, updated: r.updated })).sort((a, b) => b.updated - a.updated);
}

export async function loadScene(id) {
  const rec = await tx('readonly', (s) => s.get(id));
  if (!rec) return null;
  const assets = new Map();
  for (const [aid, a] of Object.entries(rec.assets || {})) {
    assets.set(aid, { mime: a.mime, bytes: await a.blob.arrayBuffer() });
  }
  return { scene: rec.scene, assets, fogBytes: rec.fog ? await rec.fog.arrayBuffer() : null };
}

export async function deleteScene(id) {
  await tx('readwrite', (s) => s.delete(id));
}

export function usedAssetIds(scene) {
  const ids = new Set();
  if (scene.map) ids.add(scene.map.assetId);
  for (const t of scene.tokens) if (t.assetId) ids.add(t.assetId);
  for (const e of scene.effects || []) if (e.assetId) ids.add(e.assetId);
  if (scene.cover?.assetId) ids.add(scene.cover.assetId);
  return ids;
}

/* ---------- Effects library ---------- */

// record: { id, name, category, mime, blob, thumb (data URL), added,
//           link: { folder, rel } instead of blob for a file in a linked folder (desktop app only),
//           defaults: { size (grid squares wide), blend, layer, opacity } }
export async function listLibrary() {
  const all = await tx('readonly', (s) => s.getAll(), LIBRARY);
  return all.sort((a, b) => (a.category || '').localeCompare(b.category || '') || a.name.localeCompare(b.name));
}
export const putLibraryItem = (rec) => tx('readwrite', (s) => s.put(rec), LIBRARY);
export const deleteLibraryItem = (id) => tx('readwrite', (s) => s.delete(id), LIBRARY);
export const putLibraryItems = (recs) => tx('readwrite', (s) => { for (const r of recs) s.put(r); }, LIBRARY);
export const deleteLibraryItems = (ids) => tx('readwrite', (s) => { for (const id of ids) s.delete(id); }, LIBRARY);

export async function exportLibrary(items) {
  const data = {
    format: 'tablelight-library',
    version: 1,
    items: await Promise.all(items.map(async ({ blob, ...rest }) => ({ ...rest, data: b64(await blob.arrayBuffer()) }))),
  };
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'effects-library.tlib.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

export async function importLibraryFile(file) {
  const data = JSON.parse(await file.text());
  if (data.format !== 'tablelight-library') throw new Error('Not a Tablelight effects library file');
  return data.items.map(({ data: d, ...rest }) => ({ ...rest, blob: new Blob([unb64(d)], { type: rest.mime }) }));
}

/* ---------- File export / import ---------- */

const b64 = (bytes) => {
  const u8 = new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
};
const unb64 = (str) => Uint8Array.from(atob(str), (c) => c.charCodeAt(0)).buffer;

export function exportScene(scene, assets, fogBytes) {
  const data = {
    format: 'tablelight-scene',
    version: 1,
    scene,
    assets: Object.fromEntries(
      [...usedAssetIds(scene)].filter((id) => assets.has(id)).map((id) => [id, { mime: assets.get(id).mime, data: b64(assets.get(id).bytes) }]),
    ),
    fog: fogBytes ? b64(fogBytes) : null,
  };
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${scene.name.replace(/[^\w\- ]+/g, '_') || 'scene'}.tmap.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

export async function importSceneFile(file) {
  const data = JSON.parse(await file.text());
  if (!['tablelight-scene', 'tabletop-map-scene'].includes(data.format)) throw new Error('Not a Tablelight scene file');
  const assets = new Map(Object.entries(data.assets).map(([id, a]) => [id, { mime: a.mime, bytes: unb64(a.data) }]));
  return { scene: data.scene, assets, fogBytes: data.fog ? unb64(data.fog) : null };
}
