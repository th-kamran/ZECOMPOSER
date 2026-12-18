// Sound effects: describe a sound (or pick a type) and get three variations,
// synthesized in the browser (js/audio/sfx.js). With the optional local AI
// server, AudioLDM 2 can make one more from the same words.

import { h, icon, iconBtn, mount, chip, switchEl, toast, downloadBlob, safeFileName, popupMenu } from '../ui/dom.js';
import * as player from '../ui/player.js';
import { getSettings } from '../store/settings.js';
import { LocalAI } from '../ai/local.js';
import { SFX_TYPES, matchSfx, renderSfx } from '../audio/sfx.js';
import { encodeWav } from '../export/wav.js';
import { encodeMp3 } from '../export/mp3.js';
import { randomSeed } from '../core/rng.js';

export const title = 'Sound effects';

const MAX_PROMPT = 300;
const MAX_RESULTS = 12;
const MIN_DUR = 0.5, MAX_DUR = 20;
const TYPE_NAME = Object.fromEntries(SFX_TYPES.map((t) => [t.id, t.name]));
const IDEAS = ['Retro laser blast', 'Deep distant explosion', 'Heavy rain on a window', 'Coin pickup, 8-bit', 'Magic sparkle', 'Footsteps on gravel'];

// Kept between visits (this session only).
const form = { prompt: '', type: null, duration: 3, useAi: false };
const results = []; // newest first: { id, name, type, prompt, duration, sampleRate, channels, seed, ai, blob }
let counter = 0;

const groupLabel = (text, id) => h('div', { id, style: { fontWeight: 600, fontSize: '13px', color: '#c7d2f5', marginBottom: '8px' } }, text);
const cleanText = (s, max) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, max);

