from __future__ import annotations

import argparse
import json
import pprint
import re
import shutil
import sys
from pathlib import Path
from typing import Any, Dict, List

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from engine.dsp_processor import ActionAuthority, PedalboardProcessor
from engine.evaluator import DspOptimizer, MixEvaluator
from engine.profiles import get_profile


FIXTURE_DIR = Path("/Users/DRA/apps/echo-sound-lab-core/tests/fixtures/benchmarks/ocean_eyes")
MASTER_PATH = FIXTURE_DIR / "golden_master.wav"
OUTPUT_DIR = FIXTURE_DIR / "benchmark_outputs"
PROFILES_PATH = Path("/Users/DRA/apps/echo-sound-lab-core/engine/profiles.py")
BASE_PROFILE_NAME = "finneas_bedroom_pop"
OPTIMIZED_PROFILE_NAME = "finneas_bedroom_pop_v2_optimized"
MATCH_THRESHOLD = 95.0
MAX_PASSES = 5


def _require_inputs() -> None:
    if not MASTER_PATH.exists():
        raise FileNotFoundError(f"Missing golden master: {MASTER_PATH}")
    if not FIXTURE_DIR.exists():
        raise FileNotFoundError(f"Missing fixture directory: {FIXTURE_DIR}")


def _color(text: str, code: str) -> str:
    return f"\033[{code}m{text}\033[0m"


def _format_score(scorecard: Dict[str, Any]) -> str:
    return (
        f"{_color('LUFS Delta:', '33')} {scorecard['lufs_delta']:.2f} | "
        f"{_color('True Peak Delta:', '33')} {scorecard['true_peak_delta']:.2f} | "
        f"{_color('Spectral Match %:', '36')} {scorecard['spectral_match_percent']:.2f} | "
        f"{_color('Overall Match Score:', '32')} {scorecard['overall_match_score']:.2f}"
    )


def _render_candidate(profile_targets: Dict[str, Any], pass_index: int) -> Path:
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    render_path = OUTPUT_DIR / f"{BASE_PROFILE_NAME}_pass_{pass_index}.wav"
    if render_path.exists():
        render_path.unlink()

    processor = PedalboardProcessor()
    render_result = processor.apply_mastering_chain(
        MASTER_PATH,
        profile_targets,
        render_path,
        override_bounds=False,
    )
    return Path(render_result["output_path"])


def _render_passthrough(pass_index: int) -> Path:
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    render_path = OUTPUT_DIR / f"{BASE_PROFILE_NAME}_pass_{pass_index}_passthrough.wav"
    if render_path.exists():
        render_path.unlink()
    shutil.copy2(MASTER_PATH, render_path)
    return render_path


def _cleanup_render(path: Path | None) -> None:
    if path and path.exists():
        path.unlink()


def _score_once(profile_targets: Dict[str, Any], pass_index: int) -> Dict[str, Any]:
    passthrough_path = _render_passthrough(pass_index)
    try:
        evaluator = MixEvaluator(MASTER_PATH, passthrough_path, profile_targets)
        passthrough_scorecard = evaluator.evaluate()
        passthrough_scorecard["candidate_render_path"] = str(passthrough_path)
        passthrough_scorecard["render_mode"] = "passthrough"
        OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
        scorecard_path = OUTPUT_DIR / f"scorecard_pass_{pass_index}.json"
        scorecard_path.write_text(json.dumps(passthrough_scorecard, indent=2), encoding="utf-8")

        if passthrough_scorecard["overall_match_score"] >= MATCH_THRESHOLD:
            return passthrough_scorecard

        render_path = _render_candidate(profile_targets, pass_index)
        try:
            evaluator = MixEvaluator(MASTER_PATH, render_path, profile_targets)
            scorecard = evaluator.evaluate()
            scorecard["candidate_render_path"] = str(render_path)
            scorecard["render_mode"] = "processed"
            scorecard_path.write_text(json.dumps(scorecard, indent=2), encoding="utf-8")
            return scorecard
        finally:
            _cleanup_render(render_path)
    finally:
        _cleanup_render(passthrough_path)


