// Long songs: varied chorus repeats, breakdowns, build-ups and key lifts.
// Ad-libs in round brackets and repeat markers in lyrics.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compose, normalizeSpec, sungLyrics, MAX_SONG_SECONDS } from '../js/core/composer.js';
import { parseLyrics, lineParts } from '../js/core/lyrics.js';
import { scoreToMidi } from '../js/export/midi.js';

const tolerance = (d) => Math.max(0.15 * d, 8);
const SHORT = '[Verse]\nI walk alone tonight\nunder the silver moon\n\n[Chorus]\nsing it out\nsing it loud';
const TWO_VERSES = '[Verse 1]\nroad is long and the night is cold\nstories that were never told\n\n[Chorus]\nwe ride on\nwe ride on\n\n[Verse 2]\nengines roar across the plain\nwashing off the summer rain\n\n[Chorus]\nwe ride on\nwe ride on';
const notesIn = (score, sec, pred = () => true) => score.tracks.filter(pred).flatMap((t) => t.notes.filter((n) => n.t >= sec.startBeat && n.t < sec.startBeat + sec.bars * 4));
// What is sung in each section, so two sections singing different lines
// are told apart.
const sig = (score, s) => `${s.type}|${s.variant || ''}|${s.bars}|${score.lyricLines.filter((l) => l.t >= s.startBeat && l.t < s.startBeat + s.bars * 4).map((l) => l.text).join('/')}`;

// Longest run of one section, and of one pair of sections, back to back.
function runs(score) {
  const q = score.sections.map((s) => sig(score, s));
  let one = 1, two = 1;
  for (let a = 0; a < q.length; a++) {
    let k = 1; while (q[a + k] === q[a]) k++;
    let m = 1; while (a + 2 * m + 1 < q.length && q[a + 2 * m] === q[a] && q[a + 2 * m + 1] === q[a + 1]) m++;
    one = Math.max(one, k); two = Math.max(two, m);
  }
  return { one, two };
}

test('short lyrics in a long song: varied repeats, a breakdown and a build-up', () => {
  let lifts = 0, songs = 0;
  for (const genre of ['pop', 'rock', 'lofi', 'edm', 'jazz', 'trap', 'ambient', 'classical']) {
    for (const duration of [180, 240, 360, 600]) {
      for (const seed of [1, 2, 3, 4]) {
        const s = compose({ genre, lyrics: SHORT, duration, seed });
        const where = `${genre} ${duration}s seed ${seed}: ${s.sections.map((x) => x.type + x.bars + (x.variant ? `(${x.variant})` : '')).join(' ')}`;
        songs++;
        assert.ok(Math.abs(s.seconds - duration) <= tolerance(duration), `${s.seconds}s: ${where}`);
        assert.ok(s.seconds <= MAX_SONG_SECONDS, where);
        const { one, two } = runs(s);
        assert.ok(one <= 2 && two <= 2, `runs ${one}/${two}: ${where}`);
        // Different lead-ins into the chorus repeats, and choruses in more
        // than one colour.
        const leadIns = new Set(s.sections.filter((x, i) => s.sections[i + 1]?.type === 'chorus' && x.type !== 'chorus').map((x) => x.type));
        assert.ok(leadIns.size >= 3, `lead-ins ${[...leadIns]}: ${where}`);
        // (Counting the verse before the first chorus: 3 lead-ins is two
        // repeats, the last of them the finale.)
        const colours = new Set(s.sections.filter((x) => x.type === 'chorus').map((x) => x.variant || 'full'));
        const blocks = s.sections.filter((x, i) => s.sections[i + 1]?.type === 'chorus' && x.type !== 'chorus').length;
        assert.ok(blocks >= 3, where);
        assert.ok(colours.size >= (blocks >= 6 ? 3 : blocks >= 4 ? 2 : 1), `colours ${[...colours]}: ${where}`);
        // The breakdown: a stripped chorus with no drums and no harmony
        // voice, then a build-up (or a break with no drums) into the last chorus.
        const stripped = s.sections.filter((x) => x.variant === 'stripped');
        assert.ok(stripped.length >= (blocks >= 4 ? 1 : 0), where);
        for (const x of stripped) {
          assert.equal(notesIn(s, x, (t) => t.stem === 'drums' && t.id !== 'vinyl').length, 0, `no drums in the breakdown: ${where}`);
          assert.equal(notesIn(s, x, (t) => t.harmony).length, 0, where);
          assert.ok(notesIn(s, x, (t) => t.id === 'vocal').length > 0, 'the breakdown is sung');
        }
        const lastChorus = s.sections.findLastIndex((x) => x.type === 'chorus');
        const leadIn = s.sections.slice(0, lastChorus).findLast((x) => x.type !== 'chorus');
        const hasDrums = s.genre.drums !== 'none';
        assert.equal(leadIn.type, hasDrums ? 'build' : 'break', where);
        if (hasDrums) {
          const roll = notesIn(s, leadIn, (t) => t.id === 'snare' || t.id === 'tom').filter((n) => n.d === 0.2);
          assert.ok(roll.length >= 8, `snare roll in the build-up (${roll.length}): ${where}`);
          assert.ok(roll.at(-1).v > roll[0].v, 'it gets louder');
          assert.equal(notesIn(s, leadIn, (t) => t.id === 'lead').length, 0, 'no lead in a build-up');
        }
        // A key lift only on the last choruses, and only in genres it suits.
        const shifted = s.sections.filter((x) => x.shift);
        if (shifted.length) {
          lifts++;
          assert.ok(!['lofi', 'trap', 'ambient'].includes(genre), where);
          assert.ok([1, 2].includes(shifted[0].shift), where);
          const first = s.sections.indexOf(shifted[0]);
          assert.equal(shifted[0].type, 'chorus', where);
          assert.ok(s.sections.slice(first).every((x) => x.shift === shifted[0].shift), 'the lift holds to the end');
          assert.ok(!s.sections.slice(first).some((x) => x.type === 'chorus' && x.variant), where);
        }
        // Every lyric line is still sung.
        for (const l of ['I walk alone tonight', 'under the silver moon', 'sing it out', 'sing it loud']) assert.ok(s.lyricLines.some((x) => x.text === l), where);
      }
    }
  }
  assert.ok(lifts >= 10, `${lifts} of ${songs} songs lift the last chorus`);
});

