// Music theory data: scales, chords, genres and moods.

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export const SCALES = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  harmonicMinor: [0, 2, 3, 5, 7, 8, 11],
  lydian: [0, 2, 4, 6, 7, 9, 11],
};

export const midiToFreq = (m) => 440 * Math.pow(2, (m - 69) / 12);
export const noteName = (m) => NOTE_NAMES[((m % 12) + 12) % 12];

// Drum patterns: 16 steps per bar. k=kick s=snare c=clap h=closed hat o=open hat
// r=ride t=low tom/drum T=high tom/drum p=percussion (shaker / rim)
export const DRUMS = {
  pop: {
    low: { k: 'x.......x.......', s: '....x.......x...', h: 'x...x...x...x...' },
    mid: { k: 'x.....x.x.......', s: '....x.......x...', h: 'x.x.x.x.x.x.x.x.' },
    high: { k: 'x.....x.x...x...', s: '....x.......x...', c: '....x.......x...', h: 'xxx.xxx.xxx.xxx.', o: '..............x.' },
  },
  four: {
    low: { k: 'x...x...x...x...', h: '..x...x...x...x.' },
    mid: { k: 'x...x...x...x...', c: '....x.......x...', h: '..x...x...x...x.', p: 'x.xxx.xxx.xxx.xx' },
    high: { k: 'x...x...x...x...', c: '....x.......x...', h: 'xxxxxxxxxxxxxxxx', o: '..x...x...x...x.' },
  },
  boombap: {
    low: { k: 'x.........x.....', s: '....x.......x...', h: 'x.x.x.x.x.x.x.x.' },
    mid: { k: 'x......x..x.....', s: '....x.......x...', h: 'x.x.x.x.x.x.x.x.' },
    high: { k: 'x......x..x..x..', s: '....x.......x..x', h: 'x.xxx.x.x.xxx.x.', o: '......x.........' },
  },
  trap: {
    low: { k: 'x.........x.....', s: '........x.......', h: 'x.x.x.x.x.x.x.x.' },
    mid: { k: 'x......x..x.....', s: '........x.......', h: 'xxxxxxxxxxxxxxxx' },
    high: { k: 'x......x..x...x.', s: '........x.......', c: '........x.......', h: 'xxxxxxxxxxxx' + 'xxxx', o: '...............x' },
  },
  reggaeton: {
    low: { k: 'x...x...x...x...', p: '...x..x....x..x.' },
    mid: { k: 'x...x...x...x...', s: '...x..x....x..x.', h: '..x...x...x...x.' },
    high: { k: 'x...x...x...x...', s: '...x..x....x..x.', h: 'x.x.x.x.x.x.x.x.', p: 'x..x..x.x..x..x.' },
  },
  rock: {
    low: { k: 'x.......x.......', s: '....x.......x...', h: 'x.x.x.x.x.x.x.x.' },
    mid: { k: 'x.......x.x.....', s: '....x.......x...', h: 'x.x.x.x.x.x.x.x.' },
    high: { k: 'x.x.....x.x.....', s: '....x.......x...', o: 'x.x.x.x.x.x.x.x.' },
  },
  jazz: {
    low: { r: 'x...x..xx...x..x', k: 'x.........x.....' },
    mid: { r: 'x...x..xx...x..x', k: 'x.........x.....', h: '....x.......x...' },
    high: { r: 'x...x..xx...x..x', k: 'x.....x...x.....', s: '......x.......x.', h: '....x.......x...' },
  },
  afro: {
    low: { k: 'x.....x...x.....', p: 'x..x..x...x..x..' },
    mid: { k: 'x.....x...x.....', s: '....x.......x...', p: 'x..x..x...x..x..', h: 'x.xxx.xxx.xxx.xx' },
    high: { k: 'x.....x...x...x.', s: '....x..x....x...', p: 'x..x..x...x..x..', h: 'xxxxxxxxxxxxxxxx' },
  },
  cinematic: {
    low: { t: 'x...............' },
    mid: { t: 'x.....x...x.....', T: '............x...' },
    high: { t: 'x..x..x.x..x..x.', T: '....x.......x.xx', s: '....x.......x...' },
  },
  madal: {
    // Folk hand-drum feel: low "dhin" and high "ta" strokes
    low: { t: 'x.....x.........', T: '...x......x..x..' },
    mid: { t: 'x.....x...x.....', T: '...x..x...x..x..', p: 'x.x.x.x.x.x.x.x.' },
    high: { t: 'x..x..x...x..x..', T: '..xx..x.x.xx.x.x', p: 'x.x.x.x.x.x.x.x.' },
  },
  none: { low: {}, mid: {}, high: {} },
};

