// Song model, rendering queue, audio cache and downloads.
//
// A song record: { id, kind: 'song', source: 'engine' | 'ai', spec, createdAt,
//   favorite, duration, parentId?, label?, audio?: Blob (source 'ai' only) }
// Engine songs are rendered from spec + seed on demand. Rendered audio is
// kept in a small LRU cache because a 3-minute song with stems takes
// hundreds of MB as float samples.

import { compose, normalizeSpec, sungLyrics } from '../core/composer.js';
import { describeSpec } from '../core/prompt.js';
import { GENRES, MOODS, NOTE_NAMES } from '../core/theory.js';
import { renderScore, STEMS, STEM_LABELS } from '../audio/render.js';
import { createRenderQueue, abortError, isAbortError } from '../audio/render-queue.js';
import { encodeWav } from '../export/wav.js';
import { encodeMp3 } from '../export/mp3.js';
import { scoreToMidi } from '../export/midi.js';
import { makeZip } from '../export/zip.js';
import { certificatePdf } from '../export/pdf.js';
import { coverBlob, drawCover } from '../media/art.js';
import { getSettings } from '../store/settings.js';
import { downloadBlob, safeFileName, toast } from './dom.js';

export { STEMS, STEM_LABELS, isAbortError };

const LEAD_IN = 0.05;
const cache = new Map(); // id -> { mix, stems, sampleRate, duration, score, lyricLines }
const MAX_CACHE = 3; // full renders with stems
const renders = createRenderQueue();

export function songTitle(song) { return song?.spec?.title || 'Untitled'; }
export function songSubtitle(song) {
  if (!song?.spec) return '';
  if (song.source === 'ai') return ['Local AI', song.spec.style || GENRES[song.spec.genre]?.name].filter(Boolean).join(' · ');
  return describeSpec(song.spec);
}
export function songColor(song) { return GENRES[song?.spec?.genre]?.color || '#E8441E'; }
export function songTags(song) {
  const s = song?.spec || {};
  const out = [];
  if (GENRES[s.genre]) out.push({ text: GENRES[s.genre].name, color: GENRES[s.genre].color });
  if (MOODS[s.mood]) out.push({ text: MOODS[s.mood].name });
  out.push({ text: s.instrumental ? 'Instrumental' : (s.voice === 'male' ? 'Male vocal' : 'Female vocal') });
  if (song.label) out.push({ text: song.label });
  return out;
}

// fitLyrics: the lyrics come from another song (a remix, a cover, the second
// version on the Create page) and were fitted to its length at its tempo.
// Keep only the lines this song sings, so the song card matches the song.
export function makeSong(spec, extra = {}, { fitLyrics = false } = {}) {
  const full = normalizeSpec(spec);
  if (fitLyrics) {
    const lyrics = sungLyrics(full);
    if (lyrics !== full.lyrics) full.lyrics = lyrics;
  }
  return { id: extra.id || randomId(), kind: 'song', source: 'engine', spec: full, createdAt: Date.now(), favorite: false, ...extra, spec: full };
}
function randomId() {
  const a = new Uint8Array(8); crypto.getRandomValues(a);
  return [...a].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function cached(id) { return cache.get(id) || null; }
// Also bound the cache by memory: a 10-minute song with stems is ~1 GB of
// float samples, so three of those must not stay around.
const MAX_CACHE_BYTES = 768 * 1024 * 1024;
const bytesOf = (r) => {
  let n = 0;
  for (const ch of [r.mix, ...Object.values(r.stems || {})]) for (const c of ch || []) n += c?.byteLength || 0;
  return n;
};
function remember(id, value) {
  cache.delete(id);
  cache.set(id, value);
  let total = 0;
  for (const v of cache.values()) total += bytesOf(v);
  while (cache.size > 1 && (cache.size > MAX_CACHE || total > MAX_CACHE_BYTES)) {
    const oldest = cache.keys().next().value;
    total -= bytesOf(cache.get(oldest));
    cache.delete(oldest);
  }
}
export function forget(id) { cache.delete(id); }

// Render (or fetch from cache). Renders run one at a time, and callers for
// the same song share one render. Pass a signal to stop waiting: the render
// is cancelled once no caller is waiting for it any more. Callers without a
// signal (downloads) are never cancelled.
export function renderSong(song, { onProgress, signal } = {}) {
  const hit = cache.get(song.id);
  if (hit) { remember(song.id, hit); onProgress && onProgress(1); return Promise.resolve(hit); }
  return renders.request(song.id, async (report, jobSignal) => {
    report(0.01);
    const out = song.source === 'ai' ? await decodeAiSong(song, jobSignal) : await renderEngineSong(song, report, jobSignal);
    // Nobody wants it any more: don't push a wanted song out of the cache.
    if (jobSignal.aborted) throw abortError(jobSignal);
    remember(song.id, out);
    report(1);
    return out;
  }, { signal, onProgress });
}

async function renderEngineSong(song, report, signal) {
  const score = compose(song.spec);
  report(0.03);
  const r = await renderScore(score, { signal, onProgress: (v) => report(0.03 + v * 0.95) });
  const spb = 60 / score.bpm;
  const lyricLines = score.lyricLines.map((l) => ({ t: LEAD_IN + l.t * spb, d: l.d * spb, text: l.text, section: l.section }));
  if (!song.duration || Math.abs(song.duration - r.duration) > 0.5) song.duration = r.duration;
  return { mix: r.mix, stems: r.stems, sampleRate: r.sampleRate, duration: r.duration, score, lyricLines };
}

// Settle with `promise`, or reject with an AbortError as soon as `signal`
// aborts. The work behind the promise can't be stopped (decodeAudioData has
// no cancel), but the render queue is free for the next job at once.
function unlessAborted(promise, signal) {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(abortError(signal));
    if (signal.aborted) { promise.catch(() => {}); onAbort(); return; }
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (v) => { signal.removeEventListener('abort', onAbort); resolve(v); },
      (e) => { signal.removeEventListener('abort', onAbort); reject(e); },
    );
  });
}

