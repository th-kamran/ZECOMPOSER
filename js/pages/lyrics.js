// Lyrics generator: two sets of lyrics from a theme, genre, mood and song
// structure. Written offline by the built-in writer, or by the optional local
// AI server (Ollama) when it is enabled, which also unlocks more languages.
// Each version can be edited, copied, downloaded or turned into a song.

import { h, icon, mount, seg, field, chip, toast, downloadBlob, safeFileName } from '../ui/dom.js';
import { navigate } from '../ui/router.js';
import { GENRES, MOODS } from '../core/theory.js';
import { writeLyrics } from '../core/lyrics.js';
import { titleCase } from '../core/prompt.js';
import { randomSeed } from '../core/rng.js';
import { getSettings } from '../store/settings.js';
import { LocalAI } from '../ai/local.js';

export const title = 'Lyrics generator';

const MAX_THEME = 200;
const MAX_LYRICS = 6000;
const MAX_TITLE = 120;
const AI_LANGUAGES = ['Nepali', 'Hindi', 'Spanish', 'French', 'Portuguese', 'Japanese', 'Korean'];
const STRUCTURES = {
  short: ['verse', 'chorus'],
  full: ['verse', 'chorus', 'verse', 'chorus', 'bridge', 'chorus'],
};
const THEME_IDEAS = ['Summer road trip', 'Missing home', 'Monsoon in Kathmandu', 'First love', 'Never giving up', 'City lights at night'];

// Form and last results survive navigation within the session.
const form = { theme: '', genre: 'pop', mood: 'happy', structure: 'full', language: 'English' };
let last = null; // { versions: [{ title, text }], via: 'offline' | 'ai', genre, mood, language }

const groupLabel = (text, id) => h('div', { id, style: { fontWeight: 600, fontSize: '13px', color: '#c7d2f5', marginBottom: '8px' } }, text);
const cleanText = (s, max) => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, max);

