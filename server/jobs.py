"""In-process job queue with ONE worker thread (the models are heavy).

Each job gets its own directory ``<output_dir>/job-<id>`` that holds its upload
(if any) and its result. Finished jobs are deleted after ``ttl`` seconds; on
startup, leftover ``job-*`` directories from a previous run are removed. Only
directories that match the ``job-<32 hex>`` pattern are ever deleted, so a
mis-set output directory cannot wipe unrelated files.
"""

from __future__ import annotations

import logging
import queue
import re
import shutil
import threading
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Optional

log = logging.getLogger("zecomposer.jobs")

JOB_ID_RE = re.compile(r"^[0-9a-f]{32}$")
JOB_DIR_RE = re.compile(r"^job-[0-9a-f]{32}$")


class QueueFull(Exception):
    pass


class JobError(Exception):
    """An error whose message is safe and useful to show to the user."""


@dataclass
class JobResult:
    path: Path
    media_type: str  # "audio/wav" or "application/zip"
    filename: str  # download name suggested to the browser


@dataclass
class JobContext:
    job_id: str
    job_dir: Path
    _set_progress: Callable[[float], None]

    def progress(self, value: float) -> None:
        self._set_progress(value)


Work = Callable[[JobContext], JobResult]


@dataclass
class Job:
    id: str
    kind: str
    dir: Path
    work: Optional[Work]
    adapter_key: str = ""
    status: str = "queued"  # queued | running | done | error
    progress: float = 0.0
    error: Optional[str] = None
    created: float = field(default_factory=time.time)
    finished: Optional[float] = None
    result: Optional[JobResult] = None

    def public(self) -> dict:
        return {
            "status": self.status,
            "progress": round(max(0.0, min(1.0, self.progress)), 4),
            "error": self.error,
            "kind": self.kind,
        }


def is_valid_job_id(job_id: str) -> bool:
    return isinstance(job_id, str) and bool(JOB_ID_RE.match(job_id))