test('a lifted last chorus sings the same tune, moved up', () => {
  let checked = 0;
  for (let seed = 1; seed <= 40 && checked < 5; seed++) {
    const s = compose({ genre: 'pop', lyrics: SHORT, duration: 240, seed, voice: 'female' });
    const lifted = s.sections.find((x) => x.shift);
    if (!lifted) continue;
    // The same chorus (first of a sung pair) earlier in the song, unlifted.
    const plain = s.sections.find((x, i) => x.type === 'chorus' && !x.shift && !x.variant && s.sections[i + 1]?.type === 'chorus');
    for (const id of ['vocal', 'vocalHarmony']) {
      const a = notesIn(s, plain, (t) => t.id === id), b = notesIn(s, lifted, (t) => t.id === id);
      assert.equal(a.length, b.length);
      assert.deepEqual(b.map((n, i) => n.m - a[i].m), b.map(() => lifted.shift), `${id} moves up by the lift`);
      assert.deepEqual(b.map((n) => n.t - lifted.startBeat), a.map((n) => n.t - plain.startBeat));
    }
    checked++;
  }
  assert.ok(checked >= 3, `${checked} lifted songs checked`);
});

test('chorus variants change the band, not the song length', () => {
  const s = compose({ genre: 'pop', lyrics: SHORT, duration: 300, seed: 2 });
  const full = s.sections.find((x) => x.type === 'chorus' && !x.variant && x.startBeat > 0);
  const half = s.sections.find((x) => x.variant === 'halftime');
  const airy = s.sections.find((x) => x.variant === 'airy');
  assert.ok(full && half && airy, s.sections.map((x) => x.type + (x.variant || '')).join(' '));
  // Half-time: kick and backbeat only on half-time steps.
  for (const n of notesIn(s, half, (t) => t.id === 'snare' || t.id === 'clap')) {
    const step = Math.round(((n.t - half.startBeat) % 4) * 4);
    assert.ok(step === 8 || step >= 8, `backbeat on 3 (step ${step})`);
  }
  assert.ok(notesIn(s, half, (t) => t.id === 'kick').length <= half.bars * 2 + 1);
  // Airy: no arpeggio, the pad plays.
  assert.equal(notesIn(s, airy, (t) => t.id === 'arp').length, 0);
  assert.ok(notesIn(s, airy, (t) => t.id === 'pad').length > 0);
  assert.equal(airy.intensity, 'mid');
});

