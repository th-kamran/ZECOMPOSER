// ZECOMPOSER — client for the OPTIONAL local AI server (server/ in this repo).
//
// The server runs free open-weight models on the user's own computer
// (ACE-Step songs with vocals, Demucs stems, Ollama lyrics, AudioLDM 2 sound
// effects). Long jobs are submitted, polled every 1.5 s, then downloaded.
//
// Note: aborting stops waiting in the browser; a job the server has already
// started keeps running there until it finishes (one worker, one job at a time).

const POLL_MS = 1500;
const HEALTH_TIMEOUT_MS = 3000;
const REQUEST_TIMEOUT_MS = 15000;
const LYRICS_TIMEOUT_MS = 6 * 60 * 1000;
const UPLOAD_TIMEOUT_MS = 10 * 60 * 1000;
const AUDIO_EXTS = ['.wav', '.mp3', '.flac', '.ogg', '.m4a', '.aac'];
const MIME_EXT = {
  'audio/wav': '.wav', 'audio/x-wav': '.wav', 'audio/wave': '.wav', 'audio/vnd.wave': '.wav',
  'audio/mpeg': '.mp3', 'audio/mp3': '.mp3', 'audio/flac': '.flac', 'audio/x-flac': '.flac',
  'audio/ogg': '.ogg', 'audio/mp4': '.m4a', 'audio/x-m4a': '.m4a', 'audio/aac': '.aac',
};

function abortError(signal) {
  if (signal && signal.reason instanceof Error) return signal.reason;
  try { return new DOMException('The operation was aborted.', 'AbortError'); } catch {
    const e = new Error('The operation was aborted.'); e.name = 'AbortError'; return e;
  }
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) { reject(abortError(signal)); return; }
    const t = setTimeout(() => { cleanup(); resolve(); }, ms);
    const onAbort = () => { clearTimeout(t); cleanup(); reject(abortError(signal)); };
    const cleanup = () => signal && signal.removeEventListener('abort', onAbort);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

function uploadName(file) {
  const name = typeof file?.name === 'string' ? file.name : '';
  const m = /\.[a-z0-9]{1,5}$/i.exec(name);
  const ext = m ? m[0].toLowerCase() : '';
  if (AUDIO_EXTS.includes(ext)) return 'upload' + ext;
  if (ext) throw new Error(`Unsupported audio file type "${ext}". Use WAV, MP3, FLAC, OGG, M4A or AAC.`);
  const type = String(file?.type || '').split(';')[0].trim().toLowerCase();
  return 'upload' + (MIME_EXT[type] || '.wav');
}

function seedOrNull(seed) {
  if (seed === undefined || seed === null || seed === '') return null;
  const n = Number(seed);
  if (!Number.isInteger(n) || n < 0 || n > 4294967295) throw new Error('Seed must be a whole number from 0 to 4294967295.');
  return n;
}

export class LocalAI {
  constructor(base = 'http://127.0.0.1:8765', token = '') {
    this.base = LocalAI.normalizeBase(base);
    this.token = String(token || '').trim();
  }

