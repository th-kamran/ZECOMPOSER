// One-page "Certificate of Creation" PDF, written by hand (PDF 1.4, standard
// Helvetica fonts, no embedded data), so it needs no library.

// Advance widths (1/1000 em) for WinAnsi codes 32..126.
const W_REG = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
const W_BOLD = [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584];

const PAGE_W = 595.28, PAGE_H = 841.89;
const NAVY = '0.035 0.090 0.255';
const ORANGE = '0.910 0.267 0.118';
const INK = '0.13 0.15 0.22';
const MUTED = '0.40 0.43 0.50';
const NOTE_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

// Keep only characters Helvetica/WinAnsi can show (Latin-1 printable).
function clean(s) {
  let out = '';
  for (const ch of String(s ?? '')) {
    const c = ch.codePointAt(0);
    if (c === 9 || c === 10 || c === 13) out += ' ';
    else if (c < 32 || c === 127 || (c >= 128 && c < 160)) continue;
    else if (c > 255) out += '?';
    else out += ch;
  }
  return out;
}

// PDF literal string body: escape ( ) \ and write bytes >= 128 as octal so the
// file stays pure ASCII (byte offsets then equal string offsets).
function pdfStr(s) {
  let out = '';
  for (const ch of clean(s)) {
    const c = ch.charCodeAt(0);
    if (ch === '(' || ch === ')' || ch === '\\') out += '\\' + ch;
    else if (c > 126) out += '\\' + c.toString(8).padStart(3, '0');
    else out += ch;
  }
  return '(' + out + ')';
}

function textWidth(s, size, bold) {
  const t = bold ? W_BOLD : W_REG;
  let w = 0;
  for (const ch of s) {
    const c = ch.charCodeAt(0);
    w += c >= 32 && c <= 126 ? t[c - 32] : 556;
  }
  return (w * size) / 1000;
}

// Greedy word wrap; words longer than a line are broken by character.
function wrap(s, size, bold, maxW) {
  const words = clean(s).split(' ').filter(Boolean);
  const lines = [];
  let line = '';
  for (let w of words) {
    while (textWidth(w, size, bold) > maxW) {
      let n = w.length;
      while (n > 1 && textWidth((line ? line + ' ' : '') + w.slice(0, n), size, bold) > maxW) n--;
      if (line && textWidth(line + ' ' + w.slice(0, n), size, bold) > maxW) { lines.push(line); line = ''; continue; }
      lines.push((line ? line + ' ' : '') + w.slice(0, n));
      line = '';
      w = w.slice(n);
    }
    if (!w) continue;
    const cand = line ? line + ' ' + w : w;
    if (textWidth(cand, size, bold) <= maxW) line = cand;
    else { lines.push(line); line = w; }
  }
  if (line) lines.push(line);
  return lines;
}

function limitLines(lines, max, size, bold, maxW) {
  if (lines.length <= max) return lines;
  const kept = lines.slice(0, max);
  let last = kept[max - 1];
  while (last && textWidth(last + '...', size, bold) > maxW) last = last.slice(0, -1);
  kept[max - 1] = last + '...';
  return kept;
}

function fmtDate(iso) {
  const d = iso == null || iso === '' ? new Date() : new Date(iso);
  if (isNaN(d.getTime())) throw new Error('certificatePdf: createdAt is not a valid date: ' + iso);
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const p = (n) => String(n).padStart(2, '0');
  return {
    d,
    text: d.getUTCDate() + ' ' + months[d.getUTCMonth()] + ' ' + d.getUTCFullYear() + ', ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()) + ' UTC',
    pdf: 'D:' + d.getUTCFullYear() + p(d.getUTCMonth() + 1) + p(d.getUTCDate()) + p(d.getUTCHours()) + p(d.getUTCMinutes()) + p(d.getUTCSeconds()) + 'Z',
  };
}

function fmtDuration(sec) {
  sec = +sec;
  if (!Number.isFinite(sec) || sec < 0) return '-';
  sec = Math.round(sec);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0');
}

function fmtKey(key) {
  if (key == null || key === '') return '-';
  if (typeof key === 'number' && Number.isFinite(key)) return NOTE_NAMES[((Math.round(key) % 12) + 12) % 12];
  return String(key);
}

const val = (v) => (v == null || v === '' || (typeof v === 'number' && !Number.isFinite(v)) ? '-' : String(v));

