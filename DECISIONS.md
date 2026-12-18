# Decisions

Choices made while building ZECOMPOSER, and why. Each can be revisited.

## 1. Browser-first engine, optional local AI server
**Choice:** every feature works in the browser with procedural synthesis; real AI models run on an optional server on the studio's own computer.
**Why:** the brief was "free" with every feature. Hosted AI music APIs cost money per song and need accounts. A static site is free to host anywhere, and free open models (ACE-Step, Demucs, Ollama, AudioLDM2) can run locally when a GPU is available.
**Trade-off:** the built-in singing voice sounds synthetic and the built-in stem splitter is DSP, not ML.

## 2. Songs are stored as settings + seed
**Choice:** the library and share links keep the song settings and a seed, not audio. Audio is rendered again when needed.
**Why:** a song is a few KB instead of tens of MB, share links need no server, and backups stay small. Only local-AI songs keep audio.

## 3. Two versions per click
**Choice:** Create makes two versions (same title and lyrics, different seeds), changeable to one in Settings. When a length is set and version 2's tempo fits fewer lines in that time, version 2 keeps only the lines it sings, so its lyrics always match what you hear.
**Why:** this matches how AI song tools are used: pick the better take.

## 4. Song length capped at 10 minutes
**Choice:** compositions longer than 10 minutes are trimmed, keeping the outro.
**Why:** a share link or pasted lyrics could otherwise ask for an hours-long render and crash the tab.

## 5. Design language
**Choice:** warm gradient mesh and floating pill nav (Capgen), bold tight headlines with one italic serif accent word (AuraBio), white 28px-radius cards and letter-spaced eyebrows (Zeyks Book), navy studio panels with an orange-red accent and segmented tabs (GoRide). Fonts: Plus Jakarta Sans, Inter and Instrument Serif.
**Why:** the brief asked to combine the four sites' designs.

## 6. No accounts or cloud storage
**Choice:** the library lives in the browser (IndexedDB) with JSON backup and restore.
**Why:** free to run, private, and works offline once loaded. Cloud sync would need a paid backend or accounts.

## 7. Repository name
**Choice:** the repository is `th-kamran/zemu`; the app keeps the name ZECOMPOSER.
**Why:** Kamram renamed the repository on 18 Dec 2026. The product name was not asked to change.

## 8. Songs follow the requested length, and choruses get a harmony voice (Dec 18)

**Choice:** when a song has a target length, the composer now fits the song to it (whole bars and sections, phrases still end on the home note), and vocal songs get a quieter harmony voice in choruses.
**Why:** a 30-second request used to come out at about 70 seconds, and vocal songs ignored the length entirely. The harmony makes choruses lift.
**Trade-off:** songs are rebuilt from their settings and seed, so songs saved and share links made before this change now sound a little different. New songs are stable again from here on. Custom mode with your own lyrics still lets the lyrics decide the structure.

## 9. Your own [Intro] and [Outro] stay where you put them (Dec 18)
**Choice:** when a length is set, a sung intro is never doubled, and anything added to reach the length (a solo, chorus repeats, breaks, extend) goes before a sung outro. Remixes and covers keep only the lyric lines they sing.
**Trade-off:** shared or saved songs whose lyrics had their own [Intro] or [Outro] plus a length now sound different. Other songs are unchanged.

## 10. Melodies follow the chords, solos are real sections (Dec 18)
**Choice:** a repeated vocal or lead line now fits the chords under each repeat, instrumental solos are their own section instead of eight bars of break, lead notes stay in the key, the 10-minute cap keeps a sung outro, and trimmed lyrics keep your own tag names like [Hook].
**Trade-off:** many saved songs and share links, mostly instrumentals, now sound a little different. Same settings and seed still give the same song from here on.

## 11. Accessibility and phones (Dec 18)
**Choice:** every page has one h1, controls are at least 40 px on phones, links in text are underlined, menus open above dialogs, and reduced-motion settings are respected. `npm run test:a11y` checks every page at 360, 768 and 1280 px with axe-core.

## 12. Long songs are arranged, ad-libs are backing vocals (Dec 18)
**Choice:** short lyrics stretched to a long length sing every section first, then vary the chorus repeats (solo, sung bridge, interlude, half-time, airy, a stripped breakdown and build-up, a key lift in pop, rock and ballad styles). Lines like (oh yeah) are echoed by a quieter backing voice; (x2) and [Chorus x2] repeat instead of being sung.
**Trade-off:** many saved songs with a length or extensions sound different; the same settings and seed still give the same song.

## 13. Offline and installable (Dec 18)
**Choice:** a service worker saves every app file so the studio opens and makes songs with no connection, and it can be installed as an app. Pages and files are network first, so a new deploy shows up straight away online, with a "new version" prompt.
**Rule for contributors:** after adding, renaming or deleting a file under js/, css/, vendor/ or assets/, run `npm run precache` (the tests fail otherwise).

## 14. GitHub Pages is the live host (Dec 18)
**Choice:** https://th-kamran.github.io/zemu/ serves `main` with no build and no extra account, and was checked live (a song made and played, phone width). The Vercel project stays set up in `vercel.json`, but it shows a 404 until it is linked to the repository in Vercel's settings, which only the owner can do.
**Trade-off:** none for visitors; both hosts serve the same files.

## 15. Key changes only where they suit, MIDI lyrics from the lead (Dec 18)
**Choice:** with the Studio engine, a song that isn't arranged moves up a tone for its last chorus only in the styles where that suits them (the same list as decision 12); lo-fi, trap, ambient and other loop or drone styles stay in one key. Wild still changes key in any style. Only songs that used to change key sound different. MIDI downloads carry lyric events from the lead voice only, so karaoke players and DAWs show one clean line; ad-libs stay on their own named track without words.
