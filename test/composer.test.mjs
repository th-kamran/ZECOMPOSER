// Composer: determinism, fitting a requested duration, chorus harmony vocal.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compose, normalizeSpec, MAX_SONG_SECONDS, MIN_DURATION, MAX_DURATION } from '../js/core/composer.js';
import { scoreToMidi } from '../js/export/midi.js';

const GENRES = ['pop', 'trap', 'ambient', 'jazz', 'folk', 'edm', 'rnb', 'rock'];
const DURATIONS = [30, 60, 120, 180, 300];
const tolerance = (d) => Math.max(0.15 * d, 8);
const inSection = (score, t, type) => score.sections.some((s) => s.type === type && t >= s.startBeat && t < s.startBeat + s.bars * 4);

test('same spec + seed gives the same score', () => {
  for (const spec of [
    { genre: 'pop', seed: 42, topic: 'rain' },
    { genre: 'trap', seed: 7, instrumental: true, engine: 'wild' },
    { genre: 'folk', seed: 11, duration: 45, topic: 'hills' },
    { genre: 'jazz', seed: 5, duration: 200, instrumental: true },
    { genre: 'rnb', seed: 3, duration: 90, lyrics: '[Verse]\nI walk alone\nunder the moon\n\n[Chorus]\nsing it out\nsing it loud', extend: 1 },
  ]) {
    const a = JSON.stringify(compose(spec));
    assert.equal(JSON.stringify(compose(spec)), a);
    // A stored song keeps the normalized spec; composing that must match too.
    assert.equal(JSON.stringify(compose(normalizeSpec(spec))), a);
  }
});

test('requested durations are met within tolerance', () => {
  const misses = [];
  for (const genre of GENRES) {
    for (const instrumental of [true, false]) {
      for (const engine of ['lite', 'studio', 'wild']) {
        for (const duration of DURATIONS) {
          for (const seed of [1, 2, 3]) {
            const s = compose({ genre, instrumental, engine, duration, seed, topic: 'the city' });
            if (Math.abs(s.seconds - duration) > tolerance(duration)) misses.push(`${genre} ${instrumental ? 'inst' : 'vocal'} ${engine} ${duration}s seed ${seed}: ${s.seconds.toFixed(1)}s`);
          }
        }
      }
    }
  }
  assert.deepEqual(misses, []);
});

test('fitted songs keep a song shape', () => {
  for (const instrumental of [true, false]) {
    for (const duration of DURATIONS) {
      const s = compose({ genre: 'pop', instrumental, duration, seed: 4, bpm: 110 });
      assert.equal(s.sections.at(-1).type, 'outro');
      assert.ok(s.sections.some((x) => ['chorus', 'drop'].includes(x.type)), `${duration}s has a chorus`);
      for (const x of s.sections) assert.ok(Number.isInteger(x.bars) && x.bars >= 1);
      if (!instrumental) assert.ok(s.lyricLines.length > 0);
    }
  }
});

test('lyrics written for a duration are all sung', () => {
  for (const duration of [30, 60, 120, 300, 600]) {
    for (const seed of [1, 2, 3]) {
      const spec = normalizeSpec({ genre: 'pop', duration, seed, topic: 'summer' });
      const s = compose(spec);
      const sung = new Set(s.lyricLines.map((l) => l.text));
      const lines = spec.lyrics.split('\n').filter((l) => l && !l.startsWith('['));
      assert.ok(lines.length > 0);
      for (const l of lines) assert.ok(sung.has(l), `${duration}s: "${l}" is sung`);
      assert.ok(spec.lyrics.length <= 6000, 'fits in a share link');
    }
  }
});

test('own lyrics that are too long for the duration: the first sections are used', () => {
  const lyrics = '[Verse]\n' + Array.from({ length: 16 }, (_, i) => `walking down the road number ${i}`).join('\n') + '\n\n[Chorus]\nhey hey hey\nho ho ho';
  for (const duration of [15, 30, 60]) {
    const s = compose({ lyrics, duration, seed: 3, bpm: 100 });
    assert.ok(Math.abs(s.seconds - duration) <= tolerance(duration), `${duration}: ${s.seconds}`);
    assert.ok(s.lyricLines.length > 0);
  }
  // Without a duration (Custom mode) the lyrics decide: every line is sung.
  const s = compose({ lyrics, seed: 3, bpm: 100 });
  assert.equal(s.lyricLines.length, 18);
});

test('durations are clamped to the supported range', () => {
  assert.equal(normalizeSpec({ duration: 2 }).duration, MIN_DURATION);
  assert.equal(normalizeSpec({ duration: 5000 }).duration, MAX_DURATION);
  assert.equal(normalizeSpec({ duration: 'abc' }).duration, undefined);
  assert.equal(normalizeSpec({ duration: null }).duration, undefined);
  for (const instrumental of [true, false]) {
    const s = compose({ duration: 5000, instrumental, seed: 2, bpm: 60 });
    assert.ok(s.seconds <= MAX_SONG_SECONDS);
    assert.ok(s.seconds >= MAX_SONG_SECONDS - tolerance(MAX_SONG_SECONDS));
  }
});

