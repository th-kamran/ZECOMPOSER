// Stems & vocal remover.
//
// My songs: songs made by the built-in engine already have perfect stems
// (each part is rendered separately), so they are listed straight away.
// Songs from the local AI server only have a mix and are split like uploads.
// Upload: any audio file the browser can decode is split by the built-in DSP
// separator (js/audio/separate.js, in a worker), or by Demucs on the optional
// local AI server.

import { h, icon, iconBtn, mount, seg, field, toast, popupMenu, downloadBlob, safeFileName, fmtTime, progressBar } from '../ui/dom.js';
import { songTitle, songSubtitle, coverCanvas, renderSong, instrumentalOf, STEM_LABELS } from '../ui/songs.js';
import * as player from '../ui/player.js';
import { listSongs } from '../store/library.js';
import { getSettings } from '../store/settings.js';
import { LocalAI } from '../ai/local.js';
import { separate, MAX_SECONDS } from '../audio/separate.js';
import { encodeWav } from '../export/wav.js';
import { encodeMp3 } from '../export/mp3.js';
import { makeZip } from '../export/zip.js';

export const title = 'Stems & vocal remover';

const MAX_BYTES = 200 * 1024 * 1024;
const ACCEPT = 'audio/*,.mp3,.wav,.flac,.ogg,.m4a,.aac';
const EXTS = ['.mp3', '.wav', '.flac', '.ogg', '.oga', '.m4a', '.aac', '.mp4', '.webm', '.opus'];
const COLORS = { vocals: '#DB2777', instrumental: '#0A84FF', drums: '#E8441E', bass: '#7C3AED', harmony: '#0A84FF', melody: '#16A34A', other: '#14B8A6' };
const LABELS = { ...STEM_LABELS, instrumental: 'Instrumental', other: 'Other' };
const DSP_NOTE = 'Built-in splitting uses classic signal processing, so some instruments in the centre of the mix can leak into the vocals. The local AI server gives cleaner results.';

const prefs = { tab: 'library', stems: 2, engine: 'builtin' };

const groupLabel = (text, id) => h('div', { id, style: { fontWeight: 600, fontSize: '13px', color: '#c7d2f5', marginBottom: '8px' } }, text);