export function certificatePdf(info) {
  if (!info || typeof info !== 'object') throw new Error('certificatePdf: expected an object with song details');
  const { title, artist, createdAt, genre, bpm, key, durationSec, seed, engine, songId } = info;
  const songTitle = clean(title).trim() || 'Untitled';
  const creator = clean(artist).trim() || 'ZECOMPOSER user';
  const date = fmtDate(createdAt);

  const ops = [];
  const M = 40; // border inset
  const contentW = PAGE_W - 2 * 72;
  const cx = PAGE_W / 2;
  const text = (s, x, y, size, bold, color = INK) => ops.push(`BT ${color} rg /${bold ? 'F2' : 'F1'} ${size} Tf ${x.toFixed(2)} ${y.toFixed(2)} Td ${pdfStr(s)} Tj ET`);
  const center = (s, y, size, bold, color) => text(s, cx - textWidth(s, size, bold) / 2, y, size, bold, color);

  // Frame: thin navy border with a hairline inside it.
  ops.push(`q ${NAVY} RG 1.2 w ${M} ${M} ${(PAGE_W - 2 * M).toFixed(2)} ${(PAGE_H - 2 * M).toFixed(2)} re S Q`);
  ops.push(`q ${NAVY} RG 0.4 w ${M + 6} ${M + 6} ${(PAGE_W - 2 * M - 12).toFixed(2)} ${(PAGE_H - 2 * M - 12).toFixed(2)} re S Q`);

  let y = PAGE_H - 110;
  center('ZECOMPOSER', y, 11, true, NAVY);
  y -= 46;
  center('Certificate of Creation', y, 30, true, NAVY);
  y -= 22;
  ops.push(`q ${ORANGE} RG 3 w ${(cx - 60).toFixed(2)} ${y.toFixed(2)} m ${(cx + 60).toFixed(2)} ${y.toFixed(2)} l S Q`);
  y -= 40;
  center('This certifies that the song', y, 12, false, MUTED);
  y -= 32;

  // Title: shrink for long titles, at most 3 lines.
  let tSize = 24;
  let tLines = wrap(songTitle, tSize, true, contentW);
  while (tLines.length > 2 && tSize > 14) { tSize -= 2; tLines = wrap(songTitle, tSize, true, contentW); }
  tLines = limitLines(tLines, 3, tSize, true, contentW);
  for (const l of tLines) { center(l, y, tSize, true, INK); y -= tSize * 1.2; }
  y -= 12;
  center('was created by', y, 12, false, MUTED);
  y -= 26;
  for (const l of limitLines(wrap(creator, 16, true, contentW), 2, 16, true, contentW)) { center(l, y, 16, true, INK); y -= 20; }
  y -= 4;
  center('on ' + date.text, y, 12, false, MUTED);
  y -= 44;

  // Settings table.
  const rows = [
    ['Genre', val(genre)],
    ['Tempo', Number.isFinite(+bpm) && bpm !== '' && bpm != null ? Math.round(+bpm) + ' BPM' : '-'],
    ['Key', fmtKey(key)],
    ['Duration', fmtDuration(durationSec)],
    ['Engine', val(engine)],
    ['Seed', val(seed)],
    ['Fingerprint ID', val(songId)],
  ];
  const labelX = 110, valueX = 230, valueW = PAGE_W - 110 - valueX;
  text('SETTINGS', labelX, y, 9, true, ORANGE);
  y -= 8;
  ops.push(`q 0.85 0.86 0.90 RG 0.5 w ${labelX} ${y.toFixed(2)} m ${PAGE_W - 110} ${y.toFixed(2)} l S Q`);
  y -= 18;
  for (const [k, v] of rows) {
    text(k, labelX, y, 10.5, false, MUTED);
    const lines = limitLines(wrap(v, 10.5, true, valueW), 2, 10.5, true, valueW);
    for (const l of lines) { text(l, valueX, y, 10.5, true, INK); y -= 14; }
    if (!lines.length) y -= 14;
    y -= 4;
  }
  y -= 18;

  const statements = [
    "This music was generated procedurally in the creator's own web browser by ZECOMPOSER, using no samples or recordings from other works.",
    'ZECOMPOSER claims no ownership of this music. The creator may use it, including commercially, subject to the laws that apply to them. This is a record of creation, not a legal opinion or a registration.',
  ];
  const paraW = PAGE_W - 2 * 110;
  for (const p of statements) {
    for (const l of wrap(p, 10.5, false, paraW)) { text(l, 110, y, 10.5, false, INK); y -= 15; }
    y -= 9;
  }

  // Footer.
  ops.push(`q ${ORANGE} RG 1 w ${(cx - 20).toFixed(2)} 96 m ${(cx + 20).toFixed(2)} 96 l S Q`);
  center('Issued by ZECOMPOSER, the free in-browser music composer', 78, 8.5, false, MUTED);

  const content = ops.join('\n');
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    `<< /Title ${pdfStr('Certificate of Creation: ' + songTitle)} /Author ${pdfStr(creator)} /Producer (ZECOMPOSER) /Creator (ZECOMPOSER) /CreationDate (${date.pdf}) >>`,
  ];
  let pdf = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
  const offsets = [];
  // The binary comment above is 4 chars but written as bytes 0xE2.. -> 1 byte each.
  objs.forEach((o, i) => {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) pdf += String(off).padStart(10, '0') + ' 00000 n \n';
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info 7 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  const out = new Uint8Array(pdf.length);
  for (let i = 0; i < pdf.length; i++) out[i] = pdf.charCodeAt(i) & 0xff;
  return out;
}
