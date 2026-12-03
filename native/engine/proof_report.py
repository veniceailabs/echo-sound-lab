from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any, Dict, List


def _num(value: Any, fallback: float = 0.0) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return fallback


@dataclass(frozen=True)
class ProofReport:
    score_before: float
    score_after: float
    improvement_points: float
    loudness_delta_lu: float
    true_peak_delta_db: float
    dynamic_range_delta: float
    vocal_clarity_score: float
    translation_score: float
    warnings: List[str]
    summary: str

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


class ProofReportBuilder:
    def build(self, before_metrics: Dict[str, Any], after_metrics: Dict[str, Any]) -> Dict[str, Any]:
        before_lufs = _num(before_metrics.get("integrated_lufs") or before_metrics.get("lufs", {}).get("integrated"), -18.0)
        after_lufs = _num(after_metrics.get("integrated_lufs") or after_metrics.get("lufs", {}).get("integrated"), before_lufs)
        before_peak = _num(before_metrics.get("true_peak_db") or before_metrics.get("truePeak"), -1.0)
        after_peak = _num(after_metrics.get("true_peak_db") or after_metrics.get("truePeak"), before_peak)
        before_dr = _num(before_metrics.get("dynamic_range") or before_metrics.get("crestFactor"), 8.0)
        after_dr = _num(after_metrics.get("dynamic_range") or after_metrics.get("crestFactor"), before_dr)

        loudness_score = max(0.0, 100.0 - abs(-14.0 - after_lufs) * 5.0)
        peak_score = 100.0 if after_peak <= -0.3 else max(0.0, 100.0 - (after_peak + 0.3) * 100.0)
        dynamics_score = max(0.0, min(100.0, 75.0 + min(after_dr, 14.0) * 1.8))
        vocal_score = _num(after_metrics.get("vocal_clarity_score"), 82.0)
        translation_score = round((loudness_score * 0.3) + (peak_score * 0.25) + (dynamics_score * 0.2) + (vocal_score * 0.25), 1)

        before_score = _num(before_metrics.get("overall_score") or before_metrics.get("match_score"), 72.0)
        after_score = _num(after_metrics.get("overall_score") or after_metrics.get("match_score"), translation_score)
        warnings: List[str] = []
        if after_peak > -0.3:
            warnings.append("True peak exceeds conservative delivery ceiling.")
        if after_lufs > -6.0:
            warnings.append("Integrated loudness is beyond conservative safe bounds.")
        if after_dr < 4.0:
            warnings.append("Dynamic range is very low; master may feel over-compressed.")

        report = ProofReport(
            score_before=round(before_score, 1),
            score_after=round(after_score, 1),
            improvement_points=round(after_score - before_score, 1),
            loudness_delta_lu=round(after_lufs - before_lufs, 2),
            true_peak_delta_db=round(after_peak - before_peak, 2),
            dynamic_range_delta=round(after_dr - before_dr, 2),
            vocal_clarity_score=round(vocal_score, 1),
            translation_score=translation_score,
            warnings=warnings,
            summary=(
                f"ESL moved the track from {before_score:.1f} to {after_score:.1f}. "
                f"Loudness changed by {after_lufs - before_lufs:.2f} LU with a translation confidence of {translation_score:.1f}%."
            ),
        )
        return report.to_dict()
