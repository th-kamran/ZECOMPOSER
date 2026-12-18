// Procedural sound effects from a text description ("deep distant explosion",
// "retro coin pickup", "heavy rain on a window"...). Everything is
// synthesized in the browser, offline (faster than real time), from
// oscillators, filtered noise and a little hand-written DSP. No samples.
//
//   SFX_TYPES          list of { id, name, words } (words drive matchSfx)
//   matchSfx(prompt)   -> best type id by keyword score ('whoosh' if none)
//   renderSfx({ prompt, type, duration = 3, seed = 1, sampleRate = 44100, trim = false })
//       -> Promise<{ sampleRate, channels: [L, R], type, name, duration }>
//
// Words in the prompt change the sound:
//   short/quick/brief, long/slow/extended  - length of the event
//   deep/low/big/heavy, high/small/tiny     - pitch
//   distant/far/muffled                      - low-passed, quieter, more room
//   metallic/metal/robotic                   - resonant comb ("tin can")
//   soft/gentle/quiet/subtle, hard/punchy/aggressive/distorted
//   reverb/echo/cave/hall, dry               - room size
//   retro/8-bit/chiptune/arcade              - square waves
//   repeat/rapid/burst/multiple              - repeat one-shots over the duration
// plus a few type-specific ones (heavy rain, running footsteps on gravel,
// police siren, typewriter, crowd applause, revving engine...).
//
// Different seeds give different variations of the same description; the
// same seed gives the same sound (Chrome's convolution reverb may differ in
// the last bits, ~1e-7, between runs: inaudible).
// Continuous sounds (rain, wind, fire, engine...) fill the whole duration;
// one-shots (laser, coin, impact...) play once near the start and ring out,
// unless `repeat` words are used. Pass trim: true to cut trailing silence.

import { Kit } from './instruments.js';
import { Rng, hashString } from '../core/rng.js';

export const SFX_TYPES = [
  { id: 'laser', name: 'Laser', words: ['laser', 'pew', 'zap', 'blaster', 'phaser', 'ray gun', 'raygun', 'shoot', 'sci-fi gun', 'beam'] },
  { id: 'explosion', name: 'Explosion', words: ['explosion', 'explode', 'blast', 'bomb', 'detonat', 'kaboom', 'grenade', 'blow up', 'blowing up', 'dynamite'] },
  { id: 'whoosh', name: 'Whoosh', words: ['whoosh', 'swoosh', 'swish', 'swipe', 'woosh', 'fly by', 'flyby', 'pass by', 'transition', 'swing', 'sweep'] },
  { id: 'riser', name: 'Riser', words: ['riser', 'rise!', 'rising', 'build up', 'buildup', 'build-up', 'uplifter', 'tension', 'crescendo', 'swell'] },
  { id: 'impact', name: 'Impact / boom', words: ['impact', 'boom', 'hit!', 'slam', 'thud', 'trailer', 'braam', 'punch', 'drop!', 'sub drop', 'stomp', 'crash'] },
  { id: 'coin', name: 'Coin / pickup', words: ['coin', 'pickup', 'pick up', 'collect', 'money', 'ring!', 'cha-ching', 'gem!', 'reward', 'score!'] },
  { id: 'jump', name: 'Jump', words: ['jump', 'hop', 'bounce', 'boing', 'spring!', 'leap'] },
  { id: 'powerup', name: 'Power-up', words: ['power up', 'power-up', 'powerup', 'level up', 'level-up', 'upgrade', 'boost', 'achievement', 'unlock', 'bonus'] },
  { id: 'click', name: 'UI click', words: ['click', 'tap!', 'button', 'ui!', 'interface', 'mouse', 'toggle', 'switch', 'select', 'tick!'] },
  { id: 'ding', name: 'Notification / ding', words: ['ding', 'notification', 'notify', 'chime', 'bell!', 'alert', 'message', 'ping', 'success', 'doorbell', 'dong'] },
  { id: 'error', name: 'Error buzz', words: ['error', 'buzz', 'wrong', 'fail', 'denied', 'invalid', 'incorrect', 'buzzer', 'reject', 'nope'] },
  { id: 'glitch', name: 'Glitch', words: ['glitch', 'digital', 'stutter', 'malfunction', 'corrupt', 'data!', 'static', 'bitcrush', 'computer noise', 'hack'] },
  { id: 'rain', name: 'Rain', words: ['rain', 'drizzle', 'downpour', 'raindrop', 'shower', 'storm', 'rainy', 'monsoon'] },
  { id: 'wind', name: 'Wind', words: ['wind', 'breeze', 'gust', 'howl', 'blizzard', 'windy', 'air!', 'gale'] },
  { id: 'thunder', name: 'Thunder', words: ['thunder', 'lightning', 'thunderstorm', 'rumble of thunder', 'thunderclap'] },
  { id: 'ocean', name: 'Ocean waves', words: ['ocean', 'wave', 'waves', 'sea', 'beach', 'surf', 'shore', 'tide', 'seaside'] },
  { id: 'fire', name: 'Fire crackle', words: ['fire', 'crackle', 'campfire', 'fireplace', 'bonfire', 'flame', 'burning', 'embers', 'crackling'] },
  { id: 'footsteps', name: 'Footsteps', words: ['footstep', 'footsteps', 'steps', 'walking', 'walk!', 'running', 'run!', 'stairs', 'boots', 'heels', 'feet!'] },
  { id: 'heartbeat', name: 'Heartbeat', words: ['heartbeat', 'heart beat', 'heart', 'pulse', 'heartbeats', 'lub dub'] },
  { id: 'siren', name: 'Siren', words: ['siren', 'police', 'ambulance', 'fire truck', 'firetruck', 'emergency', 'air raid', 'nee naw', 'cop!'] },
  { id: 'alarm', name: 'Alarm beep', words: ['alarm', 'beep', 'beeping', 'alarm clock', 'fire alarm', 'smoke detector', 'reversing', 'warning beep', 'timer', 'countdown'] },
  { id: 'bubbles', name: 'Bubbles', words: ['bubble', 'bubbles', 'underwater', 'boil!', 'boiling', 'blub', 'fizz', 'gurgle', 'aquarium', 'pop!', 'drip', 'droplet', 'water drop'] },
  { id: 'knock', name: 'Door knock', words: ['knock', 'knocking', 'door!', 'knuckle', 'rap on'] },
  { id: 'shutter', name: 'Camera shutter', words: ['camera', 'shutter', 'photo', 'snapshot', 'picture', 'polaroid', 'dslr', 'take a photo'] },
  { id: 'typing', name: 'Typing', words: ['typing', 'keyboard', 'typewriter', 'keys!', 'type!', 'keystroke', 'mechanical keyboard', 'texting'] },
  { id: 'applause', name: 'Applause', words: ['applause', 'clap', 'clapping', 'claps', 'audience', 'crowd', 'ovation', 'cheer', 'cheering'] },
  { id: 'sparkle', name: 'Magic sparkle', words: ['magic', 'sparkle', 'twinkle', 'shimmer', 'fairy', 'spell', 'enchant', 'glitter', 'wand', 'mystical', 'chimes'] },
  { id: 'robot', name: 'Robot beeps', words: ['robot', 'droid', 'r2d2', 'beep boop', 'bleep', 'computer', 'android', 'bot!', 'cyborg', 'boop'] },
  { id: 'engine', name: 'Engine rumble', words: ['engine', 'car!', 'motor', 'rev!', 'revving', 'vroom', 'truck', 'motorcycle', 'idle!', 'vehicle', 'rumble', 'diesel'] },
  { id: 'birds', name: 'Birds chirp', words: ['bird', 'birds', 'chirp', 'chirping', 'tweet', 'birdsong', 'forest', 'morning', 'sparrow', 'songbird', 'nature'] },
];

const BY_ID = Object.fromEntries(SFX_TYPES.map((t) => [t.id, t]));
// Reverb amount and whether the sound is continuous (fills the duration).
const STYLE = {
  laser: [0.12, 0], explosion: [0.3, 0], whoosh: [0.15, 0], riser: [0.35, 1], impact: [0.38, 0], coin: [0.08, 0],
  jump: [0.05, 0], powerup: [0.12, 0], click: [0.04, 0], ding: [0.22, 0], error: [0.06, 0], glitch: [0.05, 0],
  rain: [0.08, 1], wind: [0.1, 1], thunder: [0.35, 0], ocean: [0.12, 1], fire: [0.05, 1], footsteps: [0.12, 1],
  heartbeat: [0.08, 1], siren: [0.18, 1], alarm: [0.1, 1], bubbles: [0.1, 1], knock: [0.14, 0], shutter: [0.05, 0],
  typing: [0.06, 1], applause: [0.15, 1], sparkle: [0.3, 0], robot: [0.1, 1], engine: [0.05, 1], birds: [0.15, 1],
};

// ------------------------------------------------------------- matching -----
const lc = (s) => String(s || '').toLowerCase();
const esc = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// A word matches at a word start ("laser" matches "lasers"); a trailing "!"
// means whole word only ("rev!" does not match "reverb"); words with a space
// or hyphen are matched as phrases.
function wordHit(p, w) {
  if (w.endsWith('!')) return new RegExp('(^|[^a-z0-9])' + esc(w.slice(0, -1)) + '([^a-z0-9]|$)').test(p) ? 2 : 0;
  if (w.includes(' ') || w.includes('-')) return p.includes(w) ? 3 : 0;
  if (!new RegExp('(^|[^a-z0-9])' + esc(w)).test(p)) return 0;
  return new RegExp('(^|[^a-z0-9])' + esc(w) + '([^a-z0-9]|$)').test(p) ? 2.5 : 2;
}

