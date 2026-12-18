// Offline and install support. Registers the service worker (sw.js), offers a
// reload when a new version is waiting, shows a quiet "Offline" pill in the
// nav, and keeps the browser's install prompt for the Settings page.

import { h, icon, toast } from './ui/dom.js';

const state = {
  // 'checking' | 'installing' | 'ready' | 'insecure' | 'unsupported' | 'failed'
  status: 'checking',
  error: '',
  online: true,
  installable: false,
  installed: false,
  updateWaiting: false,
};
const listeners = new Set();
let registration = null;
let installPrompt = null;
let updateToast = null;
let wantReload = false;
let started = false;
let lastCheck = Date.now();

export const pwaState = () => ({ ...state });
export function onPwa(fn) { listeners.add(fn); fn(pwaState()); return () => listeners.delete(fn); }
function emit(patch) {
  Object.assign(state, patch);
  for (const fn of [...listeners]) { try { fn(pwaState()); } catch (e) { console.warn(e); } }
}

// Service workers need a secure origin: https, or this computer over http.
export function canUseServiceWorker(loc = location) {
  const host = loc.hostname;
  const local = host === 'localhost' || host.endsWith('.localhost') || host === '127.0.0.1' || host === '[::1]';
  return loc.protocol === 'https:' || (loc.protocol === 'http:' && local);
}

function isStandalone() {
  try { return matchMedia('(display-mode: standalone)').matches || navigator.standalone === true; } catch { return false; }
}

export function initPwa() {
  if (started) return;
  started = true;
  emit({ installed: isStandalone() });
  watchNetwork();
  window.addEventListener('beforeinstallprompt', (e) => {
    // Keep Chrome's mini banner away; Settings offers an Install button instead.
    e.preventDefault();
    installPrompt = e;
    emit({ installable: true });
  });
  window.addEventListener('appinstalled', () => {
    installPrompt = null;
    emit({ installable: false, installed: true });
    toast('ZECOMPOSER is installed. Open it from your apps or home screen.', 'ok', 6000);
  });
  registerWorker();
}

async function registerWorker() {
  if (!('serviceWorker' in navigator)) { emit({ status: 'unsupported' }); return; }
  if (!canUseServiceWorker()) { emit({ status: 'insecure' }); return; }
  const sw = navigator.serviceWorker;
  const hadController = !!sw.controller;
  sw.addEventListener('controllerchange', () => {
    // The first install takes over quietly. A new version takes over only when
    // Reload was pressed here (or in another tab), then this tab reloads too.
    if (!hadController && !wantReload) { emit({ status: 'ready' }); return; }
    if (wantReload) { location.reload(); return; }
    showUpdate();
  });
  try {
    registration = await sw.register('./sw.js', { scope: './', updateViaCache: 'none' });
  } catch (e) {
    console.warn('Offline support is unavailable:', e);
    emit({ status: 'failed', error: e?.message || String(e) });
    return;
  }
  const reg = registration;
  emit({ status: reg.active ? 'ready' : 'installing' });
  const track = (w) => {
    if (!w) return;
    w.addEventListener('statechange', () => {
      if (w.state === 'installed' && sw.controller) showUpdate();
      else if (w.state === 'activated' && !sw.controller) emit({ status: 'ready' });
      else if (w.state === 'redundant' && !reg.active) emit({ status: 'failed', error: 'The offline copy could not be saved.' });
    });
  };
  if (reg.waiting && sw.controller) showUpdate();
  track(reg.installing);
  reg.addEventListener('updatefound', () => track(reg.installing));
  sw.ready.then(() => { if (state.status !== 'failed') emit({ status: 'ready' }); }).catch(() => {});
  // Single-page app: there are few real navigations, so look for a new
  // version now and then while the tab is in use.
  const check = () => { if (navigator.onLine && document.visibilityState === 'visible') reg.update().catch(() => {}); };
  setInterval(check, 60 * 60 * 1000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && Date.now() - lastCheck > 15 * 60 * 1000) { lastCheck = Date.now(); check(); }
  });
}

function showUpdate() {
  emit({ updateWaiting: true });
  if (updateToast?.isConnected) return;
  const reload = h('button', { class: 'btn btn-sm btn-accent', type: 'button', onClick: () => { reload.disabled = true; applyUpdate(); } }, 'Reload');
  const later = h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onClick: () => updateToast?.remove() }, 'Later');
  updateToast = toast([
    h('span', { class: 'toast-msg' }, icon('download', { size: 16 }), 'A new version is ready'),
    h('span', { class: 'toast-actions' }, reload, later),
  ], 'update', 2147483647);
}

