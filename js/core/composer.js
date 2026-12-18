// The composer: turns song settings into a full score (sections, chords,
// drums, bass, harmony, melody and sung syllables). Everything is driven by a
// seed, so the same settings always give the same song.

import { Rng, hashString } from './rng.js';
import { GENRES, MOODS, DRUMS, SCALES, chordFromDegree, scaleNotes } from './theory.js';
import { parseLyrics, lineSyllables, leadSyllables, lineParts, vowelOf, consonantOf, writeLyrics } from './lyrics.js';

export const ENGINES = {
  lite: { name: 'ZE-1 Lite', note: 'Fast, about a minute' },
  studio: { name: 'ZE-1 Studio', note: 'Full arrangement' },
  wild: { name: 'ZE-1 Wild', note: 'Experimental twists' },
};

// 'solo' is an instrumental solo in a vocal song: the lead instrument plays
// the chorus motif over the chorus chords. Lyrics never make one. 'build' is
// a build-up into the last chorus of a long song: a rising snare roll and a
// pulsing bass. Lyrics never make one either.
const INTENSITY = { intro: 'low', verse: 'mid', prechorus: 'mid', chorus: 'high', bridge: 'low', break: 'low', drop: 'high', outro: 'low', solo: 'mid', build: 'mid' };
const LABEL = { intro: 'Intro', verse: 'Verse', prechorus: 'Pre-chorus', chorus: 'Chorus', bridge: 'Bridge', break: 'Break', drop: 'Drop', outro: 'Outro', solo: 'Solo', build: 'Build-up' };
for (const table of [ENGINES, INTENSITY, LABEL]) Object.setPrototypeOf(table, null);

// A number from a spec field: numbers and numeric strings only, so odd values
// (objects, booleans, symbols) from a hand-made spec can't throw or coerce.
const toNum = (v) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN);
export const MIN_BPM = 50;
export const MAX_BPM = 200;

// Fill defaults so a partial spec (from the UI or a share link) is complete.
// Any input object gives a spec that compose() can use: out-of-range or
// non-numeric values are clamped or replaced by defaults (same limits as
// share links), so compose never throws on them.
export function normalizeSpec(input) {
  const s = { ...input };
  const seed = toNum(s.seed ?? 1);
  s.seed = Number.isFinite(seed) ? seed >>> 0 : 0;
  for (const k of ['lyrics', 'topic', 'title']) if (s[k] != null && typeof s[k] !== 'string') delete s[k];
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
  const key = toNum(s.key);
  if (s.key == null || !Number.isFinite(key)) s.key = rng.int(0, 11);
  else s.key = ((Math.round(key) % 12) + 12) % 12;
  const bpm = toNum(s.bpm);
  if (Number.isFinite(bpm) && bpm > 0) s.bpm = Math.min(MAX_BPM, Math.max(MIN_BPM, bpm));
  else {
    const hint = toNum(s.tempoHint);
    const base = rng.range(g.bpm[0], g.bpm[1]) * (m.tempo || 1) * (Number.isFinite(hint) && hint ? hint : 1);
    s.bpm = Math.round(Math.max(56, Math.min(180, base)));
  }
  s.voice = s.voice === 'male' ? 'male' : 'female';
  s.instrumental = !!s.instrumental;
  s.instruments = Array.isArray(s.instruments) ? s.instruments : [];
  s.extend = Math.max(0, Math.min(4, Math.trunc(toNum(s.extend)) || 0));
  const dur = cleanDuration(s.duration);
  if (dur) s.duration = dur; else delete s.duration;
  if (!s.instrumental && !(s.lyrics || '').trim()) {
    const w = s.duration ? writeFittedLyrics(s)
      : writeLyrics({ topic: s.topic || '', mood: s.mood, seed: s.seed, structure: s.engine === 'lite' ? ['verse', 'chorus'] : ['verse', 'chorus', 'verse', 'chorus', 'bridge', 'chorus'] });
    s.lyrics = w.text;
    if (!s.title) s.title = w.title;
  }
  if (!s.title) s.title = 'Untitled ' + g.name;
  return s;
}

// Longest song the engine will make. A share link or pasted lyrics can hold
// thousands of short lines (or hundreds of [Intro] tags); without a cap that
// is an hours-long song that no browser can render. Sections past the cap are
// dropped, but the outro (sung or not) is kept and ends the song: what goes is
// whatever comes just before it (chorus repeats, extensions, late sections).
// The last section that fits keeps only the lyric lines that fit.
export const MAX_SONG_SECONDS = 600;
// Ad-libs in round brackets are echoed by a backing voice and take no time
// of their own, so only the lead's syllables count.
const lineBars = (l) => (leadSyllables(l).length > 13 ? 4 : 2);

// The first lines of a sung section that fit in `room` bars (whole 4-bar
// blocks), or null when not even one line fits.
function firstLinesIn(p, room) {
  room = Math.floor(room / 4) * 4;
  if (room < 4) return null;
  const lines = []; let bars = 0;
  for (const l of p.lines) { const b = lineBars(l); if (bars + b > room) break; lines.push(l); bars += b; }
  return lines.length ? { ...p, lines, bars: Math.max(4, Math.ceil(bars / 4) * 4) } : null;
}

function capPlan(plan, bpm) {
  const maxBars = Math.max(16, Math.floor(MAX_SONG_SECONDS / ((4 * 60) / bpm)));
  if (plan.reduce((a, p) => a + p.bars, 0) <= maxBars) return plan;
  const last = plan[plan.length - 1];
  let outro = last && last.type === 'outro' ? last : null;
  // A sung outro too long for the cap keeps its first lines, leaving room
  // for the song before it.
  if (outro && outro.lines.length && outro.bars > maxBars - 8) outro = firstLinesIn(outro, maxBars - 8);
  let budget = maxBars - (outro ? outro.bars : 0);
  const out = [];
  for (const p of last && last.type === 'outro' ? plan.slice(0, -1) : plan) {
    if (p.bars <= budget) { out.push(p); budget -= p.bars; continue; }
    const part = p.lines.length ? firstLinesIn(p, budget) : null;
    if (part) out.push(part);
    break;
  }
  // A break (or another lead-in of a long song's arrangement) whose chorus
  // was cut would lead into nothing: the outro follows the last sung or full
  // section instead.
  while (out.length > 1 && ((out.at(-1).type === 'break' && !out.at(-1).lines.length) || out.at(-1).leadIn)) out.pop();
  if (outro) out.push(outro);
  out.capped = true;
  if (plan.arranged) out.arranged = true;
  return out;
}

function planSections(spec, rng) {
  return capPlan(spec.duration ? planToDuration(spec, rng) : planSectionsUncapped(spec, rng), spec.bpm);
}

