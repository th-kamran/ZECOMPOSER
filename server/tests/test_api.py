"""API tests with fake model adapters (no torch, no models, no network)."""

from __future__ import annotations

import io
import json
import threading
import time
import uuid
import zipfile
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from server.adapters.acestep import AceStepAdapter
from server.adapters.demucs import DemucsAdapter, build_command
from server.adapters.ollama import OllamaAdapter, clean_lyrics
from server.app import create_app
from server.audio_util import sniff_audio, tiny_wav_bytes
from server.config import Settings
from server.jobs import JobContext, JobError, JobResult

ALLOWED = "http://localhost:8080"
EVIL = "https://evil.example"
WAV = tiny_wav_bytes(0.2)


# --------------------------------------------------------------------------
# fakes
# --------------------------------------------------------------------------
class FakeSong:
    name = "fake-ace"

    def __init__(self, extend: bool = True, gate: threading.Event | None = None, fail: str | None = None):
        self._extend = extend
        self.gate = gate
        self.fail = fail
        self.calls: list[dict] = []
        self.started = threading.Event()

    def status(self):
        return True, "ready"

    def supports_extend(self):
        return self._extend

    def warmup(self):
        pass

    def release(self):
        pass

    def _write(self, ctx: JobContext, name: str) -> JobResult:
        self.started.set()
        if self.gate is not None:
            assert self.gate.wait(10)
        if self.fail:
            raise JobError(self.fail)
        ctx.progress(0.5)
        out = ctx.job_dir / name
        out.write_bytes(WAV)
        return JobResult(out, "audio/wav", f"zecomposer-{name}")

    def generate(self, p, ctx):
        self.calls.append(dict(p))
        return self._write(ctx, "song.wav")

    def extend(self, p, src, ctx):
        self.calls.append({**p, "src": src})
        assert src.parent == ctx.job_dir and src.is_file()
        return self._write(ctx, "extended.wav")


class FakeSeparate:
    name = "fake-demucs"

    def status(self):
        return True, "ready"

    def warmup(self):
        pass

    def release(self):
        pass

    def separate(self, src, stems, ctx):
        names = ["vocals.wav", "instrumental.wav"] if stems == "2" else ["vocals.wav", "drums.wav", "bass.wav", "other.wav"]
        z = ctx.job_dir / "stems.zip"
        with zipfile.ZipFile(z, "w") as zf:
            for n in names:
                zf.writestr(n, WAV)
        return JobResult(z, "application/zip", "stems.zip")


class FakeLyrics:
    name = "fake-ollama"

    def status(self):
        return True, "ready"

    def warmup(self):
        pass

    def release(self):
        pass

    def lyrics(self, p):
        return [f"[Verse 1]\n{p['theme']} one", f"[Verse 1]\n{p['theme']} two"]


class FakeSfx(FakeSong):
    name = "fake-audioldm"

    def generate(self, p, ctx):
        return self._write(ctx, "sfx.wav")


class Missing:
    def __init__(self, name):
        self.name = name

    def status(self):
        return False, "not installed (missing: torch)"

    def supports_extend(self):
        return False

    def warmup(self):
        pass

    def release(self):
        pass


def fakes(**over):
    d = {"song": FakeSong(), "separate": FakeSeparate(), "lyrics": FakeLyrics(), "sfx": FakeSfx()}
    d.update(over)
    return d


@pytest.fixture
def make_client(tmp_path):
    clients = []

    def _make(adapters=None, **overrides):
        s = Settings()
        s.output_dir = tmp_path / "out"
        s.allowed_hosts = ["testserver", "127.0.0.1", "localhost"]
        s.ollama_url = "http://127.0.0.1:9"  # nothing listens here
        s.janitor_interval_seconds = 3600
        for k, v in overrides.items():
            setattr(s, k, v)
        app = create_app(s, adapters)
        c = TestClient(app)
        c.__enter__()
        clients.append(c)
        return c

    yield _make
    for c in clients:
        c.__exit__(None, None, None)


