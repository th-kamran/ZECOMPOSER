// Free vocal remover and stem splitter for uploaded songs.
//
// Classic signal processing, no machine learning and no downloads:
//
//   1. Short-time Fourier transform (STFT): the song is cut into overlapping
//      windows (Hann, N = 4096 at 44.1/48 kHz, hop N/4) and each window is
//      turned into a spectrum with our own radix-2 FFT.
//   2. Vocals: lead vocals are almost always mixed in the centre, so in each
//      time-frequency bin we measure how alike the left and right channels
//      are (normalised cross-spectrum, +1 when L and R are identical). Bins
//      that are centred, inside the vocal band (~120 Hz to 8 kHz) and
//      harmonic (see 3.) go to the vocal stem through a soft mask applied to
//      the mid signal (L+R)/2. Instrumental = original - vocals.
//   3. Harmonic / percussive separation (Fitzgerald 2010): a median over
//      time keeps steady tones (harmonic), a median over frequency keeps
//      clicks and hits (percussive). Soft Wiener-like masks split the
//      instrumental into drums (percussive) and tonal parts; the tonal part
//      below ~180 Hz is the bass, the rest is "other".
//   4. Inverse FFT + overlap-add with exact window normalisation.
//
// Quality is what you can expect from DSP: good on typical studio mixes
// with a centred lead vocal, weaker on mono or very wide/reverb-heavy mixes.
// Centred bass and kick are partly kept out of the vocal stem by the band
// limit and the harmonic mask.
//
// Memory: the STFT is streamed. Only a ring of 17 spectra is kept in memory
// (for the median over time), so besides a few MB of scratch space the
// worker holds a copy of the input plus the stems: about
// (2 + 2 x stems) x seconds x sampleRate x 4 bytes at peak, e.g. ~530 MB
// for a 5-minute 44.1 kHz song split into 4 stems (the last stem reuses
// the input copy). Speed: ~20 s for 5 minutes / 4 stems in a slow VM.
//
// API
//   separate(channels, sampleRate, { stems = 2, onProgress, signal })
//       Runs in a module Web Worker (falls back to the main thread in small
//       slices if workers are unavailable). Returns a Promise of
//       { vocals: [L, R], instrumental: [L, R] }                 (stems = 2)
//       { vocals, drums, bass, other }  each [L, R]             (stems = 4)
//       plus `warning` (string) when the input is mono.
//   separateSync(channels, sampleRate, { stems, onProgress }) - same thing,
//       synchronously in the calling thread (tests, fallback).
//   MAX_SECONDS - longest input accepted (15 minutes).

export const MAX_SECONDS = 15 * 60;
const MONO_WARNING = 'This file is mono, so voice and instruments share the same position. Vocal isolation will be weak.';

// ---------------------------------------------------------------- FFT ------
// In-place iterative radix-2 complex FFT on separate re/im arrays.
class FFT {
  constructor(n) {
    if (n & (n - 1)) throw new Error('FFT size must be a power of two');
    this.n = n;
    this.rev = new Uint32Array(n);
    const bits = Math.log2(n);
    for (let i = 0; i < n; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      this.rev[i] = r;
    }
    this.cos = new Float64Array(n / 2);
    this.sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / n);
      this.sin[i] = Math.sin((2 * Math.PI * i) / n);
    }
  }

  // inverse = true computes the unscaled inverse transform (caller divides by n).
  run(re, im, inverse = false) {
    const n = this.n, rev = this.rev, cs = this.cos, sn = this.sin;
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    const sgn = inverse ? 1 : -1;
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1;
      const step = n / size;
      for (let start = 0; start < n; start += size) {
        for (let k = 0, tw = 0; k < half; k++, tw += step) {
          const wr = cs[tw], wi = sgn * sn[tw];
          const a = start + k, b = a + half;
          const xr = re[b] * wr - im[b] * wi;
          const xi = re[b] * wi + im[b] * wr;
          re[b] = re[a] - xr; im[b] = im[a] - xi;
          re[a] += xr; im[a] += xi;
        }
      }
    }
  }
}