// Hand over to the waiting worker, then reload once it controls the page.
export function applyUpdate() {
  const waiting = registration?.waiting;
  if (!waiting) { location.reload(); return; }
  wantReload = true;
  waiting.postMessage({ type: 'SKIP_WAITING' });
  // If the hand-over is slow or another tab already did it, reload anyway.
  setTimeout(() => location.reload(), 4000);
}

// Looks for a new version now. Returns 'update', 'latest', 'offline' or 'unavailable'.
export async function checkForUpdate() {
  if (!registration) return 'unavailable';
  if (!navigator.onLine) return 'offline';
  try { await registration.update(); } catch { return navigator.onLine ? 'unavailable' : 'offline'; }
  const installing = registration.installing;
  if (installing) {
    await new Promise((resolve) => {
      const done = () => { if (installing.state !== 'installing') resolve(); };
      installing.addEventListener('statechange', done);
      setTimeout(resolve, 30000);
    });
  }
  return registration.waiting ? 'update' : 'latest';
}

// Version of the offline copy, from the active worker.
export function workerVersion() {
  const w = registration?.active || navigator.serviceWorker?.controller;
  if (!w) return Promise.resolve(null);
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    const t = setTimeout(() => resolve(null), 1500);
    ch.port1.onmessage = (e) => { clearTimeout(t); resolve(e.data || null); };
    w.postMessage({ type: 'GET_VERSION' }, [ch.port2]);
  });
}

export async function promptInstall() {
  const p = installPrompt;
  if (!p) return 'unavailable';
  installPrompt = null;
  emit({ installable: false });
  try {
    await p.prompt();
    const choice = await p.userChoice;
    return choice?.outcome || 'dismissed';
  } catch { return 'unavailable'; }
}

function watchNetwork() {
  const label = h('span', { class: 'net-label' });
  const pill = h('span', { class: 'net-pill', role: 'status', hidden: true, title: 'You are offline. Everything made in the browser still works.' },
    h('span', { class: 'net-dot', 'aria-hidden': 'true' }), label);
  const brand = document.querySelector('.nav .brand');
  if (brand) brand.after(pill); else document.body.append(pill);
  const update = () => {
    const online = navigator.onLine !== false;
    pill.hidden = online;
    // Text goes in after the pill shows, so screen readers announce it.
    label.textContent = '';
    if (!online) requestAnimationFrame(() => { label.textContent = 'Offline'; });
    if (online !== state.online) emit({ online });
  };
  window.addEventListener('online', update);
  window.addEventListener('offline', update);
  state.online = navigator.onLine !== false;
  update();
}

// Shared by Settings and Help: how to install, and what works offline.
export function installSteps() {
  return h('ul', { class: 'help-list pwa-steps' },
    h('li', {}, h('b', {}, 'Computer (Chrome or Edge): '), 'press the install icon at the right of the address bar, or open the browser menu and choose Install ZECOMPOSER (in Edge: Apps → Install this site as an app).'),
    h('li', {}, h('b', {}, 'Android (Chrome): '), 'open the ⋮ menu and choose Install app or Add to Home screen.'),
    h('li', {}, h('b', {}, 'iPhone or iPad (Safari): '), 'press the Share button, then Add to Home Screen.'),
    h('li', {}, h('b', {}, 'Firefox and other browsers: '), 'there may be no install option, but the site itself still opens offline once you have visited it. Bookmark it.'));
}

export function offlineFacts() {
  return h('ul', { class: 'help-list' },
    h('li', {}, 'After your first visit, ZECOMPOSER opens and works without internet: creating songs, lyrics, stems, lyric videos, sound effects, downloads, the library and share links all run on your device.'),
    h('li', {}, 'Your library lives in this browser on this device, whether you install the app or not. On iPhone and iPad, an app added to the Home Screen keeps its own library, separate from Safari: back up in one and restore in the other to move songs.'),
    h('li', {}, 'Clearing this site’s data removes the offline copy and your songs, so back up your library first.'),
    h('li', {}, 'When you are online it always loads the newest version. If one arrives while the app is open, a message offers to reload.'),
    h('li', {}, 'Without internet the page uses your system fonts until the web fonts have been saved once. The optional local AI server runs on your own computer, so it keeps working offline after its models are downloaded.'));
}
