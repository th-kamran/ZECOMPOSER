// Settings page: studio defaults, the optional local AI server, storage,
// and a reset. Every change is saved right away (text fields after a pause).

import { h, icon, mount, toast, seg, switchEl, field, confirmDialog } from '../ui/dom.js';
import { getSettings, setSettings } from '../store/settings.js';
import { LocalAI } from '../ai/local.js';
import { ENGINES } from '../core/composer.js';
import { listSongs } from '../store/library.js';
import { onPwa, promptInstall, checkForUpdate, applyUpdate, workerVersion, installSteps, offlineFacts } from '../pwa.js';

export const title = 'Settings';

// Mirrors the defaults in store/settings.js (used by "Reset settings").
const DEFAULTS = {
  artist: '', engine: 'studio', mp3kbps: 192, versions: 2,
  aiUrl: 'http://127.0.0.1:8765', aiToken: '', aiEnabled: false, sfxAi: false,
};

const CAPS = [
  ['song', 'Songs with real vocals', 'ACE-Step'],
  ['extend', 'Extend a song', 'ACE-Step'],
  ['separate', 'Stems and vocal remover', 'Demucs'],
  ['lyrics', 'AI lyrics', 'Ollama'],
  ['sfx', 'AI sound effects', 'AudioLDM 2'],
];

const cleanText = (s, n) => String(s || '').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, n);