test('lyric sections are all sung before the chorus repeats', () => {
  const v = (n) => Array.from({ length: 4 }, (_, i) => `verse ${n} line number ${i} goes here`).join('\n');
  const three = `[Verse 1]\n${v(1)}\n\n[Chorus]\nsing it out\nsing it loud\n\n[Verse 2]\n${v(2)}\n\n[Chorus]\nsing it out\nsing it loud\n\n[Verse 3]\n${v(3)}\n\n[Chorus]\nsing it out\nsing it loud`;
  // Before: at 75 s and 120 bpm the third verse was left out for a chorus repeat.
  const s = compose({ lyrics: three, duration: 75, bpm: 120, seed: 1 });
  assert.ok(s.lyricLines.some((l) => l.text.startsWith('verse 3')), s.sections.map((x) => x.type).join(' '));
  for (const lyrics of [three, SHORT, TWO_VERSES]) {
    const lines = parseLyrics(lyrics).flatMap((p) => p.lines);
    const own = parseLyrics(lyrics).filter((p) => p.type === 'chorus').length;
    for (let duration = 30; duration <= 600; duration += 30) {
      for (const bpm of [60, 100, 150]) {
        const c = compose({ lyrics, duration, bpm, seed: 3 });
        if (c.sections.filter((x) => x.type === 'chorus').length <= own) continue;
        const sung = new Set(c.lyricLines.map((l) => l.text));
        for (const l of lines) assert.ok(sung.has(l), `${duration}s ${bpm} bpm repeats the chorus but leaves out "${l}"`);
      }
    }
  }
});

test('long instrumentals and long written lyrics change colour too, same length', () => {
  const inst = compose({ genre: 'pop', instrumental: true, duration: 300, seed: 3 });
  const where = inst.sections.map((x) => x.type + (x.variant ? `(${x.variant})` : '')).join(' ');
  assert.ok(inst.sections.some((x) => x.variant === 'stripped'), where);
  const b = inst.sections.findIndex((x) => x.type === 'build');
  assert.ok(b > 0 && inst.sections[b - 1].variant === 'stripped' && inst.sections[b + 1].type === 'chorus', where);
  const stripped = inst.sections[b - 1];
  assert.ok(notesIn(inst, stripped, (t) => t.id === 'lead').length > 0, 'the lead carries an instrumental breakdown');
  assert.ok(Math.abs(inst.seconds - 300) <= tolerance(300));
  const words = compose({ genre: 'rock', duration: 420, seed: 9, topic: 'home' });
  assert.ok(words.sections.some((x) => x.type === 'chorus' && x.variant), words.sections.map((x) => x.type + (x.variant || '')).join(' '));
  const { one, two } = runs(words);
  assert.ok(one <= 2 && two <= 2);
});

test('two or more extensions without a length are varied too', () => {
  const s = compose({ genre: 'rock', lyrics: SHORT, seed: 2, extend: 4 });
  const { one, two } = runs(s);
  assert.ok(one <= 2 && two <= 2, s.sections.map((x) => x.type).join(' '));
  assert.ok(s.sections.some((x) => x.type === 'build'));
  // One extension is still a break and a chorus.
  const one1 = compose({ genre: 'rock', lyrics: SHORT, seed: 2, extend: 1 });
  assert.deepEqual(one1.sections.slice(-3).map((x) => x.type), ['break', 'chorus', 'outro']);
});

test('arranged songs are deterministic and never pass the cap', () => {
  for (const spec of [
    { genre: 'pop', lyrics: SHORT, duration: 240, seed: 4 },
    { genre: 'rock', lyrics: TWO_VERSES, duration: 600, seed: 8, bpm: 60, extend: 3 },
    { genre: 'edm', instrumental: true, duration: 420, seed: 5, engine: 'wild' },
    { genre: 'rnb', lyrics: '[Verse]\nI walk alone (oh yeah)\n(ooh)\n\n[Chorus x2]\n(Hey) sing it out', duration: 200, seed: 1 },
  ]) {
    const a = JSON.stringify(compose(spec));
    assert.equal(JSON.stringify(compose(spec)), a);
    assert.equal(JSON.stringify(compose(normalizeSpec(spec))), a);
    assert.ok(JSON.parse(a).seconds <= MAX_SONG_SECONDS);
  }
});

// ---------- Ad-libs and repeat markers ----------

