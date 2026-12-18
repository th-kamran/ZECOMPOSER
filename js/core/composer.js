// The composer: turns song settings into a full score (sections, chords,
// drums, bass, harmony, melody and sung syllables). Everything is driven by a
// seed, so the same settings always give the same song.

import { Rng, hashString } from './rng.js';
import { GENRES, MOODS, DRUMS, SCALES, chordFromDegree, scaleNotes } from './theory.js';
import { parseLyrics, lineSyllables, vowelOf, consonantOf, writeLyrics } from './lyrics.js';

export const ENGINES = {
  lite: { name: 'ZE-1 Lite', note: 'Fast, about a minute' },
  studio: { name: 'ZE-1 Studio', note: 'Full arrangement' },
  wild: { name: 'ZE-1 Wild', note: 'Experimental twists' },
};

const INTENSITY = { intro: 'low', verse: 'mid', prechorus: 'mid', chorus: 'high', bridge: 'low', break: 'low', drop: 'high', outro: 'low' };
const LABEL = { intro: 'Intro', verse: 'Verse', prechorus: 'Pre-chorus', chorus: 'Chorus', bridge: 'Bridge', break: 'Break', drop: 'Drop', outro: 'Outro' };
for (const table of [ENGINES, INTENSITY, LABEL]) Object.setPrototypeOf(table, null);

// Fill defaults so a partial spec (from the UI or a share link) is complete.
export function normalizeSpec(input) {
  const s = { ...input };
  s.seed = (s.seed ?? 1) >>> 0;
  const rng = new Rng(s.seed);
  s.genre = GENRES[s.genre] ? s.genre : 'pop';
  const g = GENRES[s.genre];
  s.mood = MOODS[s.mood] ? s.mood : rng.pick(Object.keys(MOODS));
  const m = MOODS[s.mood];
  s.engine = ENGINES[s.engine] ? s.engine : 'studio';
  if (!s.scale || !SCALES[s.scale]) {
    s.scale = m.scale && (g.scales.includes(m.scale) || s.engine === 'wild' || ['minor', 'major'].includes(m.scale)) ? m.scale : rng.pick(g.scales);
    if (s.engine === 'wild' && rng.chance(0.5)) s.scale = rng.pick(Object.keys(SCALES));
  }
  if (s.key == null || isNaN(s.key)) s.key = rng.int(0, 11);
  if (!s.bpm) {
    const base = rng.range(g.bpm[0], g.bpm[1]) * (m.tempo || 1) * (s.tempoHint || 1);
    s.bpm = Math.round(Math.max(56, Math.min(180, base)));
  }
  s.voice = s.voice === 'male' ? 'male' : 'female';
  s.instrumental = !!s.instrumental;
  s.instruments = Array.isArray(s.instruments) ? s.instruments : [];
  s.extend = s.extend | 0;
  if (!s.instrumental && !(s.lyrics || '').trim()) {
    const w = writeLyrics({ topic: s.topic || '', mood: s.mood, seed: s.seed, structure: s.engine === 'lite' ? ['verse', 'chorus'] : ['verse', 'chorus', 'verse', 'chorus', 'bridge', 'chorus'] });
    s.lyrics = w.text;
    if (!s.title) s.title = w.title;
  }
  if (!s.title) s.title = 'Untitled ' + g.name;
  return s;
}

// Longest song the engine will make. A share link or pasted lyrics can hold
// thousands of short lines (or hundreds of [Intro] tags); without a cap that
// is an hours-long song that no browser can render. Sections past the cap are
// dropped (the outro is kept); the last section that fits keeps only the lyric
// lines that fit.
export const MAX_SONG_SECONDS = 600;
const lineBars = (l) => (lineSyllables(l).length > 13 ? 4 : 2);