def wait_status(client, job_id, want=("done", "error"), timeout=10.0, headers=None):
    end = time.time() + timeout
    while time.time() < end:
        r = client.get(f"/api/jobs/{job_id}", headers=headers or {})
        assert r.status_code == 200, r.text
        body = r.json()
        if body["status"] in want:
            return body
        time.sleep(0.02)
    raise AssertionError(f"job {job_id} never reached {want}")


def mp(file_bytes=WAV, filename="song.wav", **fields):
    files = {"file": (filename, file_bytes, "application/octet-stream")}
    return {"files": files, "data": {k: str(v) for k, v in fields.items()}}


# --------------------------------------------------------------------------
# health
# --------------------------------------------------------------------------
def test_health_without_models_reports_no_capabilities(make_client):
    c = make_client()  # real adapters; no torch / models / Ollama in the test env
    r = c.get("/api/health")
    assert r.status_code == 200
    body = r.json()
    assert body["ok"] is True and body["version"] == "1.0.0"
    assert body["capabilities"] == {"song": False, "extend": False, "separate": False, "lyrics": False, "sfx": False}
    assert set(body["models"]) == {"ace-step", "demucs", "ollama", "audioldm2"}
    assert all(isinstance(v, str) and v for v in body["models"].values())


def test_health_with_fakes(make_client):
    c = make_client(fakes())
    caps = c.get("/api/health").json()["capabilities"]
    assert caps == {"song": True, "extend": True, "separate": True, "lyrics": True, "sfx": True}


def test_missing_model_returns_503(make_client):
    c = make_client(fakes(song=Missing("ace-step"), sfx=Missing("audioldm2"), separate=Missing("demucs")))
    r = c.post("/api/song", json={"prompt": "lofi"})
    assert r.status_code == 503 and "not available" in r.json()["error"]
    assert c.post("/api/sfx", json={"prompt": "rain"}).status_code == 503
    assert c.post("/api/separate", **mp(stems="2")).status_code == 503
    assert c.post("/api/extend", **mp(seconds=30)).status_code == 503


# --------------------------------------------------------------------------
# validation
# --------------------------------------------------------------------------
@pytest.mark.parametrize(
    "payload",
    [
        {"prompt": "x" * 1001},
        {"prompt": "pop", "lyrics": "y" * 6001},
        {"prompt": "pop", "duration": 9},
        {"prompt": "pop", "duration": 241},
        {"prompt": "pop", "duration": "abc"},
        {"prompt": "pop", "seed": -1},
        {"prompt": "", "lyrics": ""},
        {"prompt": "", "lyrics": "[Verse]\nla", "instrumental": True},
    ],
)
def test_song_validation(make_client, payload):
    c = make_client(fakes())
    r = c.post("/api/song", json=payload)
    assert r.status_code == 422, r.text
    assert isinstance(r.json()["error"], str) and r.json()["error"]


def test_song_bad_json_and_oversize_body(make_client):
    c = make_client(fakes())
    r = c.post("/api/song", content=b"{not json", headers={"content-type": "application/json"})
    assert r.status_code == 422
    big = json.dumps({"prompt": "a", "lyrics": "b" * 70000})
    r = c.post("/api/song", content=big, headers={"content-type": "application/json"})
    assert r.status_code == 413


@pytest.mark.parametrize(
    "payload",
    [{"prompt": "rain", "duration": 0}, {"prompt": "rain", "duration": 21}, {"prompt": "r" * 301}, {"prompt": ""}],
)
def test_sfx_validation(make_client, payload):
    c = make_client(fakes())
    assert c.post("/api/sfx", json=payload).status_code == 422


@pytest.mark.parametrize(
    "payload",
    [{"theme": ""}, {"theme": "t" * 501}, {"theme": "love", "genre": "g" * 61},
     {"theme": "love", "mood": "m" * 61}, {"theme": "love", "language": "l" * 41}],
)
def test_lyrics_validation(make_client, payload):
    c = make_client(fakes())
    assert c.post("/api/lyrics", json=payload).status_code == 422


