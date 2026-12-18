// Library page: every song saved in this browser. Search, filter, sort,
// back up to a JSON file, restore from one, or clear everything.

import { h, icon, mount, toast, confirmDialog, downloadBlob, chip } from '../ui/dom.js';
import { songRow } from '../ui/songcard.js';
import * as player from '../ui/player.js';
import { listSongs, clearLibrary, exportLibrary, importLibrary, onChange, isPersistent } from '../store/library.js';
import { cleanSpec } from '../store/share.js';
import { GENRES, MOODS } from '../core/theory.js';

export const title = 'Library';

const PAGE = 60;
const MAX_BACKUP = 20 * 1024 * 1024;

const FILTERS = [
  ['all', 'All'],
  ['fav', 'Favourites'],
  ['vocals', 'Vocals'],
  ['inst', 'Instrumental'],
  ['ai', 'Local AI'],
];
const SORTS = [
  ['new', 'Newest'],
  ['old', 'Oldest'],
  ['title', 'Title A–Z'],
  ['long', 'Longest'],
];

// The view survives navigation within the session, like the Create form.
const view = { query: '', filter: 'all', genre: '', sort: 'new' };

const fold = (s) => String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

function haystack(song) {
  const s = song.spec || {};
  return fold([s.title, s.lyrics, GENRES[s.genre]?.name, MOODS[s.mood]?.name, s.style, s.topic, song.label].filter(Boolean).join('\n'));
}

function passes(song, words) {
  const s = song.spec || {};
  if (view.filter === 'fav' && !song.favorite) return false;
  if (view.filter === 'vocals' && s.instrumental) return false;
  if (view.filter === 'inst' && !s.instrumental) return false;
  if (view.filter === 'ai' && song.source !== 'ai') return false;
  if (view.genre && s.genre !== view.genre) return false;
  if (words.length) {
    const text = haystack(song);
    if (!words.every((w) => text.includes(w))) return false;
  }
  return true;
}

function sorter(a, b) {
  const byNew = (b.createdAt || 0) - (a.createdAt || 0);
  if (view.sort === 'old') return -byNew;
  if (view.sort === 'title') return collator.compare(a.spec?.title || 'Untitled', b.spec?.title || 'Untitled') || byNew;
  if (view.sort === 'long') return (Number(b.duration) || -1) - (Number(a.duration) || -1) || byNew;
  return byNew;
}

