// Small DOM helpers. All text goes in through textContent, never innerHTML,
// so titles, lyrics and prompts can't inject markup.

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') { for (const [sk, sv] of Object.entries(v)) { if (sv == null) continue; if (sk.startsWith('--')) el.style.setProperty(sk, sv); else el.style[sk] = sv; } }
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = !!v;
    else if (k === 'html') throw new Error('h(): raw html is not allowed');
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }
export function mount(el, ...children) { clear(el); append(el, children); return el; }

// Icons are fixed, trusted SVG path data built with createElementNS.
const ICONS = {
  play: 'M8 5.5v13l11-6.5z',
  pause: 'M7 5h4v14H7zM13 5h4v14h-4z',
  more: 'M5 10.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zm7 0a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zm7 0a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z',
  download: 'M12 3v11m0 0-4-4m4 4 4-4M5 17v2a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-2',
  close: 'M6 6l12 12M18 6 6 18',
  music: 'M9 18V5l11-2v13M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0zm11-2a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
  mic: 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3',
  pen: 'M4 20h4L19 9l-4-4L4 16zM14 6l4 4',
  layers: 'M12 3 2 8l10 5 10-5zM2 13l10 5 10-5M2 18l10 5 10-5',
  video: 'M3 6h12v12H3zM15 10l6-3v10l-6-3',
  bolt: 'M13 2 4 14h7l-1 8 9-12h-7z',
  library: 'M4 4h4v16H4zM10 4h4v16h-4zM16 5l4 1-3 14-4-1',
  compass: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zm4-13-2.5 5.5L8 16l2.5-5.5z',
  help: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6V14M12 17h.01',
  gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm7.4-3a7.4 7.4 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7.6 7.6 0 0 0-2-1.2L14.5 3h-5l-.4 2.6a7.6 7.6 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6a7.4 7.4 0 0 0 0 2.4l-2 1.6 2 3.4 2.4-1a7.6 7.6 0 0 0 2 1.2l.4 2.6h5l.4-2.6a7.6 7.6 0 0 0 2-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2z',
  share: 'M16 6l-4-4-4 4M12 2v13M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7',
  heart: 'M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z',
  plus: 'M12 5v14M5 12h14',
  shuffle: 'M3 6h4l10 12h4M3 18h4l3-3.6M14 9.6 17 6h4M18 3l3 3-3 3M18 15l3 3-3 3',
  extend: 'M4 12h12M12 6l6 6-6 6M20 5v14',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
  copy: 'M8 8h12v12H8zM4 16V4h12',
  wand: 'M5 19 19 5M14 4l1 2 2 1-2 1-1 2-1-2-2-1 2-1zM18 12l.7 1.3L20 14l-1.3.7L18 16l-.7-1.3L16 14l1.3-.7z',
  volume: 'M4 9v6h4l5 4V5L8 9zM16 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11',
  upload: 'M12 16V4m0 0L8 8m4-4 4 4M5 17v2a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-2',
  check: 'M5 12l5 5L20 7',
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15 9h.01',
  file: 'M6 2h8l4 4v16H6zM14 2v4h4',
  stop: 'M6 6h12v12H6z',
  palette: 'M12 3a9 9 0 0 0 0 18c1 0 1.5-.8 1.5-1.5 0-.4-.2-.8-.4-1-.3-.3-.4-.6-.4-1 0-.8.7-1.5 1.5-1.5H16a5 5 0 0 0 5-5c0-4.4-4-8-9-8zM7.5 12h.01M9.5 8h.01M14.5 8h.01M17 12h.01',
};

export function icon(name, { size = 18, title } = {}) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.setAttribute('aria-hidden', title ? 'false' : 'true');
  const filled = name === 'play' || name === 'pause' || name === 'more' || name === 'stop';
  svg.setAttribute('fill', filled ? 'currentColor' : 'none');
  svg.setAttribute('stroke', filled ? 'none' : 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  const p = document.createElementNS(NS, 'path');
  p.setAttribute('d', ICONS[name] || ICONS.music);
  svg.append(p);
  if (title) { const t = document.createElementNS(NS, 'title'); t.textContent = title; svg.prepend(t); }
  return svg;
}

export function iconBtn(name, label, onClick, cls = '') {
  return h('button', { class: `icon-btn ${cls}`, type: 'button', 'aria-label': label, title: label, onClick }, icon(name));
}

