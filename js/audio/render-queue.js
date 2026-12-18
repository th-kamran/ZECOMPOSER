// A queue that runs heavy render jobs one at a time, with cancellation.
//
// Callers asking for the same key share one job. Each caller may pass an
// AbortSignal to say when it stops waiting; its own promise then rejects with
// an AbortError. The job itself is cancelled only when every caller has given
// up (reference counting), whether it is still waiting in the queue or already
// running. A caller without a signal keeps the job alive until it finishes.

export function abortError(signal) {
  const r = signal?.reason;
  if (r && r.name === 'AbortError') return r;
  return new DOMException('The render was cancelled.', 'AbortError');
}

export const isAbortError = (e) => e?.name === 'AbortError';

export function createRenderQueue() {
  const jobs = new Map(); // key -> job that callers can still join
  const waiting = [];
  let busy = false;

  const pump = () => {
    if (busy) return;
    const job = waiting.shift();
    if (!job) return;
    busy = true;
    job.run().finally(() => { busy = false; pump(); });
  };

  function makeJob(key, task) {
    const controller = new AbortController();
    const listeners = new Set();
    let resolve, reject;
    const done = new Promise((res, rej) => { resolve = res; reject = rej; });
    done.catch(() => {}); // every caller handles its own copy
    const job = {
      key, controller, listeners, done, users: 0, settled: false, progress: null,
      report: (v) => {
        job.progress = v;
        for (const fn of listeners) { try { fn(v); } catch { /* a listener must not break the render */ } }
      },
      async run() {
        try { job.finish(resolve, await task(job.report, controller.signal)); }
        catch (e) { job.finish(reject, e); }
      },
      finish(fn, value) {
        if (job.settled) return;
        job.settled = true;
        if (jobs.get(key) === job) jobs.delete(key);
        fn(value);
      },
      cancel() {
        const i = waiting.indexOf(job);
        if (i >= 0) waiting.splice(i, 1);
        controller.abort();
        job.finish(reject, abortError(controller.signal));
      },
    };
    return job;
  }

  function join(job, signal, onProgress) {
    job.users++;
    if (onProgress) {
      job.listeners.add(onProgress);
      // A late caller starts from where the render is now.
      if (job.progress != null) { try { onProgress(job.progress); } catch { /* ignore */ } }
    }
    if (!signal) return job.done;
    return new Promise((resolve, reject) => {
      const leave = () => {
        if (onProgress) job.listeners.delete(onProgress);
        if (--job.users === 0 && !job.settled) job.cancel();
        reject(abortError(signal));
      };
      signal.addEventListener('abort', leave, { once: true });
      const stop = () => signal.removeEventListener('abort', leave);
      job.done.then((v) => { stop(); resolve(v); }, (e) => { stop(); reject(e); });
    });
  }

  // task(report, signal) -> Promise. Returns a promise for its result.
  function request(key, task, { signal, onProgress } = {}) {
    if (signal?.aborted) return Promise.reject(abortError(signal));
    let job = jobs.get(key);
    const fresh = !job;
    if (fresh) { job = makeJob(key, task); jobs.set(key, job); waiting.push(job); }
    const out = join(job, signal, onProgress);
    if (fresh) pump();
    return out;
  }

  return { request, pending: () => waiting.length + (busy ? 1 : 0) };
}
