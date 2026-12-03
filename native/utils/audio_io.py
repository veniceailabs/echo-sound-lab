from __future__ import annotations

import os
import json
import shutil
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Tuple

import numpy as np
import torch
import torchaudio


DEFAULT_SAMPLE_RATE = 48_000
DEFAULT_CHANNELS = 2
DEFAULT_BIT_DEPTH = 24


@dataclass(frozen=True)
class AudioMetadata:
    path: Path
    sample_rate: int
    num_channels: int
    num_frames: int
    bits_per_sample: int | None = None


@dataclass(frozen=True)
class StandardizedAudio:
    source_path: Path
    output_path: Path
    sample_rate: int = DEFAULT_SAMPLE_RATE
    channels: int = DEFAULT_CHANNELS
    bit_depth: int = DEFAULT_BIT_DEPTH


def _ensure_parent_dir(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)


def _run_ffmpeg(cmd: list[str]) -> None:
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise RuntimeError(
            "ffmpeg is required for audio standardization but was not found on PATH."
        )
    subprocess.run([ffmpeg, *cmd], check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)


def probe_audio(path: str | os.PathLike[str]) -> AudioMetadata:
    """Return basic metadata using ffprobe with a torchaudio fallback."""
    audio_path = Path(path)
    if not audio_path.exists():
        raise FileNotFoundError(f"Audio file not found: {audio_path}")

    ffprobe = shutil.which("ffprobe")
    if ffprobe:
        result = subprocess.run(
            [
                ffprobe,
                "-v",
                "error",
                "-show_entries",
                "stream=sample_rate,channels,nb_samples,bits_per_sample:format=duration",
                "-of",
                "json",
                str(audio_path),
            ],
            check=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        payload = json.loads(result.stdout)
        stream = next(iter(payload.get("streams", [])), {})
        fmt = payload.get("format", {})
        sample_rate = int(stream.get("sample_rate") or 0)
        num_channels = int(stream.get("channels") or 0)
        bits_per_sample = stream.get("bits_per_sample")
        bits_per_sample = int(bits_per_sample) if bits_per_sample not in (None, "", 0) else None
        num_frames = int(stream.get("nb_samples") or 0)
        if not num_frames:
            duration = float(fmt.get("duration") or 0.0)
            if sample_rate and duration:
                num_frames = int(round(duration * sample_rate))
        return AudioMetadata(
            path=audio_path,
            sample_rate=sample_rate,
            num_channels=num_channels,
            num_frames=num_frames,
            bits_per_sample=bits_per_sample,
        )

    waveform, sample_rate = torchaudio.load(str(audio_path))
    num_frames = int(waveform.shape[-1])
    num_channels = int(waveform.shape[0])
    return AudioMetadata(
        path=audio_path,
        sample_rate=int(sample_rate),
        num_channels=num_channels,
        num_frames=num_frames,
        bits_per_sample=None,
    )


def standardize_audio(
    input_path: str | os.PathLike[str],
    output_dir: str | os.PathLike[str] | None = None,
    sample_rate: int = DEFAULT_SAMPLE_RATE,
    channels: int = DEFAULT_CHANNELS,
    bit_depth: int = DEFAULT_BIT_DEPTH,
    overwrite: bool = True,
) -> StandardizedAudio:
    """
    Convert incoming audio to a stable 24-bit / 48 kHz WAV before analysis.

    ffmpeg handles the actual standardization because it is the most reliable
    way to normalize container, codec, sample rate, bit depth, and channel count
    in one deterministic step.
    """
    source_path = Path(input_path)
    if not source_path.exists():
        raise FileNotFoundError(f"Audio file not found: {source_path}")

    if output_dir is None:
        output_dir = Path(tempfile.gettempdir()) / "echo-sound-lab-core"
    else:
        output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)

    output_path = output_dir / f"{source_path.stem}.std_{sample_rate}hz_{bit_depth}bit.wav"
    if output_path.exists() and not overwrite:
        return StandardizedAudio(
            source_path=source_path,
            output_path=output_path,
            sample_rate=sample_rate,
            channels=channels,
            bit_depth=bit_depth,
        )

    ffmpeg_args = [
        "-y" if overwrite else "-n",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        str(source_path),
        "-vn",
        "-ac",
        str(channels),
        "-ar",
        str(sample_rate),
        "-c:a",
        f"pcm_s{bit_depth}le",
        str(output_path),
    ]
    _run_ffmpeg(ffmpeg_args)

    return StandardizedAudio(
        source_path=source_path,
        output_path=output_path,
        sample_rate=sample_rate,
        channels=channels,
        bit_depth=bit_depth,
    )


