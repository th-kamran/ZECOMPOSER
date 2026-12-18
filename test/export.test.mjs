import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

import { encodeWav, decodeWavInfo } from '../js/export/wav.js';
import { encodeMp3 } from '../js/export/mp3.js';
import { scoreToMidi } from '../js/export/midi.js';
import { makeZip } from '../js/export/zip.js';
import { certificatePdf } from '../js/export/pdf.js';
import { compose } from '../js/core/composer.js';

const here = dirname(fileURLToPath(import.meta.url));
const ascii = (u8, a, b) => String.fromCharCode(...u8.subarray(a, b));

// ---------- WAV ----------
test('wav: 16-bit stereo header and data', () => {
  const n = 1000;
  const L = new Float32Array(n).map((_, i) => Math.sin(i / 10));
  const R = new Float32Array(n).fill(2); // clipped
  R[5] = NaN;
  const u8 = encodeWav([L, R], 44100);
  assert.equal(ascii(u8, 0, 4), 'RIFF');
  assert.equal(ascii(u8, 8, 16), 'WAVEfmt ');
  const dv = new DataView(u8.buffer);
  assert.equal(dv.getUint32(4, true), u8.length - 8);
  assert.equal(dv.getUint32(40, true), n * 4);
  assert.equal(u8.length, 44 + n * 4);
  assert.equal(dv.getUint32(28, true), 44100 * 4);
  assert.equal(dv.getInt16(44 + 2, true), 32767); // clipped right sample
  assert.equal(dv.getInt16(44 + 5 * 4 + 2, true), 0); // NaN -> 0
  assert.deepEqual(decodeWavInfo(u8), { sampleRate: 44100, channels: 2, bitDepth: 16, frames: n, dataLength: n * 4, format: 1 });
});

test('wav: 24-bit mono, empty input, invalid input', () => {
  const u8 = encodeWav([new Float32Array([-1, 0, 1])], 48000, { bitDepth: 24 });
  const info = decodeWavInfo(u8);
  assert.equal(info.bitDepth, 24);
  assert.equal(info.frames, 3);
  assert.equal(u8.length, 44 + 9);
  assert.deepEqual([...u8.subarray(44, 47)], [0x00, 0x00, 0x80]); // -1 -> -8388608
  assert.deepEqual([...u8.subarray(50, 53)], [0xff, 0xff, 0x7f]);
  const empty = encodeWav([new Float32Array(0), new Float32Array(0)], 44100);
  assert.equal(empty.length, 44);
  assert.equal(decodeWavInfo(empty).frames, 0);
  assert.throws(() => encodeWav([], 44100), /channels/);
  assert.throws(() => encodeWav([new Float32Array(2), new Float32Array(3)], 44100), /same length/);
  assert.throws(() => encodeWav([new Float32Array(2)], NaN), /sample rate/);
  assert.throws(() => encodeWav([new Float32Array(2)], 44100, { bitDepth: 8 }), /bitDepth/);
});

// ---------- MIDI ----------
function parseMidi(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  assert.equal(ascii(u8, 0, 4), 'MThd');
  assert.equal(dv.getUint32(4), 6);
  const format = dv.getUint16(8), ntrks = dv.getUint16(10), division = dv.getUint16(12);
  let o = 14;
  const tracks = [];
  for (let t = 0; t < ntrks; t++) {
    assert.equal(ascii(u8, o, o + 4), 'MTrk', 'track ' + t + ' chunk id');
    const len = dv.getUint32(o + 4);
    const end = o + 8 + len;
    assert.ok(end <= u8.length, 'track length within file');
    assert.deepEqual([...u8.subarray(end - 3, end)], [0xff, 0x2f, 0x00], 'ends with end-of-track');
    let p = o + 8, tick = 0, status = 0;
    const events = [];
    const vlq = () => { let v = 0, b; do { b = u8[p++]; v = (v << 7) | (b & 0x7f); } while (b & 0x80); return v; };
    while (p < end) {
      tick += vlq();
      let b = u8[p];
      if (b & 0x80) { status = b; p++; } else assert.ok(status, 'running status without status');
      if (status === 0xff) {
        const type = u8[p++]; const l = vlq();
        events.push({ tick, meta: type, data: u8.subarray(p, p + l) });
        p += l;
        if (type === 0x2f) { assert.equal(p, end, 'end-of-track is last'); break; }
      } else {
        const hi = status & 0xf0, ch = status & 0x0f;
        const n = hi === 0xc0 || hi === 0xd0 ? 1 : 2;
        const data = [...u8.subarray(p, p + n)]; p += n;
        data.forEach((d) => assert.ok(d < 128, 'data byte < 128'));
        events.push({ tick, type: hi, ch, data });
      }
    }
    assert.equal(p, end, 'parsed exactly the track length');
    tracks.push(events);
    o = end;
  }
  assert.equal(o, u8.length, 'no trailing bytes');
  return { format, ntrks, division, tracks };
}