test('600 s cap still holds with extend and a long duration', () => {
  for (const instrumental of [true, false]) {
    const s = compose({ duration: 600, extend: 4, instrumental, seed: 5, bpm: 70 });
    assert.ok(s.seconds <= MAX_SONG_SECONDS, `${s.seconds}`);
    assert.equal(s.capped, true);
    assert.equal(s.sections.at(-1).type, 'outro');
  }
});

test('extend still adds a section to a fitted song', () => {
  const a = compose({ genre: 'pop', duration: 60, seed: 8 });
  const b = compose({ ...a.spec, extend: 1 });
  assert.ok(b.seconds > a.seconds + 5);
});

test('no NaN times or durations', () => {
  for (const duration of [undefined, 15, 30, 300, 600]) {
    for (const instrumental of [true, false]) {
      const s = compose({ genre: 'house', duration, instrumental, seed: 6 });
      assert.ok(Number.isFinite(s.seconds) && s.seconds > 0);
      for (const tr of s.tracks) {
        for (const n of tr.notes) {
          assert.ok([n.t, n.d, n.m, n.v].every(Number.isFinite), `${tr.id} ${JSON.stringify(n)}`);
          assert.ok(n.t >= 0 && n.d > 0);
        }
      }
      for (const l of s.lyricLines) assert.ok(Number.isFinite(l.t) && Number.isFinite(l.d));
    }
  }
});

test('harmony vocal: only in vocal songs, only in choruses, a third or sixth from the lead', () => {
  let songs = 0;
  for (const genre of GENRES) {
    for (const voice of ['male', 'female']) {
      for (const seed of [1, 2, 3]) {
        const inst = compose({ genre, seed, instrumental: true });
        assert.equal(inst.tracks.filter((t) => t.inst === 'voice').length, 0);
        const s = compose({ genre, voice, seed, topic: 'home' });
        const voices = s.tracks.filter((t) => t.inst === 'voice');
        const lead = voices.find((t) => !t.harmony);
        const harm = voices.find((t) => t.harmony);
        assert.equal(voices.length, 2);
        assert.equal(lead.id, 'vocal');
        assert.equal(harm.stem, 'vocals');
        assert.ok(harm.gain < lead.gain);
        assert.ok(harm.pan !== 0 && Math.abs(harm.pan) <= 0.4);
        const leadAt = new Map(lead.notes.map((n) => [n.t, n]));
        const [lo, hi] = voice === 'male' ? [44, 70] : [54, 80];
        let thirdsOrSixths = 0;
        for (const n of harm.notes) {
          assert.ok(inSection(s, n.t, 'chorus'), `harmony at beat ${n.t} is in a chorus`);
          const l = leadAt.get(n.t);
          assert.ok(l, 'same rhythm as the lead');
          assert.equal(n.d, l.d);
          assert.equal(n.vowel, l.vowel);
          assert.equal(n.cons, l.cons);
          assert.ok(n.v < l.v);
          assert.equal(n.syl, undefined, 'no lyric text on the harmony');
          assert.ok(n.m >= lo && n.m <= hi, `harmony note ${n.m} in range`);
          const iv = Math.abs(n.m - l.m);
          assert.ok(iv >= 3 && iv <= 9, `interval ${iv}`);
          if ([3, 4, 8, 9].includes(iv)) thirdsOrSixths++;
        }
        assert.ok(harm.notes.length > 0);
        // Mostly parallel thirds/sixths; a fourth or fifth where the lead holds a
        // note outside the chord and the harmony takes a chord tone instead.
        assert.ok(thirdsOrSixths / harm.notes.length > 0.75);
        songs++;
      }
    }
  }
  assert.ok(songs > 0);
});

test('lyric lines and MIDI lyrics come from the lead vocal only', () => {
  const s = compose({ genre: 'pop', seed: 12, topic: 'stars' });
  const texts = s.lyricLines.map((l) => `${l.t}|${l.text}`);
  assert.equal(new Set(texts).size, texts.length, 'no duplicated lyric lines');
  const leadSyl = s.tracks.find((t) => t.id === 'vocal').notes.filter((n) => n.syl).length;
  const midi = scoreToMidi(s);
  let lyricEvents = 0;
  for (let i = 0; i + 1 < midi.length; i++) if (midi[i] === 0xff && midi[i + 1] === 0x05) lyricEvents++;
  assert.ok(lyricEvents > 0 && lyricEvents <= leadSyl, `${lyricEvents} lyric events for ${leadSyl} sung syllables`);
});
