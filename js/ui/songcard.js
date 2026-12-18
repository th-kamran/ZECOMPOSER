// Song row used on Create and Library, its action menu, and the song detail
// dialog (cover, lyrics that follow the music, stem mixer, downloads).

import { h, icon, iconBtn, popupMenu, toast, modal, confirmDialog, mount, chip } from './dom.js';
import * as player from './player.js';
import {
  songTitle, songSubtitle, songTags, coverCanvas, downloadAs, withProgressToast, extendSong, remixSong, coverSong,
  renderSong, STEM_LABELS, cached, isAbortError,
} from './songs.js';
import { saveSong, deleteSong } from '../store/library.js';
import { shareUrl } from '../store/share.js';
import { GENRES } from '../core/theory.js';
import { navigate } from './router.js';

// Callbacks so a page can show new songs (extend, remix, cover) right away.
const defaultNew = (song) => { navigate('#/create'); setTimeout(() => onNewSong !== defaultNew && onNewSong(song), 50); };
let onNewSong = defaultNew;
export function setNewSongHandler(fn) { onNewSong = fn || defaultNew; }

export async function addAndShow(song) {
  try { await saveSong(song); } catch (e) { toast(e.message, 'error'); }
  onNewSong(song);
}

const playingRows = new Set();
player.onPlayer((st) => {
  for (const row of playingRows) {
    if (!row.isConnected) { playingRows.delete(row); continue; }
    const on = st.song && st.song.id === row.dataset.id;
    row.classList.toggle('playing', !!on);
    const btn = row.querySelector('.play-over');
    if (btn) {
      const want = on && (st.playing || st.loading) ? 'pause' : 'play';
      if (btn.dataset.icon !== want) { btn.dataset.icon = want; btn.replaceChildren(icon(want, { size: 26 })); }
      btn.setAttribute('aria-label', want === 'pause' ? 'Pause' : 'Play');
    }
  }
});

export function songRow(song, { list, onRemove } = {}) {
  const prog = h('i');
  const progress = h('div', { class: 'progress', hidden: true }, prog);
  const playBtn = h('button', { class: 'play-over', type: 'button', 'aria-label': 'Play', dataset: { icon: 'play' }, onClick: () => { if (list) player.setQueue(list()); player.toggle(song); } }, icon('play', { size: 26 }));
  const row = h('article', { class: 'song', dataset: { id: song.id } },
    h('div', { class: 'art' }, coverCanvas(song, 152), playBtn),
    h('div', { class: 'meta' },
      h('div', { class: 'title', tabindex: '0', role: 'button', onClick: () => openSong(song), onKeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openSong(song); } } }, songTitle(song)),
      h('div', { class: 'sub' }, songSubtitle(song)),
      h('div', { class: 'tags' }, songTags(song).map((t) => h('span', { class: t.color ? 'tag c' : 'tag', style: t.color ? { '--c': t.color } : null }, t.text))),
      progress),
    h('div', { class: 'actions' },
      iconBtn('heart', song.favorite ? 'Remove from favourites' : 'Add to favourites', async (e) => {
        song.favorite = !song.favorite;
        const b = e.currentTarget;
        b.style.color = song.favorite ? 'var(--accent)' : '';
        const label = song.favorite ? 'Remove from favourites' : 'Add to favourites';
        b.setAttribute('aria-label', label); b.title = label;
        try { await saveSong(song); } catch (err) { toast(err.message, 'error'); }
      }),
      iconBtn('download', 'Download', (e) => downloadMenu(e.currentTarget, song)),
      iconBtn('more', 'More actions', (e) => moreMenu(e.currentTarget, song, { onRemove }))));
  if (song.favorite) row.querySelector('.icon-btn').style.color = 'var(--accent)';
  row.setProgress = (v) => {
    progress.hidden = v >= 1;
    row.classList.toggle('pending', v < 1);
    prog.style.width = Math.round(v * 100) + '%';
  };
  playingRows.add(row);
  const st = player.state();
  if (st.song && st.song.id === song.id) row.classList.add('playing');
  return row;
}

export function downloadMenu(anchor, song) {
  const dl = (fmt, label) => () => withProgressToast(label, (p) => downloadAs(song, fmt, { onProgress: p })).catch(() => {});
  const engine = song.source !== 'ai';
  popupMenu(anchor, [
    { label: 'Audio' },
    { label: 'MP3', icon: 'music', onClick: dl('mp3', 'Making the MP3') },
    { label: 'WAV (lossless)', icon: 'music', onClick: dl('wav', 'Making the WAV') },
    engine && { label: 'Stems (ZIP of WAVs)', icon: 'layers', onClick: dl('stems', 'Making the stems') },
    engine && !song.spec.instrumental && { label: 'Vocals only', icon: 'mic', onClick: dl('vocals', 'Making the vocals') },
    engine && !song.spec.instrumental && { label: 'Instrumental (no vocals)', icon: 'music', onClick: dl('instrumental', 'Making the instrumental') },
    engine && { label: 'MIDI', icon: 'file', onClick: dl('midi', 'Making the MIDI') },
    '-',
    { label: 'Extras' },
    { label: 'Cover art (PNG)', icon: 'image', onClick: dl('cover', 'Drawing the cover') },
    { label: 'Lyrics (TXT)', icon: 'pen', onClick: dl('lyrics', 'Saving the lyrics') },
    { label: 'Lyric video', icon: 'video', onClick: () => navigate(`#/video/${song.id}`) },
    { label: 'Certificate of creation (PDF)', icon: 'file', onClick: dl('certificate', 'Making the certificate') },
  ]);
}

