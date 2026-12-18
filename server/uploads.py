"""Streaming multipart parser that writes ONE uploaded file straight to disk.

FastAPI's ``UploadFile`` spools the whole body to a temp file before the route
runs, so a size limit there is checked too late. This parser reads the request
stream chunk by chunk, enforces the size cap while reading, writes the file
under a server-generated name, and keeps text fields small.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional

from fastapi import HTTPException, Request

try:  # python-multipart >= 0.0.13
    from python_multipart.multipart import MultipartParser, parse_options_header
except ImportError:  # pragma: no cover - older python-multipart
    from multipart.multipart import MultipartParser, parse_options_header  # type: ignore

from .audio_util import ALLOWED_EXTS, sniff_audio

MAX_FIELD_BYTES = 16 * 1024
MAX_FIELDS = 12
MULTIPART_OVERHEAD = 1024 * 1024  # boundaries, headers and text fields
MAX_PART_HEADER_BYTES = 8 * 1024  # one part header line (name or value)


@dataclass
class ParsedUpload:
    file_path: Optional[Path] = None
    file_ext: Optional[str] = None
    file_size: int = 0
    fields: dict[str, str] = field(default_factory=dict)


class _State:
    def __init__(self, dest_dir: Path, file_field: str, max_bytes: int) -> None:
        self.dest_dir = dest_dir
        self.file_field = file_field
        self.max_bytes = max_bytes
        self.result = ParsedUpload()
        self.error: Optional[HTTPException] = None
        self._hfield = b""
        self._hvalue = b""
        self._headers: dict[bytes, bytes] = {}
        self._name: Optional[str] = None
        self._is_file = False
        self._fh = None
        self._buf = bytearray()
        self._field_count = 0

    def fail(self, status: int, msg: str) -> None:
        if self.error is None:
            self.error = HTTPException(status_code=status, detail=msg)

    # callbacks ------------------------------------------------------------
    def on_part_begin(self) -> None:
        self._headers = {}
        self._name = None
        self._is_file = False
        self._buf = bytearray()

    def on_header_field(self, data: bytes, start: int, end: int) -> None:
        if len(self._hfield) + (end - start) > MAX_PART_HEADER_BYTES:
            self.fail(400, "Multipart part header is too long.")
            return
        self._hfield += data[start:end]

    def on_header_value(self, data: bytes, start: int, end: int) -> None:
        if len(self._hvalue) + (end - start) > MAX_PART_HEADER_BYTES:
            self.fail(400, "Multipart part header is too long.")
            return
        self._hvalue += data[start:end]

    def on_header_end(self) -> None:
        if len(self._headers) < 16:
            self._headers[self._hfield.strip().lower()] = self._hvalue.strip()
        self._hfield = b""
        self._hvalue = b""

    def on_headers_finished(self) -> None:
        if self.error:
            return
        disp = self._headers.get(b"content-disposition", b"")
        _, params = parse_options_header(disp)
        name = params.get(b"name", b"").decode("utf-8", "replace")
        self._name = name
        if b"filename" in params:
            if name != self.file_field:
                self.fail(400, f"Unexpected file field '{name[:40]}'. Send the audio as '{self.file_field}'.")
                return
            if self.result.file_path is not None:
                self.fail(400, "Send exactly one file.")
                return
            # The client's filename is used ONLY to read its extension.
            client_name = params.get(b"filename", b"").decode("utf-8", "replace")
            ext = Path(client_name.replace("\\", "/")).suffix.lower()
            if ext not in ALLOWED_EXTS:
                self.fail(
                    415,
                    "Unsupported file type. Use one of: " + ", ".join(sorted(ALLOWED_EXTS)),
                )
                return
            self._is_file = True
            path = self.dest_dir / f"upload{ext}"
            self._fh = open(path, "xb")
            self.result.file_path = path
            self.result.file_ext = ext
        else:
            self._field_count += 1
            if self._field_count > MAX_FIELDS:
                self.fail(400, "Too many form fields.")

    def on_part_data(self, data: bytes, start: int, end: int) -> None:
        if self.error:
            return
        chunk = data[start:end]
        if self._is_file:
            self.result.file_size += len(chunk)
            if self.result.file_size > self.max_bytes:
                self.fail(413, f"File is too large (limit {self.max_bytes // (1024 * 1024)} MB).")
                return
            assert self._fh is not None
            self._fh.write(chunk)
        else:
            self._buf += chunk
            if len(self._buf) > MAX_FIELD_BYTES:
                self.fail(413, f"Form field '{(self._name or '')[:40]}' is too long.")

    def on_part_end(self) -> None:
        if self._is_file:
            if self._fh is not None:
                self._fh.close()
                self._fh = None
        elif self._name and not self.error:
            try:
                self.result.fields[self._name] = self._buf.decode("utf-8")
            except UnicodeDecodeError:
                self.fail(400, f"Form field '{self._name[:40]}' is not valid UTF-8.")
        self._is_file = False

    def close(self) -> None:
        if self._fh is not None:
            self._fh.close()
            self._fh = None


async def read_audio_upload(
    request: Request, dest_dir: Path, max_bytes: int, file_field: str = "file"
) -> ParsedUpload:
    """Parse a multipart request, saving the audio file into ``dest_dir``.

    Raises HTTPException (400/411/413/415) on any problem. The caller owns
    ``dest_dir`` and must delete it if this raises.
    """
    ctype = request.headers.get("content-type", "")
    mime, params = parse_options_header(ctype)
    if mime != b"multipart/form-data" or not params.get(b"boundary"):
        raise HTTPException(status_code=415, detail="Send the audio as multipart/form-data.")
    clen = request.headers.get("content-length")
    if clen is not None:
        try:
            if int(clen) > max_bytes + MULTIPART_OVERHEAD:
                raise HTTPException(
                    status_code=413,
                    detail=f"File is too large (limit {max_bytes // (1024 * 1024)} MB).",
                )
        except ValueError:
            raise HTTPException(status_code=400, detail="Bad Content-Length header.")

    state = _State(dest_dir, file_field, max_bytes)
    callbacks = {
        "on_part_begin": state.on_part_begin,
        "on_part_data": state.on_part_data,
        "on_part_end": state.on_part_end,
        "on_header_field": state.on_header_field,
        "on_header_value": state.on_header_value,
        "on_header_end": state.on_header_end,
        "on_headers_finished": state.on_headers_finished,
    }
    parser = MultipartParser(params[b"boundary"], callbacks)
    total = 0
    limit = max_bytes + MULTIPART_OVERHEAD
    try:
        async for chunk in request.stream():
            if not chunk:
                continue
            total += len(chunk)
            if total > limit:
                state.fail(413, f"File is too large (limit {max_bytes // (1024 * 1024)} MB).")
            if state.error:
                break
            try:
                parser.write(chunk)
            except HTTPException:
                raise
            except Exception:
                state.fail(400, "Malformed multipart body.")
            if state.error:
                break
        if not state.error:
            try:
                parser.finalize()
            except Exception:
                state.fail(400, "Malformed multipart body.")
    finally:
        state.close()
    if state.error:
        raise state.error

    res = state.result
    if res.file_path is None:
        raise HTTPException(status_code=400, detail=f"No audio file in field '{file_field}'.")
    real = sniff_audio(res.file_path)
    if real is None:
        raise HTTPException(
            status_code=415,
            detail="That file does not look like audio (WAV, MP3, FLAC, OGG, M4A or AAC).",
        )
    if real != res.file_ext:
        # Trust the bytes, not the name: give the file its real extension.
        fixed = res.file_path.with_name(f"upload{real}")
        res.file_path.rename(fixed)
        res.file_path, res.file_ext = fixed, real
    return res