// --------------------------------------------------------- selection -------
// Median of the first n values of `a` (a is scratch and gets reordered).
function median(a, n) {
  const k = n >> 1;
  let lo = 0, hi = n - 1;
  while (hi > lo) {
    // median-of-three pivot
    const mid = (lo + hi) >> 1;
    let p = a[mid];
    const x = a[lo], y = a[hi];
    if ((x <= p && p <= y) || (y <= p && p <= x)) { /* p */ } else if ((p <= x && x <= y) || (y <= x && x <= p)) p = x; else p = y;
    let i = lo, j = hi;
    while (i <= j) {
      while (a[i] < p) i++;
      while (a[j] > p) j--;
      if (i <= j) { const t = a[i]; a[i] = a[j]; a[j] = t; i++; j--; }
    }
    if (k <= j) hi = j; else if (k >= i) lo = i; else return a[k];
  }
  return a[k];
}

// Smooth 0..1 step between f0 and f1 (raised cosine).
function ramp(f, f0, f1) {
  if (f <= f0) return 0;
  if (f >= f1) return 1;
  return 0.5 - 0.5 * Math.cos((Math.PI * (f - f0)) / (f1 - f0));
}

// ------------------------------------------------------------ input --------
function prepareInput(channels, sampleRate) {
  if (!Array.isArray(channels) && !(channels && typeof channels.length === 'number')) throw new Error('separate(): channels must be an array of Float32Array');
  const list = Array.from(channels).filter(Boolean);
  if (!list.length) throw new Error('separate(): no audio channels were given');
  if (!(sampleRate > 0)) throw new Error('separate(): sampleRate must be a positive number');
  const len = list[0].length;
  if (len > MAX_SECONDS * sampleRate) {
    const secs = Math.ceil(len / sampleRate);
    throw new Error(`This song is ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} long. The stem splitter accepts up to ${MAX_SECONDS / 60} minutes; trim it first.`);
  }
  const L = list[0];
  let R = list.length > 1 ? list[1] : list[0];
  if (R.length !== len) throw new Error('separate(): channels have different lengths');
  let mono = list.length === 1 && len > 0;
  if (!mono) {
    // Dual-mono files (identical channels) behave like mono.
    let same = true, signal = false;
    for (let i = 0; i < len; i += 97) {
      if (L[i] !== R[i]) { same = false; break; }
      if (L[i] !== 0) signal = true;
    }
    mono = same && signal;
  }
  return { L, R, len, mono };
}