def test_separate_bad_stems(make_client):
    c = make_client(fakes())
    r = c.post("/api/separate", **mp(stems="3"))
    assert r.status_code == 422 and "stems" in r.json()["error"]


def test_separate_bad_extension(make_client):
    c = make_client(fakes())
    r = c.post("/api/separate", **mp(filename="notes.txt", stems="2"))
    assert r.status_code == 415


def test_separate_renamed_non_audio_rejected(make_client):
    c = make_client(fakes())
    r = c.post("/api/separate", **mp(file_bytes=b"<html>" + b"x" * 500, filename="fake.wav", stems="2"))
    assert r.status_code == 415
    r = c.post("/api/separate", **mp(file_bytes=b"", filename="empty.wav", stems="2"))
    assert r.status_code == 415


def test_separate_oversize_rejected_while_streaming(make_client, tmp_path):
    c = make_client(fakes(), max_separate_bytes=1000)
    r = c.post("/api/separate", **mp(file_bytes=WAV + b"\x00" * 5000, stems="2"))
    assert r.status_code == 413
    # nothing left behind
    assert not any(p.name.startswith("job-") for p in (tmp_path / "out").iterdir())


def test_separate_requires_multipart_and_one_file(make_client):
    c = make_client(fakes())
    assert c.post("/api/separate", json={"stems": "2"}).status_code == 415
    r = c.post("/api/separate", data={"stems": "2"},
               files=[("file", ("a.wav", WAV, "audio/wav")), ("file", ("b.wav", WAV, "audio/wav"))])
    assert r.status_code == 400
    r = c.post("/api/separate", data={"stems": "2"}, files={"other": ("a.wav", WAV, "audio/wav")})
    assert r.status_code == 400


def test_upload_filename_is_never_used_as_a_path(make_client, tmp_path):
    c = make_client(fakes())
    r = c.post("/api/separate", **mp(filename="../../../evil.wav", stems="2"))
    assert r.status_code == 202
    job_id = r.json()["job_id"]
    wait_status(c, job_id)
    assert not list(tmp_path.rglob("evil.wav"))
    assert (tmp_path / "out" / f"job-{job_id}" / "upload.wav").is_file()


def test_extend_validation(make_client):
    c = make_client(fakes())
    assert c.post("/api/extend", **mp(seconds=5)).status_code == 422
    assert c.post("/api/extend", **mp(seconds=121)).status_code == 422
    assert c.post("/api/extend", **mp(seconds=30, prompt="p" * 1001)).status_code == 422


def test_extend_oversize(make_client):
    c = make_client(fakes(), max_extend_bytes=500)
    assert c.post("/api/extend", **mp(seconds=30)).status_code == 413


# --------------------------------------------------------------------------
# job lifecycle
# --------------------------------------------------------------------------
def test_song_job_lifecycle(make_client):
    gate = threading.Event()
    song = FakeSong(gate=gate)
    c = make_client(fakes(song=song))
    r = c.post("/api/song", json={"prompt": "dreamy synthwave", "lyrics": "[Verse]\nhi", "duration": 30, "seed": 7})
    assert r.status_code == 202
    job_id = r.json()["job_id"]
    assert len(job_id) == 32 and int(job_id, 16) >= 0
    assert song.started.wait(5)
    st = c.get(f"/api/jobs/{job_id}").json()
    assert st["status"] == "running" and st["kind"] == "song" and st["error"] is None
    assert c.get(f"/api/jobs/{job_id}/result").status_code == 409
    gate.set()
    body = wait_status(c, job_id)
    assert body == {"status": "done", "progress": 1.0, "error": None, "kind": "song"}
    res = c.get(f"/api/jobs/{job_id}/result")
    assert res.status_code == 200
    assert res.headers["content-type"].startswith("audio/wav")
    assert "attachment" in res.headers["content-disposition"]
    assert res.content == WAV
    assert song.calls[0]["seed"] == 7 and song.calls[0]["duration"] == 30


