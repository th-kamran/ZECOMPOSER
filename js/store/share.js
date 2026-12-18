// Share links: a song is fully described by its settings and seed, so a link
// can carry the whole song in the URL hash (#/s/<data>). Nothing is uploaded.
// Data = base64url( deflate-raw( JSON ) ), prefixed with "1" (deflated) or
// "0" (plain) for browsers without CompressionStream.

import { GENRES, MOODS, SCALES } from '../core/theory.js';
import { ENGINES } from '../core/composer.js';

const MAX_LINK = 16000; // characters after #/s/
const FIELDS = ['title', 'genre', 'mood', 'bpm', 'key', 'scale', 'voice', 'instrumental', 'lyrics', 'seed', 'engine', 'extend', 'topic', 'duration', 'style', 'artist'];

export function cleanSpec(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('This link does not contain a song.');
  const s = {};
  const str = (v, n) => (typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, n) : undefined);
  const num = (v, lo, hi) => (typeof v === 'number' && isFinite(v) ? Math.min(hi, Math.max(lo, v)) : undefined);
  s.title = str(input.title, 120);
  s.artist = str(input.artist, 80);
  s.genre = GENRES[input.genre] ? input.genre : 'pop';
  s.mood = MOODS[input.mood] ? input.mood : undefined;
  s.scale = SCALES[input.scale] ? input.scale : undefined;
  s.engine = ENGINES[input.engine] ? input.engine : 'studio';
  s.bpm = num(input.bpm, 50, 200);
  if (s.bpm) s.bpm = Math.round(s.bpm);
  s.key = num(input.key, 0, 11);
  if (s.key != null) s.key = Math.round(s.key);
  s.voice = input.voice === 'male' ? 'male' : 'female';
  s.instrumental = input.instrumental === true;
  s.lyrics = str(input.lyrics, 6000);
  s.seed = num(input.seed, 0, 4294967295);
  s.seed = s.seed == null ? 1 : Math.floor(s.seed);
  s.extend = Math.round(num(input.extend, 0, 4) || 0);
  s.topic = str(input.topic, 120);
  s.style = str(input.style, 300);
  s.duration = num(input.duration, 0, 600);
  for (const k of Object.keys(s)) if (s[k] === undefined) delete s[k];
  return s;
}

function b64url(u8) {
  let bin = '';
  for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function unb64url(s) {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new Error('This share link is damaged.');
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return u8;
}

async function pipe(u8, stream) {
  const res = new Response(new Blob([u8]).stream().pipeThrough(stream));
  return new Uint8Array(await res.arrayBuffer());
}

export async function encodeShare(spec) {
  const pick = {};
  for (const k of FIELDS) if (spec[k] !== undefined && spec[k] !== '' && spec[k] !== null) pick[k] = spec[k];
  const json = new TextEncoder().encode(JSON.stringify(cleanSpec(pick)));
  if (typeof CompressionStream === 'function') {
    try { return '1' + b64url(await pipe(json, new CompressionStream('deflate-raw'))); } catch { /* fall through */ }
  }
  return '0' + b64url(json);
}

export async function decodeShare(data) {
  if (typeof data !== 'string' || data.length < 2 || data.length > MAX_LINK) throw new Error('This share link is too long or empty.');
  const kind = data[0];
  let bytes = unb64url(data.slice(1));
  if (kind === '1') {
    if (typeof DecompressionStream !== 'function') throw new Error('This browser cannot open compressed share links. Try a recent Chrome, Edge, Firefox or Safari.');
    // Cap decompressed size to avoid a "zip bomb" link.
    const ds = new DecompressionStream('deflate-raw');
    const reader = new Blob([bytes]).stream().pipeThrough(ds).getReader();
    const parts = []; let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > 64 * 1024) { reader.cancel(); throw new Error('This share link is too large.'); }
      parts.push(value);
    }
    bytes = new Uint8Array(total);
    let o = 0; for (const p of parts) { bytes.set(p, o); o += p.length; }
  } else if (kind !== '0') throw new Error('This share link is from a newer version or is damaged.');
  let obj;
  try { obj = JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new Error('This share link is damaged.'); }
  return cleanSpec(obj);
}

export async function shareUrl(spec) {
  const base = location.href.split('#')[0];
  return `${base}#/s/${await encodeShare(spec)}`;
}