test('midi: composed pop song parses', () => {
  const score = compose({ genre: 'pop', seed: 3, instrumental: false, engine: 'lite', topic: 'test' });
  const mid = scoreToMidi(score);
  const m = parseMidi(mid);
  assert.equal(m.format, 1);
  assert.equal(m.division, 480);
  assert.equal(m.ntrks, score.tracks.length + 1);
  const tempo = m.tracks[0].find((e) => e.meta === 0x51);
  assert.equal((tempo.data[0] << 16) | (tempo.data[1] << 8) | tempo.data[2], Math.round(60e6 / score.bpm));
  const name = m.tracks[0].find((e) => e.meta === 0x03);
  assert.equal(new TextDecoder().decode(name.data), score.spec.title);
  score.tracks.forEach((tr, i) => {
    const evs = m.tracks[i + 1];
    const ons = evs.filter((e) => e.type === 0x90 && e.data[1] > 0);
    const offs = evs.filter((e) => e.type === 0x80);
    assert.equal(ons.length, offs.length, tr.id + ': balanced note on/off');
    if (tr.stem === 'drums') {
      evs.filter((e) => e.type).forEach((e) => assert.equal(e.ch, 9, 'drums on channel 10'));
      if (tr.inst === 'kick') ons.forEach((e) => assert.equal(e.data[0], 36));
      if (tr.inst === 'riser') assert.equal(ons.length, 0);
    } else {
      evs.filter((e) => e.type).forEach((e) => assert.notEqual(e.ch, 9));
      assert.ok(ons.length > 0, tr.id + ' has notes');
    }
    // sounding count per pitch never goes above 1 or below 0
    const sounding = new Map();
    for (const e of evs) {
      if (!e.type || (e.type !== 0x90 && e.type !== 0x80)) continue;
      const k = e.data[0];
      const c = (sounding.get(k) || 0) + (e.type === 0x90 ? 1 : -1);
      assert.ok(c === 0 || c === 1, tr.id + ' overlapping pitch ' + k);
      sounding.set(k, c);
    }
  });
  const vocalIdx = score.tracks.findIndex((t) => t.id === 'vocal');
  const lyrics = m.tracks[vocalIdx + 1].filter((e) => e.meta === 0x05);
  assert.ok(lyrics.length > 0, 'vocal lyric events');
});

test('midi: edge cases', () => {
  const empty = parseMidi(scoreToMidi({ bpm: 100, tracks: [] }));
  assert.equal(empty.ntrks, 1);
  const odd = scoreToMidi({
    bpm: NaN, spec: { title: '日本語の歌 '.repeat(200) },
    tracks: [
      { id: 'x', stem: 'melody', inst: 'nope', notes: [
        { t: -5, d: 1, m: 60, v: 0.5 }, { t: 0.5, d: 2, m: 60, v: 2 }, { t: 0.5, d: 1, m: 60, v: 0.1 },
        { t: 1e12, d: 1, m: 200, v: NaN }, { t: NaN, d: 1, m: 60 }, { t: 3, d: 0, m: -4, v: 0.5, syl: 'la' }, null,
      ] },
      { id: 'v', stem: 'drums', inst: 'vinyl', notes: [{ t: 0, d: 1, m: 60, v: 1 }] },
    ],
  });
  const m = parseMidi(odd);
  assert.equal(m.ntrks, 3);
  const ons = m.tracks[1].filter((e) => e.type === 0x90);
  assert.ok(ons.every((e) => e.data[0] <= 127 && e.data[1] >= 1 && e.data[1] <= 127));
  assert.equal(m.tracks[2].filter((e) => e.type === 0x90).length, 0);
  assert.throws(() => scoreToMidi(null), /score/);
});