let decodeCtx = null;
async function decodeAiSong(song, signal) {
  if (!song.audio) throw new Error('This song has no audio saved.');
  if (signal?.aborted) throw abortError(signal);
  const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
  decodeCtx = decodeCtx || new AC();
  const data = await unlessAborted(song.audio.arrayBuffer(), signal);
  const buf = await unlessAborted(decodeCtx.decodeAudioData(data), signal);
  if (signal?.aborted) throw abortError(signal);
  const L = buf.getChannelData(0).slice();
  const R = (buf.numberOfChannels > 1 ? buf.getChannelData(1) : buf.getChannelData(0)).slice();
  return { mix: [L, R], stems: null, sampleRate: buf.sampleRate, duration: buf.duration, score: null, lyricLines: aiLyricLines(song, buf.duration) };
}

// Spread lyric lines evenly when we don't know the real timing.
function aiLyricLines(song, duration) {
  const lines = String(song.spec.lyrics || '').split('\n').map((l) => l.trim()).filter((l) => l && !/^\[.*\]$/.test(l));
  if (!lines.length || song.spec.instrumental) return [];
  const start = Math.min(10, duration * 0.08), span = duration * 0.85 - start;
  const d = span / lines.length;
  return lines.map((text, i) => ({ t: start + i * d, d, text }));
}

// ---------- variations ----------
export function variant(song, changes, label) {
  const spec = { ...song.spec, ...changes };
  if (changes.genre && changes.genre !== song.spec.genre) { delete spec.bpm; delete spec.scale; }
  return makeSong(spec, { parentId: song.id, label }, { fitLyrics: true });
}
export function extendSong(song) {
  if ((song.spec.extend | 0) >= 4) throw new Error('This song is already extended as far as it goes.');
  return variant(song, { extend: (song.spec.extend | 0) + 1, title: song.spec.title }, 'Extended');
}
export function remixSong(song) {
  return variant(song, { seed: (Math.random() * 2 ** 32) >>> 0, bpm: undefined }, 'Remix');
}
export function coverSong(song, genre) {
  return variant(song, { genre, title: song.spec.title }, `Cover · ${GENRES[genre]?.name || genre}`);
}

// ---------- downloads ----------
function base(song) { return safeFileName(songTitle(song), 'zecomposer-song'); }