def test_job_error_is_reported(make_client):
    c = make_client(fakes(song=FakeSong(fail="CUDA out of memory, try a shorter song")))
    job_id = c.post("/api/song", json={"prompt": "rock"}).json()["job_id"]
    body = wait_status(c, job_id)
    assert body["status"] == "error" and "out of memory" in body["error"]
    r = c.get(f"/api/jobs/{job_id}/result")
    assert r.status_code == 409 and "out of memory" in r.json()["error"]


def test_separate_lifecycle_zip(make_client):
    c = make_client(fakes())
    job_id = c.post("/api/separate", **mp(stems="4")).json()["job_id"]
    assert wait_status(c, job_id)["status"] == "done"
    r = c.get(f"/api/jobs/{job_id}/result")
    assert r.headers["content-type"] == "application/zip"
    names = zipfile.ZipFile(io.BytesIO(r.content)).namelist()
    assert sorted(names) == ["bass.wav", "drums.wav", "other.wav", "vocals.wav"]


def test_extend_lifecycle_and_unsupported(make_client):
    song = FakeSong()
    c = make_client(fakes(song=song))
    r = c.post("/api/extend", **mp(seconds=20, prompt="more", lyrics="[Outro]\nbye", seed=""))
    assert r.status_code == 202, r.text
    assert wait_status(c, r.json()["job_id"])["status"] == "done"
    assert song.calls[0]["seconds"] == 20 and song.calls[0]["seed"] is None

    c2 = make_client(fakes(song=FakeSong(extend=False)))
    r = c2.post("/api/extend", **mp(seconds=20))
    assert r.status_code == 501 and "not supported" in r.json()["error"]
    assert c2.get("/api/health").json()["capabilities"]["extend"] is False


def test_sfx_lifecycle(make_client):
    c = make_client(fakes())
    job_id = c.post("/api/sfx", json={"prompt": "thunder", "duration": 3}).json()["job_id"]
    assert wait_status(c, job_id)["kind"] == "sfx"
    assert c.get(f"/api/jobs/{job_id}/result").content[:4] == b"RIFF"


def test_lyrics_fake(make_client):
    c = make_client(fakes())
    r = c.post("/api/lyrics", json={"theme": "city lights", "genre": "pop"})
    assert r.status_code == 200
    assert len(r.json()["versions"]) == 2


def test_lyrics_unreachable_ollama_is_503(make_client):
    c = make_client(fakes(lyrics=OllamaAdapter("http://127.0.0.1:9", "llama3.2")))
    r = c.post("/api/lyrics", json={"theme": "rain"})
    assert r.status_code == 503 and "Ollama" in r.json()["error"]


def test_lyrics_ollama_mocked(make_client):
    seen = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/tags":
            return httpx.Response(200, json={"models": [{"name": "llama3.2:latest"}]})
        body = json.loads(request.content)
        seen.append(body)
        return httpx.Response(200, json={"response": "Sure! Here you go:\n\n[Verse 1]\nNeon rain\n[Chorus]\nWe glow"})

    ad = OllamaAdapter("http://ollama.test", "llama3.2", transport=httpx.MockTransport(handler))
    c = make_client(fakes(lyrics=ad))
    assert c.get("/api/health").json()["capabilities"]["lyrics"] is True
    r = c.post("/api/lyrics", json={"theme": "neon\nrain", "genre": "synthwave", "mood": "hopeful"})
    assert r.status_code == 200, r.text
    versions = r.json()["versions"]
    assert versions[0].startswith("[Verse 1]") and "Sure" not in versions[0]
    assert len(seen) == 2 and seen[0]["stream"] is False and seen[0]["model"] == "llama3.2"
    assert seen[0]["options"]["seed"] != seen[1]["options"]["seed"]
    assert "Theme: neon rain" in seen[0]["prompt"]


