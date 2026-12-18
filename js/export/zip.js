// Store-only ZIP writer (no compression): audio is already compressed or
// does not shrink much, and this keeps the code tiny and fast.

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(u8) {
  let c = 0xffffffff;
  for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(d) {
  const year = Math.max(1980, Math.min(2107, d.getFullYear()));
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

export function makeZip(files) {
  if (!Array.isArray(files)) throw new Error('makeZip: files must be an array of { name, data }');
  if (files.length > 0xffff) throw new Error('makeZip: too many files');
  const te = new TextEncoder();
  const { time, date } = dosDateTime(new Date());
  const seen = new Set();
  const entries = files.map((f, i) => {
    if (!f || typeof f.name !== 'string' || !f.name.trim()) throw new Error('makeZip: file ' + i + ' needs a non-empty name');
    let name = f.name.replace(/\\/g, '/').replace(/^\/+/, '');
    if (name.split('/').some((p) => p === '..')) throw new Error('makeZip: file name may not contain "..": ' + f.name);
    if (seen.has(name)) throw new Error('makeZip: duplicate file name ' + name);
    seen.add(name);
    let data = f.data;
    if (typeof data === 'string') data = te.encode(data);
    else if (data instanceof ArrayBuffer) data = new Uint8Array(data);
    else if (ArrayBuffer.isView(data) && !(data instanceof Uint8Array)) data = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    else if (data == null) data = new Uint8Array(0);
    if (!(data instanceof Uint8Array)) throw new Error('makeZip: data of ' + name + ' must be a Uint8Array or string');
    const nameBytes = te.encode(name);
    if (nameBytes.length > 0xffff) throw new Error('makeZip: file name too long');
    return { nameBytes, data, crc: crc32(data) };
  });

  let size = 22;
  for (const e of entries) size += 30 + e.nameBytes.length + e.data.length + 46 + e.nameBytes.length;
  if (size > 0xffffffff) throw new Error('makeZip: archive larger than 4 GB is not supported');
  const out = new Uint8Array(size);
  const dv = new DataView(out.buffer);
  let o = 0;
  const FLAGS = 0x0800; // UTF-8 names
  for (const e of entries) {
    e.offset = o;
    dv.setUint32(o, 0x04034b50, true);
    dv.setUint16(o + 4, 20, true); // version needed
    dv.setUint16(o + 6, FLAGS, true);
    dv.setUint16(o + 8, 0, true); // stored
    dv.setUint16(o + 10, time, true);
    dv.setUint16(o + 12, date, true);
    dv.setUint32(o + 14, e.crc, true);
    dv.setUint32(o + 18, e.data.length, true);
    dv.setUint32(o + 22, e.data.length, true);
    dv.setUint16(o + 26, e.nameBytes.length, true);
    dv.setUint16(o + 28, 0, true);
    out.set(e.nameBytes, o + 30);
    o += 30 + e.nameBytes.length;
    out.set(e.data, o);
    o += e.data.length;
  }
  const cdStart = o;
  for (const e of entries) {
    dv.setUint32(o, 0x02014b50, true);
    dv.setUint16(o + 4, 0x0314, true); // made by: Unix, spec 2.0
    dv.setUint16(o + 6, 20, true);
    dv.setUint16(o + 8, FLAGS, true);
    dv.setUint16(o + 10, 0, true);
    dv.setUint16(o + 12, time, true);
    dv.setUint16(o + 14, date, true);
    dv.setUint32(o + 16, e.crc, true);
    dv.setUint32(o + 20, e.data.length, true);
    dv.setUint32(o + 24, e.data.length, true);
    dv.setUint16(o + 28, e.nameBytes.length, true);
    dv.setUint16(o + 30, 0, true); // extra
    dv.setUint16(o + 32, 0, true); // comment
    dv.setUint16(o + 34, 0, true); // disk
    dv.setUint16(o + 36, 0, true); // internal attrs
    dv.setUint32(o + 38, (0o100644 << 16) >>> 0, true); // external attrs: regular file rw-r--r--
    dv.setUint32(o + 42, e.offset, true);
    out.set(e.nameBytes, o + 46);
    o += 46 + e.nameBytes.length;
  }
  const cdSize = o - cdStart;
  dv.setUint32(o, 0x06054b50, true);
  dv.setUint16(o + 4, 0, true);
  dv.setUint16(o + 6, 0, true);
  dv.setUint16(o + 8, entries.length, true);
  dv.setUint16(o + 10, entries.length, true);
  dv.setUint32(o + 12, cdSize, true);
  dv.setUint32(o + 16, cdStart, true);
  dv.setUint16(o + 20, 0, true);
  return out;
}
