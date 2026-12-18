// Offline support: the service worker's file list matches the repository,
// the manifest makes the app installable with relative paths, and the
// worker's caching rules hold (run in a sandbox with fake caches and fetch).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import vm from 'node:vm';
import { ROOT, expectedPrecache, readPrecache, writePrecache } from './update-precache.mjs';

const swSource = await readFile(join(ROOT, 'sw.js'), 'utf8');
const indexHtml = await readFile(join(ROOT, 'index.html'), 'utf8');
const manifest = JSON.parse(await readFile(join(ROOT, 'manifest.webmanifest'), 'utf8'));

test('PRECACHE lists every app file (run `npm run precache` to fix)', async () => {
  const list = readPrecache(swSource);
  const want = await expectedPrecache();
  const missing = want.filter((p) => !list.includes(p));
  const extra = list.filter((p) => !want.includes(p));
  assert.deepEqual(missing, [], `missing from sw.js PRECACHE: ${missing.join(', ')}`);
  assert.deepEqual(extra, [], `in sw.js PRECACHE but not in the repository: ${extra.join(', ')}`);
  assert.equal(new Set(list).size, list.length, 'PRECACHE has duplicates');
});

test('every PRECACHE entry exists and is relative', async () => {
  for (const p of readPrecache(swSource)) {
    assert.ok(!p.startsWith('/') && !/^[a-z]+:/i.test(p) && !p.includes('..'), `not a plain relative path: ${p}`);
    const file = p === './' ? 'index.html' : p;
    const s = await stat(join(ROOT, file)).catch(() => null);
    assert.ok(s?.isFile(), `PRECACHE entry has no file: ${p}`);
  }
});

test('writePrecache round-trips', () => {
  const list = readPrecache(swSource);
  assert.equal(writePrecache(swSource, list), swSource, 'sw.js list is not in the generated format; run npm run precache');
});

test('lazily loaded modules, the worker script and the MP3 encoder are in the list', () => {
  const list = readPrecache(swSource);
  for (const p of ['js/pages/create.js', 'js/pages/settings.js', 'js/audio/separate-worker.js', 'vendor/lame.min.js', 'js/pwa.js', 'css/app.css', 'manifest.webmanifest', 'index.html', './']) {
    assert.ok(list.includes(p), p);
  }
});

function pngSize(buf) {
  assert.equal(buf.subarray(1, 4).toString('latin1'), 'PNG', 'not a PNG');
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
}

test('manifest is installable and uses relative paths', async () => {
  assert.ok(manifest.name && manifest.short_name && manifest.short_name.length <= 12);
  assert.equal(manifest.start_url, './#/create');
  assert.equal(manifest.scope, './');
  assert.equal(manifest.display, 'standalone');
  assert.match(manifest.theme_color, /^#[0-9a-f]{6}$/i);
  assert.match(manifest.background_color, /^#[0-9a-f]{6}$/i);
  const sizes = new Set();
  let maskable = false;
  for (const icon of manifest.icons) {
    assert.ok(!icon.src.startsWith('/') && !/^[a-z]+:/i.test(icon.src), `icon path must be relative: ${icon.src}`);
    const buf = await readFile(join(ROOT, icon.src));
    if (icon.type === 'image/png') {
      const [w, hgt] = pngSize(buf);
      assert.equal(`${w}x${hgt}`, icon.sizes, `${icon.src} is ${w}x${hgt}`);
      sizes.add(icon.sizes);
      if ((icon.purpose || '').includes('maskable')) maskable = true;
    }
  }
  assert.ok(sizes.has('192x192') && sizes.has('512x512'), 'needs 192 and 512 PNG icons');
  assert.ok(maskable, 'needs a maskable icon');
  for (const s of manifest.shortcuts || []) assert.ok(s.url.startsWith('./'), s.url);
});

test('index.html links the manifest, icons and theme colour with relative paths', async () => {
  assert.match(indexHtml, /<link rel="manifest" href="manifest\.webmanifest">/);
  assert.match(indexHtml, /<meta name="theme-color" content="#[0-9a-f]{6}">/i);
  const apple = /<link rel="apple-touch-icon" href="([^"]+)">/.exec(indexHtml);
  assert.ok(apple, 'apple-touch-icon');
  assert.deepEqual(pngSize(await readFile(join(ROOT, apple[1]))), [180, 180]);
  for (const [, url] of indexHtml.matchAll(/(?:src|href)="([^"]+)"/g)) {
    assert.ok(!url.startsWith('/'), `root-relative URL breaks a subpath deploy: ${url}`);
  }
});

