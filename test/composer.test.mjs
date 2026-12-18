// Composer: determinism, fitting a requested duration, chorus harmony vocal.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compose, normalizeSpec, sungLyrics, MAX_SONG_SECONDS, MIN_DURATION, MAX_DURATION, MIN_BPM, MAX_BPM } from '../js/core/composer.js';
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

// Lines of `lyrics` (tags left out) that the score does not sing, counting
// repeats: a chorus written twice must be sung twice.
function unsungLines(lyrics, score) {
  const left = new Map();
  for (const l of score.lyricLines) left.set(l.text, (left.get(l.text) || 0) + 1);
  const out = [];
  for (const l of lyrics.split('\n').map((x) => x.trim()).filter((x) => x && !/^\[.*\]$/.test(x))) {
    const n = left.get(l) || 0;
    if (n) left.set(l, n - 1); else out.push(l);
  }
  return out;
}

test('sungLyrics: lyrics fitted at one tempo, trimmed to what another tempo sings', () => {
  let trimmed = 0;
  for (const duration of [30, 60, 120, 300]) {
    for (const seed of [1, 2, 3]) {
      const first = normalizeSpec({ genre: 'pop', duration, seed, topic: 'summer' });
      // Lyrics written for a duration are already all sung: unchanged.
      assert.equal(sungLyrics(first), first.lyrics);
      for (const bpm of [56, 60, 90, 140, 180]) {
        const spec = { ...first, bpm };
        const lyrics = sungLyrics(spec);
        if (lyrics !== first.lyrics) trimmed++;
        const s = compose({ ...spec, lyrics });
        assert.deepEqual(unsungLines(lyrics, s), [], `${duration}s at ${bpm} bpm`);
        assert.ok(s.lyricLines.length > 0);
        assert.equal(sungLyrics({ ...spec, lyrics }), lyrics, 'trimming again changes nothing');
      }
    }
  }
  assert.ok(trimmed > 0, 'some tempo changes needed trimming');
  // No duration (Custom mode) or instrumental: the lyrics are left alone.
  const own = '[Verse]\nline one here\nline two here\n\n[Chorus]\nla la la';
  assert.equal(sungLyrics({ lyrics: own, bpm: 60, seed: 1 }), own);
  assert.equal(sungLyrics({ lyrics: own, bpm: 60, seed: 1, duration: 20, instrumental: true }), own);
});

test('own [Intro] and [Outro] with a duration: one intro, nothing after the sung outro', () => {
  const lyrics = '[Intro]\nhello there my friend\n\n[Verse]\nwalking down the line\nfeeling fine tonight\n\n[Chorus]\nla la la la\nna na na na\n\n[Outro]\ngoodbye my friend';
  let sungOutro = 0;
  for (const duration of [45, 60, 90, 150, 240]) {
    for (const bpm of [70, 100, 160]) {
      for (const extend of [0, 1]) {
        const s = compose({ lyrics, duration, bpm, seed: 1, extend });
        const types = s.sections.map((x) => x.type);
        const where = `${duration}s ${bpm} bpm extend ${extend}: ${types.join(' ')}`;
        assert.equal(types.filter((t) => t === 'intro').length, 1, where);
        assert.equal(types[0], 'intro', where);
        assert.equal(types.filter((t) => t === 'outro').length, 1, where);
        assert.equal(types.at(-1), 'outro', where);
        const intro = s.sections[0], outro = s.sections.at(-1);
        // The intro and outro are the sung ones.
        assert.ok(s.lyricLines.some((l) => l.text === 'hello there my friend' && l.t >= intro.startBeat && l.t < intro.startBeat + intro.bars * 4), where);
        // A short song may leave the sung outro out; when it is sung, it ends
        // the song.
        const bye = s.lyricLines.find((l) => l.text === 'goodbye my friend');
        if (bye) {
          sungOutro++;
          assert.equal(s.lyricLines.at(-1), bye, where);
          assert.ok(bye.t >= outro.startBeat, where);
        }
        if (!extend) assert.ok(Math.abs(s.seconds - duration) <= tolerance(duration), `${where}: ${s.seconds}`);
      }
    }
  }
  assert.ok(sungOutro >= 20, `the sung outro is in ${sungOutro} of 30 songs`);
  // Without a duration, extend also goes before the lyrics' own outro.
  for (const l of [lyrics, lyrics.replace('goodbye my friend', '')]) {
    const u = compose({ lyrics: l, bpm: 100, seed: 1, extend: 2 });
    assert.deepEqual(u.sections.map((x) => x.type).filter((t) => t === 'outro' || t === 'intro'), ['intro', 'outro']);
    assert.equal(u.sections.at(-1).type, 'outro');
  }
});

