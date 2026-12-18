// Help & FAQ: what ZECOMPOSER does, common questions, how to run the
// optional local AI server, keyboard shortcuts and privacy.
// #/help/<section> scrolls to a section; #/help/ai opens the AI server guide.

import { h, icon, mount } from '../ui/dom.js';
import { installSteps, offlineFacts } from '../pwa.js';

export const title = 'Help';

const SECTIONS = [
  ['features', 'Features'],
  ['faq', 'FAQ'],
  ['ai', 'Local AI server'],
  ['offline', 'Offline & install'],
  ['keyboard', 'Keyboard'],
  ['privacy', 'Privacy'],
];

const code = (text) => h('code', { class: 'inline-code' }, text);
const pre = (text, label) => h('pre', { class: 'code', tabindex: '0', 'aria-label': label || 'Command' }, h('code', {}, text));
const p = (...parts) => h('p', {}, ...parts);
const ext = (href, text) => h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, text);

const FEATURES = [
  ['AI song generator', 'Built in. Full songs with intro, verses, chorus and bridge in 19 genres, made on your device. Two versions per click.'],
  ['Vocals', 'Built-in synthesised singing that follows your lyrics (it sounds robotic), plus real AI vocals through your own local AI server (ACE-Step).'],
  ['Instrumental mode', 'Yes, with one switch.'],
  ['Custom lyrics', 'Yes. Use [Verse], [Chorus] and [Bridge] tags. Hindi and Nepali (Devanagari) work too.'],
  ['Lyrics generator', 'Built in, two drafts at a time. Optional AI lyrics with Ollama on your local server.'],
  ['Extend', 'Built-in songs can be extended up to four times. The local server can extend audio with ACE-Step.'],
  ['Remix and cover', 'Make a new variation, or cover the same song in another genre.'],
  ['Vocal remover and stems', 'Perfect stems for songs made here (every part is rendered on its own), signal-processing separation for uploaded songs, and Demucs through the local server.'],
  ['Lyric video', 'MP4 or WebM with moving lyrics and a spectrum, recorded in real time in your browser.'],
  ['Sound effects', '30 procedural effect types built in. AudioLDM 2 through the local server (its weights are for non-commercial use only).'],
  ['Downloads', 'MP3, WAV, MIDI, stems (ZIP), cover art, lyrics and a certificate of creation (PDF).'],
  ['Library', 'Saved in this browser. Back it up to a file and restore it anywhere.'],
  ['Share links', 'The link carries the song settings. The receiver’s browser makes the audio, so nothing is uploaded.'],
  ['Commercial use', 'Music made by the built-in engine uses no third-party samples and ZECOMPOSER claims no ownership of it. This is not legal advice. Licenses for local AI models vary (see below).'],
  ['Price', 'Free. No account, no credits, no plans.'],
];

