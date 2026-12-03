from __future__ import annotations

import argparse
import json
import shutil
import sys
import tempfile
from pathlib import Path
from typing import Any, Dict

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from engine.analyzer import TrackAnalyzer
from engine.dsp_processor import PedalboardProcessor, VocalBusProcessor
from engine.evaluator import MixEvaluator
from engine.profiles import get_profile
from engine.separator import DemucsSeparator
from utils.audio_io import load_audio_tensor


SOURCE_PATH = Path("/Users/DRA/Downloads/ocean-eyes-lyrics.wav")
MASTER_PATH = Path("/Users/DRA/apps/echo-sound-lab-core/tests/fixtures/benchmarks/ocean_eyes/golden_master.wav")
OUTPUT_DIR = Path("/Users/DRA/apps/echo-sound-lab-core/tests/fixtures/benchmarks/ocean_eyes/proof_render")
PROFILE_NAME = "finneas_bedroom_pop"


def _merge_profile(profile_name: str, overrides: Dict[str, Any] | None = None) -> Dict[str, Any]:
    profile = dict(get_profile(profile_name))
    profile["profile_name"] = profile_name
    if overrides:
        profile.update(overrides)
    return profile


def _load_stems(stem_paths: Dict[str, Path]) -> Dict[str, Any]:
    vocal, _ = load_audio_tensor(stem_paths["vocals"])
    drums, _ = load_audio_tensor(stem_paths["drums"])
    bass, _ = load_audio_tensor(stem_paths["bass"])
    other, _ = load_audio_tensor(stem_paths["other"])
    return {
        "vocal": vocal,
        "drums": drums,
        "bass": bass,
        "other": other,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Render a real Ocean Eyes stem-based proof mix/master")
    parser.add_argument("--profile", default=PROFILE_NAME)
    parser.add_argument("--source", default=str(SOURCE_PATH))
    args = parser.parse_args()

    source_path = Path(args.source)
    if not source_path.exists():
        print(f"Missing source audio: {source_path}")
        return 2
    if not MASTER_PATH.exists():
        print(f"Missing benchmark master: {MASTER_PATH}")
        return 2

    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    for artifact in OUTPUT_DIR.glob("*"):
        if artifact.is_file():
            artifact.unlink()
        elif artifact.is_dir():
            shutil.rmtree(artifact)

    analyzer = TrackAnalyzer()
    separator = DemucsSeparator()
    processor = PedalboardProcessor()
    vocal_processor = VocalBusProcessor()

    master_loudness = analyzer.measure_loudness(MASTER_PATH)
    profile = _merge_profile(
        args.profile,
        {
            "reference_lufs": float(master_loudness["integrated_lufs"]),
            "baseline_lufs": float(master_loudness["integrated_lufs"]),
            "summing_makeup_trim_db": 2.25,
        },
    )

    separation_dir = Path(tempfile.mkdtemp(prefix="esl-ocean-eyes-proof-"))
    try:
        separation = separator.separate_stems(source_path, separation_dir)
        stems = _load_stems(separation.stem_paths)

        processed_vocal = vocal_processor.process_vocal_stem(stems["vocal"], args.profile)
        render_result = processor.sum_and_master(
            processed_vocal,
            {
                "drums": stems["drums"],
                "bass": stems["bass"],
                "other": stems["other"],
            },
            profile,
            output_path=OUTPUT_DIR / "ocean_eyes_real_stem_mixmaster.wav",
            sample_rate=separation.sample_rate,
            override_bounds=True,
            clip_output=False,
            output_codec="pcm_f32le",
            max_vocal_gain_db=12.0,
        )

        final_path = Path(render_result["output_path"])
        before_metrics = analyzer.measure_loudness(source_path)
        after_metrics = analyzer.measure_loudness(final_path)
        evaluation = MixEvaluator(MASTER_PATH, final_path, profile).evaluate()

        report = {
            "source_path": str(source_path),
            "master_path": str(MASTER_PATH),
            "profile": profile,
            "master_loudness": master_loudness,
            "before_metrics": before_metrics,
            "after_metrics": after_metrics,
            "evaluation": evaluation,
            "render_result": {
                "output_path": str(final_path),
                "warning_flag": render_result.get("warning_flag", []),
                "target_vocal_to_instrumental_rms_ratio": render_result.get("target_vocal_to_instrumental_rms_ratio"),
                "current_vocal_to_instrumental_rms_ratio": render_result.get("current_vocal_to_instrumental_rms_ratio"),
                "applied_vocal_gain_db": render_result.get("applied_vocal_gain_db"),
                "summing_makeup_gain_db": render_result.get("summing_makeup_gain_db"),
                "summing_makeup_trim_db": render_result.get("summing_makeup_trim_db"),
                "final_summing_makeup_db": render_result.get("final_summing_makeup_db"),
            },
            "separation": {
                "device": separation.device,
                "sample_rate": separation.sample_rate,
                "stem_paths": {k: str(v) for k, v in separation.stem_paths.items()},
            },
        }
        (OUTPUT_DIR / "ocean_eyes_real_stem_mixmaster.json").write_text(
            json.dumps(report, indent=2),
            encoding="utf-8",
        )
        print(json.dumps(report, indent=2))
        print(
            f"LUFS Delta: {evaluation['lufs_delta']:.2f} | "
            f"True Peak Delta: {evaluation['true_peak_delta']:.2f} | "
            f"Spectral Match %: {evaluation['spectral_match_percent']:.2f} | "
            f"Overall Score: {evaluation['overall_match_score']:.2f}"
        )
        return 0
    finally:
        shutil.rmtree(separation_dir, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
