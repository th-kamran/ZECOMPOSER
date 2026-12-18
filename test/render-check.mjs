// Renders songs in headless Chrome and checks the audio is real.
// Usage: node test/render-check.mjs  (needs: npm i -D puppeteer)
import puppeteer from 'puppeteer';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };
const server = createServer(async (req, res) => {
  try {
    const p = normalize(join(root, decodeURIComponent(req.url.split('?')[0]).replace(/\/$/, '/index.html')));
    if (!p.startsWith(root)) throw new Error('bad path');
    const body = await readFile(p);
    res.writeHead(200, { 'content-type': types[extname(p)] || 'application/octet-stream' });
    res.end(body);
  } catch { res.writeHead(404); res.end('not found'); }
}).listen(0);
const port = server.address().port;
const cases = JSON.parse(process.argv[2] || '[{"genre":"pop","instrumental":false,"engine":"lite","seed":7,"topic":"Kathmandu summer"},{"genre":"trap","instrumental":true,"engine":"lite","seed":3},{"genre":"folk","instrumental":false,"engine":"lite","seed":11,"topic":"Himalayan morning"},{"genre":"jazz","instrumental":true,"engine":"lite","seed":5}]');
const browser = await puppeteer.launch({ args: ['--no-sandbox'] });
const page = await browser.newPage();
page.on('console', (m) => console.log('[page]', m.text()));
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.goto(`http://localhost:${port}/test/blank.html`);
let failed = 0;
for (const c of cases) {
  const r = await page.evaluate(async (c) => {
    const { compose } = await import('/js/core/composer.js');
    const { renderScore } = await import('/js/audio/render.js');
    const t0 = performance.now();
    const score = compose(c);
    const out = await renderScore(score);
    const rms = (ch) => { let s = 0; for (let i = 0; i < ch.length; i += 7) s += ch[i] * ch[i]; return Math.sqrt(s / (ch.length / 7)); };
    let nan = false, peak = 0;
    for (const ch of out.mix) for (let i = 0; i < ch.length; i++) { const v = ch[i]; if (!Number.isFinite(v)) { nan = true; break; } if (Math.abs(v) > peak) peak = Math.abs(v); }
    const stems = Object.fromEntries(Object.entries(out.stems).map(([k, v]) => [k, +rms(v[0]).toFixed(4)]));
    return { genre: c.genre, secs: +out.duration.toFixed(1), ms: Math.round(performance.now() - t0), mixRms: +rms(out.mix[0]).toFixed(4), peak: +peak.toFixed(3), nan, stems, bpm: score.bpm, notes: score.tracks.reduce((a, t) => a + t.notes.length, 0) };
  }, c);
  const ok = !r.nan && r.mixRms > 0.02 && r.peak <= 1 && (c.instrumental || r.stems.vocals > 0.005);
  if (!ok) failed++;
  console.log(ok ? 'PASS' : 'FAIL', JSON.stringify(r));
}
await browser.close();
server.close();
process.exit(failed ? 1 : 0);