export function render(root) {
  const settings = getSettings();
  let alive = true;
  let busy = false;
  let aiCtrl = null;
  let aiOk = false;
  const preview = makePreview();
  const unsubPlayer = player.onPlayer((st) => { if (st.playing && preview.active()) preview.stop(); });

  // ---- panel ----
  const promptIn = h('input', { class: 'input', type: 'text', maxlength: MAX_PROMPT, placeholder: 'e.g. a deep distant explosion with echo', value: form.prompt, autocomplete: 'off' });
  const count = h('div', { class: 'counter', 'aria-hidden': 'true' });
  const match = h('div', { class: 'hint', 'aria-live': 'polite' });
  const updatePrompt = () => {
    count.textContent = `${form.prompt.length}/${MAX_PROMPT}`;
    const id = currentType();
    match.textContent = id ? `Sounds like: ${TYPE_NAME[id]}${form.type ? ' (chosen)' : ''}` : 'Describe a sound or pick a type below.';
  };
  promptIn.addEventListener('input', () => { form.prompt = cleanText(promptIn.value, MAX_PROMPT); updatePrompt(); });
  promptIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') generate(); });
  const currentType = () => (form.type && TYPE_NAME[form.type] ? form.type : form.prompt.trim() ? matchSfx(form.prompt) : null);

  const ideaChips = h('div', { class: 'chips', role: 'group', 'aria-label': 'Ideas' },
    IDEAS.map((idea) => chip(idea, false, () => { promptIn.value = form.prompt = idea; form.type = null; drawTypes(); updatePrompt(); promptIn.focus(); })));
  const typeChips = h('div', { class: 'chips', role: 'group', 'aria-labelledby': 'sfx-types' });
  const drawTypes = () => mount(typeChips, SFX_TYPES.map((t) => chip(t.name, form.type === t.id, () => {
    if (form.type === t.id) form.type = null;
    else {
      form.type = t.id;
      // Keep the user's words when they already describe this type.
      if (!form.prompt.trim() || matchSfx(form.prompt) !== t.id) { form.prompt = t.name.split(' / ')[0].toLowerCase(); promptIn.value = form.prompt; }
    }
    drawTypes(); updatePrompt();
    typeChips.querySelectorAll('.chip')[SFX_TYPES.indexOf(t)]?.focus();
  })));
  drawTypes();

  form.duration = clampDur(form.duration);
  const durOut = h('output', {}, fmtDur(form.duration));
  const durIn = h('input', { type: 'range', min: String(MIN_DUR), max: String(MAX_DUR), step: '0.5', value: String(form.duration), 'aria-label': 'Duration in seconds', onInput: (e) => { form.duration = clampDur(+e.target.value); durOut.textContent = fmtDur(form.duration); durIn.setAttribute('aria-valuetext', `${form.duration} seconds`); } });
  durIn.setAttribute('aria-valuetext', `${form.duration} seconds`);

  const aiRow = h('div');
  const drawAi = () => {
    if (!aiOk) { aiRow.replaceChildren(); form.useAi = false; setBtn(busy); return; }
    mount(aiRow, switchEl('Use local AI (AudioLDM2)', form.useAi, (v) => { form.useAi = v; setBtn(busy); }),
      h('div', { class: 'hint' }, 'Makes one sound on your local AI server. AudioLDM 2 weights are CC BY-NC-SA 4.0: not for commercial use.'));
  };

  const genBtn = h('button', { class: 'btn btn-accent create-btn', type: 'button', onClick: () => generate() });
  function setBtn(b) {
    genBtn.disabled = b;
    const ai = form.useAi && aiOk;
    mount(genBtn, icon('bolt'), b ? 'Making sounds…' : ai ? 'Generate with local AI' : 'Generate 3 variations', h('span', { class: 'credits' }, ' · free'));
  }
  const status = h('div', { class: 'small muted', role: 'status', 'aria-live': 'polite' });
  const cancelBtn = h('button', { class: 'btn btn-ghost btn-sm', type: 'button', hidden: true, onClick: () => aiCtrl && aiCtrl.abort() }, icon('close'), 'Cancel');

  // ---- results ----
  const list = h('div', { class: 'grid cols-2 sfx-grid' });
  const clearBtn = h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onClick: () => { preview.stop(); results.length = 0; drawResults(); } }, icon('trash'), 'Clear');

  function drawResults() {
    clearBtn.hidden = !results.length;
    if (!results.length) {
      mount(list, h('div', { class: 'empty', style: { gridColumn: '1 / -1' } }, h('h3', {}, 'Your sounds will appear here'),
        h('p', {}, 'Describe a sound on the left, or pick a type, and press Generate. Each click makes three variations.')));
      return;
    }
    const cards = results.map(resultCard);
    mount(list, cards);
    requestAnimationFrame(() => cards.forEach((c) => c.drawWave()));
  }

  function resultCard(r) {
    const color = r.ai ? '#16A34A' : '#E8441E';
    const canvas = h('canvas', { class: 'sfx-wave', width: '600', height: '120', 'aria-hidden': 'true' });
    const playBtn = h('button', { class: 'btn btn-dark btn-sm', type: 'button', 'aria-label': `Play ${r.name}`, onClick: () => {
      if (preview.isPlaying(r)) { preview.stop(); return; }
      player.pause();
      preview.play(r, (on) => {
        mount(playBtn, icon(on ? 'stop' : 'play'), on ? 'Stop' : 'Play');
        playBtn.setAttribute('aria-label', `${on ? 'Stop' : 'Play'} ${r.name}`);
        card.classList.toggle('on', on);
      });
    } }, icon('play'), 'Play');
    if (preview.isPlaying(r)) { mount(playBtn, icon('stop'), 'Stop'); }
    const base = safeFileName(r.prompt || r.name, 'sound');
    const wavBtn = h('button', { class: 'btn btn-sm', type: 'button', onClick: () => {
      try {
        const blob = r.blob || new Blob([encodeWav(r.channels, r.sampleRate)], { type: 'audio/wav' });
        downloadBlob(blob, `${base} ${r.n}.wav`);
      } catch (e) { toast(e.message || String(e), 'error'); }
    } }, icon('download'), 'WAV');
    const mp3Btn = h('button', { class: 'btn btn-sm', type: 'button', onClick: async () => {
      mp3Btn.disabled = true;
      try {
        const mp3 = await encodeMp3(r.channels, r.sampleRate, { kbps: settings.mp3kbps });
        downloadBlob(new Blob([mp3], { type: 'audio/mpeg' }), `${base} ${r.n}.mp3`);
      } catch (e) { toast(e.message || String(e), 'error'); }
      finally { mp3Btn.disabled = false; }
    } }, icon('download'), 'MP3');
    const more = iconBtn('more', `More for ${r.name}`, (e) => popupMenu(e.currentTarget, [
      { label: 'Use these words again', icon: 'pen', onClick: () => { promptIn.value = form.prompt = r.prompt; form.type = r.ai ? null : r.type; drawTypes(); updatePrompt(); promptIn.focus(); } },
      { label: 'Remove', icon: 'trash', danger: true, onClick: () => { if (preview.isPlaying(r)) preview.stop(); const i = results.indexOf(r); if (i >= 0) results.splice(i, 1); drawResults(); } },
    ]));
    const card = h('article', { class: 'card tight sfx-card', 'aria-label': r.name },
      h('div', { class: 'row spread', style: { flexWrap: 'nowrap', alignItems: 'start' } },
        h('div', { style: { minWidth: 0 } },
          h('div', { class: 'eyebrow' }, r.ai ? 'Local AI · AudioLDM 2' : `Variation ${r.v}`),
          h('h3', { class: 'tool-ellipsis', style: { fontSize: '17px', marginTop: '4px' } }, r.name),
          h('div', { class: 'small muted tool-ellipsis', title: r.prompt }, r.prompt || '—')),
        more),
      h('div', { class: 'sfx-wave-box', style: { '--c': color } }, canvas),
      h('div', { class: 'row', style: { gap: '6px' } },
        h('span', { class: 'tag' }, r.ai ? 'Sounds like: your words' : `Sounds like: ${TYPE_NAME[r.type] || r.type}`),
        h('span', { class: 'tag' }, `${r.duration.toFixed(1)} s`)),
      r.ai ? h('div', { class: 'hint', style: { marginTop: '6px' } }, 'AudioLDM 2 weights are CC BY-NC-SA 4.0: non-commercial use only.') : null,
      h('div', { class: 'row', style: { gap: '6px', marginTop: '10px' } }, playBtn, wavBtn, mp3Btn));
    card.drawWave = () => drawWave(canvas, r.channels, color);
    return card;
  }

  function addResult(r) {
    r.id = ++counter;
    r.n = r.id;
    results.unshift(r);
    while (results.length > MAX_RESULTS) results.pop();
    if (alive) drawResults();
  }

  // ---- generate ----
  async function generate() {
    if (busy) return;
    const prompt = cleanText(promptIn.value, MAX_PROMPT).trim();
    const type = form.type && TYPE_NAME[form.type] ? form.type : null;
    const duration = clampDur(form.duration);
    if (!prompt && !type) { toast('Describe a sound, or pick a type first.', 'error'); promptIn.focus(); return; }
    preview.stop();
    busy = true; setBtn(true);
    try {
      if (form.useAi && aiOk) await generateAi(prompt || TYPE_NAME[type], duration);
      else {
        const id = type || matchSfx(prompt);
        const batch = [];
        for (let i = 0; i < 3; i++) {
          if (alive) status.textContent = `Making variation ${i + 1} of 3…`;
          const seed = randomSeed();
          const out = await renderSfx({ prompt, type: id, duration, seed });
          batch.push({ name: out.name || TYPE_NAME[id], type: out.type || id, prompt: prompt || TYPE_NAME[id], duration: out.duration || duration, sampleRate: out.sampleRate, channels: out.channels, seed, v: i + 1 });
        }
        // Add as a batch so variation 1 is shown first.
        for (const r of batch.reverse()) addResult(r);
        if (alive) status.textContent = `Three ${TYPE_NAME[id]} variations are ready.`;
      }
    } catch (e) {
      if (alive) {
        status.textContent = '';
        if (e && e.name === 'AbortError') toast('Cancelled');
        else toast(e.message || String(e), 'error', 8000);
      }
    } finally {
      busy = false;
      if (alive) setBtn(false);
    }
  }

  async function generateAi(prompt, duration) {
    const ai = new LocalAI(settings.aiUrl, settings.aiToken);
    aiCtrl = new AbortController();
    cancelBtn.hidden = false;
    try {
      status.textContent = 'Sending to your local AI server…';
      const blob = await ai.sfx({ prompt: prompt.slice(0, MAX_PROMPT), duration: Math.max(1, Math.min(MAX_DUR, Math.round(duration * 10) / 10)), seed: randomSeed() }, {
        signal: aiCtrl.signal,
        onProgress: (p, s) => { if (alive) status.textContent = `Local AI: ${s || 'working'} ${Math.round((p || 0) * 100)}%`; },
      });
      const ctx = player.getContext();
      const bytes = await blob.arrayBuffer();
      const buf = await new Promise((resolve, reject) => { const p = ctx.decodeAudioData(bytes, resolve, reject); if (p && p.then) p.then(resolve, reject); });
      const L = buf.getChannelData(0).slice();
      const R = buf.numberOfChannels > 1 ? buf.getChannelData(1).slice() : L;
      addResult({ name: 'AI sound', type: 'ai', prompt, duration: buf.duration, sampleRate: buf.sampleRate, channels: [L, R], ai: true, blob: blob.type ? blob : new Blob([blob], { type: 'audio/wav' }) });
      if (alive) status.textContent = 'Your local AI sound is ready.';
    } finally {
      aiCtrl = null;
      cancelBtn.hidden = true;
    }
  }

  // ---- local AI ----
  if (settings.aiEnabled && settings.sfxAi) {
    (async () => {
      try {
        const health = await new LocalAI(settings.aiUrl, settings.aiToken).health();
        aiOk = !!health.capabilities?.sfx;
      } catch { aiOk = false; }
      if (alive) drawAi();
    })();
  }

  updatePrompt();
  setBtn(false);
  drawAi();
  drawResults();
  mount(root,
    h('div', { class: 'page-head' }, h('div', {}, h('div', { class: 'eyebrow' }, 'Design'), h('h2', {}, 'Sound ', h('span', { class: 'em' }, 'effects')),
      h('p', { class: 'muted' }, 'Lasers, rain, footsteps, whooshes and more, made from a few words. Free to use in your videos and games.'))),
    h('div', { class: 'studio' },
      h('section', { class: 'panel', 'aria-label': 'Sound settings' }, h('div', { class: 'stack' },
        h('h2', {}, 'New sound'),
        h('div', {}, h('label', { class: 'field' }, h('span', {}, 'Describe the sound'), promptIn), count, match),
        h('div', {}, h('div', { class: 'small muted', style: { marginBottom: '8px' } }, 'Ideas'), ideaChips),
        h('div', {}, groupLabel('Type', 'sfx-types'), typeChips),
        h('label', { class: 'field' }, h('span', {}, 'Duration ', durOut), durIn),
        aiRow,
        genBtn,
        h('div', { class: 'row spread' }, status, cancelBtn))),
      h('section', { 'aria-label': 'Your sounds' },
        h('div', { class: 'results-head' }, h('h3', {}, 'Your sounds'), clearBtn),
        list)));

  return () => {
    alive = false;
    if (aiCtrl) aiCtrl.abort();
    preview.stop();
    preview.forget();
    unsubPlayer();
  };
}

