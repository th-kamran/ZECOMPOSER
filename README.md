# ZECOMPOSER

A free music studio that runs in your browser. Describe a song, or write your own lyrics, and ZECOMPOSER composes it with singing, drums, bass, chords and melody. Then split it into stems, make a lyric video, generate sound effects and export everything.

- **Free to use and free to host.** It is a static site: no server, no database, no accounts, no API keys.
- **Private.** Songs are made on the user's own device. Nothing is uploaded.
- **Optional real AI.** A studio can run the companion AI server on its own computer with free open models (ACE-Step for songs with realistic vocals, Demucs for stems, Ollama for lyrics, AudioLDM2 for sound effects). See [server/README.md](server/README.md).

## Features

| Feature | In the browser (default) | With the optional local AI server |
|---|---|---|
| AI song generator, Simple mode (describe it) | Full: many genres incl. Nepali folk, moods, tempo/key/instrument hints from the text | ACE-Step text-to-song |
| Custom mode (title, style, your own lyrics, tempo, key, scale, seed) | Full | ACE-Step with your lyrics |
| Vocals | Synthesised singing that follows the lyrics (sounds synthetic, not human) | Realistic AI vocals (ACE-Step) |
| Instrumental mode | Full | Full |
| Two versions per click, engines Lite / Studio / Wild | Full | One version per request |
| Extend, remix, cover in another genre | Full | Extend, if the installed ACE-Step supports it |
| Lyrics generator (2 versions) | Full, English | Ollama, more languages |
| Vocal remover / stem splitter | Perfect stems for songs made here; classic DSP splitter for uploads (2 or 4 stems) | Demucs, much cleaner on uploads |
| Stem mixer (mute/solo while playing) | Full | — |
| Lyric video (vertical, square, wide) | Full, MP4 or WebM, records in real time | — |
| Sound effects from text | 30 procedural types with variations | AudioLDM2 (non-commercial weights) |
| Downloads | MP3, WAV, stems ZIP, vocals, instrumental, MIDI, cover art PNG, lyrics TXT, certificate of creation PDF | Audio of AI songs |
| Library, favourites, search, backup and restore | Full (IndexedDB in the browser) | Stores AI audio too |
| Share links | Full: the link holds the song settings and the receiver's browser composes it | — |
| Explore genres and moods, help and FAQ | Full | — |

Honest limits: the built-in voice is a formant synthesiser, so it sings the words but does not sound like a person, and the DSP stem splitter lets centred instruments leak into the vocals. The local AI server fixes both if you have the hardware. Its ACE-Step and AudioLDM2 adapters follow those models' documented APIs but have not yet been run on a real GPU. Songs are capped at 10 minutes.

## Run it locally

Any static file server works. From the project folder:

```bash
python3 -m http.server 8080
# then open http://localhost:8080
```

or `npx serve .`. Opening `index.html` straight from disk does not work, because browsers block ES modules on `file://`.

Browsers: recent Chrome, Edge, Firefox or Safari. Lyric videos come out as MP4 in Chrome, Edge and Safari, and as WebM in Firefox.

## Live site

**https://th-kamran.github.io/zemu/** is live on GitHub Pages and updates on every push to `main`. Everything in the "In the browser" column below works there for every visitor, with nothing to install.

The Vercel project at https://zemu-seven.vercel.app/ is meant to deploy from `main` too. If it shows a 404, the Vercel project isn't linked to this repository yet: in Vercel open the project → Settings → Git → connect `th-kamran/zemu`, then redeploy.

## Deploy for free

It is plain static files with no build step, so any static host works.

- **Vercel:** import the repository, framework preset "Other", leave the build command empty, output directory `.` (the project root). `vercel.json` already sets this (it skips the install and build, serves the project root and adds a few security headers), and `.vercelignore` leaves the server and tests out of the deploy. Every push to `main` redeploys.
- **Netlify or Cloudflare Pages:** no build command, publish directory `.`.
- **GitHub Pages (what the live site uses, no extra account):** Settings → Pages → Source "Deploy from a branch" → branch `main`, folder `/ (root)` → Save. The site then appears at https://th-kamran.github.io/zemu/ within a minute or two and updates on every push to `main`. The empty `.nojekyll` file makes Pages serve the files as they are.

The page loads its fonts from Google Fonts and falls back to system fonts without them.

### What runs where

| Runs in every visitor's browser (on the live site) | Needs the optional AI server on a computer you control |
|---|---|
| Song generator, lyrics, extend/remix/cover, stems of songs made here, upload splitter (DSP), lyric videos, sound effects, all downloads, library, share links | Realistic AI vocals (ACE-Step), Demucs stem splitting, Ollama lyrics, AudioLDM2 sound effects |

