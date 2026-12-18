// Explore page: browse genres, moods and prompt ideas, then jump to Create
// with them filled in.

import { h, icon, mount, chip } from '../ui/dom.js';
import { navigate } from '../ui/router.js';
import { GENRES, MOODS } from '../core/theory.js';
import { drawCover } from '../media/art.js';

export const title = 'Explore';

const PROMPTS = [
  ['Nepali folk', 'Nepali folk song about the mountains at sunrise, madal and bansuri, female vocals'],
  ['Lo-fi', 'Chill lo-fi beat for late-night studying, vinyl crackle and soft piano, instrumental'],
  ['Trap', 'Dark trap anthem with heavy 808s and fast hi-hats, 140 bpm, male vocals'],
  ['Cinematic', 'Epic cinematic trailer music with big drums and strings, instrumental'],
  ['R&B', 'Smooth R&B slow jam about falling in love in the city at night, male vocals'],
  ['Corporate', 'Uplifting corporate background music for a product launch video, instrumental'],
  ['EDM', 'Energetic EDM festival anthem with a huge drop, about dancing until sunrise'],
  ['Jazz', 'Smoky late-night jazz with walking bass and saxophone, instrumental'],
  ['Ambient', 'Calm ambient soundscape for meditation, floating pads and bells, instrumental'],
  ['Reggaeton', 'Summer reggaeton hit about a beach party, dembow groove, female vocals'],
  ['Rock', 'Driving rock song with big guitars about a road trip with friends, male vocals'],
  ['Afrobeats', 'Sunny afrobeats groove about dancing in Lagos, happy, female vocals'],
];

// Small stable hash so each genre always gets the same artwork.
function hash(s) {
  let x = 2166136261;
  for (let i = 0; i < s.length; i++) { x ^= s.charCodeAt(i); x = Math.imul(x, 16777619); }
  return x >>> 0;
}

function paint(canvas) {
  const key = canvas.dataset.genre;
  const g = GENRES[key];
  if (!g || canvas.dataset.done) return;
  canvas.dataset.done = '1';
  // A zero-width title and no genre pill: the card's own label carries the text.
  drawCover(canvas, { title: '\u200b', subtitle: '', genre: '', mood: `${key} ${g.tags}`, seed: hash(key), color: g.color, size: 360 });
}

export function render(root) {
  const canvases = [];
  const genreCards = Object.entries(GENRES).map(([key, g]) => {
    const canvas = h('canvas', { 'aria-hidden': 'true', dataset: { genre: key }, width: '8', height: '8' });
    canvases.push(canvas);
    return h('button', {
      class: 'card genre-card', type: 'button', style: { background: g.color },
      onClick: () => navigate('#/create', { prefill: { mode: 'custom', genre: key } }),
    },
    canvas,
    h('span', { class: 'label' },
      h('span', { class: 'gc-name' }, g.name),
      h('span', { class: 'gc-sub' }, `${g.tags} · ${g.bpm[0]}–${g.bpm[1]} BPM`)));
  });

  let io = null;
  let idle = 0;
  if ('IntersectionObserver' in window) {
    io = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting) { paint(e.target); io.unobserve(e.target); }
    }, { rootMargin: '200px 0px' });
    canvases.forEach((c) => io.observe(c));
  } else {
    // Old browsers: paint a few at a time so the page stays responsive.
    let i = 0;
    const step = () => { for (let n = 0; n < 3 && i < canvases.length; n++) paint(canvases[i++]); if (i < canvases.length) idle = setTimeout(step, 16); };
    idle = setTimeout(step, 0);
  }

  const moodChips = h('div', { class: 'chips' },
    Object.entries(MOODS).map(([key, m]) => chip(m.name, false, () => navigate('#/create', { prefill: { mode: 'custom', mood: key } }))));

  const ideas = h('ul', { class: 'idea-list' },
    PROMPTS.map(([tag, prompt]) => h('li', {},
      h('button', { class: 'idea', type: 'button', onClick: () => navigate('#/create', { prefill: { mode: 'simple', prompt } }) },
        h('span', { class: 'idea-tag' }, tag),
        h('span', { class: 'idea-text' }, prompt),
        h('span', { class: 'idea-go', 'aria-hidden': 'true' }, icon('wand', { size: 16 }))))));

  mount(root,
    h('div', { class: 'page-head' },
      h('div', {}, h('div', { class: 'eyebrow' }, 'Discover'), h('h1', {}, 'Find your ', h('span', { class: 'em' }, 'sound')),
        h('p', { class: 'muted' }, 'Pick a genre, a mood or an idea and the studio opens with it filled in.'))),
    h('section', { class: 'explore-section', 'aria-labelledby': 'ex-genres' },
      h('div', { class: 'section-head' }, h('div', { class: 'eyebrow' }, `${Object.keys(GENRES).length} genres`), h('h2', { id: 'ex-genres' }, 'Start from a genre')),
      h('div', { class: 'grid cols-4 genre-grid' }, genreCards)),
    h('section', { class: 'explore-section', 'aria-labelledby': 'ex-moods' },
      h('div', { class: 'section-head' }, h('div', { class: 'eyebrow' }, 'Moods'), h('h2', { id: 'ex-moods' }, 'Or start from a feeling')),
      h('div', { class: 'card' }, moodChips)),
    h('section', { class: 'explore-section', 'aria-labelledby': 'ex-ideas' },
      h('div', { class: 'section-head' }, h('div', { class: 'eyebrow' }, 'Prompt ideas'), h('h2', { id: 'ex-ideas' }, 'Try one of these')),
      ideas));

  return () => {
    if (io) io.disconnect();
    clearTimeout(idle);
  };
}