test('harmony follows the chords under each repeat of a chorus line', () => {
  // The last chorus line comes after a 2-bar line in the first chorus and a
  // 4-bar line in the second, so the chords under it differ.
  const lyrics = '[Chorus]\noh yeah\nwe sing tonight together\n\n[Verse]\nwalking down the road\nunder the light\n\n[Chorus]\nthis is a very long line with lots and lots of syllables inside\nwe sing tonight together';
  let checked = 0;
  for (const genre of ['pop', 'rock', 'folk', 'rnb', 'edm', 'trap']) {
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const s = compose({ lyrics, seed, genre, bpm: 100, engine: 'lite' });
      const keys = s.tracks.find((t) => t.id === 'keys');
      const harm = s.tracks.find((t) => t.harmony);
      assert.ok(harm, `${genre} ${seed} has a harmony`);
      // The keys play the bar's chord on its first beat.
      const tonesAt = (bar) => new Set(keys.notes.filter((n) => n.t === bar * 4).map((n) => ((n.m % 12) + 12) % 12));
      for (const n of harm.notes) {
        // Long notes and strong beats sit on a chord tone.
        if (!(n.d >= 0.9 || (Number.isInteger(n.t) && n.t % 2 === 0))) continue;
        const tones = tonesAt(Math.floor(n.t / 4));
        if (tones.size < 3) continue;
        checked++;
        assert.ok(tones.has(n.m % 12), `${genre} seed ${seed}: harmony ${n.m} at beat ${n.t} is not in the chord ${[...tones]}`);
      }
    }
  }
  assert.ok(checked > 100);
});

test('compose never throws: odd bpm and other values are clamped or defaulted', () => {
  for (const bpm of [Infinity, -Infinity, NaN, -5, 0, 1e9, 1e-9, '120', 'abc', '', null, {}, [], true, Symbol('x')]) {
    for (const base of [{}, { duration: 60 }, { instrumental: true, duration: 30 }, { lyrics: '[Verse]\nhello there\n\n[Chorus]\nla la la', duration: 45 }]) {
      const s = compose({ ...base, bpm, seed: 3 });
      assert.ok(s.bpm >= MIN_BPM && s.bpm <= MAX_BPM, `bpm ${String(bpm)} -> ${s.bpm}`);
      assert.ok(Number.isFinite(s.seconds) && s.seconds > 0 && s.seconds <= MAX_SONG_SECONDS);
      for (const tr of s.tracks) for (const n of tr.notes) assert.ok([n.t, n.d, n.m, n.v].every(Number.isFinite), `${String(bpm)} ${tr.id}`);
    }
  }
  assert.equal(normalizeSpec({ bpm: 120 }).bpm, 120);
  assert.equal(normalizeSpec({ bpm: '96' }).bpm, 96);
  assert.equal(normalizeSpec({ bpm: 900 }).bpm, MAX_BPM);
  assert.equal(normalizeSpec({ bpm: 1e-9 }).bpm, MIN_BPM);
  const auto = normalizeSpec({ seed: 4 }).bpm;
  for (const bpm of [-5, Infinity, NaN, 'abc']) assert.equal(normalizeSpec({ bpm, seed: 4 }).bpm, auto, 'invalid bpm: the default tempo');
  // Other fields a hand-made spec can get wrong.
  const odd = [undefined, null, NaN, Infinity, -1, 1e9, 3.7, '7', 'abc', {}, [], true, Symbol('y')];
  for (const field of ['key', 'seed', 'extend', 'duration', 'lyrics', 'topic', 'title', 'tempoHint', 'genre', 'mood', 'scale', 'engine', 'instruments']) {
    for (const v of odd) {
      const s = compose({ [field]: v, duration: 40 });
      assert.ok(Number.isFinite(s.seconds) && s.seconds <= MAX_SONG_SECONDS, `${field}=${String(v)}`);
      assert.ok(Number.isInteger(s.spec.key) && s.spec.key >= 0 && s.spec.key <= 11, `${field}=${String(v)}: key ${s.spec.key}`);
      assert.ok(s.spec.extend >= 0 && s.spec.extend <= 4);
    }
  }
  for (const input of [undefined, null, 42, 'text', [], true]) assert.ok(compose(input).seconds > 0);
});