export function matchSfx(prompt) {
  const p = lc(prompt);
  if (!p.trim()) return 'whoosh';
  let best = 'whoosh', bestScore = 0;
  for (const t of SFX_TYPES) {
    let s = 0;
    for (const w of t.words) s += wordHit(p, w);
    if (s > bestScore) { bestScore = s; best = t.id; }
  }
  return best;
}

function parseMods(prompt) {
  const p = lc(prompt);
  const has = (...ws) => ws.some((w) => wordHit(p, w) > 0);
  return {
    p,
    has,
    pitch: has('deep', 'low', 'bass', 'big', 'huge', 'massive', 'giant', 'dark') ? 0.62 : has('high', 'small', 'tiny', 'little', 'bright', 'squeaky') ? 1.55 : 1,
    len: has('short', 'quick', 'brief', 'tiny', 'snappy', 'fast') ? 0.55 : has('long', 'slow', 'extended', 'lingering', 'epic') ? 1.7 : 1,
    distant: has('distant', 'far', 'faraway', 'muffled', 'outside', 'next room', 'background'),
    metallic: has('metallic', 'metal', 'robotic', 'tin!', 'steel', 'iron', 'mechanical'),
    soft: has('soft', 'gentle', 'quiet', 'subtle', 'mellow'),
    hard: has('hard', 'punchy', 'aggressive', 'distorted', 'loud', 'harsh', 'gritty', 'violent', 'powerful'),
    reverb: has('reverb', 'echo', 'cave', 'hall', 'cathedral', 'church', 'tunnel', 'spacious', 'room'),
    dry: has('dry', 'close', 'tight', 'intimate'),
    retro: has('retro', '8-bit', '8bit', 'chiptune', 'arcade', 'nes!', 'gameboy', 'pixel', 'old school', 'video game'),
    repeat: has('repeat', 'rapid', 'burst', 'multiple', 'series', 'many', 'sequence', 'loop', 'pew pew', 'several'),
    heavy: has('heavy', 'strong', 'intense', 'storm', 'pouring', 'torrential', 'violent', 'massive', 'huge', 'big', 'crowd', 'stadium'),
    lightAmt: has('light!', 'gentle', 'drizzle', 'soft', 'small', 'few', 'polite', 'sparse'),
    fast: has('fast', 'rapid', 'racing', 'running', 'run!', 'quick', 'hurried', 'panic', 'scared', 'excited'),
    slowAmt: has('slow', 'calm', 'relaxed', 'resting', 'lazy', 'sleepy'),
  };
}

// --------------------------------------------------------------- helpers ----
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

// Exponential "hit" envelope: linear attack to peak, then decay to -60 dB in `decay` s.
function hit(param, t, peak, attack, decay) {
  param.setValueAtTime(0, t);
  param.linearRampToValueAtTime(peak, t + Math.max(0.0003, attack));
  param.setTargetAtTime(0, t + Math.max(0.0003, attack), Math.max(0.0005, decay) / 6.9);
}

function panner(ctx, v) {
  const p = ctx.createStereoPanner();
  p.pan.value = clamp(v, -1, 1);
  return p;
}

// Smooth random curve between lo and hi: `rate` control points per second,
// cosine-interpolated, sampled at `res` values per second.
function smoothCurve(rng, seconds, rate, lo, hi, res = 60) {
  const n = Math.max(2, Math.ceil(seconds * res));
  const cps = Math.max(2, Math.ceil(seconds * rate) + 2);
  const ctrl = Array.from({ length: cps }, () => rng.next());
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * (cps - 2);
    const j = Math.floor(x), f = x - j;
    const w = 0.5 - 0.5 * Math.cos(Math.PI * f);
    out[i] = lo + (hi - lo) * (ctrl[j] * (1 - w) + ctrl[j + 1] * w);
  }
  return out;
}

function curveAt(param, curve, t, dur) {
  if (dur <= 0.001) { param.setValueAtTime(curve[0], t); return; }
  param.setValueCurveAtTime(curve, t, dur);
}

// Stereo Float32 buffers for sounds that are easier to write sample by sample.
function jsBuffers(P) {
  const n = Math.max(1, Math.ceil(P.D * P.sr));
  return [new Float32Array(n), new Float32Array(n)];
}
function playBuffers(kit, out, L, R, t = 0) {
  const b = kit.ctx.createBuffer(2, L.length, kit.sr);
  b.copyToChannel(L, 0);
  b.copyToChannel(R, 1);
  const s = kit.ctx.createBufferSource();
  s.buffer = b;
  s.connect(out);
  s.start(t);
  return s;
}
const panGains = (pan) => { const a = ((clamp(pan, -1, 1) + 1) * Math.PI) / 4; return [Math.cos(a), Math.sin(a)]; };

// Two-pole resonator state for JS-written bursts (clap, key clicks...).
function resonate(buf, start, len, freq, r, sr) {
  const w = (2 * Math.PI * freq) / sr;
  const a1 = 2 * r * Math.cos(w), a2 = -r * r;
  const g = (1 - r) * 1.5;
  let y1 = 0, y2 = 0;
  for (let i = 0; i < len; i++) {
    const y = buf[start + i] * g + a1 * y1 + a2 * y2;
    y2 = y1; y1 = y;
    buf[start + i] = y;
  }
}

function impulse(ctx, seconds, decay, rng) {
  const len = Math.max(1, Math.floor(ctx.sampleRate * seconds));
  const b = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = b.getChannelData(c);
    for (let i = 0; i < len; i++) d[i] = (rng.next() * 2 - 1) * Math.pow(1 - i / len, decay);
  }
  return b;
}

// Start times for one-shots: once, or repeated across the duration.
function times(P, gap, jitter = 0.2) {
  if (!P.m.repeat) return [P.t0];
  const out = [];
  for (let t = P.t0; t < P.D - 0.05; t += gap * (1 + P.rng.range(-jitter, jitter))) out.push(t);
  return out.length ? out : [P.t0];
}

// =============================================================== sounds =====
const G = {};

G.laser = (k, out, P) => {
  const { rng, m } = P;
  for (const t of times(P, rng.range(0.16, 0.3) * P.ls)) {
    const len = clamp(rng.range(0.18, 0.34) * P.ls, 0.04, P.D - t);
    const f0 = rng.range(1300, 2600) * P.pf;
    const f1 = f0 * rng.range(0.07, 0.18);
    const type = m.retro ? 'square' : rng.pick(['sawtooth', 'square', 'sawtooth']);
    const o = k.osc(type, f0, t, t + len + 0.1);
    o.frequency.exponentialRampToValueAtTime(Math.max(30, f1), t + len);
    const o2 = k.osc('sine', f0 * 0.5, t, t + len + 0.1);
    o2.frequency.exponentialRampToValueAtTime(Math.max(20, f1 * 0.5), t + len);
    if (rng.chance(0.55)) { // FM wobble for a "zappier" tone
      const lfo = k.osc('sine', rng.range(35, 90), t, t + len + 0.1);
      const depth = k.gain(f0 * rng.range(0.05, 0.15));
      lfo.connect(depth).connect(o.frequency);
    }
    const lp = k.filter('lowpass', 9000, 2);
    lp.frequency.setValueAtTime(9000, t);
    lp.frequency.exponentialRampToValueAtTime(1500, t + len);
    const g = k.gain(0), g2 = k.gain(0);
    hit(g.gain, t, 0.45, 0.002, len * 1.4);
    hit(g2.gain, t, 0.5, 0.002, len);
    o.connect(lp).connect(g).connect(out);
    o2.connect(g2).connect(out);
  }
};

G.explosion = (k, out, P) => {
  const { rng, m, ctx } = P;
  const t = P.t0;
  const tail = clamp(rng.range(1.8, 3) * P.ls * (m.heavy ? 1.3 : 1), 0.2, P.D - t);
  const sh = k.shaper(m.hard ? 5 : 2.5);
  const bus = k.gain(0.9);
  sh.connect(bus).connect(out);
  // Low thump
  const o = k.osc('sine', 95 * P.pf, t, t + tail);
  o.frequency.exponentialRampToValueAtTime(26 * P.pf, t + Math.min(0.6, tail));
  const go = k.gain(0);
  hit(go.gain, t, 1, 0.004, tail * 0.55);
  o.connect(go).connect(sh);
  // Blast: noise with a closing low-pass
  const n = k.noiseSrc(t, t + tail);
  const lp = k.filter('lowpass', 6000, 0.8);
  lp.frequency.setValueAtTime(6500 * Math.min(1.3, P.pf), t);
  lp.frequency.exponentialRampToValueAtTime(110, t + tail * 0.85);
  const gn = k.gain(0);
  hit(gn.gain, t, 1, 0.003, tail);
  n.connect(lp).connect(gn).connect(sh);
  // Rumble tail
  const r = k.noiseSrc(t, t + tail);
  const rl = k.filter('lowpass', 160 * P.pf, 0.7);
  const gr = k.gain(0);
  gr.gain.setValueAtTime(0, t);
  gr.gain.linearRampToValueAtTime(0.9, t + 0.08);
  gr.gain.setTargetAtTime(0, t + 0.1, tail / 4);
  r.connect(rl).connect(gr).connect(sh);
  // Debris crackles
  const nc = Math.round(rng.range(10, 24) * (m.heavy ? 1.5 : 1));
  for (let i = 0; i < nc; i++) {
    const ct = t + 0.03 + Math.pow(rng.next(), 1.7) * tail * 0.5;
    if (ct >= P.D) continue;
    const c = k.noiseSrc(ct, ct + 0.15);
    const hp = k.filter('bandpass', rng.range(1200, 5000), rng.range(0.8, 2));
    const gc = k.gain(0);
    hit(gc.gain, ct, rng.range(0.15, 0.5) * (1 - (ct - t) / (tail + 0.01)), 0.001, rng.range(0.02, 0.09));
    c.connect(hp).connect(gc).connect(panner(ctx, rng.range(-0.8, 0.8))).connect(out);
  }
};