const plural = (n, one, many = one + 's') => `${n.toLocaleString()} ${n === 1 ? one : many}`;

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function render(root) {
  let all = [];
  let visible = [];
  let shown = PAGE;
  let loaded = false;
  let alive = true;
  const rows = new Map(); // id -> { row, stamp }
  const timers = new Set();
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); fn(); }, ms); timers.add(t); return t; };

  // ---------- toolbar ----------
  const search = h('input', {
    class: 'input', type: 'search', maxlength: 200, placeholder: 'Search titles, lyrics or genres', 'aria-label': 'Search your library',
    value: view.query, autocomplete: 'off', spellcheck: 'false',
  });
  let searchTimer = 0;
  search.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = later(() => { view.query = search.value; shown = PAGE; draw(); }, 140);
  });
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && search.value) { e.preventDefault(); search.value = ''; view.query = ''; shown = PAGE; draw(); }
  });

  const filterChips = h('div', { class: 'chips', role: 'group', 'aria-label': 'Show' });
  const drawChips = () => mount(filterChips, FILTERS.map(([k, label]) => chip(label, view.filter === k, () => {
    view.filter = k; shown = PAGE; drawChips(); draw();
  })));
  drawChips();

  const genreSel = h('select', { class: 'input', 'aria-label': 'Genre', onChange: () => { view.genre = genreSel.value; shown = PAGE; draw(); } });
  const drawGenreOptions = () => {
    const counts = {};
    for (const s of all) { const g = s.spec?.genre; if (g) counts[g] = (counts[g] || 0) + 1; }
    const keys = Object.keys(GENRES).filter((k) => counts[k] || k === view.genre);
    mount(genreSel, h('option', { value: '' }, 'All genres'),
      keys.map((k) => h('option', { value: k }, `${GENRES[k].name} (${counts[k] || 0})`)));
    genreSel.value = view.genre;
  };

  const sortSel = h('select', { class: 'input', 'aria-label': 'Sort by', onChange: () => { view.sort = sortSel.value; shown = PAGE; draw(); } },
    SORTS.map(([k, label]) => h('option', { value: k }, label)));
  sortSel.value = view.sort;

  const toolbar = h('div', { class: 'card lib-toolbar' },
    h('div', { class: 'lib-search' }, search),
    h('div', { class: 'lib-filters' },
      filterChips,
      h('div', { class: 'lib-selects' },
        h('label', { class: 'lib-select' }, h('span', { class: 'sr-only' }, 'Genre'), genreSel),
        h('label', { class: 'lib-select' }, h('span', { class: 'sr-only' }, 'Sort by'), sortSel))));

  // ---------- actions ----------
  const fileIn = h('input', { type: 'file', accept: '.json,application/json', class: 'sr-only', tabindex: '-1', 'aria-hidden': 'true' });
  const backupBtn = h('button', { class: 'btn btn-sm', type: 'button', onClick: backup }, icon('download'), 'Back up library');
  const restoreBtn = h('button', { class: 'btn btn-sm', type: 'button', onClick: () => fileIn.click() }, icon('upload'), 'Restore from backup');
  const clearBtn = h('button', { class: 'btn btn-sm btn-ghost lib-danger', type: 'button', onClick: clearAll }, icon('trash'), 'Clear library');
  fileIn.addEventListener('change', () => { const f = fileIn.files && fileIn.files[0]; fileIn.value = ''; if (f) restore(f); });

  async function backup() {
    backupBtn.disabled = true;
    try {
      const json = await exportLibrary();
      downloadBlob(new Blob([json], { type: 'application/json' }), `zecomposer-library-${today()}.json`);
      const ai = all.filter((s) => s.source === 'ai').length;
      toast(ai ? `Backup saved. Audio from ${plural(ai, 'local AI song')} is not included.` : 'Backup saved.', 'ok');
    } catch (e) {
      toast('Could not make the backup: ' + (e.message || e), 'error');
    } finally { backupBtn.disabled = !all.length; }
  }

  async function restore(file) {
    if (!/\.json$/i.test(file.name || '') && file.type && !/json/i.test(file.type)) { toast('Choose a .json backup file made by ZECOMPOSER.', 'error'); return; }
    if (file.size > MAX_BACKUP) { toast('That backup file is too large (the limit is 20 MB).', 'error'); return; }
    restoreBtn.disabled = true;
    const t = toast('Restoring your songs…', '', 600000);
    try {
      const text = await file.text();
      const n = await importLibrary(text, cleanSpec);
      t.remove();
      toast(n ? `Restored ${plural(n, 'song')}.` : 'That backup had no songs in it.', n ? 'ok' : '');
    } catch (e) {
      t.remove();
      toast(e.message || String(e), 'error', 7000);
    } finally { restoreBtn.disabled = false; }
  }

  async function clearAll() {
    if (!all.length) return;
    const ok = await confirmDialog(`Delete all ${plural(all.length, 'song')} from this browser? This cannot be undone.`, { ok: 'Delete all', danger: true });
    if (!ok) return;
    const cur = player.currentSong();
    if (cur && all.some((s) => s.id === cur.id)) player.unload(cur.id);
    try { await clearLibrary(); toast('Your library is empty now.'); }
    catch (e) { toast('Could not clear the library: ' + (e.message || e), 'error'); }
  }

  // ---------- list ----------
  const warn = h('div', { class: 'lib-warn', role: 'note', hidden: true }, icon('help'),
    h('span', {}, 'Your browser is blocking storage, so songs will be lost when you close this tab. Use “Back up library” to keep them.'));
  const countLine = h('p', { class: 'small muted lib-count', 'aria-live': 'polite' });
  const list = h('div', { class: 'song-list' });
  const moreBtn = h('button', { class: 'btn btn-ghost', type: 'button', onClick: () => { shown += PAGE; draw(); } });
  const moreWrap = h('div', { class: 'lib-more', hidden: true }, moreBtn);

  function rowFor(song) {
    const stamp = `${song.updatedAt || 0}|${song.favorite ? 1 : 0}|${song.duration || 0}`;
    const hit = rows.get(song.id);
    if (hit && hit.stamp === stamp) return hit.row;
    const row = songRow(song, {
      list: () => visible,
      onRemove: (x) => {
        all = all.filter((s) => s.id !== x.id);
        rows.delete(x.id);
        draw();
      },
    });
    rows.set(song.id, { row, stamp });
    return row;
  }

  function clearFilters() {
    view.query = ''; view.filter = 'all'; view.genre = ''; shown = PAGE;
    search.value = ''; drawChips(); draw();
  }

  function draw() {
    if (!alive) return;
    const words = fold(view.query).split(/\s+/).filter(Boolean);
    drawGenreOptions();
    visible = all.filter((s) => passes(s, words)).sort(sorter);
    const page = visible.slice(0, shown);
    const filtering = words.length || view.filter !== 'all' || view.genre;

    backupBtn.disabled = !all.length;
    clearBtn.disabled = !all.length;
    toolbar.hidden = !all.length;

    if (!loaded) { countLine.textContent = 'Loading your songs…'; return; }
    if (!all.length) {
      countLine.textContent = '';
      mount(list, h('div', { class: 'empty' },
        h('h2', {}, 'No songs yet'),
        h('p', {}, 'Songs you make are saved here, in this browser. You can also restore a backup.'),
        h('a', { class: 'btn btn-dark', href: '#/create', style: { marginTop: '8px' } }, icon('wand'), 'Create your first song')));
      moreWrap.hidden = true;
      return;
    }
    if (!visible.length) {
      countLine.textContent = `No matches among ${plural(all.length, 'song')}`;
      mount(list, h('div', { class: 'empty' },
        h('h2', {}, 'No songs match'),
        h('p', {}, view.query.trim() ? `Nothing matches “${view.query.trim().slice(0, 80)}” with these filters.` : 'No songs match these filters.'),
        h('button', { class: 'btn btn-dark', type: 'button', style: { marginTop: '8px' }, onClick: clearFilters }, 'Clear search and filters')));
      moreWrap.hidden = true;
      return;
    }
    countLine.textContent = filtering
      ? `${plural(visible.length, 'song')} of ${all.length.toLocaleString()}${page.length < visible.length ? ` · showing ${page.length.toLocaleString()}` : ''}`
      : `${plural(all.length, 'song')}${page.length < visible.length ? ` · showing ${page.length.toLocaleString()}` : ''}`;
    // Reuse existing rows so covers aren't redrawn on every change.
    const want = page.map(rowFor);
    const keep = new Set(want);
    for (const el of [...list.children]) if (!keep.has(el)) el.remove();
    want.forEach((el, i) => { if (list.children[i] !== el) list.insertBefore(el, list.children[i] || null); });
    const ids = new Set(all.map((s) => s.id));
    for (const id of rows.keys()) if (!ids.has(id)) rows.delete(id);
    const left = visible.length - page.length;
    moreWrap.hidden = left <= 0;
    moreBtn.textContent = `Show ${Math.min(PAGE, left).toLocaleString()} more`;
  }

  async function load() {
    try { all = await listSongs(); }
    catch (e) { all = []; toast('Could not open your library: ' + (e.message || e), 'error'); }
    if (!alive) return;
    loaded = true;
    warn.hidden = isPersistent();
    const y = window.scrollY;
    draw();
    window.scrollTo(0, y);
  }

  let changeTimer = 0;
  const unsub = onChange(() => { clearTimeout(changeTimer); changeTimer = later(load, 200); });

  mount(root,
    h('div', { class: 'page-head' },
      h('div', {}, h('div', { class: 'eyebrow' }, 'Your music'), h('h1', {}, 'Your ', h('span', { class: 'em' }, 'library')),
        h('p', { class: 'muted' }, 'Every song you make is saved in this browser. Nothing is uploaded.')),
      h('div', { class: 'row lib-actions' }, backupBtn, restoreBtn, clearBtn, fileIn)),
    warn,
    toolbar,
    h('section', { 'aria-label': 'Songs' }, countLine, list, moreWrap));

  draw();
  load();

  return () => {
    alive = false;
    unsub();
    for (const t of timers) clearTimeout(t);
    timers.clear();
  };
}
