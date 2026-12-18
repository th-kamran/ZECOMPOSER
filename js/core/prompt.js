// Turns a plain-language description ("a happy lo-fi song about monsoon
// evenings in Kathmandu, 80 bpm, female vocals") into song settings.

import { GENRES, MOODS, NOTE_NAMES } from './theory.js';

const GENRE_WORDS = {
  pop: ['pop', 'radio', 'catchy', 'kpop', 'k-pop'],
  lofi: ['lofi', 'lo-fi', 'lo fi', 'study', 'chillhop', 'vinyl'],
  hiphop: ['hip hop', 'hip-hop', 'hiphop', 'rap', 'boom bap', 'boombap', 'rapper'],
  trap: ['trap', 'drill', '808'],
  house: ['house', 'deep house', 'disco'],
  techno: ['techno', 'acid', 'warehouse', 'rave'],
  edm: ['edm', 'electronic', 'festival', 'dance', 'drop', 'dubstep', 'future bass'],
  reggaeton: ['reggaeton', 'latin', 'dembow', 'perreo', 'fundo'],
  rnb: ['r&b', 'rnb', 'soul', 'neo soul', 'slow jam'],
  rock: ['rock', 'punk', 'grunge', 'metal', 'indie', 'guitar band'],
  jazz: ['jazz', 'swing', 'bebop', 'blues', 'saxophone'],
  lounge: ['lounge', 'bossa', 'cocktail', 'cafe', 'café', 'elevator'],
  afrobeat: ['afro', 'afrobeat', 'afrobeats', 'amapiano', 'highlife'],
  synthwave: ['synthwave', 'retro', '80s', 'outrun', 'vaporwave'],
  ambient: ['ambient', 'meditation', 'sleep', 'relax', 'spa', 'space', 'drone'],
  cinematic: ['cinematic', 'epic', 'trailer', 'film', 'movie', 'orchestral', 'score', 'game'],
  corporate: ['corporate', 'stock', 'background', 'presentation', 'ad', 'advert', 'commercial', 'youtube', 'podcast', 'intro'],
  classical: ['classical', 'piano solo', 'solo piano', 'sonata', 'nocturne'],
  folk: ['nepali', 'nepal', 'folk', 'lok', 'madal', 'bansuri', 'sarangi', 'dohori', 'indian', 'sitar'],
};

const MOOD_WORDS = {
  happy: ['happy', 'joy', 'fun', 'cheerful', 'sunny', 'summer', 'party', 'celebrat'],
  sad: ['sad', 'heartbreak', 'broken', 'lonely', 'cry', 'tears', 'melanchol', 'miss you', 'goodbye'],
  chill: ['chill', 'calm', 'lazy', 'smooth', 'mellow', 'soft', 'cozy', 'rain'],
  energetic: ['energetic', 'hype', 'power', 'workout', 'gym', 'fast', 'intense', 'wild'],
  dark: ['dark', 'evil', 'horror', 'villain', 'night', 'menac', 'gritty'],
  romantic: ['love', 'romantic', 'romance', 'wedding', 'valentine', 'crush', 'kiss'],
  epic: ['epic', 'hero', 'battle', 'victory', 'triumph', 'war'],
  dreamy: ['dream', 'float', 'ethereal', 'cloud', 'stars', 'magic'],
  mysterious: ['myster', 'secret', 'detective', 'suspense', 'spy'],
  uplifting: ['uplift', 'inspir', 'motivat', 'hope', 'rise', 'morning', 'new day'],
};

const INSTRUMENT_WORDS = {
  piano: 'piano', keys: 'epiano', rhodes: 'epiano', guitar: 'guitar', acoustic: 'guitar',
  strings: 'strings', violin: 'strings', orchestra: 'strings', synth: 'supersaw',
  flute: 'flute', bansuri: 'flute', sax: 'sax', saxophone: 'sax', bell: 'bell', kalimba: 'bell',
  sitar: 'sitar', organ: 'organ', '808': 'sub808', pad: 'pad', marimba: 'bell',
};