function aiGuide() {
  const origin = location.origin;
  const isDefault = ['http://localhost:8080', 'http://127.0.0.1:8080', 'http://localhost:5173', 'https://zemu-seven.vercel.app', 'https://th-kamran.github.io'].includes(origin);
  return h('div', { class: 'help-ai' },
    p('The optional ZECOMPOSER AI server runs free, open models on your own computer: full songs with real sung vocals, song extension, Demucs stems, AI lyrics and AI sound effects. There are no accounts, API keys or cloud services. It only listens on your own machine (127.0.0.1) by default.'),

    h('h3', {}, 'What you need'),
    h('ul', {},
      h('li', {}, 'Python 3.10 or 3.11 (newer versions may lack PyTorch builds) and ', code('git'), '.'),
      h('li', {}, h('b', {}, 'Songs (ACE-Step): '), 'an NVIDIA GPU with about 8 GB of video memory or more for practical speed. ', code('ACESTEP_CPU_OFFLOAD=1'), ' lowers memory use but is slower. A CPU works, but takes many minutes per song.'),
      h('li', {}, h('b', {}, 'Stems (Demucs): '), 'a few minutes per song on a CPU, much faster on a GPU.'),
      h('li', {}, h('b', {}, 'Sound effects (AudioLDM 2): '), 'a GPU is recommended; a CPU takes minutes per clip.'),
      h('li', {}, h('b', {}, 'Lyrics (Ollama with llama3.2): '), 'runs on a CPU with about 4 GB of memory.'),
      h('li', {}, h('b', {}, 'Disk: '), 'the model files total about 10–15 GB. Install only what you need; missing features show as unavailable.')),

    h('h3', {}, 'Set it up'),
    h('ol', { class: 'help-steps' },
      h('li', {},
        h('b', {}, 'Get the code and create a virtual environment. '), 'Run every command from the folder that contains ', code('server/'), '.',
        pre('git clone https://github.com/th-kamran/zemu.git\ncd zemu', 'Download commands'),
        h('div', { class: 'small muted' }, 'macOS / Linux'),
        pre('python3.11 -m venv .venv\nsource .venv/bin/activate', 'macOS and Linux commands'),
        h('div', { class: 'small muted' }, 'Windows (PowerShell)'),
        pre('py -3.11 -m venv .venv\n.venv\\Scripts\\Activate.ps1', 'Windows commands')),
      h('li', {},
        h('b', {}, 'Install the server and the models. '), 'With an NVIDIA GPU, first install the CUDA build of PyTorch from ', ext('https://pytorch.org/get-started/locally/', 'pytorch.org'), '.',
        pre('pip install -r server/requirements.txt -r server/requirements-models.txt\npip install git+https://github.com/ace-step/ACE-Step.git', 'Install commands'),
        p('For MP3, M4A or AAC uploads to Demucs, also install ffmpeg (', code('brew install ffmpeg'), ', ', code('sudo apt install ffmpeg'), ' or ', code('winget install ffmpeg'), ').')),
      h('li', {},
        h('b', {}, 'Install Ollama for lyrics (optional). '), 'Download it from ', ext('https://ollama.com', 'ollama.com'), ', then:',
        pre('ollama pull llama3.2', 'Ollama command')),
      h('li', {},
        h('b', {}, 'Start the server. '),
        pre('python -m server', 'Start command'),
        p('Open ', ext('http://127.0.0.1:8765/api/health', 'http://127.0.0.1:8765/api/health'), ' to see which features are ready. The first song or sound effect downloads several GB of model weights, so it takes much longer than later ones.'),
        isDefault ? null : h('div', {},
          p('You opened ZECOMPOSER from ', code(origin), ', so allow this address when you start the server:'),
          h('div', { class: 'small muted' }, 'macOS / Linux'),
          pre(`ZECOMPOSER_ORIGINS=${origin} python -m server`, 'Start command with allowed origin, macOS and Linux'),
          h('div', { class: 'small muted' }, 'Windows (PowerShell)'),
          pre(`$env:ZECOMPOSER_ORIGINS="${origin}"; python -m server`, 'Start command with allowed origin, Windows'))),
      h('li', {},
        h('b', {}, 'Connect the app. '), 'Open ', h('a', { href: '#/settings' }, 'Settings'), ', turn on the local AI server, check the URL (', code('http://127.0.0.1:8765'), ') and press Test connection. Then turn on “Use my local AI server” on the Create page.')),

    h('h3', {}, 'Good to know'),
    h('ul', {},
      h('li', {}, 'To require a shared password, start the server with ', code('ZECOMPOSER_TOKEN'), ' set and enter the same token in Settings.'),
      h('li', {}, 'Chrome may ask to allow this site to reach devices on your local network; allow it. Safari may block an https page from calling http://127.0.0.1, so use Chrome, Edge or Firefox, or run the app locally.'),
      h('li', {}, 'Run only one server process. One job runs at a time and up to 20 can wait.'),
      h('li', {}, 'The ACE-Step adapter was written against ACE-Step’s public API and tested only with a stand-in model. If a song job fails, the error from ACE-Step is shown in the app.'),
      h('li', {}, 'All settings, such as port and model names, are listed in ', code('server/README.md'), '.')),

    h('h3', {}, 'Model licenses'),
    h('ul', {},
      h('li', {}, h('b', {}, 'ACE-Step'), ' (songs, extend): Apache-2.0.'),
      h('li', {}, h('b', {}, 'Demucs'), ' (stems): MIT.'),
      h('li', {}, h('b', {}, 'AudioLDM 2'), ' (sound effects): code Apache-2.0, ', h('b', {}, 'weights CC BY-NC-SA 4.0, non-commercial use only'), '.'),
      h('li', {}, h('b', {}, 'Ollama'), ' (lyrics): MIT, and the model you pull has its own license, for example the Llama 3.2 Community License.')),
    p('You are responsible for how you use audio you generate.'));
}