// Pitch classes of the chord the keys play at the start of `bar`.
const keyTonesAt = (score, bar) => new Set(score.tracks.find((t) => t.id === 'keys').notes.filter((n) => n.t === bar * 4).map((n) => ((n.m % 12) + 12) % 12));

test('lead vocal follows the chords under each repeat of a chorus line', () => {
  // As in the harmony test: the last chorus line sits on other chords in the
  // second chorus than in the first.
  const lyrics = '[Chorus]\noh yeah\nwe sing tonight together\n\n[Verse]\nwalking down the road\nunder the light\n\n[Chorus]\nthis is a very long line with lots and lots of syllables inside\nwe sing tonight together';
  let checked = 0, differ = 0;
  for (const genre of ['pop', 'rock', 'folk', 'rnb', 'edm', 'trap']) {
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const s = compose({ lyrics, seed, genre, bpm: 100, engine: 'lite' });
      const lead = s.tracks.find((t) => t.id === 'vocal').notes;
      const where = `${genre} seed ${seed}`;
      for (const line of s.lyricLines) {
        const notes = lead.filter((n) => n.t >= line.t && n.t < line.t + line.d);
        // The line's last note may close on the home note instead.
        for (const n of notes.slice(0, -1)) {
          // The lead lands on a chord tone on beats 1 and 3 and on notes of a
          // beat or longer.
          if (!(n.d >= 1 || (Number.isInteger(n.t) && n.t % 2 === 0))) continue;
          const tones = keyTonesAt(s, Math.floor(n.t / 4));
          if (tones.size < 3) continue;
          checked++;
          assert.ok(tones.has(n.m % 12), `${where}: "${line.text}" note ${n.m} at beat ${n.t} is not in the chord ${[...tones]}`);
        }
      }
      // The two takes of the repeated line keep the same rhythm.
      const takes = s.lyricLines.filter((l) => l.text === 'we sing tonight together')
        .map((l) => lead.filter((n) => n.t >= l.t && n.t < l.t + l.d).map((n) => [n.t - l.t, n.d, n.m]));
      assert.equal(takes.length, 2);
      assert.deepEqual(takes[1].map((x) => x.slice(0, 2)), takes[0].map((x) => x.slice(0, 2)), where);
      if (takes[1].some((x, i) => x[2] !== takes[0][i][2])) differ++;
    }
  }
  assert.ok(checked > 200, `${checked} notes checked`);
  assert.ok(differ > 0, 'some repeats are re-fitted to their chords');
});

test('a chorus repeated over the same chords is sung the same way', () => {
  const lyrics = '[Verse]\nwalking down the road\nunder the light\n\n[Chorus]\nsing it out loud tonight\nwe are never coming down\n\n[Verse]\nback again today\nnothing more to say\n\n[Chorus]\nsing it out loud tonight\nwe are never coming down';
  for (const seed of [1, 2, 3, 4, 5]) {
    const s = compose({ lyrics, seed, genre: 'pop', bpm: 100, engine: 'lite' });
    const lead = s.tracks.find((t) => t.id === 'vocal').notes;
    const choruses = s.sections.filter((x) => x.type === 'chorus');
    assert.equal(choruses.length, 2);
    const notesOf = (c) => lead.filter((n) => n.t >= c.startBeat && n.t < c.startBeat + c.bars * 4).map((n) => [n.t - c.startBeat, n.d, n.m]);
    assert.deepEqual(notesOf(choruses[1]), notesOf(choruses[0]), `seed ${seed}`);
  }
});

