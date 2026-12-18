// End-to-end smoke test of the studio in headless Chrome.
// Usage: node test/ui-smoke.mjs   (needs: npm i -D puppeteer)
// Covers: home, Create (simple + custom), playback, song dialog + stem mixer,
// every download format, extend, remix, share link (no render before Play),
// switching songs mid-render, library, all pages load, and that no
// console/page errors or CSP violations happen.
import puppeteer from 'puppeteer';
import { createServer } from 'node:http';
import { readFile, mkdir, readdir, rm, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const root = fileURLToPath(new URL('..', import.meta.url));
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain' };
const server = createServer(async (req, res) => {
  try {
    const p = normalize(join(root, decodeURIComponent(req.url.split('?')[0]).replace(/\/$/, '/index.html')));
    if (!p.startsWith(root)) throw new Error('bad path');
    const body = await readFile(p);
    res.writeHead(200, { 'content-type': types[extname(p)] || 'application/octet-stream' });
    res.end(body);
  } catch { res.writeHead(404); res.end('not found'); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const dl = join(tmpdir(), 'zc-smoke-dl');
await rm(dl, { recursive: true, force: true });
await mkdir(dl, { recursive: true });

const browser = await puppeteer.launch({ args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 900 });
const cdp = await page.createCDPSession();
await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dl });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error' && !/fonts\.g|ERR_|Failed to load resource/.test(m.text())) errors.push(m.text()); });
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
// Count song renders (each one is an OfflineAudioContext).
await page.evaluateOnNewDocument(() => {
  const Base = window.OfflineAudioContext;
  window.__renders = 0;
  window.OfflineAudioContext = class extends Base { constructor(...a) { super(...a); window.__renders++; } };
});

let failed = 0;
const check = (ok, name, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); if (!ok) failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFile(re, ms = 90000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const f = (await readdir(dl)).find((n) => re.test(n) && !n.endsWith('.crdownload'));
    if (f) { await sleep(300); return { name: f, size: (await stat(join(dl, f))).size }; }
    await sleep(300);
  }
  return null;
}
async function clickText(sel, text) {
  const ok = await page.evaluate((sel, text) => {
    const el = [...document.querySelectorAll(sel)].find((e) => e.textContent.trim().includes(text) && e.offsetParent !== null);
    if (el) el.click();
    return !!el;
  }, sel, text);
  if (!ok) throw new Error(`no ${sel} with "${text}"`);
}

// Fast settings for the test
await page.goto(base + '/index.html#/');
await page.evaluate(() => localStorage.setItem('zecomposer.settings', JSON.stringify({ engine: 'lite', versions: 1, mp3kbps: 128 })));
await page.reload();
await page.waitForSelector('.hero h1');
check(true, 'home renders');

// Home prompt -> create (simple)
await page.type('.prompt-box input', 'A happy pop song about Kathmandu summer, female vocals');
await clickText('.prompt-box button', 'Create');
await page.waitForSelector('.studio');
check(await page.$eval('textarea', (t) => t.value.includes('Kathmandu')), 'prompt carried to Create');
await clickText('button.create-btn', 'Create');
await page.waitForFunction(() => document.querySelectorAll('.song').length >= 1, { timeout: 20000 });
await page.waitForFunction(() => !document.querySelector('.song.pending') && !document.querySelector('.create-btn[disabled]'), { timeout: 180000 });
const title = await page.$eval('.song .title', (e) => e.textContent);
check(!!title, 'song created', title);
await page.waitForFunction(() => document.querySelector('.player .line-now') !== null, { timeout: 20000 });
await sleep(1500);
const t1 = await page.$eval('.player .seek span', (e) => e.textContent);
check(t1 !== '0:00', 'player is playing', t1);

// Song dialog + stem mixer
await page.click('.song .title');
await page.waitForSelector('.modal .strip', { timeout: 120000 });
const strips = await page.$$eval('.modal .strip', (s) => s.length);
check(strips >= 4, 'stem mixer shows stems', String(strips));
const lines = await page.$$eval('.modal .lyrics-view .line', (s) => s.length);
check(lines > 3, 'timed lyrics shown', String(lines));
await page.click('.modal .strip .toggle.m');
await page.keyboard.press('Escape');
await page.waitForFunction(() => !document.querySelector('.modal'));

// Downloads
const formats = [['MP3', /\.mp3$/], ['WAV (lossless)', /[^s]\.wav$/], ['Stems', /stems\.zip$/], ['Vocals only', /vocals\.wav$/], ['Instrumental (no', /instrumental\.wav$/], ['MIDI', /\.mid$/], ['Cover art', /cover\.png$/], ['Lyrics (TXT)', /lyrics\.txt$/], ['Certificate', /certificate\.pdf$/]];
for (const [label, re] of formats) {
  await page.click('.song .actions button[aria-label="Download"]');
  await page.waitForSelector('.menu');
  await clickText('.menu button', label);
  const f = await waitFile(re);
  check(!!f && f.size > 100, `download ${label}`, f ? `${f.name} ${f.size} bytes` : 'missing');
}

// Extend + remix + share
await page.click('.song .actions button[aria-label="More actions"]');
await clickText('.menu button', 'Extend');
await page.waitForFunction(() => document.querySelectorAll('.song').length >= 2 && !document.querySelector('.song.pending'), { timeout: 180000 });
check(await page.$eval('.song .tags', (t) => t.textContent.includes('Extended')), 'extend made a new song');
await page.click('.song .actions button[aria-label="More actions"]');
await clickText('.menu button', 'Remix');
await page.waitForFunction(() => document.querySelectorAll('.song').length >= 3 && !document.querySelector('.song.pending'), { timeout: 180000 });
check(true, 'remix made a new song');
const shareLink = await page.evaluate(async () => {
  const { shareUrl } = await import('/js/store/share.js');
  const { listSongs } = await import('/js/store/library.js');
  return shareUrl((await listSongs())[0].spec);
});
check(shareLink.includes('#/s/1'), 'share link encoded', `${shareLink.length} chars`);
await page.goto(shareLink);
await page.waitForSelector('.song');
check(await page.$eval('.page-head h2', (e) => e.textContent.includes('song')), 'share link opens');
// A shared song can be ten minutes long: nothing renders until Play.
await page.reload();
await page.waitForSelector('.song');
await sleep(1500);
const before = await page.evaluate(() => ({ renders: window.__renders, pending: !!document.querySelector('.song.pending') }));
check(before.renders === 0 && !before.pending, 'share link waits for Play to render', JSON.stringify(before));
await clickText('.page .btn', 'Play');
await page.waitForSelector('.player button[aria-label="Pause"]', { timeout: 180000 });
check(await page.evaluate(() => window.__renders === 1), 'shared song plays after Play');
await page.goto(base + '/index.html#/s/1@@@bad');
await page.waitForSelector('.empty h3');
check(await page.$eval('.empty h3', (e) => /could not be opened/.test(e.textContent)), 'damaged share link handled');

// Custom mode with own lyrics incl. markup that must stay text
await page.goto(base + '/index.html#/create');
await page.waitForSelector('.studio');
await clickText('.seg button', 'Custom');
await page.type('input[maxlength="120"]', '<img src=x onerror=alert(1)>');
await page.type('textarea[aria-label="Lyrics"]', '[Verse]\nमेरो गीत यहाँ छ\n<script>alert(1)</script> walking down the road\n[Chorus]\nSing it loud tonight');
await clickText('button.create-btn', 'Create');
await page.waitForFunction(() => !document.querySelector('.song.pending') && !document.querySelector('.create-btn[disabled]'), { timeout: 180000 });
const injected = await page.evaluate(() => !!document.querySelector('.song img, .song script'));
check(!injected, 'titles and lyrics stay plain text');

// Playing song A, then quickly song B, gives up on A's render.
const [idA, idB] = await page.evaluate(async () => {
  const { makeSong } = await import('/js/ui/songs.js');
  const { saveSong } = await import('/js/store/library.js');
  const a = makeSong({ title: 'Switch A', genre: 'rock', engine: 'lite', instrumental: true });
  const b = makeSong({ title: 'Switch B', genre: 'jazz', engine: 'lite', instrumental: true });
  await saveSong(a); await saveSong(b);
  return [a.id, b.id];
});
await page.evaluate(async () => (await import('/js/ui/player.js')).stop());
await page.goto(base + '/index.html#/library');
await page.waitForSelector(`.song[data-id="${idA}"] .play-over`);
await page.click(`.song[data-id="${idA}"] .play-over`);
await sleep(150);
await page.click(`.song[data-id="${idB}"] .play-over`);
await page.waitForSelector('.player button[aria-label="Pause"]', { timeout: 180000 });
const sw = await page.evaluate(async (idA, idB) => {
  const songs = await import('/js/ui/songs.js');
  const player = await import('/js/ui/player.js');
  return { playsB: player.state().song?.id === idB, aRendered: !!songs.cached(idA), errorToasts: document.querySelectorAll('.toast.error').length };
}, idA, idB);
check(sw.playsB && !sw.aRendered && sw.errorToasts === 0, 'switching songs cancels the first render', JSON.stringify(sw));
await page.evaluate(async () => (await import('/js/ui/player.js')).stop());

// Every page loads without errors
for (const p of ['lyrics', 'stems', 'video', 'sfx', 'library', 'explore', 'help', 'help/ai', 'settings', 'nope']) {
  await page.goto(base + '/index.html#/' + p);
  await page.waitForSelector('.page > *', { timeout: 15000 });
  check(true, `page ${p} renders`);
}
const libCount = await page.evaluate(async () => (await (await import('/js/store/library.js')).listSongs()).length);
check(libCount >= 4, 'library holds the songs', String(libCount));

check(errors.length === 0, 'no console errors', errors.slice(0, 5).join(' | '));
await browser.close();
server.close();
console.log(failed ? `${failed} FAILED` : 'ALL PASSED');
process.exit(failed ? 1 : 0);