// Progressions are scale-degree indexes (0 = I). Each genre has verse and chorus
// banks; the composer picks one from each.
const P = {
  pop: { verse: [[5, 3, 0, 4], [0, 4, 5, 3], [0, 5, 3, 4]], chorus: [[0, 4, 5, 3], [3, 0, 4, 5], [5, 3, 0, 4]] },
  soul: { verse: [[1, 4, 0, 5], [0, 5, 1, 4], [3, 2, 1, 4]], chorus: [[3, 4, 2, 5], [1, 4, 0, 0], [3, 2, 1, 4]] },
  minor: { verse: [[0, 5, 2, 6], [0, 3, 4, 0], [0, 6, 5, 6]], chorus: [[5, 6, 0, 0], [0, 5, 6, 4], [3, 4, 0, 0]] },
  loop: { verse: [[0, 0, 5, 5], [0, 5, 0, 5], [0, 3, 0, 3]], chorus: [[0, 5, 3, 4], [5, 3, 0, 4], [0, 3, 5, 4]] },
  folk: { verse: [[0, 3, 4, 0], [0, 0, 3, 4], [0, 4, 3, 0]], chorus: [[3, 0, 4, 0], [0, 3, 0, 4], [3, 4, 0, 0]] },
  epic: { verse: [[0, 5, 3, 4], [5, 3, 0, 4], [0, 2, 5, 3]], chorus: [[3, 4, 5, 0], [5, 3, 0, 4], [3, 0, 4, 5]] },
};

// Each genre: tempo range, scale choices, progression bank, drum style,
// instrument choices per role, swing amount and theme color.
export const GENRES = {
  pop: { name: 'Pop', bpm: [98, 124], scales: ['major', 'minor'], prog: P.pop, drums: 'pop', bass: 'synthBass', keys: 'piano', pad: 'pad', lead: 'pluck', arp: 0.3, swing: 0, color: '#E8441E', tags: 'catchy, radio' },
  lofi: { name: 'Lo-fi', bpm: [70, 88], scales: ['major', 'dorian'], prog: P.soul, drums: 'boombap', bass: 'roundBass', keys: 'epiano', pad: 'pad', lead: 'bell', arp: 0, swing: 0.28, color: '#B48CDE', sevenths: true, lofi: true, tags: 'chill, study, vinyl' },
  hiphop: { name: 'Hip-hop', bpm: [84, 96], scales: ['minor', 'dorian'], prog: P.minor, drums: 'boombap', bass: 'roundBass', keys: 'epiano', pad: 'strings', lead: 'pluck', arp: 0, swing: 0.18, color: '#F2A93B', sevenths: true, tags: 'rap, beats' },
  trap: { name: 'Trap', bpm: [130, 150], scales: ['minor', 'harmonicMinor'], prog: P.minor, drums: 'trap', bass: 'sub808', keys: 'bell', pad: 'darkPad', lead: 'bell', arp: 0.4, swing: 0, color: '#7C3AED', halfTime: true, tags: '808, dark' },
  house: { name: 'House', bpm: [120, 126], scales: ['minor', 'dorian'], prog: P.soul, drums: 'four', bass: 'synthBass', keys: 'stab', pad: 'pad', lead: 'pluck', arp: 0.5, swing: 0.08, color: '#0A84FF', sevenths: true, tags: 'club, dance' },
  techno: { name: 'Techno', bpm: [126, 134], scales: ['minor', 'phrygian'], prog: P.loop, drums: 'four', bass: 'acidBass', keys: 'stab', pad: 'darkPad', lead: 'acid', arp: 0.7, swing: 0, color: '#14B8A6', tags: 'warehouse, hypnotic' },
  edm: { name: 'EDM', bpm: [124, 128], scales: ['minor', 'major'], prog: P.epic, drums: 'four', bass: 'synthBass', keys: 'supersaw', pad: 'pad', lead: 'supersaw', arp: 0.6, swing: 0, color: '#06B6D4', tags: 'festival, drop' },
  reggaeton: { name: 'Reggaeton', bpm: [88, 98], scales: ['minor', 'major'], prog: P.minor, drums: 'reggaeton', bass: 'sub808', keys: 'pluck', pad: 'pad', lead: 'pluck', arp: 0.2, swing: 0, color: '#F43F5E', tags: 'dembow, latin' },
  rnb: { name: 'R&B', bpm: [68, 84], scales: ['minor', 'dorian'], prog: P.soul, drums: 'boombap', bass: 'roundBass', keys: 'epiano', pad: 'strings', lead: 'bell', arp: 0, swing: 0.2, color: '#DB2777', sevenths: true, tags: 'smooth, soulful' },
  rock: { name: 'Rock', bpm: [110, 140], scales: ['major', 'minor', 'mixolydian'], prog: P.folk, drums: 'rock', bass: 'pickBass', keys: 'guitar', pad: 'organ', lead: 'guitarLead', arp: 0, swing: 0, color: '#DC2626', power: true, tags: 'guitars, live' },
  jazz: { name: 'Jazz', bpm: [92, 132], scales: ['major', 'dorian'], prog: P.soul, drums: 'jazz', bass: 'upright', keys: 'piano', pad: 'none', lead: 'sax', arp: 0, swing: 0.33, color: '#B45309', sevenths: true, walking: true, tags: 'swing, smoky' },
  lounge: { name: 'Lounge', bpm: [92, 108], scales: ['major', 'dorian'], prog: P.soul, drums: 'afro', bass: 'upright', keys: 'epiano', pad: 'strings', lead: 'flute', arp: 0, swing: 0.15, color: '#0F766E', sevenths: true, tags: 'bossa, cocktail' },
  afrobeat: { name: 'Afrobeats', bpm: [100, 112], scales: ['major', 'dorian'], prog: P.pop, drums: 'afro', bass: 'roundBass', keys: 'guitar', pad: 'pad', lead: 'bell', arp: 0.2, swing: 0.12, color: '#16A34A', tags: 'groove, sunny' },
  synthwave: { name: 'Synthwave', bpm: [96, 112], scales: ['minor'], prog: P.epic, drums: 'pop', bass: 'acidBass', keys: 'supersaw', pad: 'pad', lead: 'supersaw', arp: 0.8, swing: 0, color: '#EC4899', tags: 'retro, 80s' },
  ambient: { name: 'Ambient', bpm: [60, 76], scales: ['lydian', 'major', 'dorian'], prog: P.loop, drums: 'none', bass: 'roundBass', keys: 'bell', pad: 'pad', lead: 'flute', arp: 0.5, swing: 0, color: '#38BDF8', sparse: true, tags: 'calm, space' },
  cinematic: { name: 'Cinematic', bpm: [70, 96], scales: ['minor', 'harmonicMinor'], prog: P.epic, drums: 'cinematic', bass: 'roundBass', keys: 'piano', pad: 'strings', lead: 'strings', arp: 0.5, swing: 0, color: '#1E3A8A', tags: 'epic, trailer' },
  corporate: { name: 'Stock / Corporate', bpm: [100, 116], scales: ['major'], prog: P.pop, drums: 'pop', bass: 'synthBass', keys: 'piano', pad: 'pad', lead: 'bell', arp: 0.7, swing: 0, color: '#0A84FF', tags: 'uplifting, background' },
  classical: { name: 'Piano / Classical', bpm: [66, 90], scales: ['major', 'minor'], prog: P.epic, drums: 'none', bass: 'none', keys: 'piano', pad: 'strings', lead: 'piano', arp: 0.9, swing: 0, color: '#334155', tags: 'piano, strings' },
  folk: { name: 'Nepali Folk', bpm: [92, 112], scales: ['major', 'mixolydian'], prog: P.folk, drums: 'madal', bass: 'roundBass', keys: 'sitar', pad: 'drone', lead: 'flute', arp: 0, swing: 0.3, color: '#C2410C', pentatonic: true, tags: 'madal, bansuri, lok' },
};