export async function downloadAs(song, format, { onProgress } = {}) {
  const name = base(song);
  const s = getSettings();
  if (format === 'cover') { downloadBlob(await coverBlob(coverOpts(song, 1600)), `${name} - cover.png`); return; }
  if (format === 'lyrics') {
    const text = song.spec.instrumental ? `${songTitle(song)}\n\n(Instrumental)\n` : `${songTitle(song)}\n\n${String(song.spec.lyrics || '').trim()}\n`;
    downloadBlob(new Blob([text], { type: 'text/plain;charset=utf-8' }), `${name} - lyrics.txt`); return;
  }
  if (format === 'certificate') {
    const pdf = certificatePdf({
      title: songTitle(song), artist: s.artist || undefined, createdAt: new Date(song.createdAt || Date.now()).toISOString(),
      genre: song.source === 'ai' ? 'Local AI' : GENRES[song.spec.genre]?.name, bpm: song.spec.bpm, key: song.spec.key != null ? `${NOTE_NAMES[song.spec.key]} ${song.spec.scale || ''}`.trim() : undefined,
      durationSec: song.duration, seed: song.spec.seed, engine: song.source === 'ai' ? 'Local AI server' : (song.spec.engine || 'studio'), songId: song.id,
    });
    downloadBlob(new Blob([pdf], { type: 'application/pdf' }), `${name} - certificate.pdf`); return;
  }
  if (format === 'midi') {
    if (song.source === 'ai') throw new Error('MIDI is only available for songs made by the built-in engine.');
    downloadBlob(new Blob([scoreToMidi(compose(song.spec))], { type: 'audio/midi' }), `${name}.mid`); return;
  }
  const r = await renderSong(song, { onProgress: (v) => onProgress && onProgress(v * 0.5) });
  if (format === 'wav') { downloadBlob(new Blob([encodeWav(r.mix, r.sampleRate)], { type: 'audio/wav' }), `${name}.wav`); onProgress && onProgress(1); return; }
  if (format === 'mp3') {
    const mp3 = await encodeMp3(r.mix, r.sampleRate, { kbps: s.mp3kbps, onProgress: (v) => onProgress && onProgress(0.5 + v * 0.5) });
    downloadBlob(new Blob([mp3], { type: 'audio/mpeg' }), `${name}.mp3`); return;
  }
  if (format === 'stems' || format === 'vocals' || format === 'instrumental') {
    if (!r.stems) throw new Error('Stems for local-AI songs come from the Stems page (vocal remover).');
    if (format === 'stems') {
      const files = Object.entries(r.stems).map(([k, ch], i) => ({ name: `${name} - ${i + 1} ${STEM_LABELS[k]}.wav`, data: encodeWav(ch, r.sampleRate) }));
      files.push({ name: `${name} - full mix.wav`, data: encodeWav(r.mix, r.sampleRate) });
      downloadBlob(new Blob([makeZip(files)], { type: 'application/zip' }), `${name} - stems.zip`);
    } else {
      const ch = format === 'vocals' ? r.stems.vocals : instrumentalOf(r);
      if (!ch) throw new Error('This song has no vocals.');
      downloadBlob(new Blob([encodeWav(ch, r.sampleRate)], { type: 'audio/wav' }), `${name} - ${format}.wav`);
    }
    onProgress && onProgress(1);
    return;
  }
  throw new Error('Unknown format: ' + format);
}

export function instrumentalOf(r) {
  const parts = Object.entries(r.stems || {}).filter(([k]) => k !== 'vocals').map(([, v]) => v);
  if (!parts.length) return null;
  const n = parts[0][0].length;
  const L = new Float32Array(n), R = new Float32Array(n);
  for (const [a, b] of parts) for (let i = 0; i < n; i++) { L[i] += a[i]; R[i] += b[i]; }
  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
  if (peak > 0.99) { const k = 0.99 / peak; for (let i = 0; i < n; i++) { L[i] *= k; R[i] *= k; } }
  return [L, R];
}

export function coverOpts(song, size = 512) {
  const s = song.spec || {};
  return { title: songTitle(song), subtitle: getSettings().artist || 'ZECOMPOSER', genre: s.genre, mood: s.mood, seed: (s.seed ^ (s.extend | 0)) >>> 0, color: songColor(song), size };
}
export function coverCanvas(song, size = 256) {
  const c = document.createElement('canvas');
  drawCover(c, coverOpts(song, size));
  c.setAttribute('role', 'img');
  c.setAttribute('aria-label', `Cover art for ${songTitle(song)}`);
  return c;
}

export async function withProgressToast(label, fn) {
  const t = toast(`${label}…`, '', 600000);
  try {
    const out = await fn((v) => { t.textContent = `${label}… ${Math.round(v * 100)}%`; });
    t.remove();
    return out;
  } catch (e) {
    t.remove();
    if (!isAbortError(e)) toast(e.message || String(e), 'error', 7000);
    throw e;
  }
}