// Without a requested duration the lyrics (or the engine) decide the song's
// shape. This is the Custom mode path and the default for share links that
// carry no duration.
function planSectionsUncapped(spec, rng) {
  const plan = [];
  if (!spec.instrumental) {
    const parsed = parseLyrics(spec.lyrics);
    if (!parsed.some((p) => p.type === 'intro')) plan.push({ type: 'intro', bars: 4, lines: [] });
    for (const p of parsed) plan.push({ type: p.type, bars: sectionBars(p.lines), lines: p.lines });
    const chorus = parsed.filter((p) => p.type === 'chorus').pop();
    let ext = [];
    if (spec.extend >= 2) {
      // Two or more extensions: varied, like a long fitted song.
      const c = chorus ? { bars: Math.max(4, Math.ceil(chorus.lines.length * 2 / 4) * 4), lines: chorus.lines } : { bars: 8, lines: [] };
      ext = arrangeRepeats(spec.extend, arrangeContext(spec, c, parsed));
      plan.arranged = true;
    } else {
      for (let i = 0; i < spec.extend; i++) {
        ext.push({ type: 'break', bars: 4, lines: [] });
        if (chorus) ext.push({ type: 'chorus', bars: Math.max(4, Math.ceil(chorus.lines.length * 2 / 4) * 4), lines: chorus.lines });
        else ext.push({ type: 'chorus', bars: 8, lines: [] });
      }
    }
    // Extensions go before the lyrics' own outro, never after it.
    plan.splice(parsed.at(-1)?.type === 'outro' ? plan.length - 1 : plan.length, 0, ...ext);
    if (!parsed.some((p) => p.type === 'outro')) plan.push({ type: 'outro', bars: 4, lines: [] });
  } else {
    const core = instrumentalCore(spec, rng);
    for (let i = 0; i < spec.extend; i++) core.push('verse', 'chorus');
    plan.push({ type: 'intro', bars: 4, lines: [] });
    for (const c of core) plan.push({ type: c, bars: c === 'bridge' || c === 'break' ? 4 : 8, lines: [] });
    plan.push({ type: 'outro', bars: 4, lines: [] });
  }
  return plan;
}

function instrumentalCore(spec, rng) {
  if (spec.engine === 'lite') return ['verse', 'chorus', 'verse', 'chorus'];
  if (spec.engine === 'wild') return rng.pick([
    ['verse', 'drop', 'break', 'verse', 'chorus', 'drop'],
    ['verse', 'chorus', 'bridge', 'drop', 'chorus'],
    ['break', 'verse', 'chorus', 'break', 'chorus', 'drop'],
  ]).slice();
  return ['verse', 'chorus', 'verse', 'chorus', 'bridge', 'chorus'];
}

// ---------- Fitting a requested duration ----------
// The song is built from whole bars and whole sections: a short request drops
// sections (and, if it must, shortens them), a long one adds more. Intro and
// outro lengths take up the last few bars. Every choice is a plain search over
// a small set of candidates with a fixed order, so the result depends only on
// the spec.

export const MIN_DURATION = 15;
export const MAX_DURATION = MAX_SONG_SECONDS;

function cleanDuration(d) {
  const x = toNum(d);
  if (!Number.isFinite(x) || x <= 0) return undefined;
  return Math.round(Math.min(MAX_DURATION, Math.max(MIN_DURATION, x)) * 10) / 10;
}

function sectionBars(lines) {
  if (!lines.length) return 4;
  let bars = 0;
  for (const l of lines) bars += lineBars(l);
  return Math.max(4, Math.ceil(bars / 4) * 4);
}

function fitTarget(spec) {
  const spb = (4 * 60) / spec.bpm;
  const target = spec.duration;
  const tol = Math.max(0.15 * target, 8);
  return { spb, target, tol, bars: target / spb, tolBars: tol / spb, maxBars: Math.max(16, Math.floor(MAX_SONG_SECONDS / spb)) };
}

// [bars, penalty]: a 4-bar intro and outro are the norm.
const INTRO_OPTS = [[4, 0], [2, 0.4], [8, 1.5], [1, 1.2], [0, 2]];
const OUTRO_OPTS = [[4, 0], [2, 0.4], [1, 1.2], [8, 1]];
// The lyrics' own sung intro or outro: no second intro is added, and the
// outro only gets a few instrumental bars after its last line.
const NO_INTRO = [[0, 0]];
const TAIL_OPTS = [[0, 0], [2, 0.2], [4, 0.6], [1, 1.2], [8, 1.5]];

// Best intro/outro around a body of `bodyBars`, with the body's own penalty.
function frame(ft, bodyBars, pen, { sungIntro = false, sungOutro = false } = {}) {
  let best = null;
  for (const [ib, ip] of sungIntro ? NO_INTRO : INTRO_OPTS) {
    for (const [ob, op] of sungOutro ? TAIL_OPTS : OUTRO_OPTS) {
      const total = ib + bodyBars + ob;
      const err = Math.abs(total * ft.spb - ft.target);
      const cost = pen + ip + op + (6 * err) / ft.tol + (err > ft.tol ? 40 + err : 0) + (total > ft.maxBars ? 1000 : 0);
      if (!best || cost < best.cost) best = { cost, intro: ib, outro: ob };
    }
  }
  return best;
}

// `tail` is the lyrics' own sung outro: it ends the song, after any
// extensions, and takes the outro bars as instrumental bars after its lines.
function framed(fit, body, extendItems, tail) {
  const plan = [];
  if (fit.intro) plan.push({ type: 'intro', bars: fit.intro, lines: [] });
  plan.push(...body, ...extendItems);
  plan.push(tail ? { ...tail, bars: tail.bars + fit.outro } : { type: 'outro', bars: fit.outro, lines: [] });
  return plan;
}

function planToDuration(spec, rng) {
  const ft = fitTarget(spec);
  if (!spec.instrumental) {
    const parsed = parseLyrics(spec.lyrics);
    if (parsed.some((p) => p.lines.length)) {
      const fitted = fitVocal(parsed, ft);
      const { fit, body, reps, tail } = fitted;
      const chorus = parsed.filter((p) => p.type === 'chorus').pop();
      const extItem = chorus ? { type: 'chorus', bars: sectionBars(chorus.lines), lines: chorus.lines } : { type: 'chorus', bars: 8, lines: [] };
      // Two or more chorus repeats (counting extensions): a varied
      // arrangement, if one fits the length as well.
      const arranged = reps.r + spec.extend >= 2 && reps.repItem && arrangeVocal(spec, ft, fitted, extItem);
      if (arranged) return colourLong(arranged, spec);
      const ext = [];
      for (let i = 0; i < spec.extend; i++) ext.push({ type: 'break', bars: 4, lines: [] }, { ...extItem });
      return colourLong(framed(fit, [...body, ...plainRepeats(reps)], ext, tail), spec);
    }
  }
  const { fit, body } = fitInstrumental(instrumentalCore(spec, rng), spec.engine, ft);
  const ext = [];
  for (let i = 0; i < spec.extend; i++) ext.push({ type: 'verse', bars: 8, lines: [] }, { type: 'chorus', bars: 8, lines: [] });
  const varied = varyInstrumental([...body, ...ext], spec);
  if (!varied) return framed(fit, body, ext);
  const plan = framed(fit, varied, []);
  plan.arranged = true;
  return plan;
}