G.whoosh = (k, out, P) => {
  const { rng, ctx } = P;
  for (const t of times(P, rng.range(0.5, 0.9) * P.ls)) {
    const L = clamp(rng.range(0.8, 1.3) * P.ls, 0.15, P.D - t);
    const peakT = t + L * rng.range(0.42, 0.62);
    const n = k.noiseSrc(t, t + L + 0.05);
    const bp = k.filter('bandpass', 300, rng.range(0.8, 2.4));
    bp.frequency.setValueAtTime(220 * P.pf, t);
    bp.frequency.exponentialRampToValueAtTime(2400 * P.pf * rng.range(0.7, 1.4), peakT);
    bp.frequency.exponentialRampToValueAtTime(320 * P.pf, t + L);
    const g = k.gain(0);
    const env = new Float32Array(64);
    const pk = (peakT - t) / L;
    for (let i = 0; i < 64; i++) { const x = i / 63; const y = x < pk ? Math.pow(x / pk, 2) : Math.pow(1 - (x - pk) / (1 - pk), 1.6); env[i] = y; }
    curveAt(g.gain, env, t, L);
    const dir = rng.chance(0.5) ? 1 : -1;
    const pn = panner(ctx, -0.85 * dir);
    pn.pan.linearRampToValueAtTime(0.85 * dir, t + L);
    n.connect(bp).connect(g).connect(pn).connect(out);
    // Airy top layer
    const n2 = k.noiseSrc(t, t + L + 0.05);
    const hp = k.filter('highpass', 3500 * Math.min(1.5, P.pf), 0.7);
    const g2 = k.gain(0);
    const env2 = env.map((v) => v * 0.18);
    curveAt(g2.gain, env2, t, L);
    n2.connect(hp).connect(g2).connect(pn);
  }
};

G.riser = (k, out, P) => {
  const { rng, ctx } = P;
  const t = P.t0;
  const L = clamp((P.m.len < 1 ? 0.6 : 1) * (P.D - t) - 0.02, 0.15, P.D - t);
  const end = t + L;
  // Noise sweep
  const n = k.noiseSrc(t, end + 0.05);
  const hp = k.filter('bandpass', 300, 1.2);
  hp.frequency.setValueAtTime(250 * P.pf, t);
  hp.frequency.exponentialRampToValueAtTime(Math.min(16000, 9000 * P.pf), end);
  const gn = k.gain(0);
  const up = new Float32Array(128);
  for (let i = 0; i < 128; i++) up[i] = Math.pow(i / 127, 2.2);
  up[127] = up[126];
  curveAt(gn.gain, up.map((v) => v * 0.7), t, L);
  n.connect(hp).connect(gn).connect(out);
  // Detuned saw pair rising in pitch
  const oct = rng.int(1, 2);
  const lp = k.filter('lowpass', 500, 3);
  lp.frequency.setValueAtTime(400, t);
  lp.frequency.exponentialRampToValueAtTime(9000, end);
  const trem = k.gain(0.65);
  const lfo = k.osc('sine', 3, t, end);
  lfo.frequency.exponentialRampToValueAtTime(rng.range(14, 24), end);
  const depth = k.gain(0.35);
  lfo.connect(depth).connect(trem.gain);
  const go = k.gain(0);
  curveAt(go.gain, up.map((v) => v * 0.28), t, L);
  for (const det of [-14, 0, 13]) {
    const o = k.osc('sawtooth', 110 * P.pf, t, end, det);
    o.frequency.exponentialRampToValueAtTime(110 * P.pf * Math.pow(2, oct + 1), end);
    o.connect(lp);
  }
  lp.connect(trem).connect(go).connect(panner(ctx, 0)).connect(out);
};

G.impact = (k, out, P) => {
  const { rng, m } = P;
  for (const t of times(P, rng.range(0.6, 1) * P.ls)) {
    const tail = clamp(rng.range(1.2, 2.2) * P.ls, 0.15, P.D - t);
    const sh = k.shaper(m.hard ? 4 : 2);
    const bus = k.gain(0.85);
    sh.connect(bus).connect(out);
    const o = k.osc('sine', 125 * P.pf, t, t + tail);
    o.frequency.exponentialRampToValueAtTime(36 * P.pf, t + 0.14);
    const go = k.gain(0);
    hit(go.gain, t, 1, 0.002, tail * 0.7);
    o.connect(go).connect(sh);
    const sub = k.osc('sine', 44 * P.pf, t, t + tail);
    const gs = k.gain(0);
    hit(gs.gain, t, 0.55, 0.01, tail);
    sub.connect(gs).connect(sh);
    const n = k.noiseSrc(t, t + 0.4);
    const lp = k.filter('lowpass', 5000, 0.7);
    const gn = k.gain(0);
    hit(gn.gain, t, 0.8, 0.001, 0.07);
    n.connect(lp).connect(gn).connect(sh);
    const b = k.noiseSrc(t, t + 0.8);
    const bp = k.filter('bandpass', rng.range(220, 380) * P.pf, 1.2);
    const gb = k.gain(0);
    hit(gb.gain, t, 0.7, 0.002, 0.4 * P.ls);
    b.connect(bp).connect(gb).connect(sh);
  }
};

G.coin = (k, out, P) => {
  const { rng, m } = P;
  const f1 = rng.pick([880, 988, 1046, 1175]) * P.pf;
  const ratio = rng.pick([4 / 3, 3 / 2, 2, 4 / 3]);
  for (const t of times(P, rng.range(0.25, 0.4))) {
    const step = 0.075 * Math.min(1.4, P.ls);
    const o = k.osc(m.soft ? 'triangle' : 'square', f1, t, t + 1.2 * P.ls);
    o.frequency.setValueAtTime(f1 * ratio, t + step);
    const lp = k.filter('lowpass', 7000, 0.7);
    const g = k.gain(0);
    g.gain.setValueAtTime(0.32, t);
    g.gain.setValueAtTime(0.32, t + step);
    g.gain.setTargetAtTime(0, t + step, (0.4 * P.ls) / 5);
    o.connect(lp).connect(g).connect(out);
  }
};

G.jump = (k, out, P) => {
  const { rng, m } = P;
  for (const t of times(P, rng.range(0.35, 0.5))) {
    const len = 0.18 * P.ls;
    const o = k.osc(m.soft ? 'triangle' : rng.pick(['square', 'square', 'triangle']), 170 * P.pf, t, t + len + 0.2);
    o.frequency.exponentialRampToValueAtTime(rng.range(520, 760) * P.pf, t + len);
    if (rng.chance(0.4)) o.frequency.exponentialRampToValueAtTime(400 * P.pf, t + len + 0.1);
    const g = k.gain(0);
    hit(g.gain, t, 0.35, 0.003, len + 0.15);
    o.connect(k.filter('lowpass', 6000)).connect(g).connect(out);
  }
};

G.powerup = (k, out, P) => {
  const { rng, m } = P;
  const t = P.t0;
  const steps = Math.round(clamp(14 * P.ls, 6, 28));
  const dt = (m.slowAmt ? 0.065 : 0.045) * (P.ls > 1 ? 1.2 : 1);
  const chord = rng.pick([[1, 1.26, 1.5], [1, 1.335, 1.5], [1, 1.26, 1.5, 1.78]]);
  const base = 260 * P.pf;
  const end = Math.min(P.D, t + steps * dt + 0.5);
  const o = k.osc(m.soft ? 'triangle' : 'square', base, t, end);
  const o2 = k.osc('triangle', base * 2, t, end);
  for (let i = 0; i < steps; i++) {
    const f = base * chord[i % chord.length] * Math.pow(2, Math.floor(i / chord.length) * 0.75);
    o.frequency.setValueAtTime(f, t + i * dt);
    o2.frequency.setValueAtTime(f * 2, t + i * dt);
  }
  const vib = k.osc('sine', 9, t, end);
  const vd = k.gain(base * 0.02);
  vib.connect(vd).connect(o.frequency);
  const g = k.gain(0);
  g.gain.setValueAtTime(0.0, t);
  g.gain.linearRampToValueAtTime(0.28, t + 0.01);
  g.gain.setValueAtTime(0.28, t + steps * dt);
  g.gain.setTargetAtTime(0, t + steps * dt, 0.07);
  const g2 = k.gain(0);
  g2.gain.setValueAtTime(0.0, t);
  g2.gain.linearRampToValueAtTime(0.12, t + 0.01);
  g2.gain.setValueAtTime(0.12, t + steps * dt);
  g2.gain.setTargetAtTime(0, t + steps * dt, 0.1);
  const lp = k.filter('lowpass', 7000);
  o.connect(lp).connect(g).connect(out);
  o2.connect(g2).connect(out);
};

G.click = (k, out, P) => {
  const { rng, m } = P;
  const double = rng.chance(0.5) || m.has('mouse', 'switch', 'toggle');
  for (const t of times(P, rng.range(0.15, 0.4))) {
    const f = rng.range(2500, 5000) * Math.min(1.4, P.pf);
    for (const [dt, amp] of double ? [[0, 1], [rng.range(0.05, 0.09) * P.ls, 0.55]] : [[0, 1]]) {
      const tt = t + dt;
      const n = k.noiseSrc(tt, tt + 0.05);
      const bp = k.filter('bandpass', f * (dt ? 0.8 : 1), 2.5);
      const g = k.gain(0);
      hit(g.gain, tt, 0.9 * amp, 0.0004, 0.018 * Math.min(1.5, P.ls));
      n.connect(bp).connect(g).connect(out);
      const o = k.osc('sine', rng.range(1100, 2000) * P.pf, tt, tt + 0.06);
      const go = k.gain(0);
      hit(go.gain, tt, 0.4 * amp, 0.0004, 0.03);
      o.connect(go).connect(out);
    }
  }
};

