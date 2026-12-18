// Cancelling renders: the render queue (sharing, reference counting, queued
// and running jobs) and renderScore's AbortSignal, with a fake
// OfflineAudioContext so it runs in Node.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRenderQueue, isAbortError } from '../js/audio/render-queue.js';
import { renderScore } from '../js/audio/render.js';
import { compose } from '../js/core/composer.js';

const tick = () => new Promise((r) => setImmediate(r));

// A task that finishes only when the test says so, and sees its signal.
function deferredTask(log, name) {
  let finish;
  const task = (report, signal) => {
    log.push(`start ${name}`);
    report(0.5);
    return new Promise((resolve, reject) => {
      finish = resolve;
      signal.addEventListener('abort', () => { log.push(`abort ${name}`); reject(signal.reason); });
    });
  };
  return { task, finish: (v) => finish(v) };
}

const unhandled = [];
process.on('unhandledRejection', (e) => unhandled.push(e));

test('queue: runs one job at a time, in order', async () => {
  const q = createRenderQueue();
  const log = [];
  const a = deferredTask(log, 'a'), b = deferredTask(log, 'b');
  const pa = q.request('a', a.task);
  const pb = q.request('b', b.task);
  await tick();
  assert.deepEqual(log, ['start a']);
  a.finish('A');
  assert.equal(await pa, 'A');
  await tick();
  assert.deepEqual(log, ['start a', 'start b']);
  b.finish('B');
  assert.equal(await pb, 'B');
  await tick();
  assert.equal(q.pending(), 0);
});

test('queue: callers of the same key share one job; a late caller gets the progress so far', async () => {
  const q = createRenderQueue();
  const log = [];
  const a = deferredTask(log, 'a');
  const seen1 = [], seen2 = [];
  const p1 = q.request('a', a.task, { onProgress: (v) => seen1.push(v) });
  const p2 = q.request('a', () => { throw new Error('must not run'); }, { onProgress: (v) => seen2.push(v) });
  await tick();
  a.finish('A');
  assert.deepEqual(await Promise.all([p1, p2]), ['A', 'A']);
  assert.deepEqual(log, ['start a']);
  assert.deepEqual(seen1, [0.5]);
  assert.deepEqual(seen2, [0.5]);
});

test('queue: a running job is cancelled only when every caller gave up', async () => {
  const q = createRenderQueue();
  const log = [];
  const a = deferredTask(log, 'a');
  const c1 = new AbortController(), c2 = new AbortController();
  const p1 = q.request('a', a.task, { signal: c1.signal });
  const p2 = q.request('a', a.task, { signal: c2.signal });
  await tick();
  c1.abort();
  await assert.rejects(p1, isAbortError);
  assert.deepEqual(log, ['start a'], 'still wanted by the second caller');
  c2.abort();
  await assert.rejects(p2, isAbortError);
  assert.deepEqual(log, ['start a', 'abort a']);
});

test('queue: a caller without a signal keeps the job alive', async () => {
  const q = createRenderQueue();
  const log = [];
  const a = deferredTask(log, 'a');
  const c = new AbortController();
  const p1 = q.request('a', a.task, { signal: c.signal });
  const p2 = q.request('a', a.task); // e.g. a download
  await tick();
  c.abort();
  await assert.rejects(p1, isAbortError);
  a.finish('A');
  assert.equal(await p2, 'A');
  assert.deepEqual(log, ['start a']);
});

test('queue: a job still waiting is dropped when its callers give up', async () => {
  const q = createRenderQueue();
  const log = [];
  const a = deferredTask(log, 'a'), b = deferredTask(log, 'b'), c = deferredTask(log, 'c');
  const pa = q.request('a', a.task);
  const cb = new AbortController();
  const pb = q.request('b', b.task, { signal: cb.signal });
  const pc = q.request('c', c.task);
  await tick();
  cb.abort();
  await assert.rejects(pb, isAbortError);
  assert.equal(q.pending(), 2);
  a.finish('A');
  await pa;
  await tick();
  assert.deepEqual(log, ['start a', 'start c'], 'b never started');
  c.finish('C');
  assert.equal(await pc, 'C');
});

test('queue: asking again after a cancel starts a fresh job; aborted signals fail fast', async () => {
  const q = createRenderQueue();
  const log = [];
  const first = deferredTask(log, 'a1'), second = deferredTask(log, 'a2');
  const c = new AbortController();
  const p1 = q.request('a', first.task, { signal: c.signal });
  await tick();
  c.abort();
  await assert.rejects(p1, isAbortError);
  const p2 = q.request('a', second.task);
  await tick();
  second.finish('fresh');
  assert.equal(await p2, 'fresh');
  assert.deepEqual(log, ['start a1', 'abort a1', 'start a2']);
  await assert.rejects(q.request('a', second.task, { signal: AbortSignal.abort() }), isAbortError);
});