test('round-bracket tags are sections; other round-bracket lines are ad-libs', () => {
  const p = parseLyrics('(Intro)\nhello\n\n(Verse 2)\nI walk alone\n(oh yeah)\nunder the moon (ooh)\n\n(Chorus)\nsing\n\n(Refrain)\nla\n\n(Hook)\nna\n\n(Pre-Chorus)\nup\n\n(Bridge)\nfly\n\n(Final Chorus)\nsing\n\n(Verse 3: Kamran)\nrap\n\n(Outro)\nbye');
  assert.deepEqual(p.map((s) => s.type), ['intro', 'verse', 'chorus', 'chorus', 'chorus', 'prechorus', 'bridge', 'chorus', 'verse', 'outro']);
  assert.deepEqual(p[1].lines, ['I walk alone (oh yeah)', 'under the moon (ooh)']);
  assert.equal(p[1].tag, '(Verse 2)');
  // An ad-lib at the start of a section leads into its first line.
  assert.deepEqual(parseLyrics('[Chorus]\n(Hey)\nsing it out')[0].lines, ['(Hey) sing it out']);
  // A section with nothing but ad-libs sings them.
  assert.deepEqual(parseLyrics('[Intro]\n(oh oh)\n\n[Verse]\nhi')[0].lines, ['(oh oh)']);
  // Qualified and instrumental tags.
  assert.deepEqual(parseLyrics('[Final Chorus]\nyo\n\n[Guitar Solo]\n\n[Instrumental]\n\n[Last Hook x2]\nla').map((x) => x.type), ['chorus', 'break', 'break', 'chorus', 'chorus']);
  // Square brackets are always tags, as before.
  assert.equal(parseLyrics('[oh yeah]\nhi')[0].type, 'verse');
  assert.deepEqual(lineParts('(Hey) I love you (oh yeah) (uh)'), { lead: 'I love you', pre: 'Hey', post: 'oh yeah uh' });
  assert.deepEqual(lineParts('(la la la)'), { lead: 'la la la', pre: '', post: '' });
  assert.deepEqual(lineParts('I (really) love you'), { lead: 'I (really) love you', pre: '', post: '' });
});

test('repeat markers repeat the line or the section instead of being sung', () => {
  const lines = (t) => parseLyrics(t).map((s) => [s.type, ...s.lines]);
  assert.deepEqual(lines('[Chorus]\nsing it out\nsing it loud\n(x2)'), [['chorus', 'sing it out', 'sing it loud'], ['chorus', 'sing it out', 'sing it loud']]);
  assert.deepEqual(lines('[Verse]\nhello\n(x2)\nthere'), [['verse', 'hello', 'hello', 'there']]);
  assert.deepEqual(lines('[Verse]\nhello there x3\nbye (2x)'), [['verse', 'hello there', 'hello there', 'hello there', 'bye', 'bye']]);
  assert.deepEqual(lines('[Chorus x2]\nla la\nna na'), [['chorus', 'la la', 'na na'], ['chorus', 'la la', 'na na']]);
  assert.equal(parseLyrics('[Chorus x2]\nla la')[1].tag, '[Chorus]', 'the copies are written out, not the count');
  assert.deepEqual(lines('[Verse]\nhi\n\n[Hook]\nla la\n\n[Verse]\nyo\n\n[Repeat Hook]'), [['verse', 'hi'], ['chorus', 'la la'], ['verse', 'yo'], ['chorus', 'la la']]);
  assert.deepEqual(lines('[Verse]\nhi\n\n[Chorus]\nla\nna\n\n(x2)'), [['verse', 'hi'], ['chorus', 'la', 'na'], ['chorus', 'la', 'na']]);
  // A typo cannot ask for thousands of copies.
  assert.equal(parseLyrics('[Verse]\nhi x99')[0].lines.length, 8);
  // Nothing sings a marker.
  const s = compose({ lyrics: '[Verse]\nhello there x2\n(x2)\n\n[Chorus x2]\nla la', seed: 1 });
  assert.ok(!s.tracks.find((t) => t.id === 'vocal').notes.some((n) => /^x\d|^\d+x$|repeat/i.test(n.syl)));
});

