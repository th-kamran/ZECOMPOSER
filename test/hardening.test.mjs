// Hostile inputs: huge lyrics, prototype-named keys from share links and
// backups, and the song length cap.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compose, normalizeSpec, MAX_SONG_SECONDS } from '../js/core/composer.js';
import { cleanSpec } from '../js/store/share.js';
import { parseLyrics } from '../js/core/lyrics.js';

test('thousands of lyric lines are capped at MAX_SONG_SECONDS', () => {
  for (const bpm of [50, 120, 200]) {
    for (const lyrics of ['a\n'.repeat(3000), '[Intro]\n'.repeat(200), 'la la la la la la la la la la la la la la\n'.repeat(140)]) {
      const score = compose({ lyrics, bpm, seed: 3, extend: 4 });
      assert.ok(score.seconds <= MAX_SONG_SECONDS, `${bpm} bpm: ${score.seconds}s`);
      assert.equal(score.capped, true);
      assert.equal(score.sections.at(-1).type, 'outro');
      const notes = score.tracks.flatMap((t) => t.notes);
      assert.ok(notes.every((n) => [n.t, n.d, n.m, n.v].every(Number.isFinite)));
      assert.ok(notes.every((n) => n.t < score.totalBeats + 8));
    }
  }
});

test('ordinary songs are not capped', () => {
  const score = compose({ seed: 9, bpm: 60 });
  assert.equal(score.capped, false);
  assert.ok(score.seconds > 60);
});

test('lyric lines past the cap are dropped, timed lines stay inside the song', () => {
  const score = compose({ lyrics: Array.from({ length: 400 }, (_, i) => `line number ${i}`).join('\n'), bpm: 100, seed: 1 });
  const spb = 60 / score.bpm;
  assert.ok(score.lyricLines.length > 10 && score.lyricLines.length < 400);
  for (const l of score.lyricLines) assert.ok((l.t + l.d) * spb <= score.seconds + 0.01);
});

test('prototype-named keys are not genres, moods, scales or engines', () => {
  const s = cleanSpec({ genre: '__proto__', mood: 'constructor', scale: 'toString', engine: 'hasOwnProperty' });
  assert.equal(s.genre, 'pop');
  assert.equal(s.mood, undefined);
  assert.equal(s.scale, undefined);
  assert.equal(s.engine, 'studio');
  const n = normalizeSpec({ genre: 'constructor', mood: '__proto__', scale: 'valueOf', engine: 'toString' });
  assert.equal(n.genre, 'pop');
  assert.notEqual(n.mood, '__proto__');
  assert.notEqual(n.scale, 'valueOf');
  assert.equal(n.engine, 'studio');
  assert.doesNotThrow(() => compose(n));
});

test('lyrics tags named like Object properties become plain sections', () => {
  const parts = parseLyrics('[constructor]\nhello there\n[toString]\nyo yo\n[__proto__]\nhi');
  for (const p of parts) assert.equal(typeof p.type, 'string');
  const score = compose({ lyrics: '[constructor]\nhello there\n[toString]\nyo yo', seed: 2 });
  for (const s of score.sections) assert.equal(typeof s.label, 'string');
});