function checkUrl(raw) {
  const v = String(raw || '').trim();
  if (!v) return 'Enter the server address, for example http://127.0.0.1:8765';
  if (/\s/.test(v)) return 'The address can’t contain spaces.';
  if (!/^https?:\/\//i.test(v)) return 'The address must start with http:// or https://';
  try { LocalAI.normalizeBase(v); } catch (e) { return e.message; }
  return '';
}

function fmtBytes(n) {
  if (!Number.isFinite(n) || n < 0) return '—';
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return `${i === 0 ? n : n.toFixed(n < 10 ? 1 : 0)} ${units[i]}`;
}

export function render(root) {
  let alive = true;
  const timers = new Set();
  let testCtrl = null;

  // One "Saved" toast at a time.
  let savedToast = null;
  const saved = () => {
    if (savedToast && savedToast.isConnected) return;
    savedToast = toast('Saved', 'ok', 1600);
  };
  const save = (patch) => { setSettings(patch); saved(); };
  const debounced = (fn, ms = 600) => {
    let t = 0;
    const run = (...a) => { clearTimeout(t); timers.delete(t); t = setTimeout(() => { timers.delete(t); fn(...a); }, ms); timers.add(t); };
    run.flush = () => { if (timers.has(t)) { clearTimeout(t); timers.delete(t); fn(); } };
    return run;
  };

  const s = getSettings();

  // ---------- studio defaults ----------
  const artistIn = h('input', { class: 'input', id: 'set-artist', maxlength: 80, autocomplete: 'name', placeholder: 'Your artist name', value: s.artist });
  const saveArtist = debounced(() => {
    const v = cleanText(artistIn.value, 80).trim();
    if (v !== getSettings().artist) save({ artist: v });
  });
  artistIn.addEventListener('input', () => saveArtist());
  artistIn.addEventListener('blur', () => saveArtist.flush());

  const engineNote = h('div', { class: 'hint' }, ENGINES[s.engine]?.note || '');
  const engineSeg = seg(Object.entries(ENGINES).map(([k, e]) => [k, e.name.replace('ZE-1 ', '')]), s.engine,
    (v) => { engineNote.textContent = ENGINES[v].note; save({ engine: v }); }, { label: 'Default engine' });

  const versionsSeg = seg([[1, '1 song'], [2, '2 versions']], s.versions, (v) => save({ versions: v }), { label: 'Versions per click' });

  const mp3Sel = h('select', { class: 'input', id: 'set-mp3', onChange: () => save({ mp3kbps: +mp3Sel.value }) },
    [[128, '128 kbps (smaller files)'], [192, '192 kbps (recommended)'], [256, '256 kbps'], [320, '320 kbps (best quality)']]
      .map(([v, t]) => h('option', { value: String(v) }, t)));
  mp3Sel.value = String(s.mp3kbps);

  const groupLabel = (text, id) => h('span', { class: 'set-label', id }, text);

  const studioCard = h('section', { class: 'card set-card', 'aria-labelledby': 'set-studio-h' },
    h('div', { class: 'set-card-head' }, h('div', { class: 'set-ico' }, icon('music')), h('div', {}, h('h2', { id: 'set-studio-h' }, 'Studio'), h('p', { class: 'muted small' }, 'Defaults for new songs and downloads.'))),
    h('div', { class: 'stack set-body' },
      field('Artist name', artistIn, 'Shown on cover art and certificates of creation. Up to 80 characters.'),
      h('div', { role: 'group', 'aria-labelledby': 'set-engine-l' }, groupLabel('Default engine', 'set-engine-l'), engineSeg, engineNote),
      h('div', { role: 'group', 'aria-labelledby': 'set-versions-l' }, groupLabel('Songs per click', 'set-versions-l'), versionsSeg,
        h('div', { class: 'hint' }, 'Two versions let you pick the one you like.')),
      field('MP3 quality', mp3Sel)));

  // ---------- local AI ----------
  const urlIn = h('input', { class: 'input', id: 'set-ai-url', type: 'url', inputmode: 'url', autocomplete: 'off', spellcheck: 'false', maxlength: 300, value: s.aiUrl, 'aria-describedby': 'set-ai-url-msg' });
  const urlMsg = h('div', { class: 'hint', id: 'set-ai-url-msg' }, 'Usually http://127.0.0.1:8765');
  const showUrlState = () => {
    const err = checkUrl(urlIn.value);
    urlIn.setAttribute('aria-invalid', err ? 'true' : 'false');
    urlMsg.textContent = err || 'Usually http://127.0.0.1:8765';
    urlMsg.classList.toggle('set-error', !!err);
    return err;
  };
  const saveUrl = debounced(() => {
    if (showUrlState()) return;
    const v = urlIn.value.trim();
    if (v !== getSettings().aiUrl) save({ aiUrl: v });
  });
  urlIn.addEventListener('input', () => { if (urlIn.getAttribute('aria-invalid') === 'true') showUrlState(); saveUrl(); });
  urlIn.addEventListener('blur', () => { saveUrl.flush(); showUrlState(); });

  const tokenIn = h('input', { class: 'input', id: 'set-ai-token', type: 'password', autocomplete: 'off', spellcheck: 'false', maxlength: 200, placeholder: 'Only if the server asks for one', value: s.aiToken });
  const saveToken = debounced(() => {
    const v = cleanText(tokenIn.value, 200).trim();
    if (v !== getSettings().aiToken) save({ aiToken: v });
  });
  tokenIn.addEventListener('input', () => saveToken());
  tokenIn.addEventListener('blur', () => saveToken.flush());
  const showToken = h('button', { class: 'btn btn-sm btn-ghost', type: 'button', 'aria-pressed': 'false', 'aria-controls': 'set-ai-token', onClick: () => {
    const on = tokenIn.type === 'password';
    tokenIn.type = on ? 'text' : 'password';
    showToken.setAttribute('aria-pressed', on ? 'true' : 'false');
    showToken.textContent = on ? 'Hide' : 'Show';
  } }, 'Show');

  const sfxSwitch = switchEl('Use local AI for sound effects', s.sfxAi, (v) => save({ sfxAi: v }));
  const aiFields = h('div', { class: 'stack' },
    field('Server URL', urlIn),
    urlMsg,
    h('div', { class: 'field' }, h('label', { class: 'set-label', for: 'set-ai-token' }, 'Access token (optional)'),
      h('div', { class: 'set-inline' }, tokenIn, showToken),
      h('div', { class: 'hint' }, 'Matches ZECOMPOSER_TOKEN if you set one when starting the server. Kept in this browser only.')),
    sfxSwitch,
    h('div', { class: 'hint', style: { marginTop: '4px' } }, 'AudioLDM 2 sound effects are for non-commercial use only.'));
  const aiSwitch = switchEl('Use my local AI server', s.aiEnabled, (v) => { save({ aiEnabled: v }); aiFields.classList.toggle('set-dim', !v); });
  aiFields.classList.toggle('set-dim', !s.aiEnabled);

  const testBtn = h('button', { class: 'btn btn-dark', type: 'submit' }, icon('bolt'), 'Test connection');
  const result = h('div', { class: 'set-result', 'aria-live': 'polite' });

  async function test() {
    const err = showUrlState();
    if (err) { urlIn.focus(); return; }
    saveUrl.flush(); saveToken.flush();
    if (testCtrl) testCtrl.abort();
    const ctrl = new AbortController();
    testCtrl = ctrl;
    testBtn.disabled = true;
    mount(result, h('div', { class: 'set-status' }, h('span', { class: 'status-dot' }), 'Connecting…'));
    try {
      const ai = new LocalAI(urlIn.value.trim(), tokenIn.value);
      const info = await ai.health({ signal: ctrl.signal });
      if (!alive || ctrl.signal.aborted) return;
      showHealth(info);
    } catch (e) {
      if (!alive || e.name === 'AbortError') return;
      showError(e);
    } finally {
      if (testCtrl === ctrl) testCtrl = null;
      if (alive) testBtn.disabled = false;
    }
  }

  function showHealth(info) {
    const caps = info.capabilities || {};
    const ready = CAPS.filter(([k]) => caps[k]).length;
    const models = info.models && typeof info.models === 'object' ? Object.entries(info.models).slice(0, 20) : [];
    mount(result,
      h('div', { class: 'set-status' }, h('span', { class: 'status-dot ok' }),
        h('b', {}, 'Connected'), h('span', { class: 'muted' }, `Server ${cleanText(info.version, 40) || 'version unknown'} · ${ready} of ${CAPS.length} features ready`)),
      h('ul', { class: 'set-caps', 'aria-label': 'Features' },
        CAPS.map(([k, label, model]) => h('li', {},
          h('span', { class: `status-dot ${caps[k] ? 'ok' : 'bad'}` }),
          h('span', {}, label, h('span', { class: 'set-cap-model' }, model)),
          h('span', { class: 'sr-only' }, caps[k] ? ' (ready)' : ' (not installed)'),
          h('span', { class: `set-cap-state ${caps[k] ? 'ok' : ''}`, 'aria-hidden': 'true' }, caps[k] ? 'Ready' : 'Not installed')))),
      models.length ? h('details', { class: 'set-models' }, h('summary', {}, 'Model status'),
        h('ul', {}, models.map(([name, status]) => h('li', {}, h('span', {}, cleanText(name, 60)), h('span', { class: 'muted' }, cleanText(typeof status === 'string' ? status : JSON.stringify(status), 120)))))) : null,
      ready ? null : h('p', { class: 'small muted' }, 'The server is running but no models are installed yet. ', h('a', { href: '#/help/ai' }, 'See the setup guide.')));
  }

  function showError(e) {
    const msg = String(e?.message || e);
    let text;
    if (/cannot reach|did not answer/i.test(msg)) text = 'Could not reach the server. Is it running? See Help → Local AI server.';
    else if (e?.status === 401) text = 'The server rejected the access token. Check that it matches ZECOMPOSER_TOKEN.';
    else if (e?.status === 400 || e?.status === 403) text = `The server refused this page (${msg}). Add this site’s address to ZECOMPOSER_ORIGINS and ZECOMPOSER_ALLOWED_HOSTS if needed.`;
    else if (/does not look like/i.test(msg)) text = 'Something answered at that address, but it is not a ZECOMPOSER AI server. Check the URL and port.';
    else text = msg;
    mount(result,
      h('div', { class: 'set-status' }, h('span', { class: 'status-dot bad' }), h('b', {}, 'Not connected')),
      h('p', { class: 'set-error-text' }, text),
      h('p', { class: 'small' }, h('a', { href: '#/help/ai' }, 'How to set up the local AI server →')));
  }

  const aiCard = h('section', { class: 'card set-card', 'aria-labelledby': 'set-ai-h' },
    h('div', { class: 'set-card-head' }, h('div', { class: 'set-ico' }, icon('mic')), h('div', {}, h('h2', { id: 'set-ai-h' }, 'Local AI server'), h('p', { class: 'muted small' }, 'Optional. Real AI vocals, stems, lyrics and sound effects from free models on your own computer.'))),
    h('div', { class: 'stack set-body' },
      aiSwitch,
      // A form so Enter tests the connection and the token field sits in a form.
      h('form', { class: 'stack', autocomplete: 'off', novalidate: true, 'aria-label': 'Local AI server connection', onSubmit: (e) => { e.preventDefault(); test(); } },
        aiFields,
        h('div', { class: 'row' }, testBtn, h('a', { class: 'small', href: '#/help/ai' }, 'Setup guide'))),
      result));

  // ---------- storage ----------
  const storageInfo = h('p', { class: 'muted small', 'aria-live': 'polite' }, 'Checking storage…');
  const persistState = h('div', { class: 'set-status' });
  const persistBtn = h('button', { class: 'btn', type: 'button', onClick: persist }, icon('check'), 'Keep my songs safe');
  const hasStorage = !!(navigator.storage && navigator.storage.estimate);

  async function refreshStorage() {
    const parts = [];
    try {
      const n = (await listSongs()).length;
      parts.push(`${n.toLocaleString()} ${n === 1 ? 'song' : 'songs'} in your library`);
    } catch { /* ignore */ }
    if (hasStorage) {
      try {
        const { usage, quota } = await navigator.storage.estimate();
        parts.push(`using ${fmtBytes(usage)} of about ${fmtBytes(quota)} available to this site`);
      } catch { /* ignore */ }
    }
    if (!alive) return;
    storageInfo.textContent = parts.length ? parts.join(', ') + '.' : 'Your browser does not report storage use.';
    let persisted = false;
    try { persisted = navigator.storage?.persisted ? await navigator.storage.persisted() : false; } catch { /* ignore */ }
    if (!alive) return;
    drawPersist(persisted);
  }
  function drawPersist(persisted) {
    const supported = !!navigator.storage?.persist;
    mount(persistState, h('span', { class: `status-dot ${persisted ? 'ok' : ''}` }), h('span', { class: 'set-grow' },
      persisted ? 'Storage is persistent. Your browser will not clear your songs to free up space.'
        : supported ? 'Your browser may clear your songs if the device runs low on space.'
          : 'This browser does not support persistent storage. Back up your library now and then.'));
    persistBtn.hidden = persisted || !supported;
  }
  async function persist() {
    persistBtn.disabled = true;
    try {
      const ok = await navigator.storage.persist();
      if (!alive) return;
      drawPersist(ok);
      toast(ok ? 'Done. Your browser will keep your songs.' : 'Your browser said no. It often agrees after you use the site more or install it. Back up your library to be safe.', ok ? 'ok' : '', 6000);
    } catch (e) {
      toast('Could not ask for persistent storage: ' + (e.message || e), 'error');
    } finally { if (alive) persistBtn.disabled = false; }
  }

  const storageCard = h('section', { class: 'card set-card', 'aria-labelledby': 'set-storage-h' },
    h('div', { class: 'set-card-head' }, h('div', { class: 'set-ico' }, icon('library')), h('div', {}, h('h2', { id: 'set-storage-h' }, 'Storage'), h('p', { class: 'muted small' }, 'Your songs are saved in this browser only.'))),
    h('div', { class: 'stack set-body' }, storageInfo, persistState,
      h('div', { class: 'row' }, persistBtn, h('a', { class: 'btn btn-ghost', href: '#/library' }, 'Back up library'))));

  // ---------- offline and install ----------
  const offState = h('div', { class: 'set-status', 'aria-live': 'polite' });
  const offVersion = h('p', { class: 'muted small', hidden: true });
  const installBtn = h('button', { class: 'btn btn-dark', type: 'button', hidden: true, onClick: async () => {
    const r = await promptInstall();
    if (alive && r === 'dismissed') toast('Not installed. You can install it later from this page or the browser menu.', '', 5000);
  } }, icon('download'), 'Install app');
  const updateBtn = h('button', { class: 'btn btn-ghost', type: 'button', onClick: async () => {
    updateBtn.disabled = true;
    try {
      const r = await checkForUpdate();
      if (!alive) return;
      if (r === 'latest') toast('You have the latest version.', 'ok');
      else if (r === 'offline') toast('You are offline. Connect to the internet to check for updates.');
      else if (r === 'unavailable') toast('Updates can’t be checked in this browser.');
    } finally { if (alive) updateBtn.disabled = false; }
  } }, 'Check for updates');
  const reloadBtn = h('button', { class: 'btn btn-accent', type: 'button', hidden: true, onClick: () => { reloadBtn.disabled = true; applyUpdate(); } }, 'Reload to update');
  const OFF_TEXT = {
    checking: ['', 'Checking offline support…'],
    installing: ['', 'Saving the studio on this device for offline use…'],
    ready: ['ok', 'Ready to work offline. The studio is saved on this device.'],
    insecure: ['', 'Offline use needs a secure (https) address. It works on the live site and on localhost.'],
    unsupported: ['', 'This browser can’t keep the studio for offline use. It still works while you are online.'],
    failed: ['bad', 'Offline use could not be set up in this browser.'],
  };
  let versionAsked = false;
  const stopPwa = onPwa((st) => {
    const [tone, text] = OFF_TEXT[st.status] || OFF_TEXT.checking;
    mount(offState, h('span', { class: `status-dot ${tone}` }), h('span', { class: 'set-grow' },
      text,
      st.online ? '' : ' You are offline right now.',
      st.installed ? ' Running as an installed app.' : ''));
    installBtn.hidden = !st.installable || st.installed;
    reloadBtn.hidden = !st.updateWaiting;
    updateBtn.hidden = st.status !== 'ready' || st.updateWaiting;
    if (st.status === 'ready' && !versionAsked) {
      versionAsked = true;
      workerVersion().then((v) => {
        if (!alive || !v?.version) return;
        offVersion.textContent = `Offline copy: version ${String(v.version).slice(0, 40)}, ${Number(v.files) || 0} files.`;
        offVersion.hidden = false;
      });
    }
  });
  const more = (summary, body) => h('details', { class: 'pwa-more' }, h('summary', {}, summary), body);
  const offlineCard = h('section', { class: 'card set-card', 'aria-labelledby': 'set-offline-h' },
    h('div', { class: 'set-card-head' }, h('div', { class: 'set-ico' }, icon('download')), h('div', {}, h('h2', { id: 'set-offline-h' }, 'Offline and install'), h('p', { class: 'muted small' }, 'Use ZECOMPOSER without internet, or install it as an app.'))),
    h('div', { class: 'stack set-body' }, offState, offVersion,
      h('div', { class: 'row' }, installBtn, reloadBtn, updateBtn),
      more('How to install it', installSteps()),
      more('What works offline', offlineFacts())));

  // ---------- reset ----------
  function fill(v) {
    artistIn.value = v.artist;
    engineSeg.set(v.engine); engineNote.textContent = ENGINES[v.engine]?.note || '';
    versionsSeg.set(v.versions);
    mp3Sel.value = String(v.mp3kbps);
    aiSwitch.input.checked = v.aiEnabled; aiFields.classList.toggle('set-dim', !v.aiEnabled);
    urlIn.value = v.aiUrl; showUrlState();
    tokenIn.value = v.aiToken; tokenIn.type = 'password'; showToken.textContent = 'Show'; showToken.setAttribute('aria-pressed', 'false');
    sfxSwitch.input.checked = v.sfxAi;
    result.replaceChildren();
  }
  const resetBtn = h('button', { class: 'btn btn-ghost lib-danger', type: 'button', onClick: async () => {
    if (!(await confirmDialog('Reset all settings to their defaults? Your songs are not affected.', { ok: 'Reset settings', danger: true }))) return;
    if (!alive) return;
    for (const t of timers) clearTimeout(t);
    timers.clear();
    if (testCtrl) testCtrl.abort();
    fill(setSettings({ ...DEFAULTS }));
    toast('Settings reset', 'ok');
  } }, 'Reset settings');
  const resetCard = h('section', { class: 'card set-card', 'aria-labelledby': 'set-reset-h' },
    h('div', { class: 'set-card-head' }, h('div', { class: 'set-ico' }, icon('gear')), h('div', {}, h('h2', { id: 'set-reset-h' }, 'Reset'), h('p', { class: 'muted small' }, 'Go back to the default settings. Your songs stay in your library.'))),
    h('div', { class: 'set-body' }, resetBtn));

  mount(root,
    h('div', { class: 'page-head' },
      h('div', {}, h('div', { class: 'eyebrow' }, 'Preferences'), h('h1', {}, 'Your ', h('span', { class: 'em' }, 'settings')),
        h('p', { class: 'muted' }, 'Saved in this browser as you change them.'))),
    h('div', { class: 'set-grid' },
      h('div', { class: 'set-col' }, studioCard, storageCard, resetCard),
      h('div', { class: 'set-col' }, aiCard, offlineCard)));

  refreshStorage();

  return () => {
    // Save anything typed but not yet saved.
    saveArtist.flush(); saveUrl.flush(); saveToken.flush();
    alive = false;
    stopPwa();
    for (const t of timers) clearTimeout(t);
    timers.clear();
    if (testCtrl) testCtrl.abort();
  };
}