def test_ollama_model_not_pulled():
    def handler(request):
        return httpx.Response(200, json={"models": [{"name": "mistral:latest"}]})

    ok, msg = OllamaAdapter("http://o.test", "llama3.2", transport=httpx.MockTransport(handler)).status()
    assert ok is False and "ollama pull llama3.2" in msg


def test_clean_lyrics():
    assert clean_lyrics("Here are lyrics:\n**[Verse 1]**\nA\n[Chorus]\nB") == "[Verse 1]\nA\n[Chorus]\nB"


# --------------------------------------------------------------------------
# job ids / paths
# --------------------------------------------------------------------------
@pytest.mark.parametrize(
    "bad",
    ["..%2F..%2Fetc%2Fpasswd", "../../etc/passwd", "abc", "A" * 32, "g" * 32, "%2e%2e", "0" * 31 + "/"],
)
def test_bad_job_ids_rejected(make_client, bad):
    c = make_client(fakes())
    for suffix in ("", "/result"):
        r = c.get(f"/api/jobs/{bad}{suffix}")
        assert r.status_code in (400, 404), (bad, r.status_code)
        assert r.headers["content-type"].startswith("application/json")


def test_unknown_job_404(make_client):
    c = make_client(fakes())
    jid = uuid.uuid4().hex
    assert c.get(f"/api/jobs/{jid}").status_code == 404
    assert c.get(f"/api/jobs/{jid}/result").status_code == 404


def test_expired_jobs_cleaned(make_client, tmp_path):
    c = make_client(fakes())
    jid = c.post("/api/song", json={"prompt": "x"}).json()["job_id"]
    wait_status(c, jid)
    mgr = c.app.state.jobs
    assert (tmp_path / "out" / f"job-{jid}").is_dir()
    assert mgr.cleanup_expired(now=time.time() + 3601) == 1
    assert not (tmp_path / "out" / f"job-{jid}").exists()
    assert c.get(f"/api/jobs/{jid}").status_code == 404


def test_startup_cleanup_only_touches_job_dirs(tmp_path, make_client):
    out = tmp_path / "out"
    out.mkdir()
    stale = out / f"job-{uuid.uuid4().hex}"
    stale.mkdir()
    (stale / "result.wav").write_bytes(WAV)
    keep = out / "my-important-folder"
    keep.mkdir()
    (out / "notes.txt").write_text("keep me")
    make_client(fakes())
    assert not stale.exists()
    assert keep.is_dir() and (out / "notes.txt").exists()


# --------------------------------------------------------------------------
# queue
# --------------------------------------------------------------------------
def test_queue_full_returns_429(make_client):
    gate = threading.Event()
    song = FakeSong(gate=gate)
    c = make_client(fakes(song=song), max_queue=2)
    first = c.post("/api/song", json={"prompt": "a"})
    assert first.status_code == 202
    assert song.started.wait(5)  # the worker is busy with job 1
    assert c.post("/api/song", json={"prompt": "b"}).status_code == 202
    assert c.post("/api/sfx", json={"prompt": "c"}).status_code == 202
    r = c.post("/api/song", json={"prompt": "d"})
    assert r.status_code == 429 and "queue" in r.json()["error"].lower()
    assert c.post("/api/separate", **mp(stems="2")).status_code == 429
    gate.set()
    wait_status(c, first.json()["job_id"])


# --------------------------------------------------------------------------
# CORS / PNA / host / token
# --------------------------------------------------------------------------
def test_cors_allowed_and_disallowed(make_client):
    c = make_client(fakes())
    r = c.get("/api/health", headers={"Origin": EVIL})
    assert "access-control-allow-origin" not in r.headers
    r = c.get("/api/health", headers={"Origin": ALLOWED})
    assert r.headers["access-control-allow-origin"] == ALLOWED
    r = c.get("/api/health", headers={"Origin": "https://zemu-seven.vercel.app"})
    assert r.headers["access-control-allow-origin"] == "https://zemu-seven.vercel.app"


