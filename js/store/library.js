// The library: songs saved in this browser with IndexedDB. A song made by the
// built-in engine is stored as its settings + seed (a few KB) and is rendered
// again when played. A song from the local AI server keeps its audio Blob.
// Falls back to an in-memory store if IndexedDB is blocked (private mode).

const DB = 'zecomposer';
const STORE = 'songs';
const VERSION = 1;
const MAX_SONGS = 2000;

let dbp = null;
let memory = null; // fallback Map
const listeners = new Set();

function open() {
  if (memory) return Promise.resolve(null);
  if (!dbp) {
    dbp = new Promise((resolve) => {
      let req;
      try { req = indexedDB.open(DB, VERSION); } catch { memory = new Map(); resolve(null); return; }
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) {
          const s = db.createObjectStore(STORE, { keyPath: 'id' });
          s.createIndex('createdAt', 'createdAt');
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => { memory = new Map(); resolve(null); };
      req.onblocked = () => { memory = new Map(); resolve(null); };
    });
  }
  return dbp;
}

function tx(db, mode, fn) {
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const s = t.objectStore(STORE);
    let out;
    Promise.resolve(fn(s)).then((v) => { out = v; });
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error || new Error('Storage error'));
    t.onabort = () => reject(t.error || new Error('Storage was full or blocked'));
  });
}
const req2p = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export function newId() {
  const a = new Uint8Array(8);
  crypto.getRandomValues(a);
  return [...a].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function changed() { for (const fn of listeners) { try { fn(); } catch { /* ignore */ } } }

export function isPersistent() { return !memory; }

export async function saveSong(song) {
  if (!song || typeof song.id !== 'string') throw new Error('saveSong needs an id');
  const rec = { ...song, updatedAt: Date.now() };
  if (!rec.createdAt) rec.createdAt = Date.now();
  const db = await open();
  if (!db) { memory.set(rec.id, rec); changed(); return rec; }
  const count = await tx(db, 'readonly', (s) => req2p(s.count()));
  if (count >= MAX_SONGS) {
    const exists = await getSong(rec.id);
    if (!exists) throw new Error(`Your library is full (${MAX_SONGS} songs). Delete some songs first.`);
  }
  try {
    await tx(db, 'readwrite', (s) => req2p(s.put(rec)));
  } catch (e) {
    throw new Error(/quota/i.test(String(e && (e.name || e.message))) ? 'Your browser storage is full. Delete some songs, especially ones with uploaded or local-AI audio.' : 'Could not save to the library: ' + (e.message || e));
  }
  changed();
  return rec;
}

export async function getSong(id) {
  const db = await open();
  if (!db) return memory.get(id) || null;
  return (await tx(db, 'readonly', (s) => req2p(s.get(id)))) || null;
}

export async function listSongs() {
  const db = await open();
  const all = db ? await tx(db, 'readonly', (s) => req2p(s.getAll())) : [...memory.values()];
  return all.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

// Songs deleted in this tab, so a render that finishes later doesn't save a
// deleted song back into the library.
const deletedIds = new Set();
let clearedAt = 0;
export function wasDeleted(song) {
  return !!song && (deletedIds.has(song.id) || (clearedAt > 0 && (song.createdAt || 0) <= clearedAt));
}

export async function deleteSong(id) {
  deletedIds.add(id);
  const db = await open();
  if (!db) memory.delete(id);
  else await tx(db, 'readwrite', (s) => req2p(s.delete(id)));
  changed();
}

export async function clearLibrary() {
  clearedAt = Date.now();
  const db = await open();
  if (!db) memory.clear();
  else await tx(db, 'readwrite', (s) => req2p(s.clear()));
  changed();
}

// Backup: settings-only songs as JSON (audio blobs are left out).
export async function exportLibrary() {
  const songs = await listSongs();
  return JSON.stringify({ app: 'zecomposer', version: 1, exportedAt: new Date().toISOString(), songs: songs.map(({ audio, ...rest }) => rest) }, null, 1);
}

export async function importLibrary(text, cleanSpec) {
  if (typeof text !== 'string') throw new Error('That file is not a ZECOMPOSER backup.');
  if (text.length > 20 * 1024 * 1024) throw new Error('That backup file is too large.');
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('That file is not a ZECOMPOSER backup.'); }
  if (!data || data.app !== 'zecomposer' || !Array.isArray(data.songs)) throw new Error('That file is not a ZECOMPOSER backup.');
  let n = 0;
  for (const raw of data.songs.slice(0, MAX_SONGS)) {
    if (!raw || typeof raw !== 'object' || !raw.spec) continue;
    if (raw.source && raw.source !== 'engine') continue; // local-AI audio isn't in backups
    let spec;
    try { spec = cleanSpec(raw.spec); } catch { continue; }
    let id = typeof raw.id === 'string' && /^[a-z0-9]{6,32}$/.test(raw.id) ? raw.id : newId();
    // Never overwrite a local-AI song (its audio isn't in any backup).
    const existing = await getSong(id);
    if (existing && existing.source === 'ai') id = newId();
    const now = Date.now();
    await saveSong({
      id, spec, kind: 'song', source: 'engine',
      favorite: raw.favorite === true,
      // Out-of-range dates break date formatting (the certificate, sorting).
      createdAt: Number.isFinite(raw.createdAt) && raw.createdAt > 0 && raw.createdAt <= now + 864e5 ? raw.createdAt : now,
      duration: Number.isFinite(raw.duration) && raw.duration > 0 && raw.duration <= 3600 ? raw.duration : undefined,
    });
    n++;
  }
  return n;
}
