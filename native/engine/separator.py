from __future__ import annotations

import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Dict

import torch

from utils.audio_io import (
    DEFAULT_CHANNELS,
    DEFAULT_SAMPLE_RATE,
    ensure_standardized_audio,
    load_audio_tensor,
    save_audio_tensor_as_wav,
)


DEFAULT_DEMUCS_MODEL = "htdemucs"
CANONICAL_STEMS = ("drums", "bass", "other", "vocals")


@dataclass(frozen=True)
class SeparationResult:
    input_path: Path
    standardized_path: Path
    output_dir: Path
    stem_paths: Dict[str, Path]
    sample_rate: int
    model_name: str
    device: str


class DemucsSeparator:
    """
    Deterministic Demucs wrapper for local-first stem separation.

    The class loads a pretrained Demucs model lazily, standardizes the input to
    a stable WAV format, and writes stems to disk for the desktop bridge.
    """

    def __init__(
        self,
        model_name: str = DEFAULT_DEMUCS_MODEL,
        device: str | None = None,
        output_sample_rate: int = DEFAULT_SAMPLE_RATE,
        output_channels: int = DEFAULT_CHANNELS,
    ) -> None:
        self.model_name = model_name
        self.output_sample_rate = output_sample_rate
        self.output_channels = output_channels
        self.device = device or self._detect_device()
        self._model = None
        self._apply_model = None
        self._convert_audio = None
        self._source_order: tuple[str, ...] = CANONICAL_STEMS

    @staticmethod
    def _detect_device() -> str:
        if hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
            return "mps"
        if torch.cuda.is_available():
            return "cuda"
        return "cpu"

    @staticmethod
    def _torch_device(device_name: str) -> torch.device:
        if device_name == "mps" and hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
            return torch.device("mps")
        if device_name == "cuda" and torch.cuda.is_available():
            return torch.device("cuda")
        return torch.device("cpu")

    def _load_demucs(self) -> None:
        if self._model is not None:
            return

        try:
            from demucs.pretrained import get_model
            from demucs.apply import apply_model
            from demucs.audio import convert_audio
        except Exception as exc:  # pragma: no cover - dependency error path
            raise RuntimeError(
                "Demucs is not installed or could not be imported. "
                "Install the Python requirements in echo-sound-lab-core/requirements.txt."
            ) from exc

        model = get_model(self.model_name)
        model.to(self._torch_device(self.device))
        model.eval()

        self._model = model
        self._apply_model = apply_model
        self._convert_audio = convert_audio

        sources = getattr(model, "sources", None)
        if sources:
            self._source_order = tuple(str(source).lower() for source in sources)
        else:
            self._source_order = CANONICAL_STEMS

    def _source_index(self, stem_name: str) -> int:
        stem_name = stem_name.lower()
        if stem_name in self._source_order:
            return self._source_order.index(stem_name)
        return CANONICAL_STEMS.index(stem_name)

    def _prepare_waveform(self, wav: torch.Tensor, sample_rate: int) -> torch.Tensor:
        if self._convert_audio is None or self._model is None:
            raise RuntimeError("Demucs model has not been loaded.")

        target_sr = int(getattr(self._model, "samplerate", self.output_sample_rate))
        target_channels = int(getattr(self._model, "audio_channels", self.output_channels))
        waveform = wav.to(self._torch_device(self.device))
        if waveform.dim() == 1:
            waveform = waveform.unsqueeze(0)
        waveform = waveform.to(torch.float32)
        converted = self._convert_audio(waveform, sample_rate, target_sr, target_channels)
        return converted.to("cpu")

    def separate_stems(
        self,
        input_path: str | Path,
        output_dir: str | Path,
        *,
        overwrite: bool = True,
    ) -> SeparationResult:
        """
        Separate the input mix into vocals, drums, bass, and other.
        """
        self._load_demucs()
        assert self._model is not None
        assert self._apply_model is not None

        input_path = Path(input_path)
        output_dir = Path(output_dir)
        output_dir.mkdir(parents=True, exist_ok=True)

        standardized = ensure_standardized_audio(
            input_path,
            output_dir=Path(tempfile.gettempdir()) / "echo-sound-lab-core" / "standardized",
            sample_rate=self.output_sample_rate,
            channels=self.output_channels,
        )

        waveform, sample_rate = load_audio_tensor(standardized.output_path)
        waveform = self._prepare_waveform(waveform, sample_rate)

        with torch.no_grad():
            sources = self._apply_model(
                self._model,
                waveform.unsqueeze(0),
                device=self._torch_device(self.device),
                split=True,
                overlap=0.25,
                progress=False,
                num_workers=0,
            )

        if isinstance(sources, (list, tuple)):
            sources = sources[0]

        if sources.dim() == 4 and sources.shape[0] == 1:
            sources = sources[0]
        elif sources.dim() == 3 and sources.shape[0] == len(self._source_order):
            pass
        elif sources.dim() == 3 and sources.shape[1] == len(self._source_order):
            sources = sources.permute(1, 0, 2)
        else:
            raise RuntimeError(f"Unexpected Demucs output shape: {tuple(sources.shape)}")

        sources = sources.to("cpu")

        stem_paths: Dict[str, Path] = {}
        for canonical_stem in CANONICAL_STEMS:
            source_idx = self._source_index(canonical_stem)
            stem_waveform = sources[source_idx]
            stem_path = output_dir / f"{input_path.stem}.{canonical_stem}.wav"
            if stem_path.exists() and not overwrite:
                stem_paths[canonical_stem] = stem_path
                continue
            save_audio_tensor_as_wav(
                stem_waveform,
                int(getattr(self._model, "samplerate", self.output_sample_rate)),
                stem_path,
            )
            stem_paths[canonical_stem] = stem_path

        return SeparationResult(
            input_path=input_path,
            standardized_path=standardized.output_path,
            output_dir=output_dir,
            stem_paths=stem_paths,
            sample_rate=int(getattr(self._model, "samplerate", self.output_sample_rate)),
            model_name=self.model_name,
            device=self.device,
        )


def separate_stems(
    input_path: str | Path,
    output_dir: str | Path,
    model_name: str = DEFAULT_DEMUCS_MODEL,
    device: str | None = None,
) -> SeparationResult:
    """Convenience wrapper for the default Demucs separator."""
    return DemucsSeparator(model_name=model_name, device=device).separate_stems(
        input_path=input_path,
        output_dir=output_dir,
    )
