// Module Web Worker for the stem splitter (see separate.js for the method).
// Receives { channels: [Float32Array...], sampleRate, stems } and replies
// with { type: 'progress', value } messages, then { type: 'done', result }
// (stem buffers are transferred, not copied) or { type: 'error', message }.

import { separateCore } from './separate.js';

self.onmessage = (e) => {
  const { channels, sampleRate, stems } = e.data || {};
  try {
    // The channels are our own copies, so the last stem may overwrite them.
    const it = separateCore(channels, sampleRate, { stems, reuseInput: true });
    let lastSent = -1;
    let result;
    for (;;) {
      const r = it.next();
      if (r.done) { result = r.value; break; }
      // Throttle progress messages to whole percents.
      const pct = Math.floor(r.value * 100);
      if (pct !== lastSent) { lastSent = pct; self.postMessage({ type: 'progress', value: r.value }); }
    }
    const transfer = [];
    for (const v of Object.values(result)) if (Array.isArray(v)) for (const ch of v) transfer.push(ch.buffer);
    self.postMessage({ type: 'done', result }, transfer);
  } catch (err) {
    self.postMessage({ type: 'error', message: (err && err.message) || String(err) });
  }
};
