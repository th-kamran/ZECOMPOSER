// Lyrics: parsing [Verse]/[Chorus] tags, splitting words into syllables,
// and a free offline lyric writer (rhyme banks + the song's theme).

import { Rng } from './rng.js';
import { titleCase } from './prompt.js';

const TAG_MAP = {
  intro: 'intro', verse: 'verse', 'pre-chorus': 'prechorus', prechorus: 'prechorus', 'pre chorus': 'prechorus',
  'post-chorus': 'chorus', postchorus: 'chorus', 'post chorus': 'chorus',
  chorus: 'chorus', hook: 'chorus', refrain: 'chorus', bridge: 'bridge', outro: 'outro', break: 'break', drop: 'drop', interlude: 'break',
  instrumental: 'break', solo: 'break',
};
Object.setPrototypeOf(TAG_MAP, null);

// A repeat count such as "x2", "2x" or "×3" (at most 8, so a typo can't ask
// for a thousand copies; the 10-minute cap still applies after that).
const MAX_REPEAT = 8;
const COUNT = String.raw`(?:[x×]\s*(\d{1,2})|(\d{1,2})\s*[x×])`;
// A line that is only a repeat marker: "(x2)", "x2", "[2x]", "(repeat)", "Repeat x3".
const MARKER_LINE = new RegExp(String.raw`^[\[(]?\s*(?:${COUNT}|repeat(?:\s*[x×]?\s*(\d{1,2}))?)\s*[\])]?$`, 'i');
// A repeat count at the end of a sung line: "sing it loud (x2)", "oh x2".
const MARKER_END = new RegExp(String.raw`\s+[\[(]?\s*${COUNT}\s*[\])]?\s*$`, 'i');
// A repeat count at the end of a tag's name: "Chorus x2", "Hook (2x)".
const TAG_COUNT = new RegExp(String.raw`\s*[\[(]?\s*${COUNT}\s*[\])]?\s*$`, 'i');
const countOf = (m) => Math.max(1, Math.min(MAX_REPEAT, Number(m[1] || m[2] || m[3] || 2)));

const SECTION_WORD = String.raw`(?:pre[\s-]?chorus|post[\s-]?chorus|intro|verse|chorus|hook|refrain|bridge|outro|break|drop|interlude|instrumental|solo)`;
// Words that may come before a section name: "[Final Chorus]", "(Last Hook)".
const QUALIFIER = /^(?:final|last|first|second|third|fourth|main|big|double|repeat)\s+/;
// A tag written in round brackets must name a section: "(Chorus)", "(Verse 2)",
// "(Hook x2)", "(Verse 2: Kamran)". Anything else in round brackets, like
// "(oh yeah)", is an ad-lib that a backing voice sings.
const PAREN_TAG = new RegExp(String.raw`^(?:(?:final|last|first|second|third|fourth|main|big|double)\s+)?${SECTION_WORD}(?:\s*\d{1,2})?(?:\s*[\[(]?\s*${COUNT}\s*[\])]?)?\s*(?:[:\-–—].*)?$`, 'i');
const BARE_TAG = new RegExp(String.raw`^((?:verse|chorus|bridge|intro|outro|hook|pre-chorus)\s*\d*)(?:\s*[\[(]?\s*${COUNT}\s*[\])]?)?\s*:?$`, 'i');
const REPEAT_TAG = new RegExp(String.raw`^repeat\s+(${SECTION_WORD})(?:\s*\d{1,2})?(?:\s*[\[(]?\s*${COUNT}\s*[\])]?)?$`, 'i');

// The section type a tag's name stands for ("Verse 2" -> verse, "Final
// Chorus" -> chorus). Unknown names give verse, as they always have.
function typeOf(name) {
  name = name.toLowerCase().replace(TAG_COUNT, '').replace(/:.*$|\s+[-–—]\s.*$/, '').replace(/\d+/g, '').trim();
  const bare = name.replace(QUALIFIER, '');
  for (const n of [name, bare]) {
    if (TAG_MAP[n]) return TAG_MAP[n];
    const k = Object.keys(TAG_MAP).find((key) => n.startsWith(key));
    if (k) return TAG_MAP[k];
  }
  // "[Guitar Solo]", "[Piano Instrumental]": an instrumental break.
  if (/\b(?:solo|instrumental)\b/.test(name)) return 'break';
  return 'verse';
}

