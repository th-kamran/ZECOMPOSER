// Accessibility and mobile layout audit in headless Chrome.
// Usage: node test/a11y-audit.mjs   (needs: npm i -D puppeteer axe-core)
//   SHOTS=dir   also saves a full-page screenshot of every page at 360 px.
// For every page at 360, 768 and 1280 px wide it checks that nothing makes the
// page wider than the screen or sits off its edge, that buttons and links are
// big enough to tap on a phone, that the player bar never covers the end of
// the page, and that axe-core finds no serious or critical WCAG problems. It
// then tabs through Create and the song dialog (focus always visible, Escape
// closes the menu and the dialog), checks reduced motion, and fails on any
// console error.
import puppeteer from 'puppeteer';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const axeSource = await readFile(require.resolve('axe-core/axe.min.js'), 'utf8');
const shots = process.env.SHOTS || '';
if (shots) await mkdir(shots, { recursive: true });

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

const browser = await puppeteer.launch({ args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 900 });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error' && !/fonts\.g|ERR_|Failed to load resource/.test(m.text())) errors.push(`${page.url().split('#')[1] || '/'}: ${m.text()}`); });
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));

let failed = 0;
const check = (ok, name, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); if (!ok) failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function open(hash) {
  await page.goto(base + '/index.html' + hash);
  await page.waitForSelector('.page > *', { timeout: 15000 });
  await page.evaluate(() => document.fonts?.ready);
  await sleep(450); // the page's entry animation
}

// Seed the library: a sung song and an instrumental one, plus a share link.
await page.goto(base + '/index.html#/');
await page.evaluate(() => localStorage.setItem('zecomposer.settings', JSON.stringify({ engine: 'lite', versions: 1, mp3kbps: 128 })));
await page.reload();
await page.waitForSelector('.hero h1');
const seed = await page.evaluate(async () => {
  const { makeSong } = await import('/js/ui/songs.js');
  const { saveSong } = await import('/js/store/library.js');
  const { shareUrl } = await import('/js/store/share.js');
  const a = makeSong({ title: 'Kathmandu Summer Nights', prompt: 'a happy pop song about Kathmandu summer', genre: 'pop', engine: 'lite', duration: 20 });
  const b = makeSong({ title: 'Quiet Rain', genre: 'lofi', engine: 'lite', instrumental: true, duration: 15 });
  await saveSong(a); await saveSong(b);
  return { id: a.id, share: new URL(await shareUrl(a.spec)).hash };
});

const ROUTES = ['#/', '#/create', '#/lyrics', '#/stems', '#/video', '#/sfx', '#/library', '#/explore', '#/help', '#/help/ai', '#/settings', `#/video/${seed.id}`, seed.share];
const name = (r) => (r === seed.share ? '#/s (share link)' : r.replace(seed.id, ':id'));

// Layout facts measured inside the page.
const measure = () => {
  const W = innerWidth;
  const sel = (el) => {
    const bits = [];
    for (let e = el; e && e !== document.body && bits.length < 3; e = e.parentElement) {
      let s = e.tagName.toLowerCase();
      if (e.id) s += '#' + e.id; else if (e.classList.length) s += '.' + [...e.classList].slice(0, 2).join('.');
      bits.unshift(s);
    }
    const t = (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 30);
    return bits.join(' > ') + (t ? ` "${t}"` : '');
  };
  const visible = (el) => { const cs = getComputedStyle(el); const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && +cs.opacity !== 0; };
  // An element is only "off screen" when no ancestor scrolls or clips it.
  const clipped = (el) => { for (let e = el.parentElement; e && e !== document.body; e = e.parentElement) { const o = getComputedStyle(e); if (o.overflowX !== 'visible' || o.position === 'fixed') return true; } return false; };
  const off = [];
  for (const el of document.querySelectorAll('body *')) {
    if (el.closest('svg') && el.tagName !== 'svg') continue;
    if (!visible(el) || clipped(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.right > W + 1 || r.left < -1) off.push(sel(el) + ` [${Math.round(r.left)}..${Math.round(r.right)}]`);
  }
  // Tap targets: controls, not links inside running text.
  const small = [];
  const ctl = 'button, a[href], input:not([type=hidden]), select, textarea, summary, [role=button], [tabindex="0"]';
  for (const el of document.querySelectorAll(ctl)) {
    if (!visible(el)) continue;
    if (el.closest('.switch') && el.tagName === 'INPUT') continue; // the visible track is the target
    if (el.matches('.sr-only') && el !== document.activeElement) continue; // skip link and hidden file inputs
    if (el.matches('a') && getComputedStyle(el).display === 'inline' && /^(P|LI|DD|TD|SPAN|SMALL|DIV)$/.test(el.parentElement.tagName) && el.parentElement.textContent.trim().length > el.textContent.trim().length + 8) continue;
    const r = el.getBoundingClientRect();
    const target = el.closest('label.switch') || el;
    const tr = target.getBoundingClientRect();
    const hgt = Math.max(r.height, tr.height);
    const min = el.matches('input[type=range]') ? 24 : 40;
    if (hgt < min - 0.5 || (r.width < 40 - 0.5 && !el.matches('input[type=range]'))) small.push(`${sel(el)} ${Math.round(r.width)}x${Math.round(hgt)}`);
  }
  return { overflow: document.scrollingElement.scrollWidth - W, off: off.slice(0, 12), offCount: off.length, small };
};

// scope: a CSS selector to check only part of the page (e.g. an open menu,
// which sits over the controls under it while it is open).
const axeRun = async (scope = null) => {
  await page.evaluate(axeSource);
  return page.evaluate(async (scope) => {
    const r = await window.axe.run(scope ? { include: [[scope]] } : document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] }, resultTypes: ['violations'] });
    return r.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.slice(0, 4).map((n) => n.target.join(' ')), count: v.nodes.length }));
  }, scope);
};

