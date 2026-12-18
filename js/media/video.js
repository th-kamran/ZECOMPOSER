// Lyric video maker: turns a song (AudioBuffer) and timed lyric lines into
// a vertical (or any size) video file, entirely in the browser.
//
//   recordLyricVideo({ audioBuffer, lyricLines: [{ t, d, text }], title,
//     subtitle, coverCanvas, width = 1080, height = 1920, fps = 30,
//     onProgress, signal, audioContext, accent })
//     -> Promise<{ blob, mimeType, extension }>
//
// How it works: every frame is drawn on a canvas (blurred cover background,
// cover card, title, the current lyric line with a word-by-word highlight
// sweep, the next line dimmed, a live spectrum from an AnalyserNode and a
// progress bar). canvas.captureStream() and the song (played into a
// MediaStreamAudioDestinationNode, never to the speakers) are combined and
// recorded with MediaRecorder.
//
// IMPORTANT: recording runs in REAL TIME. A 3-minute song takes about 3
// minutes to export. Keep the tab visible while it records: browsers slow
// down or pause drawing in background tabs, which makes the video stutter.
// The first supported format of MP4 (H.264/AAC) and WebM (VP9/VP8, Opus) is
// used. Note: Chromium builds without H.264 report plain 'video/mp4' with
// VP9/Opus inside, which some players (QuickTime, older iPhones) reject;
// Chrome with H.264 picks the first entry. Start the export from a click so
// the browser allows audio.

import { drawCover, fitText, ellipsize, graphemes, COVER_FONT } from './art.js';
import { hashString } from '../core/rng.js';

export const VIDEO_MIME_TYPES = [
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
];