const CLIMAX = new Set(['chorus', 'drop']);

function fitInstrumental(core, engine, ft) {
  const cycle = engine === 'wild' ? ['break', 'verse', 'drop', 'chorus'] : ['verse', 'chorus', 'bridge', 'chorus'];
  const full = (t) => (t === 'bridge' || t === 'break' ? 4 : 8);
  const main = core.slice();
  let sum = main.reduce((a, t) => a + full(t), 0);
  while (sum < ft.bars + ft.tolBars + 24 && main.length < 400) for (const t of cycle) { main.push(t); sum += full(t); }
  // A very short piece may start right at the first climax.
  const firstClimax = main.findIndex((t) => CLIMAX.has(t));
  const seqs = [[main, 0]];
  if (firstClimax > 0) seqs.push([main.slice(firstClimax), 1.5]);
  let best = null;
  for (const [seq, seqPen] of seqs) {
    const b = fitInstrumentalSeq(seq, seqPen, full, ft);
    if (!best || b.fit.cost < best.fit.cost) best = b;
  }
  return best;
}

function fitInstrumentalSeq(seq, seqPen, full, ft) {
  let best = null;
  let fullBars = 0;
  for (let k = 1; k <= seq.length; k++) {
    fullBars += full(seq[k - 1]);
    const types = seq.slice(0, k);
    const lastType = types[k - 1];
    // Sections that may be halved (8 -> 4): verses first, then the rest,
    // never the final section. Sections that may grow: bridges and breaks
    // (4 -> 8), then a doubled final chorus (+8).
    const shrink = [];
    types.forEach((t, i) => { if (t === 'verse' && i < k - 1) shrink.push(i); });
    types.forEach((t, i) => { if (t !== 'verse' && full(t) === 8 && i < k - 1) shrink.push(i); });
    if (full(lastType) === 8) shrink.push(k - 1);
    const grow = [];
    types.forEach((t, i) => { if (full(t) === 4) grow.push([i, 4, 0.5]); });
    if (CLIMAX.has(lastType)) grow.push([k - 1, 8, 0.8]);
    const growMax = grow.reduce((a, g) => a + g[1], 0);
    // Even fully halved this prefix is far too long: longer ones are too.
    if (fullBars - 4 * shrink.length > ft.bars + ft.tolBars + 16) break;
    if (fullBars + growMax + 16 < ft.bars - ft.tolBars) continue;
    const endPen = seqPen + (CLIMAX.has(lastType) ? 0 : 2.5);
    for (let m = 0; m <= shrink.length; m++) {
      let growBars = 0, growPen = 0;
      for (let gr = 0; gr <= grow.length; gr++) {
        if (gr) { growBars += grow[gr - 1][1]; growPen += grow[gr - 1][2]; }
        const bodyBars = fullBars - 4 * m + growBars;
        if (m === shrink.length && full(lastType) === 8 && gr && grow[gr - 1][0] === k - 1) continue; // halved and doubled
        const fit = frame(ft, bodyBars, endPen + 0.6 * m + (m === shrink.length && full(lastType) === 8 ? 0.6 : 0) + growPen);
        if (!best || fit.cost < best.fit.cost) best = { fit, k, m, gr, shrink, grow };
      }
    }
  }
  const bars = seq.slice(0, best.k).map(full);
  for (let i = 0; i < best.m; i++) bars[best.shrink[i]] -= 4;
  for (let i = 0; i < best.gr; i++) bars[best.grow[i][0]] += best.grow[i][1];
  return { fit: best.fit, body: seq.slice(0, best.k).map((type, i) => ({ type, bars: bars[i], lines: [] })) };
}