def load_audio_tensor(
    path: str | os.PathLike[str],
    target_sample_rate: int | None = None,
    mono: bool = False,
) -> Tuple[torch.Tensor, int]:
    """Load audio into a float tensor and optionally resample it."""
    audio_path = Path(path)
    if not audio_path.exists():
        raise FileNotFoundError(f"Audio file not found: {audio_path}")

    metadata = probe_audio(audio_path)
    output_rate = target_sample_rate or metadata.sample_rate
    output_channels = 1 if mono else metadata.num_channels

    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise RuntimeError("ffmpeg is required to decode audio but was not found on PATH.")

    cmd = [
        ffmpeg,
        "-v",
        "error",
        "-i",
        str(audio_path),
        "-vn",
        "-ac",
        str(output_channels),
        "-ar",
        str(output_rate),
        "-f",
        "f32le",
        "pipe:1",
    ]
    result = subprocess.run(cmd, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    raw = np.frombuffer(result.stdout, dtype=np.float32)
    if output_channels <= 0:
        output_channels = 1
    if raw.size % output_channels != 0:
        raw = raw[: raw.size - (raw.size % output_channels)]
    waveform = torch.from_numpy(raw.reshape(-1, output_channels).T.copy())
    return waveform.to(torch.float32), output_rate


def save_audio_tensor_as_wav(
    waveform: torch.Tensor,
    sample_rate: int,
    output_path: str | os.PathLike[str],
    bit_depth: int = DEFAULT_BIT_DEPTH,
    codec: str | None = None,
) -> Path:
    """
    Save an audio tensor as a deterministic WAV file.

    We write a temporary float WAV via torchaudio and then run ffmpeg over it so
    the final artifact is normalized to the requested bit depth.
    """
    out_path = Path(output_path)
    _ensure_parent_dir(out_path)

    waveform = waveform.detach().cpu().to(torch.float32)
    if waveform.dim() == 1:
        waveform = waveform.unsqueeze(0)

    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise RuntimeError("ffmpeg is required to encode audio but was not found on PATH.")

    audio_codec = codec or f"pcm_s{bit_depth}le"
    ffmpeg_args = [
        ffmpeg,
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "f32le",
        "-ar",
        str(sample_rate),
        "-ac",
        str(waveform.shape[0]),
        "-i",
        "pipe:0",
        "-vn",
        "-c:a",
        audio_codec,
        str(out_path),
    ]
    proc = subprocess.run(
        ffmpeg_args,
        input=waveform.contiguous().numpy().T.astype(np.float32).tobytes(),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=True,
    )

    return out_path


def ensure_standardized_audio(
    input_path: str | os.PathLike[str],
    output_dir: str | os.PathLike[str] | None = None,
    sample_rate: int = DEFAULT_SAMPLE_RATE,
    channels: int = DEFAULT_CHANNELS,
    bit_depth: int = DEFAULT_BIT_DEPTH,
) -> StandardizedAudio:
    """
    Inspect the file and only re-encode if it is not already in the target format.
    """
    source_path = Path(input_path)
    metadata = probe_audio(source_path)
    already_ok = (
        metadata.sample_rate == sample_rate
        and metadata.num_channels == channels
        and (metadata.bits_per_sample == bit_depth or metadata.bits_per_sample is None)
        and source_path.suffix.lower() == ".wav"
    )
    if already_ok:
        return StandardizedAudio(
            source_path=source_path,
            output_path=source_path,
            sample_rate=sample_rate,
            channels=channels,
            bit_depth=bit_depth,
        )
    return standardize_audio(
        input_path=source_path,
        output_dir=output_dir,
        sample_rate=sample_rate,
        channels=channels,
        bit_depth=bit_depth,
    )
