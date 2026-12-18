// Offline end-to-end test in headless Chrome.
// Usage: node test/offline.mjs   (needs: npm i -D puppeteer)
// Serves the repository on http://localhost so the service worker registers,
// waits until the offline copy is saved, then takes the network away (the
// server drops every connection and the page goes offline) and checks that the
// app opens, every page renders, a song can be created, played and exported as
// MP3, and a new tab opens too. Then it checks a hanging network, the
// "A new version is ready" toast and its Reload, and that the old cache is
// deleted. Fails on any console error.
import puppeteer from 'puppeteer';
import { createServer } from 'node:http';
import { readFile, mkdir, readdir, rm, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const root = fileURLToPath(new URL('..', import.meta.url));
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain' };
const net = { mode: 'up', swVersion: null, hits: 0 };
const hanging = new Set();
const server = createServer(async (req, res) => {
  net.hits++;
  if (net.mode === 'down') { req.socket.destroy(); return; }
  if (net.mode === 'hang') { hanging.add(res); return; }
  try {
    // /zemu/... serves the same files, like GitHub Pages does.
    const path = decodeURIComponent(req.url.split('?')[0]).replace(/^\/zemu(?=\/)/, '').replace(/\/$/, '/index.html');
    const p = normalize(join(root, path));
    if (!p.startsWith(root)) throw new Error('bad path');
    let body = await readFile(p);
    // A "new deploy": the same worker with another VERSION.
    if (path === '/sw.js' && net.swVersion) body = Buffer.from(body.toString().replace(/const VERSION = '[^']+'/, `const VERSION = '${net.swVersion}'`));
    res.writeHead(200, { 'content-type': types[extname(p)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(body);
  } catch { res.writeHead(404); res.end('not found'); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://localhost:${server.address().port}`;
const dl = join(tmpdir(), 'zc-offline-dl');
await rm(dl, { recursive: true, force: true });
await mkdir(dl, { recursive: true });

const browser = await puppeteer.launch({ args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
const errors = [];
async function newPage() {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  const cdp = await page.createCDPSession();
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dl });
  page.on('console', (m) => { if (m.type() === 'error' && !/fonts\.g|ERR_|Failed to load resource/.test(m.text())) errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  return page;
}
const page = await newPage();

let failed = 0;
const check = (ok, name, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); if (!ok) failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function clickText(pg, sel, text) {
  const ok = await pg.evaluate((sel, text) => {
    const el = [...document.querySelectorAll(sel)].find((e) => e.textContent.trim().includes(text) && e.offsetParent !== null);
    if (el) el.click();
    return !!el;
  }, sel, text);
  if (!ok) throw new Error(`no ${sel} with "${text}"`);
}
async function waitFile(re, ms = 90000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const f = (await readdir(dl)).find((n) => re.test(n) && !n.endsWith('.crdownload'));
    if (f) { await sleep(300); return { name: f, size: (await stat(join(dl, f))).size }; }
    await sleep(300);
  }
  return null;
}
const shellCaches = (pg) => pg.evaluate(async () => {
  const out = {};
  for (const k of await caches.keys()) if (k.includes('-shell-')) out[k] = (await (await caches.open(k)).keys()).length;
  return out;
});
const swVersion = (pg) => pg.evaluate(() => new Promise((resolve) => {
  const w = navigator.serviceWorker.controller;
  if (!w) { resolve(null); return; }
  const ch = new MessageChannel();
  ch.port1.onmessage = (e) => resolve(e.data);
  w.postMessage({ type: 'GET_VERSION' }, [ch.port2]);
  setTimeout(() => resolve(null), 2000);
}));
async function goOffline(pg) { net.mode = 'down'; await pg.setOfflineMode(true); }
async function goOnline(pg) { net.mode = 'up'; await pg.setOfflineMode(false); }

try {
  // ---- first visit, online: the worker installs and takes over ----
  await page.goto(base + '/#/');
  await page.evaluate(() => localStorage.setItem('zecomposer.settings', JSON.stringify({ engine: 'lite', versions: 1, mp3kbps: 128 })));
  await page.waitForFunction(() => !!navigator.serviceWorker?.controller, { timeout: 30000 });
  check(true, 'service worker controls the page');
  const v1 = await swVersion(page);
  const firstCaches = await shellCaches(page);
  const firstCache = Object.keys(firstCaches)[0];
  check(!!v1 && Object.keys(firstCaches).length === 1 && firstCaches[firstCache] === v1.files + 1, 'every app file saved for offline use', `${JSON.stringify(firstCaches)} files=${v1?.files}`);
  const scope = await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).scope);
  check(scope === base + '/', 'worker scope is the app folder', scope);
  await page.goto(base + '/#/settings');
  await page.waitForFunction(() => /Ready to work offline/.test(document.querySelector('#set-offline-h')?.closest('section')?.textContent || ''), { timeout: 15000 });
  check(true, 'Settings says the studio works offline');
  check(await page.$eval('.net-pill', (e) => e.hidden), 'no offline pill while online');

  // ---- offline: reload, every page, create, play, export ----
  const pillShown = () => { const p = document.querySelector('.net-pill'); return !!p && !p.hidden && p.textContent.includes('Offline'); };
  await goOffline(page);
  await page.waitForFunction(pillShown, { timeout: 5000 });
  check(true, 'offline pill shows when the connection drops');
  await page.reload();
  await page.waitForSelector('.page > *', { timeout: 15000 });
  check(true, 'app opens offline (reload)');
  await page.goto(base + '/#/');
  await page.waitForSelector('.hero h1', { timeout: 15000 });
  check(true, 'home renders offline');
  await page.type('.prompt-box input', 'A calm lofi song about rain in Pokhara');
  await clickText(page, '.prompt-box button', 'Create');
  await page.waitForSelector('.studio', { timeout: 15000 });
  check(true, '#/create renders offline');
  await clickText(page, 'button.create-btn', 'Create');
  await page.waitForFunction(() => document.querySelectorAll('.song').length >= 1, { timeout: 20000 });
  await page.waitForFunction(() => !document.querySelector('.song.pending') && !document.querySelector('.create-btn[disabled]'), { timeout: 180000 });
  check(!!(await page.$eval('.song .title', (e) => e.textContent)), 'song created offline');
  await page.waitForFunction(() => document.querySelector('.player .line-now') !== null, { timeout: 20000 });
  await sleep(1500);
  const t = await page.$eval('.player .seek span', (e) => e.textContent);
  check(t !== '0:00', 'song plays offline', t);
  await page.click('.song .actions button[aria-label="Download"]');
  await page.waitForSelector('.menu');
  await clickText(page, '.menu button', 'MP3');
  const mp3 = await waitFile(/\.mp3$/);
  check(!!mp3 && mp3.size > 1000, 'MP3 export works offline (lazy encoder from the offline copy)', mp3 ? `${mp3.size} bytes` : 'missing');
  await page.evaluate(async () => (await import('./js/ui/player.js')).stop());
  for (const p of ['lyrics', 'stems', 'video', 'sfx', 'library', 'explore', 'help', 'help/offline', 'settings']) {
    await page.goto(base + '/#/' + p);
    await page.waitForSelector('.page > *', { timeout: 15000 });
    const broken = await page.evaluate(() => /Something went wrong/.test(document.querySelector('.page').textContent));
    check(!broken, `page ${p} renders offline`);
  }
  if (!(await page.evaluate(() => navigator.onLine))) check(await page.evaluate(() => /offline right now/.test(document.querySelector('#set-offline-h').closest('section').textContent)), 'Settings says you are offline');
  const page2 = await newPage();
  await page2.setOfflineMode(true);
  await page2.goto(base + '/#/library');
  await page2.waitForSelector('.song', { timeout: 15000 });
  check(true, 'a new tab opens offline and shows the library');
  // Chrome's offline emulation does not always reach navigator.onLine in a
  // page loaded while offline, so this only checks when it does.
  if (!(await page2.evaluate(() => navigator.onLine))) check(await page2.evaluate(pillShown), 'offline pill shows on a page opened offline');
  await page2.close();

  // ---- a network that hangs: the saved copy answers after a short wait ----
  await page.setOfflineMode(false);
  net.mode = 'hang';
  const t0 = Date.now();
  // A query string makes this a real page load, not a hash change.
  await page.goto(base + '/?slow=1#/create', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForSelector('.studio', { timeout: 30000 });
  const took = Date.now() - t0;
  check(took >= 2500 && took < 12000, 'app opens on a hanging network after the timeout', `${took} ms`);
  for (const r of hanging) r.socket?.destroy();
  hanging.clear();

  // ---- a new deploy: toast, Reload, old cache deleted ----
  await goOnline(page);
  await page.goto(base + '/#/');
  await page.waitForSelector('.hero h1');
  net.swVersion = 'offline-test-next';
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
  await page.waitForFunction(() => [...document.querySelectorAll('.toast.update')].some((t) => t.textContent.includes('A new version is ready')), { timeout: 30000 });
  check(true, '"A new version is ready" toast shows');
  check(await page.evaluate(() => !!document.querySelector('.toast.update button.btn-accent')), 'toast has a Reload button');
  const nav = page.waitForNavigation({ timeout: 15000 });
  await clickText(page, '.toast.update button', 'Reload');
  await nav;
  await page.waitForSelector('.hero h1');
  await page.waitForFunction(() => !!navigator.serviceWorker.controller, { timeout: 10000 });
  const v2 = await swVersion(page);
  check(v2?.version === 'offline-test-next', 'Reload switches to the new version', JSON.stringify(v2));
  const after = await shellCaches(page);
  check(!after[firstCache] && Object.keys(after).length === 1, 'old offline copy deleted', JSON.stringify(after));

  // ---- and the new version works offline too ----
  await goOffline(page);
  await page.goto(base + '/#/explore');
  await page.reload();
  await page.waitForSelector('.page > *', { timeout: 15000 });
  check(true, 'new version opens offline');
  await goOnline(page);

  // ---- the same app under a subpath (GitHub Pages: /zemu/) ----
  const ctx = await browser.createBrowserContext();
  const sub = await ctx.newPage();
  sub.on('console', (m) => { if (m.type() === 'error' && !/fonts\.g|ERR_|Failed to load resource/.test(m.text())) errors.push('/zemu/: ' + m.text()); });
  sub.on('pageerror', (e) => errors.push('/zemu/ pageerror: ' + e.message));
  await sub.goto(base + '/zemu/#/');
  await sub.waitForFunction(() => !!navigator.serviceWorker?.controller, { timeout: 30000 });
  const subScope = await sub.evaluate(async () => (await navigator.serviceWorker.getRegistration()).scope);
  check(subScope === base + '/zemu/', 'under /zemu/ the worker scope is /zemu/', subScope);
  net.mode = 'down';
  await sub.setOfflineMode(true);
  await sub.reload();
  await sub.waitForSelector('.hero h1', { timeout: 15000 });
  await sub.goto(base + '/zemu/#/create');
  await sub.waitForSelector('.studio', { timeout: 15000 });
  check(true, 'under /zemu/ the app opens offline');
  net.mode = 'up';
  await ctx.close();
} catch (e) {
  check(false, 'offline test ran to the end', e.stack || e.message);
}

check(errors.length === 0, 'no console errors', errors.slice(0, 5).join(' | '));
await browser.close();
for (const r of hanging) r.socket?.destroy();
server.closeAllConnections?.();
server.close();
console.log(failed ? `${failed} FAILED` : 'ALL PASSED');
process.exit(failed ? 1 : 0);
