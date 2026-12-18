// Keeps the service worker's offline file list (PRECACHE in sw.js) in sync
// with the repository. There is no build step, so run this after adding,
// renaming or deleting a file under js/, css/, vendor/ or assets/:
//   node test/update-precache.mjs        (npm run precache)
// test/offline-precache.test.mjs fails when the list is out of date.
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const APP_DIRS = ['js', 'css', 'vendor', 'assets'];
export const SHELL = ['./', 'index.html', 'manifest.webmanifest'];

async function walk(dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.')) continue; // .DS_Store and the like are never served
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...await walk(p));
    else if (e.isFile()) out.push(p);
  }
  return out;
}

// Every file the app may load, as paths relative to the site root.
export async function appFiles(root = ROOT) {
  const files = [];
  for (const d of APP_DIRS) files.push(...(await walk(join(root, d))).map((p) => relative(root, p).split(sep).join('/')));
  return files.sort();
}

export async function expectedPrecache(root = ROOT) {
  return [...SHELL, ...await appFiles(root)];
}

const LIST_RE = /const PRECACHE = (\[[\s\S]*?\]);/;

export function readPrecache(swSource) {
  const m = LIST_RE.exec(swSource);
  if (!m) throw new Error('sw.js: no "const PRECACHE = [...];" list found');
  return JSON.parse(m[1]);
}

export function writePrecache(swSource, list) {
  const body = '[\n' + list.map((p) => '  ' + JSON.stringify(p)).join(',\n') + '\n]';
  return swSource.replace(LIST_RE, () => `const PRECACHE = ${body};`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const swPath = join(ROOT, 'sw.js');
  const src = await readFile(swPath, 'utf8');
  const before = readPrecache(src);
  const list = await expectedPrecache();
  const next = writePrecache(src, list);
  if (next === src) console.log(`sw.js PRECACHE is up to date (${list.length} files).`);
  else {
    await writeFile(swPath, next);
    const added = list.filter((p) => !before.includes(p)), removed = before.filter((p) => !list.includes(p));
    console.log(`sw.js PRECACHE updated: ${list.length} files${added.length ? `, added ${added.join(', ')}` : ''}${removed.length ? `, removed ${removed.join(', ')}` : ''}.`);
  }
}
