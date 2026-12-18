"""Demucs (MIT): split a song into stems.

Runs ``python -m demucs`` in a subprocess (never through a shell) so a crash or
memory blow-up in the model cannot take the server down, with a timeout.
"""

from __future__ import annotations

import os
import re
import subprocess
import sys
import threading
import zipfile
from pathlib import Path
from typing import Callable, Optional

from ..jobs import JobContext, JobError, JobResult
from .base import AdapterUnavailable, ImportProbe

STEM_NAMES = {
    "2": {"vocals.wav": "vocals.wav", "no_vocals.wav": "instrumental.wav"},
    "4": {
        "vocals.wav": "vocals.wav",
        "drums.wav": "drums.wav",
        "bass.wav": "bass.wav",
        "other.wav": "other.wav",
    },
}
_PCT = re.compile(rb"(\d{1,3})%\|")

# runner(cmd, timeout, on_output) -> (returncode, tail_of_output)
Runner = Callable[[list[str], int, Callable[[bytes], None]], tuple[int, str]]


def build_command(src: Path, outdir: Path, stems: str, model: str = "htdemucs") -> list[str]:
    cmd = [sys.executable, "-m", "demucs", "-n", model, "-o", str(outdir)]
    if stems == "2":
        cmd.append("--two-stems=vocals")
    cmd.append(str(src))
    return cmd


def subprocess_runner(cmd: list[str], timeout: int, on_output: Callable[[bytes], None]) -> tuple[int, str]:
    proc = subprocess.Popen(  # noqa: S603 - fixed argv list, no shell
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        stdin=subprocess.DEVNULL,
        shell=False,
    )
    tail = bytearray()

    def pump() -> None:
        assert proc.stdout is not None
        while True:
            chunk = proc.stdout.read1(4096) if hasattr(proc.stdout, "read1") else proc.stdout.read(4096)
            if not chunk:
                break
            tail.extend(chunk)
            del tail[:-4000]
            on_output(chunk)

    reader = threading.Thread(target=pump, daemon=True)
    reader.start()
    try:
        code = proc.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait()
        raise JobError(f"Stem separation took longer than {timeout} s and was stopped.")
    reader.join(timeout=5)
    return code, tail.decode("utf-8", "replace")


class DemucsAdapter:
    name = "demucs"

    def __init__(self, timeout: int = 1800, runner: Optional[Runner] = None, check_imports: bool = True):
        self.timeout = timeout
        self.runner = runner or subprocess_runner
        if check_imports:
            self.probe = ImportProbe(["torch", "torchaudio", "demucs"])
        else:  # tests
            self.probe = ImportProbe([], lambda: None)
        self.model = os.environ.get("DEMUCS_MODEL", "htdemucs").strip() or "htdemucs"
        if not re.fullmatch(r"[A-Za-z0-9_\-]{1,40}", self.model):
            self.model = "htdemucs"

    def warmup(self) -> None:
        self.probe.start()

    def status(self) -> tuple[bool, str]:
        return self.probe.status()

    def release(self) -> None:  # runs in a subprocess; nothing to free
        pass

    def separate(self, src: Path, stems: str, ctx: JobContext) -> JobResult:
        ok, status = self.status()
        if not ok:
            raise AdapterUnavailable("Demucs is not available: " + status + ".")
        if stems not in STEM_NAMES:
            raise JobError("stems must be '2' or '4'.")
        outdir = ctx.job_dir / "stems"
        outdir.mkdir(exist_ok=True)
        cmd = build_command(src, outdir, stems, self.model)
        ctx.progress(0.02)

        def on_output(chunk: bytes) -> None:
            found = _PCT.findall(chunk)
            if found:
                ctx.progress(0.05 + 0.85 * min(100, int(found[-1])) / 100.0)

        code, tail = self.runner(cmd, self.timeout, on_output)
        if code != 0:
            last = [ln for ln in tail.replace("\r", "\n").splitlines() if ln.strip()][-3:]
            raise JobError("Demucs failed: " + (" | ".join(last)[:600] or f"exit code {code}"))

        # Demucs writes <outdir>/<model>/<track>/<stem>.wav
        wanted = STEM_NAMES[stems]
        found: dict[str, Path] = {}
        for f in outdir.rglob("*.wav"):
            if f.name in wanted and f.is_file() and not f.is_symlink():
                found[f.name] = f
        missing = [n for n in wanted if n not in found]
        if missing:
            raise JobError("Demucs did not produce: " + ", ".join(missing))
        ctx.progress(0.93)
        zpath = ctx.job_dir / "stems.zip"
        with zipfile.ZipFile(zpath, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=1) as z:
            for src_name, arc_name in wanted.items():
                z.write(found[src_name], arcname=arc_name)
        return JobResult(path=zpath, media_type="application/zip", filename=f"zecomposer-stems-{ctx.job_id[:8]}.zip")
