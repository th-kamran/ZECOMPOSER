// Synthesized instruments built from Web Audio nodes. No samples, no
// downloads: every sound is generated in the browser.

import { midiToFreq } from '../core/theory.js';
import { Rng } from '../core/rng.js';

export class Kit {
  constructor(ctx, seed = 1) {
    this.ctx = ctx;
    this.rng = new Rng(seed);
    this.sr = ctx.sampleRate;
    this.noise = this.makeNoise(3);
    this.ksCache = new Map();
    this.waves = {};
  }

  makeNoise(seconds) {
    const b = this.ctx.createBuffer(1, Math.floor(this.sr * seconds), this.sr);
    const d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = this.rng.next() * 2 - 1;
    return b;
  }

  wave(name) {
    if (this.waves[name]) return this.waves[name];
    const harm = {
      piano: [0, 1, 0.55, 0.32, 0.22, 0.12, 0.09, 0.05, 0.04, 0.02],
      organ: [0, 1, 0.8, 0.5, 0.6, 0.2, 0.3, 0, 0.2],
      voice: Array.from({ length: 40 }, (_, i) => (i === 0 ? 0 : 1 / Math.pow(i, 1.1))),
      reed: [0, 1, 0.2, 0.7, 0.15, 0.5, 0.1, 0.3, 0.05, 0.2],
    }[name];
    const real = new Float32Array(harm.length);
    const imag = Float32Array.from(harm);
    return (this.waves[name] = this.ctx.createPeriodicWave(real, imag));
  }

  // ---- helpers ----
  env(g, t, { a = 0.005, peak = 1, d = 0.1, s = 0.6, dur = 0.5, r = 0.1 }) {
    const p = g.gain;
    p.setValueAtTime(0.0001, t);
    p.linearRampToValueAtTime(peak, t + a);
    p.setTargetAtTime(Math.max(0.0001, peak * s), t + a, d / 3 + 1e-4);
    const end = t + Math.max(dur, a + 0.01);
    p.setTargetAtTime(0.0001, end, r / 3 + 1e-4);
    return end + r * 2;
  }

  decayEnv(g, t, peak, decay, dur, release = 0.08) {
    const p = g.gain;
    p.setValueAtTime(0.0001, t);
    p.linearRampToValueAtTime(peak, t + 0.004);
    p.setTargetAtTime(0.0001, t + 0.004, decay / 4);
    const end = t + dur;
    p.setTargetAtTime(0.0001, end, release / 3);
    return end + release * 2;
  }

  osc(type, freq, t, stop, detune = 0) {
    const o = this.ctx.createOscillator();
    if (typeof type === 'string' && ['sine', 'square', 'sawtooth', 'triangle'].includes(type)) o.type = type;
    else o.setPeriodicWave(this.wave(type));
    o.frequency.setValueAtTime(freq, t);
    o.detune.value = detune;
    o.start(t);
    o.stop(stop);
    return o;
  }

  noiseSrc(t, stop) {
    const s = this.ctx.createBufferSource();
    s.buffer = this.noise;
    s.loop = true;
    s.start(t, this.rng.next() * 2);
    s.stop(stop);
    return s;
  }

  filter(type, freq, q = 0.7) {
    const f = this.ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    return f;
  }

  gain(v = 1) {
    const g = this.ctx.createGain();
    g.gain.value = v;
    return g;
  }

