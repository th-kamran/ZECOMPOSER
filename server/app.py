"""ZECOMPOSER local AI server (FastAPI).

Run from the repository root:
    python -m server
or
    uvicorn server.app:app --host 127.0.0.1 --port 8765
"""

from __future__ import annotations

import hmac
import json
import logging
import os
import re
import threading
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Literal, Optional

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator, model_validator
from starlette.datastructures import Headers, MutableHeaders
from starlette.exceptions import HTTPException as StarletteHTTPException

from . import __version__
from .adapters import AdapterUnavailable, default_adapters
from .adapters.ollama import LyricsFailed, LyricsUnavailable
from .config import Settings
from .jobs import JobManager, QueueFull, is_valid_job_id
from .uploads import read_audio_upload

log = logging.getLogger("zecomposer")

MULTIPART_PATHS = {"/api/extend", "/api/separate"}
MAX_PARALLEL_UPLOADS = 2
MAX_PARALLEL_LYRICS = 2
_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")


# --------------------------------------------------------------------------
# Request models
# --------------------------------------------------------------------------
def _clean(v: Any) -> Any:
    return _CONTROL.sub("", v) if isinstance(v, str) else v


class _Base(BaseModel):
    model_config = ConfigDict(extra="ignore", str_strip_whitespace=True)

    @field_validator("*", mode="before")
    @classmethod
    def _strip_controls(cls, v: Any) -> Any:
        return _clean(v)


Seed = Optional[int]
SEED_FIELD = Field(None, ge=0, le=2**32 - 1)


class SongRequest(_Base):
    prompt: str = Field("", max_length=1000)
    lyrics: str = Field("", max_length=6000)
    instrumental: bool = False
    duration: float = Field(90, ge=10, le=240, allow_inf_nan=False)
    seed: Seed = SEED_FIELD

    @model_validator(mode="after")
    def _need_something(self) -> "SongRequest":
        if not self.prompt and not (self.lyrics and not self.instrumental):
            raise ValueError("Give a style prompt or lyrics.")
        return self


class ExtendForm(_Base):
    prompt: str = Field("", max_length=1000)
    lyrics: str = Field("", max_length=6000)
    seconds: float = Field(30, ge=10, le=120, allow_inf_nan=False)
    seed: Seed = SEED_FIELD

    @field_validator("seed", mode="before")
    @classmethod
    def _empty_seed(cls, v: Any) -> Any:
        return None if v in ("", "null", "none", None) else v


class SeparateForm(_Base):
    stems: Literal["2", "4"] = "2"


class LyricsRequest(_Base):
    theme: str = Field(..., min_length=1, max_length=500)
    genre: str = Field("", max_length=60)
    mood: str = Field("", max_length=60)
    language: str = Field("English", max_length=40)

    @field_validator("language")
    @classmethod
    def _default_language(cls, v: str) -> str:
        return v or "English"


class SfxRequest(_Base):
    prompt: str = Field(..., min_length=1, max_length=300)
    duration: float = Field(5, ge=1, le=20, allow_inf_nan=False)
    seed: Seed = SEED_FIELD


def _format_errors(errors: list[dict]) -> str:
    parts = []
    for e in errors[:5]:
        loc = ".".join(str(x) for x in e.get("loc", ()) if x not in ("body", "query"))
        msg = str(e.get("msg", "invalid")).replace("Value error, ", "")
        parts.append(f"{loc}: {msg}" if loc else msg)
    return "; ".join(parts) or "Invalid request."


def _plain_errors(errors: list[dict]) -> list[dict]:
    return [
        {"loc": [str(x) for x in e.get("loc", ())], "msg": str(e.get("msg", ""))}
        for e in errors[:10]
    ]


# --------------------------------------------------------------------------
# ASGI middlewares
# --------------------------------------------------------------------------
async def _send_json(send: Any, status: int, payload: dict, extra: Optional[list] = None) -> None:
    body = json.dumps(payload).encode()
    headers = [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())]
    await send({"type": "http.response.start", "status": status, "headers": headers + (extra or [])})
    await send({"type": "http.response.body", "body": body})


def _host_only(host: str) -> str:
    host = host.strip().lower()
    if host.startswith("["):  # [::1]:8765
        end = host.find("]")
        return host[1:end] if end > 0 else host
    if host.count(":") == 1:
        return host.split(":", 1)[0]
    return host