test('the CSP lets the page register the worker and keeps fonts working', () => {
  const csp = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(indexHtml)[1];
  const dir = (name) => (csp.split(';').map((s) => s.trim().split(/\s+/)).find((d) => d[0] === name) || []).slice(1);
  assert.ok(dir('worker-src').includes("'self'"), 'worker-src must allow self');
  assert.ok(dir('script-src').includes("'self'"));
  assert.ok(dir('style-src').includes('https://fonts.googleapis.com'));
  assert.ok(dir('font-src').includes('https://fonts.gstatic.com'));
  // The stylesheet must be a CORS request, or the worker could only see an opaque answer.
  assert.match(indexHtml, /<link rel="stylesheet" crossorigin="anonymous" href="https:\/\/fonts\.googleapis\.com/);
});

test('the app registers ./sw.js with scope ./ only on secure origins', async () => {
  const pwa = await readFile(join(ROOT, 'js/pwa.js'), 'utf8');
  assert.match(pwa, /register\('\.\/sw\.js', \{ scope: '\.\/'/);
  assert.match(await readFile(join(ROOT, 'js/app.js'), 'utf8'), /initPwa\(\)/);
  const { canUseServiceWorker } = await import('../js/pwa.js');
  const at = (u) => canUseServiceWorker(new URL(u));
  assert.equal(at('https://zemu-seven.vercel.app/'), true);
  assert.equal(at('https://th-kamran.github.io/zemu/'), true);
  assert.equal(at('http://localhost:8080/'), true);
  assert.equal(at('http://127.0.0.1:8080/'), true);
  assert.equal(at('http://192.168.1.5:8080/'), false);
  assert.equal(at('http://example.com/'), false);
});

// ---------- the worker itself, in a sandbox ----------

function fakeCaches() {
  const store = new Map(); // name -> Map(url -> Response)
  const keyOf = (r) => (typeof r === 'string' ? r : r.url);
  const strip = (u) => { const x = new URL(u); x.search = ''; x.hash = ''; return x.href; };
  const cacheObj = (m) => ({
    async put(req, res) { m.set(keyOf(req), res.clone()); },
    async match(req, opts = {}) {
      const k = keyOf(req);
      if (m.has(k)) return m.get(k).clone();
      if (opts.ignoreSearch) for (const [u, r] of m) if (strip(u) === strip(k)) return r.clone();
      return undefined;
    },
    async keys() { return [...m.keys()].map((url) => ({ url })); },
    async delete(req) { return m.delete(keyOf(req)); },
  });
  return {
    store,
    async open(name) { if (!store.has(name)) store.set(name, new Map()); return cacheObj(store.get(name)); },
    async keys() { return [...store.keys()]; },
    async delete(name) { return store.delete(name); },
    async match(req) { for (const m of store.values()) { const r = await cacheObj(m).match(req); if (r) return r; } return undefined; },
  };
}

function loadWorker({ scope = 'https://th-kamran.github.io/zemu/', source = swSource } = {}) {
  const handlers = {};
  const net = { mode: 'up', calls: [], delay: 0 };
  const caches = fakeCaches();
  const fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    net.calls.push({ url, cache: init.cache || input.cache });
    if (net.delay) await new Promise((r) => setTimeout(r, net.delay));
    if (net.mode === 'down') throw new TypeError('Failed to fetch');
    if (net.mode === '500') return new Response('oops', { status: 500 });
    const res = new Response(`body of ${url} (${net.mode})`, { status: net.mode === '404' ? 404 : 200 });
    Object.defineProperty(res, 'type', { value: new URL(url).origin === new URL(scope).origin ? 'basic' : 'cors' });
    return res;
  };
  const ctx = {
    location: new URL('sw.js', scope),
    registration: { scope },
    caches, fetch, Response, Request, Headers, URL, Promise, Symbol, Math, Date, Set, Map, Number, String, console, setTimeout, clearTimeout, TypeError,
    clients: { claim: async () => {} },
    skipWaiting: () => { ctx.skipped = true; },
    addEventListener: (type, fn) => { handlers[type] = fn; },
  };
  ctx.self = ctx;
  vm.createContext(ctx);
  vm.runInContext(source, ctx, { filename: 'sw.js' });
  const fire = async (type, extra = {}) => {
    const waits = [];
    let response;
    const ev = { ...extra, waitUntil: (p) => waits.push(Promise.resolve(p)), respondWith: (p) => { response = Promise.resolve(p); } };
    handlers[type](ev);
    const res = response ? await response.catch((e) => e) : undefined;
    await Promise.allSettled(waits);
    return { res, handled: !!response, waits };
  };
  const request = (url, { method = 'GET', mode = 'cors', headers = {}, cache = 'default' } = {}) => ({ url: new URL(url, scope).href, method, mode, cache, headers: new Headers(headers) });
  return { ctx, caches, net, fire, request, handlers };
}

const text = async (r) => (r instanceof Response ? r.text() : String(r));

test('install saves every listed file; activate deletes only this app’s old caches', async () => {
  const w = loadWorker();
  await w.caches.open('zecomposer-old-shell'); // another app's cache on the same origin: kept
  await w.fire('install');
  const names = await w.caches.keys();
  const shell = names.find((n) => n.includes('-shell-'));
  assert.ok(shell, 'shell cache created');
  assert.equal(w.caches.store.get(shell).size, readPrecache(swSource).length + 1); // + refresh stamp
  assert.ok(w.net.calls.every((c) => c.cache === 'reload'), 'install bypasses the HTTP cache');

  // A new version: same scope, different VERSION -> new cache, old one deleted.
  const w2src = swSource.replace(/const VERSION = '[^']+'/, "const VERSION = 'test-next'");
  const w2 = loadWorker({ source: w2src });
  w2.caches.store.clear();
  for (const [k, v] of w.caches.store) w2.caches.store.set(k, v);
  await w2.fire('install');
  await w2.fire('activate');
  const after = await w2.caches.keys();
  assert.ok(!after.includes(shell), 'old shell cache deleted');
  assert.ok(after.some((n) => n.includes('test-next')), 'new shell cache kept');
  assert.ok(after.includes('zecomposer-old-shell'), 'caches of other apps on the origin are left alone');
});

test('a failed download fails the install (no half-saved app)', async () => {
  const w = loadWorker();
  w.net.mode = 'down';
  const { waits } = await w.fire('install');
  const results = await Promise.allSettled(waits);
  assert.equal(results[0].status, 'rejected');
});

test('the cache name changes when the file list changes', () => {
  const name = (src) => {
    const w = loadWorker({ source: src.replace("'use strict';", "'use strict'; self.__name = () => SHELL_CACHE;") });
    return w.ctx.__name();
  };
  const a = name(swSource);
  const b = name(writePrecache(swSource, [...readPrecache(swSource), 'js/new-file.js']));
  assert.notEqual(a, b);
  assert.match(a, /^zecomposer-[a-z0-9]+-shell-/);
});

test('app files: network first, saved copy when offline', async () => {
  const w = loadWorker();
  await w.fire('install');
  w.net.mode = 'fresh';
  let r = await w.fire('fetch', { request: w.request('js/app.js') });
  assert.ok(r.handled);
  assert.match(await text(r.res), /\(fresh\)/, 'online: the network answer');
  w.net.mode = 'down';
  r = await w.fire('fetch', { request: w.request('js/app.js') });
  assert.match(await text(r.res), /\(fresh\)/, 'offline: the copy saved from the last network answer');
  w.net.mode = '500';
  r = await w.fire('fetch', { request: w.request('js/core/theory.js') });
  assert.equal(r.res.status, 200, 'a server error falls back to the saved copy');
});

test('pages: any navigation in scope opens the app shell offline', async () => {
  const w = loadWorker();
  await w.fire('install');
  w.net.mode = 'down';
  for (const url of ['./', './index.html', './?utm=x', './somewhere/else']) {
    const r = await w.fire('fetch', { request: w.request(url, { mode: 'navigate' }) });
    assert.ok(r.handled, url);
    assert.equal(r.res.status, 200, url);
    assert.match(await text(r.res), /zemu\/( |index\.html)/, url);
  }
});

test('slow network: the saved copy answers after the timeout', async () => {
  const w = loadWorker();
  await w.fire('install');
  w.net.mode = 'slow';
  w.net.delay = 3600;
  const t0 = Date.now();
  const r = await w.fire('fetch', { request: w.request('./', { mode: 'navigate' }) });
  assert.ok(Date.now() - t0 < 6000);
  assert.match(await text(r.res), /\(up\)/, 'the copy saved at install, not the slow answer');
  // Once the network was slow, app files answer from the saved copy at once.
  const t1 = Date.now();
  const res = await new Promise((resolve) => w.handlers.fetch({ request: w.request('js/app.js'), waitUntil() {}, respondWith: resolve }));
  assert.ok(Date.now() - t1 < 1000, `took ${Date.now() - t1} ms`);
  assert.match(await text(res), /\(up\)/);
});

test('never cached: non-GET, other sites, the local AI server, ranges, unknown files, failures', async () => {
  const w = loadWorker();
  await w.fire('install');
  const skip = [
    w.request('js/app.js', { method: 'POST' }),
    w.request('js/app.js', { headers: { range: 'bytes=0-10' } }),
    w.request('js/app.js', { cache: 'no-store' }),
    w.request('http://127.0.0.1:8765/api/health'),
    w.request('http://localhost:8765/api/jobs/1/result'),
    w.request('https://example.com/x.js'),
    w.request('https://th-kamran.github.io/other-site/app.js'),
    w.request('test/blank.html'),
    w.request('js/app.js?v=2'),
  ];
  for (const req of skip) {
    const r = await w.fire('fetch', { request: req });
    assert.equal(r.handled, false, `${req.method} ${req.url}`);
  }
  // A 404 or a failure for a listed file is passed on and leaves the saved copy alone.
  const shell = [...w.caches.store.keys()].find((n) => n.includes('-shell-'));
  const key = new URL('js/app.js', 'https://th-kamran.github.io/zemu/').href;
  const saved = await w.caches.store.get(shell).get(key).clone().text();
  w.net.mode = '404';
  const r = await w.fire('fetch', { request: w.request('js/app.js') });
  assert.equal(r.res.status, 404);
  assert.equal(await w.caches.store.get(shell).get(key).clone().text(), saved);
});

test('Google Fonts: stale-while-revalidate in their own cache; opaque answers are not saved', async () => {
  const w = loadWorker();
  const css = w.request('https://fonts.googleapis.com/css2?family=Inter');
  let r = await w.fire('fetch', { request: css });
  assert.ok(r.handled);
  const fontCache = (await w.caches.keys()).find((n) => n.endsWith('-fonts'));
  assert.ok(fontCache, 'fonts cache');
  assert.equal(w.caches.store.get(fontCache).size, 1);
  w.net.mode = 'down';
  r = await w.fire('fetch', { request: css });
  assert.equal(r.res.status, 200, 'offline: saved stylesheet');
  // Opaque (no-cors) answer: status 0, never saved.
  const w2 = loadWorker();
  w2.ctx.fetch = async () => Response.error();
  const res = await w2.fire('fetch', { request: w2.request('https://fonts.gstatic.com/s/inter/v1/a.woff2') });
  assert.ok(res.handled);
  const fc = (await w2.caches.keys()).find((n) => n.endsWith('-fonts'));
  assert.equal(w2.caches.store.get(fc)?.size || 0, 0);
});

test('SKIP_WAITING and GET_VERSION messages', async () => {
  const w = loadWorker();
  await w.fire('message', { data: { type: 'SKIP_WAITING' } });
  assert.equal(w.ctx.skipped, true);
  let got;
  await w.fire('message', { data: { type: 'GET_VERSION' }, ports: [{ postMessage: (m) => { got = m; } }] });
  assert.equal(got.type, 'VERSION');
  assert.equal(got.files, readPrecache(swSource).length);
});

test('works under a subpath and at a site root', async () => {
  for (const scope of ['https://zemu-seven.vercel.app/', 'https://th-kamran.github.io/zemu/']) {
    const w = loadWorker({ scope });
    await w.fire('install');
    assert.ok(w.net.calls.every((c) => c.url.startsWith(scope)), scope);
    w.net.mode = 'down';
    const r = await w.fire('fetch', { request: w.request('js/pages/create.js') });
    assert.equal(r.res.status, 200, scope);
  }
});
