// Lyric video: records a song from the library as a video with its cover,
// moving lyrics and a spectrum (js/media/video.js). Vertical for Shorts,
// Reels and TikTok, square, or wide. Recording runs in real time.

import { h, icon, mount, seg, field, toast, downloadBlob, safeFileName, fmtTime, progressBar } from '../ui/dom.js';
import { songTitle, songSubtitle, coverCanvas, renderSong } from '../ui/songs.js';
import * as player from '../ui/player.js';
import { listSongs } from '../store/library.js';
import { getSettings } from '../store/settings.js';
import { recordLyricVideo, pickVideoMime } from '../media/video.js';

export const title = 'Lyric video';

const SHAPES = {
  vertical: { w: 1080, h: 1920, label: 'Vertical', note: '1080×1920 · Shorts, Reels, TikTok' },
  square: { w: 1080, h: 1080, label: 'Square', note: '1080×1080 · Instagram feed' },
  wide: { w: 1920, h: 1080, label: 'Wide', note: '1920×1080 · YouTube' },
};
const prefs = { shape: 'vertical', fps: 30 };

const groupLabel = (text, id) => h('div', { id, style: { fontWeight: 600, fontSize: '13px', color: '#c7d2f5', marginBottom: '8px' } }, text);

export function render(root, args) {
  const settings = getSettings();
  let alive = true;
  let songs = [];
  let song = null;
  let job = null; // AbortController
  let videoUrl = null;
  const wantedId = typeof args?.[0] === 'string' && /^[a-z0-9]{1,64}$/i.test(args[0]) ? args[0] : null;
  const supported = typeof MediaRecorder === 'function' && typeof HTMLCanvasElement !== 'undefined' && typeof HTMLCanvasElement.prototype.captureStream === 'function';

  // ---- panel ----
  const songBox = h('div');
  const shapeNote = h('div', { class: 'hint' }, SHAPES[prefs.shape].note);
  const shapeSeg = seg(Object.entries(SHAPES).map(([k, s]) => [k, s.label]), prefs.shape, (v) => { prefs.shape = v; shapeNote.textContent = SHAPES[v].note; drawPreview(); }, { label: 'Orientation' });
  const fpsSeg = seg([[24, '24 fps'], [30, '30 fps']], prefs.fps, (v) => { prefs.fps = v; }, { label: 'Frame rate' });
  const recBtn = h('button', { class: 'btn btn-accent create-btn', type: 'button', onClick: () => record() }, icon('video'), 'Record video');
  const progText = h('div', { class: 'small', role: 'status', 'aria-live': 'polite' });
  const bar = progressBar();
  bar.setAttribute('aria-label', 'Recording progress');
  const cancelBtn = h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onClick: () => job && job.abort() }, icon('close'), 'Cancel');
  const progBox = h('div', { class: 'stack', hidden: true }, h('div', { class: 'row spread' }, progText, cancelBtn), bar,
    h('p', { class: 'hint', style: { margin: '8px 0 0' } }, 'This records in real time: a 3-minute song takes about 3 minutes. Keep this tab open and visible.'));

  // ---- right side ----
  const previewBox = h('div');
  const outBox = h('div', { 'aria-live': 'polite' });

  function setBusy(b) {
    progBox.hidden = !b;
    recBtn.disabled = b || !song || !supported;
    for (const el of [...songBox.querySelectorAll('select'), ...shapeSeg.querySelectorAll('button'), ...fpsSeg.querySelectorAll('button')]) el.disabled = b;
    if (b) { bar.set(0); progText.textContent = 'Preparing the audio…'; }
  }

  function drawSongs() {
    if (!songs.length) {
      mount(songBox, h('div', { class: 'muted small' }, 'Your library is empty. ', h('a', { href: '#/create', style: { color: '#ffb59c' } }, 'Make a song'), ' first, then come back.'));
      return;
    }
    const sel = h('select', { class: 'input', onChange: (e) => { song = songs.find((s) => s.id === e.target.value) || null; clearOutput(); drawSongs(); drawPreview(); setBusy(false); } },
      h('option', { value: '' }, 'Choose a song…'),
      songs.map((s) => h('option', { value: s.id }, songTitle(s))));
    sel.value = song ? song.id : '';
    mount(songBox, field('Song', sel, song ? songSubtitle(song) : 'Pick a song from your library.'));
  }

  function lyricCount(s) {
    if (!s || s.spec.instrumental) return 0;
    return String(s.spec.lyrics || '').split('\n').filter((l) => l.trim() && !/^\[.*\]$/.test(l.trim())).length;
  }

  function drawPreview() {
    if (!song) {
      mount(previewBox, h('div', { class: 'empty' }, h('h3', {}, 'Choose a song'), h('p', {}, 'Your lyric video uses the song’s cover, title and lyrics, with a moving spectrum.')));
      return;
    }
    const S = SHAPES[prefs.shape];
    const n = lyricCount(song);
    const frame = h('div', { class: `vframe ${prefs.shape}`, style: { aspectRatio: `${S.w} / ${S.h}` }, 'aria-hidden': 'true' },
      coverCanvas(song, 512),
      h('div', { class: 'vframe-text' }, h('b', {}, songTitle(song)), h('span', {}, settings.artist || 'ZECOMPOSER')));
    mount(previewBox, h('div', { class: `card video-preview ${prefs.shape}` },
      frame,
      h('div', { class: 'stack', style: { minWidth: 0 } },
        h('div', { class: 'eyebrow' }, 'Preview'),
        h('h3', { class: 'tool-ellipsis' }, songTitle(song)),
        h('div', { class: 'row' },
          h('span', { class: 'tag' }, S.label),
          song.duration ? h('span', { class: 'tag' }, fmtTime(song.duration)) : null,
          h('span', { class: 'tag' }, song.spec.instrumental ? 'Instrumental' : `${n} lyric line${n === 1 ? '' : 's'}`)),
        h('p', { class: 'small muted', style: { margin: 0 } }, song.spec.instrumental
          ? 'This song is instrumental, so the video shows the title, cover and spectrum without lyrics.'
          : 'Each lyric line appears in time with the music, with a word-by-word highlight.'),
        supported ? null : h('p', { class: 'tool-warn', style: { margin: 0 } }, 'This browser cannot record video. Try a recent Chrome, Edge, Firefox or Safari.'))));
  }

  function clearOutput() {
    if (videoUrl) { URL.revokeObjectURL(videoUrl); videoUrl = null; }
    outBox.replaceChildren();
  }

  async function record() {
    if (job || !song || !supported) return;
    const s = song;
    const S = SHAPES[prefs.shape] || SHAPES.vertical;
    const fps = prefs.fps === 24 ? 24 : 30;
    // Get the AudioContext inside the click so the browser allows audio.
    let ctx;
    try { ctx = player.getContext(); } catch (e) { toast('Audio is not available in this browser: ' + (e.message || e), 'error'); return; }
    player.pause();
    clearOutput();
    const ctrl = new AbortController();
    job = ctrl;
    setBusy(true);
    try {
      const r = await renderSong(s, { onProgress: (v) => { if (alive && job === ctrl) { bar.set(v * 0.05); progText.textContent = `Preparing the audio… ${Math.round(v * 100)}%`; } }, signal: ctrl.signal });
      if (!alive || ctrl.signal.aborted) throw abortErr();
      if (!r.mix || !r.mix[0] || !r.mix[0].length) throw new Error('This song has no audio.');
      const buf = ctx.createBuffer(2, r.mix[0].length, r.sampleRate);
      buf.copyToChannel(r.mix[0], 0);
      buf.copyToChannel(r.mix[1] || r.mix[0], 1);
      player.pause();
      const dur = buf.duration;
      progText.textContent = `Recording… 0:00 / ${fmtTime(dur)}`;
      const out = await recordLyricVideo({
        audioBuffer: buf,
        lyricLines: s.spec.instrumental ? [] : (r.lyricLines || []),
        title: songTitle(s),
        subtitle: settings.artist || 'ZECOMPOSER',
        coverCanvas: coverCanvas(s, 768),
        width: S.w, height: S.h, fps,
        audioContext: ctx,
        signal: ctrl.signal,
        onProgress: (v) => { if (alive && job === ctrl) { bar.set(0.05 + v * 0.95); progText.textContent = v >= 1 ? 'Finishing the file…' : `Recording… ${fmtTime(v * dur)} / ${fmtTime(dur)}`; } },
      });
      if (!alive) return;
      showVideo(s, out, S);
      toast('Your lyric video is ready', 'ok');
    } catch (e) {
      if (!alive) return;
      if (e && e.name === 'AbortError') toast('Recording cancelled');
      else toast(e.message || String(e), 'error', 9000);
    } finally {
      if (job === ctrl) job = null;
      if (alive) setBusy(false);
    }
  }

  function showVideo(s, out, S) {
    clearOutput();
    videoUrl = URL.createObjectURL(out.blob);
    const name = `${safeFileName(songTitle(s), 'zecomposer')} - lyric video.${out.extension}`;
    const vid = h('video', { class: `video-out ${prefs.shape}`, controls: true, playsinline: true, preload: 'metadata', src: videoUrl, 'aria-label': `Lyric video for ${songTitle(s)}` });
    vid.addEventListener('play', () => player.pause());
    const webm = /webm/i.test(out.mimeType);
    mount(outBox, h('div', { class: 'card stack', style: { marginTop: '16px' } },
      h('div', { class: 'row spread' },
        h('div', {}, h('div', { class: 'eyebrow' }, 'Your video'), h('h3', {}, `${S.label} · ${out.extension.toUpperCase()} · ${fmtSize(out.blob.size)}`)),
        h('button', { class: 'btn btn-dark', type: 'button', onClick: () => downloadBlob(out.blob, name) }, icon('download'), 'Download video')),
      h('div', { class: 'video-wrap' }, vid),
      webm ? h('p', { class: 'small muted', style: { margin: 0 } }, 'This video is WebM. Some phones and apps need MP4; Chrome and Edge usually record MP4, so try one of those if your app refuses the file.') : null));
  }

  // ---- layout ----
  setBusy(false);
  drawSongs();
  drawPreview();
  mount(root,
    h('div', { class: 'page-head' }, h('div', {}, h('div', { class: 'eyebrow' }, 'Share'), h('h1', {}, 'Lyric ', h('span', { class: 'em' }, 'video')),
      h('p', { class: 'muted' }, 'Turn a song into a video with moving lyrics and a spectrum, ready for Shorts, Reels or YouTube.'))),
    h('div', { class: 'studio' },
      h('section', { class: 'panel', 'aria-label': 'Video settings' }, h('div', { class: 'stack' },
        h('h2', {}, 'New video'),
        songBox,
        h('div', {}, groupLabel('Orientation'), shapeSeg, shapeNote),
        h('div', {}, groupLabel('Frame rate'), fpsSeg, h('div', { class: 'hint' }, '30 fps is smoother; 24 fps makes a smaller file.')),
        recBtn, progBox,
        supported && !pickVideoMime() ? h('div', { class: 'hint' }, 'Your browser will pick its own video format.') : null)),
      h('section', { 'aria-label': 'Video preview' },
        h('div', { class: 'results-head' }, h('h3', {}, 'Preview'), h('a', { href: '#/library', class: 'small' }, 'Open library →')),
        previewBox, outBox)));

  listSongs().then((all) => {
    if (!alive) return;
    songs = all.filter((s) => s && s.kind !== 'sfx' && (s.source !== 'ai' || s.audio));
    if (wantedId) {
      song = songs.find((s) => s.id === wantedId) || null;
      if (!song) toast('That song is not in your library.', 'error');
    }
    drawSongs();
    drawPreview();
    setBusy(false);
  }).catch((e) => { if (alive) toast('Could not open your library: ' + (e.message || e), 'error'); });

  return () => {
    alive = false;
    if (job) job.abort();
    job = null;
    const v = outBox.querySelector('video');
    if (v) { try { v.pause(); v.removeAttribute('src'); v.load(); } catch { /* ignore */ } }
    if (videoUrl) { URL.revokeObjectURL(videoUrl); videoUrl = null; }
  };
}

function abortErr() {
  try { return new DOMException('Cancelled', 'AbortError'); } catch { const e = new Error('Cancelled'); e.name = 'AbortError'; return e; }
}
function fmtSize(bytes) {
  return bytes > 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
