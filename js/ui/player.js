// The global player (bottom bar). Plays a song's mix, or its stems through a
// mixer when stem mode is on. One AudioContext for the whole app.

import { h, icon, iconBtn, fmtTime, toast } from './dom.js';
import { renderSong, songTitle, songSubtitle, coverCanvas, STEMS, isAbortError } from './songs.js';

const listeners = new Set();
let ctx = null;
let master = null;
let song = null;
let data = null; // render result
let buffers = null; // { mix: AudioBuffer, stems: {name: AudioBuffer} }
let sources = [];
let stemGains = {};
let stemNodes = {};
let mode = 'mix';
let playing = false;
let startedAt = 0; // ctx time when offset 0 would have started
let offset = 0;
let volume = 0.9;
let queue = [];
let loading = null;
let loadAbort = null; // gives up on the render of the song being loaded
let bar = null;
let raf = 0;

function ensureCtx() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    ctx = new AC({ latencyHint: 'playback' });
    master = ctx.createGain();
    master.gain.value = volume;
    master.connect(ctx.destination);
  }
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

function emit() { for (const fn of listeners) { try { fn(state()); } catch { /* ignore */ } } }
export function onPlayer(fn) { listeners.add(fn); fn(state()); return () => listeners.delete(fn); }
export function state() {
  return { song, playing, loading: !!loading, time: currentTime(), duration: data ? data.duration : song?.duration || 0, mode, lyricLines: data?.lyricLines || [], hasStems: !!data?.stems };
}
export function currentTime() {
  if (!data) return 0;
  const t = playing ? ctx.currentTime - startedAt : offset;
  return Math.max(0, Math.min(data.duration, t));
}
export function currentSong() { return song; }
export function getContext() { return ensureCtx(); }
export function setQueue(list) { queue = list.slice(); }

function toBuffer(ch, sr) {
  const b = ctx.createBuffer(2, ch[0].length, sr);
  b.copyToChannel(ch[0], 0);
  b.copyToChannel(ch[1], 1);
  return b;
}

function stopSources() {
  for (const s of sources) { try { s.onended = null; s.stop(); } catch { /* already stopped */ } try { s.disconnect(); } catch { /* ignore */ } }
  sources = [];
  for (const n of Object.values(stemNodes)) { try { n.disconnect(); } catch { /* ignore */ } }
  stemNodes = {};
}

function startAt(t) {
  stopSources();
  ensureCtx();
  const when = ctx.currentTime + 0.03;
  const make = (buf, dest) => {
    const s = ctx.createBufferSource();
    s.buffer = buf;
    s.connect(dest);
    s.start(when, Math.min(t, buf.duration));
    sources.push(s);
    return s;
  };
  if (mode === 'stems' && buffers.stems) {
    for (const [name, buf] of Object.entries(buffers.stems)) {
      const g = ctx.createGain();
      g.gain.value = stemGains[name] ?? 1;
      g.connect(master);
      stemNodes[name] = g;
      make(buf, g);
    }
  } else {
    make(buffers.mix, master);
  }
  const first = sources[0];
  if (first) first.onended = () => { if (playing && currentTime() >= data.duration - 0.25) ended(); };
  startedAt = when - t;
  playing = true;
  tick();
}

function ended() {
  playing = false;
  offset = 0;
  stopSources();
  emit();
  const i = queue.findIndex((s) => s.id === song?.id);
  if (i >= 0 && i + 1 < queue.length) play(queue[i + 1]);
}

function tick() {
  cancelAnimationFrame(raf);
  const loop = () => { emit(); if (playing) raf = requestAnimationFrame(loop); };
  raf = requestAnimationFrame(loop);
}