// The parts of a lyric line: what the lead sings, and the ad-libs in round
// brackets at its start ("(Hey) I love you") or end ("I love you (oh yeah)")
// that a quieter backing voice echoes. Brackets in the middle of a line are
// sung by the lead as before. A line that is only ad-libs (a section with
// nothing else to sing) is sung by the lead, without the brackets.
export function lineParts(line) {
  let lead = String(line).trim();
  const pre = [], post = [];
  let m;
  while ((m = lead.match(/^\(([^()]*)\)\s*/))) { pre.push(m[1].trim()); lead = lead.slice(m[0].length); }
  while ((m = lead.match(/\s*\(([^()]*)\)$/))) { post.unshift(m[1].trim()); lead = lead.slice(0, lead.length - m[0].length); }
  if (!lineSyllables(lead).length) return { lead: [...pre, lead, ...post].filter(Boolean).join(' '), pre: '', post: '' };
  return { lead, pre: pre.filter(Boolean).join(' '), post: post.filter(Boolean).join(' ') };
}

// Syllables the lead sings on a line (ad-libs left out).
export const leadSyllables = (line) => lineSyllables(lineParts(line).lead);

const isAdlibLine = (line) => /^\(/.test(line) && !line.replace(/\([^()]*\)/g, '').trim();

// Lyrics to sections. Tags are [Anything], a section name in round brackets
// ("(Chorus)", "(Verse 2)") or a bare "Verse 2:". Whole lines in round
// brackets that are not tags are ad-libs: they are joined to the sung line
// before them (or the next one, at the start of a section) and echoed by a
// backing voice, never sung as lines of their own. Repeat markers repeat
// rather than being sung: "(x2)" after a section, or a tag like
// "[Chorus x2]", repeats the section; "line (x2)", or "(x2)" between lines of
// a section, repeats the line; "[Repeat Chorus]" sings the last chorus again.
export function parseLyrics(text = '') {
  const sections = [];
  let cur = null;
  let pending = []; // ad-libs waiting for the next sung line
  let marker = 0; // an own-line repeat marker after the last line of `cur`
  const lastSung = () => (cur && cur.lines.length ? cur : [...sections].reverse().find((s) => s.lines.length));
  const repeatLine = (sec, n) => { const l = sec.lines.at(-1); for (let i = 1; i < n; i++) sec.lines.push(l); };
  // At the end of a block, a marker repeats the whole section; before
  // another line of the same block, only the line above it.
  const settleMarker = (endOfBlock) => {
    if (!marker || !cur) { marker = 0; return; }
    if (endOfBlock && cur.lines.length >= 2) cur.repeat = Math.min(MAX_REPEAT, (cur.repeat || 1) * marker);
    else repeatLine(cur, marker);
    marker = 0;
  };
  // Ad-libs with no sung line after them: they echo the last sung line, or
  // are the only thing a section sings.
  const flushPending = () => {
    if (!pending.length) return;
    const target = cur && cur.lines.length ? cur : !cur ? lastSung() : null;
    if (target) target.lines[target.lines.length - 1] += ' ' + pending.join(' ');
    else {
      if (!cur) { cur = { type: null, lines: [] }; sections.push(cur); }
      cur.lines.push(...pending);
    }
    pending = [];
  };
  const startSection = (type, tag, repeat) => {
    settleMarker(true);
    flushPending();
    cur = { type, lines: [], tag };
    if (repeat > 1) cur.repeat = repeat;
    sections.push(cur);
  };
  for (const rawLine of text.replace(/\r/g, '').split('\n')) {
    const line = rawLine.trim();
    const sq = line.match(/^\[([^\]]+)\]$/);
    const rd = line.match(/^\(([^)]+)\)$/);
    const inner = (sq || rd || [])[1]?.trim() || '';
    let m;
    // "[Repeat Chorus]": the last section of that type, sung again.
    if ((sq || rd) && (m = inner.match(REPEAT_TAG))) {
      settleMarker(true);
      flushPending();
      const type = typeOf(m[1]);
      // The last section tagged with that word ("[Hook]" for "Repeat Hook"),
      // else the last one of that type.
      const word = m[1].toLowerCase().replace(/[\s-]/g, '');
      const tagged = (s) => (s.tag || '').toLowerCase().replace(/[\s-]/g, '').includes(word);
      const prior = [...sections].reverse().filter((s) => s.type === type && s.lines.length);
      const src = prior.find(tagged) || prior[0];
      const copies = m[2] || m[3] ? countOf(m.slice(1)) : 1;
      if (src) for (let i = 0; i < copies; i++) sections.push({ type, lines: src.lines.slice(), ...(src.tag ? { tag: src.tag } : {}) });
      cur = null;
      continue;
    }
    if ((m = line.match(MARKER_LINE))) {
      const n = countOf(m);
      if (cur && cur.lines.length) { settleMarker(false); marker = n; }
      else {
        // After a blank line: the section before it is sung again.
        const prev = sections.at(-1);
        if (prev && prev.lines.length) prev.repeat = Math.min(MAX_REPEAT, (prev.repeat || 1) * n);
      }
      continue;
    }
    const bare = !sq && !rd && line.match(BARE_TAG);
    if (sq || (rd && PAREN_TAG.test(inner)) || bare) {
      const name = sq || rd ? inner : bare[1];
      const cm = (sq || rd ? inner : line.replace(/\s*:$/, '')).match(TAG_COUNT);
      // `tag` keeps the user's own tag line ("[Hook]", "(Refrain)", "Verse 2:")
      // so lyrics written back after trimming keep their own names; a repeat
      // count is taken out of it, since the copies are written out.
      const tag = cm ? line.replace(cm[0].replace(/^\s+/, ''), '').replace(/\s+([\])]|:)$/, '$1').replace(/\s+$/, '') : line;
      startSection(typeOf(name), tag, cm ? countOf(cm) : 1);
      continue;
    }
    if (!line) { settleMarker(true); cur = cur && cur.lines.length ? null : cur; continue; }
    if (isAdlibLine(line)) {
      settleMarker(false);
      if (cur && cur.lines.length) cur.lines[cur.lines.length - 1] += ' ' + line;
      else pending.push(line);
      continue;
    }
    settleMarker(false);
    if (!cur) { cur = { type: null, lines: [] }; sections.push(cur); }
    let sung = line, n = 1;
    if ((m = sung.match(MARKER_END)) && lineSyllables(sung.slice(0, m.index)).length) { n = countOf(m); sung = sung.slice(0, m.index).trim(); }
    if (pending.length) { sung = pending.join(' ') + ' ' + sung; pending = []; }
    cur.lines.push(sung);
    repeatLine(cur, n);
  }
  settleMarker(true);
  flushPending();
  // Untagged blocks: a block that repeats is the chorus, the rest are verses.
  const seen = new Map();
  for (const s of sections) if (!s.type) {
    const k = s.lines.join('|').toLowerCase();
    seen.set(k, (seen.get(k) || 0) + (s.repeat || 1));
  }
  for (const s of sections) if (!s.type) {
    s.type = seen.get(s.lines.join('|').toLowerCase()) > 1 ? 'chorus' : 'verse';
  }
  // Sections marked to repeat are written out as copies.
  const out = [];
  for (const s of sections) {
    const n = s.repeat || 1;
    delete s.repeat;
    out.push(s);
    for (let i = 1; i < n; i++) out.push({ ...s, lines: s.lines.slice() });
  }
  return out.filter((s) => s.lines.length || ['intro', 'outro', 'break', 'drop'].includes(s.type));
}