// ---- toasts ----
let toastBox;
export function toast(msg, kind = '', ms = 4200) {
  if (!toastBox) { toastBox = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' }); document.body.append(toastBox); }
  const t = h('div', { class: `toast ${kind}` }, msg);
  toastBox.append(t);
  setTimeout(() => t.remove(), ms);
  return t;
}

// ---- modal ----
export function modal(content, { small = false, onClose, label = 'Dialog' } = {}) {
  const prevFocus = document.activeElement;
  const box = h('div', { class: `modal ${small ? 'small' : ''}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': label, tabindex: '-1' });
  const back = h('div', { class: 'modal-back' }, box);
  const close = () => {
    back.remove();
    document.removeEventListener('keydown', onKey);
    onClose && onClose();
    // The opener may be gone (a menu item): fall back to the dialog underneath.
    if (prevFocus && prevFocus.isConnected && prevFocus !== document.body && prevFocus.focus) prevFocus.focus();
    else [...document.querySelectorAll('.modal')].pop()?.focus();
  };
  const onKey = (e) => {
    // Only the top dialog reacts, and Escape in an open menu closes just the menu.
    if ([...document.querySelectorAll('.modal-back')].pop() !== back) return;
    if (e.key === 'Escape') { if (!openMenu) close(); return; }
    if (e.key === 'Tab') {
      const f = [...box.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter((x) => !x.disabled && x.offsetParent !== null);
      if (!f.length) return;
      if (!box.contains(document.activeElement)) { e.preventDefault(); closeMenu(); (e.shiftKey ? f[f.length - 1] : f[0]).focus(); return; }
      if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
    }
  };
  back.addEventListener('mousedown', (e) => { if (e.target === back) close(); });
  document.addEventListener('keydown', onKey);
  box.append(iconBtn('close', 'Close', close, 'close'));
  append(box, [typeof content === 'function' ? content(close) : content]);
  document.body.append(back);
  setTimeout(() => (box.querySelector('[autofocus], input, textarea, button:not(.close)') || box).focus?.(), 30);
  return { close, box };
}

export function confirmDialog(message, { ok = 'OK', danger = false } = {}) {
  return new Promise((resolve) => {
    let answered = false;
    const m = modal((close) => h('div', {},
      h('h2', { style: { fontSize: '22px' } }, message),
      h('div', { class: 'row', style: { marginTop: '18px', justifyContent: 'flex-end' } },
        h('button', { class: 'btn btn-ghost', type: 'button', onClick: () => { answered = true; resolve(false); close(); } }, 'Cancel'),
        h('button', { class: `btn ${danger ? 'btn-accent' : 'btn-dark'}`, type: 'button', onClick: () => { answered = true; resolve(true); close(); } }, ok))),
    { small: true, onClose: () => { if (!answered) resolve(false); } });
    return m;
  });
}

// ---- popup menu ----
let openMenu = null;
export function popupMenu(anchor, items) {
  closeMenu();
  const menu = h('div', { class: 'menu', role: 'menu' });
  for (const it of items) {
    if (!it) continue;
    if (it === '-') { menu.append(h('hr')); continue; }
    if (it.label && !it.onClick) { menu.append(h('div', { class: 'label' }, it.label)); continue; }
    menu.append(h('button', { type: 'button', role: 'menuitem', class: it.danger ? 'danger' : '', disabled: it.disabled, onClick: () => { closeMenu(); it.onClick(); } }, it.icon ? icon(it.icon, { size: 16 }) : null, it.label));
  }
  document.body.append(menu);
  const r = anchor.getBoundingClientRect();
  const mw = menu.offsetWidth, mh = menu.offsetHeight;
  let left = Math.min(window.innerWidth - mw - 8, Math.max(8, r.right - mw));
  let top = r.bottom + 6;
  if (top + mh > window.innerHeight - 8) top = Math.max(8, r.top - mh - 6);
  menu.style.left = left + 'px';
  menu.style.top = top + 'px';
  openMenu = menu;
  menu.querySelector('button')?.focus();
  const onDoc = (e) => { if (!menu.contains(e.target) && e.target !== anchor) closeMenu(); };
  const onKey = (e) => {
    if (e.key === 'Escape') { closeMenu(); anchor.focus(); }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const b = [...menu.querySelectorAll('button:not([disabled])')];
      const i = b.indexOf(document.activeElement);
      b[(i + (e.key === 'ArrowDown' ? 1 : -1) + b.length) % b.length]?.focus();
    }
  };
  setTimeout(() => document.addEventListener('mousedown', onDoc), 0);
  document.addEventListener('keydown', onKey);
  menu._cleanup = () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey); };
}
export function closeMenu() { if (openMenu) { openMenu._cleanup(); openMenu.remove(); openMenu = null; } }

// ---- misc ----
export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export function fmtTime(s) {
  if (!isFinite(s) || s < 0) s = 0;
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
}

export function safeFileName(s, fallback = 'zecomposer') {
  const clean = String(s || '').normalize('NFKC').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 80);
  return clean || fallback;
}

export function chip(label, pressed, onClick, color) {
  const b = h('button', { type: 'button', class: 'chip', 'aria-pressed': pressed ? 'true' : 'false', onClick }, color ? h('span', { class: 'dot', style: { '--c': color } }) : null, label);
  if (color) b.style.setProperty('--c', color);
  return b;
}

export function seg(options, value, onChange, { label } = {}) {
  const wrap = h('div', { class: 'seg', role: 'group', 'aria-label': label || '' });
  const btns = options.map(([v, text]) => h('button', { type: 'button', 'aria-pressed': v === value ? 'true' : 'false', onClick: () => {
    btns.forEach((b) => b.setAttribute('aria-pressed', b === btn(v) ? 'true' : 'false'));
    onChange(v);
  } }, text));
  const btn = (v) => btns[options.findIndex((o) => o[0] === v)];
  wrap.append(...btns);
  wrap.set = (v) => btns.forEach((b, i) => b.setAttribute('aria-pressed', options[i][0] === v ? 'true' : 'false'));
  return wrap;
}

export function switchEl(label, checked, onChange) {
  const input = h('input', { type: 'checkbox', checked, onChange: () => onChange(input.checked) });
  const el = h('label', { class: 'switch' }, input, h('span', { class: 'track' }), label);
  el.input = input;
  return el;
}

export function field(label, control, hint) {
  return h('label', { class: 'field' }, h('span', {}, label), control, hint ? h('div', { class: 'hint' }, hint) : null);
}

export function progressBar() {
  const fill = h('i');
  const el = h('div', { class: 'bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '0' }, fill);
  el.set = (p) => { const v = Math.round(Math.max(0, Math.min(1, p)) * 100); fill.style.width = v + '%'; el.setAttribute('aria-valuenow', v); };
  return el;
}
