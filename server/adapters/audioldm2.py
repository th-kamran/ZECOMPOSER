"""AudioLDM 2 via diffusers: text -> sound effect (16 kHz mono).

The model code is in diffusers (Apache-2.0) but the ``cvssp/audioldm2``
weights are licensed CC BY-NC-SA 4.0: NON-COMMERCIAL use only.
"""

from __future__ import annotations

import os
import random
import threading
from typing import Any, Optional

from ..audio_util import write_wav
from ..jobs import JobContext, JobResult
from .base import AdapterUnavailable, ImportProbe, accepted_kwargs, free_torch_memory, torch_device

SAMPLE_RATE = 16000
MODEL_ID = "cvssp/audioldm2"


class AudioLDM2Adapter:
    name = "audioldm2"

    def __init__(self, pipeline_factory: Any = None) -> None:
        """``pipeline_factory()`` -> pipeline object; injected by tests."""
        self._factory = pipeline_factory
        if pipeline_factory is not None:
            self.probe = ImportProbe([], lambda: None)
        else:
            self.probe = ImportProbe(["torch", "diffusers", "transformers"], self._import_check)
        self._pipe: Any = None
        self._device = "cpu"
        self._lock = threading.Lock()

    @staticmethod
    def _import_check() -> None:
        from diffusers import AudioLDM2Pipeline  # type: ignore  # noqa: F401

    def warmup(self) -> None:
        self.probe.start()

    def status(self) -> tuple[bool, str]:
        return self.probe.status()

    def release(self) -> None:
        with self._lock:
            if self._pipe is not None:
                self._pipe = None
                free_torch_memory()

    def _steps(self) -> int:
        try:
            return max(10, min(400, int(os.environ.get("AUDIOLDM_STEPS", "100"))))
        except ValueError:
            return 100

    def _pipeline(self) -> Any:
        ok, status = self.status()
        if not ok:
            raise AdapterUnavailable("AudioLDM 2 is not available: " + status + ".")
        with self._lock:
            if self._pipe is None:
                if self._factory is not None:
                    self._pipe = self._factory()
                else:
                    import torch  # type: ignore
                    from diffusers import AudioLDM2Pipeline  # type: ignore

                    self._device = torch_device()
                    dtype = torch.float16 if self._device == "cuda" else torch.float32
                    pipe = AudioLDM2Pipeline.from_pretrained(MODEL_ID, torch_dtype=dtype)
                    self._pipe = pipe.to(self._device)
            return self._pipe

    def generate(self, p: dict, ctx: JobContext) -> JobResult:
        ctx.progress(0.03)
        pipe = self._pipeline()
        ctx.progress(0.1)
        steps = self._steps()
        seed: Optional[int] = p.get("seed")
        if seed is None:
            seed = random.randint(0, 2**31 - 1)
        generator = None
        if self._factory is None:
            import torch  # type: ignore

            gen_device = "cpu" if self._device == "mps" else self._device
            generator = torch.Generator(gen_device).manual_seed(int(seed))

        def on_step(step: int, *_: Any) -> None:
            ctx.progress(0.1 + 0.85 * (step + 1) / steps)

        def on_step_end(_pipe: Any, step: int, _t: Any, kwargs: dict) -> dict:
            on_step(step)
            return kwargs

        kwargs = {
            "prompt": p["prompt"],
            "negative_prompt": "Low quality, distorted.",
            "num_inference_steps": steps,
            "audio_length_in_s": float(p["duration"]),
            "num_waveforms_per_prompt": 1,
            "generator": generator,
            "callback": on_step,
            "callback_steps": 1,
        }
        call = accepted_kwargs(pipe.__call__, kwargs)
        if "callback" not in call and "callback_on_step_end" in accepted_kwargs(
            pipe.__call__, {"callback_on_step_end": None}
        ):
            call["callback_on_step_end"] = on_step_end
        out = pipe(**call)
        audios = getattr(out, "audios", None)
        if audios is None and isinstance(out, dict):
            audios = out.get("audios")
        if audios is None or len(audios) == 0:
            raise RuntimeError("AudioLDM 2 returned no audio.")
        path = ctx.job_dir / "sfx.wav"
        write_wav(path, audios[0], SAMPLE_RATE)
        return JobResult(path=path, media_type="audio/wav", filename=f"zecomposer-sfx-{ctx.job_id[:8]}.wav")