function capPlan(plan, bpm) {
  const maxBars = Math.max(16, Math.floor(MAX_SONG_SECONDS / ((4 * 60) / bpm)));
  if (plan.reduce((a, p) => a + p.bars, 0) <= maxBars) return plan;
  const last = plan[plan.length - 1];
  const outro = last && last.type === 'outro' && !last.lines.length ? last : null;
  let budget = maxBars - (outro ? outro.bars : 0);
  const out = [];
  for (const p of outro ? plan.slice(0, -1) : plan) {
    if (p.bars <= budget) { out.push(p); budget -= p.bars; continue; }
    const room = Math.floor(budget / 4) * 4;
    if (p.lines.length && room >= 4) {
      const lines = []; let bars = 0;
      for (const l of p.lines) { const b = lineBars(l); if (bars + b > room) break; lines.push(l); bars += b; }
      if (lines.length) out.push({ ...p, lines, bars: Math.max(4, Math.ceil(bars / 4) * 4) });
    }
    break;
  }
  if (outro) out.push(outro);
  out.capped = true;
  return out;
}

function planSections(spec, rng) {
  return capPlan(planSectionsUncapped(spec, rng), spec.bpm);
}

function planSectionsUncapped(spec, rng) {
  const plan = [];
  if (!spec.instrumental) {
    const parsed = parseLyrics(spec.lyrics);
    if (!parsed.some((p) => p.type === 'intro')) plan.push({ type: 'intro', bars: 4, lines: [] });
    for (const p of parsed) {
      let bars = 0;
      for (const l of p.lines) bars += lineBars(l);
      bars = Math.max(4, Math.ceil(bars / 4) * 4);
      if (!p.lines.length) bars = 4;
      plan.push({ type: p.type, bars, lines: p.lines });
    }
    const chorus = parsed.filter((p) => p.type === 'chorus').pop();
    for (let i = 0; i < spec.extend; i++) {
      plan.push({ type: 'break', bars: 4, lines: [] });
      if (chorus) plan.push({ type: 'chorus', bars: Math.max(4, Math.ceil(chorus.lines.length * 2 / 4) * 4), lines: chorus.lines });
      else plan.push({ type: 'chorus', bars: 8, lines: [] });
    }
    if (!parsed.some((p) => p.type === 'outro')) plan.push({ type: 'outro', bars: 4, lines: [] });
  } else {
    let core;
    if (spec.engine === 'lite') core = ['verse', 'chorus', 'verse', 'chorus'];
    else if (spec.engine === 'wild') core = rng.pick([
      ['verse', 'drop', 'break', 'verse', 'chorus', 'drop'],
      ['verse', 'chorus', 'bridge', 'drop', 'chorus'],
      ['break', 'verse', 'chorus', 'break', 'chorus', 'drop'],
    ]);
    else core = ['verse', 'chorus', 'verse', 'chorus', 'bridge', 'chorus'];
    for (let i = 0; i < spec.extend; i++) core.push('verse', 'chorus');
    plan.push({ type: 'intro', bars: 4, lines: [] });
    for (const c of core) plan.push({ type: c, bars: c === 'bridge' || c === 'break' ? 4 : 8, lines: [] });
    plan.push({ type: 'outro', bars: 4, lines: [] });
    // Fit a requested duration by trimming or repeating the middle
    if (spec.duration) {
      const secPerBar = (4 * 60) / spec.bpm;
      const want = Math.max(8, Math.round(spec.duration / secPerBar));
      let total = plan.reduce((a, p) => a + p.bars, 0);
      while (total > want + 4 && plan.length > 3) { total -= plan[plan.length - 2].bars; plan.splice(plan.length - 2, 1); }
      while (total < want - 4) { const t = rng.pick(['verse', 'chorus']); plan.splice(plan.length - 1, 0, { type: t, bars: 8, lines: [] }); total += 8; }
    }
  }
  return plan;
}

