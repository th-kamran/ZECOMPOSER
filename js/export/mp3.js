// MP3 encoder built on lamejs (vendor/lame.min.js, LGPL). The library is
// loaded lazily the first time it is needed, so pages that never export MP3
// never download it.

const RATES = [8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000];
const KBPS = [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];

let loading = null;

function loadLame() {
  if (globalThis.lamejs) return Promise.resolve(globalThis.lamejs);
  if (loading) return loading;
  const url = new URL('../../vendor/lame.min.js', import.meta.url).href;
  if (typeof document !== 'undefined' && document.createElement) {
    loading = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = url;
      s.async = true;
      s.onload = () => (globalThis.lamejs ? resolve(globalThis.lamejs) : reject(new Error('MP3 encoder loaded but lamejs is missing')));
      s.onerror = () => reject(new Error('Could not load the MP3 encoder (' + url + ')'));
      document.head.appendChild(s);
    });
  } else if (typeof importScripts === 'function') {
    loading = new Promise((resolve, reject) => {
      try { importScripts(url); } catch (e) { reject(new Error('Could not load the MP3 encoder: ' + e.message)); return; }
      globalThis.lamejs ? resolve(globalThis.lamejs) : reject(new Error('MP3 encoder loaded but lamejs is missing'));
    });
  } else {
    return Promise.reject(new Error('encodeMp3: no lamejs available; pass it with the `lame` option'));
  }
  loading.catch(() => { loading = null; });
  return loading;
}

function toInt16(f32, start, end, out) {
  for (let i = start, j = 0; i < end; i++, j++) {
    let s = +f32[i];
    if (!(s === s)) s = 0;
    s = s < -1 ? -1 : s > 1 ? 1 : s;
    out[j] = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767);
  }
  return out;
}

const tick = () => new Promise((r) => setTimeout(r, 0));

export async function encodeMp3(channels, sampleRate, { kbps = 192, onProgress, lame } = {}) {
  if (!Array.isArray(channels) || channels.length < 1 || channels.length > 2) throw new Error('encodeMp3: channels must be an array of 1 or 2 Float32Array');
  const frames = channels[0] && channels[0].length;
  if (typeof frames !== 'number') throw new Error('encodeMp3: channels must be Float32Array');
  if (channels.length === 2 && (!channels[1] || channels[1].length !== frames)) throw new Error('encodeMp3: both channels must have the same length');
  if (!RATES.includes(sampleRate)) throw new Error('encodeMp3: unsupported sample rate ' + sampleRate + ' (use one of ' + RATES.join(', ') + ')');
  if (!KBPS.includes(kbps)) kbps = KBPS.reduce((a, b) => (Math.abs(b - kbps) < Math.abs(a - kbps) ? b : a), 192);
  const lib = lame || (await loadLame());
  const nCh = channels.length;
  const enc = new lib.Mp3Encoder(nCh, sampleRate, kbps);
  const BLOCK = 1152;
  const left = new Int16Array(BLOCK), right = new Int16Array(BLOCK);
  const parts = [];
  let total = 0;
  const push = (buf) => {
    if (buf && buf.length) { const c = new Uint8Array(buf.buffer ? buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) : buf); parts.push(c); total += c.length; }
  };
  let chunk = 0;
  for (let i = 0; i < frames; i += BLOCK) {
    const end = Math.min(frames, i + BLOCK), n = end - i;
    const l = toInt16(channels[0], i, end, n === BLOCK ? left : new Int16Array(n));
    let out;
    if (nCh === 2) out = enc.encodeBuffer(l, toInt16(channels[1], i, end, n === BLOCK ? right : new Int16Array(n)));
    else out = enc.encodeBuffer(l);
    push(out);
    if (++chunk % 50 === 0) {
      if (onProgress) onProgress(Math.min(1, end / frames));
      await tick();
    }
  }
  push(enc.flush());
  if (onProgress) onProgress(1);
  const result = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { result.set(p, o); o += p.length; }
  return result;
}