function clampDur(v) {
  const n = Number.isFinite(+v) ? +v : 3;
  return Math.round(Math.max(MIN_DUR, Math.min(MAX_DUR, n)) * 2) / 2;
}
function fmtDur(v) { return `${v.toFixed(1)} s`; }

// One preview at a time through the shared AudioContext.
function makePreview() {
  let cur = null;
  let buffers = new WeakMap();
  const stop = () => {
    if (!cur) return;
    const c = cur;
    cur = null;
    try { c.src.onended = null; c.src.stop(); } catch { /* already stopped */ }
    try { c.src.disconnect(); } catch { /* ignore */ }
    try { c.cb(false); } catch { /* ignore */ }
  };
  return {
    active: () => !!cur,
    isPlaying: (item) => !!cur && cur.item === item,
    stop,
    forget() { buffers = new WeakMap(); },
    play(item, cb) {
      stop();
      const ctx = player.getContext();
      let buf = buffers.get(item);
      if (!buf) {
        const [L, R] = item.channels;
        buf = ctx.createBuffer(2, L.length, item.sampleRate);
        buf.copyToChannel(L, 0);
        buf.copyToChannel(R || L, 1);
        buffers.set(item, buf);
      }
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      const me = { item, src, cb };
      src.onended = () => { if (cur === me) { cur = null; cb(false); } };
      cur = me;
      src.start();
      cb(true);
    },
  };
}