test('instrumental lead: notes stay in the key, strong notes sit on the chord', () => {
  const SC = { major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10], dorian: [0, 2, 3, 5, 7, 9, 10], mixolydian: [0, 2, 4, 5, 7, 9, 10], phrygian: [0, 1, 3, 5, 7, 8, 10], harmonicMinor: [0, 2, 3, 5, 7, 8, 11], lydian: [0, 2, 4, 6, 7, 9, 11] };
  let checked = 0;
  for (const genre of ['pop', 'edm', 'ambient', 'rock', 'jazz', 'trap']) {
    for (const engine of ['lite', 'studio', 'wild']) {
      for (const seed of [1, 2, 3, 4]) {
        const s = compose({ genre, engine, seed, instrumental: true });
        const lead = s.tracks.find((t) => t.id === 'lead');
        if (!lead) continue;
        for (const n of lead.notes) {
          const sec = s.sections.find((x) => n.t >= x.startBeat && n.t < x.startBeat + x.bars * 4);
          const pc = (((n.m - s.spec.key - sec.shift) % 12) + 12) % 12;
          assert.ok(SC[s.spec.scale].includes(pc), `${genre} ${engine} ${seed}: lead ${n.m} at ${n.t} is outside ${s.spec.scale}`);
          const local = n.t - sec.startBeat;
          // Strong beats of a two-bar phrase, other than its closing note.
          if (!(Number.isInteger(local) && local % 8 !== 7 && local % 2 === 0)) continue;
          const tones = keyTonesAt(s, Math.floor(n.t / 4));
          if (tones.size < 3) continue;
          checked++;
          assert.ok(tones.has(n.m % 12), `${genre} ${engine} ${seed}: lead ${n.m} at beat ${n.t} (${sec.type}) is not in the chord ${[...tones]}`);
        }
      }
    }
  }
  assert.ok(checked > 200, `${checked} notes checked`);
});

test('an instrumental solo is its own section, never 8 bars of break', () => {
  const lyricSets = [
    '[Verse]\nI walk alone\nunder the moon\n\n[Chorus]\nsing it out\nsing it loud',
    '[Intro]\nhello there my friend\n\n[Verse]\nwalking down the line\nfeeling fine tonight\n\n[Hook]\nla la la la\nna na na na\n\n[Verse]\nback again today\nnothing more to say\n\n[Hook]\nla la la la\nna na na na\n\n[Outro]\ngoodbye my friend',
  ];
  let solos = 0;
  for (const lyrics of lyricSets) {
    for (const duration of [45, 60, 90, 120, 180, 240]) {
      for (const seed of [1, 2, 3, 4, 5, 6]) {
        for (const extend of [0, 2]) {
          const s = compose({ lyrics, duration, seed, extend, genre: ['pop', 'rock', 'edm'][seed % 3] });
          const types = s.sections.map((x) => x.type);
          const where = `${duration}s seed ${seed} extend ${extend}: ${types.join(' ')}`;
          for (let i = 1; i < types.length; i++) assert.ok(!(types[i] === 'break' && types[i - 1] === 'break'), where);
          // An instrumental section in a vocal song is a break, a solo, or the
          // intro/outro; no empty verse stands in for a solo any more.
          for (const x of s.sections) if (x.type === 'verse') assert.ok(s.lyricLines.some((l) => l.t >= x.startBeat && l.t < x.startBeat + x.bars * 4), where);
          for (const x of s.sections.filter((q) => q.type === 'solo')) {
            solos++;
            assert.equal(x.label, 'Solo');
            assert.ok([4, 8].includes(x.bars), where);
            const end = x.startBeat + x.bars * 4;
            assert.ok(!s.lyricLines.some((l) => l.t >= x.startBeat && l.t < end), 'nothing is sung in the solo');
            const lead = s.tracks.find((t) => t.id === 'lead').notes.filter((n) => n.t >= x.startBeat && n.t < end);
            assert.ok(lead.length >= x.bars, `the lead plays the solo (${lead.length} notes)`);
            const next = s.sections[s.sections.indexOf(x) + 1];
            assert.ok(['chorus', 'break'].includes(next.type), where);
          }
        }
      }
    }
  }
  assert.ok(solos > 10, `${solos} solos`);
  // The MIDI file names the section.
  const s = compose({ lyrics: lyricSets[0], duration: 90, seed: 68074, genre: 'lounge', mood: 'epic', engine: 'lite', voice: 'male' });
  assert.ok(s.sections.some((x) => x.type === 'solo'), s.sections.map((x) => x.type).join(' '));
  assert.ok(Buffer.from(scoreToMidi(s)).includes(Buffer.from('Solo')));
});