// ------------------------------------------------------------- core --------
// Generator that does all the work, yielding progress (0..1) every few
// frames so callers can report progress, yield to the UI or abort.
// reuseInput: the input arrays may be overwritten with the last stem
// (instrumental / other). Only used by the worker, which owns its copies.
export function* separateCore(channels, sampleRate, { stems = 2, reuseInput = false } = {}) {
  const { L, R, len, mono } = prepareInput(channels, sampleRate);
  const reuse = reuseInput && L !== R;
  const four = stems === 4;
  const out = {};
  const mk = () => [new Float32Array(len), new Float32Array(len)];
  out.vocals = mk();
  const drums = four ? mk() : null;
  const bass = four ? mk() : null;
  if (len === 0) {
    yield 1;
    return finish(out, L, R, len, drums, bass, four, mono, false);
  }

  const N = sampleRate > 32000 ? 4096 : 2048;
  const hop = N >> 2;
  const bins = N / 2 + 1;
  const fft = new FFT(N);
  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
  // Periodic Hann used for analysis and synthesis: sum of w^2 at hop N/4 is 1.5.
  const olaScale = 1 / (1.5 * N); // includes the 1/N of the inverse FFT

  // Per-bin weights
  const binHz = sampleRate / N;
  const band = new Float32Array(bins); // vocal band
  const low = new Float32Array(bins); // bass crossover (1 = bass)
  for (let k = 0; k < bins; k++) {
    const f = k * binHz;
    band[k] = ramp(f, 90, 160) * (1 - ramp(f, 7000, 11000));
    low[k] = 1 - ramp(f, 140, 220);
  }

  // Frames start at -N + hop so that every real sample is covered by exactly
  // four full windows (constant overlap-add gain).
  const first = -N + hop;
  const frames = Math.ceil((len - first) / hop);
  const KT = 17, HALF_T = KT >> 1; // median over time (frames)
  const KF = 17, HALF_F = KF >> 1; // median over frequency (bins)

  // Ring buffers for the KT most recent frames.
  const ringMag = Array.from({ length: KT }, () => new Float32Array(bins));
  const ringZ = Array.from({ length: KT }, () => new Float32Array(bins * 4)); // packed L,R spectra: [Lre, Lim, Rre, Rim] per bin
  const ringC = Array.from({ length: KT }, () => new Float32Array(bins)); // centre similarity

  const re = new Float64Array(N), im = new Float64Array(N);
  const re2 = new Float64Array(N), im2 = new Float64Array(N);
  const scratch = new Float32Array(Math.max(KT, KF));
  const medF = new Float32Array(bins);
  const sxx = new Float32Array(bins), syy = new Float32Array(bins), sxy = new Float32Array(bins);
  const vm = new Float32Array(bins), hm = new Float32Array(bins); // per-frame masks (4 stems)

  // Analyse frame f into ring slot f % KT.
  const analyse = (f) => {
    const slot = f % KT;
    const start = first + f * hop;
    for (let i = 0; i < N; i++) {
      const s = start + i;
      if (s >= 0 && s < len) { re[i] = L[s] * win[i]; im[i] = R[s] * win[i]; } else { re[i] = 0; im[i] = 0; }
    }
    fft.run(re, im); // one complex FFT for two real signals
    const Z = ringZ[slot], mag = ringMag[slot];
    for (let k = 0; k < bins; k++) {
      const nk = (N - k) & (N - 1);
      // Split: X_L = (Z[k] + conj Z[N-k]) / 2, X_R = (Z[k] - conj Z[N-k]) / 2i
      const lr = 0.5 * (re[k] + re[nk]), li = 0.5 * (im[k] - im[nk]);
      const rr = 0.5 * (im[k] + im[nk]), ri = -0.5 * (re[k] - re[nk]);
      Z[4 * k] = lr; Z[4 * k + 1] = li; Z[4 * k + 2] = rr; Z[4 * k + 3] = ri;
      sxx[k] = lr * lr + li * li;
      syy[k] = rr * rr + ri * ri;
      sxy[k] = lr * rr + li * ri; // Re(X_L * conj X_R)
      mag[k] = Math.sqrt(sxx[k]) + Math.sqrt(syy[k]);
    }
    // Centre similarity from spectra smoothed over 3 neighbouring bins:
    // 2 Re(L R*) / (|L|^2 + |R|^2) is +1 only when L == R (same level and phase).
    const C = ringC[slot];
    for (let k = 0; k < bins; k++) {
      const a = k > 0 ? k - 1 : k, b = k < bins - 1 ? k + 1 : k;
      const num = 2 * (sxy[a] + sxy[k] + sxy[b]);
      const den = sxx[a] + sxx[k] + sxx[b] + syy[a] + syy[k] + syy[b] + 1e-12;
      C[k] = num / den;
    }
  };

  // Overlap-add a frame's two real time signals (packed as one complex IFFT).
  const addFrame = (start, outA, outB) => {
    fft.run(re2, im2, true);
    for (let i = 0; i < N; i++) {
      const s = start + i;
      if (s < 0 || s >= len) continue;
      const w = win[i] * olaScale;
      outA[s] += re2[i] * w;
      outB[s] += im2[i] * w;
    }
  };
  // Put two Hermitian spectra A (left) and B (right) into re2/im2 as A + iB.
  const packSet = (k, ar, ai, br, bi) => {
    // bin k:  A + iB ; bin N-k: conj(A) + i conj(B)
    re2[k] = ar - bi; im2[k] = ai + br;
    if (k > 0 && k < N / 2) {
      const nk = N - k;
      re2[nk] = ar + bi; im2[nk] = -ai + br;
    }
  };

  // Process the frame in the middle of the ring.
  const synth = (f, newest) => {
    const slot = f % KT;
    const Z = ringZ[slot], C = ringC[slot], mag = ringMag[slot];
    const start = first + f * hop;
    const avail = Math.min(newest, f + HALF_T) - Math.max(0, f - HALF_T) + 1;
    const t0 = Math.max(0, f - HALF_T);

    // Median over frequency (percussive) for this frame.
    for (let k = 0; k < bins; k++) {
      const a = Math.max(0, k - HALF_F), b = Math.min(bins - 1, k + HALF_F);
      let n = 0;
      for (let j = a; j <= b; j++) scratch[n++] = mag[j];
      medF[k] = median(scratch, n);
    }

    re2.fill(0); im2.fill(0);
    for (let k = 0; k < bins; k++) {
      // Median over time (harmonic)
      let n = 0;
      for (let j = 0; j < avail; j++) scratch[n++] = ringMag[(t0 + j) % KT][k];
      const H = median(scratch, n);
      const P = medF[k];
      const H2 = H * H, P2 = P * P;
      const mH = (H2 + 1e-20) / (H2 + P2 + 2e-20); // 0..1, 1 = tonal

      // Vocal mask: centred x vocal band x mostly tonal.
      let c = C[k];
      c = c <= 0.55 ? 0 : (c - 0.55) / 0.45;
      c = c * c * (3 - 2 * c); // smoothstep
      const v = c * band[k] * (0.15 + 0.85 * mH);
      const lr = Z[4 * k], li = Z[4 * k + 1], rr = Z[4 * k + 2], ri = Z[4 * k + 3];
      const mr = 0.5 * (lr + rr) * v, mi = 0.5 * (li + ri) * v;
      // Vocals are identical in L and R (mask applied to the mid signal).
      packSet(k, mr, mi, mr, mi);
      if (four) { vm[k] = v; hm[k] = mH; }
    }
    addFrame(start, out.vocals[0], out.vocals[1]);

    if (four) {
      // Instrumental spectrum I = X - V; drums = (1 - mH) I; bass = mH * low * I
      re2.fill(0); im2.fill(0);
      for (let k = 0; k < bins; k++) {
        const half = 0.5 * vm[k];
        const lr = Z[4 * k], li = Z[4 * k + 1], rr = Z[4 * k + 2], ri = Z[4 * k + 3];
        const vr = (lr + rr) * half, vi = (li + ri) * half;
        const p = 1 - hm[k];
        packSet(k, (lr - vr) * p, (li - vi) * p, (rr - vr) * p, (ri - vi) * p);
      }
      addFrame(start, drums[0], drums[1]);
      re2.fill(0); im2.fill(0);
      for (let k = 0; k < bins; k++) {
        const w = hm[k] * low[k];
        if (w < 1e-6) continue;
        const half = 0.5 * vm[k];
        const lr = Z[4 * k], li = Z[4 * k + 1], rr = Z[4 * k + 2], ri = Z[4 * k + 3];
        const vr = (lr + rr) * half, vi = (li + ri) * half;
        packSet(k, (lr - vr) * w, (li - vi) * w, (rr - vr) * w, (ri - vi) * w);
      }
      addFrame(start, bass[0], bass[1]);
    }
  };

  // Stream: analyse frame f, synthesise frame f - HALF_T once its time
  // neighbourhood is in the ring.
  let done = 0;
  const every = Math.max(8, Math.floor(frames / 200));
  for (let f = 0; f < frames; f++) {
    analyse(f);
    const g = f - HALF_T;
    if (g >= 0) { synth(g, f); done++; }
    if (f % every === 0) yield (0.97 * done) / frames;
  }
  for (let g = Math.max(0, frames - HALF_T); g < frames; g++) { synth(g, frames - 1); done++; }
  yield 0.98;
  return finish(out, L, R, len, drums, bass, four, mono, reuse);
}

