// WAV (RIFF PCM) encoder. Pure function: Float32Array channels in, bytes out.

function checkChannels(channels) {
  if (!Array.isArray(channels) || channels.length === 0) throw new Error('encodeWav: channels must be a non-empty array of Float32Array');
  if (channels.length > 8) throw new Error('encodeWav: at most 8 channels are supported');
  const frames = channels[0] ? channels[0].length : NaN;
  for (const ch of channels) {
    if (!ch || typeof ch.length !== 'number') throw new Error('encodeWav: every channel must be a Float32Array (or array of numbers)');
    if (ch.length !== frames) throw new Error('encodeWav: all channels must have the same length');
  }
  return frames;
}

export function encodeWav(channels, sampleRate, { bitDepth = 16 } = {}) {
  const frames = checkChannels(channels);
  if (!Number.isFinite(sampleRate) || sampleRate < 1 || sampleRate > 768000) throw new Error('encodeWav: invalid sample rate ' + sampleRate);
  sampleRate = Math.round(sampleRate);
  if (bitDepth !== 16 && bitDepth !== 24) throw new Error('encodeWav: bitDepth must be 16 or 24');
  const nCh = channels.length;
  const bytesPer = bitDepth / 8;
  const blockAlign = nCh * bytesPer;
  const dataLen = frames * blockAlign;
  if (44 + dataLen > 0xffffffff) throw new Error('encodeWav: audio too long for a WAV file');
  const out = new Uint8Array(44 + dataLen);
  const dv = new DataView(out.buffer);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) out[o + i] = s.charCodeAt(i); };
  str(0, 'RIFF');
  dv.setUint32(4, 36 + dataLen, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true); // PCM
  dv.setUint16(22, nCh, true);
  dv.setUint32(24, sampleRate, true);
  dv.setUint32(28, sampleRate * blockAlign, true);
  dv.setUint16(32, blockAlign, true);
  dv.setUint16(34, bitDepth, true);
  str(36, 'data');
  dv.setUint32(40, dataLen, true);
  let o = 44;
  if (bitDepth === 16) {
    for (let i = 0; i < frames; i++) {
      for (let c = 0; c < nCh; c++) {
        let s = +channels[c][i];
        if (!(s === s)) s = 0; // NaN
        s = s < -1 ? -1 : s > 1 ? 1 : s;
        dv.setInt16(o, s < 0 ? Math.round(s * 32768) : Math.round(s * 32767), true);
        o += 2;
      }
    }
  } else {
    for (let i = 0; i < frames; i++) {
      for (let c = 0; c < nCh; c++) {
        let s = +channels[c][i];
        if (!(s === s)) s = 0;
        s = s < -1 ? -1 : s > 1 ? 1 : s;
        const v = s < 0 ? Math.round(s * 8388608) : Math.round(s * 8388607);
        out[o] = v & 0xff; out[o + 1] = (v >> 8) & 0xff; out[o + 2] = (v >> 16) & 0xff;
        o += 3;
      }
    }
  }
  return out;
}

// Read the basic fields back from a canonical WAV produced above (or any WAV
// whose chunks can be walked). Used by tests and for sanity checks.
export function decodeWavInfo(u8) {
  if (!(u8 instanceof Uint8Array) || u8.length < 12) throw new Error('decodeWavInfo: not a WAV file');
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const tag = (o) => String.fromCharCode(u8[o], u8[o + 1], u8[o + 2], u8[o + 3]);
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('decodeWavInfo: missing RIFF/WAVE header');
  let o = 12, fmt = null, dataLen = null;
  while (o + 8 <= u8.length) {
    const id = tag(o), len = dv.getUint32(o + 4, true);
    if (id === 'fmt ') fmt = { format: dv.getUint16(o + 8, true), channels: dv.getUint16(o + 10, true), sampleRate: dv.getUint32(o + 12, true), bitDepth: dv.getUint16(o + 22, true) };
    else if (id === 'data') { dataLen = len; break; }
    o += 8 + len + (len & 1);
  }
  if (!fmt || dataLen == null) throw new Error('decodeWavInfo: missing fmt or data chunk');
  const blockAlign = fmt.channels * (fmt.bitDepth / 8);
  return { sampleRate: fmt.sampleRate, channels: fmt.channels, bitDepth: fmt.bitDepth, frames: blockAlign ? Math.floor(dataLen / blockAlign) : 0, dataLength: dataLen, format: fmt.format };
}
