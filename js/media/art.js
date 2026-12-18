// Generative cover art for songs, drawn on a 2D canvas. No images or
// downloads: a soft "gradient mesh" of blurred colour blobs (the warm
// peach / pink / blue look of modern landing pages) tinted by the genre
// colour, a seeded abstract motif, film grain and the title in bold type.
//
//   drawCover(canvas, { title, subtitle, genre, mood, seed, color, size = 1024 })
//       Draws onto an HTMLCanvasElement or OffscreenCanvas (resized to
//       size x size). Same options + seed => same picture.
//   coverBlob(opts)             -> Promise<Blob> (image/png)
//   coverDataUrl(opts, px = 256) -> data: URL for small thumbnails
//
// Text: wrapped to at most 3 lines and shrunk to fit; anything that still
// does not fit ends with an ellipsis. Wrapping works on words and, for very
// long words or scripts without spaces, on user-perceived characters, so
// Devanagari conjuncts and emoji are never split in half.

import { GENRES } from '../core/theory.js';
import { Rng, hashString } from '../core/rng.js';

export const COVER_FONT = '"Plus Jakarta Sans", "Inter", system-ui, -apple-system, "Segoe UI", sans-serif';

// ------------------------------------------------------------- colours ------
function parseColor(c) {
  if (typeof c !== 'string') return null;
  const m = c.trim().match(/^#?([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!m) return null;
  let h = m[1];
  if (h.length === 3) h = h.split('').map((x) => x + x).join('');
  const n = parseInt(h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHsl([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
  }
  return [h, s, l];
}

function hslToRgb(h, s, l) {
  h = ((h % 360) + 360) % 360;
  s = Math.max(0, Math.min(1, s));
  l = Math.max(0, Math.min(1, l));
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
const rgba = (c, a = 1) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;

function resolveGenre(genre) {
  if (!genre) return null;
  const g = String(genre).toLowerCase().trim();
  if (GENRES[g]) return { key: g, ...GENRES[g] };
  for (const [key, v] of Object.entries(GENRES)) if (v.name && v.name.toLowerCase() === g) return { key, ...v };
  for (const [key, v] of Object.entries(GENRES)) if (v.name && v.name.toLowerCase().includes(g)) return { key, ...v };
  return null;
}

// --------------------------------------------------------------- text -------
const segmenter = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
export function graphemes(s) {
  return segmenter ? Array.from(segmenter.segment(s), (x) => x.segment) : Array.from(s);
}

// Shorten `s` with an ellipsis until it fits maxW.
export function ellipsize(ctx, s, maxW) {
  if (ctx.measureText(s).width <= maxW) return s;
  const g = graphemes(s.trimEnd());
  while (g.length && ctx.measureText(g.join('').trimEnd() + '…').width > maxW) g.pop();
  return g.join('').trimEnd() + '…';
}

// Greedy word wrap; words wider than maxW are broken between graphemes
// (the returned array then has .broke = true).
export function wrapText(ctx, text, maxW) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = '';
  let broke = false;
  const push = (w) => {
    const test = cur ? cur + ' ' + w : w;
    if (ctx.measureText(test).width <= maxW) { cur = test; return; }
    if (cur) lines.push(cur);
    cur = '';
    if (ctx.measureText(w).width <= maxW) { cur = w; return; }
    // Break a long word
    broke = true;
    let part = '';
    for (const ch of graphemes(w)) {
      if (part && ctx.measureText(part + ch).width > maxW) { lines.push(part); part = ch; } else part += ch;
    }
    cur = part;
  };
  for (const w of words) push(w);
  if (cur) lines.push(cur);
  lines.broke = broke;
  return lines;
}

// Find the largest font size (from maxPx down to minPx) where text fits in
// maxLines lines of width maxW. Returns { px, lines }.
export function fitText(ctx, text, { maxW, maxLines, maxPx, minPx, weight = 800, font = COVER_FONT }) {
  // First try without breaking any word, then allow breaks inside long words.
  for (const allowBreak of [false, true]) {
    for (let px = Math.round(maxPx); px >= minPx; px = Math.min(px - 1, Math.floor(px * 0.93))) {
      ctx.font = `${weight} ${px}px ${font}`;
      const lines = wrapText(ctx, text, maxW);
      if (lines.length <= maxLines && (allowBreak || !lines.broke)) return { px, lines };
    }
  }
  const px = Math.max(1, Math.round(minPx));
  ctx.font = `${weight} ${px}px ${font}`;
  let lines = wrapText(ctx, text, maxW);
  if (lines.length > maxLines) {
    const rest = lines.slice(maxLines - 1).join(' ');
    lines = lines.slice(0, maxLines - 1).concat(ellipsize(ctx, rest, maxW));
  }
  return { px, lines };
}

// -------------------------------------------------------------- motifs ------
function motifRings(ctx, S, rng, ink) {
  const cx = S * rng.range(0.3, 0.75), cy = S * rng.range(0.22, 0.45);
  const n = rng.int(6, 12);
  const step = S * rng.range(0.035, 0.06);
  for (let i = 0; i < n; i++) {
    ctx.beginPath();
    ctx.arc(cx, cy, step * (i + 1) + S * 0.02, 0, Math.PI * 2);
    ctx.lineWidth = S * (i % 3 === 0 ? 0.008 : 0.003);
    ctx.strokeStyle = rgba(ink, 0.5 * (1 - i / (n + 2)));
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.arc(cx, cy, S * 0.018, 0, Math.PI * 2);
  ctx.fillStyle = rgba(ink, 0.7);
  ctx.fill();
}

function motifBars(ctx, S, rng, ink) {
  const n = rng.int(36, 64);
  const y = S * rng.range(0.3, 0.42);
  const w = (S * 0.84) / n;
  const ph = [rng.range(0, 6), rng.range(0, 6), rng.range(0, 6)];
  const fr = [rng.range(1, 3), rng.range(4, 8), rng.range(9, 15)];
  ctx.lineCap = 'round';
  ctx.lineWidth = w * 0.55;
  for (let i = 0; i < n; i++) {
    const x = i / (n - 1);
    let a = 0;
    for (let k = 0; k < 3; k++) a += Math.sin(x * fr[k] + ph[k]) / (k + 1);
    const env = Math.sin(Math.PI * x) ** 0.7;
    const h = S * (0.02 + 0.13 * Math.abs(a) * env + 0.03 * rng.next());
    const px = S * 0.08 + i * w + w / 2;
    ctx.strokeStyle = rgba(ink, 0.35 + 0.35 * env);
    ctx.beginPath();
    ctx.moveTo(px, y - h);
    ctx.lineTo(px, y + h);
    ctx.stroke();
  }
}

function motifMountains(ctx, S, rng, ink, base, dark) {
  const layers = rng.int(3, 5);
  for (let l = 0; l < layers; l++) {
    const y0 = S * (0.3 + l * 0.07);
    const amp = S * rng.range(0.04, 0.1);
    const f1 = rng.range(1.5, 3.5), f2 = rng.range(5, 9), p1 = rng.range(0, 6), p2 = rng.range(0, 6);
    ctx.beginPath();
    ctx.moveTo(0, S);
    for (let i = 0; i <= 64; i++) {
      const x = i / 64;
      const y = y0 - amp * (Math.sin(x * f1 * Math.PI + p1) * 0.7 + Math.abs(Math.sin(x * f2 + p2)) * 0.5);
      ctx.lineTo(x * S, y);
    }
    ctx.lineTo(S, S);
    ctx.closePath();
    const t = (l + 1) / (layers + 1);
    const c = dark ? mix(base, [10, 10, 20], 0.3 + 0.5 * t) : mix(base, [255, 255, 255], 0.75 - 0.5 * t);
    ctx.fillStyle = rgba(c, 0.35 + 0.15 * t);
    ctx.fill();
  }
  // sun / moon
  ctx.beginPath();
  ctx.arc(S * rng.range(0.25, 0.75), S * rng.range(0.14, 0.24), S * rng.range(0.05, 0.09), 0, Math.PI * 2);
  ctx.fillStyle = rgba(ink, 0.55);
  ctx.fill();
}

function motifDots(ctx, S, rng, ink) {
  const cols = rng.int(9, 15);
  const gap = (S * 0.84) / cols;
  const rows = Math.ceil((S * 0.5) / gap);
  const cx = rng.range(0.2, 0.8), cy = rng.range(0.1, 0.4), freq = rng.range(6, 14);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = S * 0.08 + gap * (c + 0.5), y = S * 0.07 + gap * (r + 0.5);
      const d = Math.hypot(x / S - cx, y / S - cy);
      const k = 0.5 + 0.5 * Math.cos(d * freq);
      ctx.beginPath();
      ctx.arc(x, y, gap * (0.08 + 0.3 * k), 0, Math.PI * 2);
      ctx.fillStyle = rgba(ink, 0.2 + 0.45 * k);
      ctx.fill();
    }
  }
}

function motifCurves(ctx, S, rng, ink) {
  const n = rng.int(12, 26);
  const f = rng.range(1.5, 3.5), ph = rng.range(0, 6), tilt = rng.range(-0.2, 0.2);
  ctx.lineWidth = S * 0.0035;
  for (let i = 0; i < n; i++) {
    const off = i / n;
    ctx.beginPath();
    for (let j = 0; j <= 80; j++) {
      const x = j / 80;
      const y = 0.15 + off * 0.45 + tilt * x + 0.07 * Math.sin(x * f * Math.PI + ph + off * 2.5) * (0.6 + off);
      if (j === 0) ctx.moveTo(x * S, y * S); else ctx.lineTo(x * S, y * S);
    }
    ctx.strokeStyle = rgba(ink, 0.15 + 0.4 * Math.sin(Math.PI * off));
    ctx.stroke();
  }
}

const MOTIFS = [motifRings, motifBars, motifMountains, motifDots, motifCurves];

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// ---------------------------------------------------------------- draw ------
export function drawCover(canvas, opts = {}) {
  const { title = '', subtitle = '', genre = '', mood = '', seed, color, size = 1024 } = opts;
  const S = Math.max(16, Math.min(4096, Math.round(Number(size) || 1024)));
  canvas.width = S;
  canvas.height = S;
  const ctx = canvas.getContext('2d');
  const titleText = String(title || '').trim() || 'Untitled';
  const g = resolveGenre(genre);
  const seedNum = seed === undefined || seed === null || seed === '' ? hashString(`${titleText}|${genre}|${mood}`) : typeof seed === 'number' ? seed : hashString(String(seed));
  const rng = new Rng(seedNum);

  const base = parseColor(color) || parseColor(g && g.color) || hslToRgb(rng.range(0, 360), 0.75, 0.55);
  const [h, s] = rgbToHsl(base);
  const moodStr = `${mood} ${g ? g.key : genre}`.toLowerCase();
  const dark = /dark|night|sad|moody|melanch|horror|sinister|aggress|intense|lonely|trap|techno|cinematic/.test(moodStr) ? rng.chance(0.8) : rng.chance(0.18);

  // 1. Background wash
  const paper = dark ? mix(base, [10, 9, 18], 0.86) : mix(base, [255, 248, 242], 0.86);
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  ctx.fillStyle = rgba(paper);
  ctx.fillRect(0, 0, S, S);

  // 2. Gradient-mesh blobs: genre colour, neighbours, complement and the
  //    warm peach / pink / sky-blue trio.
  const sat = Math.max(0.55, s);
  const palette = [
    base,
    hslToRgb(h + 32, sat, 0.62),
    hslToRgb(h - 38, sat, 0.6),
    hslToRgb(h + 180, sat * 0.8, 0.7),
    [255, 179, 138], // peach
    [255, 143, 177], // pink
    [138, 182, 255], // blue
  ];
  const blobs = rng.int(6, 9);
  ctx.globalCompositeOperation = dark ? 'screen' : 'source-over';
  for (let i = 0; i < blobs; i++) {
    const c = i < 2 ? palette[i] : rng.pick(palette);
    const x = S * rng.range(-0.15, 1.15), y = S * rng.range(-0.15, 1.15);
    const r = S * rng.range(0.35, 0.8);
    const gr = ctx.createRadialGradient(x, y, 0, x, y, r);
    const a = dark ? rng.range(0.35, 0.6) : rng.range(0.55, 0.9);
    gr.addColorStop(0, rgba(c, a));
    gr.addColorStop(0.5, rgba(c, a * 0.45));
    gr.addColorStop(1, rgba(c, 0));
    ctx.fillStyle = gr;
    ctx.fillRect(0, 0, S, S);
  }
  ctx.globalCompositeOperation = 'source-over';

  // 3. Motif
  const motifInk = dark ? [255, 255, 255] : rng.chance(0.5) ? [255, 255, 255] : mix(base, [20, 16, 30], 0.35);
  ctx.save();
  MOTIFS[rng.int(0, MOTIFS.length - 1)](ctx, S, rng, motifInk, base, dark);
  ctx.restore();

  // 4. Legibility scrim behind the text area
  const scrim = ctx.createLinearGradient(0, S * 0.45, 0, S);
  scrim.addColorStop(0, rgba(paper, 0));
  scrim.addColorStop(1, rgba(paper, dark ? 0.7 : 0.55));
  ctx.fillStyle = scrim;
  ctx.fillRect(0, S * 0.45, S, S * 0.55);

  // 5. Grain
  addGrain(ctx, S, seedNum, dark ? 14 : 10);

  // 6. Type
  const textColor = dark ? [255, 255, 255] : [20, 17, 28];
  const pad = S * 0.075;
  const maxW = S - pad * 2;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  const fit = fitText(ctx, titleText, { maxW, maxLines: 3, maxPx: S * 0.15, minPx: S * 0.045 });
  ctx.font = `800 ${fit.px}px ${COVER_FONT}`;
  const lh = fit.px * 1.04;
  let y = S - pad - (fit.lines.length - 1) * lh;
  const titleTop = y - fit.px * 0.8;
  ctx.fillStyle = rgba(textColor);
  ctx.shadowColor = dark ? 'rgba(0,0,0,0.35)' : 'rgba(255,255,255,0.25)';
  ctx.shadowBlur = S * 0.01;
  for (const line of fit.lines) { ctx.fillText(line, pad, y); y += lh; }
  ctx.shadowBlur = 0;
  ctx.shadowColor = 'transparent';

  const sub = String(subtitle || '').trim();
  if (sub) {
    const px = Math.round(S * 0.032);
    ctx.font = `600 ${px}px ${COVER_FONT}`;
    if ('letterSpacing' in ctx) ctx.letterSpacing = `${(px * 0.12).toFixed(1)}px`;
    ctx.fillStyle = rgba(textColor, 0.72);
    ctx.fillText(ellipsize(ctx, sub.toUpperCase(), maxW), pad, titleTop - px * 0.9);
    if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
  }

  // Genre pill, top left
  const tag = g ? g.name : String(genre || '').trim();
  if (tag) {
    const px = Math.round(S * 0.026);
    ctx.font = `700 ${px}px ${COVER_FONT}`;
    const label = ellipsize(ctx, tag, S * 0.5);
    const w = ctx.measureText(label).width + px * 1.6, hh = px * 2;
    roundRect(ctx, pad, pad, w, hh, hh / 2);
    ctx.fillStyle = dark ? 'rgba(255,255,255,0.14)' : 'rgba(255,255,255,0.55)';
    ctx.fill();
    ctx.fillStyle = rgba(textColor, 0.85);
    ctx.fillText(label, pad + px * 0.8, pad + hh * 0.68);
  }
  return canvas;
}

// Deterministic film grain (cheap LCG, seeded).
function addGrain(ctx, S, seed, amount) {
  let img;
  try { img = ctx.getImageData(0, 0, S, S); } catch { return; }
  const d = img.data;
  let x = (seed ^ 0x9e3779b9) >>> 0 || 1;
  for (let i = 0; i < d.length; i += 4) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    const n = ((x >>> 24) / 255 - 0.5) * 2 * amount;
    d[i] += n; d[i + 1] += n; d[i + 2] += n; // Uint8ClampedArray clamps
  }
  ctx.putImageData(img, 0, 0);
}

async function fontsReady() {
  try {
    if (typeof document !== 'undefined' && document.fonts && document.fonts.load) {
      await Promise.race([document.fonts.load(`800 64px ${COVER_FONT}`), new Promise((ok) => setTimeout(ok, 1500))]);
    }
  } catch { /* fall back to system fonts */ }
}

export async function coverBlob(opts = {}) {
  await fontsReady();
  const size = Math.max(16, Math.min(4096, Math.round(Number(opts.size) || 1024)));
  if (typeof OffscreenCanvas === 'function') {
    const c = new OffscreenCanvas(size, size);
    if (c.getContext('2d')) {
      drawCover(c, { ...opts, size });
      return c.convertToBlob({ type: 'image/png' });
    }
  }
  if (typeof document === 'undefined') throw new Error('coverBlob(): no canvas available in this environment');
  const c = document.createElement('canvas');
  drawCover(c, { ...opts, size });
  return new Promise((ok, fail) => c.toBlob((b) => (b ? ok(b) : fail(new Error('Could not encode the cover image'))), 'image/png'));
}

export function coverDataUrl(opts = {}, px = 256) {
  if (typeof document === 'undefined') throw new Error('coverDataUrl(): needs a DOM canvas');
  const c = document.createElement('canvas');
  drawCover(c, { ...opts, size: px });
  return c.toDataURL('image/png');
}