export function render(root, args) {
  const settings = getSettings();
  let alive = true;
  const wantedId = typeof args?.[0] === 'string' && /^[a-z0-9]{1,64}$/i.test(args[0]) ? args[0] : null;
  if (wantedId) prefs.tab = 'library';

  // ---- state ----
  let songs = [];
  let selected = null; // library song
  let upload = null; // { name, file, channels, sampleRate, duration }
  let job = null; // AbortController of the running split
  let result = null; // { title, sampleRate, items: [{ key, label, channels }], warning, zip, note }
  let health = null; // local AI server health (if enabled and reachable)
  let selToken = 0;

  // ---- audio preview (shared AudioContext) ----
  const preview = makePreview();
  const unsubPlayer = player.onPlayer((st) => { if (st.playing && preview.active()) preview.stop(); });

  // ---- panel ----
  const tabSeg = seg([['library', 'My songs'], ['upload', 'Upload a song']], prefs.tab, (v) => { prefs.tab = v; drawSource(); drawOptions(); }, { label: 'Source' });
  const sourceBox = h('div', { class: 'stack' });
  const optionsBox = h('div', { class: 'stack' });
  const splitBtn = h('button', { class: 'btn btn-accent create-btn', type: 'button', onClick: () => startSplit() }, icon('layers'), 'Split into stems');
  const progText = h('div', { class: 'small', role: 'status', 'aria-live': 'polite' });
  const bar = progressBar();
  bar.setAttribute('aria-label', 'Progress');
  const cancelBtn = h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onClick: () => job && job.abort() }, icon('close'), 'Cancel');
  const progBox = h('div', { class: 'stack', hidden: true }, h('div', { class: 'row spread' }, progText, cancelBtn), bar);

  // ---- results ----
  const resultsBox = h('div', { 'aria-live': 'polite' });

  function setBusy(b, text = '') {
    progBox.hidden = !b;
    cancelBtn.hidden = !b;
    splitBtn.disabled = b;
    tabSeg.querySelectorAll('button').forEach((x) => { x.disabled = b; });
    sourceBox.querySelectorAll('select, button, input').forEach((x) => { x.disabled = b; });
    sourceBox.querySelector('.drop')?.setAttribute('aria-disabled', b ? 'true' : 'false');
    optionsBox.querySelectorAll('button').forEach((x) => { x.disabled = b; });
    if (b) { bar.set(0); progText.textContent = text; }
  }
  const setProgress = (v, text) => { bar.set(v); if (text) progText.textContent = text; };

  function drawSource() {
    tabSeg.set(prefs.tab);
    if (prefs.tab === 'library') {
      if (!songs.length) {
        mount(sourceBox, h('div', { class: 'muted small' }, 'Your library is empty. ', h('a', { href: '#/create', style: { color: '#ffb59c' } }, 'Make a song'), ' first, or upload one.'));
        return;
      }
      const sel = h('select', { class: 'input', onChange: (e) => choose(e.target.value) },
        h('option', { value: '' }, 'Choose a song…'),
        songs.map((s) => h('option', { value: s.id }, `${songTitle(s)}${s.source === 'ai' ? ' (local AI)' : ''}`)));
      sel.value = selected ? selected.id : '';
      mount(sourceBox, field('Song from your library', sel, selected ? songSubtitle(selected) : 'Songs made here come with perfect stems.'));
    } else {
      const input = h('input', { type: 'file', accept: ACCEPT, 'aria-hidden': 'true', tabindex: '-1', onChange: (e) => { const f = e.target.files && e.target.files[0]; e.target.value = ''; if (f) loadFile(f); } });
      const drop = h('div', { class: 'drop tool-drop', role: 'button', tabindex: '0', 'aria-label': 'Choose an audio file to split, or drop one here' },
        icon('upload', { size: 28 }),
        h('div', { style: { fontWeight: 700, marginTop: '8px' } }, upload ? upload.name : 'Drop a song here or click to choose'),
        h('div', { class: 'small muted' }, upload ? `${fmtTime(upload.duration)} · ${upload.channels.length === 1 ? 'mono' : 'stereo'} · ${Math.round(upload.sampleRate / 100) / 10} kHz` : `MP3, WAV, FLAC, OGG or M4A · up to 200 MB and ${MAX_SECONDS / 60} minutes`),
        input);
      const open = () => { if (drop.getAttribute('aria-disabled') !== 'true') input.click(); };
      drop.addEventListener('click', (e) => { if (e.target !== input) open(); });
      drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
      drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
      drop.addEventListener('dragleave', () => drop.classList.remove('over'));
      drop.addEventListener('drop', (e) => {
        e.preventDefault(); drop.classList.remove('over');
        if (job) return;
        const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
        if (f) loadFile(f);
      });
      mount(sourceBox, drop);
    }
  }

  // Engine songs need no options; everything else is split.
  const needsSplit = () => (prefs.tab === 'upload' ? !!upload : !!selected && selected.source === 'ai');
  const serverOk = () => !!(settings.aiEnabled && health && health.capabilities && health.capabilities.separate);

  function drawOptions() {
    const engineSong = prefs.tab === 'library' && selected && selected.source !== 'ai';
    splitBtn.hidden = engineSong || (prefs.tab === 'library' && !selected);
    if (engineSong) {
      mount(optionsBox, h('div', { class: 'hint', style: { fontSize: '13px' } }, icon('check', { size: 14 }), ' This song was made here, so its stems are perfect: every part is rendered on its own. No splitting needed.'));
      return;
    }
    if (prefs.tab === 'library' && !selected) { optionsBox.replaceChildren(); return; }
    const stemSeg = seg([[2, '2 stems'], [4, '4 stems']], prefs.stems, (v) => { prefs.stems = v; stemHint.textContent = stemText(); }, { label: 'Number of stems' });
    const stemText = () => (prefs.stems === 2 ? 'Vocals + instrumental (karaoke).' : 'Vocals, drums, bass and other.');
    const stemHint = h('div', { class: 'hint' }, stemText());
    const engines = [['builtin', 'Built-in (in your browser)']];
    if (serverOk()) engines.push(['server', 'Local AI server (Demucs, better quality)']);
    if (!engines.some(([k]) => k === prefs.engine)) prefs.engine = 'builtin';
    const engineSel = h('select', { class: 'input', onChange: (e) => { prefs.engine = engines.some(([k]) => k === e.target.value) ? e.target.value : 'builtin'; } },
      engines.map(([k, t]) => h('option', { value: k }, t)));
    engineSel.value = prefs.engine;
    let engineHint;
    if (!settings.aiEnabled) engineHint = h('span', {}, 'For cleaner stems, set up the optional ', h('a', { href: '#/help/ai', style: { color: '#ffb59c' } }, 'local AI server'), '.');
    else if (health === null) engineHint = 'Checking your local AI server…';
    else if (!serverOk()) engineHint = 'Your local AI server is not reachable or has no Demucs model, so the built-in splitter is used.';
    else engineHint = 'Demucs runs on your own computer through the local AI server.';
    mount(optionsBox,
      h('div', {}, groupLabel('Split into'), stemSeg, stemHint),
      field('Splitter', engineSel, engineHint));
    splitBtn.disabled = !needsSplit() || !!job;
  }

  // ---- library ----
  async function choose(id) {
    preview.stop();
    const token = ++selToken;
    selected = songs.find((s) => s.id === id) || null;
    if (job) job.abort();
    setResult(null);
    drawSource();
    drawOptions();
    if (!selected) return;
    if (selected.source === 'ai') { drawIdle(); return; }
    // Engine song: render and show its stems.
    const song = selected;
    const ctrl = new AbortController();
    job = ctrl;
    setBusy(true, 'Preparing the stems…');
    drawLoading();
    try {
      const r = await renderSong(song, { onProgress: (v) => { if (token === selToken && alive) setProgress(v, `Preparing the stems… ${Math.round(v * 100)}%`); }, signal: ctrl.signal });
      if (!alive || token !== selToken || ctrl.signal.aborted) return;
      if (!r.stems) throw new Error('This song has no stems.');
      const items = [];
      if (!song.spec.instrumental) {
        items.push({ key: 'vocals', label: 'Vocals', channels: r.stems.vocals, group: 'Vocal remover' });
        const inst = instrumentalOf(r);
        if (inst) items.push({ key: 'instrumental', label: 'Instrumental', channels: inst, group: 'Vocal remover' });
      }
      for (const [k, ch] of Object.entries(r.stems)) {
        if (k === 'vocals' && song.spec.instrumental) continue;
        items.push({ key: k, label: STEM_LABELS[k] || k, channels: ch, group: 'All parts' });
      }
      setResult({ title: songTitle(song), song, sampleRate: r.sampleRate, items, note: song.spec.instrumental ? 'This song is instrumental, so there is no vocal stem.' : '' });
    } catch (e) {
      if (alive && token === selToken && !ctrl.signal.aborted) toast(e.message || String(e), 'error', 7000);
    } finally {
      if (job === ctrl) job = null;
      if (alive && token === selToken) { setBusy(false); drawOptions(); drawIdle(); }
    }
  }

  // ---- upload ----
  async function loadFile(file) {
    if (job) return;
    preview.stop();
    const name = String(file.name || 'audio').slice(0, 120);
    const ext = (/\.[a-z0-9]{1,5}$/i.exec(name) || [''])[0].toLowerCase();
    const typeOk = /^(audio|video)\//i.test(file.type || '') || EXTS.includes(ext);
    if (!typeOk) { toast('That does not look like an audio file. Use MP3, WAV, FLAC, OGG or M4A.', 'error', 7000); return; }
    if (file.size > MAX_BYTES) { toast(`That file is ${Math.round(file.size / 1048576)} MB. The limit is 200 MB.`, 'error', 7000); return; }
    if (!file.size) { toast('That file is empty.', 'error'); return; }
    upload = null;
    setResult(null);
    const ctrl = new AbortController();
    job = ctrl;
    setBusy(true, 'Reading the file…');
    drawLoading();
    try {
      const bytes = await file.arrayBuffer();
      if (ctrl.signal.aborted || !alive) return;
      setProgress(0.3, 'Decoding the audio…');
      let buf;
      try { buf = await decode(bytes); }
      catch { throw new Error(`Your browser could not decode "${name}". It may be damaged, or in a format this browser does not support (Safari and Firefox cannot open every format). Try MP3 or WAV.`); }
      if (ctrl.signal.aborted || !alive) return;
      if (!(buf.duration > 0.1)) throw new Error('That file has no audio in it.');
      if (buf.duration > MAX_SECONDS) {
        throw new Error(`This song is ${fmtTime(buf.duration)} long. The splitter accepts up to ${MAX_SECONDS / 60} minutes; trim it first.`);
      }
      const channels = [buf.getChannelData(0).slice()];
      if (buf.numberOfChannels > 1) channels.push(buf.getChannelData(1).slice());
      upload = { name, file, channels, sampleRate: buf.sampleRate, duration: buf.duration };
      drawIdle();
    } catch (e) {
      if (alive && !ctrl.signal.aborted) toast(e.message || String(e), 'error', 9000);
    } finally {
      if (job === ctrl) job = null;
      if (alive) { setBusy(false); drawSource(); drawOptions(); drawIdle(); }
    }
  }

  // ---- split ----
  async function startSplit() {
    if (job || !needsSplit()) return;
    preview.stop();
    const stems = prefs.stems === 4 ? 4 : 2;
    const useServer = prefs.engine === 'server' && serverOk();
    const ctrl = new AbortController();
    job = ctrl;
    setResult(null);
    drawLoading();
    setBusy(true, 'Getting the audio ready…');
    let src;
    try {
      if (prefs.tab === 'upload') src = { title: upload.name.replace(/\.[a-z0-9]{1,5}$/i, ''), channels: upload.channels, sampleRate: upload.sampleRate, blob: upload.file };
      else {
        const song = selected;
        if (useServer) src = { title: songTitle(song), blob: song.audio, song };
        else {
          const r = await renderSong(song, { onProgress: (v) => setProgress(v * 0.15, 'Decoding the song…'), signal: ctrl.signal });
          if (ctrl.signal.aborted || !alive) return;
          if (r.duration > MAX_SECONDS) throw new Error(`This song is ${fmtTime(r.duration)} long. The splitter accepts up to ${MAX_SECONDS / 60} minutes.`);
          src = { title: songTitle(song), channels: r.mix, sampleRate: r.sampleRate, song };
        }
      }
      if (useServer) {
        if (!(src.blob instanceof Blob)) throw new Error('This song has no audio file to send to the server.');
        const ai = new LocalAI(settings.aiUrl, settings.aiToken);
        setProgress(0.02, 'Uploading to your local AI server…');
        const zip = await ai.separate(src.blob, String(stems), {
          signal: ctrl.signal,
          onProgress: (p, s) => { if (alive) setProgress(p, `Local AI server: ${s || 'working'} ${Math.round((p || 0) * 100)}%`); },
        });
        if (!alive || ctrl.signal.aborted) return;
        setResult({ title: src.title, song: src.song, zip, stems, items: [] });
      } else {
        const base = prefs.tab === 'upload' ? 0 : 0.15;
        setProgress(base, 'Splitting in your browser…');
        const out = await separate(src.channels, src.sampleRate, {
          stems,
          signal: ctrl.signal,
          onProgress: (v) => { if (alive) setProgress(base + v * (1 - base), `Splitting in your browser… ${Math.round((base + v * (1 - base)) * 100)}%`); },
        });
        if (!alive || ctrl.signal.aborted) return;
        const order = stems === 4 ? ['vocals', 'drums', 'bass', 'other'] : ['vocals', 'instrumental'];
        const items = order.filter((k) => out[k]).map((k) => ({ key: k, label: LABELS[k] || k, channels: out[k] }));
        setResult({ title: src.title, song: src.song, sampleRate: src.sampleRate, items, warning: out.warning || '', note: DSP_NOTE });
      }
      toast('Stems are ready', 'ok');
    } catch (e) {
      if (!alive) return;
      if (e && e.name === 'AbortError') toast('Splitting cancelled');
      else toast(e.message || String(e), 'error', 9000);
    } finally {
      if (job === ctrl) job = null;
      if (alive) { setBusy(false); drawOptions(); drawIdle(); }
    }
  }

  // ---- results ----
  function setResult(r) {
    preview.stop();
    preview.forget();
    result = r;
    if (r) drawResult(); else if (alive) drawIdle();
  }

  function drawLoading() {
    mount(resultsBox, h('div', { class: 'empty' }, h('h3', {}, 'Working on it…'), h('p', {}, 'Progress is shown on the left. You can cancel at any time.')));
  }

  function drawIdle() {
    if (result) return;
    let msg;
    if (prefs.tab === 'upload') msg = upload ? `Ready to split "${upload.name}". Choose 2 or 4 stems and press Split.` : 'Upload a song on the left. Nothing leaves your computer unless you choose the local AI server.';
    else if (selected && selected.source !== 'ai') {
      const song = selected;
      mount(resultsBox, h('div', { class: 'empty' }, h('h3', {}, 'Stems were not loaded'), h('p', {}, 'Loading was stopped before the stems were ready.'),
        h('button', { class: 'btn btn-dark', type: 'button', onClick: () => choose(song.id) }, icon('layers'), 'Show the stems')));
      return;
    } else msg = selected ? 'Press Split into stems to separate this song.' : 'Choose a song from your library on the left.';
    mount(resultsBox, h('div', { class: 'empty' }, h('h3', {}, 'Your stems will appear here'), h('p', {}, msg)));
  }

  function drawResult() {
    const r = result;
    const base = safeFileName(r.title, 'stems');
    const head = h('div', { class: 'row', style: { gap: '14px', flexWrap: 'nowrap', flex: '1 1 240px', minWidth: 0 } },
      r.song ? h('div', { class: 'tool-thumb' }, coverCanvas(r.song, 112)) : h('div', { class: 'tool-thumb ico' }, icon('music', { size: 26 })),
      h('div', { style: { minWidth: 0, flex: 1 } }, h('div', { class: 'eyebrow' }, r.zip ? 'Split by your local AI server' : r.song && r.song.source !== 'ai' ? 'Perfect stems' : 'Split in your browser'),
        h('h3', { class: 'tool-ellipsis' }, r.title)));
    if (r.zip) {
      mount(resultsBox, h('div', { class: 'card stack' }, head,
        h('p', { style: { margin: 0 } }, `Your ${r.stems} stems are in one ZIP file, as WAV files made by Demucs.`),
        h('div', { class: 'row' }, h('button', { class: 'btn btn-dark', type: 'button', onClick: () => downloadBlob(r.zip, `${base} - stems.zip`) }, icon('download'), `Download stems (ZIP, ${fmtSize(r.zip.size)})`)),
        h('p', { class: 'small muted', style: { margin: 0 } }, 'Unzip the file to get each stem. You can drop a stem back into the Upload tab to preview it.')));
      return;
    }
    const zipBtn = h('button', { class: 'btn btn-dark', type: 'button', onClick: () => downloadAll(zipBtn) }, icon('download'), 'Download all (ZIP)');
    const groups = [];
    let cur = null;
    for (const it of r.items) {
      const g = it.group || '';
      if (!cur || cur.name !== g) { cur = { name: g, items: [] }; groups.push(cur); }
      cur.items.push(it);
    }
    const strips = [];
    mount(resultsBox, h('div', { class: 'card stack' },
      h('div', { class: 'row spread' }, head, zipBtn),
      r.warning ? h('div', { class: 'tool-warn', role: 'note' }, r.warning) : null,
      groups.map((g) => h('div', {},
        g.name ? h('div', { class: 'eyebrow', style: { margin: '6px 0 8px' } }, g.name) : null,
        h('div', { class: 'mixer' }, g.items.map((it) => { const s = strip(it, base); strips.push(s); return s; })))),
      r.note ? h('p', { class: 'small muted', style: { margin: 0 } }, r.note) : null));
    requestAnimationFrame(() => strips.forEach((s) => s.drawWave && s.drawWave()));
  }

  function strip(it, base) {
    const color = COLORS[it.key] || '#E8441E';
    const canvas = h('canvas', { class: 'wave', width: '600', height: '72', 'aria-hidden': 'true' });
    const playBtn = iconBtn('play', `Play ${it.label}`, () => {
      if (preview.isPlaying(it)) { preview.stop(); return; }
      player.pause();
      preview.play(it, result.sampleRate, (on) => {
        playBtn.replaceChildren(icon(on ? 'stop' : 'play'));
        playBtn.setAttribute('aria-label', `${on ? 'Stop' : 'Play'} ${it.label}`);
        playBtn.title = `${on ? 'Stop' : 'Play'} ${it.label}`;
        el.classList.toggle('on', on);
      });
    }, 'dark');
    const dlBtn = iconBtn('download', `Download ${it.label}`, (e) => popupMenu(e.currentTarget, [
      { label: 'WAV (lossless)', icon: 'file', onClick: () => downloadWav(it, base) },
      { label: 'MP3', icon: 'music', onClick: () => downloadMp3(it, base) },
    ]));
    const el = h('div', { class: 'strip tool-strip' }, h('div', { class: 'name', style: { '--c': color } }, h('i'), it.label), canvas, playBtn, dlBtn);
    el.drawWave = () => drawWave(canvas, it.channels, color);
    return el;
  }

  function downloadWav(it, base) {
    try {
      downloadBlob(new Blob([encodeWav(it.channels, result.sampleRate)], { type: 'audio/wav' }), `${base} - ${it.label}.wav`);
    } catch (e) { toast(e.message || String(e), 'error'); }
  }

  let mp3Busy = false;
  async function downloadMp3(it, base) {
    if (mp3Busy) { toast('An MP3 is already being made. Please wait.'); return; }
    mp3Busy = true;
    const sr = result.sampleRate;
    const t = toast(`Making ${it.label} MP3…`, '', 600000);
    try {
      const mp3 = await encodeMp3(it.channels, sr, { kbps: settings.mp3kbps, onProgress: (v) => { t.textContent = `Making ${it.label} MP3… ${Math.round(v * 100)}%`; } });
      if (alive) downloadBlob(new Blob([mp3], { type: 'audio/mpeg' }), `${base} - ${it.label}.mp3`);
    } catch (e) { toast(e.message || String(e), 'error', 7000); }
    finally { t.remove(); mp3Busy = false; }
  }

  async function downloadAll(btn) {
    if (!result || !result.items.length) return;
    btn.disabled = true;
    const r = result;
    const base = safeFileName(r.title, 'stems');
    try {
      await new Promise((ok) => setTimeout(ok, 30)); // let the button repaint
      // The same stem can be listed twice (Vocals under "Vocal remover" and "All parts").
      const seen = new Set();
      const unique = r.items.filter((it) => { if (seen.has(it.channels)) return false; seen.add(it.channels); return true; });
      const files = unique.map((it, i) => ({ name: `${base} - ${i + 1} ${it.label}.wav`, data: encodeWav(it.channels, r.sampleRate) }));
      downloadBlob(new Blob([makeZip(files)], { type: 'application/zip' }), `${base} - stems.zip`);
    } catch (e) { toast(e.message || String(e), 'error', 7000); }
    finally { btn.disabled = false; }
  }

  // ---- local AI health ----
  if (settings.aiEnabled) {
    (async () => {
      try { health = await new LocalAI(settings.aiUrl, settings.aiToken).health(); } catch { health = false; }
      if (alive && !job) drawOptions();
    })();
  }

  // ---- layout ----
  drawSource();
  drawOptions();
  drawIdle();
  mount(root,
    h('div', { class: 'page-head' }, h('div', {}, h('div', { class: 'eyebrow' }, 'Split'), h('h1', {}, 'Stems & vocal ', h('span', { class: 'em' }, 'remover')),
      h('p', { class: 'muted' }, 'Split a song into vocals and instrumental, or vocals, drums, bass and the rest.'))),
    h('div', { class: 'studio' },
      h('section', { class: 'panel', 'aria-label': 'Stem settings' }, h('div', { class: 'stack' },
        h('div', { class: 'row spread' }, h('h2', {}, 'Split a song'), tabSeg),
        sourceBox, optionsBox, splitBtn, progBox)),
      h('section', { 'aria-label': 'Stems' },
        h('div', { class: 'results-head' }, h('h3', {}, 'Stems'), h('a', { href: '#/library', class: 'small' }, 'Open library →')),
        resultsBox)));

  listSongs().then((all) => {
    if (!alive) return;
    songs = all.filter((s) => s && s.kind !== 'sfx' && (s.source !== 'ai' || s.audio));
    drawSource();
    if (wantedId) {
      if (songs.some((s) => s.id === wantedId)) choose(wantedId);
      else toast('That song is not in your library.', 'error');
    }
  }).catch((e) => { if (alive) toast('Could not open your library: ' + (e.message || e), 'error'); });

  return () => {
    alive = false;
    if (job) job.abort();
    job = null;
    preview.stop();
    preview.forget();
    unsubPlayer();
    result = null; upload = null; songs = []; selected = null;
  };
}