export function pickVideoMime() {
  if (typeof MediaRecorder !== 'function' || typeof MediaRecorder.isTypeSupported !== 'function') return '';
  return VIDEO_MIME_TYPES.find((t) => { try { return MediaRecorder.isTypeSupported(t); } catch { return false; } }) || '';
}

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const even = (x) => 2 * Math.round(x / 2);
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const fmt = (s) => { s = Math.max(0, Math.floor(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
function abortError() {
  return typeof DOMException === 'function' ? new DOMException('Video export was cancelled', 'AbortError') : Object.assign(new Error('Video export was cancelled'), { name: 'AbortError' });
}

function hexToRgb(c) {
  const m = String(c || '').match(/^#?([0-9a-f]{6})$/i);
  if (!m) return [255, 138, 91];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function roundRect(ctx, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function sourceSize(src) {
  return [src.naturalWidth || src.videoWidth || src.width || 1, src.naturalHeight || src.videoHeight || src.height || 1];
}

// Clean up lyric input: valid, sorted, with durations.
function normaliseLines(lines, duration) {
  const out = (Array.isArray(lines) ? lines : [])
    .filter((l) => l && Number.isFinite(+l.t) && String(l.text ?? '').trim())
    .map((l) => ({ t: Math.max(0, +l.t), d: +l.d, text: String(l.text).replace(/\s+/g, ' ').trim() }))
    .sort((a, b) => a.t - b.t);
  out.forEach((l, i) => {
    const next = out[i + 1] ? out[i + 1].t : duration;
    if (!(l.d > 0)) l.d = Math.max(0.5, Math.min(6, next - l.t));
  });
  return out;
}

// Static layers: blurred background, cover card, title. Drawn once.
function buildBackground({ W, H, cover, title, subtitle, layout }) {
  const bg = document.createElement('canvas');
  bg.width = W; bg.height = H;
  const g = bg.getContext('2d');
  g.fillStyle = '#0b0a12';
  g.fillRect(0, 0, W, H);
  // Blur by down- and up-scaling (works everywhere, unlike ctx.filter).
  const [sw, sh] = sourceSize(cover);
  const steps = [[Math.max(4, Math.round(W / 48)), Math.max(4, Math.round(H / 48))], [Math.max(8, Math.round(W / 12)), Math.max(8, Math.round(H / 12))]];
  let prev = cover, pw = sw, ph = sh;
  for (const [tw, th] of steps) {
    const c = document.createElement('canvas');
    c.width = tw; c.height = th;
    const cg = c.getContext('2d');
    cg.imageSmoothingEnabled = true;
    cg.imageSmoothingQuality = 'high';
    // cover-fit on the first step
    if (prev === cover) {
      const sc = Math.max(tw / pw, th / ph);
      cg.drawImage(prev, (tw - pw * sc) / 2, (th - ph * sc) / 2, pw * sc, ph * sc);
    } else cg.drawImage(prev, 0, 0, tw, th);
    prev = c; pw = tw; ph = th;
  }
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
  g.drawImage(prev, 0, 0, W, H);
  g.fillStyle = 'rgba(8,7,14,0.55)';
  g.fillRect(0, 0, W, H);
  const vg = g.createRadialGradient(W / 2, H * 0.45, Math.min(W, H) * 0.2, W / 2, H * 0.5, Math.max(W, H) * 0.75);
  vg.addColorStop(0, 'rgba(0,0,0,0)');
  vg.addColorStop(1, 'rgba(0,0,0,0.55)');
  g.fillStyle = vg;
  g.fillRect(0, 0, W, H);

  // Cover card
  const { card } = layout;
  if (card) {
    g.save();
    g.shadowColor = 'rgba(0,0,0,0.5)';
    g.shadowBlur = card.s * 0.08;
    g.shadowOffsetY = card.s * 0.03;
    roundRect(g, card.x, card.y, card.s, card.s, card.s * 0.05);
    g.fillStyle = '#000';
    g.fill();
    g.restore();
    g.save();
    roundRect(g, card.x, card.y, card.s, card.s, card.s * 0.05);
    g.clip();
    const sc = Math.max(card.s / sw, card.s / sh);
    g.drawImage(cover, card.x + (card.s - sw * sc) / 2, card.y + (card.s - sh * sc) / 2, sw * sc, sh * sc);
    g.restore();
  }

  // Title + subtitle
  const t = layout.title;
  g.textAlign = t.align;
  g.textBaseline = 'alphabetic';
  g.fillStyle = '#fff';
  const fit = fitText(g, title || 'Untitled', { maxW: t.w, maxLines: 2, maxPx: t.px, minPx: t.px * 0.5 });
  g.font = `800 ${fit.px}px ${COVER_FONT}`;
  let y = t.y + fit.px;
  for (const line of fit.lines) { g.fillText(line, t.x, y); y += fit.px * 1.1; }
  if (subtitle) {
    const px = Math.round(t.px * 0.5);
    g.font = `500 ${px}px ${COVER_FONT}`;
    g.fillStyle = 'rgba(255,255,255,0.7)';
    g.fillText(ellipsize(g, String(subtitle), t.w), t.x, y + px * 0.25);
  }
  return bg;
}

function makeLayout(W, H) {
  const portrait = H >= W;
  const u = Math.min(W, H);
  if (portrait) {
    const s = Math.min(W * 0.62, H * 0.34);
    const card = { x: (W - s) / 2, y: H * 0.08, s };
    return {
      card,
      title: { x: W / 2, y: card.y + s + H * 0.03, w: W * 0.86, px: u * 0.06, align: 'center' },
      lyric: { cx: W / 2, cy: H * 0.68, w: W * 0.86, px: u * 0.078, h: H * 0.2 },
      spec: { x: W * 0.07, y: H * 0.865, w: W * 0.86, h: H * 0.05 },
      bar: { x: W * 0.07, y: H * 0.925, w: W * 0.86, h: Math.max(4, u * 0.008), px: u * 0.03 },
    };
  }
  const s = H * 0.46;
  const card = { x: W * 0.06, y: H * 0.1, s };
  return {
    card,
    title: { x: card.x, y: card.y + s + H * 0.03, w: s * 1.3, px: u * 0.06, align: 'left' },
    lyric: { cx: W * 0.66, cy: H * 0.42, w: W * 0.54, px: u * 0.075, h: H * 0.45 },
    spec: { x: W * 0.06, y: H * 0.8, w: W * 0.88, h: H * 0.07 },
    bar: { x: W * 0.06, y: H * 0.91, w: W * 0.88, h: Math.max(4, u * 0.01), px: u * 0.032 },
  };
}

// Lay out one lyric line: rows of words with positions and character ranges
// (the highlight sweep advances by characters so long words take longer).
function layoutLine(ctx, text, box, scale = 1) {
  const fit = fitText(ctx, text, { maxW: box.w, maxLines: 3, maxPx: box.px * scale, minPx: box.px * scale * 0.5 });
  ctx.font = `800 ${fit.px}px ${COVER_FONT}`;
  const space = ctx.measureText(' ').width;
  let chars = 0;
  const rows = fit.lines.map((line) => {
    const words = line.split(' ').filter(Boolean).map((w) => {
      const n = graphemes(w).length;
      const item = { text: w, w: ctx.measureText(w).width, c0: chars, c1: chars + n };
      chars += n + 1;
      return item;
    });
    const width = words.reduce((s, w) => s + w.w, 0) + space * Math.max(0, words.length - 1);
    let x = box.cx - width / 2;
    for (const w of words) { w.x = x; x += w.w + space; }
    return { words };
  });
  return { px: fit.px, rows, chars: Math.max(1, chars - 1), lh: fit.px * 1.18 };
}

export async function recordLyricVideo({
  audioBuffer, lyricLines = [], title = '', subtitle = '', coverCanvas, width = 1080, height = 1920, fps = 30,
  onProgress, signal, audioContext, accent = '#FF8A5B',
} = {}) {
  if (typeof document === 'undefined') throw new Error('Lyric videos can only be made in a browser page.');
  if (typeof MediaRecorder !== 'function') throw new Error('This browser cannot record video (MediaRecorder is missing). Try a recent Chrome, Edge, Firefox or Safari.');
  const canvas = document.createElement('canvas');
  if (typeof canvas.captureStream !== 'function') throw new Error('This browser cannot record a canvas (captureStream is missing). Try a recent Chrome, Edge or Firefox.');
  if (!audioBuffer || typeof audioBuffer.getChannelData !== 'function') throw new Error('recordLyricVideo(): audioBuffer must be an AudioBuffer.');
  if (!(audioBuffer.duration > 0.05)) throw new Error('The song has no audio to put in the video.');
  if (signal && signal.aborted) throw abortError();
  const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (!audioContext && !AC) throw new Error('This browser has no Web Audio support.');

  const W = even(clamp(Math.round(+width) || 1080, 160, 3840));
  const H = even(clamp(Math.round(+height) || 1920, 160, 3840));
  const FPS = clamp(Math.round(+fps) || 30, 1, 60);
  const dur = audioBuffer.duration;
  canvas.width = W; canvas.height = H;
  const g = canvas.getContext('2d');
  const acc = hexToRgb(accent);
  const lines = normaliseLines(lyricLines, dur);
  const layout = makeLayout(W, H);

  try {
    if (document.fonts && document.fonts.load) await Promise.race([document.fonts.load(`800 64px ${COVER_FONT}`), sleep(1500)]);
  } catch { /* system fonts */ }

  // Cover: use the given one or draw a generated cover.
  let cover = coverCanvas;
  if (!cover) {
    cover = document.createElement('canvas');
    drawCover(cover, { title, subtitle, seed: hashString(String(title) + '|' + String(subtitle)), size: 768 });
  }
  const bg = buildBackground({ W, H, cover, title, subtitle, layout });

  // ---- audio graph: source -> analyser -> recording destination only ----
  const ctxA = audioContext || new AC();
  const ownCtx = !audioContext;
  const cleanups = [];
  const cleanup = () => { while (cleanups.length) { try { cleanups.pop()(); } catch { /* ignore */ } } };
  if (ownCtx) cleanups.push(() => ctxA.close());
  try {
    if (ctxA.state !== 'running') await Promise.race([ctxA.resume(), sleep(2000)]);
  } catch { /* checked below */ }
  if (ctxA.state !== 'running') {
    cleanup();
    throw new Error('The browser blocked audio. Start the video export from a button click and try again.');
  }
  const src = ctxA.createBufferSource();
  src.buffer = audioBuffer;
  const analyser = ctxA.createAnalyser();
  analyser.fftSize = 512;
  analyser.smoothingTimeConstant = 0.78;
  const dest = ctxA.createMediaStreamDestination();
  src.connect(analyser);
  analyser.connect(dest);
  cleanups.push(() => { src.disconnect(); analyser.disconnect(); dest.stream.getTracks().forEach((t) => t.stop()); });
  const freq = new Uint8Array(analyser.frequencyBinCount);
  const BARS = W > H ? 72 : 48;
  const barBins = Array.from({ length: BARS + 1 }, (_, i) => Math.round(2 * Math.pow(freq.length * 0.7 / 2, i / BARS)));
  const barLevel = new Float32Array(BARS);

  // ---- drawing ----
  const cache = new Map();
  const getLayout = (i, scale) => {
    const key = i + ':' + scale;
    if (!cache.has(key)) cache.set(key, layoutLine(g, lines[i].text, layout.lyric, scale));
    return cache.get(key);
  };

  const drawLyrics = (t) => {
    if (!lines.length) return;
    let cur = -1;
    for (let i = 0; i < lines.length; i++) { if (lines[i].t <= t) cur = i; else break; }
    const box = layout.lyric;
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    const active = cur >= 0 && t < lines[cur].t + lines[cur].d;
    const nextIdx = cur + 1 < lines.length ? cur + 1 : -1;
    let yBottom = box.cy;
    if (active) {
      const L = getLayout(cur, 1);
      const since = t - lines[cur].t;
      const appear = clamp(since / 0.25, 0, 1);
      const ease = 1 - Math.pow(1 - appear, 3);
      const total = L.rows.length * L.lh;
      let y = box.cy - total / 2 + L.px * 0.85 + (1 - ease) * L.px * 0.4;
      const prog = clamp(since / Math.max(0.2, lines[cur].d * 0.92), 0, 1) * L.chars;
      g.font = `800 ${L.px}px ${COVER_FONT}`;
      for (const row of L.rows) {
        for (const w of row.words) {
          g.globalAlpha = ease;
          g.fillStyle = 'rgba(255,255,255,0.38)';
          g.fillText(w.text, w.x, y);
          const frac = clamp((prog - w.c0) / Math.max(1, w.c1 - w.c0), 0, 1);
          if (frac > 0) {
            g.save();
            g.beginPath();
            g.rect(w.x - 2, y - L.px * 1.2, w.w * frac + 4, L.px * 1.6);
            g.clip();
            g.shadowColor = `rgba(${acc[0]},${acc[1]},${acc[2]},0.85)`;
            g.shadowBlur = L.px * 0.35;
            g.fillStyle = '#ffffff';
            g.fillText(w.text, w.x, y);
            g.restore();
          }
        }
        y += L.lh;
      }
      g.globalAlpha = 1;
      yBottom = y - L.lh + L.px * 0.5;
    }
    if (nextIdx >= 0 && lines[nextIdx].t - t < 8) {
      const N = getLayout(nextIdx, 0.6);
      g.font = `800 ${N.px}px ${COVER_FONT}`;
      g.fillStyle = active ? 'rgba(255,255,255,0.4)' : 'rgba(255,255,255,0.6)';
      let y = active ? yBottom + N.px * 1.6 : box.cy - (N.rows.length * N.lh) / 2 + N.px * 0.85;
      for (const row of N.rows) { for (const w of row.words) g.fillText(w.text, w.x, y); y += N.lh; }
    }
  };

  const drawSpectrum = (live) => {
    const s = layout.spec;
    if (live) analyser.getByteFrequencyData(freq); else freq.fill(0);
    const bw = s.w / BARS;
    const grad = g.createLinearGradient(0, s.y - s.h, 0, s.y + s.h);
    grad.addColorStop(0, `rgba(${acc[0]},${acc[1]},${acc[2]},0.95)`);
    grad.addColorStop(0.5, 'rgba(255,255,255,0.9)');
    grad.addColorStop(1, `rgba(${acc[0]},${acc[1]},${acc[2]},0.35)`);
    g.fillStyle = grad;
    for (let i = 0; i < BARS; i++) {
      let m = 0;
      const a = barBins[i], b = Math.max(a + 1, barBins[i + 1]);
      for (let j = a; j < b && j < freq.length; j++) m = Math.max(m, freq[j]);
      const v = m / 255;
      barLevel[i] = Math.max(v, barLevel[i] * 0.85);
      const h = Math.max(s.h * 0.04, barLevel[i] * s.h);
      roundRect(g, s.x + i * bw + bw * 0.2, s.y - h, bw * 0.6, h * 1.6, bw * 0.3);
      g.fill();
    }
  };

  const drawBar = (t) => {
    const b = layout.bar;
    roundRect(g, b.x, b.y, b.w, b.h, b.h / 2);
    g.fillStyle = 'rgba(255,255,255,0.22)';
    g.fill();
    const f = clamp(t / dur, 0, 1);
    if (f > 0) {
      roundRect(g, b.x, b.y, Math.max(b.h, b.w * f), b.h, b.h / 2);
      g.fillStyle = `rgb(${acc[0]},${acc[1]},${acc[2]})`;
      g.fill();
    }
    g.font = `600 ${Math.round(b.px)}px ${COVER_FONT}`;
    g.fillStyle = 'rgba(255,255,255,0.75)';
    g.textBaseline = 'top';
    g.textAlign = 'left';
    g.fillText(fmt(t), b.x, b.y + b.h * 2.5);
    g.textAlign = 'right';
    g.fillText(fmt(dur), b.x + b.w, b.y + b.h * 2.5);
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
  };

  const drawFrame = (t, live = true) => {
    g.globalAlpha = 1;
    g.drawImage(bg, 0, 0);
    drawLyrics(t);
    drawSpectrum(live);
    drawBar(t);
  };

  drawFrame(0, false);

  // ---- recording ----
  const stream = new MediaStream([...canvas.captureStream(FPS).getVideoTracks(), ...dest.stream.getAudioTracks()]);
  cleanups.push(() => stream.getTracks().forEach((t) => t.stop()));
  const mimeType = pickVideoMime();
  const bits = { videoBitsPerSecond: Math.round(clamp(W * H * FPS * 0.1, 1.5e6, 16e6)), audioBitsPerSecond: 192000 };
  let rec;
  try {
    rec = new MediaRecorder(stream, mimeType ? { mimeType, ...bits } : bits);
  } catch (e) {
    cleanup();
    throw new Error('Could not start the video recorder: ' + (e && e.message ? e.message : e));
  }

  return new Promise((resolve, reject) => {
    const chunks = [];
    let finished = false, aborted = false, startAt = 0, lastDraw = -1;
    const wallStart = performance.now();
    const onAbort = () => {
      if (finished) return;
      aborted = true;
      finish();
    };
    if (signal) { signal.addEventListener('abort', onAbort); cleanups.push(() => signal.removeEventListener('abort', onAbort)); }

    function finish() {
      if (finished) return;
      finished = true;
      try { src.stop(); } catch { /* not started or already stopped */ }
      if (rec.state !== 'inactive') {
        try { rec.requestData(); } catch { /* ignore */ }
        rec.stop();
      } else rec.onstop();
    }

    rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    rec.onerror = (e) => {
      if (finished && !aborted) return;
      finished = true;
      cleanup();
      reject(new Error('Video recording failed: ' + ((e && e.error && e.error.message) || 'unknown error')));
    };
    rec.onstop = () => {
      cleanup();
      if (aborted) { reject(abortError()); return; }
      const type = (rec.mimeType || mimeType || 'video/webm').trim();
      const blob = new Blob(chunks, { type });
      if (!blob.size) { reject(new Error('The recorder produced an empty video. Keep the tab visible while exporting and try again.')); return; }
      onProgress && onProgress(1);
      resolve({ blob, mimeType: type, extension: /mp4/i.test(type) ? 'mp4' : 'webm' });
    };

    // Frame clock: requestAnimationFrame when the tab is visible, with a
    // setTimeout fallback (rAF is paused in hidden tabs and some headless
    // browsers). Frames are drawn at most at FPS.
    const schedule = (fn) => {
      let ran = false;
      const run = () => { if (!ran) { ran = true; fn(); } };
      if (typeof requestAnimationFrame === 'function' && document.visibilityState !== 'hidden') requestAnimationFrame(run);
      setTimeout(run, 1000 / FPS);
    };
    const tick = () => {
      if (finished) return;
      const t = clamp(ctxA.currentTime - startAt, 0, dur);
      if (t - lastDraw >= 0.9 / FPS || t >= dur) {
        lastDraw = t;
        drawFrame(t);
        onProgress && onProgress(clamp(t / dur, 0, 0.999));
      }
      // Watchdogs: audio clock stalled, or end reached without 'ended'.
      const wall = (performance.now() - wallStart) / 1000;
      if (ctxA.currentTime - startAt > dur + 1.5 || wall > dur * 2 + 15) { drawFrame(dur, false); finish(); return; }
      schedule(tick);
    };

    src.onended = () => {
      if (finished) return;
      // Let the encoder catch the last frames and the audio tail.
      setTimeout(() => { if (!finished) { drawFrame(dur, false); setTimeout(finish, 120); } }, 250);
    };

    try {
      rec.start(1000);
      startAt = ctxA.currentTime + 0.12;
      src.start(startAt);
    } catch (e) {
      finished = true;
      cleanup();
      reject(new Error('Could not start recording: ' + (e && e.message ? e.message : e)));
      return;
    }
    schedule(tick);
  });
}
