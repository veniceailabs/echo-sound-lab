from __future__ import annotations

import hashlib
from pathlib import Path
from typing import Any, Sequence

import librosa
import numpy as np


class SessionPreflight:
    def __init__(self, *, silence_top_db: float = 60.0) -> None:
        self.silence_top_db = float(silence_top_db)

    @staticmethod
    def _load_trimmed_mono(file_path: str | Path) -> tuple[np.ndarray, int]:
        audio, sample_rate = librosa.load(str(file_path), sr=None, mono=True)
        signal = np.asarray(audio, dtype=np.float32)
        if signal.size == 0:
            return signal, int(sample_rate or 0)
        _, frame_bounds = librosa.effects.trim(signal, top_db=60.0)
        start_sample = int(frame_bounds[0])
        end_sample = int(frame_bounds[1])
        trimmed = signal[start_sample:end_sample]
        return np.asarray(trimmed, dtype=np.float32), int(sample_rate)

    @staticmethod
    def _normalized_correlation(left: np.ndarray, right: np.ndarray) -> float:
        if left.size == 0 or right.size == 0:
            return 0.0
        length = min(left.size, right.size)
        if length == 0:
            return 0.0
        left_view = np.asarray(left[:length], dtype=np.float32)
        right_view = np.asarray(right[:length], dtype=np.float32)
        left_view = left_view - float(np.mean(left_view))
        right_view = right_view - float(np.mean(right_view))
        denominator = float(np.linalg.norm(left_view) * np.linalg.norm(right_view))
        if denominator <= 1e-12:
            return 0.0
        return float(np.dot(left_view, right_view) / denominator)

    def _best_alignment_correlations(self, left: np.ndarray, right: np.ndarray) -> tuple[float, float, float]:
        if left.size == 0 or right.size == 0:
            return 0.0, 0.0, 0.0
        max_lag = min(4096, max(1, int(min(left.size, right.size) * 0.1)))
        zero_lag = self._normalized_correlation(left, right)
        best_positive = zero_lag
        best_negative = zero_lag
        for lag in range(1, max_lag + 1):
            forward = self._normalized_correlation(left[lag:], right[:-lag])
            backward = self._normalized_correlation(left[:-lag], right[lag:])
            best_positive = max(best_positive, forward, backward)
            best_negative = min(best_negative, forward, backward)
            if best_positive >= 0.999 and best_negative <= -0.999:
                break
        return float(zero_lag), float(best_positive), float(best_negative)

    @staticmethod
    def sha256_file(file_path: str | Path) -> str:
        path = Path(file_path)
        digest = hashlib.sha256()
        with path.open("rb") as handle:
            for chunk in iter(lambda: handle.read(1024 * 1024), b""):
                digest.update(chunk)
        return digest.hexdigest()

    def detect_duplicates(self, files: Sequence[str | Path]) -> dict[str, Any]:
        unique_files: list[Path] = []
        duplicates: list[dict[str, str]] = []
        correlated_duplicates: list[dict[str, Any]] = []
        polarity_warnings: list[dict[str, Any]] = []
        warnings: list[str] = []
        hash_to_path: dict[str, Path] = {}

        for file_path in files:
            path = Path(file_path)
            fingerprint = self.sha256_file(path)
            existing = hash_to_path.get(fingerprint)
            if existing is not None:
                duplicates.append(
                    {
                        "original": str(existing),
                        "duplicate": str(path),
                        "file_hash": fingerprint,
                    }
                )
                warnings.append(
                    f"Skipped duplicate upload {path.name}; identical content already ingested from {existing.name}."
                )
                continue
            hash_to_path[fingerprint] = path
            unique_files.append(path)

        trimmed_cache: dict[str, tuple[np.ndarray, int]] = {}
        for index, left_path in enumerate(unique_files):
            left_key = str(left_path)
            left_audio, left_rate = trimmed_cache.setdefault(left_key, self._load_trimmed_mono(left_path))
            if left_audio.size == 0 or left_rate <= 0:
                continue
            for right_path in unique_files[index + 1 :]:
                right_key = str(right_path)
                right_audio, right_rate = trimmed_cache.setdefault(right_key, self._load_trimmed_mono(right_path))
                if right_audio.size == 0 or right_rate <= 0 or left_rate != right_rate:
                    continue
                min_length = min(left_audio.size, right_audio.size)
                max_length = max(left_audio.size, right_audio.size)
                if min_length == 0:
                    continue
                if min_length / max_length < 0.95:
                    continue
                zero_lag_correlation, best_positive, best_negative = self._best_alignment_correlations(left_audio, right_audio)
                if zero_lag_correlation <= -0.95 and abs(best_negative) >= abs(best_positive) - 0.01:
                    polarity_warnings.append(
                        {
                            "primary": left_key,
                            "candidate": right_key,
                            "correlation": round(best_negative, 6),
                            "zero_lag_correlation": round(zero_lag_correlation, 6),
                            "relationship": "phase_inverted_duplicate",
                        }
                    )
                    warnings.append(
                        f"Detected a likely polarity-inverted duplicate between {left_path.name} and {right_path.name}; check phase before rendering."
                    )
                elif best_positive >= 0.995:
                    correlated_duplicates.append(
                        {
                            "original": left_key,
                            "candidate": right_key,
                            "correlation": round(best_positive, 6),
                            "zero_lag_correlation": round(zero_lag_correlation, 6),
                            "relationship": "aligned_duplicate",
                        }
                    )
                    warnings.append(
                        f"Detected highly correlated vocal content between {left_path.name} and {right_path.name}; verify this is not the same performance loaded twice."
                    )

        return {
            "unique_files": unique_files,
            "duplicates": duplicates,
            "correlated_duplicates": correlated_duplicates,
            "polarity_warnings": polarity_warnings,
            "warnings": warnings,
            "hashes": {str(path): digest for digest, path in hash_to_path.items()},
        }

    def silence_aware_trim(self, file_path: str | Path) -> dict[str, int]:
        path = Path(file_path)
        audio, sample_rate = librosa.load(str(path), sr=None, mono=True)
        audio = np.asarray(audio, dtype=np.float32)
        if audio.size == 0:
            return {"start_timestamp_ms": 0, "trim_start_ms": 0, "trim_end_ms": 0, "duration_ms": 0}

        if not np.any(np.abs(audio) > 1e-7):
            duration_ms = int(round((audio.shape[0] / float(sample_rate)) * 1000.0))
            return {
                "start_timestamp_ms": 0,
                "trim_start_ms": 0,
                "trim_end_ms": duration_ms,
                "duration_ms": duration_ms,
            }

        _, frame_bounds = librosa.effects.trim(audio, top_db=self.silence_top_db)
        trim_start_samples, trim_end_samples = int(frame_bounds[0]), int(frame_bounds[1])
        duration_ms = int(round((audio.shape[0] / float(sample_rate)) * 1000.0))
        trim_start_ms = int(round((trim_start_samples / float(sample_rate)) * 1000.0))
        trim_end_ms = int(round((trim_end_samples / float(sample_rate)) * 1000.0))
        return {
            "start_timestamp_ms": trim_start_ms,
            "trim_start_ms": trim_start_ms,
            "trim_end_ms": trim_end_ms,
            "duration_ms": duration_ms,
        }