test('queue: a progress listener of a caller that gave up is not called again', async () => {
  const q = createRenderQueue();
  let report;
  const seen = [];
  const c = new AbortController();
  const task = (r) => { report = r; return new Promise(() => {}); };
  const p1 = q.request('a', task, { signal: c.signal, onProgress: (v) => seen.push(v) });
  q.request('a', task); // keeps it running
  await tick();
  report(0.1);
  c.abort();
  await assert.rejects(p1, isAbortError);
  report(0.2);
  assert.deepEqual(seen, [0.1]);
});

// ---------- renderScore with a fake OfflineAudioContext ----------

// Any node, param or method: every property is another fake, calls return
// the fake itself, and connect() returns its target like the real API.
function fake() {
  const store = {};
  const proxy = new Proxy(function () {}, {
    get(_, k) {
      if (k === 'connect') return (dest) => dest;
      if (k === 'then' || typeof k === 'symbol') return undefined;
      if (!(k in store)) store[k] = fake();
      return store[k];
    },
    set(_, k, v) { store[k] = v; return true; },
    apply: () => proxy,
  });
  return proxy;
}

class FakeOfflineContext {
  constructor({ numberOfChannels, length, sampleRate }) {
    Object.assign(this, { numberOfChannels, length, sampleRate, currentTime: 0, destination: fake() });
    this.suspends = new Map();
    this.resumes = 0;
    this.finished = false;
    FakeOfflineContext.last = this;
  }
  createBuffer(channels, length, sampleRate) {
    const data = Array.from({ length: channels }, () => new Float32Array(length));
    return { numberOfChannels: channels, length, sampleRate, duration: length / sampleRate, getChannelData: (c) => data[c] };
  }
  suspend(t) { return new Promise((resolve) => this.suspends.set(t, resolve)); }
  resume() { this.resumes++; const r = this.onResume; this.onResume = null; r && r(); return Promise.resolve(); }
  async startRendering() {
    for (;;) {
      await tick();
      const times = [...this.suspends.keys()].sort((a, b) => a - b);
      if (!times.length) break;
      this.currentTime = times[0];
      const hit = this.suspends.get(times[0]);
      this.suspends.delete(times[0]);
      const resumed = new Promise((r) => { this.onResume = r; });
      hit();
      await resumed; // stays here for good if the render is never resumed
    }
    this.finished = true;
    return this.createBuffer(this.numberOfChannels, this.length, this.sampleRate);
  }
}
FakeOfflineContext.prototype.createChannelMerger = function () {
  const m = fake();
  this.merger = { disconnected: 0 };
  m.disconnect = () => { this.merger.disconnected++; };
  return m;
};
for (const k of ['createGain', 'createBiquadFilter', 'createOscillator', 'createBufferSource', 'createWaveShaper', 'createPeriodicWave',
  'createDynamicsCompressor', 'createChannelSplitter', 'createConvolver', 'createDelay', 'createStereoPanner', 'createConstantSource']) {
  FakeOfflineContext.prototype[k] = () => fake();
}

const SR = 2000; // tiny buffers: the fake renders silence
const score = compose({ genre: 'pop', engine: 'lite', seed: 7, instrumental: true });

test('renderScore: finishes without a signal (fake context)', async () => {
  globalThis.OfflineAudioContext = FakeOfflineContext;
  const out = await renderScore(score, { sampleRate: SR });
  assert.ok(FakeOfflineContext.last.finished);
  assert.ok(FakeOfflineContext.last.resumes > 3);
  assert.equal(out.sampleRate, SR);
});

test('renderScore: abort rejects with AbortError, schedules nothing more, and lets the context run out silently', async () => {
  globalThis.OfflineAudioContext = FakeOfflineContext;
  const c = new AbortController();
  const progress = [];
  const p = renderScore(score, { sampleRate: SR, signal: c.signal, onProgress: (v) => { progress.push(v); if (progress.length === 2) c.abort(); } });
  await assert.rejects(p, (e) => e instanceof DOMException && e.name === 'AbortError');
  const ctx = FakeOfflineContext.last;
  for (let i = 0; i < 20; i++) await tick();
  // A context left suspended for good is never freed by Chrome (it keeps
  // its whole output buffer), so after an abort the output is cut and the
  // context is resumed to its end, including past a suspend point that was
  // already registered when the abort came.
  assert.equal(ctx.merger.disconnected, 1, 'output cut once');
  assert.equal(ctx.suspends.size, 0, 'no suspend point left waiting');
  assert.equal(ctx.finished, true, 'context ran to its end');
  assert.equal(progress.length, 2, 'no progress after the abort');
});

test('renderScore: an already aborted signal rejects before any work', async () => {
  globalThis.OfflineAudioContext = FakeOfflineContext;
  FakeOfflineContext.last = null;
  await assert.rejects(renderScore(score, { sampleRate: SR, signal: AbortSignal.abort() }), isAbortError);
  assert.equal(FakeOfflineContext.last, null);
});

test('no unhandled rejections', async () => {
  for (let i = 0; i < 5; i++) await tick();
  assert.deepEqual(unhandled, []);
});
