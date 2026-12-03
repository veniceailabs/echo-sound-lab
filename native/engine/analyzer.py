from __future__ import annotations

import math
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, Iterable, List

import librosa
import numpy as np
import pyloudnorm as pyln
import torch
import torchaudio

from utils.audio_io import DEFAULT_SAMPLE_RATE, ensure_standardized_audio, load_audio_tensor


MFCC_COUNT = 13
EPSILON = 1e-9


@dataclass(frozen=True)
class LoudnessMetrics:
    integrated_lufs: float
    true_peak_db: float
    sample_peak_db: float
    loudness_range_lu: float
    sample_rate: int
    channels: int


class TrackAnalyzer:
    """
    Feature extraction and loudness analysis for the local audio core.

    The implementation is intentionally deterministic: input audio is
    standardized before analysis and every reported value is derived from the
    current file contents only.
    """

    def __init__(self, analysis_sample_rate: int = DEFAULT_SAMPLE_RATE) -> None:
        self.analysis_sample_rate = analysis_sample_rate

    def _standardized_path(self, audio_path: str | Path) -> Path:
        standardized = ensure_standardized_audio(
            audio_path,
            output_dir=Path(tempfile.gettempdir()) / "echo-sound-lab-core" / "analysis",
            sample_rate=self.analysis_sample_rate,
            channels=2,
        )
        return standardized.output_path

    def _load_waveform(self, audio_path: str | Path) -> tuple[np.ndarray, int]:
        standardized_path = self._standardized_path(audio_path)
        waveform, sample_rate = load_audio_tensor(standardized_path)
        waveform_np = waveform.detach().cpu().numpy().astype(np.float32, copy=False)
        return waveform_np, int(sample_rate)

    @staticmethod
    def _as_audio_matrix(waveform: np.ndarray) -> np.ndarray:
        if waveform.ndim == 1:
            return waveform.reshape(-1, 1)
        if waveform.shape[0] <= 8 and waveform.shape[1] > waveform.shape[0]:
            return waveform.T
        return waveform

    @staticmethod
    def _mono(waveform: np.ndarray) -> np.ndarray:
        matrix = TrackAnalyzer._as_audio_matrix(waveform)
        if matrix.ndim == 1:
            return matrix
        return np.mean(matrix, axis=1)

    @staticmethod
    def _safe_rms(signal: np.ndarray) -> float:
        if signal.size == 0:
            return 0.0
        return float(np.sqrt(np.mean(np.square(signal, dtype=np.float64))))

    @staticmethod
    def _safe_db(value: float) -> float:
        if value <= 0.0:
            return float("-inf")
        return float(20.0 * np.log10(max(value, EPSILON)))

    @staticmethod
    def _stereo_width(waveform: np.ndarray) -> float:
        matrix = TrackAnalyzer._as_audio_matrix(waveform)
        if matrix.ndim != 2 or matrix.shape[1] < 2:
            return 0.0

        left = matrix[:, 0]
        right = matrix[:, 1]
        mid = 0.5 * (left + right)
        side = 0.5 * (left - right)
        mid_rms = TrackAnalyzer._safe_rms(mid)
        side_rms = TrackAnalyzer._safe_rms(side)
        return float(side_rms / max(mid_rms, EPSILON))

    @staticmethod
    def _transient_density(mono_audio: np.ndarray, sample_rate: int) -> float:
        if mono_audio.size == 0:
            return 0.0
        onset_frames = librosa.onset.onset_detect(
            y=mono_audio,
            sr=sample_rate,
            backtrack=False,
            units="frames",
        )
        duration_seconds = max(len(mono_audio) / float(sample_rate), EPSILON)
        return float(len(onset_frames) / duration_seconds)

    @staticmethod
    def _true_peak_db(waveform: np.ndarray, sample_rate: int) -> float:
        meter = pyln.Meter(sample_rate)
        audio_matrix = TrackAnalyzer._as_audio_matrix(waveform)

        true_peak_callable = getattr(meter, "true_peak", None)
        if callable(true_peak_callable):
            try:
                true_peak_value = true_peak_callable(audio_matrix)
                if isinstance(true_peak_value, np.ndarray):
                    return float(np.max(true_peak_value))
                return float(true_peak_value)
            except Exception:
                pass

        tensor = torch.from_numpy(audio_matrix.T.copy())
        oversampled = torchaudio.functional.resample(
            tensor,
            sample_rate,
            sample_rate * 4,
        )
        peak = float(torch.max(torch.abs(oversampled)).item())
        return float("-inf") if peak <= EPSILON else float(20.0 * np.log10(peak))

    @staticmethod
    def _sample_peak_db(waveform: np.ndarray) -> float:
        peak = float(np.max(np.abs(waveform))) if waveform.size else 0.0
        return float("-inf") if peak <= EPSILON else float(20.0 * np.log10(peak))

    def measure_loudness(self, audio_path: str | Path) -> Dict[str, float]:
        waveform, sample_rate = self._load_waveform(audio_path)
        audio_matrix = self._as_audio_matrix(waveform)
        meter = pyln.Meter(sample_rate)

        integrated_lufs = float(meter.integrated_loudness(audio_matrix))
        true_peak_db = self._true_peak_db(audio_matrix, sample_rate)
        sample_peak_db = self._sample_peak_db(audio_matrix)
        loudness_range_callable = getattr(meter, "loudness_range", None)
        if callable(loudness_range_callable):
            try:
                loudness_range_lu = float(loudness_range_callable(audio_matrix))
            except Exception:
                loudness_range_lu = 0.0
        else:
            loudness_range_lu = 0.0

        return {
            "integrated_lufs": integrated_lufs,
            "true_peak_db": true_peak_db,
            "sample_peak_db": sample_peak_db,
            "loudness_range_lu": loudness_range_lu,
            "sample_rate": float(sample_rate),
            "channels": float(audio_matrix.shape[1] if audio_matrix.ndim == 2 else 1),
        }

    def extract_features(self, audio_path: str | Path) -> Dict[str, Any]:
        waveform, sample_rate = self._load_waveform(audio_path)
        mono = self._mono(waveform)
        matrix = self._as_audio_matrix(waveform)

        if mono.size == 0:
            raise ValueError(f"Audio file has no samples: {audio_path}")

        spectral_centroid = librosa.feature.spectral_centroid(y=mono, sr=sample_rate)
        spectral_rolloff = librosa.feature.spectral_rolloff(y=mono, sr=sample_rate)
        rms = librosa.feature.rms(y=mono)
        mfcc = librosa.feature.mfcc(y=mono, sr=sample_rate, n_mfcc=MFCC_COUNT)
        transient_density = self._transient_density(mono, sample_rate)
        integrated = self.measure_loudness(audio_path)

        peak_amplitude = float(np.max(np.abs(matrix))) if matrix.size else 0.0
        crest_factor_db = self._safe_db(peak_amplitude / max(float(rms.mean()), EPSILON))

        features: Dict[str, Any] = {
            "audio_path": str(Path(audio_path)),
            "sample_rate": int(sample_rate),
            "channels": int(matrix.shape[1] if matrix.ndim == 2 else 1),
            "duration_seconds": float(len(mono) / max(sample_rate, 1)),
            "spectral_centroid_hz": float(np.mean(spectral_centroid)),
            "spectral_rolloff_hz": float(np.mean(spectral_rolloff)),
            "rms_mean": float(np.mean(rms)),
            "rms_variance": float(np.var(rms)),
            "crest_factor_db": float(crest_factor_db),
            "stereo_width": float(self._stereo_width(matrix)),
            "transient_density": float(transient_density),
            "integrated_lufs": float(integrated["integrated_lufs"]),
            "true_peak_db": float(integrated["true_peak_db"]),
            "mfcc_mean": [float(v) for v in np.mean(mfcc, axis=1)],
            "mfcc_variance": [float(v) for v in np.var(mfcc, axis=1)],
        }
        return features

    def analyze_stems(self, stem_dir: str | Path) -> Dict[str, Any]:
        """
        Measure vocal forwardness from separated stems.

        The metric compares the vocals stem RMS against the combined instrumental
        bed (drums + bass + other). If any expected stem is missing, the method
        raises a FileNotFoundError instead of silently guessing.
        """
        stem_path = Path(stem_dir)
        if not stem_path.exists():
            raise FileNotFoundError(f"Stem directory not found: {stem_path}")

        def find_stem(name: str) -> Path:
            candidates = sorted(
                [
                    *stem_path.glob(f"*{name}*.wav"),
                    *stem_path.glob(f"*{name}*.flac"),
                    *stem_path.glob(f"*{name}*.mp3"),
                ]
            )
            if not candidates:
                raise FileNotFoundError(f"Missing required stem: {name} in {stem_path}")
            return candidates[0]

        stem_files = {
            "vocals": find_stem("vocals"),
            "drums": find_stem("drums"),
            "bass": find_stem("bass"),
            "other": find_stem("other"),
        }

        stem_waveforms: Dict[str, np.ndarray] = {}
        stem_rms: Dict[str, float] = {}
        lengths: List[int] = []
        sample_rates: List[int] = []

        for name, file_path in stem_files.items():
            waveform, sample_rate = self._load_waveform(file_path)
            matrix = self._as_audio_matrix(waveform)
            stem_waveforms[name] = matrix
            stem_rms[name] = self._safe_rms(self._mono(matrix))
            lengths.append(matrix.shape[0])
            sample_rates.append(sample_rate)

        min_length = min(lengths)
        sample_rate = sample_rates[0]
        vocals = self._mono(stem_waveforms["vocals"][:min_length])
        instrumental_components = [
            self._mono(stem_waveforms["drums"][:min_length]),
            self._mono(stem_waveforms["bass"][:min_length]),
            self._mono(stem_waveforms["other"][:min_length]),
        ]
        instrumental_mix = np.sum(instrumental_components, axis=0)

        vocals_rms = self._safe_rms(vocals)
        instrumental_rms = self._safe_rms(instrumental_mix)
        ratio = float(vocals_rms / max(instrumental_rms, EPSILON))
        forwardness_db = float(20.0 * np.log10(max(ratio, EPSILON)))

        return {
            "sample_rate": int(sample_rate),
            "vocals_rms": float(vocals_rms),
            "instrumental_rms": float(instrumental_rms),
            "vocal_forwardness_ratio": ratio,
            "vocal_forwardness_db": forwardness_db,
            "stem_rms": stem_rms,
        }