// Build the final result from the accumulated stems.
function finish(out, L, R, len, drums, bass, four, mono, reuse) {
  const [vL, vR] = out.vocals;
  sanitize(vL); sanitize(vR);
  const res = { vocals: out.vocals };
  if (!four) {
    const iL = reuse ? L : new Float32Array(len), iR = reuse ? R : new Float32Array(len);
    for (let i = 0; i < len; i++) { iL[i] = (L[i] || 0) - vL[i]; iR[i] = (R[i] || 0) - vR[i]; }
    res.instrumental = [iL, iR];
  } else {
    for (const s of [drums, bass]) { sanitize(s[0]); sanitize(s[1]); }
    const oL = reuse ? L : new Float32Array(len), oR = reuse ? R : new Float32Array(len);
    for (let i = 0; i < len; i++) {
      oL[i] = (L[i] || 0) - vL[i] - drums[0][i] - bass[0][i];
      oR[i] = (R[i] || 0) - vR[i] - drums[1][i] - bass[1][i];
    }
    res.drums = drums; res.bass = bass; res.other = [oL, oR];
  }
  if (mono) res.warning = MONO_WARNING;
  return res;
}

function sanitize(a) {
  for (let i = 0; i < a.length; i++) if (!Number.isFinite(a[i])) a[i] = 0;
}

