"""Settings, read from environment variables once when the app is created."""

from __future__ import annotations

import os
import tempfile
from dataclasses import dataclass, field
from pathlib import Path

DEFAULT_ORIGINS = (
    "http://localhost:8080,http://127.0.0.1:8080,"
    "http://localhost:5173,https://zemu-seven.vercel.app,"
    "https://th-kamran.github.io"
)
DEFAULT_HOSTS = "127.0.0.1,localhost,::1"

MB = 1024 * 1024


def _int_env(name: str, default: int) -> int:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        return int(raw)
    except ValueError:
        return default


def _csv(raw: str) -> list[str]:
    return [p.strip() for p in raw.split(",") if p.strip()]


@dataclass
class Settings:
    origins: list[str] = field(default_factory=lambda: _csv(DEFAULT_ORIGINS))
    allowed_hosts: list[str] = field(default_factory=lambda: _csv(DEFAULT_HOSTS))
    token: str = ""
    output_dir: Path = field(
        default_factory=lambda: Path(tempfile.gettempdir()) / "zecomposer-outputs"
    )
    job_ttl_seconds: int = 3600
    janitor_interval_seconds: int = 300
    max_queue: int = 20
    max_separate_bytes: int = 200 * MB
    max_extend_bytes: int = 50 * MB
    max_json_bytes: int = 64 * 1024
    ollama_url: str = "http://127.0.0.1:11434"
    ollama_model: str = "llama3.2"
    ollama_timeout: float = 180.0
    demucs_timeout: int = 1800

    @classmethod
    def from_env(cls) -> "Settings":
        s = cls()
        if os.environ.get("ZECOMPOSER_ORIGINS") is not None:
            s.origins = _csv(os.environ["ZECOMPOSER_ORIGINS"])
        if os.environ.get("ZECOMPOSER_ALLOWED_HOSTS"):
            s.allowed_hosts = _csv(os.environ["ZECOMPOSER_ALLOWED_HOSTS"])
        s.token = os.environ.get("ZECOMPOSER_TOKEN", "").strip()
        if os.environ.get("ZECOMPOSER_OUTPUT_DIR"):
            s.output_dir = Path(os.environ["ZECOMPOSER_OUTPUT_DIR"]).expanduser()
        s.ollama_url = (
            os.environ.get("OLLAMA_URL", s.ollama_url).strip().rstrip("/") or s.ollama_url
        )
        s.ollama_model = os.environ.get("OLLAMA_MODEL", s.ollama_model).strip() or s.ollama_model
        s.ollama_timeout = float(_int_env("OLLAMA_TIMEOUT", int(s.ollama_timeout)))
        s.demucs_timeout = max(60, _int_env("DEMUCS_TIMEOUT", s.demucs_timeout))
        return s
