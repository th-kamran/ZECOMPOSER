// Lyrics: parsing [Verse]/[Chorus] tags, splitting words into syllables,
// and a free offline lyric writer (rhyme banks + the song's theme).

import { Rng } from './rng.js';
import { titleCase } from './prompt.js';

const TAG_MAP = {
  intro: 'intro', verse: 'verse', 'pre-chorus': 'prechorus', prechorus: 'prechorus', 'pre chorus': 'prechorus',
  chorus: 'chorus', hook: 'chorus', refrain: 'chorus', bridge: 'bridge', outro: 'outro', break: 'break', drop: 'drop', interlude: 'break',
};

export function parseLyrics(text = '') {
  const sections = [];
  let cur = null;
  const blocks = [];
  for (const rawLine of text.replace(/\r/g, '').split('\n')) {
    const line = rawLine.trim();
    const tag = line.match(/^\[([^\]]+)\]$/) || line.match(/^\(([^)]+)\)$/) || line.match(/^(verse|chorus|bridge|intro|outro|hook|pre-chorus)\s*\d*\s*:?$/i);
    if (tag) {
      const name = tag[1].toLowerCase().replace(/\d+/g, '').trim();
      const type = (Object.hasOwn(TAG_MAP, name) && TAG_MAP[name]) || Object.entries(TAG_MAP).find(([k]) => name.startsWith(k))?.[1] || 'verse';
      // `tag` keeps the user's own tag line ("[Hook]", "(Refrain)", "Verse 2:")
      // so lyrics written back after trimming keep their own names.
      cur = { type, lines: [], tag: line };
      sections.push(cur);
      continue;
    }
    if (!line) { cur = cur && cur.lines.length ? null : cur; continue; }
    if (!cur) { cur = { type: null, lines: [] }; sections.push(cur); blocks.push(cur); }
    cur.lines.push(line);
  }
  // Untagged blocks: a block that repeats is the chorus, the rest are verses.
  const seen = new Map();
  for (const s of sections) if (!s.type) {
    const k = s.lines.join('|').toLowerCase();
    seen.set(k, (seen.get(k) || 0) + 1);
  }
  for (const s of sections) if (!s.type) {
    s.type = seen.get(s.lines.join('|').toLowerCase()) > 1 ? 'chorus' : 'verse';
  }
  return sections.filter((s) => s.lines.length || ['intro', 'outro', 'break', 'drop'].includes(s.type));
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