// ---------- ZIP ----------
test('zip: opens with python zipfile', () => {
  const dir = mkdtempSync(join(tmpdir(), 'zc-zip-'));
  try {
    const big = new Uint8Array(200000).map((_, i) => (i * 7) & 0xff);
    const zip = makeZip([
      { name: 'song.wav', data: big },
      { name: 'stems/drums.txt', data: 'hello' },
      { name: 'Lyrics – 日本語.txt', data: 'ünïcødé ♪' },
      { name: 'empty.bin', data: new Uint8Array(0) },
    ]);
    const f = join(dir, 'a.zip');
    writeFileSync(f, zip);
    const out = execFileSync('python3', ['-I', '-c', 'import zipfile,sys; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print(z.namelist()); assert z.read("stems/drums.txt")==b"hello"', f]).toString();
    assert.match(out, /song\.wav/);
    assert.match(out, /日本語/);
    try { execFileSync('unzip', ['-t', f], { stdio: 'pipe' }); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    const ez = join(dir, 'e.zip');
    writeFileSync(ez, makeZip([]));
    execFileSync('python3', ['-I', '-c', 'import zipfile,sys; z=zipfile.ZipFile(sys.argv[1]); assert z.namelist()==[]', ez]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  assert.throws(() => makeZip([{ name: '', data: 'x' }]), /name/);
  assert.throws(() => makeZip([{ name: 'a', data: 'x' }, { name: 'a', data: 'y' }]), /duplicate/);
  assert.throws(() => makeZip('nope'), /array/);
});

// ---------- PDF ----------
function checkPdf(u8) {
  const s = ascii(u8, 0, u8.length);
  assert.ok(s.startsWith('%PDF-1.4'));
  assert.ok(s.trimEnd().endsWith('%%EOF'));
  const sx = Number(/startxref\s+(\d+)/.exec(s)[1]);
  assert.equal(s.slice(sx, sx + 4), 'xref');
  const m = /xref\n0 (\d+)\n/.exec(s.slice(sx));
  const count = Number(m[1]);
  let p = sx + m[0].length;
  for (let i = 0; i < count; i++) {
    const entry = s.slice(p, p + 20);
    assert.equal(entry.length, 20);
    if (i > 0) {
      const off = Number(entry.slice(0, 10));
      assert.equal(s.slice(off, off + `${i} 0 obj`.length), `${i} 0 obj`, 'xref offset for object ' + i);
    }
    p += 20;
  }
  const len = Number(/\/Length (\d+) >>\nstream\n/.exec(s)[1]);
  const start = s.indexOf('stream\n') + 7;
  assert.equal(s.slice(start + len, start + len + 10), '\nendstream');
  return s;
}

test('pdf: certificate is a valid PDF with the statements', () => {
  const u8 = certificatePdf({ title: 'Midnight (Drive) \\ Remix', artist: 'Zeyk', createdAt: '2026-12-18T10:30:00Z', genre: 'pop', bpm: 120, key: 9, durationSec: 154, seed: 12345, engine: 'ZE-1 Studio', songId: 'ZC-ABCD-1234' });
  const s = checkPdf(u8);
  assert.match(s, /Certificate of Creation/);
  assert.match(s, /Midnight \\\(Drive\\\) \\\\ Remix/);
  assert.match(s, /procedurally in the creator's own web browser/);
  assert.match(s, /claims no ownership of this music/);
  assert.match(s, /ZC-ABCD-1234/);
  assert.match(s, /18 December 2026/);
  assert.match(s, /0\.035 0\.090 0\.255 RG/);
  assert.match(s, /0\.910 0\.267 0\.118 RG/);
});

test('pdf: long, unicode and missing fields', () => {
  const s = checkPdf(certificatePdf({ title: '音楽 '.repeat(100) + 'x'.repeat(500), artist: '', createdAt: '2026-01-01T00:00:00Z', bpm: NaN, key: null }));
  assert.match(s, /ZECOMPOSER user/);
  assert.match(s, /\?\?/);
  assert.match(s, /\.\.\.\) Tj/);
  checkPdf(certificatePdf({ title: 'Café', createdAt: undefined }));
  assert.throws(() => certificatePdf({ title: 'x', createdAt: 'not a date' }), /createdAt/);
  assert.throws(() => certificatePdf(null), /object/);
});

// ---------- MP3 ----------
const lame = new Function(readFileSync(join(here, '../vendor/lame.min.js'), 'utf8') + '; return lamejs;')();

test('mp3: encodes a 440 Hz sine', async () => {
  const sr = 44100;
  const L = new Float32Array(sr).map((_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * i) / sr));
  const R = L.slice();
  const progress = [];
  const mp3 = await encodeMp3([L, R], sr, { lame, kbps: 192, onProgress: (p) => progress.push(p) });
  assert.ok(mp3.length > 1000, 'mp3 size ' + mp3.length);
  const id3 = ascii(mp3, 0, 3) === 'ID3';
  assert.ok(id3 || (mp3[0] === 0xff && (mp3[1] & 0xe0) === 0xe0), 'frame sync');
  assert.equal(progress.at(-1), 1);
  assert.ok(progress.every((p, i) => p >= 0 && p <= 1 && (i === 0 || p >= progress[i - 1])));
});

test('mp3: mono, empty, invalid', async () => {
  const mono = await encodeMp3([new Float32Array(48000).fill(NaN)], 48000, { lame, kbps: 128 });
  assert.ok(mono.length > 100);
  assert.equal(mono[0], 0xff);
  const empty = await encodeMp3([new Float32Array(0), new Float32Array(0)], 44100, { lame });
  assert.ok(empty instanceof Uint8Array);
  await assert.rejects(encodeMp3([new Float32Array(10)], 44000, { lame }), /sample rate/);
  await assert.rejects(encodeMp3([], 44100, { lame }), /channels/);
});