export function moreMenu(anchor, song, { onRemove } = {}) {
  const engine = song.source !== 'ai';
  popupMenu(anchor, [
    { label: 'Open song', icon: 'music', onClick: () => openSong(song) },
    engine && { label: 'Extend (add a section)', icon: 'extend', onClick: () => tryNew(() => extendSong(song)) },
    engine && { label: 'Remix (new variation)', icon: 'shuffle', onClick: () => tryNew(() => remixSong(song)) },
    engine && { label: 'Cover in another genre…', icon: 'palette', onClick: () => pickGenre(song) },
    engine && { label: 'Edit and make again', icon: 'pen', onClick: () => navigate('#/create', { reuse: song }) },
    engine && { label: 'Open in stem mixer', icon: 'layers', onClick: () => openSong(song, { stems: true }) },
    !engine && { label: 'Split into stems', icon: 'layers', onClick: () => navigate(`#/stems/${song.id}`) },
    { label: 'Make a lyric video', icon: 'video', onClick: () => navigate(`#/video/${song.id}`) },
    engine && { label: 'Copy share link', icon: 'share', onClick: () => copyShare(song) },
    '-',
    { label: 'Delete', icon: 'trash', danger: true, onClick: async () => {
      if (!(await confirmDialog(`Delete “${songTitle(song)}” from your library?`, { ok: 'Delete', danger: true }))) return;
      player.unload(song.id);
      await deleteSong(song.id);
      onRemove && onRemove(song);
      toast('Deleted');
    } },
  ]);
}

function tryNew(fn) {
  try { addAndShow(fn()); } catch (e) { toast(e.message || String(e), 'error'); }
}

function pickGenre(song) {
  modal((close) => h('div', {},
    h('h2', {}, 'Cover in another genre'),
    h('p', { class: 'muted' }, 'Same melody idea and lyrics, new style.'),
    h('div', { class: 'chips', style: { marginTop: '14px' } },
      Object.entries(GENRES).filter(([k]) => k !== song.spec.genre).map(([k, g]) => chip(g.name, false, () => { close(); tryNew(() => coverSong(song, k)); }, g.color)))),
  { small: true, label: 'Choose a genre' });
}

export async function copyShare(song) {
  try {
    const url = await shareUrl(song.spec);
    try { await navigator.clipboard.writeText(url); toast('Share link copied. Anyone with it can play the same song.', 'ok'); }
    catch {
      modal(h('div', {}, h('h2', {}, 'Share link'), h('p', { class: 'muted' }, 'Copy this link:'), h('textarea', { class: 'input', readonly: true, rows: 4, onFocus: (e) => e.target.select() }, url)), { small: true });
    }
  } catch (e) { toast(e.message, 'error'); }
}