class HostAndPNAMiddleware:
    """Outermost layer.

    * Rejects requests whose Host header is not a local name: stops DNS
      rebinding, where a web page re-points its own domain at 127.0.0.1.
    * Adds ``Access-Control-Allow-Private-Network: true`` to Chrome's Private
      Network Access preflights from allowed origins.
    """

    def __init__(self, app: Any, allowed_hosts: list[str], origins: list[str]) -> None:
        self.app = app
        self.allowed_hosts = {h.strip().strip("[]").lower() for h in allowed_hosts}
        self.origins = set(origins)

    async def __call__(self, scope: dict, receive: Any, send: Any) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        headers = Headers(scope=scope)
        if "*" not in self.allowed_hosts and _host_only(headers.get("host", "")) not in self.allowed_hosts:
            await _send_json(send, 400, {"error": "Invalid Host header."})
            return
        pna = (
            scope["method"] == "OPTIONS"
            and headers.get("access-control-request-private-network", "").lower() == "true"
            and headers.get("origin") in self.origins
        )
        if not pna:
            await self.app(scope, receive, send)
            return

        async def send_pna(message: dict) -> None:
            if message["type"] == "http.response.start":
                MutableHeaders(scope=message)["Access-Control-Allow-Private-Network"] = "true"
            await send(message)

        # Hide the PNA request header from CORSMiddleware: some Starlette
        # versions reject it unless configured, older ones lack the option.
        scope = dict(scope)
        scope["headers"] = [
            (k, v) for k, v in scope["headers"] if k.lower() != b"access-control-request-private-network"
        ]
        await self.app(scope, receive, send_pna)


class BodyLimitMiddleware:
    """Inside CORS, so its errors carry CORS headers. Caps JSON bodies.

    Multipart routes enforce their own (much larger) cap while streaming.
    """

    def __init__(self, app: Any, max_json_bytes: int) -> None:
        self.app = app
        self.max_json = max_json_bytes

    async def __call__(self, scope: dict, receive: Any, send: Any) -> None:
        if scope["type"] == "http" and scope["method"] in ("POST", "PUT", "PATCH") and scope["path"] not in MULTIPART_PATHS:
            headers = Headers(scope=scope)
            clen = headers.get("content-length")
            if clen is None:
                if headers.get("transfer-encoding"):
                    await _send_json(send, 411, {"error": "Content-Length is required."})
                    return
            else:
                try:
                    too_big = int(clen) > self.max_json
                except ValueError:
                    await _send_json(send, 400, {"error": "Bad Content-Length header."})
                    return
                if too_big:
                    await _send_json(send, 413, {"error": "Request body is too large."})
                    return
        await self.app(scope, receive, send)