  static normalizeBase(base) {
    const raw = String(base ?? '').trim();
    if (!/^https?:\/\//i.test(raw)) throw new Error('The local AI server URL must start with http:// or https://');
    let u;
    try { u = new URL(raw); } catch { throw new Error(`"${raw}" is not a valid URL.`); }
    if (u.username || u.password) throw new Error('Do not put a user name or password in the server URL.');
    return (u.origin + u.pathname).replace(/\/+$/, '');
  }

  _headers(extra = {}) {
    const h = { ...extra };
    if (this.token) h['X-Zecomposer-Token'] = this.token;
    return h;
  }

  async _fetch(path, { method = 'GET', body, headers = {}, signal, timeout = REQUEST_TIMEOUT_MS } = {}) {
    if (signal && signal.aborted) throw abortError(signal);
    const ctrl = new AbortController();
    let timedOut = false;
    const timer = timeout > 0 ? setTimeout(() => { timedOut = true; ctrl.abort(); }, timeout) : null;
    const onAbort = () => ctrl.abort();
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    let res;
    try {
      res = await fetch(this.base + path, { method, body, headers: this._headers(headers), signal: ctrl.signal, cache: 'no-store' });
    } catch (err) {
      if (signal && signal.aborted) throw abortError(signal);
      if (timedOut) throw new Error(`The local AI server at ${this.base} did not answer in time.`);
      throw new Error(`Cannot reach the local AI server at ${this.base}. Is it running (python -m server) and is this site allowed in ZECOMPOSER_ORIGINS?`);
    } finally {
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
    if (!res.ok) throw await LocalAI._httpError(res);
    return res;
  }

  static async _httpError(res) {
    let detail = '';
    try {
      const text = await res.text();
      try {
        const j = JSON.parse(text);
        detail = typeof j.error === 'string' ? j.error
          : typeof j.detail === 'string' ? j.detail
          : Array.isArray(j.detail) ? j.detail.map((d) => d.msg || '').filter(Boolean).join('; ') : '';
      } catch { detail = text.slice(0, 300); }
    } catch { /* body unreadable */ }
    const hints = { 401: 'Check the access token in Settings.', 413: 'The file is too large.', 429: 'The server is busy.' };
    const msg = detail || hints[res.status] || res.statusText || 'Request failed';
    const err = new Error(`${msg} (HTTP ${res.status})`);
    err.status = res.status;
    err.detail = detail;
    return err;
  }

  async _json(path, opts) {
    const res = await this._fetch(path, opts);
    try { return await res.json(); } catch { throw new Error('The local AI server sent an unreadable answer.'); }
  }

  async health({ signal } = {}) {
    const h = await this._json('/api/health', { signal, timeout: HEALTH_TIMEOUT_MS });
    if (!h || h.ok !== true || typeof h.capabilities !== 'object') throw new Error('That URL does not look like a ZECOMPOSER local AI server.');
    return h;
  }

  async _runJob(path, init, { onProgress, signal } = {}) {
    const submitted = await this._json(path, { ...init, signal });
    const id = submitted && submitted.job_id;
    if (typeof id !== 'string' || !/^[0-9a-f]{32}$/.test(id)) throw new Error('The server did not return a job id.');
    const report = (p, s) => { if (typeof onProgress === 'function') { try { onProgress(p, s); } catch { /* UI errors must not kill the job */ } } };
    report(0, 'queued');
    let failures = 0;
    for (;;) {
      await sleep(POLL_MS, signal);
      let job;
      try {
        job = await this._json(`/api/jobs/${id}`, { signal });
        failures = 0;
      } catch (err) {
        if (err.name === 'AbortError' || err.status === 401) throw err;
        if (err.status === 404) throw new Error('The server lost this job (was it restarted?). Please try again.');
        if (++failures >= 5) throw err; // tolerate brief hiccups
        continue;
      }
      const progress = Math.max(0, Math.min(1, Number(job.progress) || 0));
      report(progress, job.status);
      if (job.status === 'error') throw new Error(job.error || 'The job failed on the local AI server.');
      if (job.status === 'done') break;
    }
    const res = await this._fetch(`/api/jobs/${id}/result`, { signal, timeout: 0 });
    const blob = await res.blob();
    report(1, 'done');
    return blob;
  }

  async song(params = {}, opts = {}) {
    const body = {
      prompt: String(params.prompt ?? ''),
      lyrics: String(params.lyrics ?? ''),
      instrumental: Boolean(params.instrumental),
      duration: params.duration == null ? 90 : Number(params.duration),
      seed: seedOrNull(params.seed),
    };
    return this._runJob('/api/song', { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }, opts);
  }

  async extend(file, params = {}, opts = {}) {
    if (!(file instanceof Blob)) throw new Error('Choose an audio file to extend.');
    const fd = new FormData();
    fd.append('file', file, uploadName(file));
    fd.append('prompt', String(params.prompt ?? ''));
    fd.append('lyrics', String(params.lyrics ?? ''));
    fd.append('seconds', String(params.seconds == null ? 30 : Number(params.seconds)));
    const seed = seedOrNull(params.seed);
    if (seed !== null) fd.append('seed', String(seed));
    return this._runJob('/api/extend', { method: 'POST', body: fd, timeout: UPLOAD_TIMEOUT_MS }, opts);
  }

  async separate(file, stems = '4', opts = {}) {
    if (!(file instanceof Blob)) throw new Error('Choose an audio file to split.');
    const s = String(stems);
    if (s !== '2' && s !== '4') throw new Error('Stems must be 2 (vocals + instrumental) or 4 (vocals, drums, bass, other).');
    const fd = new FormData();
    fd.append('file', file, uploadName(file));
    fd.append('stems', s);
    return this._runJob('/api/separate', { method: 'POST', body: fd, timeout: UPLOAD_TIMEOUT_MS }, opts);
  }

  async lyrics(params = {}, { signal } = {}) {
    const body = {
      theme: String(params.theme ?? ''),
      genre: String(params.genre ?? ''),
      mood: String(params.mood ?? ''),
      language: String(params.language || 'English'),
    };
    const out = await this._json('/api/lyrics', {
      method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' }, signal, timeout: LYRICS_TIMEOUT_MS,
    });
    if (!out || !Array.isArray(out.versions)) throw new Error('The server returned no lyrics.');
    return { versions: out.versions.map(String) };
  }

  async sfx(params = {}, opts = {}) {
    const body = {
      prompt: String(params.prompt ?? ''),
      duration: params.duration == null ? 5 : Number(params.duration),
      seed: seedOrNull(params.seed),
    };
    return this._runJob('/api/sfx', { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }, opts);
  }
}

export default LocalAI;