function bell(k, out, t, f, amp, decay) {
  const parts = [[1, 1, 1], [2, 0.35, 0.7], [2.76, 0.45, 0.55], [4.07, 0.2, 0.35], [5.4, 0.15, 0.22]];
  for (const [r, a, d] of parts) {
    if (f * r > k.sr / 2.2) continue;
    const o = k.osc('sine', f * r, t, t + decay * d + 0.05);
    const g = k.gain(0);
    hit(g.gain, t, amp * a, 0.002, decay * d);
    o.connect(g).connect(out);
  }
}

G.ding = (k, out, P) => {
  const { rng } = P;
  const f = rng.pick([784, 880, 1047, 1175]) * P.pf;
  const decay = 1.6 * P.ls;
  const pattern = P.m.has('doorbell', 'dong') ? 'down' : rng.pick(['single', 'up', 'up3', 'down', 'up']);
  for (const t of times(P, rng.range(0.8, 1.4))) {
    if (pattern === 'single') bell(k, out, t, f, 0.5, decay);
    else if (pattern === 'up') { bell(k, out, t, f, 0.45, decay * 0.6); bell(k, out, t + 0.14, f * 1.335, 0.45, decay); }
    else if (pattern === 'down') { bell(k, out, t, f * 1.26, 0.45, decay); bell(k, out, t + 0.4, f, 0.45, decay * 1.2); }
    else { bell(k, out, t, f, 0.35, decay * 0.5); bell(k, out, t + 0.09, f * 1.26, 0.35, decay * 0.6); bell(k, out, t + 0.18, f * 1.5, 0.4, decay); }
  }
};

G.error = (k, out, P) => {
  const { rng } = P;
  const double = rng.chance(0.6);
  for (const t of times(P, 0.7)) {
    const f = rng.range(100, 140) * P.pf;
    const pulses = double ? [[0, 0.13], [0.2, 0.13]] : [[0, 0.38]];
    const endT = t + 0.6 * P.ls;
    const o1 = k.osc('square', f, t, endT), o2 = k.osc('sawtooth', f * 1.06, t, endT);
    const lp = k.filter('lowpass', 2200, 1);
    const sh = k.shaper(2);
    const g = k.gain(0);
    for (const [s, d] of pulses) {
      const a = t + s * P.ls, b = a + d * P.ls;
      g.gain.setValueAtTime(0, a);
      g.gain.linearRampToValueAtTime(0.35, a + 0.006);
      g.gain.setValueAtTime(0.35, b);
      g.gain.linearRampToValueAtTime(0, b + 0.012);
    }
    o1.connect(lp); o2.connect(lp);
    lp.connect(sh).connect(g).connect(out);
  }
};

G.glitch = (k, out, P) => {
  const { rng, ctx } = P;
  const L = Math.min(P.D - P.t0, (P.m.repeat || P.m.len > 1 ? P.D : rng.range(1, 1.8) * P.ls));
  let t = P.t0;
  while (t < P.t0 + L) {
    const d = rng.range(0.01, 0.08);
    const kind = rng.pick(['tone', 'tone', 'noise', 'buzz', 'gap', 'stutter']);
    const pn = panner(ctx, rng.range(-0.8, 0.8));
    pn.connect(out);
    const amp = rng.range(0.2, 0.6);
    if (kind === 'tone' || kind === 'stutter') {
      const reps = kind === 'stutter' ? rng.int(2, 5) : 1;
      const f = rng.range(150, 4000) * P.pf;
      for (let r = 0; r < reps; r++) {
        const tt = t + r * d * 1.3;
        const o = k.osc('square', f, tt, tt + d);
        for (let s = tt + 0.006; s < tt + d; s += 0.008) o.frequency.setValueAtTime(rng.range(0.5, 2) * f, s);
        const g = k.gain(0);
        g.gain.setValueAtTime(amp * 0.6, tt);
        g.gain.setValueAtTime(0, tt + d);
        o.connect(g).connect(pn);
      }
      t += reps * d * 1.3;
    } else if (kind === 'noise') {
      const n = k.noiseSrc(t, t + d);
      const bp = k.filter('bandpass', rng.range(500, 8000), rng.range(1, 8));
      const g = k.gain(amp * 1.5);
      n.connect(bp).connect(g).connect(pn);
      t += d;
    } else if (kind === 'buzz') {
      const o = k.osc('sawtooth', rng.range(40, 90), t, t + d);
      const g = k.gain(amp * 0.7);
      o.connect(g).connect(pn);
      t += d;
    } else t += d;
  }
};

G.rain = (k, out, P) => {
  const { rng, m, ctx, sr } = P;
  const heavy = m.heavy || m.has('storm', 'downpour', 'pouring', 'monsoon');
  const light = !heavy && m.lightAmt;
  // Bed: wide band noise per side, slowly breathing
  for (const side of [-0.7, 0.7]) {
    const n = k.noiseSrc(0, P.D);
    const lp = k.filter('lowpass', heavy ? 7000 : 5500, 0.5);
    const hp = k.filter('highpass', heavy ? 300 : 600, 0.5);
    const g = k.gain(0);
    curveAt(g.gain, smoothCurve(rng, P.D, 0.5, 0.6, 1).map((v) => v * (heavy ? 0.4 : light ? 0.08 : 0.2)), 0, P.D);
    n.connect(lp).connect(hp).connect(g).connect(panner(ctx, side)).connect(out);
  }
  // Drops
  const [L, R] = jsBuffers(P);
  const rate = heavy ? 380 : light ? 35 : 140;
  const count = Math.round(rate * P.D);
  for (let i = 0; i < count; i++) {
    const t0 = Math.floor(rng.next() * L.length);
    const a = 0.03 + 0.35 * Math.pow(rng.next(), 3);
    const [gl, gr] = panGains(rng.range(-0.95, 0.95));
    if (rng.chance(0.55)) { // tick
      const len = Math.floor(sr * rng.range(0.001, 0.004));
      let prev = 0;
      for (let j = 0; j < len && t0 + j < L.length; j++) {
        const x = rng.next() * 2 - 1; const v = (x - prev) * a * Math.exp(-j / (len / 4)); prev = x;
        L[t0 + j] += v * gl; R[t0 + j] += v * gr;
      }
    } else { // plink
      const f0 = rng.range(1800, 5500) * Math.min(1.3, P.pf);
      const dec = rng.range(0.004, 0.014);
      const len = Math.floor(sr * dec * 5);
      let ph = 0;
      for (let j = 0; j < len && t0 + j < L.length; j++) {
        const tt = j / sr;
        ph += (2 * Math.PI * f0 * (1 + 2.5 * tt / (dec * 5))) / sr;
        const v = Math.sin(ph) * a * 0.6 * Math.exp(-tt / dec);
        L[t0 + j] += v * gl; R[t0 + j] += v * gr;
      }
    }
  }
  playBuffers(k, out, L, R, 0);
};

G.wind = (k, out, P) => {
  const { rng, m, ctx } = P;
  const strength = m.heavy || m.has('howl', 'blizzard', 'storm', 'gale') ? 1.4 : m.lightAmt ? 0.6 : 1;
  const gust = smoothCurve(rng, P.D, 0.35 * strength, 0.15, 1);
  for (const side of [-0.6, 0.6]) {
    const n = k.noiseSrc(0, P.D);
    const bp = k.filter('bandpass', 500, rng.range(0.8, 1.8));
    const fc = smoothCurve(rng, P.D, 0.4, 250, 900 * strength).map((v, i) => v * P.pf * (0.7 + 0.6 * gust[Math.min(i, gust.length - 1)]));
    curveAt(bp.frequency, fc, 0, P.D);
    const g = k.gain(0);
    curveAt(g.gain, gust.map((v) => v * 0.6), 0, P.D);
    n.connect(bp).connect(g).connect(panner(ctx, side)).connect(out);
  }
  // Whistle
  const w = k.noiseSrc(0, P.D);
  const wb = k.filter('bandpass', 900, rng.range(18, 35));
  curveAt(wb.frequency, gust.map((v) => (500 + 900 * v) * P.pf), 0, P.D);
  const wg = k.gain(0);
  curveAt(wg.gain, gust.map((v) => v * v * 1.2 * strength), 0, P.D);
  w.connect(wb).connect(wg).connect(panner(ctx, rng.range(-0.3, 0.3))).connect(out);
  // Low rumble
  const r = k.noiseSrc(0, P.D);
  const rl = k.filter('lowpass', 140, 0.7);
  const rg = k.gain(0);
  curveAt(rg.gain, gust.map((v) => v * 0.5), 0, P.D);
  r.connect(rl).connect(rg).connect(out);
};