// ---------------- detail dialog ----------------
export function openSong(song, { stems = false } = {}) {
  const lyricsBox = h('div', { class: 'lyrics-view', 'aria-label': 'Lyrics' });
  const mixerBox = h('div');
  const status = h('div', { class: 'small muted' });
  let lineEls = [];
  let unsub = null;
  let closed = false;
  const gone = new AbortController(); // the dialog stops waiting for its render

  const buildLyrics = (lines) => {
    if (song.spec.instrumental) { mount(lyricsBox, h('span', { class: 'muted' }, 'Instrumental — no lyrics.')); lineEls = []; return; }
    if (!lines || !lines.length) { mount(lyricsBox, String(song.spec.lyrics || '').trim() || '—'); lineEls = []; return; }
    lyricsBox.replaceChildren();
    lineEls = [];
    let lastSec = null;
    for (const l of lines) {
      if (l.section && l.section !== lastSec) { lyricsBox.append(h('span', { class: 'sect' }, l.section)); lastSec = l.section; }
      const el = h('span', { class: 'line', tabindex: '-1', style: { cursor: 'pointer' }, onClick: () => { const st = player.state(); if (st.song?.id === song.id) player.seek(l.t); else player.play(song, { at: l.t }); } }, l.text);
      el._t = l; lineEls.push(el); lyricsBox.append(el);
    }
  };
  buildLyrics(cached(song.id)?.lyricLines || null);

  const buildMixer = (r) => {
    if (!r.stems) { mount(mixerBox, h('p', { class: 'muted small' }, 'This song has no separate stems. Use the Stems page to split it.')); return; }
    const solo = new Set(); const mute = new Set();
    const apply = () => {
      for (const k of Object.keys(r.stems)) {
        const vol = +rows[k].range.value;
        const on = !mute.has(k) && (solo.size === 0 || solo.has(k));
        player.setStemGain(k, on ? vol : 0);
      }
    };
    const rows = {};
    const colors = { drums: '#E8441E', bass: '#7C3AED', harmony: '#0A84FF', melody: '#16A34A', vocals: '#DB2777' };
    const list = Object.keys(r.stems).map((k) => {
      const range = h('input', { type: 'range', min: '0', max: '1.5', step: '0.01', value: String(player.getStemGain(k)), 'aria-label': `${STEM_LABELS[k]} volume`, onInput: apply });
      const m = h('button', { class: 'toggle m', type: 'button', 'aria-pressed': 'false', title: 'Mute', 'aria-label': `Mute ${STEM_LABELS[k]}`, onClick: () => { mute.has(k) ? mute.delete(k) : mute.add(k); m.setAttribute('aria-pressed', mute.has(k)); apply(); } }, 'M');
      const s = h('button', { class: 'toggle s', type: 'button', 'aria-pressed': 'false', title: 'Solo', 'aria-label': `Solo ${STEM_LABELS[k]}`, onClick: () => { solo.has(k) ? solo.delete(k) : solo.add(k); s.setAttribute('aria-pressed', solo.has(k)); apply(); } }, 'S');
      rows[k] = { range };
      return h('div', { class: 'strip' }, h('div', { class: 'name', style: { '--c': colors[k] } }, h('i'), STEM_LABELS[k]), range, m, s);
    });
    mount(mixerBox, h('div', { class: 'row spread', style: { marginBottom: '8px' } }, h('h3', {}, 'Stem mixer'), h('span', { class: 'small muted' }, 'Mute or solo parts while it plays')), h('div', { class: 'mixer' }, list));
    apply();
  };

  const playBtn = h('button', { class: 'btn btn-accent', type: 'button', onClick: () => {
    const st = player.state();
    if (st.song?.id === song.id && st.playing) player.pause(); else player.play(song, { stems: song.source !== 'ai' });
  } }, icon('play'), 'Play');

  const m = modal(() => h('div', { class: 'detail' },
    h('div', {},
      h('div', { class: 'cover' }, coverCanvas(song, 560)),
      h('div', { class: 'row', style: { marginTop: '14px' } }, playBtn,
        h('button', { class: 'btn', type: 'button', onClick: (e) => downloadMenu(e.currentTarget, song) }, icon('download'), 'Download'),
        iconBtn('more', 'More actions', (e) => moreMenu(e.currentTarget, song, { onRemove: () => m.close() })))),
    h('div', { class: 'stack' },
      h('div', {}, h('div', { class: 'eyebrow' }, song.source === 'ai' ? 'Local AI song' : 'ZECOMPOSER song'), h('h2', {}, songTitle(song)), h('p', { class: 'muted', style: { margin: '6px 0 0' } }, songSubtitle(song))),
      h('div', { class: 'tags', style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } }, songTags(song).map((t) => h('span', { class: t.color ? 'tag c' : 'tag', style: t.color ? { '--c': t.color } : null }, t.text))),
      lyricsBox,
      status,
      mixerBox)),
  { label: songTitle(song), onClose: () => { closed = true; gone.abort(); unsub && unsub(); player.setMode('mix'); player.resetStemGains(); } });

  status.textContent = 'Preparing the audio…';
  renderSong(song, { signal: gone.signal, onProgress: (v) => { status.textContent = `Preparing the audio… ${Math.round(v * 100)}%`; } }).then((r) => {
    status.textContent = '';
    buildLyrics(r.lyricLines);
    buildMixer(r);
    if (stems && !closed) player.play(song, { stems: true });
  }).catch((e) => { if (!isAbortError(e)) status.textContent = 'Could not make the audio: ' + (e.message || e); });

  let lastOn = null;
  unsub = player.onPlayer((st) => {
    const mine = st.song && st.song.id === song.id;
    playBtn.replaceChildren(icon(mine && st.playing ? 'pause' : 'play'), mine && st.playing ? 'Pause' : 'Play');
    if (!mine || !lineEls.length) return;
    const l = player.lineAt(st.lyricLines, st.time);
    const el = l ? lineEls.find((x) => x._t.t === l.t) : null;
    if (el !== lastOn) {
      lastOn && lastOn.classList.remove('on');
      if (el) { el.classList.add('on'); const top = el.offsetTop - lyricsBox.clientHeight / 2; lyricsBox.scrollTo({ top, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); }
      lastOn = el;
    }
  });
}

window.addEventListener('zc:open-song', (e) => openSong(e.detail));