def _upsert_optimized_profile(profile_targets: Dict[str, Any]) -> None:
    profile_code = pprint.pformat(profile_targets, sort_dicts=False, width=100)
    text = PROFILES_PATH.read_text(encoding="utf-8")

    if f'"{OPTIMIZED_PROFILE_NAME}":' in text:
        pattern = re.compile(
            rf'^[ \t]*"{re.escape(OPTIMIZED_PROFILE_NAME)}": \{{.*?^\s*\}},\n',
            re.MULTILINE | re.DOTALL,
        )
        replacement = f'    "{OPTIMIZED_PROFILE_NAME}": {profile_code},\n'
        updated, count = pattern.subn(replacement, text, count=1)
        if count == 1:
            PROFILES_PATH.write_text(updated, encoding="utf-8")
            return

    marker = "\n}\n\n\ndef get_profile"
    if marker not in text:
        raise RuntimeError(f"Could not locate profile dictionary terminator in {PROFILES_PATH}")

    insert_block = f'    "{OPTIMIZED_PROFILE_NAME}": {profile_code},\n'
    updated = text.replace(marker, f"\n{insert_block}}}\n\n\ndef get_profile", 1)
    PROFILES_PATH.write_text(updated, encoding="utf-8")


def _build_tuned_profile(base_profile: Dict[str, Any], deltas: Dict[str, Any]) -> Dict[str, Any]:
    tuned = dict(base_profile)
    tuned.update({k: v for k, v in deltas.items() if k != "warning_flag"})
    tuned = ActionAuthority.enforce_bounds(tuned, override_bounds=False)
    tuned["profile_name"] = BASE_PROFILE_NAME
    return tuned


def _print_pass_table(pass_scores: List[float]) -> None:
    print("\nPass progression:")
    for index, score in enumerate(pass_scores, start=1):
        print(f"  Pass {index}: {score:.2f}%")
    if pass_scores:
        joined = " -> ".join(f"Pass {idx + 1}: {score:.2f}%" for idx, score in enumerate(pass_scores))
        print(joined)


def main() -> int:
    parser = argparse.ArgumentParser(description="Ocean Eyes benchmark and tuning runner")
    parser.add_argument("--tune", action="store_true", help="Run iterative DSP tuning up to the pass cap.")
    args = parser.parse_args()

    _require_inputs()

    base_profile = get_profile(BASE_PROFILE_NAME)
    if not base_profile:
        print(f"Missing profile: {BASE_PROFILE_NAME}")
        return 2

    pass_scores: List[float] = []
    profile_targets = ActionAuthority.enforce_bounds(base_profile, override_bounds=False)
    last_scorecard: Dict[str, Any] | None = None

    for pass_index in range(1, MAX_PASSES + 1):
        scorecard = _score_once(profile_targets, pass_index)
        last_scorecard = scorecard
        pass_scores.append(float(scorecard["overall_match_score"]))
        print(_format_score(scorecard))

        if not args.tune or scorecard["overall_match_score"] >= MATCH_THRESHOLD:
            break

        optimizer = DspOptimizer()
        deltas = optimizer.calculate_parameter_deltas(scorecard)
        profile_targets = _build_tuned_profile(profile_targets, deltas)

    if args.tune and last_scorecard and last_scorecard["overall_match_score"] >= MATCH_THRESHOLD:
        _upsert_optimized_profile(profile_targets)
        print(f"\nPersisted optimized profile to {PROFILES_PATH} as {OPTIMIZED_PROFILE_NAME}")

    _print_pass_table(pass_scores)

    report = {
        "fixture_root": str(FIXTURE_DIR),
        "master": str(MASTER_PATH),
        "profile_name": BASE_PROFILE_NAME,
        "optimized_profile_name": OPTIMIZED_PROFILE_NAME if args.tune and last_scorecard and last_scorecard["overall_match_score"] >= MATCH_THRESHOLD else None,
        "passes": pass_scores,
        "final_scorecard": last_scorecard,
    }
    report_path = OUTPUT_DIR / "scorecard.json"
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    report_path.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(f"\nSaved scorecard to: {report_path}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