def test_private_network_preflight(make_client):
    c = make_client(fakes())
    pre = {
        "Origin": ALLOWED,
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type,x-zecomposer-token",
        "Access-Control-Request-Private-Network": "true",
    }
    r = c.options("/api/song", headers=pre)
    assert r.status_code == 200
    assert r.headers["access-control-allow-origin"] == ALLOWED
    assert r.headers["access-control-allow-private-network"] == "true"
    r = c.options("/api/song", headers={**pre, "Origin": EVIL})
    assert "access-control-allow-origin" not in r.headers
    assert "access-control-allow-private-network" not in r.headers


def test_custom_origins_env(make_client):
    c = make_client(fakes(), origins=["http://my.app:3000"])
    assert c.get("/api/health", headers={"Origin": "http://my.app:3000"}).headers["access-control-allow-origin"] == "http://my.app:3000"
    assert "access-control-allow-origin" not in c.get("/api/health", headers={"Origin": ALLOWED}).headers


def test_dns_rebinding_host_rejected(make_client):
    c = make_client(fakes())
    r = c.get("/api/health", headers={"Host": "evil.example:8765"})
    assert r.status_code == 400
    assert c.get("/api/health", headers={"Host": "127.0.0.1:8765"}).status_code == 200
    assert c.get("/api/health", headers={"Host": "localhost"}).status_code == 200


def test_token_required_when_set(make_client):
    c = make_client(fakes(), token="s3cret")
    assert c.get("/api/health").status_code == 200
    r = c.post("/api/song", json={"prompt": "x"})
    assert r.status_code == 401
    assert c.post("/api/song", json={"prompt": "x"}, headers={"X-Zecomposer-Token": "nope"}).status_code == 401
    ok = c.post("/api/song", json={"prompt": "x"}, headers={"X-Zecomposer-Token": "s3cret"})
    assert ok.status_code == 202
    jid = ok.json()["job_id"]
    assert c.get(f"/api/jobs/{jid}").status_code == 401
    wait_status(c, jid, headers={"X-Zecomposer-Token": "s3cret"})
    assert c.post("/api/separate", **mp(stems="2")).status_code == 401
    assert c.post("/api/lyrics", json={"theme": "x"}).status_code == 401
    # 401 responses still carry CORS headers so the browser can read the message
    r = c.post("/api/song", json={"prompt": "x"}, headers={"Origin": ALLOWED})
    assert r.status_code == 401 and r.headers["access-control-allow-origin"] == ALLOWED
    # the preflight itself needs no token
    r = c.options("/api/song", headers={"Origin": ALLOWED, "Access-Control-Request-Method": "POST",
                                         "Access-Control-Request-Headers": "x-zecomposer-token"})
    assert r.status_code == 200


# --------------------------------------------------------------------------
# real adapters with their models mocked
# --------------------------------------------------------------------------
class FakeAcePipeline:
    """Mimics ACE-Step's signature (subset) and treats save_path as a directory."""

    instances: list = []

    def __init__(self, checkpoint_dir=None, dtype="bfloat16", device_id=0, torch_compile=False):
        self.kw = dict(checkpoint_dir=checkpoint_dir, dtype=dtype)
        self.calls = []
        FakeAcePipeline.instances.append(self)

    def __call__(self, audio_duration=60.0, prompt=None, lyrics=None, infer_step=60, guidance_scale=15.0,
                 manual_seeds=None, task="text2music", repaint_start=0, repaint_end=0, src_audio_path=None,
                 retake_seeds=None, save_path=None, format="wav"):
        self.calls.append(dict(audio_duration=audio_duration, prompt=prompt, lyrics=lyrics, task=task,
                               repaint_end=repaint_end, src_audio_path=src_audio_path, manual_seeds=manual_seeds,
                               infer_step=infer_step))
        d = Path(save_path)
        d.mkdir(parents=True, exist_ok=True)
        out = d / "output_0.wav"
        out.write_bytes(WAV)
        return [str(out), {"params": "json"}]


