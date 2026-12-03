from __future__ import annotations

from pathlib import Path
from typing import Any, Dict

from engine.analyzer import TrackAnalyzer
from engine.dsp_processor import PedalboardProcessor


class ValidationError(RuntimeError):
    """Raised when validation cannot be completed."""


def validate_and_correct(rendered_audio_path: str | Path, target_profile: Dict[str, Any]) -> Path:
    """
    Validate the mastered output and perform one additional constrained pass
    when the loudness delta exceeds the acceptable band.
    """
    analyzer = TrackAnalyzer()
    processor = PedalboardProcessor()
    rendered_path = Path(rendered_audio_path)
    if not rendered_path.exists():
        raise FileNotFoundError(f"Rendered audio not found: {rendered_path}")

    target_lufs = float(target_profile.get("target_lufs", -14.0))
    measured = analyzer.measure_loudness(rendered_path)
    measured_lufs = float(measured["integrated_lufs"])

    if abs(measured_lufs - target_lufs) <= 0.5:
        return rendered_path

    correction_delta = target_lufs - measured_lufs
    corrected_profile = dict(target_profile)
    corrected_profile["makeup_gain_db"] = float(corrected_profile.get("makeup_gain_db", 0.0)) + correction_delta
    corrected_profile["target_lufs"] = target_lufs
    corrected_profile["max_true_peak"] = float(corrected_profile.get("max_true_peak", -0.3))
    corrected_profile["validation_delta_lufs"] = correction_delta

    corrected_path = rendered_path.with_name(f"{rendered_path.stem}.validated.wav")
    render_result = processor.apply_mastering_chain(rendered_path, corrected_profile, corrected_path)
    final_path = render_result["output_path"] if isinstance(render_result, dict) else render_result
    return Path(final_path)
