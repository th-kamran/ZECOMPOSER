// Standard MIDI File (type 1) export of a composed score.

const PPQ = 480;
const MAX_TICK = 0x0fffffff; // largest value a 4-byte VLQ can hold

export const GM_PROGRAM = {
  piano: 0, epiano: 4, organ: 16, guitar: 24, acousticGuitar: 25, upright: 32,
  synthBass: 38, acidBass: 33, pickBass: 34, roundBass: 38, sub808: 38,
  strings: 48, pad: 89, darkPad: 90, drone: 91, supersaw: 81, pluck: 84,
  bell: 10, musicBox: 10, glock: 11, flute: 73, sax: 65, guitarLead: 29,
  sitar: 104, voice: 53, acid: 87, stab: 62,
};

export const GM_DRUM = { kick: 36, snare: 38, clap: 39, hat: 42, ohat: 46, ride: 51, crash: 49, tom: 45, tomHi: 50, perc: 70 };

const enc = new TextEncoder();

function vlq(n) {
  n = Math.max(0, Math.min(MAX_TICK, Math.floor(n)));
  const bytes = [n & 0x7f];
  while ((n >>>= 7)) bytes.unshift((n & 0x7f) | 0x80);
  return bytes;
}

function metaText(type, text, maxBytes = 255) {
  let b = enc.encode(String(text ?? ''));
  if (b.length > maxBytes) {
    // trim without splitting a UTF-8 sequence
    let n = maxBytes;
    while (n > 0 && (b[n] & 0xc0) === 0x80) n--;
    b = b.subarray(0, n);
  }
  return [0xff, type, ...vlq(b.length), ...b];
}

const toTick = (beats) => {
  const t = Math.round(+beats * PPQ);
  return t === t ? Math.max(0, Math.min(MAX_TICK, t)) : NaN;
};

function buildTrack(events, endTick) {
  // events: { tick, order, bytes }. order: 0 note-off, 1 meta/control, 2 note-on
  events.sort((a, b) => a.tick - b.tick || a.order - b.order || a.seq - b.seq);
  let cap = 64 + events.length * 8;
  for (const e of events) cap += e.bytes.length;
  const buf = new Uint8Array(cap);
  let o = 8, last = 0;
  const put = (arr) => { for (let i = 0; i < arr.length; i++) buf[o++] = arr[i]; };
  for (const e of events) {
    put(vlq(e.tick - last));
    put(e.bytes);
    last = e.tick;
  }
  put(vlq(Math.max(0, endTick - last)));
  put([0xff, 0x2f, 0x00]);
  const len = o - 8;
  buf.set([0x4d, 0x54, 0x72, 0x6b, (len >>> 24) & 0xff, (len >>> 16) & 0xff, (len >>> 8) & 0xff, len & 0xff], 0);
  return buf.subarray(0, o);
}