export async function play(s, { at = 0, stems = false } = {}) {
  ensureCtx();
  if (song && s.id === song.id && data) {
    if (stems !== (mode === 'stems')) setMode(stems ? 'stems' : 'mix');
    if (!playing) startAt(at || offset);
    return;
  }
  pause();
  song = s;
  data = null; buffers = null; offset = 0; mode = stems ? 'stems' : 'mix';
  showBar();
  const token = {};
  loading = token;
  progressHint = 0;
  emit();
  // Join the new render before giving up on the old one, so pressing play
  // again on the song that is loading keeps its render going.
  const prev = loadAbort;
  loadAbort = new AbortController();
  const pending = renderSong(s, { signal: loadAbort.signal, onProgress: (v) => { if (loading === token) { progressHint = v; emit(); } } });
  prev?.abort();
  try {
    const r = await pending;
    if (loading !== token) return; // another song was chosen meanwhile
    data = r;
    buffers = { mix: toBuffer(r.mix, r.sampleRate), stems: null };
    if (mode === 'stems') buildStemBuffers();
    loading = null;
    startAt(at);
    mediaSession();
  } catch (e) {
    if (loading !== token) return; // given up for another song or unloaded
    loading = null;
    if (!isAbortError(e)) toast('Could not play this song: ' + (e.message || e), 'error', 7000);
    emit();
  }
}
export let progressHint = 0;

function buildStemBuffers() {
  if (!data?.stems || buffers.stems) return;
  buffers.stems = {};
  for (const [k, ch] of Object.entries(data.stems)) buffers.stems[k] = toBuffer(ch, data.sampleRate);
}

export function setMode(m) {
  if (!data) { mode = m; return; }
  const t = currentTime();
  const was = playing;
  mode = m === 'stems' && data.stems ? 'stems' : 'mix';
  if (mode === 'stems') buildStemBuffers(); else if (buffers) buffers.stems = null;
  if (was) startAt(t); else offset = t;
  emit();
}
export function setStemGain(name, g) {
  stemGains[name] = g;
  const n = stemNodes[name];
  if (n && ctx) n.gain.setTargetAtTime(g, ctx.currentTime, 0.02);
}
export function getStemGain(name) { return stemGains[name] ?? 1; }
export function resetStemGains() { stemGains = {}; for (const s of STEMS) setStemGain(s, 1); }

export function pause() {
  if (!playing) return;
  offset = currentTime();
  playing = false;
  stopSources();
  cancelAnimationFrame(raf);
  emit();
}
export function toggle(s) {
  if (s && (!song || s.id !== song.id)) return play(s);
  if (playing) pause(); else if (data) startAt(offset); else if (song) play(song);
}
export function seek(t) {
  if (!data) return;
  t = Math.max(0, Math.min(data.duration - 0.05, t));
  if (playing) startAt(t); else { offset = t; emit(); }
}
export function setVolume(v) {
  volume = v;
  if (master) master.gain.setTargetAtTime(v, ctx.currentTime, 0.02);
}
export function stop() { pause(); offset = 0; emit(); }
export function unload(id) {
  if (!song || song.id !== id) return;
  stop();
  loadAbort?.abort(); loadAbort = null;
  loading = null; song = null; data = null; buffers = null;
  hideBar(); emit();
}
export function playingData() { return data; }

function mediaSession() {
  if (!('mediaSession' in navigator) || !song) return;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({ title: songTitle(song), artist: 'ZECOMPOSER', album: songSubtitle(song) });
    navigator.mediaSession.setActionHandler('play', () => toggle());
    navigator.mediaSession.setActionHandler('pause', () => pause());
    navigator.mediaSession.setActionHandler('seekto', (e) => seek(e.seekTime));
  } catch { /* not supported */ }
}

// ---------------- the bar ----------------
export function lineAt(lines, t) {
  let cur = null;
  for (const l of lines) { if (l.t <= t + 0.05) cur = l; else break; }
  return cur && t < cur.t + cur.d + 0.5 ? cur : null;
}

