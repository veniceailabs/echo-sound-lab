from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict

import numpy as np

from engine.analyzer import TrackAnalyzer
from engine.dsp_processor import ActionAuthority


def _vectorize_features(metrics: Dict[str, Any]) -> np.ndarray:
    mfcc_mean = np.asarray(metrics.get("mfcc_mean", []), dtype=np.float32)
    mfcc_var = np.asarray(metrics.get("mfcc_variance", []), dtype=np.float32)
    return np.array(
        [
            float(metrics.get("spectral_centroid_hz", 0.0)),
            float(metrics.get("spectral_rolloff_hz", 0.0)),
            float(metrics.get("rms_mean", 0.0)),
            float(metrics.get("crest_factor_db", 0.0)),
            float(metrics.get("stereo_width", 0.0)),
            float(metrics.get("transient_density", 0.0)),
            float(metrics.get("integrated_lufs", 0.0)),
            float(metrics.get("true_peak_db", 0.0)),
            float(np.mean(mfcc_mean)) if mfcc_mean.size else 0.0,
            float(np.mean(mfcc_var)) if mfcc_var.size else 0.0,
        ],
        dtype=np.float32,
    )


def _safe_cosine_similarity(left: np.ndarray, right: np.ndarray) -> float:
    denom = float(np.linalg.norm(left) * np.linalg.norm(right))
    if denom <= 1e-12:
        return 0.0
    return float(np.dot(left, right) / denom)


@dataclass(frozen=True)
class Scorecard:
    reference_path: str
    candidate_path: str
    reference_metrics: Dict[str, Any]
    candidate_metrics: Dict[str, Any]
    lufs_delta: float
    true_peak_delta: float
    crest_factor_delta: float
    spectral_centroid_delta_hz: float
    spectral_rolloff_delta_hz: float
    stereo_width_delta: float
    spectral_match_percent: float
    dynamic_match_percent: float
    overall_match_score: float
    target_profile: Dict[str, Any]

    def to_dict(self) -> Dict[str, Any]:
        return {
            "reference_path": self.reference_path,
            "candidate_path": self.candidate_path,
            "reference_metrics": self.reference_metrics,
            "candidate_metrics": self.candidate_metrics,
            "lufs_delta": self.lufs_delta,
            "true_peak_delta": self.true_peak_delta,
            "crest_factor_delta": self.crest_factor_delta,
            "spectral_centroid_delta_hz": self.spectral_centroid_delta_hz,
            "spectral_rolloff_delta_hz": self.spectral_rolloff_delta_hz,
            "stereo_width_delta": self.stereo_width_delta,
            "spectral_match_percent": self.spectral_match_percent,
            "dynamic_match_percent": self.dynamic_match_percent,
            "overall_match_score": self.overall_match_score,
            "target_profile": self.target_profile,
        }