const axeSeen = new Map();
for (const width of [360, 768, 1280]) {
  await page.setViewport({ width, height: width < 700 ? 780 : 900, isMobile: width < 700, hasTouch: width < 700 });
  for (const r of ROUTES) {
    await open(r);
    const m = await page.evaluate(measure);
    check(m.overflow <= 0, `${name(r)} @${width}: no sideways scrolling`, m.overflow > 0 ? `${m.overflow}px too wide` : '');
    check(m.offCount === 0, `${name(r)} @${width}: nothing off the screen edge`, m.off.join(' | '));
    if (width === 360) check(m.small.length === 0, `${name(r)} @${width}: tap targets ≥ 40px`, m.small.slice(0, 10).join(' | ') + (m.small.length > 10 ? ` (+${m.small.length - 10})` : ''));
    if (width === 360 && shots) await page.screenshot({ path: join(shots, `${name(r).replace(/[^a-z0-9]+/gi, '_').replace(/^_|_$/g, '') || 'home'}-360.png`), fullPage: true });
    const v = await axeRun();
    for (const x of v) {
      const key = `${x.id} ${name(r)}`;
      if (!axeSeen.has(key)) axeSeen.set(key, { ...x, where: `${name(r)} @${width}` });
    }
  }
}
const serious = [...axeSeen.values()].filter((x) => x.impact === 'serious' || x.impact === 'critical');
for (const x of axeSeen.values()) console.log(`  axe ${x.impact}: ${x.id} (${x.count}) ${x.where} — ${x.help} — ${x.nodes.join(', ')}`);
check(serious.length === 0, 'axe: no serious or critical violations', serious.map((x) => `${x.id} ${x.where}`).join(' | '));

// Player bar: with a song loaded, the end of every page stays above it.
for (const width of [360, 1280]) {
  await page.setViewport({ width, height: width < 700 ? 780 : 900, isMobile: width < 700, hasTouch: width < 700 });
  await open('#/library');
  await page.click('.song .play-over');
  await page.waitForSelector('.player button[aria-label="Pause"]', { timeout: 120000 });
  await page.evaluate(async () => (await import('/js/ui/player.js')).pause());
  for (const r of ['#/library', '#/help', '#/settings']) {
    await page.evaluate((r) => { location.hash = r; }, r);
    await page.waitForSelector('.page > *');
    await sleep(500);
    const gap = await page.evaluate(() => {
      window.scrollTo(0, document.scrollingElement.scrollHeight);
      const last = document.querySelector('.footer').getBoundingClientRect();
      return Math.round(document.querySelector('.player').getBoundingClientRect().top - last.bottom);
    });
    check(gap >= 0, `${r} @${width}: player bar leaves the page end visible`, `${gap}px`);
  }
  if (width === 360 && shots) await page.screenshot({ path: join(shots, 'player-360.png') });
  const pm = await page.evaluate(measure);
  check(pm.overflow <= 0 && pm.offCount === 0, `player @${width}: fits the screen`, pm.off.join(' | '));
  if (width === 360) check(pm.small.length === 0, 'player @360: tap targets ≥ 40px', pm.small.join(' | '));
  const pv = (await axeRun()).filter((x) => x.impact === 'serious' || x.impact === 'critical');
  check(pv.length === 0, `axe with player @${width}`, pv.map((x) => `${x.id}: ${x.nodes.join(', ')}`).join(' | '));
}

// Keyboard: tab through Create. Every stop shows a focus ring.
await page.setViewport({ width: 1280, height: 900 });
await open('#/create');
await page.evaluate(() => { document.activeElement?.blur(); window.scrollTo(0, 0); });
const noRing = [];
const stops = [];
for (let i = 0; i < 60; i++) {
  await page.keyboard.press('Tab');
  const f = await page.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return null;
    const cs = getComputedStyle(el);
    const ring = (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0) || cs.boxShadow !== 'none';
    // A visually hidden control shows focus on its neighbour (switch track).
    const track = el.matches('.switch input') && getComputedStyle(el.nextElementSibling).outlineStyle !== 'none';
    const label = (el.getAttribute('aria-label') || el.textContent || el.placeholder || el.name || '').trim().slice(0, 24);
    return { id: `${el.tagName.toLowerCase()} "${label}"`, ring: ring || track, inPlayer: !!el.closest('.player') };
  });
  if (!f) continue;
  stops.push(f.id);
  if (!f.ring) noRing.push(f.id);
  if (f.id.startsWith('button "Create')) break;
}
check(stops.some((s) => s.startsWith('button "Create')), 'Tab reaches the Create button', `${stops.length} stops`);
check(noRing.length === 0, 'focus is visible at every Tab stop on Create', [...new Set(noRing)].join(' | '));

