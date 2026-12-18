// App shell: routes, home page and shared-song page. Pages live in
// js/pages/*.js and export render(root, args, state) -> optional cleanup.

import { h, icon, mount, toast } from './ui/dom.js';
import { parseHash, takeState, navigate } from './ui/router.js';
import { drawCover } from './media/art.js';
import { GENRES } from './core/theory.js';
import { decodeShare } from './store/share.js';
import { makeSong } from './ui/songs.js';
import { songRow } from './ui/songcard.js';
import { saveSong } from './store/library.js';
import * as player from './ui/player.js';
import { initPwa } from './pwa.js';

const PAGES = {
  create: () => import('./pages/create.js'),
  lyrics: () => import('./pages/lyrics.js'),
  stems: () => import('./pages/stems.js'),
  video: () => import('./pages/video.js'),
  sfx: () => import('./pages/sfx.js'),
  library: () => import('./pages/library.js'),
  explore: () => import('./pages/explore.js'),
  help: () => import('./pages/help.js'),
  settings: () => import('./pages/settings.js'),
};
const TITLES = { home: 'Free AI music studio', create: 'Create', lyrics: 'Lyrics generator', stems: 'Stems & vocal remover', video: 'Lyric video', sfx: 'Sound effects', library: 'Library', explore: 'Explore', help: 'Help', settings: 'Settings', s: 'Shared song' };

const main = document.getElementById('main');
let cleanup = null;
let routeToken = 0;