G.thunder = (k, out, P) => {
  const { rng, m } = P;
  const far = m.distant;
  const t = P.t0 + (far ? rng.range(0.1, 0.4) : 0);
  if (t >= P.D) return;
  const R = clamp(rng.range(3, 6) * P.ls, 0.3, P.D - t);
  const sh = k.shaper(far ? 1.2 : 2);
  const bus = k.gain(1);
  sh.connect(bus).connect(out);
  if (!far) {
    const c = k.noiseSrc(t, t + 0.6);
    const hp = k.filter('highpass', 1200, 0.7);
    const gc = k.gain(0);
    hit(gc.gain, t, 1, 0.002, 0.3);
    c.connect(hp).connect(gc).connect(sh);
    const c2 = k.noiseSrc(t + 0.03, t + 1);
    const bp = k.filter('bandpass', 700, 0.8);
    const gc2 = k.gain(0);
    hit(gc2.gain, t + 0.03, 0.8, 0.005, 0.6);
    c2.connect(bp).connect(gc2).connect(sh);
  }
  // Rolling rumble: several bumps that fade
  const n = Math.max(4, Math.ceil(R * 60));
  const env = new Float32Array(n);
  const bumps = rng.int(3, 6);
  const bt = Array.from({ length: bumps }, (_, i) => [((i + rng.next() * 0.8) / bumps) * 0.7, rng.range(0.4, 1) * Math.pow(0.8, i), rng.range(0.05, 0.15)]);
  for (let i = 0; i < n; i++) {
    const x = i / (n - 1);
    let v = 0;
    for (const [c, a, w] of bt) v += a * Math.exp(-((x - c) ** 2) / (2 * w * w));
    v += 0.6 * Math.exp(-x * 2.2) * Math.min(1, x * 20);
    env[i] = Math.min(1.4, v) * (1 - x) ** 0.6;
  }
  env[n - 1] = 0;
  const rr = k.noiseSrc(t, t + R);
  const rl = k.filter('lowpass', 300, 0.7);
  curveAt(rl.frequency, smoothCurve(rng, R, 1.5, 120, far ? 220 : 450), t, R);
  const rg = k.gain(0);
  curveAt(rg.gain, env, t, R);
  rr.connect(rl).connect(rg).connect(sh);
  const sub = k.noiseSrc(t, t + R);
  const sl = k.filter('lowpass', 70, 0.7);
  const sg = k.gain(0);
  curveAt(sg.gain, env.map((v) => v * 1.4), t, R);
  sub.connect(sl).connect(sg).connect(sh);
};

G.ocean = (k, out, P) => {
  const { rng, m, ctx } = P;
  const T = rng.range(5.5, 9) * (m.fast ? 0.7 : m.slowAmt ? 1.3 : 1);
  const crash = Math.min(P.D * 0.35, T * 0.45); // first crash lands inside short clips
  const res = 60;
  for (const [side, off] of [[-0.55, 0], [0.55, rng.range(0.2, 0.6)]]) {
    const n = Math.max(2, Math.ceil(P.D * res));
    const c = new Float32Array(n);
    const amps = Array.from({ length: Math.ceil(P.D / T) + 3 }, () => rng.range(0.6, 1));
    for (let i = 0; i < n; i++) {
      const t = i / res + T * 0.45 - crash - off;
      const w = Math.floor(t / T), x = t / T - w; // phase within a wave
      const a = amps[Math.max(0, w + 1)];
      let v;
      if (x < 0.45) v = 0.08 + 0.4 * Math.pow(x / 0.45, 2.5);
      else if (x < 0.52) v = 0.48 + 0.52 * ((x - 0.45) / 0.07);
      else v = 1 * Math.exp(-(x - 0.52) * 4.5) + 0.08;
      c[i] = v * a;
    }
    const nz = k.noiseSrc(0, P.D);
    const lp = k.filter('lowpass', 800, 0.6);
    curveAt(lp.frequency, c.map((v) => 250 + 3200 * v * v), 0, P.D);
    const g = k.gain(0);
    curveAt(g.gain, c.map((v) => v * 0.8), 0, P.D);
    nz.connect(lp).connect(g).connect(panner(ctx, side)).connect(out);
    const hs = k.noiseSrc(0, P.D);
    const hp = k.filter('highpass', 2500, 0.6);
    const hg = k.gain(0);
    curveAt(hg.gain, c.map((v) => Math.max(0, v - 0.45) * 0.25), 0, P.D);
    hs.connect(hp).connect(hg).connect(panner(ctx, side * 1.4)).connect(out);
  }
};

G.fire = (k, out, P) => {
  const { rng, m, ctx, sr } = P;
  const big = m.heavy || m.has('bonfire', 'blaze', 'roaring');
  for (const side of [-0.5, 0.5]) {
    const n = k.noiseSrc(0, P.D);
    const lp = k.filter('lowpass', big ? 700 : 450, 0.6);
    const g = k.gain(0);
    curveAt(g.gain, smoothCurve(rng, P.D, 3, 0.5, 1).map((v) => v * (big ? 0.55 : 0.3)), 0, P.D);
    n.connect(lp).connect(g).connect(panner(ctx, side)).connect(out);
  }
  const hs = k.noiseSrc(0, P.D);
  const hp = k.filter('highpass', 4500, 0.7);
  const hg = k.gain(0.035);
  hs.connect(hp).connect(hg).connect(out);
  // Crackles and pops, written sample by sample
  const [L, R] = jsBuffers(P);
  const rate = big ? 45 : m.lightAmt ? 12 : 25;
  let t = rng.next() * 0.05;
  while (t < P.D) {
    const cl = rng.int(1, 4);
    const [gl, gr] = panGains(rng.range(-0.8, 0.8));
    for (let c = 0; c < cl; c++) {
      const s0 = Math.floor((t + rng.range(0, 0.02)) * sr);
      const len = rng.int(15, 140);
      const a = 0.08 + 0.9 * Math.pow(rng.next(), 4);
      let prev = 0;
      for (let j = 0; j < len && s0 + j < L.length; j++) {
        const x = rng.next() * 2 - 1; const v = (x - prev * 0.6) * a * Math.exp(-j / (len / 3)); prev = x;
        L[s0 + j] += v * gl; R[s0 + j] += v * gr;
      }
    }
    if (rng.chance(0.06)) { // pop
      const s0 = Math.floor(t * sr);
      const len = Math.floor(sr * 0.012);
      const a = rng.range(0.4, 0.9);
      const buf = new Float32Array(len);
      for (let j = 0; j < len; j++) buf[j] = (rng.next() * 2 - 1) * a * Math.exp(-j / (len / 5));
      resonate(buf, 0, len, rng.range(600, 1500), 0.97, sr);
      for (let j = 0; j < len && s0 + j < L.length; j++) { L[s0 + j] += buf[j] * gl * 3; R[s0 + j] += buf[j] * gr * 3; }
    }
    t += -Math.log(1 - rng.next() * 0.999) / rate;
  }
  playBuffers(k, out, L, R, 0);
};

G.footsteps = (k, out, P) => {
  const { rng, m, ctx } = P;
  const run = m.has('run!', 'running', 'jog', 'sprint', 'hurried');
  const surface = m.has('gravel', 'snow', 'leaves', 'grass', 'dirt', 'sand', 'forest') ? 'crunch'
    : m.has('wood', 'wooden', 'stairs', 'floorboard', 'creak') ? 'wood'
      : m.has('heels', 'heel', 'tile', 'marble', 'hallway', 'office') ? 'hard' : 'concrete';
  const gap = (run ? 0.32 : rng.range(0.48, 0.6)) * (m.slowAmt ? 1.3 : 1) * (m.len < 1 ? 0.85 : 1);
  let foot = 0;
  for (let t = P.t0; t < P.D - 0.05; t += gap * rng.range(0.94, 1.06)) {
    const amp = rng.range(0.75, 1) * (run ? 1.1 : 1);
    const pn = panner(ctx, foot++ % 2 ? 0.12 : -0.12);
    pn.connect(out);
    // Heel
    const n = k.noiseSrc(t, t + 0.25);
    const lp = k.filter('lowpass', surface === 'hard' ? 3000 : 900, 0.8);
    const g = k.gain(0);
    hit(g.gain, t, 0.8 * amp, 0.002, surface === 'hard' ? 0.05 : 0.08);
    n.connect(lp).connect(g).connect(pn);
    const o = k.osc('sine', 75 * P.pf, t, t + 0.15);
    o.frequency.exponentialRampToValueAtTime(48 * P.pf, t + 0.08);
    const go = k.gain(0);
    hit(go.gain, t, 0.55 * amp, 0.002, 0.09);
    o.connect(go).connect(pn);
    if (surface === 'wood') {
      const rn = k.noiseSrc(t, t + 0.3);
      const bp = k.filter('bandpass', rng.range(180, 300), 7);
      const rg = k.gain(0);
      hit(rg.gain, t, 1.5 * amp, 0.002, 0.18);
      rn.connect(bp).connect(rg).connect(pn);
    }
    if (surface === 'hard') {
      const cn = k.noiseSrc(t, t + 0.1);
      const hp = k.filter('bandpass', 2800, 2);
      const cg = k.gain(0);
      hit(cg.gain, t, 0.9 * amp, 0.0005, 0.035);
      cn.connect(hp).connect(cg).connect(pn);
    }
    // Toe
    const tt = t + rng.range(0.05, 0.09) * (run ? 0.7 : 1);
    const tn = k.noiseSrc(tt, tt + 0.2);
    const tb = k.filter('bandpass', 1400, 0.9);
    const tg = k.gain(0);
    hit(tg.gain, tt, 0.4 * amp, 0.003, 0.06);
    tn.connect(tb).connect(tg).connect(pn);
    if (surface === 'crunch') {
      const grains = rng.int(6, 12);
      for (let i = 0; i < grains; i++) {
        const gt = t + rng.range(0, 0.16);
        const gn = k.noiseSrc(gt, gt + 0.05);
        const gb = k.filter('bandpass', rng.range(2000, 6000), 1);
        const gg = k.gain(0);
        hit(gg.gain, gt, rng.range(0.15, 0.45) * amp, 0.001, rng.range(0.008, 0.03));
        gn.connect(gb).connect(gg).connect(pn);
      }
    }
  }
};

G.heartbeat = (k, out, P) => {
  const { rng, m } = P;
  const bpm = m.fast ? rng.range(115, 135) : m.slowAmt ? rng.range(48, 56) : rng.range(62, 78);
  const period = 60 / bpm;
  const lp = k.filter('lowpass', 320, 0.8);
  lp.connect(out);
  for (let t = P.t0; t < P.D - 0.05; t += period * rng.range(0.98, 1.02)) {
    for (const [dt, f, amp] of [[0, 62, 1], [Math.min(0.3, period * 0.36), 78, 0.7]]) {
      const tt = t + dt;
      const o = k.osc('sine', f * P.pf, tt, tt + 0.3);
      o.frequency.exponentialRampToValueAtTime(f * 0.65 * P.pf, tt + 0.12);
      const g = k.gain(0);
      hit(g.gain, tt, amp, 0.012, 0.2);
      o.connect(g).connect(lp);
      const n = k.noiseSrc(tt, tt + 0.2);
      const nl = k.filter('lowpass', 120, 0.7);
      const ng = k.gain(0);
      hit(ng.gain, tt, amp * 1.4, 0.01, 0.1);
      n.connect(nl).connect(ng).connect(lp);
    }
  }
};