// Vocal songs keep the lyrics' order. Candidates: the first k sections
// (optionally starting at the first chorus), verses cut to their first half,
// the last section cut to its first lines, an instrumental solo between two
// choruses, and repeats of the chorus to make it longer (the first repeat
// after a short break or an instrumental solo, the rest after a break).
// `spare`: the lyrics were written here with sections to spare (see
// writeFittedLyrics), so leaving some out costs nothing.
function fitVocal(parsed, ft, { spare = false } = {}) {
  const body = parsed.filter((p) => p.lines.length || !['intro', 'outro'].includes(p.type));
  // A repeat sings the last chorus already heard; lyrics with no sung chorus
  // at all get an instrumental one.
  const anySung = body.some((p) => p.type === 'chorus' && p.lines.length);
  const repFor = (items) => {
    const c = items.filter((p) => p.type === 'chorus' && p.lines.length).pop();
    if (c) return { type: 'chorus', bars: sectionBars(c.lines), lines: c.lines };
    return anySung ? null : { type: 'chorus', bars: 8, lines: [] };
  };
  const hasChorus = body.some((p) => p.type === 'chorus');
  const firstChorus = body.findIndex((p) => p.type === 'chorus');
  const seqs = [[body, 0]];
  if (firstChorus > 0) seqs.push([body.slice(firstChorus), 2]);
  // The lyrics' own sung outro: a song long enough to repeat the chorus
  // sings it rather than leaving it out for one more repeat.
  const hasSungOutro = body.at(-1)?.type === 'outro';
  const sungCount = body.filter((p) => p.lines.length).length;
  let best = null;
  for (const [seq, seqPen] of seqs) {
    for (let k = 1; k <= seq.length; k++) {
      // Sung sections of the lyrics this candidate leaves out.
      const unsung = sungCount - seq.slice(0, k).filter((p) => p.lines.length).length;
      const prefix = seq.slice(0, k);
      const canHalve = prefix.some((p) => p.type === 'verse' && p.lines.length >= 4);
      for (const halve of canHalve ? [false, true] : [false]) {
        const items = prefix.map((p) => ({
          type: p.type,
          tag: p.tag,
          lines: halve && p.type === 'verse' && p.lines.length >= 4 ? p.lines.slice(0, Math.ceil(p.lines.length / 2)) : p.lines,
        }));
        const barsOf = items.map((it) => sectionBars(it.lines));
        // The lyrics' own sung intro/outro (empty ones were filtered out):
        // extensions go before a sung outro, and no intro is added before a
        // sung intro.
        const sungIntro = items[0].type === 'intro';
        const sungOutro = items[k - 1].type === 'outro';
        const core = sungOutro ? items.slice(0, -1) : items;
        const repItem = repFor(core);
        const repBars = repItem ? 4 + repItem.bars : 0;
        const total = barsOf.reduce((a, b) => a + b, 0);
        const last = items[k - 1];
        const truncs = [0];
        if (total > ft.bars) for (let t = 1; t < last.lines.length; t++) truncs.push(t);
        let prevBars = -1;
        for (const t of truncs) {
          const lastBars = sectionBars(last.lines.slice(0, last.lines.length - t));
          if (lastBars === prevBars) continue;
          prevBars = lastBars;
          const bars = total - barsOf[k - 1] + lastBars;
          if (t === 0 && bars - 8 > ft.bars + ft.tolBars + 16 && k > 1) continue;
          const rMax = repItem ? Math.min(40, Math.max(0, Math.ceil((ft.bars - bars) / repBars)) + 1) : 0;
          const soloOk = core.length >= 2 && core.at(-1).type === 'chorus' && core.at(-2).type === 'chorus';
          for (let r = 0; r <= rMax; r++) {
            for (const solo of soloOk || r ? [0, 4, 8] : [0]) {
              const bodyBars = bars + r * repBars + solo;
              const endType = r || sungOutro ? 'chorus' : last.type;
              const sung = r || items.some((it) => it.type === 'chorus');
              const pen = seqPen + (halve ? 1.5 : 0) + (t ? 1 + 0.4 * t : 0) + r * 1.0 + (solo ? 1 : 0)
                + (endType === 'chorus' ? 0 : 1.5) + (hasChorus && !sung ? 2 : 0)
                + (sungIntro && core.length === 1 ? 3 : 0) // not just the lyrics' intro
                + (hasSungOutro && !sungOutro && r ? 3 : 0)
                // Repeating the chorus while lyrics are left unsung (or
                // verses halved) is the wrong way round: sing them first.
                + (r && !spare ? 4 * unsung + (halve ? 3 : 0) : 0);
              const fit = frame(ft, bodyBars, pen, { sungIntro, sungOutro });
              if (!best || fit.cost < best.fit.cost) best = { fit, items, t, r, solo, repItem, sungOutro };
            }
          }
        }
      }
    }
  }
  const { items, t, r, solo, repItem, sungOutro } = best;
  const out = items.map((it, i) => {
    const lines = i === items.length - 1 && t ? it.lines.slice(0, it.lines.length - t) : it.lines;
    return { type: it.type, bars: sectionBars(lines), lines, fromLyrics: true, ...(it.tag ? { tag: it.tag } : {}) };
  });
  const tail = sungOutro ? out.pop() : null;
  // The solo is its own section ('solo': the lead plays the chorus motif over
  // the chorus chords). Between two choruses it is 4 or 8 bars. Chorus
  // repeats after the lyrics are returned as `reps` and laid out by the
  // caller (plainRepeats or arrangeVocal).
  if (solo && !r) out.splice(out.length - 1, 0, { type: 'solo', bars: solo, lines: [] });
  return { fit: best.fit, body: out, tail, reps: { r, solo: r ? solo : 0, repItem }, sungIntro: items[0].type === 'intro', sungOutro };
}

// Chorus repeats as the fit scored them: before the first repeat a solo
// takes the place of the 4-bar break, so a 4-bar solo and the break become
// one 8-bar solo (never 8 bars of break), and an 8-bar solo still leads into
// the chorus through the break; the other repeats follow a break.
function plainRepeats({ r, solo, repItem }) {
  const out = [];
  const brk = () => ({ type: 'break', bars: 4, lines: [] });
  for (let i = 0; i < r; i++) {
    if (i === 0 && solo) out.push({ type: 'solo', bars: 8, lines: [] }, ...(solo === 8 ? [brk()] : []));
    else out.push(brk());
    out.push({ ...repItem });
  }
  return out;
}

// ---------- Long songs: a varied arrangement ----------
// When the lyrics are short for the length asked for, the chorus comes back
// several times. Rather than "break, chorus" over and over, the repeats take
// turns with different lead-ins (an instrumental solo, a sung bridge on verse
// lines, an instrumental interlude, a short break) and the choruses between
// them change colour (`variant`): 'airy' (arpeggio out, drums down a level),
// 'halftime' (half-time drums). The last chorus but one is a 'stripped'
// breakdown (drums out, bass held), then a build-up leads into the last
// chorus, which may lift the key where the genre suits it. Everything here
// is seeded from the song's seed, so the same spec gives the same song.

// Genres where a key lift on the last chorus suits the style, with the
// lifts (semitones) to choose from. Loop-based, drone, trap and chilled
// styles keep their key.
const LIFTS = { pop: [2, 1], rock: [2], rnb: [1, 2], corporate: [2], cinematic: [1, 2], classical: [1, 2], edm: [2], synthwave: [2], jazz: [1] };
Object.setPrototypeOf(LIFTS, null);
const liftFor = (spec, r) => (LIFTS[spec.genre] && r.chance(0.7) ? r.pick(LIFTS[spec.genre]) : 0);

function arrangeContext(spec, chorus, sections) {
  const r = new Rng(hashString(`${spec.seed}:arrange`));
  return {
    chorus,
    // Verse lines a sung bridge can reuse (a long verse gives its first half).
    reprises: sections.filter((p) => p.type === 'verse' && p.lines.length).map((p) => (p.lines.length >= 4 ? p.lines.slice(0, Math.ceil(p.lines.length / 2)) : p.lines)),
    ownBridge: sections.some((p) => p.type === 'bridge' && p.lines.length),
    drums: GENRES[spec.genre].drums !== 'none',
    lift: liftFor(spec, r),
    seed: r.int(0, 2 ** 31),
  };
}

// `n` chorus repeats, each with its lead-in. With two or more, the last is
// the finale (build-up, then the chorus, lifted if `lift`); with three or
// more, the chorus before it is the stripped breakdown. A short chorus (4
// bars or less) is sung twice in each repeat, as short choruses usually are.
function arrangeRepeats(n, ctx, soloFirst = 0) {
  const r = new Rng(ctx.seed);
  const order = r.shuffle(['solo', 'interlude', ...(ctx.reprises.length ? ['reprise'] : [])]);
  if (soloFirst) order.unshift(...order.splice(order.indexOf('solo'), 1));
  const colours = r.shuffle(['airy', 'halftime']);
  const twice = ctx.chorus.bars <= 4;
  const chorus = (extra) => {
    const c = { type: 'chorus', bars: ctx.chorus.bars, lines: ctx.chorus.lines, ...extra };
    if (!twice) return [c];
    const again = { ...c };
    delete again.lift; // the lift holds on from the first one
    return [c, again];
  };
  const out = [];
  const finale = n >= 2;
  const middle = finale ? n - 1 : n;
  let reprise = 0;
  for (let i = 0; i < middle; i++) {
    // A longer lead-in, then a 4-bar break, by turns.
    const kind = i % 2 ? 'break' : order[(i >> 1) % order.length];
    if (kind === 'break') out.push({ type: 'break', bars: 4, lines: [], leadIn: true });
    else if (kind === 'solo') out.push({ type: 'solo', bars: i === 0 && soloFirst ? soloFirst : 8, lines: [], leadIn: true });
    else if (kind === 'interlude') out.push({ type: 'bridge', bars: 8, lines: [], leadIn: true });
    else {
      const lines = ctx.reprises[reprise++ % ctx.reprises.length];
      out.push({ type: ctx.ownBridge ? 'verse' : 'bridge', bars: sectionBars(lines), lines });
    }
    const variant = finale && n >= 3 && i === middle - 1 ? 'stripped' : i % 2 ? colours[(i >> 1) % 2] : null;
    out.push(...chorus(variant ? { variant } : {}));
  }
  if (finale) {
    out.push({ type: ctx.drums ? 'build' : 'break', bars: 4, lines: [], leadIn: true });
    out.push(...chorus(ctx.lift ? { lift: ctx.lift } : {}));
  }
  return out;
}