export function render(root, args = []) {
  const sectionEls = {};
  const section = (id, eyebrow, heading, ...body) => {
    const el = h('section', { class: 'help-section', id: `help-${id}`, 'aria-labelledby': `help-${id}-h` },
      h('div', { class: 'section-head' }, h('div', { class: 'eyebrow' }, eyebrow), h('h2', { id: `help-${id}-h` }, heading)),
      ...body);
    sectionEls[id] = el;
    return el;
  };

  const faq = (q, ...a) => h('details', {}, h('summary', {}, q), ...a);
  const aiDetails = h('details', { id: 'help-ai', class: 'help-ai-details' },
    h('summary', {}, 'How do I run my own AI server?'), aiGuide());
  sectionEls.ai = aiDetails;

  const go = (id, { focus = true, smooth = true } = {}) => {
    const el = sectionEls[id];
    if (!el) return;
    if (id === 'ai') aiDetails.open = true;
    el.scrollIntoView({ behavior: smooth && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'auto', block: 'start' });
    if (focus) {
      const target = id === 'ai' ? aiDetails.querySelector('summary') : el.querySelector('h2');
      if (target) {
        if (!target.hasAttribute('tabindex') && target.tagName !== 'SUMMARY') target.setAttribute('tabindex', '-1');
        target.focus({ preventScroll: true });
      }
    }
  };

  const toc = h('nav', { class: 'chips help-toc', 'aria-label': 'On this page' },
    SECTIONS.map(([id, label]) => h('a', {
      class: 'chip', href: `#/help/${id}`,
      onClick: (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
        e.preventDefault();
        try { history.replaceState(history.state, '', `#/help/${id}`); } catch { /* ignore */ }
        go(id);
      },
    }, label)));

  mount(root,
    h('div', { class: 'page-head' },
      h('div', {}, h('div', { class: 'eyebrow' }, 'Support'), h('h1', {}, 'Help & ', h('span', { class: 'em' }, 'FAQ')),
        h('p', { class: 'muted' }, 'How ZECOMPOSER works, where your songs live, and how to add real AI vocals.'))),
    toc,

    section('features', 'What you get', 'Everything an AI song tool does, for free',
      h('div', { class: 'card help-table' },
        h('table', { class: 'features' },
          h('caption', { class: 'sr-only' }, 'Features found in AI song generators and how ZECOMPOSER provides them'),
          h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Feature'), h('th', { scope: 'col' }, 'In ZECOMPOSER'))),
          h('tbody', {}, FEATURES.map(([f, how]) => h('tr', {}, h('th', { scope: 'row' }, f), h('td', {}, how))))))),

    section('faq', 'Questions', 'Frequently asked',
      h('div', { class: 'faq' },
        faq('Is it free?',
          p('Yes. Every feature is free, with no credits, limits or paid plans. Your own device does the work, so there is nothing to pay for.')),
        faq('Do I need an account?',
          p('No. Open the site and start making music. There is no sign-up.')),
        faq('Where are my songs stored?',
          p('In this browser, on this device. Songs made by the built-in engine are saved as their settings and seed (a few KB each) and composed again when you play them. Songs from the local AI server keep their audio.'),
          p('Clearing your browser’s site data deletes them, and they don’t sync between devices. Use ', h('a', { href: '#/library' }, 'Library'), ' → Back up library to save a file you can restore later. Backups don’t include audio from the local AI server.')),
        faq('Why do the vocals sound robotic?',
          p('The built-in singer is a voice synthesiser running in your browser. It sings your words on the melody, but it is not a trained AI voice, so it sounds robotic.'),
          p('For realistic singing, run the free local AI server (ACE-Step) on your computer and turn it on in Settings. See ', h('a', { href: '#/help/ai', onClick: (e) => { e.preventDefault(); try { history.replaceState(history.state, '', '#/help/ai'); } catch { /* ignore */ } go('ai'); } }, 'How do I run my own AI server?'), '.')),
        faq('Can I use songs commercially?',
          p('Music made by the built-in engine is composed from scratch with no third-party samples, and ZECOMPOSER claims no ownership of what you make. You are responsible for your own lyrics and for how you use the music. This is not legal advice.'),
          p('With the local AI server, each model has its own license: ACE-Step is Apache-2.0 and Demucs is MIT, but the AudioLDM 2 sound-effect weights are CC BY-NC-SA 4.0 (non-commercial only), and your Ollama model has its own license.')),
        faq('How do share links work?',
          p('A song from the built-in engine is fully described by its settings and seed. A share link packs those settings into the address itself, so nothing is uploaded and there is no server.'),
          p('When someone opens the link, their browser composes the same song again. Songs from the local AI server can’t be shared this way because their audio isn’t in the link.')),
        faq('Which browsers work?',
          p('Recent versions of Chrome, Edge, Firefox and Safari, on desktop and mobile. Lyric videos save as MP4 best in Chrome, Edge and Safari; other browsers save WebM. Long songs and videos need a reasonably fast device.')),
        aiDetails)),

    section('offline', 'No internet needed', 'Use it offline, install it as an app',
      h('div', { class: 'card stack' },
        offlineFacts(),
        h('h3', {}, 'Install it'),
        installSteps(),
        p('Installing is optional: it gives ZECOMPOSER its own window and icon. Your songs stay the same either way. Offline status and an Install button are in ', h('a', { href: '#/settings' }, 'Settings'), '.'))),

    section('keyboard', 'Shortcuts', 'Keyboard',
      h('div', { class: 'card' },
        h('dl', { class: 'help-keys' },
          h('dt', {}, h('span', { class: 'kbd' }, 'Space')), h('dd', {}, 'Play or pause the current song (when you are not typing).'),
          h('dt', {}, h('span', { class: 'kbd' }, 'Ctrl'), ' + ', h('span', { class: 'kbd' }, 'Enter')), h('dd', {}, 'Create the song while typing a description (⌘ + Enter on a Mac).'),
          h('dt', {}, h('span', { class: 'kbd' }, 'Enter')), h('dd', {}, 'Open the song whose title has focus.'),
          h('dt', {}, h('span', { class: 'kbd' }, 'Esc')), h('dd', {}, 'Close a dialog or menu.'),
          h('dt', {}, h('span', { class: 'kbd' }, '↑'), ' ', h('span', { class: 'kbd' }, '↓')), h('dd', {}, 'Move through a menu.')))),

    section('privacy', 'Your data', 'Privacy',
      h('div', { class: 'card' },
        h('ul', { class: 'help-list' },
          h('li', {}, 'Nothing you make is uploaded. Songs, lyrics, stems and videos are made and kept in your browser.'),
          h('li', {}, 'There are no accounts and no analytics.'),
          h('li', {}, 'The page loads its fonts from Google Fonts, so Google sees that request.'),
          h('li', {}, 'The optional local AI server runs on your own computer. When you use it, the song settings, lyrics or audio go to that server only.'),
          h('li', {}, 'Share links contain the song settings, including the lyrics, so anyone with the link can read them.')))),

    h('div', { class: 'card help-cta' },
      h('div', {}, h('h3', {}, 'Ready to make something?'), h('p', { class: 'muted' }, 'Describe a song and get two versions in seconds.')),
      h('a', { class: 'btn btn-accent', href: '#/create' }, icon('wand'), 'Create a song')));

  const want = args[0];
  let raf = 0;
  if (want && (sectionEls[want])) {
    if (want === 'ai') aiDetails.open = true;
    // After the router has mounted and focused the page.
    raf = requestAnimationFrame(() => { raf = requestAnimationFrame(() => go(want, { smooth: false })); });
  }
  return () => cancelAnimationFrame(raf);
}