G.siren = (k, out, P) => {
  const { rng, m } = P;
  const mode = m.has('police', 'hi-lo', 'hilo', 'european', 'ambulance', 'nee naw') ? 'hilo'
    : m.has('air raid', 'raid', 'tornado', 'civil defense', 'warning') ? 'raid' : rng.pick(['wail', 'wail', 'yelp', 'hilo']);
  const res = 200;
  const n = Math.max(2, Math.ceil(P.D * res));
  const fc = new Float32Array(n);
  const lo = rng.range(600, 750) * P.pf, hi = lo * rng.range(1.7, 2.1);
  const per = mode === 'raid' ? rng.range(7, 10) : mode === 'yelp' ? rng.range(0.28, 0.4) : mode === 'hilo' ? rng.range(0.9, 1.3) : rng.range(2.6, 4);
  for (let i = 0; i < n; i++) {
    const x = ((i / res) / per) % 1;
    let v;
    if (mode === 'hilo') v = x < 0.5 ? 0.15 : 0.55;
    else v = 0.5 - 0.5 * Math.cos(2 * Math.PI * x);
    fc[i] = lo + (hi - lo) * v;
  }
  const passing = m.has('passing', 'drive by', 'drives by', 'pass by', 'goes by');
  if (passing) for (let i = 0; i < n; i++) fc[i] *= 1.04 - 0.08 * (1 / (1 + Math.exp(-((i / n) - 0.5) * 14)));
  const o1 = k.osc('sawtooth', lo, 0, P.D), o2 = k.osc('square', lo, 0, P.D);
  curveAt(o1.frequency, fc, 0, P.D);
  curveAt(o2.frequency, fc, 0, P.D);
  const bp = k.filter('bandpass', 1400, 0.6);
  const lp = k.filter('lowpass', 4500, 0.7);
  const sh = k.shaper(1.8);
  const g = k.gain(0.3);
  if (passing) {
    const env = new Float32Array(64);
    for (let i = 0; i < 64; i++) { const x = i / 63 - 0.5; env[i] = 0.05 + 0.4 * Math.exp(-x * x * 18); }
    curveAt(g.gain, env, 0, P.D);
  }
  const g2 = k.gain(0.5);
  o1.connect(bp); o2.connect(g2).connect(bp);
  bp.connect(lp).connect(sh).connect(g).connect(out);
};

G.alarm = (k, out, P) => {
  const { rng, m } = P;
  const mode = m.has('clock', 'wake', 'alarm clock', 'watch') ? 'clock'
    : m.has('smoke', 'fire alarm', 'detector', 'carbon') ? 'smoke'
      : m.has('truck', 'reversing', 'backup', 'back up', 'reverse') ? 'truck'
        : m.has('timer', 'microwave', 'oven', 'countdown') ? 'timer' : rng.pick(['clock', 'pulse', 'timer']);
  const f = (mode === 'truck' ? 1050 : mode === 'smoke' ? 3150 : rng.range(2000, 3000)) * Math.min(1.3, P.pf);
  const beeps = [];
  let t = P.t0;
  while (t < P.D) {
    if (mode === 'clock') { for (let i = 0; i < 4; i++) beeps.push([t + i * 0.13, 0.07]); t += 1; }
    else if (mode === 'smoke') { for (let i = 0; i < 3; i++) beeps.push([t + i * 1, 0.5]); t += 4.5; }
    else if (mode === 'truck') { beeps.push([t, 0.5]); t += 1; }
    else if (mode === 'timer') { for (let i = 0; i < 3; i++) beeps.push([t + i * 0.25, 0.15]); t += 1.4; }
    else { beeps.push([t, 0.12]); t += 0.3; }
  }
  const o = k.osc('square', f, 0, P.D), s = k.osc('sine', f, 0, P.D);
  const bp = k.filter('bandpass', f, 4);
  const g = k.gain(0);
  g.gain.setValueAtTime(0, 0);
  for (const [a, d] of beeps) {
    if (a >= P.D) break;
    g.gain.setValueAtTime(0, a);
    g.gain.linearRampToValueAtTime(0.5, a + 0.004);
    g.gain.setValueAtTime(0.5, a + d);
    g.gain.linearRampToValueAtTime(0, a + d + 0.006);
  }
  const sg = k.gain(0.6);
  o.connect(bp).connect(g);
  s.connect(sg).connect(g);
  g.connect(out);
};

G.bubbles = (k, out, P) => {
  const { rng, m, sr } = P;
  const boil = m.has('boil', 'boiling', 'fizz', 'simmer');
  const under = m.has('underwater', 'deep', 'aquarium', 'gurgle');
  const rate = boil ? 40 : m.lightAmt ? 5 : 12;
  const [L, R] = jsBuffers(P);
  let t = rng.next() * 0.1;
  while (t < P.D) {
    const big = rng.chance(0.08);
    const f0 = (big ? rng.range(150, 350) : 300 + 1500 * Math.pow(rng.next(), 2)) * (under ? 0.6 : 1) * P.pf;
    const dur = big ? rng.range(0.08, 0.15) : rng.range(0.02, 0.07);
    const rise = rng.range(0.6, 2.2);
    const a = rng.range(0.15, 0.6) * (big ? 1.4 : 1);
    const [gl, gr] = panGains(rng.range(-0.8, 0.8));
    const s0 = Math.floor(t * sr), len = Math.floor(dur * sr * 1.6);
    let ph = 0;
    for (let j = 0; j < len && s0 + j < L.length; j++) {
      const tt = j / sr;
      ph += (2 * Math.PI * f0 * (1 + rise * tt / dur)) / sr;
      const env = Math.min(1, j / (0.0015 * sr)) * Math.exp(-tt / (dur * 0.35));
      const v = Math.sin(ph) * a * env;
      L[s0 + j] += v * gl; R[s0 + j] += v * gr;
    }
    t += -Math.log(1 - rng.next() * 0.999) / rate;
  }
  if (under) {
    // Muffle and add a low water bed
    const n = k.noiseSrc(0, P.D);
    const lp = k.filter('lowpass', 250, 0.7);
    const g = k.gain(0.25);
    n.connect(lp).connect(g).connect(out);
    const f = k.filter('lowpass', 1800, 0.7);
    f.connect(out);
    playBuffers(k, f, L, R, 0);
  } else playBuffers(k, out, L, R, 0);
};

G.knock = (k, out, P) => {
  const { rng, m } = P;
  const count = m.has('two', 'twice', 'double') ? 2 : m.has('three', 'thrice', 'triple') ? 3 : m.has('four') ? 4 : rng.int(2, 4);
  const sp = rng.range(0.15, 0.24) * (m.fast ? 0.7 : 1);
  const metal = m.metallic;
  const groupGap = rng.range(1.3, 1.9);
  let t = P.t0;
  let groups = 0;
  while (t < P.D - 0.1 && (groups === 0 || P.D - t > count * sp + 0.3)) {
    for (let i = 0; i < count; i++) {
      const tt = t + i * sp * rng.range(0.92, 1.08);
      if (tt >= P.D) break;
      const amp = rng.range(0.8, 1) * (m.soft ? 0.6 : 1);
      const n = k.noiseSrc(tt, tt + 0.25);
      const bp = k.filter('bandpass', rng.range(170, 260) * P.pf, 3);
      const g = k.gain(0);
      hit(g.gain, tt, 2.2 * amp, 0.001, 0.13);
      n.connect(bp).connect(g).connect(out);
      const c = k.noiseSrc(tt, tt + 0.05);
      const cb = k.filter('bandpass', 1800, 1.2);
      const cg = k.gain(0);
      hit(cg.gain, tt, 0.5 * amp, 0.0005, 0.025);
      c.connect(cb).connect(cg).connect(out);
      const o = k.osc('sine', 120 * P.pf, tt, tt + 0.15);
      const og = k.gain(0);
      hit(og.gain, tt, 0.5 * amp, 0.001, 0.1);
      o.connect(og).connect(out);
      if (metal) {
        const mo = k.noiseSrc(tt, tt + 0.6);
        const mb = k.filter('bandpass', rng.range(700, 1100), 25);
        const mg = k.gain(0);
        hit(mg.gain, tt, 4 * amp, 0.001, 0.5);
        mo.connect(mb).connect(mg).connect(out);
      }
    }
    groups++;
    if (!P.m.repeat && P.D < 2.8) break;
    t += count * sp + groupGap;
  }
};