class OldAcePipeline:
    def __init__(self, checkpoint_dir=None):
        pass

    def __call__(self, audio_duration=60.0, prompt=None, lyrics=None, save_path=None):
        Path(save_path).write_bytes(WAV)
        return None


def _ctx(tmp_path, progress=None):
    jid = uuid.uuid4().hex
    d = tmp_path / f"job-{jid}"
    d.mkdir()
    return JobContext(jid, d, progress or (lambda v: None))


def test_acestep_adapter_filters_kwargs_and_finds_output(tmp_path, monkeypatch):
    monkeypatch.setenv("ACESTEP_STEPS", "12")
    ad = AceStepAdapter(pipeline_cls=FakeAcePipeline)
    ad.warmup()
    ad.probe.wait()
    assert ad.status()[0] is True and ad.supports_extend() is True
    ctx = _ctx(tmp_path)
    res = ad.generate({"prompt": "pop", "lyrics": "[Verse]\nhey", "instrumental": True, "duration": 30, "seed": 5}, ctx)
    assert res.path == ctx.job_dir / "result.wav" and res.path.read_bytes() == WAV
    call = FakeAcePipeline.instances[-1].calls[-1]
    assert call["lyrics"] == "[instrumental]" and call["manual_seeds"] == [5] and call["infer_step"] == 12
    assert FakeAcePipeline.instances[-1].kw["dtype"] == "float32"  # no CUDA here

    src = ctx.job_dir / "upload.wav"
    src.write_bytes(tiny_wav_bytes(5.0))
    res = ad.extend({"prompt": "pop", "lyrics": "", "seconds": 20, "seed": None}, src, ctx)
    call = FakeAcePipeline.instances[-1].calls[-1]
    assert call["task"] == "extend" and call["src_audio_path"] == str(src)
    assert abs(call["repaint_end"] - 25.0) < 0.01 and abs(call["audio_duration"] - 5.0) < 0.01


def test_acestep_old_signature_no_extend(tmp_path):
    ad = AceStepAdapter(pipeline_cls=OldAcePipeline)
    ad.warmup()
    ad.probe.wait()
    assert ad.supports_extend() is False
    ctx = _ctx(tmp_path)
    res = ad.generate({"prompt": "jazz", "lyrics": "", "instrumental": False, "duration": 10, "seed": None}, ctx)
    assert res.path.read_bytes() == WAV
    with pytest.raises(JobError):
        ad.extend({"seconds": 10}, ctx.job_dir / "song.wav", ctx)


def test_acestep_missing_package_fails_gracefully(tmp_path):
    ad = AceStepAdapter()
    ok, msg = ad.status()
    assert ok is False and ("acestep" in msg or "torch" in msg)
    with pytest.raises(JobError):
        ad.generate({"prompt": "x", "duration": 10}, _ctx(tmp_path))


def test_demucs_adapter_with_fake_runner(tmp_path):
    seen = {}

    def runner(cmd, timeout, on_output):
        seen["cmd"], seen["timeout"] = cmd, timeout
        out = Path(cmd[cmd.index("-o") + 1]) / "htdemucs" / "upload"
        out.mkdir(parents=True)
        for n in ("vocals.wav", "no_vocals.wav"):
            (out / n).write_bytes(WAV)
        on_output(b"\r 50%|#####     | 5/10")
        return 0, ""

    progress = []
    ad = DemucsAdapter(timeout=99, runner=runner, check_imports=False)
    ctx = _ctx(tmp_path, progress.append)
    src = ctx.job_dir / "upload.wav"
    src.write_bytes(WAV)
    res = ad.separate(src, "2", ctx)
    assert sorted(zipfile.ZipFile(res.path).namelist()) == ["instrumental.wav", "vocals.wav"]
    assert "--two-stems=vocals" in seen["cmd"] and seen["timeout"] == 99
    assert seen["cmd"][1:3] == ["-m", "demucs"] and seen["cmd"][-1] == str(src)
    assert any(abs(p - 0.475) < 0.01 for p in progress)


