"""Shared adapter plumbing: dependency probing and safe keyword calling."""

from __future__ import annotations

import importlib
import importlib.util
import inspect
import logging
import threading
from typing import Any, Callable, Iterable, Optional

from ..jobs import JobError

log = logging.getLogger("zecomposer.adapters")


class AdapterUnavailable(JobError):
    """The model or one of its packages is missing; message tells the user how to fix it."""


def missing_modules(modules: Iterable[str]) -> list[str]:
    missing = []
    for name in modules:
        try:
            if importlib.util.find_spec(name) is None:
                missing.append(name)
        except (ImportError, ValueError):
            missing.append(name)
    return missing


def accepted_kwargs(func: Callable[..., Any], kwargs: dict[str, Any]) -> dict[str, Any]:
    """Keep only the keyword arguments ``func`` accepts (all of them if it has **kwargs)."""
    try:
        sig = inspect.signature(func)
    except (TypeError, ValueError):
        return dict(kwargs)
    params = sig.parameters
    if any(p.kind is inspect.Parameter.VAR_KEYWORD for p in params.values()):
        return dict(kwargs)
    return {k: v for k, v in kwargs.items() if k in params}


def parameter_names(func: Callable[..., Any]) -> tuple[set[str], bool]:
    """(named parameters, has **kwargs)."""
    try:
        sig = inspect.signature(func)
    except (TypeError, ValueError):
        return set(), True
    names = {n for n, p in sig.parameters.items() if p.kind is not inspect.Parameter.VAR_KEYWORD}
    has_var = any(p.kind is inspect.Parameter.VAR_KEYWORD for p in sig.parameters.values())
    return names, has_var


class ImportProbe:
    """Checks that a model's packages are installed and actually import.

    ``find_spec`` (instant) decides presence; the real import (slow: torch
    takes seconds) runs once in a background thread started at server start
    so /api/health stays fast. Until it finishes the status is "checking".
    """

    def __init__(self, modules: list[str], import_check: Optional[Callable[[], Any]] = None):
        self.modules = modules
        self.import_check = import_check or (lambda: [importlib.import_module(m) for m in modules])
        self._lock = threading.Lock()
        self._state = "unknown"  # unknown | checking | ok | failed
        self._detail = ""
        self.extra: Any = None  # whatever import_check returned

    def start(self) -> None:
        with self._lock:
            if self._state != "unknown":
                return
            if missing_modules(self.modules):
                return
            self._state = "checking"
        threading.Thread(target=self._run, name="zc-probe", daemon=True).start()

    def _run(self) -> None:
        try:
            extra = self.import_check()
            with self._lock:
                self.extra = extra
                self._state = "ok"
        except Exception as e:  # broken install, CUDA mismatch, etc.
            log.warning("import check failed for %s: %s", self.modules, e)
            with self._lock:
                self._state = "failed"
                self._detail = f"{type(e).__name__}: {e}"[:300]

    def status(self) -> tuple[bool, str]:
        miss = missing_modules(self.modules)
        if miss:
            return False, "not installed (missing: " + ", ".join(miss) + ")"
        with self._lock:
            state, detail = self._state, self._detail
        if state == "unknown":
            return True, "installed (not yet verified)"
        if state == "checking":
            return True, "installed (checking imports)"
        if state == "failed":
            return False, "import failed: " + detail
        return True, "ready"

    def wait(self, timeout: float = 120.0) -> None:
        """Block until the background check is done (used by tests/workers)."""
        import time

        end = time.time() + timeout
        while time.time() < end:
            with self._lock:
                if self._state in ("ok", "failed", "unknown"):
                    return
            time.sleep(0.05)


def torch_device() -> str:
    try:
        import torch  # type: ignore

        if torch.cuda.is_available():
            return "cuda"
        if getattr(torch.backends, "mps", None) is not None and torch.backends.mps.is_available():
            return "mps"
    except Exception:
        pass
    return "cpu"


def free_torch_memory() -> None:
    try:
        import gc

        gc.collect()
        import torch  # type: ignore

        if torch.cuda.is_available():
            torch.cuda.empty_cache()
    except Exception:
        pass
