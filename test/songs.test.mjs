// Song records: remix, cover and the second Create version keep only the
// lyric lines they sing; decoding a local-AI song can be cancelled.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compose, normalizeSpec } from '../js/core/composer.js';
import { makeSong, variant, remixSong, coverSong, extendSong, renderSong, isAbortError } from '../js/ui/songs.js';

// Lyric lines (tags left out) that the song does not sing, counting repeats.
function unsungLines(spec) {
  const left = new Map();
  for (const l of compose(spec).lyricLines) left.set(l.text, (left.get(l.text) || 0) + 1);
  const out = [];
  for (const l of String(spec.lyrics || '').split('\n').map((x) => x.trim()).filter((x) => x && !/^\[.*\]$/.test(x))) {
    const n = left.get(l) || 0;
    if (n) left.set(l, n - 1); else out.push(l);
  }
  return out;
}

test('remix, cover and a new tempo of a length-fitted song sing every stored line', () => {
  let shorter = 0;
  for (const duration of [30, 60, 120]) {
    for (const seed of [1, 2, 3]) {
      const song = makeSong({ genre: 'pop', duration, seed, topic: 'summer' });
      assert.deepEqual(unsungLines(song.spec), []);
      const made = [variant(song, { bpm: 60 }, 'Slow'), variant(song, { bpm: 180 }, 'Fast'), coverSong(song, 'jazz'), coverSong(song, 'trap'), extendSong(song)];
      for (let i = 0; i < 4; i++) made.push(remixSong(song));
      for (const v of made) {
        assert.deepEqual(unsungLines(v.spec), [], `${duration}s seed ${seed} ${v.label} at ${v.spec.bpm} bpm`);
        assert.equal(v.spec.duration, duration);
        if (v.spec.lyrics.length < song.spec.lyrics.length) shorter++;
      }
      // Extending keeps the tempo, so the lyrics stay as they were.
      assert.equal(extendSong(song).spec.lyrics, song.spec.lyrics);
    }
  }
  assert.ok(shorter > 0, 'a slower tempo sings fewer lines');
});

test('second Create version: same lyrics, trimmed to what its own tempo sings', () => {
  // As js/pages/create.js does it: version 2 reuses version 1's lyrics.
  const first = makeSong({ genre: 'pop', duration: 60, seed: 1, topic: 'rain', bpm: 112 });
  const second = makeSong({ genre: 'pop', duration: 60, seed: 7920, topic: 'rain', bpm: 60, title: first.spec.title, lyrics: first.spec.lyrics }, { label: 'v2' }, { fitLyrics: true });
  assert.deepEqual(unsungLines(second.spec), []);
  assert.ok(second.spec.lyrics.length < first.spec.lyrics.length);
  // Without the option a song keeps its lyrics as given (shared links,
  // Custom mode): the stored spec must compose to the same song.
  const kept = makeSong({ ...second.spec, lyrics: first.spec.lyrics });
  assert.equal(kept.spec.lyrics, first.spec.lyrics);
  // Custom mode songs have no duration: own lyrics are never trimmed.
  const own = '[Verse]\nline one here\nline two here\n\n[Chorus]\nla la la';
  assert.equal(variant(makeSong({ lyrics: own, seed: 2 }), { bpm: 60 }).spec.lyrics, own);
  assert.equal(normalizeSpec(kept.spec).lyrics, first.spec.lyrics);
});

test('decoding a local-AI song stops waiting when it is cancelled, and frees the queue', async () => {
  const pending = [];
  const fakeBuffer = { numberOfChannels: 1, sampleRate: 8000, duration: 1, getChannelData: () => new Float32Array(8000) };
  const saved = globalThis.AudioContext;
  globalThis.AudioContext = class {
    decodeAudioData() {
      // The first decode hangs (a big file); later ones finish at once.
      if (!pending.length) return new Promise((resolve) => pending.push(resolve));
      return Promise.resolve(fakeBuffer);
    }
  };
  try {
    const aiSong = (id) => ({ id, kind: 'song', source: 'ai', audio: new Blob([new Uint8Array(16)]), spec: { title: id, lyrics: 'la la' } });
    const ac = new AbortController();
    const slow = renderSong(aiSong('ai-slow'), { signal: ac.signal });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(pending.length, 1, 'the slow decode started');
    ac.abort();
    await assert.rejects(slow, (e) => isAbortError(e));
    // The next job runs although the first decode never finished.
    const next = await Promise.race([
      renderSong(aiSong('ai-next')),
      new Promise((_, reject) => setTimeout(() => reject(new Error('the queue is still held by the cancelled decode')), 1000)),
    ]);
    assert.equal(next.duration, 1);
    // Cancelled before it starts: no decode at all.
    const before = new AbortController();
    before.abort();
    await assert.rejects(renderSong(aiSong('ai-never'), { signal: before.signal }), (e) => isAbortError(e));
    pending[0](fakeBuffer); // the abandoned decode finishing late changes nothing
  } finally {
    globalThis.AudioContext = saved;
  }
});