const STOP = new Set('a an the and or of to in on for with about song track music beat instrumental vocals vocal female male voice singer bpm fast slow tempo that is it my me i you your we our feat featuring like style make create please some very really kind type sort genre mood one minute minutes seconds long short'.split(' '));

function has(text, word) {
  if (word.includes(' ') || word.length > 4 || /[^a-z]/.test(word)) return text.includes(word);
  return new RegExp(`\\b${word}`).test(text);
}

export function parsePrompt(raw = '') {
  const text = ' ' + raw.toLowerCase() + ' ';
  const result = { genre: null, mood: null, bpm: null, key: null, scale: null, instruments: [], voice: null, instrumental: null, topic: '', duration: null };

  const scores = {};
  for (const [g, words] of Object.entries(GENRE_WORDS)) {
    for (const w of words) if (has(text, w)) scores[g] = (scores[g] || 0) + (w.length > 4 ? 2 : 1);
  }
  const best = Object.entries(scores).sort((a, b) => b[1] - a[1])[0];
  if (best) result.genre = best[0];

  for (const [m, words] of Object.entries(MOOD_WORDS)) {
    if (words.some((w) => text.includes(w))) { result.mood = m; break; }
  }

  const bpm = text.match(/(\d{2,3})\s*bpm/);
  if (bpm) result.bpm = Math.max(50, Math.min(190, parseInt(bpm[1], 10)));
  else if (/\b(fast|uptempo|up-tempo)\b/.test(text)) result.tempoHint = 1.12;
  else if (/\b(slow|downtempo|ballad)\b/.test(text)) result.tempoHint = 0.85;

  const key = text.match(/\bin ([a-g])(#|b| sharp| flat)?\s*(major|minor|maj|min|m)?\b/);
  if (key) {
    let idx = NOTE_NAMES.indexOf(key[1].toUpperCase());
    if (key[2] && key[2].includes('#') || (key[2] || '').includes('sharp')) idx += 1;
    if (key[2] && (key[2] === 'b' || key[2].includes('flat'))) idx -= 1;
    result.key = (idx + 12) % 12;
    if (key[3]) result.scale = key[3].startsWith('min') || key[3] === 'm' ? 'minor' : 'major';
  }

  for (const [w, inst] of Object.entries(INSTRUMENT_WORDS)) {
    if (has(text, w) && !result.instruments.includes(inst)) result.instruments.push(inst);
  }

  if (/\b(female|woman|girl|her voice|soprano)\b/.test(text)) result.voice = 'female';
  else if (/\b(male|man|boy|his voice|baritone)\b/.test(text)) result.voice = 'male';
  if (/\b(instrumental|no vocals|no lyrics|without vocals|beat only)\b/.test(text)) result.instrumental = true;

  const dur = text.match(/(\d+(?:\.\d+)?)\s*(min|minute|minutes|sec|second|seconds|s)\b/);
  if (dur) {
    const v = parseFloat(dur[1]);
    result.duration = /^m/.test(dur[2]) ? v * 60 : v;
  }

  const about = raw.match(/\b(?:about|of|for)\s+([^,.;!?]+)/i);
  let topic = about ? about[1] : raw;
  topic = topic
    .split(/\s+/)
    .filter((w) => w && !STOP.has(w.toLowerCase().replace(/[^a-z0-9&-]/g, '')) && !/\d/.test(w))
    .filter((w) => !Object.values(GENRE_WORDS).flat().includes(w.toLowerCase()))
    .filter((w) => !Object.values(MOOD_WORDS).flat().some((m) => w.toLowerCase().startsWith(m)))
    .slice(0, 4)
    .join(' ')
    .replace(/[^\p{L}\p{N}\s'-]/gu, '')
    .trim();
  result.topic = topic;
  return result;
}

export function titleCase(s) {
  return s.replace(/\S+/g, (w) => w[0].toUpperCase() + w.slice(1).toLowerCase());
}

export function describeSpec(spec) {
  const g = GENRES[spec.genre]?.name || spec.genre;
  const m = MOODS[spec.mood]?.name || '';
  return [m, g, `${spec.bpm} BPM`, `${NOTE_NAMES[spec.key]} ${spec.scale}`].filter(Boolean).join(' · ');
}