export function compose(inputSpec) {
  const spec = normalizeSpec(inputSpec);
  const rng = new Rng(spec.seed);
  const g = { ...GENRES[spec.genre] };
  // Instrument requests from the description override genre defaults
  for (const inst of spec.instruments) {
    if (['piano', 'epiano', 'guitar', 'sitar'].includes(inst)) g.keys = inst;
    else if (['strings', 'organ', 'pad'].includes(inst)) g.pad = inst;
    else if (['flute', 'sax', 'bell'].includes(inst)) g.lead = inst;
    else if (inst === 'sub808') g.bass = 'sub808';
    else if (inst === 'supersaw') { g.lead = 'supersaw'; }
  }
  const engine = spec.engine;
  const plan = planSections(spec, rng);
  const beatsPerBar = 4;

  // Chord progressions per section type
  const progFor = {};
  const pickProg = (type) => {
    if (progFor[type]) return progFor[type];
    const bank = type === 'chorus' || type === 'drop' ? g.prog.chorus : type === 'bridge' || type === 'break' ? rng.pick([g.prog.verse, g.prog.chorus]) : g.prog.verse;
    let p = rng.pick(bank).slice();
    if (type === 'bridge') p = [p[2], p[3], p[0], p[1]];
    if (engine === 'wild' && rng.chance(0.5)) p = p.map((d) => (rng.chance(0.25) ? (d + rng.int(1, 5)) % 7 : d));
    progFor[type] = p;
    return p;
  };
  const slowHarmony = spec.bpm < 76 || g.sparse;

  // Lay out sections in time
  const sections = [];
  let bar = 0;
  const keyChangeAt = (engine === 'wild' || (engine === 'studio' && rng.chance(0.3)))
    ? plan.map((p, i) => (p.type === 'chorus' ? i : -1)).filter((i) => i >= 0).pop() : -1;
  plan.forEach((p, i) => {
    const prog = pickProg(p.type === 'intro' ? 'verse' : p.type === 'outro' ? 'chorus' : p.type);
    const shift = keyChangeAt > 0 && i >= keyChangeAt && plan.filter((q) => q.type === 'chorus').length > 1 ? 2 : 0;
    const chords = [];
    for (let b = 0; b < p.bars; b++) {
      const idx = slowHarmony ? Math.floor(b / 2) % prog.length : b % prog.length;
      chords.push(prog[idx]);
    }
    sections.push({ ...p, index: i, label: LABEL[p.type] || p.type, startBar: bar, startBeat: bar * beatsPerBar, chords, shift, intensity: INTENSITY[p.type] || 'mid' });
    bar += p.bars;
  });
  const totalBars = bar;
  const totalBeats = totalBars * beatsPerBar;

  // Per-bar chord lookup (absolute pitch classes)
  const barInfo = [];
  for (const s of sections) {
    s.chords.forEach((deg, b) => {
      const offs = chordFromDegree(spec.scale, deg, { sevenths: !!g.sevenths, power: false });
      barInfo.push({ deg, root: spec.key + s.shift + offs[0], tones: offs.map((o) => spec.key + s.shift + o), section: s, shift: s.shift });
    });
  }
  const chordAtBeat = (beat) => barInfo[Math.min(barInfo.length - 1, Math.max(0, Math.floor(beat / beatsPerBar)))];

  const tracks = {};
  const track = (id, stem, inst, opts = {}) => (tracks[id] ||= { id, stem, inst, notes: [], gain: opts.gain ?? 1, pan: opts.pan ?? 0 });
  const swingT = (step) => {
    let t = step * 0.25;
    if (step % 2 === 1) t += g.swing * 0.12;
    if (g.walking && step % 4 === 2) t += g.swing * 0.16;
    return t;
  };
  const hum = (r, amt = 0.08) => 1 - amt + r.next() * amt;

  // ---- Drums ----
  const drumStyle = DRUMS[g.drums] || DRUMS.pop;
  const dr = rng.fork('drums');
  const map = { k: 'kick', s: 'snare', c: 'clap', h: 'hat', o: 'ohat', r: 'ride', t: 'tom', T: 'tomHi', p: 'perc' };
  for (const s of sections) {
    let level = s.intensity;
    if (s.type === 'intro' && g.drums !== 'none') level = 'low';
    const pat = drumStyle[level] || {};
    for (let b = 0; b < s.bars; b++) {
      const barBeat = s.startBeat + b * 4;
      const lastBar = b === s.bars - 1;
      // Intro/outro: thin the drums at the very start and end
      if (s.type === 'intro' && b < Math.min(2, s.bars - 1) && !g.sparse) continue;
      if (s.type === 'outro' && b >= s.bars - 1) {
        if (pat.k) track('kick', 'drums', 'kick').notes.push({ t: barBeat, d: 1, m: 36, v: 0.9 });
        track('crash', 'drums', 'crash').notes.push({ t: barBeat, d: 4, m: 49, v: 0.6 });
        continue;
      }
      for (const [code, steps] of Object.entries(pat)) {
        for (let st = 0; st < 16; st++) {
          if (steps[st] !== 'x') continue;
          // Fill: last bar of a section before a chorus/drop gets a snare roll
          if (lastBar && st >= 12 && code === 'h' && level !== 'low') continue;
          let v = hum(dr) * (st % 4 === 0 ? 1 : st % 2 === 0 ? 0.8 : 0.62);
          if (code === 'h' && g.drums === 'trap') v *= 0.75;
          track(map[code], 'drums', map[code], { pan: code === 'h' || code === 'o' ? 0.25 : code === 'p' ? -0.3 : code === 'T' ? 0.3 : 0 })
            .notes.push({ t: barBeat + swingT(st), d: code === 'o' ? 0.5 : 0.25, m: 36, v });
        }
      }
      // Trap hi-hat rolls
      if (g.drums === 'trap' && level !== 'low' && dr.chance(0.35)) {
        const at = dr.pick([6, 10, 14]);
        for (let i = 0; i < 6; i++) track('hat', 'drums', 'hat').notes.push({ t: barBeat + at * 0.25 + i * (0.5 / 6), d: 0.08, m: 36, v: 0.5 + i * 0.06 });
      }
      const next = sections[s.index + 1];
      if (lastBar && next && ['chorus', 'drop'].includes(next.type) && g.drums !== 'none') {
        const inst = g.drums === 'cinematic' || g.drums === 'madal' ? 'tom' : 'snare';
        for (let i = 0; i < 8; i++) track(inst, 'drums', inst).notes.push({ t: barBeat + 2 + i * 0.25, d: 0.2, m: 36, v: 0.45 + i * 0.07 });
      }
    }
    // Crash at section starts with energy, riser into choruses
    if (['chorus', 'drop'].includes(s.type) && g.drums !== 'none') track('crash', 'drums', 'crash').notes.push({ t: s.startBeat, d: 4, m: 49, v: 0.7 });
    const next = sections[s.index + 1];
    if (next && ['chorus', 'drop'].includes(next.type) && ['four', 'pop', 'trap'].includes(g.drums) && s.bars >= 4) {
      track('riser', 'drums', 'riser', { gain: 0.6 }).notes.push({ t: s.startBeat + (s.bars - 2) * 4, d: 8, m: 60, v: 0.6 });
    }
  }

  // ---- Bass ----
  const br = rng.fork('bass');
  const bassInst = g.bass;
  const bassNote = (pc) => { let m = 36 + ((pc % 12) + 12) % 12; if (m > 45) m -= 12; return m; };
  if (bassInst !== 'none') {
    const bt = track('bass', 'bass', bassInst, { gain: 1 });
    for (const s of sections) {
      if (s.type === 'intro' && !g.sparse && s.bars > 2) {
        // bass enters on the second half of the intro
      }
      for (let b = 0; b < s.bars; b++) {
        if (s.type === 'intro' && b < s.bars / 2) continue;
        const beat0 = s.startBeat + b * 4;
        const ch = chordAtBeat(beat0);
        const root = bassNote(ch.root);
        const fifth = root + 7 > 47 ? root - 5 : root + 7;
        const low = s.intensity === 'low';
        if (bassInst === 'sub808') {
          const kicks = (drumStyle[s.intensity]?.k || 'x.......x.......');
          const hits = [...kicks].map((c, i) => (c === 'x' ? i : -1)).filter((i) => i >= 0);
          hits.forEach((st, i) => {
            const end = i + 1 < hits.length ? hits[i + 1] : 16;
            bt.notes.push({ t: beat0 + st * 0.25, d: (end - st) * 0.25, m: root, v: 0.95, glide: br.chance(0.12) ? root + 12 : null });
          });
        } else if (bassInst === 'upright' || g.walking) {
          const next = bassNote(chordAtBeat(beat0 + 4).root);
          const scaleTones = scaleNotes(spec.scale, spec.key + ch.shift, 28, 52);
          const steps = [root, br.pick([root + 4, root + 3, fifth]), fifth, next + (br.chance(0.5) ? 1 : -1)];
          steps.forEach((m, i) => {
            const snapped = i === 3 ? m : scaleTones.reduce((a, x) => (Math.abs(x - m) < Math.abs(a - m) ? x : a), m);
            bt.notes.push({ t: beat0 + i + (i % 2 ? g.swing * 0.08 : 0), d: 0.9, m: snapped, v: 0.85 * hum(br) });
          });
        } else if (bassInst === 'acidBass') {
          const pool = [root, root, root + 12, fifth, root + 10, root + 3];
          for (let st = 0; st < 16; st++) {
            if (br.chance(low ? 0.35 : 0.7) || st === 0) bt.notes.push({ t: beat0 + st * 0.25, d: 0.22, m: br.pick(pool), v: br.chance(0.3) ? 1 : 0.7, accent: br.chance(0.3) });
          }
        } else if (g.drums === 'four') {
          // Off-beat house bass
          for (let q = 0; q < 4; q++) bt.notes.push({ t: beat0 + q + 0.5, d: 0.4, m: q === 3 && br.chance(0.4) ? fifth : root, v: 0.9 });
        } else if (bassInst === 'pickBass' || g.drums === 'rock') {
          for (let e = 0; e < 8; e++) bt.notes.push({ t: beat0 + e * 0.5, d: 0.45, m: e === 7 && br.chance(0.4) ? fifth : root, v: e % 2 ? 0.75 : 0.95 });
        } else if (g.drums === 'reggaeton') {
          [0, 0.75, 1.5, 2, 2.75, 3.5].forEach((o) => bt.notes.push({ t: beat0 + o, d: 0.5, m: root, v: 0.9 }));
        } else if (low || g.sparse) {
          bt.notes.push({ t: beat0, d: 3.8, m: root, v: 0.85 });
        } else {
          bt.notes.push({ t: beat0, d: 1.4, m: root, v: 0.95 });
          bt.notes.push({ t: beat0 + 1.5, d: 0.5, m: br.chance(0.5) ? root : root + 12, v: 0.7 });
          bt.notes.push({ t: beat0 + 2, d: 1.2, m: br.chance(0.5) ? fifth : root, v: 0.85 });
          if (br.chance(0.5)) bt.notes.push({ t: beat0 + 3.5, d: 0.4, m: root + (br.chance(0.5) ? 12 : 10), v: 0.7 });
        }
      }
    }
  }

  // ---- Harmony: keys and pads ----
  const kr = rng.fork('keys');
  let prevVoicing = null;
  const voice = (tones, center = 64) => {
    // choose inversion nearest to the previous voicing (smooth voice leading)
    const options = [];
    for (let inv = 0; inv < tones.length; inv++) {
      for (const base of [center - 12, center - 5, center]) {
        const v = tones.map((t, i) => {
          let m = base + ((t - base) % 12 + 12) % 12;
          if (i < inv) m += 12;
          return m;
        }).sort((a, b) => a - b);
        options.push(v);
      }
    }
    const score = (v) => (prevVoicing ? v.reduce((a, m, i) => a + Math.abs(m - (prevVoicing[i] ?? m)), 0) : 0) + Math.abs(v[0] - center + 5) * 0.6;
    const best = options.sort((a, b) => score(a) - score(b))[0];
    prevVoicing = best;
    return best;
  };

  const keysInst = g.keys;
  const kt = track('keys', 'harmony', keysInst, { pan: -0.15 });
  const padInst = g.pad;
  const pt = padInst !== 'none' ? track('pad', 'harmony', padInst, { pan: 0.15 }) : null;
  const guitarPattern = kr.pick(['D.DU.UDU', 'D..UD.DU', 'D.D.DUDU']);
  const stabPattern = kr.pick([[0.5, 1.5, 2.5, 3.5], [0.5, 1.75, 2.5, 3.25], [0, 0.75, 1.5, 2.5, 3.25]]);
  for (const s of sections) {
    const quiet = s.intensity === 'low';
    for (let b = 0; b < s.bars; b++) {
      const beat0 = s.startBeat + b * 4;
      const ch = chordAtBeat(beat0);
      const v = voice(ch.tones, keysInst === 'guitar' ? 58 : 62);
      const vel = (quiet ? 0.55 : s.intensity === 'high' ? 0.85 : 0.7) * hum(kr);
      if (s.type === 'outro' && b === s.bars - 1) { v.forEach((m) => kt.notes.push({ t: beat0, d: 4, m, v: 0.6 })); continue; }
      switch (keysInst) {
        case 'guitar': {
          [...guitarPattern].forEach((c, i) => {
            if (c === '.') return;
            if (quiet && i % 2) return;
            const up = c === 'U';
            const notes = up ? v.slice().reverse() : v.concat([v[0] + 12]);
            notes.forEach((m, j) => kt.notes.push({ t: beat0 + i * 0.5 + j * 0.012 + (i % 2 ? g.swing * 0.06 : 0), d: 0.5, m, v: vel * (up ? 0.7 : 1) }));
          });
          break;
        }
        case 'stab':
          stabPattern.forEach((o) => v.forEach((m) => kt.notes.push({ t: beat0 + o, d: 0.3, m, v: vel })));
          break;
        case 'epiano':
          v.forEach((m, j) => kt.notes.push({ t: beat0 + j * 0.02, d: quiet ? 3.8 : 1.4, m, v: vel }));
          if (!quiet) v.forEach((m, j) => kt.notes.push({ t: beat0 + 2.5 + j * 0.02 + g.swing * 0.1, d: 1.3, m, v: vel * 0.8 }));
          break;
        case 'sitar': {
          const tones = v.concat([v[0] + 12]);
          [0, 0.75, 1.5, 2, 3, 3.5].forEach((o, i) => { if (!quiet || i % 2 === 0) kt.notes.push({ t: beat0 + o, d: 0.8, m: tones[i % tones.length] + 12, v: vel }); });
          break;
        }
        case 'bell':
        case 'pluck': {
          const seq = [0, 1, 2, 1, 2, 3 % v.length, 1, 2];
          const step = keysInst === 'bell' ? 0.5 : 0.5;
          seq.forEach((ix, i) => { if (!quiet || i % 2 === 0) kt.notes.push({ t: beat0 + i * step, d: 0.45, m: v[ix % v.length] + 12, v: vel * (i % 2 ? 0.7 : 1) }); });
          break;
        }
        case 'supersaw':
          v.forEach((m) => kt.notes.push({ t: beat0, d: 3.9, m, v: vel * 0.8, pump: g.drums === 'four' }));
          break;
        case 'piano':
        default: {
          if (g.arp >= 0.9 || (spec.genre === 'classical')) {
            // Alberti-style broken chord
            const bassM = v[0] - 12;
            const pat = [bassM, v[2], v[1], v[2], bassM, v[2], v[1], v[2]];
            pat.forEach((m, i) => kt.notes.push({ t: beat0 + i * 0.5, d: 0.6, m, v: vel * (i % 4 === 0 ? 1 : 0.7) }));
          } else if (quiet) {
            v.forEach((m) => kt.notes.push({ t: beat0, d: 3.8, m, v: vel }));
          } else {
            [0, 1.5, 2, 3].forEach((o, i) => v.forEach((m) => kt.notes.push({ t: beat0 + o, d: i === 0 ? 1.4 : 0.9, m, v: vel * (i ? 0.75 : 1) })));
            kt.notes.push({ t: beat0, d: 2, m: v[0] - 12, v: vel });
          }
        }
      }
      if (pt && !(s.type === 'intro' && b === 0 && g.drums !== 'none') && (!quiet || padInst === 'drone' || g.sparse || s.type === 'bridge' || s.type === 'intro')) {
        if (padInst === 'drone') {
          if (b % 2 === 0) [spec.key + 36 + 12, spec.key + 43 + 12].forEach((m) => pt.notes.push({ t: beat0, d: 8, m, v: 0.5 }));
        } else {
          v.forEach((m) => pt.notes.push({ t: beat0, d: 4, m: m - (padInst === 'strings' ? 0 : 12) + 12, v: quiet ? 0.45 : 0.6 }));
        }
      }
    }
  }

  // ---- Arpeggio ----
  const ar = rng.fork('arp');
  if (g.arp && ar.chance(Math.min(0.95, g.arp + (engine === 'wild' ? 0.3 : 0)))) {
    const at = track('arp', 'melody', g.keys === 'supersaw' || g.drums === 'four' ? 'pluck' : 'bell', { pan: 0.3, gain: 0.6 });
    const group = engine === 'wild' && ar.chance(0.5) ? 3 : 4;
    const rate = spec.bpm > 110 ? 0.25 : 0.5;
    for (const s of sections) {
      if (s.intensity === 'low' && !g.sparse) continue;
      for (let b = 0; b < s.bars; b++) {
        const beat0 = s.startBeat + b * 4;
        const ch = chordAtBeat(beat0);
        const tones = voice(ch.tones, 72);
        prevVoicing = null;
        const seq = [...tones, tones[0] + 12].slice(0, group);
        for (let i = 0; i < 4 / rate; i++) at.notes.push({ t: beat0 + i * rate, d: rate * 0.9, m: seq[i % seq.length], v: (i % group === 0 ? 0.8 : 0.55) * hum(ar) });
      }
    }
  }

  // ---- Melody helpers ----
  const melodyRange = (singer) => (singer === 'male' ? [48, 67] : singer === 'female' ? [58, 77] : [67, 86]);
  const memo = new Map();

  function pitchLine(r, onsets, durs, startBeat, range, { up = 0, endTonic = false, keyShift = 0 }) {
    const pool = scaleNotes(spec.scale, spec.key + keyShift, range[0], range[1], !!g.pentatonic);
    const mid = Math.round(pool.length * (0.4 + up * 0.15));
    let idx = Math.max(0, Math.min(pool.length - 1, mid + r.int(-1, 1)));
    const out = [];
    const peak = Math.floor(onsets.length * r.range(0.4, 0.7));
    for (let i = 0; i < onsets.length; i++) {
      const beat = startBeat + onsets[i];
      const ch = chordAtBeat(beat);
      const strong = Math.abs(onsets[i] % 1) < 0.01 && Math.round(onsets[i]) % 2 === 0;
      const dir = i < peak ? 1 : -1;
      let step = r.weighted([[0, 2], [dir, 5], [-dir, 2], [2 * dir, 2], [-2 * dir, 1], [3 * dir, 0.6]]);
      idx = Math.max(0, Math.min(pool.length - 1, idx + step));
      let m = pool[idx];
      const isLast = i === onsets.length - 1;
      if (strong || isLast || durs[i] >= 1) {
        // land on a chord tone
        const targets = isLast && endTonic ? [spec.key + keyShift] : ch.tones;
        let best = m, bd = 99;
        for (const cand of pool) {
          if (!targets.some((t) => ((cand - t) % 12 + 12) % 12 === 0)) continue;
          const d = Math.abs(cand - m);
          if (d < bd) { bd = d; best = cand; }
        }
        m = best; idx = pool.indexOf(m);
      }
      out.push(m);
    }
    return out;
  }

  function rhythmFor(r, count, bars) {
    // returns onsets and durations (in beats) for `count` notes over `bars` bars
    const unitsPerBeat = count > bars * 7 ? 4 : 2; // 16ths if crowded, else 8ths
    const total = bars * 4 * unitsPerBeat;
    const rest = unitsPerBeat; // breath at the end
    const avail = total - rest;
    const n = Math.min(count, avail);
    const d = new Array(n).fill(1);
    let extra = avail - n;
    // give the last note more length, then lengthen word starts
    const lastAdd = Math.min(extra, unitsPerBeat * 2);
    d[n - 1] += lastAdd; extra -= lastAdd;
    let guard = 0;
    while (extra > 0 && guard++ < 500) {
      const i = r.int(0, Math.max(0, n - 2));
      if (d[i] < unitsPerBeat * 2) { d[i] += 1; extra -= 1; }
    }
    if (extra > 0) d[n - 1] += extra;
    const onsets = []; let acc = 0;
    for (const x of d) { onsets.push(acc / unitsPerBeat); acc += x; }
    return { onsets, durs: d.map((x) => x / unitsPerBeat * 0.92) };
  }

  // ---- Vocals ----
  const lyricLines = [];
  if (!spec.instrumental) {
    const vt = track('vocal', 'vocals', 'voice', { gain: 1 });
    const range = melodyRange(spec.voice);
    for (const s of sections) {
      if (!s.lines.length) continue;
      let beat = s.startBeat;
      const isChorus = s.type === 'chorus';
      s.lines.forEach((text, li) => {
        const syl = lineSyllables(text);
        const bars = syl.length > 13 ? 4 : 2;
        if (!syl.length) { beat += bars * 4; return; }
        const key = `${s.type}|${li}|${text}|${s.shift}`;
        let mel = memo.get(key);
        if (!mel) {
          const r = new Rng(hashString(`${spec.seed}:${key}`));
          const { onsets, durs } = rhythmFor(r, syl.length, bars);
          const pitches = pitchLine(r, onsets, durs, beat, range, { up: isChorus ? 1.3 : s.type === 'bridge' ? 0.6 : 0, endTonic: li === s.lines.length - 1, keyShift: s.shift });
          mel = { onsets, durs, pitches };
          memo.set(key, mel);
        }
        lyricLines.push({ t: beat, d: bars * 4, text, section: s.label });
        mel.onsets.forEach((o, i) => {
          if (!syl[i]) return;
          vt.notes.push({ t: beat + o, d: mel.durs[i], m: mel.pitches[i], v: 0.85 * (syl[i].first ? 1 : 0.9), syl: syl[i].text, vowel: vowelOf(syl[i].text), cons: consonantOf(syl[i].text) });
        });
        beat += bars * 4;
      });
    }
  }

  // ---- Lead melody (instrumental hooks) ----
  const lr = rng.fork('lead');
  const leadInst = g.lead;
  const lt = track('lead', 'melody', leadInst, { pan: 0.05, gain: 0.85 });
  const motifs = {};
  for (const s of sections) {
    const vocalHere = !spec.instrumental && s.lines.length;
    if (vocalHere) continue;
    if (s.type === 'outro' && !spec.instrumental) continue;
    if (s.intensity === 'low' && spec.instrumental && s.type !== 'bridge' && !g.sparse && s.type !== 'intro') continue;
    const type = ['drop', 'chorus'].includes(s.type) ? 'A' : s.type === 'verse' ? 'B' : 'C';
    if (!spec.instrumental && s.type === 'intro') { /* vocal songs: intro hook */ }
    for (let b = 0; b < s.bars; b += 2) {
      const beat0 = s.startBeat + b * 4;
      const phraseIdx = (b / 2) % 4;
      const mkey = `${type}|${phraseIdx}|${s.shift}`;
      let mot = motifs[mkey];
      if (!mot) {
        const base = motifs[`${type}|0|${s.shift}`];
        const r = lr.fork(mkey);
        const density = s.intensity === 'high' ? r.int(6, 10) : s.intensity === 'low' ? r.int(3, 5) : r.int(5, 8);
        // phrases 0 and 2 share a rhythm (call), 1 and 3 answer
        const rh = phraseIdx === 2 && base ? { onsets: base.onsets, durs: base.durs } : rhythmFor(r, density, 2);
        const pitches = phraseIdx === 2 && base
          ? base.pitches.map((m) => m + (r.chance(0.5) ? 0 : 2))
          : pitchLine(r, rh.onsets, rh.durs, beat0, melodyRange(null), { up: type === 'A' ? 1 : 0, endTonic: phraseIdx === 3, keyShift: s.shift });
        mot = motifs[mkey] = { ...rh, pitches };
      }
      if (b + 2 > s.bars && s.bars % 2) break;
      mot.onsets.forEach((o, i) => lt.notes.push({ t: beat0 + o, d: mot.durs[i], m: mot.pitches[i], v: 0.8 * hum(lr) }));
    }
  }

  // Lo-fi crackle bed
  if (g.lofi) track('vinyl', 'drums', 'vinyl', { gain: 0.5 }).notes.push({ t: 0, d: totalBeats, m: 60, v: 0.5 });

  const list = Object.values(tracks).filter((t) => t.notes.length);
  for (const t of list) t.notes.sort((a, b) => a.t - b.t);
  return {
    spec,
    bpm: spec.bpm,
    beatsPerBar,
    totalBeats,
    seconds: (totalBeats * 60) / spec.bpm,
    sections: sections.map(({ type, label, startBeat, bars, intensity, shift }) => ({ type, label, startBeat, bars, intensity, shift })),
    tracks: list,
    lyricLines,
    genre: g,
    capped: !!plan.capped,
  };
}
