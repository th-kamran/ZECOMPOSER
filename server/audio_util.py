"""Small audio helpers that work without numpy/soundfile where possible."""

from __future__ import annotations

import array
import shutil
import struct
import sys
import wave
from pathlib import Path
from typing import Any, Optional

ALLOWED_EXTS = {".wav", ".mp3", ".flac", ".ogg", ".m4a", ".aac"}
MIN_AUDIO_BYTES = 64


def sniff_audio(path: Path) -> Optional[str]:
    """Return the real audio type of a file as an extension, or None.

    Looks at the file's first bytes (magic numbers) so that a renamed
    non-audio file is rejected whatever its name says.
    """
    try:
        size = path.stat().st_size
        if size < MIN_AUDIO_BYTES:
            return None
        with open(path, "rb") as f:
            head = f.read(64)
    except OSError:
        return None
    if head[:4] == b"RIFF" and head[8:12] == b"WAVE":
        return ".wav"
    if head[:4] in (b"RF64", b"BW64") and head[8:12] == b"WAVE":
        return ".wav"
    if head[:4] == b"fLaC":
        return ".flac"
    if head[:4] == b"OggS":
        return ".ogg"
    if head[:3] == b"ID3":
        # ID3 tag can precede MP3 (common) or AAC (rare); treat as MP3.
        return ".mp3"
    if head[4:8] == b"ftyp":
        brand = head[8:12]
        if brand in (b"M4A ", b"M4B ", b"mp42", b"isom", b"mp41", b"iso2", b"dash", b"M4P "):
            return ".m4a"
        return None  # likely a video / image container
    if len(head) >= 2 and head[0] == 0xFF and (head[1] & 0xE0) == 0xE0:
        layer = (head[1] >> 1) & 0x03
        if layer == 0:
            # ADTS AAC uses 12 sync bits.
            return ".aac" if (head[1] & 0xF0) == 0xF0 else None
        return ".mp3"
    return None


def audio_duration(path: Path) -> Optional[float]:
    """Best-effort duration in seconds (soundfile, then torchaudio, then wave)."""
    try:
        import soundfile as sf  # type: ignore

        info = sf.info(str(path))
        if info.samplerate:
            return float(info.frames) / float(info.samplerate)
    except Exception:
        pass
    try:
        import torchaudio  # type: ignore

        info = torchaudio.info(str(path))
        if info.sample_rate:
            return float(info.num_frames) / float(info.sample_rate)
    except Exception:
        pass
    try:
        with wave.open(str(path), "rb") as w:
            return w.getnframes() / float(w.getframerate())
    except Exception:
        return None


def write_wav(path: Path, samples: Any, sample_rate: int) -> Path:
    """Write float samples in [-1, 1] as 16-bit PCM WAV.

    ``samples`` may be a numpy array (frames,) or (frames, channels), or a
    plain sequence of floats (mono).
    """
    path = Path(path)
    try:
        import soundfile as sf  # type: ignore

        sf.write(str(path), samples, int(sample_rate), subtype="PCM_16", format="WAV")
        return path
    except ImportError:
        pass
    channels = 1
    try:
        import numpy as np  # type: ignore

        data = np.asarray(samples, dtype="float32")
        if data.ndim == 2:
            channels = int(data.shape[1])
        data = np.clip(data, -1.0, 1.0)
        pcm = (data * 32767.0).astype("<i2").tobytes()
    except ImportError:
        buf = array.array("h", (int(max(-1.0, min(1.0, float(x))) * 32767) for x in samples))
        if sys.byteorder == "big":
            buf.byteswap()
        pcm = buf.tobytes()
    with wave.open(str(path), "wb") as w:
        w.setnchannels(channels)
        w.setsampwidth(2)
        w.setframerate(int(sample_rate))
        w.writeframes(pcm)
    return path


def convert_to_wav(src: Path, dst: Path) -> Path:
    """Convert any audio file the installed libraries can read into WAV."""
    src, dst = Path(src), Path(dst)
    if src.suffix.lower() == ".wav":
        if src.resolve() != dst.resolve():
            shutil.copyfile(src, dst)
        return dst
    errors = []
    try:
        import soundfile as sf  # type: ignore

        data, sr = sf.read(str(src), always_2d=False)
        sf.write(str(dst), data, sr, subtype="PCM_16", format="WAV")
        return dst
    except Exception as e:  # unsupported format or library missing
        errors.append(f"soundfile: {e}")
    try:
        import torchaudio  # type: ignore

        wav, sr = torchaudio.load(str(src))
        torchaudio.save(str(dst), wav, sr, encoding="PCM_S", bits_per_sample=16)
        return dst
    except Exception as e:
        errors.append(f"torchaudio: {e}")
    raise RuntimeError("Could not convert the model output to WAV (" + "; ".join(errors) + ")")


def wav_header_ok(data: bytes) -> bool:
    return len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WAVE"


def tiny_wav_bytes(seconds: float = 0.1, sample_rate: int = 8000) -> bytes:
    """A short silent WAV, used by tests and fake adapters."""
    frames = int(seconds * sample_rate)
    pcm = b"\x00\x00" * frames
    header = b"RIFF" + struct.pack("<I", 36 + len(pcm)) + b"WAVE"
    fmt = b"fmt " + struct.pack("<IHHIIHH", 16, 1, 1, sample_rate, sample_rate * 2, 2, 16)
    data = b"data" + struct.pack("<I", len(pcm)) + pcm
    return header + fmt + data