export function scoreToMidi(score) {
  if (!score || typeof score !== 'object') throw new Error('scoreToMidi: score must be an object');
  const tracks = Array.isArray(score.tracks) ? score.tracks : [];
  if (tracks.length > 65534) throw new Error('scoreToMidi: too many tracks');
  const bpm = Number.isFinite(+score.bpm) && +score.bpm > 0 ? Math.min(1000, Math.max(1, +score.bpm)) : 120;
  const beatsPerBar = Number.isInteger(score.beatsPerBar) && score.beatsPerBar > 0 && score.beatsPerBar < 128 ? score.beatsPerBar : 4;
  const title = (score.spec && score.spec.title) || 'ZECOMPOSER song';
  let seq = 0;
  const ev = (list, tick, order, bytes) => list.push({ tick, order, bytes, seq: seq++ });

  const out = [];
  let songEnd = toTick(score.totalBeats) || 0;

  // Per-track events, built first so the tempo track can end at the song end.
  let nextCh = 0;
  const built = tracks.map((tr, idx) => {
    tr = tr || {};
    const isDrum = tr.stem === 'drums';
    let ch;
    if (isDrum) ch = 9;
    else { ch = nextCh % 15; if (ch >= 9) ch += 1; nextCh++; }
    const list = [];
    ev(list, 0, 1, metaText(0x03, tr.id || tr.inst || 'Track ' + (idx + 1)));
    if (!isDrum) {
      const prog = GM_PROGRAM[tr.inst] ?? 0;
      ev(list, 0, 1, [0xc0 | ch, prog & 0x7f]);
    }
    const gain = Number.isFinite(+tr.gain) ? +tr.gain : 1;
    ev(list, 0, 1, [0xb0 | ch, 7, Math.max(0, Math.min(127, Math.round(gain * 100)))]);
    const pan = Number.isFinite(+tr.pan) ? Math.max(-1, Math.min(1, +tr.pan)) : 0;
    ev(list, 0, 1, [0xb0 | ch, 10, Math.max(0, Math.min(127, Math.round(64 + pan * 63)))]);

    // Collect notes, grouped by pitch so overlaps on one key never leave a
    // hanging note: a note that is re-struck before it ends is cut short.
    const byPitch = new Map();
    let end = 0;
    for (const n of Array.isArray(tr.notes) ? tr.notes : []) {
      if (!n) continue;
      let pitch;
      if (isDrum) {
        pitch = GM_DRUM[tr.inst];
        if (pitch == null) continue; // riser, vinyl, unknown: no GM equivalent
      } else {
        pitch = Math.round(+n.m);
        if (!(pitch === pitch)) continue;
        pitch = Math.max(0, Math.min(127, pitch));
      }
      const on = toTick(n.t);
      if (!(on === on)) continue;
      let dur = Math.round((+n.d || 0) * PPQ);
      if (!(dur > 0)) dur = isDrum ? PPQ / 8 : 1;
      const off = Math.min(MAX_TICK, on + dur);
      let v = +n.v;
      if (!(v === v)) v = 0.8;
      const vel = Math.max(1, Math.min(127, Math.round(v * 110) + 10));
      if (!byPitch.has(pitch)) byPitch.set(pitch, []);
      byPitch.get(pitch).push({ on, off, vel, syl: n.syl });
    }
    for (const [pitch, notes] of byPitch) {
      notes.sort((a, b) => a.on - b.on);
      for (let i = 0; i < notes.length; i++) {
        const n = notes[i];
        const next = notes[i + 1];
        let off = n.off;
        if (next && next.on < off) off = next.on;
        if (off <= n.on) {
          // Same start as the next note: keep only one of them (the louder wins).
          if (next) { next.vel = Math.max(next.vel, n.vel); if (n.syl && !next.syl) next.syl = n.syl; }
          continue;
        }
        if (n.syl != null && String(n.syl) !== '') ev(list, n.on, 1, metaText(0x05, n.syl));
        ev(list, n.on, 2, [0x90 | ch, pitch, n.vel]);
        ev(list, off, 0, [0x80 | ch, pitch, 0x40]);
        if (off > end) end = off;
      }
    }
    if (end > songEnd) songEnd = end;
    return list;
  });

  // Tempo / conductor track.
  const cond = [];
  ev(cond, 0, 1, metaText(0x03, title));
  const usq = Math.round(60000000 / bpm);
  ev(cond, 0, 1, [0xff, 0x51, 0x03, (usq >> 16) & 0xff, (usq >> 8) & 0xff, usq & 0xff]);
  ev(cond, 0, 1, [0xff, 0x58, 0x04, beatsPerBar, 2, 24, 8]);
  for (const s of Array.isArray(score.sections) ? score.sections : []) {
    const t = s && toTick(s.startBeat);
    if (t === t && t != null && s.label) ev(cond, t, 1, metaText(0x06, s.label));
  }
  out.push(buildTrack(cond, songEnd));
  for (const list of built) out.push(buildTrack(list, songEnd));

  const nTracks = out.length;
  const header = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, (nTracks >> 8) & 0xff, nTracks & 0xff, (PPQ >> 8) & 0xff, PPQ & 0xff];
  let size = header.length;
  for (const t of out) size += t.length;
  const bytes = new Uint8Array(size);
  bytes.set(header, 0);
  let o = header.length;
  for (const t of out) { bytes.set(t, o); o += t.length; }
  return bytes;
}
