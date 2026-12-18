// Hash router: #/create, #/library, #/stems/<id>, #/s/<share data> ...
// navigate() can pass in-memory state (like a song to reuse) to the next page.
let pendingState = null;
export function navigate(hash, state = null) {
  pendingState = state;
  if (location.hash === hash) window.dispatchEvent(new HashChangeEvent('hashchange'));
  else location.hash = hash;
}
export function takeState() { const s = pendingState; pendingState = null; return s; }
export function parseHash() {
  const raw = (location.hash || '#/').slice(1);
  const [path] = raw.split('?');
  const parts = path.split('/').filter(Boolean);
  return { name: parts[0] || 'home', args: parts.slice(1) };
}