class JobManager:
    def __init__(
        self,
        output_dir: Path,
        max_queue: int = 20,
        ttl_seconds: int = 3600,
        janitor_interval: int = 300,
        before_run: Optional[Callable[[Job], None]] = None,
    ) -> None:
        self.output_dir = Path(output_dir)
        self.max_queue = max_queue
        self.ttl = ttl_seconds
        self.janitor_interval = janitor_interval
        self.before_run = before_run
        self._jobs: dict[str, Job] = {}
        self._lock = threading.Lock()
        self._queue: "queue.Queue[Optional[str]]" = queue.Queue()
        self._stop = threading.Event()
        self._worker: Optional[threading.Thread] = None
        self._janitor: Optional[threading.Thread] = None

    # ---- lifecycle -------------------------------------------------------
    def start(self) -> None:
        self.output_dir.mkdir(parents=True, exist_ok=True)
        self.startup_cleanup()
        self._stop.clear()
        self._worker = threading.Thread(target=self._work_loop, name="zc-worker", daemon=True)
        self._worker.start()
        self._janitor = threading.Thread(target=self._janitor_loop, name="zc-janitor", daemon=True)
        self._janitor.start()

    def stop(self) -> None:
        self._stop.set()
        self._queue.put(None)
        for t in (self._worker, self._janitor):
            if t is not None:
                t.join(timeout=2)

    def startup_cleanup(self) -> int:
        """Remove job directories left by a previous run. Returns how many."""
        removed = 0
        if not self.output_dir.is_dir():
            return 0
        with self._lock:
            live = {j.dir.name for j in self._jobs.values()}
        for entry in self.output_dir.iterdir():
            if JOB_DIR_RE.match(entry.name) and entry.name not in live and not entry.is_symlink():
                shutil.rmtree(entry, ignore_errors=True)
                removed += 1
        return removed

    def cleanup_expired(self, now: Optional[float] = None) -> int:
        now = time.time() if now is None else now
        expired: list[Job] = []
        with self._lock:
            for job in list(self._jobs.values()):
                if job.finished is not None and now - job.finished >= self.ttl:
                    expired.append(self._jobs.pop(job.id))
        for job in expired:
            shutil.rmtree(job.dir, ignore_errors=True)
        return len(expired)

    def _janitor_loop(self) -> None:
        while not self._stop.wait(self.janitor_interval):
            try:
                self.cleanup_expired()
            except Exception:  # pragma: no cover - defensive
                log.exception("cleanup failed")

    # ---- submission ------------------------------------------------------
    def queued_count(self) -> int:
        with self._lock:
            return sum(1 for j in self._jobs.values() if j.status == "queued")

    def ensure_capacity(self) -> None:
        if self.queued_count() >= self.max_queue:
            raise QueueFull()

    def new_job_dir(self) -> tuple[str, Path]:
        """Allocate an id and an empty directory (used before an upload is read)."""
        job_id = uuid.uuid4().hex
        job_dir = self.output_dir / f"job-{job_id}"
        job_dir.mkdir(parents=True, exist_ok=False)
        return job_id, job_dir

    def submit(
        self,
        kind: str,
        work: Work,
        adapter_key: str = "",
        job_id: Optional[str] = None,
        job_dir: Optional[Path] = None,
    ) -> Job:
        if job_id is None or job_dir is None:
            self.ensure_capacity()
            job_id, job_dir = self.new_job_dir()
        job = Job(id=job_id, kind=kind, dir=job_dir, work=work, adapter_key=adapter_key)
        with self._lock:
            queued = sum(1 for j in self._jobs.values() if j.status == "queued")
            if queued >= self.max_queue:
                full = True
            else:
                full = False
                self._jobs[job_id] = job
        if full:
            shutil.rmtree(job_dir, ignore_errors=True)
            raise QueueFull()
        self._queue.put(job_id)
        return job

    def discard_dir(self, job_dir: Path) -> None:
        if JOB_DIR_RE.match(job_dir.name):
            shutil.rmtree(job_dir, ignore_errors=True)

    def get(self, job_id: str) -> Optional[Job]:
        if not is_valid_job_id(job_id):
            return None
        with self._lock:
            return self._jobs.get(job_id)

    # ---- worker ----------------------------------------------------------
    def _set_progress(self, job: Job, value: float) -> None:
        try:
            v = float(value)
        except (TypeError, ValueError):
            return
        if v != v:  # NaN
            return
        job.progress = max(job.progress, max(0.0, min(0.99, v)))

    def _work_loop(self) -> None:
        while not self._stop.is_set():
            job_id = self._queue.get()
            if job_id is None:
                break
            with self._lock:
                job = self._jobs.get(job_id)
            if job is None or job.status != "queued":
                continue
            self._run(job)

    def _run(self, job: Job) -> None:
        job.status = "running"
        job.progress = 0.01
        ctx = JobContext(job.id, job.dir, lambda v, j=job: self._set_progress(j, v))
        try:
            if self.before_run is not None:
                self.before_run(job)
            assert job.work is not None
            result = job.work(ctx)
            path = Path(result.path).resolve()
            if not path.is_file():
                raise JobError("The model finished but produced no output file.")
            if job.dir.resolve() not in path.parents:
                raise JobError("The model wrote its output outside the job folder.")
            job.result = JobResult(path=path, media_type=result.media_type, filename=result.filename)
            job.progress = 1.0
            job.status = "done"
        except JobError as e:
            job.error = str(e)[:1000] or "Job failed."
            job.status = "error"
        except Exception as e:  # model/library failures
            log.exception("job %s (%s) failed", job.id, job.kind)
            msg = f"{type(e).__name__}: {e}".strip()
            job.error = msg[:1000]
            job.status = "error"
        finally:
            job.work = None  # free closures (they may hold big params)
            job.finished = time.time()