// Rough English syllable splitter: good enough to give each sung note a sound.
export function syllables(word) {
  const w = word.toLowerCase().replace(/[^a-z\u00C0-\u024F\u0900-\u097F']/g, '');
  if (!w) return [];
  if (/[\u0900-\u097F]/.test(w)) {
    // Devanagari: each consonant cluster + vowel sign is one syllable
    return w.match(/[\u0900-\u097F][\u093E-\u094D\u0901-\u0903]*/g) || [w];
  }
  if (w.length <= 3) return [w];
  const parts = w.match(/[^aeiouy]*[aeiouy]+(?:[^aeiouy]*$|[^aeiouy](?=[^aeiouy]))?/g);
  if (!parts) return [w];
  // Silent final "e" ("love", "time") joins the previous syllable
  if (parts.length > 1 && /^[^aeiouy]*e$/.test(parts[parts.length - 1]) && !/le$/.test(w)) {
    const last = parts.pop();
    parts[parts.length - 1] += last;
  }
  return parts;
}

export function lineSyllables(line) {
  const out = [];
  for (const word of line.split(/\s+/)) {
    const syl = syllables(word);
    syl.forEach((s, i) => out.push({ text: s, word, first: i === 0 }));
  }
  return out;
}

// Map a syllable to a sung vowel for the formant voice.
export function vowelOf(syl) {
  const s = syl.toLowerCase();
  if (/ee|ea|ie|ey$|y$|i[^aeiou]e/.test(s)) return 'i';
  if (/oo|ou|ew|ue|u[^aeiou]e/.test(s)) return 'u';
  if (/ai|ay|ei|a[^aeiou]e/.test(s)) return 'e';
  if (/igh|i[^aeiou]e|^my$|^i$|y[^aeiou]/.test(s)) return 'a';
  const v = s.match(/[aeiou]/);
  if (!v) return 'a';
  return { a: 'a', e: 'e', i: 'i', o: 'o', u: 'a' }[v[0]];
}

export function consonantOf(syl) {
  const c = syl.toLowerCase().match(/^[^aeiouy]+/);
  return c ? c[0] : '';
}

// ---------- Lyric writer ----------

const RHYMES = [
  ['the night', 'the light', 'the morning light', 'a world so bright', 'the stars in flight', 'the edge of night'],
  ['my heart', 'a brand new start', 'a work of art', 'the very start', 'your beating heart'],
  ['the fire', 'a wild desire', 'a burning fire', 'a sky on fire', 'the higher choir'],
  ['the rain', 'the summer rain', 'a midnight train', 'the window pane', 'an open lane'],
  ['the sea', 'you and me', 'the shade of a tree', 'a melody', 'the key'],
  ['the sky', 'a lullaby', 'the reason why', 'a butterfly', 'the open sky'],
  ['the great unknown', 'a heart of stone', 'a place of our own', 'the seeds we have sown', 'the road back home'],
  ['a dream', 'the stream', 'a silver beam', 'a midnight dream', 'the morning gleam'],
  ['the day', 'a brighter day', 'the Milky Way', 'the games we play', 'the words you say'],
  ['the line', 'a sign', 'the sunshine', 'a love like mine', 'the stars that shine'],
  ['the sound', 'the ground', 'the lost and found', 'the merry-go-round', 'the world around'],
  ['the glow', 'the snow', 'the radio', 'the undertow', 'the afterglow'],
];

const OPENERS = {
  happy: ['Wake up smiling, feel the sun on', 'Everybody dancing, hands up for', 'Turn the music louder, here comes', 'We got the summer and we got', 'Nothing can stop us, chasing', 'Every little moment shining with'],
  sad: ['I still remember all the words of', 'Empty rooms are echoing with', 'I keep on waiting by the window for', 'Pieces of a promise and the ghost of', 'Late at night I talk to the shadow of', 'Every song reminds me of'],
  chill: ['Slow down, breathe in, follow', 'Coffee in my hand and I am watching', 'Lazy afternoon drifting into', 'Close your eyes and float along with', 'Soft lights low and I am lost in', 'Let the city hum along with'],
  energetic: ['Feel the bass shake every part of', 'No brakes, full speed, running into', 'Hands in the air, we are made for', 'Turn it up, we never stop for', 'Lightning in my veins, I am chasing', 'Jump with me, the floor is calling'],
  dark: ['Shadows in the alley whisper of', 'Cold steel, colder heart, I walk into', 'Midnight in the city, hunting for', 'Every secret buried under', 'No light left, just the echo of', 'Eyes in the dark are watching'],
  romantic: ['Every time you look at me I see', 'Hold my hand and walk with me through', 'You are the reason I believe in', 'Write your name across', 'Dancing slow beneath the glow of', 'All I ever wanted was'],
  epic: ['Rise up, warriors, march into', 'Banners in the wind, we fight for', 'From the ashes we will build', 'Mountains bow before the might of', 'Thunder calls our name across', 'History will remember'],
  dreamy: ['Floating on a cloud above', 'Silver moon is singing of', 'Painted skies are melting into', 'Starlight on my skin, I drift through', 'In a world of colors made of', 'Softly we are falling into'],
  mysterious: ['Footsteps on the stairway leading to', 'A letter with no name, a clue of', 'Behind the door there is a hint of', 'Fog across the river hiding', 'Nobody knows the truth about', 'Follow the trail into'],
  uplifting: ['Lift your head, you are made for', 'Every step is bringing us to', 'We can rise above and reach', 'Light is breaking through, here comes', 'Never give up, keep moving to', 'Hearts wide open, running toward'],
};

const HOOKS = ['Oh, {topic}', '{Topic}, {topic}', 'Here we go, {topic}', 'This is our {topic}', 'Take me back to {topic}', 'All night, {topic}', 'Sing it loud, {topic}'];

function line(rng, mood, ending, topic) {
  const opener = rng.pick(OPENERS[mood] || OPENERS.happy);
  return `${opener} ${ending}`;
}

function couplet(rng, mood, topic) {
  const fam = rng.pick(RHYMES);
  const [a, b] = rng.shuffle(fam);
  return [line(rng, mood, a, topic), line(rng, mood, b, topic)];
}

export function writeLyrics({ topic = '', mood = 'happy', seed = 1, structure = ['verse', 'chorus', 'verse', 'chorus', 'bridge', 'chorus'] } = {}) {
  const rng = new Rng(seed);
  const t = topic || 'tonight';
  const hookTpl = rng.pick(HOOKS);
  const hook = hookTpl.replace('{topic}', t).replace('{Topic}', titleCase(t));
  const chorus = [hook, ...couplet(rng, mood, ''), hook];
  let verseNo = 0;
  const out = [];
  for (const part of structure) {
    if (part === 'chorus') { out.push('[Chorus]', ...chorus, ''); continue; }
    if (part === 'bridge') { out.push('[Bridge]', `${titleCase(t)}, can you hear me now`, ...couplet(rng, mood, t), ''); continue; }
    verseNo += 1;
    out.push(`[Verse ${verseNo}]`, ...couplet(rng, mood, t), ...couplet(rng, mood, ''), '');
  }
  return { title: titleCase(topic || hook.replace(/^oh,\s*/i, '')), text: out.join('\n').trim() };
}
