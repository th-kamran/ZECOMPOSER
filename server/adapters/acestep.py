"""ACE-Step (Apache-2.0): text + lyrics -> full song with sung vocals.

Install: ``pip install git+https://github.com/ace-step/ACE-Step.git``.

ACE-Step's Python API has changed between releases, so every call goes
through ``accepted_kwargs``: we inspect the installed pipeline's signature and
pass only the arguments it accepts. The produced file is then located (the
return value is normally ``[audio paths..., params dict]``, but we also look at
``save_path`` and the job folder) and converted to WAV if needed.

NOTE: written against ACE-Step's public pipeline API and tested only with a
fake pipeline; it has not been run on real GPU hardware by its author.
"""

from __future__ import annotations

import math
import os
import threading
import time
from pathlib import Path
from typing import Any, Callable, Optional

from ..audio_util import audio_duration, convert_to_wav
from ..jobs import JobContext, JobError, JobResult
from .base import (
    AdapterUnavailable,
    ImportProbe,
    accepted_kwargs,
    free_torch_memory,
    parameter_names,
)

AUDIO_SUFFIXES = {".wav", ".flac", ".mp3", ".ogg"}
EXTEND_PARAMS = {"task", "src_audio_path", "repaint_start", "repaint_end"}
MAX_TOTAL_SECONDS = 240.0


def _introspect(pipeline_cls: Any) -> dict:
    names, has_var = parameter_names(pipeline_cls.__call__)
    return {"cls": pipeline_cls, "call_params": names, "call_var_kw": has_var}


def _import_acestep() -> dict:
    from acestep.pipeline_ace_step import ACEStepPipeline  # type: ignore

    return _introspect(ACEStepPipeline)


def _default_dtype() -> str:
    try:
        import torch  # type: ignore

        if torch.cuda.is_available() and torch.cuda.is_bf16_supported():
            return "bfloat16"
    except Exception:
        pass
    return "float32"


def _env_flag(name: str) -> bool:
    return os.environ.get(name, "").strip().lower() in ("1", "true", "yes", "on")


class _Ticker:
    """Moves progress smoothly while a blocking model call runs (an estimate)."""

    def __init__(self, ctx: JobContext, start: float, end: float, tau: float) -> None:
        self.ctx, self.start, self.end, self.tau = ctx, start, end, max(1.0, tau)
        self._stop = threading.Event()
        self._t = threading.Thread(target=self._run, daemon=True)

    def _run(self) -> None:
        t0 = time.time()
        while not self._stop.wait(1.0):
            frac = 1.0 - math.exp(-(time.time() - t0) / self.tau)
            self.ctx.progress(self.start + (self.end - self.start) * frac)

    def __enter__(self) -> "_Ticker":
        self._t.start()
        return self

    def __exit__(self, *exc: Any) -> None:
        self._stop.set()