// ---------------------------------------------------------------- helpers --

async function decode(bytes) {
  const ctx = player.getContext();
  return new Promise((resolve, reject) => {
    // Old Safari only supports the callback form.
    const p = ctx.decodeAudioData(bytes, resolve, reject);
    if (p && typeof p.then === 'function') p.then(resolve, reject);
  });
}

// One preview at a time through the shared AudioContext. AudioBuffers are
// cached per item until forget().
function makePreview() {
  let cur = null; // { item, src, cb }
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
    play(item, sampleRate, cb) {
      stop();
      const ctx = player.getContext();
      let buf = buffers.get(item);
      if (!buf) {
        const [L, R] = item.channels.length > 1 ? item.channels : [item.channels[0], item.channels[0]];
        buf = ctx.createBuffer(2, L.length, sampleRate);
        buf.copyToChannel(L, 0);
        buf.copyToChannel(R, 1);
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
  const per = n / W;
  const stride = Math.max(1, Math.floor(per / 400));
  g.fillStyle = color;
  const mid = H / 2;
  for (let x = 0; x < W; x++) {
    let lo = 0, hi = 0;
    const a = Math.floor(x * per), b = Math.min(n, Math.floor((x + 1) * per));
    for (let i = a; i < b; i += stride) {
      const v = (L[i] + R[i]) * 0.5;
      if (v < lo) lo = v; else if (v > hi) hi = v;
    }
    const y0 = mid - Math.min(1, hi) * mid, y1 = mid - Math.max(-1, lo) * mid;
    g.fillRect(x, y0, 1, Math.max(1, y1 - y0));
  }
}

function fmtSize(bytes) {
  return bytes > 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