export const MOODS = {
  happy: { name: 'Happy', scale: 'major', tempo: 1.06, bright: 1.1 },
  sad: { name: 'Sad', scale: 'minor', tempo: 0.88, bright: 0.8 },
  chill: { name: 'Chill', scale: null, tempo: 0.92, bright: 0.85 },
  energetic: { name: 'Energetic', scale: null, tempo: 1.1, bright: 1.2 },
  dark: { name: 'Dark', scale: 'phrygian', tempo: 1.0, bright: 0.7 },
  romantic: { name: 'Romantic', scale: 'major', tempo: 0.9, bright: 0.95 },
  epic: { name: 'Epic', scale: 'minor', tempo: 1.0, bright: 1.15 },
  dreamy: { name: 'Dreamy', scale: 'lydian', tempo: 0.9, bright: 0.9 },
  mysterious: { name: 'Mysterious', scale: 'harmonicMinor', tempo: 0.95, bright: 0.8 },
  uplifting: { name: 'Uplifting', scale: 'major', tempo: 1.04, bright: 1.15 },
};

// Lookups use keys from share links, backups and lyrics tags, so the tables
// have no prototype: "__proto__", "constructor" or "toString" are not genres.
for (const table of [SCALES, DRUMS, GENRES, MOODS]) Object.setPrototypeOf(table, null);

// Build a chord (array of semitone offsets from key root) from a scale degree.
export function chordFromDegree(scale, degree, { sevenths = false, power = false } = {}) {
  const s = SCALES[scale] || SCALES.major;
  const n = s.length;
  const at = (i) => s[((i % n) + n) % n] + 12 * Math.floor(i / n);
  if (power) return [at(degree), at(degree) + 7, at(degree) + 12];
  const notes = [at(degree), at(degree + 2), at(degree + 4)];
  if (sevenths) notes.push(at(degree + 6));
  return notes;
}

export function scaleNotes(scale, root, low, high, pentatonic = false) {
  let s = SCALES[scale] || SCALES.major;
  if (pentatonic) {
    // drop the 4th and 7th (major-ish) or 2nd and 6th (minor-ish)
    s = s[2] === 4 ? [s[0], s[1], s[2], s[4], s[5]] : [s[0], s[2], s[3], s[4], s[6]];
  }
  const out = [];
  for (let m = low; m <= high; m++) {
    if (s.includes((((m - root) % 12) + 12) % 12)) out.push(m);
  }
  return out;
}
