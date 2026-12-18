// Renders a score to audio offline (faster than real time). Each stem goes to
// its own pair of output channels, so drums, bass, harmony, melody and vocals
// come out as separate tracks in a single pass.

import { Kit } from './instruments.js';
import { sing } from './vocals.js';
import { Rng } from '../core/rng.js';
import { abortError } from './render-queue.js';

export const STEMS = ['drums', 'bass', 'harmony', 'melody', 'vocals'];
export const STEM_LABELS = { drums: 'Drums', bass: 'Bass', harmony: 'Chords & pads', melody: 'Melody', vocals: 'Vocals' };
const TARGET = { drums: 1, bass: 0.8, harmony: 0.55, melody: 0.5, vocals: 0.95 };
const SEND = { drums: 0.06, bass: 0, harmony: 0.28, melody: 0.25, vocals: 0.3 };
const LEAD_IN = 0.05;

function impulse(ctx, seconds, decay, seed) {
  const r = new Rng(seed);
  const len = Math.floor(ctx.sampleRate * seconds);
  const b = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = b.getChannelData(c);
    for (let i = 0; i < len; i++) d[i] = (r.next() * 2 - 1) * Math.pow(1 - i / len, decay);
  }
  return b;
}

// signal (optional AbortSignal) cancels the render: the promise rejects with
// an AbortError at once. The context is then cut off from its output and
// resumed, so it runs to its end on silence in a fraction of a second and is
// freed. A context left suspended for good is never garbage collected in
// Chrome: it would keep its whole output buffer (up to ~1 GB) alive.
export async function renderScore(score, { sampleRate = 44100, onProgress, signal } = {}) {
  if (signal?.aborted) throw abortError(signal);
  const spec = score.spec;
  const g = score.genre || {};
  const secPerBeat = 60 / score.bpm;
  const seconds = score.seconds + LEAD_IN + 3;
  const channels = STEMS.length * 2;
  const ctx = new OfflineAudioContext({ numberOfChannels: channels, length: Math.ceil(seconds * sampleRate), sampleRate });
  ctx.destination.channelInterpretation = 'discrete';
  ctx.destination.channelCountMode = 'explicit';
  ctx.destination.channelCount = channels;
  const kit = new Kit(ctx, spec.seed);
  const merger = ctx.createChannelMerger(channels);
  merger.connect(ctx.destination);

  const wet = g.sparse || spec.genre === 'cinematic' || spec.genre === 'ambient' ? 1.8 : g.lofi ? 1.3 : 1;
  const buses = {};
  STEMS.forEach((stem, i) => {
    const bus = ctx.createGain();
    let tail = bus;
    if (g.lofi) {
      const lp = kit.filter('lowpass', 5200, 0.5);
      tail.connect(lp); tail = lp;
    }
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = stem === 'drums' ? -14 : -18;
    comp.ratio.value = 3;
    comp.attack.value = 0.01;
    comp.release.value = 0.2;
    tail.connect(comp);
    const split = ctx.createChannelSplitter(2);
    comp.connect(split);
    split.connect(merger, 0, i * 2);
    split.connect(merger, 1, i * 2 + 1);
    if (SEND[stem]) {
      const send = kit.gain(SEND[stem] * wet);
      const conv = ctx.createConvolver();
      conv.buffer = impulse(ctx, g.sparse ? 3.5 : 2.2, 3, spec.seed + i);
      bus.connect(send).connect(conv).connect(comp);
    }
    if (stem === 'melody' || stem === 'vocals') {
      const d = ctx.createDelay(2);
      d.delayTime.value = Math.min(1.9, secPerBeat * 0.75);
      const fb = kit.gain(0.28);
      const s = kit.gain(stem === 'vocals' ? 0.12 : 0.16);
      const hp = kit.filter('highpass', 500);
      bus.connect(s).connect(hp).connect(d);
      d.connect(fb).connect(d);
      d.connect(comp);
    }
    buses[stem] = bus;
  });

  // Every note becomes a handful of nodes. Browsers process every connected
  // node on every block, so instead of building the whole song up front we
  // add notes just in time: the render pauses every WINDOW seconds and the
  // next stretch of notes is created then. This keeps rendering fast.
  const events = [];
  for (const tr of score.tracks) {
    const pan = ctx.createStereoPanner();
    pan.pan.value = tr.pan || 0;
    const tg = kit.gain(tr.gain ?? 1);
    tg.connect(pan).connect(buses[tr.stem] || buses.melody);
    for (const n of tr.notes) events.push({ tr, tg, n, t: LEAD_IN + n.t * secPerBeat });
  }
  events.sort((a, b) => a.t - b.t);
  const WINDOW = 1.5;
  let next = 0;
  const scheduleUntil = (limit) => {
    while (next < events.length && events[next].t < limit) {
      const { tr, tg, n, t } = events[next++];
      const dur = Math.max(0.03, n.d * secPerBeat);
      if (tr.inst === 'voice') sing(kit, tg, t, dur, n.m, n.v, n, spec.voice);
      else kit.play(tr.inst, tg, t, dur, n.m, n.v, { ...n, seconds: dur, beatSec: secPerBeat });
    }
  };
  scheduleUntil(WINDOW);
  const step = (k) => {
    const at = k * WINDOW - 0.2;
    if (at >= seconds - 0.1 || next >= events.length) return;
    ctx.suspend(at).then(() => {
      // Cancelled: schedule nothing more, cut the output and let the
      // context run out (see above).
      if (signal?.aborted) { events.length = 0; drain(); return; }
      scheduleUntil((k + 1) * WINDOW);
      onProgress && onProgress(0.05 + 0.85 * (at / seconds));
      step(k + 1);
      ctx.resume();
    });
  };
  // Called on abort and again at any suspend point reached afterwards (one
  // may already be registered), so it must resume every time.
  let cut = false;
  const drain = () => {
    if (!cut) { cut = true; try { merger.disconnect(); } catch { /* already */ } }
    ctx.resume().catch(() => {});
  };
  step(1);

  const rendering = ctx.startRendering();
  rendering.catch(() => {}); // after a cancel nobody awaits it
  let onAbort = null;
  const cancelled = signal && new Promise((_, reject) => {
    onAbort = () => { reject(abortError(signal)); drain(); };
    signal.addEventListener('abort', onAbort, { once: true });
  });
  let rendered;
  try {
    rendered = await (cancelled ? Promise.race([rendering, cancelled]) : rendering);
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
  onProgress && onProgress(0.92);
  return mixdown(rendered, score);
}

// Balance stems by loudness, sum, and limit the mix.
export function mixdown(buffer, score) {
  const sr = buffer.sampleRate;
  const len = buffer.length;
  const stems = {};
  const levels = {};
  STEMS.forEach((stem, i) => {
    const L = buffer.getChannelData(i * 2);
    const R = buffer.getChannelData(i * 2 + 1);
    // Loudness over active parts only (ignore silence)
    const win = 4096;
    let sum = 0, n = 0;
    for (let s = 0; s + win < len; s += win) {
      let e = 0;
      for (let j = s; j < s + win; j += 4) e += L[j] * L[j] + R[j] * R[j];
      e /= win / 2;
      if (e > 1e-7) { sum += e; n++; }
    }
    const rms = n ? Math.sqrt(sum / n) : 0;
    levels[stem] = rms;
    stems[stem] = [L, R];
  });
  const present = STEMS.filter((s) => levels[s] > 1e-5);
  for (const s of present) {
    const k = TARGET[s] * 0.18 / levels[s];
    const [L, R] = stems[s];
    for (let i = 0; i < len; i++) { L[i] *= k; R[i] *= k; }
  }
  const mixL = new Float32Array(len), mixR = new Float32Array(len);
  for (const s of present) {
    const [L, R] = stems[s];
    for (let i = 0; i < len; i++) { mixL[i] += L[i]; mixR[i] += R[i]; }
  }
  // Find a robust peak and set the master gain from it
  const sample = [];
  for (let i = 0; i < len; i += 37) sample.push(Math.max(Math.abs(mixL[i]), Math.abs(mixR[i])));
  sample.sort((a, b) => a - b);
  const p = sample[Math.floor(sample.length * 0.999)] || 1;
  const master = 0.92 / Math.max(p, 1e-4);
  const soft = (x) => {
    const a = Math.abs(x);
    if (a < 0.85) return x;
    return Math.sign(x) * (0.85 + 0.14 * Math.tanh((a - 0.85) / 0.14));
  };
  for (let i = 0; i < len; i++) { mixL[i] = soft(mixL[i] * master); mixR[i] = soft(mixR[i] * master); }
  for (const s of present) {
    const [L, R] = stems[s];
    for (let i = 0; i < len; i++) { L[i] = soft(L[i] * master); R[i] = soft(R[i] * master); }
  }
  // Fade out the tail
  const fade = Math.floor(sr * 1.5);
  for (let i = 0; i < fade; i++) { const k = 1 - i / fade; const j = len - fade + i; mixL[j] *= k; mixR[j] *= k; for (const s of present) { stems[s][0][j] *= k; stems[s][1][j] *= k; } }
  const used = {};
  for (const s of present) used[s] = stems[s];
  return { sampleRate: sr, length: len, mix: [mixL, mixR], stems: used, duration: len / sr };
}

export function toAudioBuffer(ctx, channels, sampleRate) {
  const b = ctx.createBuffer(channels.length, channels[0].length, sampleRate);
  channels.forEach((c, i) => b.copyToChannel(c, i));
  return b;
}