test('the 10-minute cap keeps a sung outro at the end', () => {
  const lyrics = '[Verse]\nwalking down the line\nfeeling fine tonight\n\n[Chorus]\nla la la la\nna na na na\n\n[Outro]\ngoodbye my friend\nsee you again';
  for (const instrumental of [false]) {
    for (const bpm of [60, 70, 90]) {
      const s = compose({ lyrics, instrumental, duration: 600, extend: 4, seed: 5, bpm });
      const where = `${bpm} bpm: ${s.sections.map((x) => x.type).join(' ')}`;
      assert.ok(s.seconds <= MAX_SONG_SECONDS, where);
      // Either the cap cut the song, or (short lyrics) the arranged chorus
      // repeats were chosen to fill the 10 minutes without cutting anything.
      assert.ok(s.capped || s.seconds >= MAX_SONG_SECONDS - tolerance(MAX_SONG_SECONDS), where);
      assert.equal(s.sections.at(-1).type, 'outro', where);
      assert.deepEqual(s.lyricLines.slice(-2).map((l) => l.text), ['goodbye my friend', 'see you again'], where);
      assert.ok(s.lyricLines.at(-2).t >= s.sections.at(-1).startBeat, where);
      assert.notEqual(s.sections.at(-2).type, 'break', `no break leads into the outro: ${where}`);
    }
  }
  // Custom mode (no duration): far too many lines, then a sung outro.
  const long = '[Verse]\n' + Array.from({ length: 400 }, (_, i) => `walking down the road number ${i}`).join('\n') + '\n\n[Outro]\ngoodbye my friend';
  const u = compose({ lyrics: long, seed: 2, bpm: 120 });
  assert.equal(u.capped, true);
  assert.ok(u.seconds <= MAX_SONG_SECONDS);
  assert.equal(u.lyricLines.at(-1).text, 'goodbye my friend');
  // An outro that alone is too long keeps its first lines, after the rest.
  const huge = '[Verse]\nhello there\n\n[Outro]\n' + Array.from({ length: 400 }, (_, i) => `fading out slowly number ${i}`).join('\n');
  const h = compose({ lyrics: huge, seed: 2, bpm: 120 });
  assert.ok(h.seconds <= MAX_SONG_SECONDS);
  assert.equal(h.sections.at(-1).type, 'outro');
  assert.equal(h.lyricLines[0].text, 'hello there');
  assert.equal(h.lyricLines[1].text, 'fading out slowly number 0');
});

test('trimmed lyrics keep their own tag names', () => {
  const lyrics = '[Intro]\nhello there my friend\n\n[Verse 1]\n' + Array.from({ length: 8 }, (_, i) => `walking down the road again and again ${i}`).join('\n')
    + '\n\n[Hook]\nla la la la\nna na na na\n\n(Refrain)\noh oh oh oh\n\nVerse 2:\nback again today\nnothing more to say\n\n[Hook]\nla la la la\nna na na na\n\n[Outro]\ngoodbye my friend';
  let trimmed = 0;
  for (const duration of [30, 45, 60, 90]) {
    for (const bpm of [60, 90, 140]) {
      const spec = { lyrics, duration, bpm, seed: 1 };
      const out = sungLyrics(spec);
      if (out === lyrics) continue;
      trimmed++;
      const tags = out.split('\n').filter((l) => /^\[.*\]$|^\(.*\)$|:$/.test(l));
      const where = `${duration}s ${bpm} bpm:\n${out}`;
      for (const t of tags) assert.ok(['[Intro]', '[Verse 1]', '[Verse 2]', '[Hook]', '(Refrain)', 'Verse 1:', 'Verse 2:', '[Outro]'].includes(t), `${t} in ${where}`);
      assert.ok(!out.includes('[Chorus]'), where);
      if (out.includes('la la la la')) assert.ok(out.includes('[Hook]'), where);
      assert.equal(sungLyrics({ ...spec, lyrics: out }), out, 'trimming again changes nothing');
      const sung = compose({ ...spec, lyrics: out }).lyricLines.map((l) => l.text);
      const written = out.split('\n').filter((l) => l && !tags.includes(l));
      assert.deepEqual(sung.filter((l) => written.includes(l)).length, sung.length, where);
      for (const l of written) assert.ok(sung.includes(l), `"${l}" is sung: ${where}`);
    }
  }
  assert.ok(trimmed >= 6, `${trimmed} trimmed`);
  // Untagged blocks still get standard tags; written lyrics are unchanged.
  const plain = Array.from({ length: 10 }, (_, i) => `a long line of words that we sing ${i}`).join('\n') + '\n\nla la la\nna na na\n\nmore words here\n\nla la la\nna na na';
  const t = sungLyrics({ lyrics: plain, duration: 20, bpm: 60, seed: 1 });
  assert.match(t, /^\[(Verse 1|Chorus)\]/);
});