// A fitted vocal song whose chorus repeats are arranged as above: the
// number of repeats is chosen again for the arrangement's own lengths, and
// the intro and outro take up the rest. Null if no arrangement meets the
// length (the plain repeats are used then). Extensions add their length on
// top of the requested one, as they always have.
function arrangeVocal(spec, ft, { body, tail, reps, sungIntro, sungOutro }, extItem) {
  const extBars = spec.extend * (4 + extItem.bars);
  const ftx = spec.extend ? { ...ft, target: ft.target + extBars * ft.spb, bars: ft.bars + extBars } : ft;
  const ctx = arrangeContext(spec, reps.repItem, body.filter((p) => p.fromLyrics));
  const bodyBars = body.reduce((a, p) => a + p.bars, 0) + (tail ? tail.bars : 0);
  let best = null;
  for (let n = 1; n <= 80; n++) {
    const items = arrangeRepeats(n, ctx, reps.solo);
    const total = bodyBars + items.reduce((a, p) => a + p.bars, 0);
    const fit = frame(ftx, total, 0.25 * n, { sungIntro, sungOutro });
    if (!best || fit.cost < best.fit.cost) best = { fit, items, total };
    if (total > ftx.bars + ftx.tolBars + 24) break;
  }
  const seconds = (best.total + best.fit.intro + best.fit.outro) * ft.spb;
  if (Math.abs(seconds - ftx.target) > ft.tol || best.total + best.fit.intro + best.fit.outro > ft.maxBars) return null;
  const plan = framed(best.fit, body, best.items, tail);
  plan.arranged = true;
  return plan;
}

// A long fitted vocal song whose lyrics have four or more choruses (long
// written lyrics, or a plan arranged above): the lyrics' own choruses after
// the second take turns in colour, so do every other verse after the second,
// and a song not arranged above may lift its last chorus. Lengths are not
// changed.
function colourLong(plan, spec) {
  const choruses = plan.map((p, i) => (p.type === 'chorus' && p.lines.length ? i : -1)).filter((i) => i >= 0);
  if (choruses.length < 4) return plan;
  const r = new Rng(hashString(`${spec.seed}:colour`));
  const colours = r.shuffle(['airy', 'halftime']);
  const own = choruses.slice(2, -1).filter((i) => plan[i].fromLyrics);
  own.forEach((i, j) => { if (j % 2 === 0) plan[i] = { ...plan[i], variant: colours[(j >> 1) % 2] }; });
  let verse = 0;
  for (let i = 0; i < plan.length; i++) {
    if (!(plan[i].fromLyrics && plan[i].type === 'verse')) continue;
    if (verse >= 2 && verse % 2) plan[i] = { ...plan[i], variant: 'airy' };
    verse++;
  }
  if (!plan.arranged) {
    plan.arranged = true;
    const lift = liftFor(spec, r);
    if (lift) plan[choruses.at(-1)] = { ...plan[choruses.at(-1)], lift };
  }
  return plan;
}

// A long fitted instrumental: same idea without changing its sections'
// lengths. Climaxes after the first take turns in colour, the 4-bar section
// before the last one becomes a build-up after a stripped climax, and the
// last climax may lift the key. Null for pieces with fewer than three climaxes.
function varyInstrumental(body, spec) {
  const climaxes = body.map((p, i) => (CLIMAX.has(p.type) ? i : -1)).filter((i) => i >= 0);
  if (climaxes.length < 3) return null;
  const r = new Rng(hashString(`${spec.seed}:arrange`));
  const lift = liftFor(spec, r);
  const colours = r.shuffle(['airy', 'halftime']);
  const out = body.map((p) => ({ ...p }));
  const last = climaxes.at(-1);
  climaxes.slice(1, -1).forEach((i, j) => { if (j % 2 === 0) out[i].variant = colours[(j >> 1) % 2]; });
  const before = out[last - 1];
  if (GENRES[spec.genre].drums !== 'none' && before.bars === 4 && !CLIMAX.has(before.type) && climaxes.at(-2) === last - 2) {
    out[last - 1] = { type: 'build', bars: 4, lines: [], leadIn: true };
    out[last - 2].variant = 'stripped';
  }
  out.filter((p) => p.type === 'verse').forEach((p, j) => { if (j % 2) p.variant = 'airy'; });
  if (lift) out[last].lift = lift;
  return out;
}

const TAG_NAME = { intro: 'Intro', verse: 'Verse', prechorus: 'Pre-chorus', chorus: 'Chorus', bridge: 'Bridge', break: 'Break', drop: 'Drop', outro: 'Outro' };
Object.setPrototypeOf(TAG_NAME, null);

// Lyrics written for a requested duration: write enough sections, then keep
// exactly the sections and lines that the song will sing, so the lyrics the
// user sees match the song.
function writeFittedLyrics(s) {
  const ft = fitTarget(s);
  const pattern = (n) => Array.from({ length: n }, (_, i) => (i < 6 ? ['verse', 'chorus', 'verse', 'chorus', 'bridge', 'chorus'][i] : i % 2 ? 'chorus' : 'verse'));
  let w;
  for (let n = 2; n <= 24; n++) {
    w = writeLyrics({ topic: s.topic || '', mood: s.mood, seed: s.seed, structure: pattern(n) });
    const bars = parseLyrics(w.text).reduce((a, p) => a + sectionBars(p.lines), 0);
    if (bars + 8 >= ft.bars || w.text.length > 4800) break;
  }
  return { title: w.title, text: sungText(fitVocal(parseLyrics(w.text), ft, { spare: true })) };
}