class AceStepAdapter:
    name = "ace-step"

    def __init__(self, pipeline_cls: Any = None) -> None:
        if pipeline_cls is not None:  # tests inject a fake pipeline class
            self.probe = ImportProbe([], lambda: _introspect(pipeline_cls))
        else:
            self.probe = ImportProbe(["torch", "torchaudio", "acestep"], _import_acestep)
        self._pipe: Any = None
        self._lock = threading.Lock()

    # ---- status ----------------------------------------------------------
    def warmup(self) -> None:
        self.probe.start()

    def status(self) -> tuple[bool, str]:
        return self.probe.status()

    def supports_extend(self) -> bool:
        ok, _ = self.status()
        info = self.probe.extra
        if not ok or not info:
            return False
        return EXTEND_PARAMS.issubset(info["call_params"])

    def release(self) -> None:
        with self._lock:
            if self._pipe is not None:
                self._pipe = None
                free_torch_memory()

    # ---- model -----------------------------------------------------------
    def _pipeline(self) -> Any:
        ok, status = self.status()
        if not ok:
            raise AdapterUnavailable(
                "ACE-Step is not available: " + status + ". See server/README.md to install it."
            )
        self.probe.wait()
        info = self.probe.extra
        if not info:
            raise AdapterUnavailable("ACE-Step failed to import: " + self.status()[1])
        with self._lock:
            if self._pipe is None:
                cls = info["cls"]
                init_kwargs = {
                    "checkpoint_dir": os.environ.get("ACESTEP_CHECKPOINT_DIR") or None,
                    "dtype": _default_dtype(),
                    "device_id": int(os.environ.get("ACESTEP_DEVICE_ID", "0") or 0),
                    "torch_compile": False,
                    "cpu_offload": _env_flag("ACESTEP_CPU_OFFLOAD"),
                    "overlapped_decode": _env_flag("ACESTEP_OVERLAPPED_DECODE"),
                }
                self._pipe = cls(**accepted_kwargs(cls.__init__, init_kwargs))
            return self._pipe

    @staticmethod
    def _steps() -> int:
        try:
            return max(1, min(200, int(os.environ.get("ACESTEP_STEPS", "60"))))
        except ValueError:
            return 60

    def _base_kwargs(self, p: dict, out: Path) -> dict:
        seed = p.get("seed")
        lyrics = (p.get("lyrics") or "").strip()
        if p.get("instrumental") or not lyrics:
            lyrics = "[instrumental]"
        return {
            "format": "wav",
            "audio_duration": float(p["duration"]),
            "prompt": p.get("prompt", ""),
            "lyrics": lyrics,
            "infer_step": self._steps(),
            "guidance_scale": 15,
            "scheduler_type": "euler",
            "cfg_type": "apg",
            "omega_scale": 10,
            "manual_seeds": [int(seed)] if seed is not None else None,
            "guidance_interval": 0.5,
            "guidance_interval_decay": 0.0,
            "min_guidance_scale": 3,
            "use_erg_tag": True,
            "use_erg_lyric": True,
            "use_erg_diffusion": True,
            "oss_steps": [],
            "guidance_scale_text": 0.0,
            "guidance_scale_lyric": 0.0,
            "save_path": str(out),
            "batch_size": 1,
        }

    def _run(self, kwargs: dict, ctx: JobContext, seconds: float, name: str) -> JobResult:
        ctx.progress(0.03)
        pipe = self._pipeline()
        ctx.progress(0.08)
        target: Callable[..., Any] = pipe.__call__
        call_kwargs = accepted_kwargs(target, kwargs)
        started = time.time() - 1.0
        # Rough time constant: a few seconds of compute per second of audio.
        with _Ticker(ctx, 0.1, 0.95, tau=max(20.0, seconds * 1.5)):
            ret = pipe(**call_kwargs)
        produced = self._locate_output(ret, Path(kwargs["save_path"]), ctx.job_dir, started)
        final = ctx.job_dir / "result.wav"
        if produced.resolve() != final.resolve():
            convert_to_wav(produced, final)
        return JobResult(path=final, media_type="audio/wav", filename=name)

    @staticmethod
    def _locate_output(ret: Any, save_path: Path, job_dir: Path, started: float) -> Path:
        def audio_file(x: Any) -> Optional[Path]:
            if isinstance(x, (str, os.PathLike)):
                pth = Path(x)
                if pth.suffix.lower() in AUDIO_SUFFIXES and pth.is_file():
                    return pth
            return None

        items = list(ret) if isinstance(ret, (list, tuple)) else [ret]
        for item in items:
            found = audio_file(item)
            if found:
                return found
        if save_path.is_file():
            return save_path
        search_roots = [save_path] if save_path.is_dir() else []
        search_roots.append(job_dir)
        for root in search_roots:
            candidates = [
                f
                for f in root.rglob("*")
                if f.is_file()
                and f.suffix.lower() in AUDIO_SUFFIXES
                and not f.name.startswith("upload")
                and f.stat().st_mtime >= started
            ]
            if candidates:
                return max(candidates, key=lambda f: f.stat().st_mtime)
        raise JobError("ACE-Step finished but no audio file could be found.")

    # ---- public API --------------------------------------------------------
    def generate(self, p: dict, ctx: JobContext) -> JobResult:
        kwargs = self._base_kwargs(p, ctx.job_dir / "song.wav")
        return self._run(kwargs, ctx, float(p["duration"]), f"zecomposer-song-{ctx.job_id[:8]}.wav")

    def extend(self, p: dict, src: Path, ctx: JobContext) -> JobResult:
        if not self.supports_extend():
            raise JobError("The installed ACE-Step version does not support extending audio.")
        seconds = float(p["seconds"])
        src_len = audio_duration(src)
        if src_len is None or src_len <= 0:
            raise JobError("Could not read the length of the uploaded audio.")
        if src_len + seconds > MAX_TOTAL_SECONDS:
            raise JobError(
                f"Song plus extension must be at most {int(MAX_TOTAL_SECONDS)} s "
                f"(upload is {src_len:.0f} s)."
            )
        if src.suffix.lower() != ".wav":
            try:  # ACE-Step loads with torchaudio; WAV is the safest input
                src = convert_to_wav(src, src.with_name("upload-src.wav"))
            except Exception:
                pass
        kwargs = self._base_kwargs({**p, "duration": src_len}, ctx.job_dir / "extended.wav")
        seed = p.get("seed")
        kwargs.update(
            {
                # Mirrors ACE-Step's own UI: extend = repaint past the end.
                "task": "extend",
                "src_audio_path": str(src),
                "repaint_start": 0,
                "repaint_end": src_len + seconds,
                "retake_seeds": [int(seed)] if seed is not None else None,
                "retake_variance": 1.0,
            }
        )
        return self._run(kwargs, ctx, src_len + seconds, f"zecomposer-extended-{ctx.job_id[:8]}.wav")
