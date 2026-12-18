// User settings kept in localStorage.
const KEY = 'zecomposer.settings';
const DEFAULTS = {
  artist: '',
  engine: 'studio',
  mp3kbps: 192,
  versions: 2,
  aiUrl: 'http://127.0.0.1:8765',
  aiToken: '',
  aiEnabled: false,
  sfxAi: false,
};

let cache = null;
export function getSettings() {
  if (cache) return cache;
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch { saved = {}; }
  cache = { ...DEFAULTS };
  for (const k of Object.keys(DEFAULTS)) if (typeof saved[k] === typeof DEFAULTS[k]) cache[k] = saved[k];
  cache.versions = Math.min(2, Math.max(1, cache.versions | 0));
  cache.mp3kbps = [128, 192, 256, 320].includes(cache.mp3kbps) ? cache.mp3kbps : 192;
  return cache;
}
export function setSettings(patch) {
  cache = { ...getSettings(), ...patch };
  try { localStorage.setItem(KEY, JSON.stringify(cache)); } catch { /* private mode */ }
  return cache;
}