G.shutter = (k, out, P) => {
  const { rng, m } = P;
  const film = m.has('film', 'winder', 'advance', 'vintage', 'old!', 'analog', 'polaroid') || rng.chance(0.3);
  for (const t0 of times(P, film ? 0.9 : 0.45)) {
    const close = t0 + rng.range(0.06, 0.13) * P.ls;
    for (const [t, a] of [[t0, 1], [close, 0.8]]) {
      const n = k.noiseSrc(t, t + 0.06);
      const hp = k.filter('highpass', 2500, 0.7);
      const g = k.gain(0);
      hit(g.gain, t, a, 0.0003, 0.018);
      n.connect(hp).connect(g).connect(out);
      const r = k.noiseSrc(t, t + 0.12);
      const rb = k.filter('bandpass', rng.range(3500, 5000), 8);
      const rg = k.gain(0);
      hit(rg.gain, t, a * 1.6, 0.0003, 0.05);
      r.connect(rb).connect(rg).connect(out);
      const o = k.osc('sine', 170, t, t + 0.06);
      const og = k.gain(0);
      hit(og.gain, t, a * 0.35, 0.001, 0.03);
      o.connect(og).connect(out);
    }
    if (film) {
      const ft = close + 0.12;
      if (ft < P.D) {
        const dur = Math.min(0.35, P.D - ft);
        for (let c = 0; c < dur; c += 1 / rng.range(22, 30)) {
          const cn = k.noiseSrc(ft + c, ft + c + 0.03);
          const cb = k.filter('bandpass', 2200, 2);
          const cg = k.gain(0);
          hit(cg.gain, ft + c, 0.35, 0.0005, 0.012);
          cn.connect(cb).connect(cg).connect(out);
        }
        const w = k.osc('sawtooth', 70, ft, ft + dur);
        const wb = k.filter('bandpass', 1000, 1.5);
        const wg = k.gain(0);
        wg.gain.setValueAtTime(0, ft);
        wg.gain.linearRampToValueAtTime(0.12, ft + 0.03);
        wg.gain.setValueAtTime(0.12, ft + dur - 0.04);
        wg.gain.linearRampToValueAtTime(0, ft + dur);
        w.connect(wb).connect(wg).connect(out);
      }
    }
  }
};

G.typing = (k, out, P) => {
  const { rng, m, sr } = P;
  const tw = m.has('typewriter', 'old!', 'vintage');
  const mech = !tw && m.has('mechanical', 'clicky', 'gaming');
  const avg = m.fast ? 0.075 : m.slowAmt ? 0.2 : 0.11;
  const [L, R] = jsBuffers(P);
  const burst = (s0, len, decay, amp, freq, r, pan) => {
    if (s0 >= L.length) return;
    const n = Math.min(len, L.length - s0);
    const b = new Float32Array(n);
    for (let j = 0; j < n; j++) b[j] = (rng.next() * 2 - 1) * Math.exp(-j / (decay * sr));
    if (freq) resonate(b, 0, n, freq, r, sr);
    const [gl, gr] = panGains(pan);
    for (let j = 0; j < n; j++) { L[s0 + j] += b[j] * amp * gl; R[s0 + j] += b[j] * amp * gr; }
  };
  let t = P.t0, keys = 0, word = rng.int(3, 8), line = 0;
  while (t < P.D - 0.03) {
    const space = keys >= word;
    const pan = rng.range(-0.3, 0.3);
    const a = rng.range(0.6, 1);
    const s0 = Math.floor(t * sr);
    if (tw) {
      burst(s0, Math.floor(sr * 0.05), 0.004, 1.6 * a, rng.range(1800, 2600), 0.985, pan);
      burst(s0, Math.floor(sr * 0.08), 0.012, 0.9 * a, rng.range(300, 500), 0.98, pan);
    } else {
      burst(s0, Math.floor(sr * 0.02), 0.002, (mech ? 1.4 : 0.8) * a, rng.range(2500, 4200), 0.94, pan);
      burst(s0, Math.floor(sr * 0.06), space ? 0.02 : 0.012, (space ? 1.4 : 0.9) * a, space ? 250 : rng.range(350, 600), 0.96, pan);
      burst(Math.floor((t + rng.range(0.06, 0.09)) * sr), Math.floor(sr * 0.015), 0.002, 0.3 * a, 3000, 0.92, pan);
    }
    keys++;
    let dt = avg * rng.range(0.6, 1.5);
    if (space) { keys = 0; word = rng.int(2, 8); dt += rng.range(0.05, 0.2); }
    if (rng.chance(0.03)) dt += rng.range(0.3, 0.8); // thinking pause
    line += dt;
    if (tw && line > rng.range(3, 4.5) && t + 0.9 < P.D) { // carriage return: ding + slide
      const ds = Math.floor((t + 0.1) * sr);
      const len = Math.floor(sr * 0.6);
      for (let j = 0; j < len && ds + j < L.length; j++) { const v = Math.sin((2 * Math.PI * 2100 * j) / sr) * 0.25 * Math.exp(-j / (0.15 * sr)); L[ds + j] += v; R[ds + j] += v; }
      burst(Math.floor((t + 0.3) * sr), Math.floor(sr * 0.35), 0.1, 0.25, 900, 0.9, 0.5);
      dt += 0.6; line = 0;
    }
    t += dt;
  }
  playBuffers(k, out, L, R, 0);
};

G.applause = (k, out, P) => {
  const { rng, m, sr } = P;
  const people = m.has('stadium', 'huge', 'massive', 'arena') ? 110 : m.heavy || m.has('large', 'big', 'crowd', 'ovation') ? 70 : m.lightAmt ? 10 : 35;
  const [L, R] = jsBuffers(P);
  const fadeIn = Math.min(0.5, P.D * 0.15);
  const clapLen = Math.floor(sr * 0.03);
  const buf = new Float32Array(clapLen);
  for (let p = 0; p < people; p++) {
    const rate = rng.range(3.2, 5.6);
    const fc = rng.range(800, 2600) * Math.min(1.3, P.pf);
    const rr = rng.range(0.88, 0.95);
    const amp = rng.range(0.25, 1) / Math.sqrt(people / 10);
    const [gl, gr] = panGains(rng.range(-0.9, 0.9));
    const startT = rng.range(0, fadeIn);
    const stopT = P.D > 2 ? P.D * rng.range(0.6, 1.05) : P.D;
    for (let t = startT; t < Math.min(stopT, P.D); t += (1 / rate) * rng.range(0.9, 1.1)) {
      const s0 = Math.floor(t * sr);
      const dec = rng.range(0.002, 0.006) * sr;
      for (let j = 0; j < clapLen; j++) buf[j] = (rng.next() * 2 - 1) * Math.exp(-j / dec);
      resonate(buf, 0, clapLen, fc * rng.range(0.95, 1.05), rr, sr);
      const a = amp * rng.range(0.7, 1);
      for (let j = 0; j < clapLen && s0 + j < L.length; j++) { L[s0 + j] += buf[j] * a * gl; R[s0 + j] += buf[j] * a * gr; }
    }
  }
  playBuffers(k, out, L, R, 0);
};

G.sparkle = (k, out, P) => {
  const { rng, ctx } = P;
  const t = P.t0;
  const L = clamp(rng.range(1.2, 2) * P.ls, 0.2, P.D - t);
  const scale = [1, 9 / 8, 5 / 4, 3 / 2, 5 / 3];
  const base = rng.range(1000, 1400) * P.pf;
  const up = rng.chance(0.65);
  const count = Math.round(rng.range(18, 30) * Math.min(2, P.ls));
  for (let i = 0; i < count; i++) {
    const x = i / count;
    const tt = t + x * L * 0.75 + rng.range(-0.03, 0.03);
    if (tt < 0 || tt >= P.D) continue;
    const step = Math.floor((up ? x : 1 - x) * 10 + rng.range(-1, 1));
    const f = base * scale[((step % 5) + 5) % 5] * Math.pow(2, Math.floor(step / 5) * 0.8 + rng.range(0, 0.4));
    const pn = panner(ctx, rng.range(-0.9, 0.9));
    pn.connect(out);
    const dec = rng.range(0.15, 0.5);
    for (const [r, a] of [[1, 0.22], [2.01, 0.08]]) {
      if (f * r > P.sr / 2.2) continue;
      const o = k.osc('sine', f * r, tt, tt + dec + 0.05);
      const g = k.gain(0);
      hit(g.gain, tt, a * rng.range(0.5, 1), 0.002, dec);
      o.connect(g).connect(pn);
    }
  }
  // Airy shimmer
  const n = k.noiseSrc(t, t + L);
  const hp = k.filter('highpass', 6000, 0.7);
  const g = k.gain(0);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(0.06, t + L * 0.3);
  g.gain.linearRampToValueAtTime(0, t + L);
  n.connect(hp).connect(g).connect(out);
  // Soft pad
  for (const r of [1, 1.26, 1.5]) {
    const o = k.osc('triangle', base * r * 0.5, t, t + L, rng.range(-8, 8));
    const pg = k.gain(0);
    pg.gain.setValueAtTime(0, t);
    pg.gain.linearRampToValueAtTime(0.035, t + L * 0.25);
    pg.gain.linearRampToValueAtTime(0, t + L);
    o.connect(pg).connect(out);
  }
};

G.robot = (k, out, P) => {
  const { rng, ctx } = P;
  const ratios = [1, 9 / 8, 5 / 4, 4 / 3, 3 / 2, 5 / 3, 2, 9 / 4];
  const base = rng.range(450, 750) * P.pf;
  const fillTo = P.m.repeat || P.m.len > 1 || P.D <= 3 ? P.D : Math.min(P.D, 3);
  let t = P.t0;
  while (t < fillTo - 0.05) {
    const beeps = rng.int(3, 8);
    for (let b = 0; b < beeps && t < fillTo - 0.05; b++) {
      const d = rng.range(0.04, 0.14) * (P.ls < 1 ? 0.7 : 1);
      const f = base * rng.pick(ratios) * (rng.chance(0.2) ? 2 : 1);
      const o = k.osc(rng.pick(['square', 'sine', 'sine', 'triangle']), f, t, t + d + 0.02);
      if (rng.chance(0.3)) o.frequency.exponentialRampToValueAtTime(base * rng.pick(ratios), t + d);
      const g = k.gain(0);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.3, t + 0.004);
      g.gain.setValueAtTime(0.3, t + d);
      g.gain.linearRampToValueAtTime(0, t + d + 0.01);
      let node = o;
      if (rng.chance(0.3)) { // ring modulation
        const rm = k.gain(0);
        const lfo = k.osc('sine', rng.range(30, 90), t, t + d + 0.02);
        lfo.connect(rm.gain);
        o.connect(rm);
        node = rm;
      }
      node.connect(g).connect(panner(ctx, rng.range(-0.25, 0.25))).connect(out);
      t += d + rng.range(0.02, 0.07);
    }
    t += rng.range(0.25, 0.7);
  }
};

