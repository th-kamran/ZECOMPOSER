// A small formant singer: a buzzing source shaped by three vowel
// resonances (formants), with vibrato and consonant noise. It sings the
// melody on the lyric's vowels. It is a synthetic voice, not a human one.

import { midiToFreq } from '../core/theory.js';

const FORMANTS = {
  male: {
    a: [[730, 1], [1090, 0.5], [2440, 0.25]],
    e: [[530, 1], [1840, 0.45], [2480, 0.3]],
    i: [[300, 1], [2290, 0.3], [3010, 0.25]],
    o: [[570, 1], [840, 0.55], [2410, 0.15]],
    u: [[320, 1], [870, 0.35], [2240, 0.1]],
  },
  female: {
    a: [[850, 1], [1220, 0.5], [2810, 0.25]],
    e: [[610, 1], [2330, 0.45], [2990, 0.3]],
    i: [[340, 1], [2790, 0.35], [3310, 0.25]],
    o: [[590, 1], [920, 0.55], [2710, 0.15]],
    u: [[370, 1], [950, 0.35], [2670, 0.1]],
  },
};

const NOISY = /^(s|sh|ch|z|f|th|x|c[eiy])/;
const PLOSIVE = /^(t|k|p|c|q|b|d|g)/;
const SOFT = /^(m|n|l|r|w|y|v)/;

// A note with `harm` set is a backing harmony under the lead: it skips the
// breath and consonant noise (the lead already carries the words, and doubled
// consonants sound smeared) and uses its own vibrato rate so the two voices
// don't wobble in lockstep. That also makes it cheaper: fewer nodes per note.
// A note with `adlib` set is a backing ad-lib ("(oh yeah)"): it sings its own
// words, so it keeps its consonants, but skips the breath noise and has a
// vibrato rate of its own too.
export function sing(kit, out, t, dur, midi, vel, note, voice = 'female') {
  const f = midiToFreq(midi);
  const harm = !!note.harm;
  const adlib = !!note.adlib;
  const vowel = note.vowel || 'a';
  const cons = (note.cons || '').toLowerCase();
  const table = (FORMANTS[voice] || FORMANTS.female)[vowel] || FORMANTS.female.a;
  const consLen = harm ? 0 : NOISY.test(cons) ? 0.07 : PLOSIVE.test(cons) ? 0.025 : 0;
  const vt = t + consLen * 0.6;
  const end = t + Math.max(dur, 0.12);

  // Source: two slightly detuned buzzes for a fuller tone
  const mix = kit.gain(1);
  const src = [-6, 6].map((d) => kit.osc('voice', f, vt, end + 0.25, d));
  src.forEach((o) => {
    o.frequency.setValueAtTime(f * 0.96, vt);
    o.frequency.setTargetAtTime(f, vt, 0.03);
    o.connect(mix);
  });
  // Vibrato that comes in after the note settles
  const vib = kit.osc('sine', harm ? 4.9 : adlib ? 5.1 : 5.4, vt, end + 0.25);
  const vg = kit.gain(0);
  vg.gain.setValueAtTime(0, vt);
  vg.gain.linearRampToValueAtTime(f * 0.014, vt + Math.min(0.45, Math.max(0.05, dur * 0.6)));
  vib.connect(vg);
  src.forEach((o) => vg.connect(o.frequency));

  // Vowel resonances
  const amp = kit.gain(0);
  const peak = vel * 1.6;
  amp.gain.setValueAtTime(0.0001, vt);
  amp.gain.linearRampToValueAtTime(peak, vt + (SOFT.test(cons) ? 0.07 : 0.035));
  amp.gain.setTargetAtTime(peak * 0.85, vt + 0.1, 0.2);
  amp.gain.setTargetAtTime(0.0001, end, 0.04);
  for (const [freq, a] of table) {
    const bp = kit.filter('bandpass', freq, freq / (freq < 1000 ? 90 : 140));
    const g = kit.gain(a * 3.2);
    mix.connect(bp).connect(g).connect(amp);
  }
  // A bit of the raw tone for body
  const body = kit.filter('lowpass', 900, 0.7);
  const bg = kit.gain(0.18);
  mix.connect(body).connect(bg).connect(amp);
  amp.connect(out);

  if (harm) return;
  if (!adlib) {
    // Breath through the same mouth shape
    const n = kit.noiseSrc(vt, end + 0.1);
    const nb = kit.filter('bandpass', table[1][0], 2);
    const ng = kit.gain(0);
    ng.gain.setValueAtTime(0.0001, vt);
    ng.gain.linearRampToValueAtTime(vel * 0.025, vt + 0.05);
    ng.gain.setTargetAtTime(0.0001, end, 0.05);
    n.connect(nb).connect(ng).connect(out);
  }

  // Consonant
  if (consLen) {
    const cn = kit.noiseSrc(t, t + consLen + 0.05);
    const cf = kit.filter(NOISY.test(cons) ? 'highpass' : 'bandpass', /^f|^th/.test(cons) ? 2500 : NOISY.test(cons) ? 5200 : 1800, 1);
    const cg = kit.gain(0);
    cg.gain.setValueAtTime(0.0001, t);
    cg.gain.linearRampToValueAtTime(vel * (NOISY.test(cons) ? 0.22 : 0.35), t + 0.005);
    cg.gain.setTargetAtTime(0.0001, t + consLen * 0.5, consLen / 3);
    cn.connect(cf).connect(cg).connect(out);
  }
}