class MixEvaluator:
    def __init__(self, reference_path: str | Path, candidate_path: str | Path, target_profile: Dict[str, Any] | None = None) -> None:
        self.reference_path = Path(reference_path)
        self.candidate_path = Path(candidate_path)
        self.target_profile = dict(target_profile or {})
        self.analyzer = TrackAnalyzer()

    def evaluate(self) -> Dict[str, Any]:
        reference_metrics = self.analyzer.extract_features(self.reference_path)
        candidate_metrics = self.analyzer.extract_features(self.candidate_path)

        ref_vec = _vectorize_features(reference_metrics)
        cand_vec = _vectorize_features(candidate_metrics)
        spectral_similarity = (_safe_cosine_similarity(ref_vec, cand_vec) + 1.0) * 50.0
        spectral_match_percent = float(np.clip(spectral_similarity, 0.0, 100.0))

        lufs_delta = float(candidate_metrics["integrated_lufs"] - reference_metrics["integrated_lufs"])
        true_peak_delta = float(candidate_metrics["true_peak_db"] - reference_metrics["true_peak_db"])
        crest_factor_delta = float(candidate_metrics["crest_factor_db"] - reference_metrics["crest_factor_db"])
        spectral_centroid_delta_hz = float(candidate_metrics["spectral_centroid_hz"] - reference_metrics["spectral_centroid_hz"])
        spectral_rolloff_delta_hz = float(candidate_metrics["spectral_rolloff_hz"] - reference_metrics["spectral_rolloff_hz"])
        stereo_width_delta = float(candidate_metrics["stereo_width"] - reference_metrics["stereo_width"])

        dynamic_penalty = min(
            100.0,
            abs(lufs_delta) * 10.0 + abs(true_peak_delta) * 18.0 + abs(crest_factor_delta) * 4.0,
        )
        dynamic_match_percent = float(np.clip(100.0 - dynamic_penalty, 0.0, 100.0))

        overall_match_score = float(
            round(
                (spectral_match_percent * 0.54)
                + (dynamic_match_percent * 0.46),
                2,
            )
        )

        scorecard = Scorecard(
            reference_path=str(self.reference_path),
            candidate_path=str(self.candidate_path),
            reference_metrics=reference_metrics,
            candidate_metrics=candidate_metrics,
            lufs_delta=lufs_delta,
            true_peak_delta=true_peak_delta,
            crest_factor_delta=crest_factor_delta,
            spectral_centroid_delta_hz=spectral_centroid_delta_hz,
            spectral_rolloff_delta_hz=spectral_rolloff_delta_hz,
            stereo_width_delta=stereo_width_delta,
            spectral_match_percent=spectral_match_percent,
            dynamic_match_percent=dynamic_match_percent,
            overall_match_score=overall_match_score,
            target_profile=self.target_profile,
        )
        return scorecard.to_dict()


class DspOptimizer:
    def __init__(self) -> None:
        self.max_pass_shelf_db = 3.0
        self.max_cut_shelf_db = -4.0

    @staticmethod
    def _clamp(value: float, lower: float, upper: float) -> float:
        return float(np.clip(value, lower, upper))

    def calculate_parameter_deltas(self, scorecard: Dict[str, Any]) -> Dict[str, float]:
        reference = scorecard.get("reference_metrics", {})
        candidate = scorecard.get("candidate_metrics", {})

        centroid_delta = float(scorecard.get("spectral_centroid_delta_hz", 0.0))
        rolloff_delta = float(scorecard.get("spectral_rolloff_delta_hz", 0.0))
        lufs_delta = float(scorecard.get("lufs_delta", 0.0))
        true_peak_delta = float(scorecard.get("true_peak_delta", 0.0))
        crest_factor_delta = float(scorecard.get("crest_factor_delta", 0.0))

        high_shelf_adjustment_db = self._clamp(-centroid_delta / 3800.0, self.max_cut_shelf_db, self.max_pass_shelf_db)
        low_end_boost_adjustment_db = self._clamp((rolloff_delta / 6000.0), -1.5, 1.5)

        compressor_threshold_adjustment_db = 0.0
        compressor_ratio_adjustment = 0.0
        if crest_factor_delta > 0.25:
            compressor_threshold_adjustment_db = -0.5
            compressor_ratio_adjustment = 0.35
        elif crest_factor_delta < -0.15:
            compressor_threshold_adjustment_db = 0.25
            compressor_ratio_adjustment = -0.2

        makeup_gain_adjustment_db = self._clamp(-lufs_delta * 0.85, -3.0, 3.0)
        limiter_threshold_adjustment_db = 0.0
        target_true_peak = float(reference.get("true_peak_db", -0.3))
        if true_peak_delta > 0.0 or float(candidate.get("true_peak_db", -999.0)) > target_true_peak:
            limiter_threshold_adjustment_db = -0.25
        elif true_peak_delta < -0.3:
            limiter_threshold_adjustment_db = 0.1

        target_lufs_adjustment_db = self._clamp(-lufs_delta * 0.35, -1.0, 1.0)

        return ActionAuthority.enforce_bounds(
            {
                "high_shelf_db": high_shelf_adjustment_db,
                "low_end_boost_db": low_end_boost_adjustment_db,
                "compressor_threshold_db": compressor_threshold_adjustment_db,
                "compressor_ratio": 1.0 + compressor_ratio_adjustment,
                "makeup_gain_db": makeup_gain_adjustment_db,
                "limiter_threshold": limiter_threshold_adjustment_db,
                "target_lufs": target_lufs_adjustment_db,
            }
        )