The host only serves the static files; it never runs the AI models. The AI server runs on your own computer (or a studio machine). The live site can talk to it from that same computer: open **Settings → Local AI server** and press **Test connection**. `https://th-kamran.github.io` and `https://zemu-seven.vercel.app` are in the server's default allowed origins. Chrome may ask to allow the site to reach devices on your network; Safari may block an `https` page from calling a local `http` server, in which case run the studio locally too (`python3 -m http.server 8080`). If the server is off or unreachable, the app says so on the Settings page and every feature falls back to the built-in browser engine.

## Offline and install

After the first visit the studio works without internet, and it can be installed as an app (Chrome or Edge: the install icon in the address bar; Android: menu → Install app; iPhone and iPad: Share → Add to Home Screen). Help → Offline & install and Settings → Offline and install explain it to users.

- `sw.js` is a service worker. It saves every app file (the list `PRECACHE` in `sw.js`) and answers network first with a 3-second timeout, falling back to the saved copy, so a new deploy shows up at once online. Google Fonts are kept stale-while-revalidate in their own cache. Other sites, the local AI server, non-GET requests and failed answers are never cached.
- **After adding, renaming or deleting a file under `js/`, `css/`, `vendor/` or `assets/`, run `npm run precache`** to update the list; `npm test` fails until you do. Changing the list, or `VERSION` in `sw.js`, makes a new cache, and the old one is deleted when the new worker takes over. Users then see "A new version is ready" with a Reload button.
- The worker registers only on https or localhost, with relative paths, so it works at a site root (Vercel) and under `/zemu/` (GitHub Pages). The library stays in the browser's IndexedDB either way.

## Optional local AI server

```bash
python -m venv .venv && source .venv/bin/activate      # Windows: .venv\Scripts\activate
pip install -r server/requirements.txt -r server/requirements-models.txt
pip install git+https://github.com/ace-step/ACE-Step.git
ollama pull llama3.2                                     # after installing Ollama from ollama.com
python -m server                                          # listens on http://127.0.0.1:8765
```

Then in the app open **Settings → Local AI server**, turn it on and press **Test connection**. Hardware, licences, environment variables and security notes are in [server/README.md](server/README.md). By default it listens only on your own computer and answers only the web origins you allow.

## Project layout

```
index.html, css/app.css      app shell and design system
sw.js, manifest.webmanifest  offline service worker and install manifest (js/pwa.js registers it)
js/app.js                    router, home page, shared-song page
js/pages/                    create, lyrics, stems, video, sfx, library, explore, help, settings
js/ui/                       DOM helpers, player, song cards and dialog, rendering and downloads
js/core/                     music theory, prompt parser, lyrics writer, composer (seeded)
js/audio/                    synth instruments, singing voice, renderer, sound effects, stem splitter
js/export/                   WAV, MP3 (lamejs), MIDI, ZIP, PDF certificate
js/media/                    cover art, lyric video
js/store/                    library (IndexedDB), settings, share links
js/ai/local.js               client for the optional local AI server
server/                      optional FastAPI server for open models
test/                        unit tests and headless-browser tests
vendor/                      lamejs (LGPL-3.0)
```

## How it works

1. The prompt parser turns a description into settings: genre, mood, tempo, key, voice and topic.
2. The composer builds a full score from the settings and a seed: sections from the lyrics, chord progressions, drum patterns, bass lines, arpeggios, a motif-based lead and a vocal melody fitted to the syllables. The same settings and seed always give the same song, which is why share links and the library only store settings.
3. The renderer plays the score through Web Audio synth instruments in an `OfflineAudioContext`, faster than real time, with each part on its own channels, so stems come out of the same pass.
4. The mix is balanced by loudness, limited, and handed to the player and the exporters.

## Tests

GitHub Actions runs the unit and server tests on every push and pull request (`.github/workflows/test.yml`).

```bash
npm install                      # puppeteer for the browser tests (dev only)
npm test                         # unit tests: exports and hardening
npm run test:render              # renders songs in headless Chrome and checks the audio
npm run test:ui                  # end to end: create, play, every download, share links, all pages
npm run test:a11y                # accessibility and phone layout: axe-core, tap targets, keyboard, at 360/768/1280 px
npm run test:offline             # service worker: works offline, under /zemu/, on a hanging network, update toast
python -m pytest server/tests    # local AI server (pip install -r server/requirements.txt pytest)
```

## Licences and ownership

- ZECOMPOSER's own code has no licence file yet, so by default all rights are reserved by the repository owner.
- `vendor/lame.min.js` is lamejs, LGPL-3.0 (see `vendor/LICENSE-lamejs.txt`).
- Music made by the built-in engine is generated from code, with no samples or recordings of other works. ZECOMPOSER claims no ownership of it. This is not legal advice.
- Local AI models have their own licences: ACE-Step Apache-2.0, Demucs MIT, AudioLDM2 weights CC BY-NC-SA 4.0 (non-commercial), Ollama MIT plus the licence of the model you pull.

Design decisions and the reasons for them are in [DECISIONS.md](DECISIONS.md).