def test_demucs_command_4_stems():
    cmd = build_command(Path("/tmp/x/upload.mp3"), Path("/tmp/x/stems"), "4")
    assert "--two-stems=vocals" not in cmd and cmd[-1] == "/tmp/x/upload.mp3"
    assert cmd[cmd.index("-n") + 1] == "htdemucs"


def test_demucs_failure_reports_tail(tmp_path):
    ad = DemucsAdapter(runner=lambda c, t, o: (1, "x\nRuntimeError: Could not load file"), check_imports=False)
    with pytest.raises(JobError, match="Could not load file"):
        ad.separate(tmp_path / "upload.wav", "4", _ctx(tmp_path))


def test_sniff_audio(tmp_path):
    cases = {
        ".wav": WAV,
        ".flac": b"fLaC" + b"\x00" * 100,
        ".ogg": b"OggS" + b"\x00" * 100,
        ".mp3": b"ID3" + b"\x00" * 100,
        ".m4a": b"\x00\x00\x00\x20ftypM4A " + b"\x00" * 100,
        ".aac": b"\xff\xf1" + b"\x00" * 100,
        None: b"%PDF-1.7" + b"\x00" * 100,
    }
    for want, data in cases.items():
        p = tmp_path / "f"
        p.write_bytes(data)
        assert sniff_audio(p) == want, want


# --------------------------------------------------------------------------
# streaming limits without Content-Length (chunked bodies)
# --------------------------------------------------------------------------
def _multipart_body(file_bytes, filename="song.wav", stems="2", boundary="zcboundary123"):
    b = boundary.encode()
    return (
        b"--" + b + b'\r\nContent-Disposition: form-data; name="stems"\r\n\r\n' + stems.encode() + b"\r\n"
        b"--" + b + b'\r\nContent-Disposition: form-data; name="file"; filename="' + filename.encode()
        + b'"\r\nContent-Type: audio/wav\r\n\r\n' + file_bytes + b"\r\n--" + b + b"--\r\n"
    ), f"multipart/form-data; boundary={boundary}"


def test_chunked_upload_cap_enforced_while_reading(make_client, tmp_path):
    c = make_client(fakes(), max_separate_bytes=2000)
    body, ctype = _multipart_body(WAV + b"\x00" * 20000)

    def chunks():
        for i in range(0, len(body), 1024):
            yield body[i:i + 1024]

    r = c.post("/api/separate", content=chunks(), headers={"content-type": ctype})
    assert r.status_code == 413
    assert not any(p.name.startswith("job-") for p in (tmp_path / "out").iterdir())

    small, ctype = _multipart_body(WAV[:1500])
    r = c.post("/api/separate", content=iter([small]), headers={"content-type": ctype})
    assert r.status_code == 202, r.text


def test_chunked_json_needs_length(make_client):
    c = make_client(fakes())
    r = c.post("/api/song", content=iter([b'{"prompt": "x"}']), headers={"content-type": "application/json"})
    assert r.status_code == 411


def test_malformed_multipart(make_client):
    c = make_client(fakes())
    r = c.post("/api/separate", content=b"garbage without boundary lines",
               headers={"content-type": "multipart/form-data; boundary=abc"})
    assert r.status_code == 400


def test_huge_part_header_rejected(make_client, tmp_path):
    c = make_client(fakes())
    body, ctype = _multipart_body(WAV, filename="a" * 20000 + ".wav")
    r = c.post("/api/separate", content=body, headers={"content-type": ctype})
    assert r.status_code == 400
    assert not any(p.name.startswith("job-") for p in (tmp_path / "out").iterdir())