async function route() {
  const parsed = parseHash();
  // Route names come from the URL: only real pages count ("#/constructor" is not one).
  const name = parsed.name === 'home' || parsed.name === 's' || Object.hasOwn(PAGES, parsed.name) ? parsed.name : '404';
  const { args } = parsed;
  const state = takeState();
  const token = ++routeToken;
  if (cleanup) { try { cleanup(); } catch { /* ignore */ } cleanup = null; }
  for (const a of document.querySelectorAll('.nav-links a')) {
    const on = a.getAttribute('href') === `#/${name}`;
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  // On phones the section links scroll sideways: bring the current one into view.
  const links = document.querySelector('.nav-links');
  const current = links?.querySelector('[aria-current="page"]');
  if (current && links.scrollWidth > links.clientWidth) {
    const lr = links.getBoundingClientRect(), cr = current.getBoundingClientRect();
    if (cr.left < lr.left || cr.right > lr.right - 24) links.scrollLeft += cr.left - lr.left - (lr.width - cr.width) / 2;
  }
  document.title = `${(Object.hasOwn(TITLES, name) && TITLES[name]) || 'Page not found'} · ZECOMPOSER`;
  const page = h('div', { class: 'page' });
  mount(main, page);
  window.scrollTo(0, 0);
  try {
    if (name === 'home') cleanup = home(page);
    else if (name === 's') { const c = await shared(page, args); if (token !== routeToken) { if (typeof c === 'function') c(); return; } cleanup = c; }
    else if (PAGES[name]) {
      const mod = await PAGES[name]();
      if (token !== routeToken) return;
      const c = (await mod.render(page, args, state)) || null;
      if (token !== routeToken) { if (typeof c === 'function') c(); return; }
      cleanup = c;
    } else {
      mount(page, h('div', { class: 'empty' }, h('h1', {}, 'Page not found'), h('a', { href: '#/' }, 'Go home')));
    }
  } catch (e) {
    console.error(e);
    mount(page, h('div', { class: 'empty' }, h('h1', {}, 'Something went wrong'), h('p', {}, e.message || String(e)), h('a', { href: '#/' }, 'Go home')));
  }
  if (state?.focus !== false) main.focus({ preventScroll: true });
}

// ---------------- home ----------------
function cover(genre, seed, title) {
  const c = document.createElement('canvas');
  drawCover(c, { title, subtitle: 'ZECOMPOSER', genre, seed, color: GENRES[genre].color, size: 520 });
  c.setAttribute('aria-hidden', 'true');
  return c;
}

function home(root) {
  const input = h('input', { type: 'text', maxlength: 500, placeholder: 'A happy pop song about summer road trips…', 'aria-label': 'Describe your song' });
  const go = () => navigate('#/create', { prefill: { mode: 'simple', prompt: input.value.trim() } });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  const feature = (ico, t, p, href, cta) => h('a', { class: 'card feature-card', href, style: { color: 'inherit', textDecoration: 'none' } },
    h('div', { class: 'ico' }, icon(ico)), h('h3', {}, t), h('p', {}, p), h('span', { class: 'go' }, cta + ' →'));
  mount(root,
    h('section', { class: 'hero' },
      h('div', {},
        h('div', { class: 'eyebrow' }, 'Free · no sign-up · runs in your browser'),
        h('h1', {}, 'Make your next ', h('span', { class: 'em' }, 'song'), ' in seconds.'),
        h('p', { class: 'lead' }, 'Describe a song, or write your own lyrics, and ZECOMPOSER composes it with singing, drums, bass and melody. Then split stems, make a lyric video or export MIDI. All of it is free.'),
        h('div', { class: 'prompt-box' }, input, h('button', { class: 'btn btn-dark', type: 'button', onClick: go }, icon('wand'), 'Create')),
        h('div', { class: 'stats' },
          h('div', {}, h('b', {}, '19'), h('span', { class: 'muted small' }, 'genres, including Nepali folk')),
          h('div', {}, h('b', {}, '5'), h('span', { class: 'muted small' }, 'stems per song')),
          h('div', {}, h('b', {}, '0'), h('span', { class: 'muted small' }, 'cost, no credits, no sign-up')))),
      h('div', { class: 'hero-art', 'aria-hidden': 'true' },
        h('div', { class: 'stack-card' }, cover('lofi', 11, 'Monsoon Evenings')),
        h('div', { class: 'stack-card' }, cover('folk', 7, 'Himalayan Morning')),
        h('div', { class: 'stack-card' }, cover('synthwave', 23, 'Neon Drive')))),
    h('section', { class: 'section' },
      h('div', { class: 'section-head' }, h('div', { class: 'eyebrow' }, 'Everything in one studio'), h('h2', {}, 'All the tools, ', h('span', { class: 'em' }, 'free'), '.')),
      h('div', { class: 'grid cols-3' },
        feature('music', 'AI song maker', 'Simple or custom mode, with vocals or instrumental, 19 genres and 10 moods. Two versions every time.', '#/create', 'Create a song'),
        feature('pen', 'Lyrics generator', 'Get two sets of lyrics with verses, chorus and bridge from a theme, then turn them into a song.', '#/lyrics', 'Write lyrics'),
        feature('layers', 'Vocal remover & stems', 'Split any song into vocals and instrumental, or drums, bass, vocals and other parts.', '#/stems', 'Split a song'),
        feature('video', 'Lyric video maker', 'Turn a song into a vertical or wide video with moving lyrics and a spectrum.', '#/video', 'Make a video'),
        feature('bolt', 'Sound effects', 'Thirty kinds of effects, from lasers and rain to footsteps and applause, from a text description.', '#/sfx', 'Make sounds'),
        feature('download', 'Export anything', 'MP3, WAV, MIDI, stems ZIP, cover art, lyrics and a certificate of creation.', '#/library', 'Open library'))),
    h('section', { class: 'section steps' },
      h('div', { class: 'section-head' }, h('div', { class: 'eyebrow' }, 'How it works'), h('h2', {}, 'Three steps to a ', h('span', { class: 'em' }, 'finished'), ' track.')),
      h('div', { class: 'grid cols-3' },
        h('div', { class: 'card' }, h('h3', {}, 'Describe it'), h('p', { class: 'muted' }, 'Type an idea, or switch to Custom to write lyrics and choose genre, mood, tempo and key.')),
        h('div', { class: 'card' }, h('h3', {}, 'Listen to two versions'), h('p', { class: 'muted' }, 'Each click makes two songs. Extend, remix or cover the one you like in another genre.')),
        h('div', { class: 'card' }, h('h3', {}, 'Download and share'), h('p', { class: 'muted' }, 'Export audio, stems and MIDI, make a lyric video, or send a link that plays the same song.')))),
    h('section', { class: 'section' },
      h('div', { class: 'panel' },
        h('div', { class: 'row spread' },
          h('div', {}, h('div', { class: 'eyebrow', style: { color: '#9fb0dc' } }, 'For studios'), h('h2', { style: { color: '#fff', marginTop: '6px' } }, 'Want real AI vocals? Run it on your own computer.'),
            h('p', { class: 'muted', style: { maxWidth: '60ch' } }, 'Connect the optional ZECOMPOSER AI server with free open models (ACE-Step songs, Demucs stems, lyrics with Ollama). No accounts and no fees.')),
          h('a', { class: 'btn btn-accent', href: '#/help/ai' }, 'Set it up')))));
  return null;
}

// ---------------- shared link ----------------
async function shared(root, args) {
  const data = args.join('/');
  let spec;
  try { spec = await decodeShare(data); }
  catch (e) { mount(root, h('div', { class: 'empty' }, h('h1', {}, 'This link could not be opened'), h('p', {}, e.message), h('a', { class: 'btn btn-dark', href: '#/create' }, 'Make your own song'))); return null; }
  const song = makeSong(spec);
  const row = songRow(song, { list: () => [song] });
  const saveBtn = h('button', { class: 'btn btn-dark', type: 'button', onClick: async () => {
    try { await saveSong(song); toast('Saved to your library', 'ok'); saveBtn.disabled = true; } catch (e) { toast(e.message, 'error'); }
  } }, icon('plus'), 'Save to my library');
  mount(root,
    h('div', { class: 'page-head' }, h('div', {}, h('div', { class: 'eyebrow' }, 'Shared with you'), h('h1', {}, 'Someone made you a ', h('span', { class: 'em' }, 'song')),
      h('p', { class: 'muted' }, 'This link holds the song settings. Your browser composes the audio, so nothing was uploaded.'))),
    h('div', { class: 'stack', style: { maxWidth: '760px' } }, row,
      h('div', { class: 'row' }, h('button', { class: 'btn btn-accent', type: 'button', onClick: () => player.play(song) }, icon('play'), 'Play'), saveBtn,
        h('a', { class: 'btn', href: '#/create' }, 'Make your own'))));
  // A song can be ten minutes long, so nothing is rendered until Play is
  // pressed. The player does the render; the row shows its progress.
  return player.onPlayer((st) => {
    if (st.song?.id === song.id) row.setProgress(st.loading ? Math.max(0.01, player.progressHint) : 1);
  });
}

window.addEventListener('hashchange', route);
window.addEventListener('unhandledrejection', (e) => {
  const msg = e.reason && (e.reason.message || String(e.reason));
  if (msg && e.reason?.name !== 'AbortError') toast(msg, 'error', 7000);
});
route();
// Offline copy, update prompt and the offline pill (see sw.js).
initPwa();