# --------------------------------------------------------------------------
# App factory
# --------------------------------------------------------------------------
def create_app(settings: Optional[Settings] = None, adapters: Optional[dict[str, Any]] = None) -> FastAPI:
    settings = settings or Settings.from_env()
    adapters = adapters if adapters is not None else default_adapters(settings)
    keep_models = os.environ.get("ZECOMPOSER_KEEP_MODELS", "").strip() in ("1", "true", "yes")

    def before_run(job: Any) -> None:
        # Free other models' GPU memory so a single 8-12 GB card can run them all.
        if keep_models:
            return
        for key, ad in app.state.adapters.items():
            if key != job.adapter_key and hasattr(ad, "release"):
                try:
                    ad.release()
                except Exception:
                    log.exception("release failed for %s", key)

    manager = JobManager(
        settings.output_dir,
        max_queue=settings.max_queue,
        ttl_seconds=settings.job_ttl_seconds,
        janitor_interval=settings.janitor_interval_seconds,
        before_run=before_run,
    )

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        try:
            settings.output_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
        except OSError:
            log.exception("cannot create output dir %s", settings.output_dir)
        manager.start()
        for ad in _app.state.adapters.values():
            if hasattr(ad, "warmup"):
                try:
                    ad.warmup()
                except Exception:
                    log.exception("warmup failed")
        yield
        manager.stop()

    app = FastAPI(title="ZECOMPOSER local AI server", version=__version__, lifespan=lifespan,
                  docs_url="/docs", redoc_url=None)
    app.state.settings = settings
    app.state.adapters = adapters
    app.state.jobs = manager

    # Middleware order: last added runs first (outermost).
    app.add_middleware(BodyLimitMiddleware, max_json_bytes=settings.max_json_bytes)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.origins,
        allow_credentials=False,
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["Content-Type", "X-Zecomposer-Token"],
        expose_headers=["Content-Disposition"],
        max_age=600,
    )
    app.add_middleware(HostAndPNAMiddleware, allowed_hosts=settings.allowed_hosts, origins=settings.origins)

    @app.exception_handler(StarletteHTTPException)
    async def _http_error(_req: Request, exc: StarletteHTTPException) -> JSONResponse:
        detail = exc.detail if isinstance(exc.detail, str) else "Request failed."
        return JSONResponse({"error": detail}, status_code=exc.status_code, headers=getattr(exc, "headers", None))

    @app.exception_handler(RequestValidationError)
    async def _validation_error(_req: Request, exc: RequestValidationError) -> JSONResponse:
        errs = list(exc.errors())
        return JSONResponse({"error": _format_errors(errs), "detail": _plain_errors(errs)}, status_code=422)

    def require_token(request: Request) -> None:
        token = settings.token
        if not token:
            return
        given = request.headers.get("x-zecomposer-token", "")
        if not hmac.compare_digest(given.encode("utf-8"), token.encode("utf-8")):
            raise HTTPException(status_code=401, detail="Missing or wrong X-Zecomposer-Token.")

    def adapter(key: str) -> Any:
        return app.state.adapters.get(key)

    def adapter_status(key: str) -> tuple[bool, str]:
        ad = adapter(key)
        if ad is None:
            return False, "not configured"
        try:
            ok, msg = ad.status()
            return bool(ok), str(msg)
        except Exception as e:
            return False, f"status check failed: {type(e).__name__}"

    def need(key: str, what: str) -> Any:
        ok, msg = adapter_status(key)
        if not ok:
            raise HTTPException(status_code=503, detail=f"{what} is not available on this server: {msg}")
        return adapter(key)

    def queue_full() -> HTTPException:
        return HTTPException(
            status_code=429,
            detail=f"The queue is full ({settings.max_queue} jobs waiting). Try again when some finish.",
            headers={"Retry-After": "30"},
        )

    def submit(kind: str, key: str, work: Any, job_id: Optional[str] = None, job_dir: Optional[Path] = None) -> dict:
        try:
            job = manager.submit(kind, work, adapter_key=key, job_id=job_id, job_dir=job_dir)
        except QueueFull:
            raise queue_full()
        return {"job_id": job.id}

    # ---- public --------------------------------------------------------
    @app.get("/api/health")
    def health() -> dict:
        song_ok, song_msg = adapter_status("song")
        extend_ok = False
        if song_ok:
            try:
                extend_ok = bool(adapter("song").supports_extend())
            except Exception:
                extend_ok = False
        statuses = {
            "song": (song_ok, song_msg),
            "separate": adapter_status("separate"),
            "lyrics": adapter_status("lyrics"),
            "sfx": adapter_status("sfx"),
        }
        models = {}
        for key, (_ok, msg) in statuses.items():
            ad = adapter(key)
            models[getattr(ad, "name", key) if ad is not None else key] = msg
        return {
            "ok": True,
            "version": __version__,
            "capabilities": {
                "song": song_ok,
                "extend": extend_ok,
                "separate": statuses["separate"][0],
                "lyrics": statuses["lyrics"][0],
                "sfx": statuses["sfx"][0],
            },
            "models": models,
        }

    api = APIRouter(prefix="/api", dependencies=[Depends(require_token)])

    @api.post("/song", status_code=202)
    def song(req: SongRequest) -> dict:
        ad = need("song", "Song generation (ACE-Step)")
        manager_check(extra=1)
        params = req.model_dump()
        return submit("song", "song", lambda ctx: ad.generate(params, ctx))

    # Uploads in progress count against the queue too, and only a couple may
    # stream at once, so parallel uploads cannot fill the disk.
    upload_slots = threading.BoundedSemaphore(MAX_PARALLEL_UPLOADS)
    inflight = {"n": 0}
    inflight_lock = threading.Lock()

    def manager_check(extra: int = 0) -> None:
        with inflight_lock:
            pending = inflight["n"]
        if manager.queued_count() + pending + extra > settings.max_queue:
            raise queue_full()

    async def upload_job(request: Request, max_bytes: int) -> tuple[str, Path, Any]:
        if not upload_slots.acquire(blocking=False):
            raise HTTPException(
                status_code=429,
                detail="Another upload is in progress; try again when it finishes.",
                headers={"Retry-After": "10"},
            )
        try:
            manager_check(extra=1)
            with inflight_lock:
                inflight["n"] += 1
            try:
                job_id, job_dir = manager.new_job_dir()
                try:
                    upload = await read_audio_upload(request, job_dir, max_bytes)
                except BaseException:
                    manager.discard_dir(job_dir)
                    raise
            finally:
                with inflight_lock:
                    inflight["n"] -= 1
        finally:
            upload_slots.release()
        return job_id, job_dir, upload

    @api.post("/extend", status_code=202)
    async def extend(request: Request) -> dict:
        ad = need("song", "Extending songs (ACE-Step)")
        try:
            supported = bool(ad.supports_extend())
        except Exception:
            supported = False
        if not supported:
            raise HTTPException(
                status_code=501,
                detail="Extending is not supported by the installed ACE-Step version. "
                "Update ACE-Step from its GitHub repository.",
            )
        job_id, job_dir, upload = await upload_job(request, settings.max_extend_bytes)
        try:
            form = ExtendForm.model_validate(upload.fields)
        except ValidationError as e:
            manager.discard_dir(job_dir)
            errs = list(e.errors())
            return JSONResponse({"error": _format_errors(errs), "detail": _plain_errors(errs)}, status_code=422)
        params = form.model_dump()
        src = upload.file_path
        return submit("extend", "song", lambda ctx: ad.extend(params, src, ctx), job_id, job_dir)

    @api.post("/separate", status_code=202)
    async def separate(request: Request) -> dict:
        ad = need("separate", "Stem separation (Demucs)")
        job_id, job_dir, upload = await upload_job(request, settings.max_separate_bytes)
        try:
            form = SeparateForm.model_validate(upload.fields)
        except ValidationError as e:
            manager.discard_dir(job_dir)
            errs = list(e.errors())
            return JSONResponse({"error": _format_errors(errs), "detail": _plain_errors(errs)}, status_code=422)
        src, stems = upload.file_path, form.stems
        return submit("separate", "separate", lambda ctx: ad.separate(src, stems, ctx), job_id, job_dir)

    lyrics_slots = threading.BoundedSemaphore(MAX_PARALLEL_LYRICS)

    @api.post("/lyrics")
    def lyrics(req: LyricsRequest) -> dict:
        ad = adapter("lyrics")
        if ad is None:
            raise HTTPException(status_code=503, detail="Lyrics are not configured on this server.")
        ok, msg = adapter_status("lyrics")
        if not ok:
            raise HTTPException(status_code=503, detail=f"Lyrics need Ollama: {msg}")
        if not lyrics_slots.acquire(blocking=False):
            raise HTTPException(status_code=429, detail="Lyrics are already being written; try again shortly.",
                                headers={"Retry-After": "10"})
        try:
            versions = ad.lyrics(req.model_dump())
        except LyricsUnavailable as e:
            raise HTTPException(status_code=503, detail=str(e))
        except LyricsFailed as e:
            raise HTTPException(status_code=502, detail=str(e))
        except AdapterUnavailable as e:
            raise HTTPException(status_code=503, detail=str(e))
        finally:
            lyrics_slots.release()
        versions = [v for v in versions if isinstance(v, str) and v.strip()][:2]
        if len(versions) < 2:
            raise HTTPException(status_code=502, detail="The model did not return two versions; try again.")
        return {"versions": versions}

    @api.post("/sfx", status_code=202)
    def sfx(req: SfxRequest) -> dict:
        ad = need("sfx", "Sound effects (AudioLDM 2)")
        manager_check(extra=1)
        params = req.model_dump()
        return submit("sfx", "sfx", lambda ctx: ad.generate(params, ctx))

    @api.get("/jobs/{job_id}")
    def job_status(job_id: str) -> dict:
        if not is_valid_job_id(job_id):
            raise HTTPException(status_code=400, detail="Invalid job id.")
        job = manager.get(job_id)
        if job is None:
            raise HTTPException(status_code=404, detail="Unknown or expired job.")
        return job.public()

    @api.get("/jobs/{job_id}/result")
    def job_result(job_id: str) -> FileResponse:
        if not is_valid_job_id(job_id):
            raise HTTPException(status_code=400, detail="Invalid job id.")
        job = manager.get(job_id)
        if job is None:
            raise HTTPException(status_code=404, detail="Unknown or expired job.")
        if job.status != "done" or job.result is None:
            msg = f"Job is {job.status}." + (f" {job.error}" if job.error else "")
            raise HTTPException(status_code=409, detail=msg)
        res = job.result
        if not res.path.is_file():
            raise HTTPException(status_code=404, detail="Result file has expired.")
        return FileResponse(
            res.path,
            media_type=res.media_type,
            filename=res.filename,
            headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"},
        )

    app.include_router(api)
    return app


logging.basicConfig(level=os.environ.get("ZECOMPOSER_LOG_LEVEL", "INFO").upper(),
                    format="%(asctime)s %(levelname)s %(name)s: %(message)s")
app = create_app()