// The tag line written back for a section: the lyrics' own tag ("[Hook]",
// "(Refrain)", "Verse 2:") when it reads back as the same section type, with
// the number of a "Verse N" tag renumbered so the kept verses count 1, 2, 3;
// a standard tag for untagged blocks.
function tagLine(p, verseNo) {
  let t = p.tag;
  if (t && p.type === 'verse' && /verse/i.test(t) && (t.match(/\d+/g) || []).length === 1) t = t.replace(/\d+/, String(verseNo));
  if (t && parseLyrics(`${t}\nx`)[0]?.type === p.type) return t;
  return `[${p.type === 'verse' ? `Verse ${verseNo}` : TAG_NAME[p.type] || 'Verse'}]`;
}

// The sections of a fitted vocal song that come from the lyrics, written
// back as tagged lyrics.
function sungText({ body, tail }) {
  const out = [];
  let verse = 0;
  for (const p of tail ? [...body, tail] : body) {
    if (!p.fromLyrics) continue;
    out.push(tagLine(p, p.type === 'verse' ? ++verse : verse), ...p.lines, '');
  }
  return out.join('\n').trim();
}

// Lyrics trimmed to what a song with a requested duration actually sings.
// Lyrics fitted at one tempo can be too long at another (a remix, a cover,
// the second version on the Create page), and the song card would show lines
// that are never sung. Trimming can change the fit, so trim until the song
// sings every stored line. Lyrics that are already all sung come back as
// they are; specs without a duration or lyrics are not touched.
export function sungLyrics(input) {
  const s = normalizeSpec(input);
  let text = s.lyrics;
  if (s.instrumental || !s.duration || !(text || '').trim()) return text;
  const ft = fitTarget(s);
  const count = (secs) => secs.reduce((a, p) => a + p.lines.length, 0);
  // Each pass drops at least one line, so this ends.
  for (;;) {
    const parsed = parseLyrics(text);
    if (!parsed.some((p) => p.lines.length)) return text;
    const fit = fitVocal(parsed, ft);
    const sung = count((fit.tail ? [...fit.body, fit.tail] : fit.body).filter((p) => p.fromLyrics));
    // (Nothing sung at all: keep the lyrics rather than store none, which
    // would have new lyrics written.)
    if (!sung || sung === count(parsed)) return text;
    text = sungText(fit);
  }
}