  shaper(amount = 2) {
    const w = this.ctx.createWaveShaper();
    const n = 1024;
    const c = new Float32Array(n);
    for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; c[i] = Math.tanh(x * amount) / Math.tanh(amount); }
    w.curve = c;
    return w;
  }

  // Karplus-Strong plucked string, rendered once per pitch and reused.
  ks(midi, { seconds = 2.2, damp = 0.996, bright = 0.5, buzz = 0 } = {}) {
    const key = `${midi}|${damp}|${bright}|${buzz}`;
    if (this.ksCache.has(key)) return this.ksCache.get(key);
    const f = midiToFreq(midi);
    const N = Math.max(2, Math.round(this.sr / f - 0.5));
    const len = Math.floor(this.sr * seconds);
    const buf = this.ctx.createBuffer(1, len, this.sr);
    const out = buf.getChannelData(0);
    const line = new Float32Array(N);
    const r = new Rng(midi * 7919 + 13);
    let lp = 0;
    for (let i = 0; i < N; i++) { const x = r.next() * 2 - 1; lp = lp + bright * (x - lp); line[i] = lp; }
    let idx = 0, prev = 0;
    for (let i = 0; i < len; i++) {
      const cur = line[idx];
      let v = damp * 0.5 * (cur + prev);
      if (buzz) v = v > buzz ? buzz + (v - buzz) * 0.3 : v;
      prev = cur;
      line[idx] = v;
      out[i] = cur;
      idx = (idx + 1) % N;
    }
    const actual = this.sr / (N + 0.5);
    const res = { buf, rate: f / actual };
    this.ksCache.set(key, res);
    return res;
  }

  // ---- play a note ----
  play(inst, out, t, dur, midi, vel = 0.8, opts = {}) {
    const fn = this[inst] || this.pluck;
    return fn.call(this, out, t, dur, midi, vel, opts);
  }

  // ===== Drums =====
  kick(out, t, dur, m, vel) {
    const o = this.osc('sine', 150, t, t + 0.6);
    o.frequency.exponentialRampToValueAtTime(46, t + 0.12);
    const g = this.gain(0);
    this.decayEnv(g, t, vel * 1.1, 0.5, 0.5, 0.05);
    o.connect(g).connect(out);
    const n = this.noiseSrc(t, t + 0.02);
    const hp = this.filter('highpass', 2500);
    const ng = this.gain(0);
    this.decayEnv(ng, t, vel * 0.25, 0.012, 0.015, 0.005);
    n.connect(hp).connect(ng).connect(out);
  }
  snare(out, t, dur, m, vel) {
    const n = this.noiseSrc(t, t + 0.35);
    const f = this.filter('highpass', 1300);
    const g = this.gain(0);
    this.decayEnv(g, t, vel * 0.7, 0.22, 0.3, 0.03);
    n.connect(f).connect(g).connect(out);
    const o = this.osc('triangle', 195, t, t + 0.15);
    o.frequency.exponentialRampToValueAtTime(150, t + 0.1);
    const og = this.gain(0);
    this.decayEnv(og, t, vel * 0.55, 0.09, 0.12, 0.02);
    o.connect(og).connect(out);
  }
  clap(out, t, dur, m, vel) {
    const n = this.noiseSrc(t, t + 0.4);
    const f = this.filter('bandpass', 1400, 1.2);
    const g = this.gain(0);
    const p = g.gain;
    p.setValueAtTime(0, t);
    [0, 0.011, 0.022].forEach((o) => { p.setValueAtTime(vel * 0.9, t + o); p.setTargetAtTime(0.05, t + o + 0.001, 0.003); });
    p.setValueAtTime(vel * 0.8, t + 0.033);
    p.setTargetAtTime(0.0001, t + 0.034, 0.06);
    n.connect(f).connect(g).connect(out);
  }
  hat(out, t, dur, m, vel) {
    const n = this.noiseSrc(t, t + 0.12);
    const f = this.filter('highpass', 7500);
    const g = this.gain(0);
    this.decayEnv(g, t, vel * 0.32, 0.045, 0.06, 0.01);
    n.connect(f).connect(g).connect(out);
  }
  ohat(out, t, dur, m, vel) {
    const n = this.noiseSrc(t, t + 0.5);
    const f = this.filter('highpass', 7000);
    const g = this.gain(0);
    this.decayEnv(g, t, vel * 0.28, 0.3, 0.35, 0.05);
    n.connect(f).connect(g).connect(out);
  }
  ride(out, t, dur, m, vel) {
    const n = this.noiseSrc(t, t + 0.9);
    const f = this.filter('bandpass', 8200, 2);
    const g = this.gain(0);
    this.decayEnv(g, t, vel * 0.35, 0.6, 0.7, 0.1);
    n.connect(f).connect(g).connect(out);
    const o = this.osc('sine', 3150, t, t + 0.6);
    const og = this.gain(0);
    this.decayEnv(og, t, vel * 0.05, 0.4, 0.5, 0.1);
    o.connect(og).connect(out);
  }
  tom(out, t, dur, m, vel) {
    const o = this.osc('sine', 110, t, t + 0.7);
    o.frequency.exponentialRampToValueAtTime(62, t + 0.25);
    const g = this.gain(0);
    this.decayEnv(g, t, vel, 0.45, 0.5, 0.06);
    o.connect(g).connect(out);
    const n = this.noiseSrc(t, t + 0.05);
    const f = this.filter('lowpass', 900);
    const ng = this.gain(0);
    this.decayEnv(ng, t, vel * 0.4, 0.03, 0.04, 0.01);
    n.connect(f).connect(ng).connect(out);
  }
  tomHi(out, t, dur, m, vel) {
    const o = this.osc('sine', 290, t, t + 0.3);
    o.frequency.exponentialRampToValueAtTime(230, t + 0.1);
    const g = this.gain(0);
    this.decayEnv(g, t, vel * 0.6, 0.14, 0.18, 0.03);
    o.connect(g).connect(out);
    const n = this.noiseSrc(t, t + 0.06);
    const f = this.filter('bandpass', 2600, 1.5);
    const ng = this.gain(0);
    this.decayEnv(ng, t, vel * 0.45, 0.03, 0.05, 0.01);
    n.connect(f).connect(ng).connect(out);
  }
  perc(out, t, dur, m, vel) {
    const n = this.noiseSrc(t, t + 0.1);
    const f = this.filter('bandpass', 6000, 1.5);
    const g = this.gain(0);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(vel * 0.22, t + 0.015);
    g.gain.setTargetAtTime(0.0001, t + 0.016, 0.02);
    n.connect(f).connect(g).connect(out);
  }
  crash(out, t, dur, m, vel) {
    const n = this.noiseSrc(t, t + 2.6);
    const f = this.filter('highpass', 4200);
    const g = this.gain(0);
    this.decayEnv(g, t, vel * 0.3, 1.8, 2.4, 0.2);
    n.connect(f).connect(g).connect(out);
  }
  riser(out, t, dur, m, vel, opts) {
    const end = t + opts.seconds;
    const n = this.noiseSrc(t, end + 0.05);
    const f = this.filter('bandpass', 400, 2);
    f.frequency.setValueAtTime(300, t);
    f.frequency.exponentialRampToValueAtTime(9000, end);
    const g = this.gain(0);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vel * 0.5, end);
    g.gain.linearRampToValueAtTime(0, end + 0.03);
    n.connect(f).connect(g).connect(out);
  }
  vinyl(out, t, dur, m, vel, opts) {
    const secs = Math.min(opts.seconds, 600);
    const len = Math.floor(this.sr * 4);
    const b = this.ctx.createBuffer(1, len, this.sr);
    const d = b.getChannelData(0);
    for (let i = 0; i < len; i++) {
      d[i] = (this.rng.next() * 2 - 1) * 0.012;
      if (this.rng.next() < 0.0006) d[i] += (this.rng.next() * 2 - 1) * 0.5;
    }
    const s = this.ctx.createBufferSource();
    s.buffer = b; s.loop = true;
    const f = this.filter('bandpass', 2500, 0.5);
    const g = this.gain(vel * 0.6);
    s.connect(f).connect(g).connect(out);
    s.start(t); s.stop(t + secs);
  }

  // ===== Bass =====
  sub808(out, t, dur, m, vel, opts) {
    const f = midiToFreq(m);
    const end = t + dur;
    const o = this.osc('sine', f, t, end + 0.2);
    if (opts.glide) o.frequency.setTargetAtTime(midiToFreq(opts.glide), t + dur * 0.5, 0.04);
    const sh = this.shaper(2.2);
    const g = this.gain(0);
    this.env(g, t, { a: 0.004, peak: vel, d: 0.8, s: 0.55, dur, r: 0.06 });
    o.connect(sh).connect(g).connect(out);
  }
  synthBass(out, t, dur, m, vel) {
    const f = midiToFreq(m);
    const end = t + dur;
    const a = this.osc('sawtooth', f, t, end + 0.2);
    const b = this.osc('square', f / 2, t, end + 0.2);
    const bg = this.gain(0.5);
    const lp = this.filter('lowpass', 500, 4);
    lp.frequency.setValueAtTime(1800, t);
    lp.frequency.setTargetAtTime(420, t, 0.08);
    const g = this.gain(0);
    this.env(g, t, { a: 0.004, peak: vel * 0.7, d: 0.2, s: 0.7, dur, r: 0.05 });
    a.connect(lp); b.connect(bg).connect(lp);
    lp.connect(g).connect(out);
  }
  pickBass(out, t, dur, m, vel) {
    const f = midiToFreq(m);
    const a = this.osc('sawtooth', f, t, t + dur + 0.2);
    const lp = this.filter('lowpass', 900, 1);
    lp.frequency.setValueAtTime(2200, t);
    lp.frequency.setTargetAtTime(700, t, 0.05);
    const g = this.gain(0);
    this.env(g, t, { a: 0.003, peak: vel * 0.7, d: 0.3, s: 0.5, dur, r: 0.04 });
    a.connect(lp).connect(g).connect(out);
  }
  roundBass(out, t, dur, m, vel) {
    const f = midiToFreq(m);
    const a = this.osc('triangle', f, t, t + dur + 0.3);
    const b = this.osc('sine', f, t, t + dur + 0.3);
    const lp = this.filter('lowpass', 750, 0.8);
    const g = this.gain(0);
    this.env(g, t, { a: 0.01, peak: vel * 0.8, d: 0.4, s: 0.7, dur, r: 0.08 });
    a.connect(lp); b.connect(lp);
    lp.connect(g).connect(out);
  }
  acidBass(out, t, dur, m, vel, opts = {}) {
    const f = midiToFreq(m);
    const a = this.osc('sawtooth', f, t, t + dur + 0.2);
    const lp = this.filter('lowpass', 400, 13);
    lp.frequency.setValueAtTime(opts.accent ? 3200 : 1700, t);
    lp.frequency.setTargetAtTime(300, t, opts.accent ? 0.12 : 0.06);
    const sh = this.shaper(1.6);
    const g = this.gain(0);
    this.env(g, t, { a: 0.003, peak: vel * 0.45, d: 0.1, s: 0.7, dur, r: 0.03 });
    a.connect(lp).connect(sh).connect(g).connect(out);
  }
  acid(out, t, dur, m, vel, opts) { return this.acidBass(out, t, dur, m, vel, { accent: true }); }
  upright(out, t, dur, m, vel) {
    const f = midiToFreq(m);
    const a = this.osc('triangle', f, t, t + dur + 0.4);
    const b = this.osc('sine', f * 2, t, t + dur + 0.4);
    const bg = this.gain(0.25);
    const lp = this.filter('lowpass', 900);
    const g = this.gain(0);
    this.decayEnv(g, t, vel * 0.85, 0.9, dur, 0.08);
    a.connect(lp); b.connect(bg).connect(lp);
    lp.connect(g).connect(out);
  }

  // ===== Keys =====
  piano(out, t, dur, m, vel) {
    const f = midiToFreq(m);
    const decay = Math.max(0.8, 3.2 - (m - 48) * 0.05);
    const end = t + Math.min(dur, decay * 1.6);
    const a = this.osc('piano', f, t, end + 0.4, -3);
    const b = this.osc('piano', f, t, end + 0.4, 3);
    const lp = this.filter('lowpass', 1000 + vel * 4000);
    lp.frequency.setTargetAtTime(900 + vel * 600, t, decay / 3);
    const g = this.gain(0);
    this.decayEnv(g, t, vel * 0.32, decay, end - t, 0.15);
    a.connect(lp); b.connect(lp);
    lp.connect(g).connect(out);
  }
  epiano(out, t, dur, m, vel) {
    const f = midiToFreq(m);
    const end = t + Math.min(dur, 3);
    const car = this.osc('sine', f, t, end + 0.4);
    const mod = this.osc('sine', f, t, end + 0.4);
    const mg = this.gain(0);
    mg.gain.setValueAtTime(f * 1.4 * vel, t);
    mg.gain.setTargetAtTime(f * 0.15, t, 0.25);
    mod.connect(mg).connect(car.frequency);
    const g = this.gain(0);
    this.decayEnv(g, t, vel * 0.38, 2.4, end - t, 0.2);
    car.connect(g).connect(out);
  }
  stab(out, t, dur, m, vel) {
    const f = midiToFreq(m);
    const end = t + dur;
    const lp = this.filter('lowpass', 2400, 2);
    lp.frequency.setValueAtTime(3500, t);
    lp.frequency.setTargetAtTime(900, t, 0.08);
    const g = this.gain(0);
    this.env(g, t, { a: 0.003, peak: vel * 0.25, d: 0.12, s: 0.4, dur, r: 0.08 });
    [-8, 8].forEach((d) => this.osc('sawtooth', f, t, end + 0.3, d).connect(lp));
    lp.connect(g).connect(out);
  }
  guitar(out, t, dur, m, vel) {
    const { buf, rate } = this.ks(m, { damp: 0.995, bright: 0.45 });
    const s = this.ctx.createBufferSource();
    s.buffer = buf; s.playbackRate.value = rate;
    const g = this.gain(0);
    const end = t + Math.min(dur + 0.15, buf.duration - 0.1);
    g.gain.setValueAtTime(vel * 0.55, t);
    g.gain.setTargetAtTime(0.0001, end, 0.05);
    const lp = this.filter('lowpass', 3800);
    s.connect(lp).connect(g).connect(out);
    s.start(t); s.stop(end + 0.3);
  }
  sitar(out, t, dur, m, vel) {
    const { buf, rate } = this.ks(m, { damp: 0.998, bright: 0.85, buzz: 0.3 });
    const s = this.ctx.createBufferSource();
    s.buffer = buf; s.playbackRate.setValueAtTime(rate * 1.012, t);
    s.playbackRate.setTargetAtTime(rate, t, 0.04);
    const g = this.gain(0);
    const end = t + Math.min(dur + 0.6, buf.duration - 0.1);
    g.gain.setValueAtTime(vel * 0.5, t);
    g.gain.setTargetAtTime(0.0001, end, 0.1);
    const bp = this.filter('peaking', 2400, 2);
    bp.gain.value = 8;
    s.connect(bp).connect(g).connect(out);
    s.start(t); s.stop(end + 0.5);
  }
  supersaw(out, t, dur, m, vel, opts = {}) {
    const f = midiToFreq(m);
    const end = t + dur;
    const lp = this.filter('lowpass', 3600, 0.8);
    const g = this.gain(0);
    this.env(g, t, { a: 0.02, peak: vel * 0.12, d: 0.3, s: 0.8, dur, r: 0.25 });
    [-22, -9, 0, 9, 22].forEach((d) => this.osc('sawtooth', f, t, end + 0.6, d).connect(lp));
    if (opts.pump && opts.beatSec) {
      const pump = this.gain(1);
      for (let x = t; x < end; x += opts.beatSec) {
        pump.gain.setValueAtTime(0.25, x);
        pump.gain.linearRampToValueAtTime(1, x + opts.beatSec * 0.6);
      }
      lp.connect(pump).connect(g).connect(out);
    } else lp.connect(g).connect(out);
  }
  bell(out, t, dur, m, vel) {
    const f = midiToFreq(m);
    const g = this.gain(0);
    this.decayEnv(g, t, vel * 0.22, 1.6, Math.max(dur, 1.2), 0.3);
    [[1, 1], [2.76, 0.35], [5.4, 0.12]].forEach(([r, a]) => {
      const o = this.osc('sine', f * r, t, t + Math.max(dur, 1.2) + 0.8);
      const og = this.gain(a);
      o.connect(og).connect(g);
    });
    g.connect(out);
  }
  pluck(out, t, dur, m, vel) {
    const f = midiToFreq(m);
    const end = t + dur;
    const lp = this.filter('lowpass', 3000, 3);
    lp.frequency.setValueAtTime(5000, t);
    lp.frequency.setTargetAtTime(500, t, 0.07);
    const g = this.gain(0);
    this.env(g, t, { a: 0.002, peak: vel * 0.3, d: 0.18, s: 0.25, dur, r: 0.12 });
    this.osc('sawtooth', f, t, end + 0.4, -5).connect(lp);
    this.osc('square', f, t, end + 0.4, 5).connect(lp);
    lp.connect(g).connect(out);
  }
  organ(out, t, dur, m, vel) {
    const f = midiToFreq(m);
    const end = t + dur;
    const o = this.osc('organ', f, t, end + 0.2);
    const trem = this.osc('sine', 5.5, t, end + 0.2);
    const tg = this.gain(0.1);
    const g = this.gain(0);
    this.env(g, t, { a: 0.02, peak: vel * 0.12, d: 0.1, s: 1, dur, r: 0.08 });
    trem.connect(tg).connect(g.gain);
    o.connect(g).connect(out);
  }

  // ===== Pads =====
  pad(out, t, dur, m, vel) {
    const f = midiToFreq(m);
    const end = t + dur;
    const lp = this.filter('lowpass', 1100, 1);
    lp.frequency.setValueAtTime(700, t);
    lp.frequency.linearRampToValueAtTime(1600, t + dur * 0.6);
    const g = this.gain(0);
    this.env(g, t, { a: Math.min(0.6, dur / 3), peak: vel * 0.09, d: 0.5, s: 0.9, dur, r: 0.6 });
    [-12, 0, 12].forEach((d) => this.osc('sawtooth', f, t, end + 1.4, d).connect(lp));
    lp.connect(g).connect(out);
  }
  darkPad(out, t, dur, m, vel) {
    const f = midiToFreq(m);
    const end = t + dur;
    const lp = this.filter('lowpass', 650, 2);
    const g = this.gain(0);
    this.env(g, t, { a: Math.min(0.8, dur / 3), peak: vel * 0.12, d: 0.5, s: 0.9, dur, r: 0.8 });
    this.osc('sawtooth', f, t, end + 1.8, -7).connect(lp);
    this.osc('square', f / 2, t, end + 1.8, 7).connect(lp);
    lp.connect(g).connect(out);
  }
  strings(out, t, dur, m, vel) {
    const f = midiToFreq(m);
    const end = t + dur;
    const lp = this.filter('lowpass', 2600, 0.7);
    const g = this.gain(0);
    this.env(g, t, { a: Math.min(0.35, dur / 3), peak: vel * 0.08, d: 0.3, s: 0.95, dur, r: 0.45 });
    const vib = this.osc('sine', 5.2, t, end + 1);
    const vg = this.gain(f * 0.006);
    [-10, -3, 4, 11].forEach((d) => { const o = this.osc('sawtooth', f, t, end + 1, d); vib.connect(vg).connect(o.frequency); o.connect(lp); });
    lp.connect(g).connect(out);
  }
  drone(out, t, dur, m, vel) {
    const f = midiToFreq(m);
    const end = t + dur;
    const lp = this.filter('lowpass', 1200, 1);
    const g = this.gain(0);
    this.env(g, t, { a: 0.8, peak: vel * 0.1, d: 0.5, s: 1, dur, r: 1 });
    this.osc('sawtooth', f, t, end + 2, -4).connect(lp);
    this.osc('triangle', f * 2, t, end + 2, 4).connect(lp);
    lp.connect(g).connect(out);
  }

  // ===== Leads =====
  flute(out, t, dur, m, vel) {
    const f = midiToFreq(m);
    const end = t + dur;
    const o = this.osc('sine', f, t, end + 0.3);
    const o2 = this.osc('triangle', f * 2, t, end + 0.3);
    const o2g = this.gain(0.08);
    const vib = this.osc('sine', 5, t, end + 0.3);
    const vg = this.gain(0);
    vg.gain.setValueAtTime(0, t);
    vg.gain.linearRampToValueAtTime(f * 0.012, t + Math.min(0.4, dur));
    vib.connect(vg).connect(o.frequency);
    const g = this.gain(0);
    this.env(g, t, { a: 0.06, peak: vel * 0.3, d: 0.2, s: 0.85, dur, r: 0.1 });
    o.connect(g); o2.connect(o2g).connect(g);
    const n = this.noiseSrc(t, end + 0.2);
    const bp = this.filter('bandpass', f * 2, 3);
    const ng = this.gain(0);
    this.env(ng, t, { a: 0.03, peak: vel * 0.06, d: 0.1, s: 0.4, dur, r: 0.1 });
    n.connect(bp).connect(ng).connect(out);
    g.connect(out);
  }
  sax(out, t, dur, m, vel) {
    const f = midiToFreq(m);
    const end = t + dur;
    const o = this.osc('reed', f, t, end + 0.3);
    o.frequency.setValueAtTime(f * 0.98, t);
    o.frequency.linearRampToValueAtTime(f, t + 0.05);
    const vib = this.osc('sine', 5.5, t, end + 0.3);
    const vg = this.gain(0);
    vg.gain.setValueAtTime(0, t);
    vg.gain.linearRampToValueAtTime(f * 0.01, t + Math.min(0.3, dur));
    vib.connect(vg).connect(o.frequency);
    const lp = this.filter('lowpass', 1200, 2);
    lp.frequency.setValueAtTime(2600, t);
    lp.frequency.setTargetAtTime(1300, t, 0.15);
    const g = this.gain(0);
    this.env(g, t, { a: 0.03, peak: vel * 0.25, d: 0.2, s: 0.8, dur, r: 0.08 });
    o.connect(lp).connect(g).connect(out);
  }
  guitarLead(out, t, dur, m, vel) {
    const f = midiToFreq(m);
    const end = t + dur;
    const o = this.osc('sawtooth', f, t, end + 0.3);
    const vib = this.osc('sine', 6, t, end + 0.3);
    const vg = this.gain(0);
    vg.gain.setValueAtTime(0, t);
    vg.gain.linearRampToValueAtTime(f * 0.015, t + Math.min(0.5, dur));
    vib.connect(vg).connect(o.frequency);
    const sh = this.shaper(6);
    const lp = this.filter('lowpass', 2800, 1);
    const g = this.gain(0);
    this.env(g, t, { a: 0.005, peak: vel * 0.13, d: 0.3, s: 0.8, dur, r: 0.1 });
    o.connect(sh).connect(lp).connect(g).connect(out);
  }
}