export function render(root) {
  const settings = getSettings();
  let alive = true;
  let busy = false;
  let aiCtrl = null;
  if (!GENRES[form.genre]) form.genre = 'pop';
  if (!MOODS[form.mood]) form.mood = 'happy';
  if (!settings.aiEnabled) form.language = 'English';

  // ---- panel ----
  const themeIn = h('input', { class: 'input', type: 'text', maxlength: MAX_THEME, placeholder: 'What is the song about?', value: form.theme, autocomplete: 'off' });
  const themeCount = h('div', { class: 'counter', 'aria-hidden': 'true' }, `${form.theme.length}/${MAX_THEME}`);
  themeIn.addEventListener('input', () => {
    form.theme = cleanText(themeIn.value, MAX_THEME);
    themeCount.textContent = `${form.theme.length}/${MAX_THEME}`;
  });
  themeIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') generate(); });
  const ideaChips = h('div', { class: 'chips', role: 'group', 'aria-label': 'Theme ideas' },
    THEME_IDEAS.map((idea) => chip(idea, false, () => { themeIn.value = form.theme = idea; themeCount.textContent = `${idea.length}/${MAX_THEME}`; themeIn.focus(); })));

  const genreChips = h('div', { class: 'chips', role: 'group', 'aria-labelledby': 'ly-genre' });
  const drawGenres = () => mount(genreChips, Object.entries(GENRES).map(([k, g]) => chip(g.name, form.genre === k, () => { form.genre = k; drawGenres(); genreChips.querySelector(`[aria-pressed="true"]`)?.focus(); }, g.color)));
  drawGenres();
  const moodChips = h('div', { class: 'chips', role: 'group', 'aria-labelledby': 'ly-mood' });
  const drawMoods = () => mount(moodChips, Object.entries(MOODS).map(([k, m]) => chip(m.name, form.mood === k, () => { form.mood = k; drawMoods(); moodChips.querySelector(`[aria-pressed="true"]`)?.focus(); })));
  drawMoods();

  const structSeg = seg([['short', 'Short'], ['full', 'Full']], form.structure, (v) => { form.structure = v; structHint.textContent = structText(); }, { label: 'Song structure' });
  const structText = () => (form.structure === 'short' ? 'Verse and chorus.' : 'Verse, chorus, verse, chorus, bridge, chorus.');
  const structHint = h('div', { class: 'hint' }, structText());

  const langs = ['English', ...(settings.aiEnabled ? AI_LANGUAGES : [])];
  if (!langs.includes(form.language)) form.language = 'English';
  const langSel = h('select', { class: 'input', onChange: (e) => { form.language = langs.includes(e.target.value) ? e.target.value : 'English'; } },
    langs.map((l) => h('option', { value: l }, l === 'English' ? 'English (built-in)' : `${l} (local AI server)`)));
  langSel.value = form.language;
  const langHint = settings.aiEnabled
    ? 'Languages other than English are written by your local AI server.'
    : h('span', {}, 'More languages, such as Nepali and Hindi, work with the optional ', h('a', { href: '#/help/ai' }, 'local AI server'), '.');

  const genBtn = h('button', { class: 'btn btn-accent create-btn', type: 'button', onClick: () => generate() });
  const setBtn = (b) => { genBtn.disabled = b; mount(genBtn, icon('pen'), b ? 'Writing…' : 'Write 2 versions', h('span', { class: 'credits' }, ' · free')); };
  setBtn(false);
  const status = h('div', { class: 'small muted', role: 'status', 'aria-live': 'polite' });

  // ---- results ----
  const results = h('div', { class: 'stack', 'aria-live': 'polite' });
  const empty = h('div', { class: 'empty' }, h('h3', {}, 'Your lyrics will appear here'),
    h('p', {}, 'Pick a theme, genre and mood, then press Write. You get two versions to compare and edit.'));

  function drawResults() {
    if (!last) { mount(results, empty); return; }
    const via = last.via === 'ai'
      ? h('span', { class: 'tag c', style: { '--c': '#16A34A' } }, icon('check', { size: 12 }), 'Written by your local AI server')
      : h('span', { class: 'tag' }, 'Written by the built-in writer');
    mount(results,
      h('div', { class: 'row' }, via, h('span', { class: 'tag' }, last.language), GENRES[last.genre] ? h('span', { class: 'tag c', style: { '--c': GENRES[last.genre].color } }, GENRES[last.genre].name) : null, MOODS[last.mood] ? h('span', { class: 'tag' }, MOODS[last.mood].name) : null),
      last.versions.map((v, i) => versionCard(v, i)),
      h('p', { class: 'small muted' }, 'Lyrics written here are yours to use.'));
  }

  function versionCard(v, i) {
    const letter = String.fromCharCode(65 + i);
    const tid = `ly-title-${i}`, lid = `ly-text-${i}`;
    const titleIn = h('input', { class: 'input', id: tid, type: 'text', maxlength: MAX_TITLE, value: v.title, onInput: (e) => { v.title = cleanText(e.target.value, MAX_TITLE); } });
    const ta = h('textarea', { class: 'input lyrics-edit', id: lid, rows: 16, maxlength: MAX_LYRICS, spellcheck: 'true', value: v.text });
    const count = h('div', { class: 'counter', 'aria-hidden': 'true' }, `${v.text.length}/${MAX_LYRICS}`);
    ta.addEventListener('input', () => { v.text = cleanText(ta.value, MAX_LYRICS); count.textContent = `${v.text.length}/${MAX_LYRICS}`; });

    const copy = async () => {
      const text = `${v.title}\n\n${v.text}`.trim();
      try {
        if (!navigator.clipboard?.writeText) throw new Error('no clipboard');
        await navigator.clipboard.writeText(text);
        toast('Lyrics copied', 'ok');
      } catch {
        // Fallback: select the text so the user can copy it, and try the old API.
        ta.focus(); ta.select();
        let ok = false;
        try { ok = document.execCommand && document.execCommand('copy'); } catch { ok = false; }
        toast(ok ? 'Lyrics copied' : 'Press Ctrl+C (or ⌘C) to copy the selected lyrics.', ok ? 'ok' : '');
      }
    };
    const download = () => {
      if (!v.text.trim()) { toast('These lyrics are empty.', 'error'); return; }
      const text = `${v.title || 'Untitled'}\n\n${v.text.trim()}\n`;
      downloadBlob(new Blob([text], { type: 'text/plain;charset=utf-8' }), `${safeFileName(v.title, 'lyrics')} - lyrics.txt`);
    };
    const makeSong = () => {
      if (!v.text.trim()) { toast('These lyrics are empty. Write something first.', 'error'); return; }
      navigate('#/create', { prefill: { mode: 'custom', lyrics: v.text.trim().slice(0, MAX_LYRICS), title: (v.title || '').trim().slice(0, MAX_TITLE), genre: last.genre, mood: last.mood, instrumental: false } });
    };

    return h('article', { class: 'card lyric-card', 'aria-label': `Version ${letter}` },
      h('div', { class: 'row spread', style: { marginBottom: '12px' } }, h('div', { class: 'eyebrow' }, `Version ${letter}`), h('span', { class: 'small muted' }, `${countLines(v.text)} lines`)),
      h('label', { class: 'field', for: tid }, h('span', {}, 'Title'), titleIn),
      h('div', { style: { marginTop: '12px' } }, h('label', { class: 'field', for: lid }, h('span', {}, 'Lyrics (you can edit them)'), ta), count),
      h('div', { class: 'row', style: { marginTop: '10px' } },
        h('button', { class: 'btn btn-accent btn-sm', type: 'button', onClick: makeSong }, icon('music'), 'Make a song with these'),
        h('button', { class: 'btn btn-sm', type: 'button', onClick: copy }, icon('copy'), 'Copy'),
        h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onClick: download }, icon('download'), 'Download .txt')));
  }

  // ---- generate ----
  async function generate() {
    if (busy) return;
    const theme = cleanText(themeIn.value, MAX_THEME).trim();
    const genre = GENRES[form.genre] ? form.genre : 'pop';
    const mood = MOODS[form.mood] ? form.mood : 'happy';
    const language = langs.includes(form.language) ? form.language : 'English';
    const structure = STRUCTURES[form.structure] || STRUCTURES.full;
    busy = true; setBtn(true);
    status.textContent = 'Writing…';
    try {
      let out = null;
      if (settings.aiEnabled) out = await tryAi({ theme, genre, mood, language });
      if (!alive) return;
      if (!out) {
        if (language !== 'English') toast(`${language} lyrics need your local AI server. Wrote English lyrics instead.`, '', 7000);
        out = { via: 'offline', language: 'English', versions: offline({ theme, genre, mood, structure }) };
      }
      last = { ...out, genre, mood };
      drawResults();
      status.textContent = 'Two versions are ready.';
      results.querySelector('.lyric-card textarea')?.scrollIntoView?.({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    } catch (e) {
      if (alive) { status.textContent = ''; toast(e.message || String(e), 'error'); }
    } finally {
      busy = false;
      if (alive) setBtn(false);
    }
  }

  function offline({ theme, genre, mood, structure }) {
    const topic = (theme || '').toLowerCase();
    const s1 = randomSeed();
    let s2 = randomSeed();
    if (s2 === s1) s2 = (s1 + 7919) >>> 0;
    return [s1, s2].map((seed) => {
      const w = writeLyrics({ topic, mood, seed, structure });
      return { title: (theme ? titleCase(theme) : w.title || GENRES[genre].name).slice(0, MAX_TITLE), text: w.text.slice(0, MAX_LYRICS) };
    });
  }

  async function tryAi({ theme, genre, mood, language }) {
    let ai;
    try { ai = new LocalAI(settings.aiUrl, settings.aiToken); } catch (e) { toast(`Local AI server: ${String(e.message).replace(/[.?!\s]+$/, '')}. Using the built-in writer.`, 'error', 7000); return null; }
    aiCtrl = new AbortController();
    try {
      status.textContent = 'Checking your local AI server…';
      const health = await ai.health({ signal: aiCtrl.signal });
      if (!health.capabilities?.lyrics) {
        if (language !== 'English') toast('The lyrics model is not installed on your local AI server.', 'error', 7000);
        return null;
      }
      status.textContent = 'Your local AI server is writing… this can take a minute.';
      const res = await ai.lyrics({ theme: theme || `${GENRES[genre].name} song`, genre: GENRES[genre].name, mood: MOODS[mood].name, language }, { signal: aiCtrl.signal });
      const versions = res.versions.map((t) => cleanText(t, MAX_LYRICS).trim()).filter(Boolean).slice(0, 2);
      if (!versions.length) throw new Error('the server returned empty lyrics');
      const base = theme ? titleCase(theme) : GENRES[genre].name;
      return { via: 'ai', language, versions: versions.map((text) => ({ title: base.slice(0, MAX_TITLE), text })) };
    } catch (e) {
      if (!alive || e.name === 'AbortError') return null;
      toast(`Local AI server: ${String(e.message || e).replace(/[.?!\s]+$/, '')}. Using the built-in writer instead.`, 'error', 8000);
      return null;
    } finally {
      aiCtrl = null;
    }
  }

  drawResults();
  mount(root,
    h('div', { class: 'page-head' }, h('div', {}, h('div', { class: 'eyebrow' }, 'Write'), h('h1', {}, 'Lyrics ', h('span', { class: 'em' }, 'generator')),
      h('p', { class: 'muted' }, 'Two sets of lyrics from a theme, with verses, chorus and bridge. Edit them, then turn them into a song.'))),
    h('div', { class: 'studio' },
      h('section', { class: 'panel', 'aria-label': 'Lyrics settings' }, h('div', { class: 'stack' },
        h('h2', {}, 'New lyrics'),
        h('div', {}, h('label', { class: 'field' }, h('span', {}, 'Theme or topic'), themeIn), themeCount),
        h('div', {}, h('div', { class: 'small muted', style: { marginBottom: '8px' } }, 'Ideas'), ideaChips),
        h('div', {}, groupLabel('Genre', 'ly-genre'), genreChips),
        h('div', {}, groupLabel('Mood', 'ly-mood'), moodChips),
        h('div', {}, groupLabel('Structure'), structSeg, structHint),
        field('Language', langSel, langHint),
        genBtn, status)),
      h('section', { 'aria-label': 'Your lyrics' },
        h('div', { class: 'results-head' }, h('h3', {}, 'Your lyrics'), h('a', { href: '#/create', class: 'small' }, 'Go to Create →')),
        results)));

  return () => { alive = false; if (aiCtrl) aiCtrl.abort(); };
}

function countLines(text) {
  return String(text || '').split('\n').filter((l) => l.trim() && !/^\[.*\]$/.test(l.trim())).length;
}