// Run everything in the calling thread (blocks until done).
export function separateSync(channels, sampleRate, { stems = 2, onProgress } = {}) {
  const it = separateCore(channels, sampleRate, { stems });
  for (;;) {
    const r = it.next();
    if (r.done) { onProgress && onProgress(1); return r.value; }
    onProgress && onProgress(r.value);
  }
}

function abortError() {
  return typeof DOMException === 'function' ? new DOMException('Separation was cancelled', 'AbortError') : Object.assign(new Error('Separation was cancelled'), { name: 'AbortError' });
}

// Main-thread fallback that yields to the event loop between slices.
async function separateSliced(channels, sampleRate, { stems, onProgress, signal }) {
  const it = separateCore(channels, sampleRate, { stems });
  let last = performance.now();
  for (;;) {
    if (signal && signal.aborted) throw abortError();
    const r = it.next();
    if (r.done) { onProgress && onProgress(1); return r.value; }
    onProgress && onProgress(r.value);
    if (performance.now() - last > 40) { await new Promise((ok) => setTimeout(ok, 0)); last = performance.now(); }
  }
}

// Separate in a Web Worker. channels: [L, R] or [mono] Float32Arrays (they
// are copied, so the caller's arrays stay usable).
export async function separate(channels, sampleRate, { stems = 2, onProgress, signal } = {}) {
  if (stems !== 2 && stems !== 4) throw new Error('separate(): stems must be 2 or 4');
  // Validate early on the main thread so errors (length cap etc.) are immediate.
  const { len } = prepareInput(channels, sampleRate);
  if (signal && signal.aborted) throw abortError();
  if (typeof Worker !== 'function' || len === 0) return separateSliced(channels, sampleRate, { stems, onProgress, signal });

  let worker;
  try {
    worker = new Worker(new URL('./separate-worker.js', import.meta.url), { type: 'module' });
  } catch {
    return separateSliced(channels, sampleRate, { stems, onProgress, signal });
  }
  const list = Array.from(channels).filter(Boolean).slice(0, 2).map((c) => c.slice()); // copies
  return new Promise((resolve, reject) => {
    let settled = false;
    const end = () => { settled = true; worker.terminate(); signal && signal.removeEventListener('abort', onAbort); };
    const onAbort = () => { if (!settled) { end(); reject(abortError()); } };
    signal && signal.addEventListener('abort', onAbort);
    worker.onmessage = (e) => {
      const m = e.data || {};
      if (m.type === 'progress') { onProgress && onProgress(m.value); return; }
      if (settled) return;
      end();
      if (m.type === 'done') { onProgress && onProgress(1); resolve(m.result); } else reject(new Error(m.message || 'Separation failed'));
    };
    worker.onerror = (e) => {
      if (settled) return;
      end();
      // Module workers are not supported in some older browsers: fall back.
      separateSliced(channels, sampleRate, { stems, onProgress, signal }).then(resolve, reject);
      e.preventDefault && e.preventDefault();
    };
    worker.postMessage({ channels: list, sampleRate, stems }, list.map((c) => c.buffer));
  });
}