// Song dialog: opens from the keyboard, traps focus, Escape closes a menu
// first, then the dialog, and focus goes back to the song title.
await open('#/library');
await page.focus('.song .title');
await page.keyboard.press('Enter');
await page.waitForSelector('.modal .strip', { timeout: 120000 });
await sleep(400); // let the dialog's fade-in finish before measuring contrast
const seriousOnly = (v) => v.filter((x) => x.impact === 'serious' || x.impact === 'critical').map((x) => `${x.id}: ${x.nodes.join(', ')}`);
const dv = seriousOnly(await axeRun());
check(dv.length === 0, 'axe in the song dialog', dv.join(' | '));
await page.focus('.modal .close');
const inDialog = async () => page.evaluate(() => !!document.activeElement.closest('.modal'));
let trapped = true;
for (let i = 0; i < 25; i++) { await page.keyboard.press('Tab'); if (!(await inDialog())) trapped = false; }
for (let i = 0; i < 5; i++) { await page.keyboard.down('Shift'); await page.keyboard.press('Tab'); await page.keyboard.up('Shift'); if (!(await inDialog())) trapped = false; }
check(trapped, 'song dialog keeps focus inside');
const dialogRing = await page.evaluate(() => { const cs = getComputedStyle(document.activeElement); return cs.outlineStyle !== 'none' || cs.boxShadow !== 'none'; });
check(dialogRing, 'focus is visible in the song dialog');
await page.evaluate(() => [...document.querySelectorAll('.modal .btn')].find((b) => b.textContent.includes('Download')).focus());
await page.keyboard.press('Enter');
await page.waitForSelector('.menu');
await sleep(300); // the menu fades in
const mv = seriousOnly(await axeRun('.menu'));
check(mv.length === 0, 'axe with a menu open', mv.join(' | '));
await page.keyboard.press('ArrowDown');
await page.keyboard.press('Escape');
check(await page.evaluate(() => !document.querySelector('.menu') && !!document.querySelector('.modal') && document.activeElement.textContent.includes('Download')), 'Escape closes the menu, keeps the dialog, focus back on its button');
await page.keyboard.press('Escape');
await sleep(100);
check(await page.evaluate(() => !document.querySelector('.modal') && document.activeElement.classList.contains('title')), 'Escape closes the dialog and focus returns to the song');

// The song dialog and a menu on a phone.
await page.setViewport({ width: 360, height: 780, isMobile: true, hasTouch: true });
await open('#/library');
await page.click('.song .title');
await page.waitForSelector('.modal .strip', { timeout: 120000 });
await sleep(300);
const dm = await page.evaluate(() => {
  const m = document.querySelector('.modal');
  const small = [...m.querySelectorAll('button, input, [role=button]')].filter((e) => e.offsetParent && !e.closest('.switch'))
    .map((e) => [e, e.getBoundingClientRect()]).filter(([e, r]) => r.height < (e.type === 'range' ? 24 : 39.5) || (e.type !== 'range' && r.width < 39.5)).map(([e, r]) => `${e.className || e.type} ${Math.round(r.width)}x${Math.round(r.height)}`);
  return { wide: m.scrollWidth - m.clientWidth, small };
});
check(dm.wide <= 0, 'song dialog fits a 360px screen', `${dm.wide}px`);
check(dm.small.length === 0, 'song dialog tap targets ≥ 40px', dm.small.join(' | '));
if (shots) await page.screenshot({ path: join(shots, 'dialog-360.png') });
await page.click('.modal .btn:nth-child(2)');
await page.waitForSelector('.menu');
const menuFits = await page.evaluate(() => { const r = document.querySelector('.menu').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; });
check(menuFits, 'download menu fits a 360px screen');
if (shots) await page.screenshot({ path: join(shots, 'menu-360.png') });
await page.keyboard.press('Escape');
await page.keyboard.press('Escape');
await page.setViewport({ width: 1280, height: 900 });

// Reduced motion: no entry animations or transitions.
await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
await open('#/');
const moving = await page.evaluate(() => [...document.querySelectorAll('.page, .btn, .song, .card')].filter((e) => { const cs = getComputedStyle(e); return (cs.animationName !== 'none' && parseFloat(cs.animationDuration) > 0) || parseFloat(cs.transitionDuration) > 0; }).length);
check(moving === 0, 'prefers-reduced-motion turns off animations', String(moving));
await page.emulateMediaFeatures([]);

check(errors.length === 0, 'no console errors', errors.slice(0, 5).join(' | '));
await browser.close();
server.close();
console.log(failed ? `${failed} FAILED` : 'ALL PASSED');
process.exit(failed ? 1 : 0);