function drawWave(canvas, channels, color) {
  const g = canvas.getContext('2d');
  if (!g) return;
  const W = canvas.width, H = canvas.height;
  g.clearRect(0, 0, W, H);
  const L = channels[0], R = channels[1] || channels[0];
  const n = L.length;
  if (!n) return;
  let peak = 0;
  for (let i = 0; i < n; i += 16) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
  const gain = peak > 0 ? Math.min(4, 0.95 / peak) : 1; // show quiet sounds clearly
  const per = n / W;
  const mid = H / 2;
  g.fillStyle = 'rgba(15, 23, 42, 0.08)';
  g.fillRect(0, mid - 0.5, W, 1);
  g.fillStyle = color;
  for (let x = 0; x < W; x++) {
    let lo = 0, hi = 0;
    const a = Math.floor(x * per), b = Math.min(n, Math.max(a + 1, Math.floor((x + 1) * per)));
    for (let i = a; i < b; i++) {
      const v = (L[i] + R[i]) * 0.5;
      if (v < lo) lo = v; else if (v > hi) hi = v;
    }
    const y0 = mid - Math.min(1, hi * gain) * mid, y1 = mid - Math.max(-1, lo * gain) * mid;
    g.fillRect(x, y0, 1, Math.max(1, y1 - y0));
  }
}