test('ad-libs are a quieter backing voice, not lead lines', () => {
  const lyrics = '[Verse]\nI walk alone tonight\n(oh yeah)\nunder the silver moon (ooh)\n\n[Chorus]\n(Hey) sing it out\nsing it loud (sing it loud)';
  for (const seed of [1, 2, 3]) {
    for (const duration of [undefined, 60, 180]) {
      const s = compose({ lyrics, seed, genre: 'pop', duration });
      const lead = s.tracks.find((t) => t.id === 'vocal');
      const harm = s.tracks.find((t) => t.harmony);
      const ad = s.tracks.find((t) => t.adlib);
      assert.ok(ad, 'an ad-lib track');
      assert.equal(ad.stem, 'vocals');
      assert.equal(ad.inst, 'voice');
      assert.ok(ad.gain < lead.gain && ad.gain <= harm.gain);
      assert.ok(Math.sign(ad.pan) !== Math.sign(harm.pan), 'on the other side from the harmony');
      // The lead sings only the lines' own words.
      const words = lead.notes.map((n) => n.syl).join(' ');
      assert.ok(!/yeah|ooh|hey/.test(words), words);
      // Lyric lines carry their ad-libs; no ad-lib is a line of its own.
      assert.ok(s.lyricLines.some((l) => l.text === 'I walk alone tonight (oh yeah)'));
      assert.ok(!s.lyricLines.some((l) => /^\(.*\)$/.test(l.text)));
      // Ad-lib notes: no lyric text, never overlapping one another, each in
      // or just before its line.
      for (const n of ad.notes) {
        assert.equal(n.syl, undefined);
        assert.equal(n.adlib, true);
        assert.ok(n.t >= 0 && n.d > 0 && Number.isFinite(n.m));
        const line = s.lyricLines.find((l) => n.t >= l.t - 2 && n.t < l.t + l.d);
        assert.ok(line && /\(/.test(line.text), `ad-lib at ${n.t} belongs to a line with ad-libs`);
      }
      for (let i = 1; i < ad.notes.length; i++) assert.ok(ad.notes[i].t >= ad.notes[i - 1].t + ad.notes[i - 1].d - 1e-9, 'no overlap');
      const sungAd = ad.notes.length;
      assert.ok(sungAd >= 5, `${sungAd} ad-lib notes`);
      // MIDI lyric events come from the lead only.
      const midi = scoreToMidi(s);
      let lyricEvents = 0;
      for (let i = 0; i + 1 < midi.length; i++) if (midi[i] === 0xff && midi[i + 1] === 0x05) lyricEvents++;
      assert.ok(lyricEvents <= lead.notes.length);
      assert.ok(Buffer.from(midi).includes(Buffer.from('vocalAdlib')));
    }
  }
  // Ad-libs take no time: the same song without them has the same sections.
  const plain = compose({ lyrics: lyrics.replace(/\s*\([^)]*\)/g, '').replace(/\n+/g, '\n').replace('[Chorus]', '\n[Chorus]'), seed: 1, genre: 'pop' });
  const withAd = compose({ lyrics, seed: 1, genre: 'pop' });
  assert.deepEqual(withAd.sections.map((x) => x.bars), plain.sections.map((x) => x.bars));
  // Songs without ad-libs have no ad-lib track.
  assert.ok(!compose({ lyrics: SHORT, seed: 1 }).tracks.some((t) => t.adlib));
});

test('trimmed lyrics keep their ad-libs with their lines', () => {
  const lyrics = '[Verse 1]\n' + Array.from({ length: 8 }, (_, i) => `walking down the road again ${i}`).join('\n') + '\n(oh yeah)\n\n[Chorus]\n(Hey) sing it out\nsing it loud (loud)\n\n[Verse 2]\nback again today\n\n[Chorus]\n(Hey) sing it out\nsing it loud (loud)';
  let trimmed = 0;
  for (const duration of [20, 30, 45]) {
    for (const bpm of [60, 90]) {
      const spec = { lyrics, duration, bpm, seed: 1 };
      const out = sungLyrics(spec);
      if (out === lyrics) continue;
      trimmed++;
      assert.equal(sungLyrics({ ...spec, lyrics: out }), out, 'trimming again changes nothing');
      const s = compose({ ...spec, lyrics: out });
      const written = parseLyrics(out).flatMap((p) => p.lines);
      for (const l of written) assert.ok(s.lyricLines.some((x) => x.text === l), `"${l}" is sung`);
      if (out.includes('sing it out')) assert.ok(out.includes('(Hey) sing it out'), out);
    }
  }
  assert.ok(trimmed >= 2, `${trimmed} trimmed`);
});

test('Studio key changes only in styles that suit them', () => {
  for (const genre of ['lofi', 'trap', 'ambient']) {
    for (let seed = 1; seed <= 40; seed++) {
      const s = compose({ genre, engine: 'studio', seed, instrumental: true });
      assert.deepEqual([...new Set(s.sections.map((x) => x.shift || 0))], [0], `${genre} seed ${seed} changed key`);
    }
  }
  let lifted = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const s = compose({ genre: 'pop', engine: 'studio', seed, instrumental: true });
    if (s.sections.some((x) => x.shift)) lifted++;
  }
  assert.ok(lifted > 0, 'pop still lifts sometimes');
});