G.engine = (k, out, P) => {
  const { rng, m } = P;
  const big = m.has('truck', 'diesel', 'big', 'tractor', 'bus');
  const moto = m.has('motorcycle', 'motorbike', 'bike!', 'scooter');
  const rev = m.has('rev!', 'revs!', 'revving', 'accelerat', 'race', 'racing', 'vroom', 'speed');
  const idle = (big ? 650 : moto ? 1200 : 850) * rng.range(0.9, 1.1);
  const cyl = big ? 6 : moto ? 2 : 4;
  const res = 100;
  const n = Math.max(2, Math.ceil(P.D * res));
  const rpm = new Float32Array(n);
  const wob = smoothCurve(rng, P.D, 3, -0.04, 0.04, res);
  const revAt = rev ? Array.from({ length: Math.max(1, Math.floor(P.D / 2.5)) }, (_, i) => [i * 2.5 + rng.range(0.3, 0.8), rng.range(0.6, 1.1)]) : [];
  for (let i = 0; i < n; i++) {
    const t = i / res;
    let r = idle * (1 + wob[Math.min(i, wob.length - 1)]);
    for (const [s, len] of revAt) {
      const x = (t - s) / len;
      if (x > 0 && x < 2.2) r += idle * 3.5 * (x < 1 ? Math.pow(x, 0.7) : Math.exp(-(x - 1) * 3));
    }
    rpm[i] = r * P.pf;
  }
  const fire = rpm.map((r) => (r / 60) * (cyl / 2));
  const o1 = k.osc('sawtooth', fire[0], 0, P.D), o2 = k.osc('square', fire[0] / 2, 0, P.D);
  curveAt(o1.frequency, fire, 0, P.D);
  curveAt(o2.frequency, fire.map((f) => f / 2), 0, P.D);
  const lfo = k.osc('sine', fire[0] / 2, 0, P.D);
  curveAt(lfo.frequency, fire.map((f) => f / 2), 0, P.D);
  const vca = k.gain(0.65);
  const depth = k.gain(0.35);
  lfo.connect(depth).connect(vca.gain);
  const lp = k.filter('lowpass', 500, 1.5);
  curveAt(lp.frequency, rpm.map((r) => Math.min(6000, 250 + r * (moto ? 0.6 : 0.35))), 0, P.D);
  const g2 = k.gain(0.6);
  o1.connect(lp);
  o2.connect(g2).connect(lp);
  const nz = k.noiseSrc(0, P.D);
  const nl = k.filter('lowpass', 300, 0.7);
  curveAt(nl.frequency, rpm.map((r) => 150 + r * 0.12), 0, P.D);
  const ng = k.gain(big ? 0.6 : 0.35);
  nz.connect(nl).connect(ng).connect(lp);
  const sh = k.shaper(m.hard || moto ? 4 : 2.5);
  const out1 = k.gain(0.5);
  lp.connect(vca).connect(sh).connect(out1).connect(out);
};

G.birds = (k, out, P) => {
  const { rng, sr } = P;
  const [L, R] = jsBuffers(P);
  const birds = rng.int(2, 4);
  for (let b = 0; b < birds; b++) {
    const base = rng.range(2400, 5200) * Math.min(1.25, P.pf);
    const style = rng.pick(['down', 'up', 'trill', 'whistle', 'down']);
    const [gl, gr] = panGains(rng.range(-0.85, 0.85));
    const amp = rng.range(0.25, 0.8);
    let t = rng.range(0, Math.min(1.2, P.D * 0.3));
    while (t < P.D - 0.05) {
      const chirps = rng.int(2, 6);
      const cd = rng.range(0.04, 0.16);
      for (let c = 0; c < chirps && t < P.D - 0.02; c++) {
        const s0 = Math.floor(t * sr), len = Math.floor(cd * sr);
        const f0 = base * rng.range(0.93, 1.07);
        const fm = rng.range(25, 45);
        let ph = 0;
        for (let j = 0; j < len && s0 + j < L.length; j++) {
          const x = j / len;
          let f;
          if (style === 'down') f = f0 * (1.25 - 0.55 * x);
          else if (style === 'up') f = f0 * (0.7 + 0.5 * x * x);
          else if (style === 'trill') f = f0 * (1 + 0.12 * Math.sin((2 * Math.PI * fm * j) / sr));
          else f = x < 0.5 ? f0 : f0 * 1.19;
          ph += (2 * Math.PI * f) / sr;
          const env = Math.pow(Math.sin(Math.PI * x), 2);
          const v = (Math.sin(ph) + 0.15 * Math.sin(2 * ph)) * amp * env;
          L[s0 + j] += v * gl; R[s0 + j] += v * gr;
        }
        t += cd + rng.range(0.03, 0.09);
      }
      t += rng.range(0.35, 1.6);
    }
  }
  playBuffers(k, out, L, R, 0);
  const n = k.noiseSrc(0, P.D);
  const hp = k.filter('highpass', 2500, 0.5);
  const g = k.gain(0.006);
  n.connect(hp).connect(g).connect(out);
};

// ================================================================ render ====
export async function renderSfx({ prompt = '', type, duration = 3, seed = 1, sampleRate = 44100, trim = false } = {}) {
  const OAC = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
  if (!OAC) throw new Error('This browser cannot render audio offline (OfflineAudioContext missing).');
  const id = BY_ID[type] ? type : matchSfx(prompt || type || '');
  const D = clamp(Number.isFinite(+duration) ? +duration : 3, 0.2, 20);
  const sr = clamp(Math.round(+sampleRate) || 44100, 8000, 96000);
  const seedNum = typeof seed === 'string' ? hashString(seed) : (seed >>> 0) || 1;
  const ctx = new OAC({ numberOfChannels: 2, length: Math.ceil(D * sr), sampleRate: sr });
  const kit = new Kit(ctx, seedNum);
  const rng = new Rng(hashString(id + ':' + seedNum));
  const m = parseMods(prompt);
  const [rv, continuous] = STYLE[id];

  // Effect chain: out -> [metallic comb] -> [soft/distant filters] -> [drive] -> dry + reverb
  const out = ctx.createGain();
  let tail = out;
  if (m.metallic && id !== 'knock') {
    const comb = ctx.createDelay(0.05);
    comb.delayTime.value = 1 / rng.range(350, 900);
    const fb = kit.gain(0.72);
    const wet = kit.gain(0.6);
    const sum = kit.gain(1);
    tail.connect(sum);
    tail.connect(comb);
    comb.connect(fb).connect(comb);
    comb.connect(wet).connect(sum);
    tail = sum;
  }
  if (m.soft) { const f = kit.filter('lowpass', 3500, 0.5); tail.connect(f); tail = f; }
  if (m.distant) {
    const f = kit.filter('lowpass', 1400, 0.5);
    const h = kit.filter('highpass', 90, 0.5);
    tail.connect(f).connect(h); tail = h;
  }
  if (m.hard && !['explosion', 'impact', 'thunder', 'engine'].includes(id)) { const s = kit.shaper(3); tail.connect(s); tail = s; }
  const master = kit.gain(m.distant ? 0.6 : 1);
  tail.connect(master).connect(ctx.destination);
  let rvAmt = rv * (m.reverb ? 2.2 : 1) * (m.distant ? 2 : 1) * (m.dry ? 0.2 : 1);
  rvAmt = Math.min(0.9, rvAmt);
  if (rvAmt > 0.01) {
    const conv = ctx.createConvolver();
    conv.buffer = impulse(ctx, m.reverb || m.distant ? 3.2 : 1.6, 3, rng.fork('ir'));
    const send = kit.gain(rvAmt);
    const pre = ctx.createDelay(0.2);
    pre.delayTime.value = m.distant ? 0.06 : 0.015;
    tail.connect(send).connect(pre).connect(conv).connect(master);
  }

  // Per-seed variation of pitch and length
  const P = {
    ctx, sr, D, rng, m,
    pf: m.pitch * rng.range(0.9, 1.12),
    ls: m.len * rng.range(0.88, 1.15),
    t0: 0.01,
  };
  G[id](kit, out, P);
  const buf = await ctx.startRendering();

  let L = buf.getChannelData(0).slice(), R = buf.getChannelData(1).slice();
  let peak = 0;
  for (let i = 0; i < L.length; i++) {
    if (!Number.isFinite(L[i])) L[i] = 0;
    if (!Number.isFinite(R[i])) R[i] = 0;
    const a = Math.max(Math.abs(L[i]), Math.abs(R[i]));
    if (a > peak) peak = a;
  }
  if (trim && !continuous && peak > 0) {
    // Cut trailing silence below -60 dB of the peak (keep 50 ms of air).
    const th = peak * 0.001;
    let end = L.length - 1;
    while (end > 0 && Math.abs(L[end]) < th && Math.abs(R[end]) < th) end--;
    const keep = Math.min(L.length, Math.max(Math.floor(0.2 * sr), end + Math.floor(0.05 * sr)));
    L = L.slice(0, keep); R = R.slice(0, keep);
  }
  const n = L.length;
  const k = peak > 1e-9 ? 0.9 / peak : 0;
  const fadeIn = continuous ? Math.min(n >> 2, Math.floor(0.03 * sr)) : 0;
  const fadeOut = Math.min(n >> 2, Math.floor((continuous ? 0.15 : 0.015) * sr));
  for (let i = 0; i < n; i++) {
    let g = k;
    if (i < fadeIn) g *= i / fadeIn;
    if (i >= n - fadeOut) g *= (n - 1 - i) / fadeOut;
    L[i] *= g; R[i] *= g;
  }
  return { sampleRate: sr, channels: [L, R], type: id, name: BY_ID[id].name, duration: n / sr };
}