function showBar() {
  if (bar) { bar.hidden = false; document.body.style.setProperty('--player-h', bar.offsetHeight + 'px'); return; }
  const art = h('div');
  const title = h('div', { class: 't' });
  const sub = h('div', { class: 's' });
  const now = h('div', { class: 'now', title: 'Open song', tabindex: '0', role: 'button', onClick: () => song && window.dispatchEvent(new CustomEvent('zc:open-song', { detail: song })), onKeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); now.click(); } } }, art, h('div', { style: { minWidth: 0 } }, title, sub));
  const playBtn = h('button', { class: 'icon-btn big', type: 'button', 'aria-label': 'Play', onClick: () => toggle() }, icon('play'));
  const back = iconBtn('extend', 'Back 10 seconds', () => seek(currentTime() - 10));
  back.firstChild.style.transform = 'scaleX(-1)';
  const fwd = iconBtn('extend', 'Forward 10 seconds', () => seek(currentTime() + 10));
  const ctl = h('div', { class: 'ctl' }, back, playBtn, fwd);
  const range = h('input', { type: 'range', min: '0', max: '1000', value: '0', 'aria-label': 'Seek' });
  let dragging = false;
  range.addEventListener('input', () => { dragging = true; });
  range.addEventListener('change', () => { dragging = false; seek((range.value / 1000) * (data?.duration || 0)); });
  const tNow = h('span', {}, '0:00'), tDur = h('span', {}, '0:00');
  const lineNow = h('div', { class: 'line-now', 'aria-live': 'off' });
  const seekEl = h('div', { class: 'seek' }, lineNow, tNow, range, tDur);
  const vol = h('input', { type: 'range', min: '0', max: '1', step: '0.01', value: String(volume), 'aria-label': 'Volume', onInput: (e) => setVolume(+e.target.value) });
  const volEl = h('div', { class: 'vol' }, icon('volume'), vol);
  bar = h('div', { class: 'player', role: 'region', 'aria-label': 'Player' }, now, ctl, seekEl, volEl);
  document.body.append(bar);
  document.body.style.setProperty('--player-h', bar.offsetHeight + 'px');
  // The bar changes height when the screen turns or the layout breaks to two
  // rows; keep the page's bottom padding in step so it never covers content.
  if ('ResizeObserver' in window) new ResizeObserver(() => { if (!bar.hidden) document.body.style.setProperty('--player-h', bar.offsetHeight + 'px'); }).observe(bar);
  let lastId = null;
  onPlayer((st) => {
    if (!st.song) return;
    if (st.song.id !== lastId) {
      lastId = st.song.id;
      art.replaceChildren(coverCanvas(st.song, 96));
      title.textContent = songTitle(st.song);
    }
    sub.textContent = st.loading ? `Making the audio… ${Math.round(progressHint * 100)}%` : songSubtitle(st.song);
    playBtn.replaceChildren(icon(st.playing ? 'pause' : 'play'));
    playBtn.setAttribute('aria-label', st.playing ? 'Pause' : 'Play');
    tNow.textContent = fmtTime(st.time);
    tDur.textContent = fmtTime(st.duration);
    if (!dragging) range.value = st.duration ? String(Math.round((st.time / st.duration) * 1000)) : '0';
    const l = lineAt(st.lyricLines, st.time);
    const txt = l ? l.text : '';
    if (lineNow.textContent !== txt) lineNow.textContent = txt;
  });
  document.addEventListener('keydown', (e) => {
    if (e.code !== 'Space' || !song) return;
    const tag = (e.target.tagName || '').toLowerCase();
    if (['input', 'textarea', 'select', 'button', 'a', 'summary', 'video', 'audio'].includes(tag) || e.target.isContentEditable || e.target.closest('[role="button"], [role="menu"], [role="dialog"] [tabindex]')) return;
    e.preventDefault();
    toggle();
  });
}
function hideBar() { if (bar) { bar.hidden = true; document.body.style.setProperty('--player-h', '0px'); } }