// A drum pattern played half-time: kick on 1 (and the "and" of 3 where the
// kit has a kick), backbeat on 3, hats and other parts on the beat only.
function halfTime(pat) {
  const out = {};
  for (const [code, steps] of Object.entries(pat)) {
    if (code === 'k') out.k = 'x.........x.....';
    else if (code === 's' || code === 'c') out[code] = '........x.......';
    else if (code === 'o') out.o = '..............x.';
    else out[code] = [...steps].map((c, i) => (i % 4 === 0 ? c : '.')).join('');
  }
  return out;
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
  // A song not arranged may still move up a tone for its last chorus: always
  // with Wild, sometimes with Studio, but with Studio only in the styles where
  // a lift suits them (LIFTS). The roll is made either way so every other
  // choice in the song stays the same.
  const studioLift = engine === 'studio' && rng.chance(0.3) && !!LIFTS[spec.genre];
  const keyChangeAt = (engine === 'wild' || studioLift)
    ? plan.map((p, i) => (p.type === 'chorus' ? i : -1)).filter((i) => i >= 0).pop() : -1;
  // An arranged long song decides its own key lift (see arrangeRepeats): it
  // holds from the lifted chorus to the end.
  let lift = 0;
  plan.forEach((p, i) => {
    const prog = pickProg(p.type === 'intro' || p.type === 'build' ? 'verse' : p.type === 'outro' || p.type === 'solo' ? 'chorus' : p.type);
    if (p.lift) lift = p.lift;
    const shift = plan.arranged ? lift : keyChangeAt > 0 && i >= keyChangeAt && plan.filter((q) => q.type === 'chorus').length > 1 ? 2 : 0;
    const chords = [];
    for (let b = 0; b < p.bars; b++) {
      const idx = slowHarmony ? Math.floor(b / 2) % prog.length : b % prog.length;
      chords.push(prog[idx]);
    }
    // A stripped breakdown is quiet; an airy chorus is a level down.
    const intensity = p.variant === 'stripped' ? 'low' : p.variant === 'airy' && INTENSITY[p.type] === 'high' ? 'mid' : INTENSITY[p.type] || 'mid';
    sections.push({ ...p, index: i, label: LABEL[p.type] || p.type, startBar: bar, startBeat: bar * beatsPerBar, chords, shift, intensity });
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
  // The chords (scale degrees, one per bar) under `bars` bars from `beat`:
  // a phrase is reused as it is only where this is the same.
  const chordKeyAt = (beat, bars) => {
    const b0 = Math.floor(beat / beatsPerBar);
    let k = '';
    for (let b = 0; b < bars; b++) k += chordAtBeat((b0 + b) * beatsPerBar).deg + ',';
    return k;
  };

  const tracks = {};
  const track = (id, stem, inst, opts = {}) => (tracks[id] ||= { id, stem, inst, notes: [], gain: opts.gain ?? 1, pan: opts.pan ?? 0, ...(opts.harmony ? { harmony: true } : {}), ...(opts.adlib ? { adlib: true } : {}) });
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
    // A stripped breakdown has no drums at all.
    if (s.variant === 'stripped') continue;
    let level = s.intensity;
    if (s.type === 'intro' && g.drums !== 'none') level = 'low';
    const pat = s.variant === 'halftime' ? halfTime(drumStyle[level] || {}) : drumStyle[level] || {};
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
      // Build-up: the second half rolls on the snare (eighths, then
      // sixteenths in the last bar), getting louder.
      if (s.type === 'build' && g.drums !== 'none') {
        const inst = g.drums === 'cinematic' || g.drums === 'madal' ? 'tom' : 'snare';
        const half = Math.max(1, s.bars >> 1);
        const k = b - (s.bars - half);
        if (k >= 0) {
          const step = k === half - 1 ? 0.25 : 0.5;
          for (let x = 0; x < 4; x += step) track(inst, 'drums', inst).notes.push({ t: barBeat + x, d: 0.2, m: 36, v: 0.35 + 0.55 * ((k * 4 + x) / (half * 4)) });
        }
        continue;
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
    if (next && ['chorus', 'drop'].includes(next.type) && next.variant !== 'stripped' && ['four', 'pop', 'trap'].includes(g.drums) && s.bars >= 4) {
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
        // Breakdown: one held root a bar. Build-up: driving eighths.
        if (s.variant === 'stripped') { bt.notes.push({ t: beat0, d: 3.8, m: root, v: 0.75 }); continue; }
        if (s.type === 'build') {
          for (let e = 0; e < 8; e++) bt.notes.push({ t: beat0 + e * 0.5, d: 0.4, m: root, v: 0.6 + 0.3 * ((b * 8 + e) / (s.bars * 8)) });
          continue;
        }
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
      if (pt && !(s.type === 'intro' && b === 0 && g.drums !== 'none') && (!quiet || padInst === 'drone' || g.sparse || s.type === 'bridge' || s.type === 'intro' || s.variant === 'stripped')) {
        if (padInst === 'drone') {
          // The drone follows a key change, so it never clashes with it.
          if (b % 2 === 0) [spec.key + ch.shift + 36 + 12, spec.key + ch.shift + 43 + 12].forEach((m) => pt.notes.push({ t: beat0, d: 8, m, v: 0.5 }));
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
      if (s.variant === 'airy' || s.variant === 'stripped') continue;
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

  // Harmony line for a sung phrase: a diatonic third above the lead (or a
  // third/sixth below when that sits better), kept on chord tones where the
  // note is long or on a strong beat, inside a comfortable range for the
  // voice, and moving as little as possible. null = the harmony rests.
  function harmonize(mel, startBeat, range, keyShift) {
    const pool = scaleNotes(spec.scale, spec.key + keyShift, range[0] - 14, range[1] + 14);
    const lo = range[0] - 3, hi = range[1] + 2;
    const top = Math.max(...mel.pitches);
    const above = top + 4 <= hi;
    const steps = above ? [2, -5, -2] : [-2, -5, 2];
    const out = [];
    let prev = null;
    for (let i = 0; i < mel.pitches.length; i++) {
      const m = mel.pitches[i];
      const ch = chordAtBeat(startBeat + mel.onsets[i]);
      const isTone = (x) => ch.tones.some((t) => ((x - t) % 12 + 12) % 12 === 0);
      let idx = pool.indexOf(m);
      if (idx < 0) idx = pool.findIndex((x) => x > m) - 1;
      const ok = (c) => c != null && c >= lo && c <= hi && Math.abs(c - m) >= 3;
      let pick = null, bestCost = Infinity;
      steps.forEach((st, j) => {
        const c = pool[idx + st];
        if (!ok(c) || !isTone(c)) return;
        const cost = j * 1.5 + (prev == null ? 0 : Math.abs(c - prev) * 0.5);
        if (cost < bestCost) { bestCost = cost; pick = c; }
      });
      const weak = mel.durs[i] < 0.9 && !(Math.abs(mel.onsets[i] % 1) < 0.01 && Math.round(mel.onsets[i]) % 2 === 0);
      if (pick == null && weak) {
        // A short passing note: keep the parallel third even off the chord.
        const c = pool[idx + steps[0]];
        if (ok(c)) pick = c;
      }
      if (pick == null) {
        // Any chord tone a third to a sixth away, on the harmony's side.
        for (let d = 3; d <= 9 && pick == null; d++) {
          for (const c of above ? [m + d, m - d] : [m - d, m + d]) if (c >= lo && c <= hi && isTone(c)) { pick = c; break; }
        }
      }
      out.push(pick);
      if (pick != null) prev = pick;
    }
    return out;
  }

  // ---- Vocals ----
  const lyricLines = [];
  if (!spec.instrumental) {
    const vt = track('vocal', 'vocals', 'voice', { gain: 1 });
    const baseRange = melodyRange(spec.voice);
    // Quieter harmony voice in choruses, panned a little off centre. It
    // carries the lead's vowels and consonants but no `syl`, so lyric
    // displays and MIDI lyric events come from the lead only.
    let ht = null;
    // Ad-libs ("(oh yeah)" in the lyrics) go to a third, quieter voice on
    // the other side, echoing the end of their line (or leading into it, for
    // an ad-lib before the line). Like the harmony, its notes have no `syl`.
    let at = null;
    let adEnd = 0; // where the last ad-lib ends: the next one never overlaps it
    for (const s of sections) {
      if (!s.lines.length) continue;
      let beat = s.startBeat;
      const isChorus = s.type === 'chorus';
      s.lines.forEach((text, li) => {
        const parts = lineParts(text);
        const syl = lineSyllables(parts.lead);
        const bars = syl.length > 13 ? 4 : 2;
        if (!syl.length) { beat += bars * 4; return; }
        const key = `${s.type}|${li}|${text}|${s.shift}`;
        // In an arranged song a key lift sings the same tune moved up: same
        // seed, and the voice's range moves up with the key.
        const seedKey = plan.arranged ? `${s.type}|${li}|${text}|0` : key;
        const range = plan.arranged && s.shift ? [baseRange[0] + s.shift, baseRange[1] + s.shift] : baseRange;
        const endTonic = li === s.lines.length - 1;
        // A repeat of a line sings the same melody when the chords under it
        // are the same, so a chorus stays recognisable. Where they differ
        // (other lines before it in the section, a solo or extension moving
        // it), the melody is made again for those chords from the same seed:
        // same rhythm and contour, with long and strong-beat notes on tones
        // of the chord under them. The harmony follows the lead.
        const melKey = `${key}|${endTonic}|${chordKeyAt(beat, bars)}`;
        let mel = memo.get(melKey);
        if (!mel) {
          const r = new Rng(hashString(`${spec.seed}:${seedKey}`));
          const { onsets, durs } = rhythmFor(r, syl.length, bars);
          const pitches = pitchLine(r, onsets, durs, beat, range, { up: isChorus ? 1.3 : s.type === 'bridge' ? 0.6 : 0, endTonic, keyShift: s.shift });
          mel = { onsets, durs, pitches, harm: null };
          memo.set(melKey, mel);
        }
        let harm = null;
        // A stripped breakdown chorus is sung by the lead alone.
        if (isChorus && s.variant !== 'stripped') harm = mel.harm ||= harmonize(mel, beat, range, s.shift);
        lyricLines.push({ t: beat, d: bars * 4, text, section: s.label });
        if (harm && !ht) ht = track('vocalHarmony', 'vocals', 'voice', { gain: 0.5, pan: 0.22, harmony: true });
        mel.onsets.forEach((o, i) => {
          if (!syl[i]) return;
          const v = 0.85 * (syl[i].first ? 1 : 0.9);
          const vowel = vowelOf(syl[i].text), cons = consonantOf(syl[i].text);
          vt.notes.push({ t: beat + o, d: mel.durs[i], m: mel.pitches[i], v, syl: syl[i].text, vowel, cons });
          const hm = harm && harm[i];
          if (hm != null) ht.notes.push({ t: beat + o, d: mel.durs[i], m: hm, v: v * 0.85, vowel, cons, harm: true });
        });
        if (parts.pre || parts.post) {
          at ||= track('vocalAdlib', 'vocals', 'voice', { gain: 0.42, pan: -0.28, adlib: true });
          const n = syl.length;
          const last = mel.onsets[n - 1];
          // Room (beats from the line's start): before the line, up to two
          // beats ahead of its first syllable (not before 0 or the last
          // ad-lib); after it, from just after its last syllable starts to
          // the line's end. A lead-in with no room is sung after the line.
          const room = (after) => [Math.max(after ? last + 0.5 : -2, adEnd - beat), after ? bars * 4 : 0];
          const preSyl = lineSyllables(parts.pre);
          const [pf, pt] = room(false);
          const preFits = preSyl.length && preSyl.length * 0.25 <= pt - pf + 1e-9;
          const jobs = [[preFits ? parts.pre : '', false], [preFits ? parts.post : [parts.pre, parts.post].filter(Boolean).join(' '), true]];
          for (const [words, after] of jobs) {
            const as = lineSyllables(words);
            if (!as.length) continue;
            const [from, to] = room(after);
            let unit = 0.5;
            if (as.length * unit > to - from) unit = 0.25;
            const cnt = Math.min(as.length, Math.floor((to - from) / unit + 1e-9));
            if (cnt < 1) continue;
            // An echo starts once the lead's last note ends if it fits;
            // a lead-in ends on the line's first beat.
            let start = after ? Math.min(last + mel.durs[n - 1], to - cnt * unit) : to - cnt * unit;
            start = Math.max(from, Math.ceil(start * 4 - 1e-9) / 4);
            const onsets = [], durs = [];
            for (let i = 0; i < cnt; i++) { onsets.push(start + i * unit); durs.push(unit * 0.9); }
            durs[cnt - 1] = Math.max(unit * 0.9, Math.min(unit * 2, to - onsets[cnt - 1]) * 0.9);
            const r = new Rng(hashString(`${spec.seed}:adlib:${after}:${seedKey}`));
            const pitches = pitchLine(r, onsets, durs, beat, range, { up: 0.9, keyShift: s.shift });
            adEnd = beat + onsets[cnt - 1] + durs[cnt - 1];
            for (let i = 0; i < cnt; i++) {
              at.notes.push({ t: beat + onsets[i], d: durs[i], m: pitches[i], v: 0.7 * (as[i].first ? 1 : 0.9), vowel: vowelOf(as[i].text), cons: consonantOf(as[i].text), adlib: true });
            }
          }
        }
        beat += bars * 4;
      });
    }
  }

  // ---- Lead melody (instrumental hooks and the solo) ----
  const lr = rng.fork('lead');
  const leadInst = g.lead;
  const lt = track('lead', 'melody', leadInst, { pan: 0.05, gain: 0.85 });
  const leadRange = melodyRange(null);
  // Strong-beat, long and closing notes of a phrase moved to the nearest
  // tone of the chord under them (the tonic for a closing `endTonic` note).
  const onChords = (pitches, onsets, durs, beat0, keyShift, endTonic) => {
    const pool = scaleNotes(spec.scale, spec.key + keyShift, leadRange[0], leadRange[1], !!g.pentatonic);
    return pitches.map((m, i) => {
      const isLast = i === pitches.length - 1;
      const strong = Math.abs(onsets[i] % 1) < 0.01 && Math.round(onsets[i]) % 2 === 0;
      if (!(strong || isLast || durs[i] >= 1)) return m;
      const targets = isLast && endTonic ? [spec.key + keyShift] : chordAtBeat(beat0 + onsets[i]).tones;
      let best = m, bd = 99;
      for (const c of pool) {
        if (!targets.some((t) => ((c - t) % 12 + 12) % 12 === 0)) continue;
        if (Math.abs(c - m) < bd) { bd = Math.abs(c - m); best = c; }
      }
      return best;
    });
  };
  // First take of each motif (its seed, rhythm and pitches), and each motif
  // as played over a given chord sequence: a motif heard again over other
  // chords (a drop after a chorus, a break after the intro) keeps its rhythm
  // and contour but lands its strong notes on the chords under it.
  const motifs = {};
  const takes = new Map();
  for (const s of sections) {
    const vocalHere = !spec.instrumental && s.lines.length;
    if (vocalHere) continue;
    if (s.type === 'outro' && !spec.instrumental) continue;
    if (s.type === 'build') continue; // the drums and bass carry a build-up
    if (s.intensity === 'low' && spec.instrumental && s.type !== 'bridge' && !g.sparse && s.type !== 'intro' && s.variant !== 'stripped') continue;
    const type = ['drop', 'chorus', 'solo'].includes(s.type) ? 'A' : s.type === 'verse' ? 'B' : 'C';
    for (let b = 0; b < s.bars; b += 2) {
      const beat0 = s.startBeat + b * 4;
      const phraseIdx = (b / 2) % 4;
      const mkey = `${type}|${phraseIdx}|${s.shift}`;
      const make = (r, intensity) => {
        const base = motifs[`${type}|0|${s.shift}`];
        const density = intensity === 'high' ? r.int(6, 10) : intensity === 'low' ? r.int(3, 5) : r.int(5, 8);
        // Phrases 0 and 2 share a rhythm (call), 1 and 3 answer. Phrase 2
        // varies phrase 0's notes by a scale step here and there (staying
        // in the key) over its own chords.
        if (phraseIdx === 2 && base) {
          const pool = scaleNotes(spec.scale, spec.key + s.shift, leadRange[0], leadRange[1], !!g.pentatonic);
          const moved = base.pitches.map((m) => {
            const up = !r.chance(0.5);
            const i = pool.indexOf(m);
            return up && i >= 0 && i + 1 < pool.length ? pool[i + 1] : m;
          });
          return { onsets: base.onsets, durs: base.durs, pitches: onChords(moved, base.onsets, base.durs, beat0, s.shift, false) };
        }
        const rh = rhythmFor(r, density, 2);
        return { ...rh, pitches: pitchLine(r, rh.onsets, rh.durs, beat0, leadRange, { up: type === 'A' ? 1 : 0, endTonic: phraseIdx === 3, keyShift: s.shift }) };
      };
      const tkey = `${mkey}|${chordKeyAt(beat0, 2)}`;
      let mot = takes.get(tkey);
      if (!mot) {
        const first = motifs[mkey];
        if (!first) {
          const r = lr.fork(mkey);
          mot = motifs[mkey] = { seed: r.s, intensity: s.intensity, ...make(r, s.intensity) };
        } else {
          mot = make(new Rng(first.seed), first.intensity);
        }
        takes.set(tkey, mot);
      }
      if (b + 2 > s.bars && s.bars % 2) break;
      // The solo sits a little in front of the band.
      const vel = s.type === 'solo' ? 0.9 : 0.8;
      mot.onsets.forEach((o, i) => lt.notes.push({ t: beat0 + o, d: mot.durs[i], m: mot.pitches[i], v: vel * hum(lr) }));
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
    sections: sections.map(({ type, label, startBeat, bars, intensity, shift, variant }) => ({ type, label, startBeat, bars, intensity, shift, ...(variant ? { variant } : {}) })),
    tracks: list,
    lyricLines,
    genre: g,
    capped: !!plan.capped,
  };
}
