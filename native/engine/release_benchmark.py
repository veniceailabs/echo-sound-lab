from __future__ import annotations

import json
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Dict, List

from engine.evaluator import MixEvaluator
from engine.release_audit import LEDGER_PATH, _read_ledger


@dataclass(frozen=True)
class BenchmarkSessionResult:
    id: str
    status: str
    reference_path: str | None
    candidate_path: str | None
    overall_match_score: float | None = None
    lufs_delta: float | None = None
    true_peak_delta: float | None = None
    spectral_match_percent: float | None = None
    dynamic_match_percent: float | None = None
    parity_pass: bool = False
    notes: List[str] = field(default_factory=list)


def _session_candidate_reference(session: Dict[str, Any]) -> tuple[str | None, str | None]:
    if session.get("final_proof"):
        candidate = str(session.get("final_proof"))
    else:
        candidate = str(session.get("latest_candidate") or "") or None

    reference = str(session.get("reference_master") or "") or None
    if not reference:
        source_files = dict(session.get("source_files") or {})
        reference = str(source_files.get("reference_light_mix") or source_files.get("reference") or "") or None
    return candidate, reference


def build_release_benchmark_report(path: Path = LEDGER_PATH) -> Dict[str, Any]:
    ledger = _read_ledger(path)
    sessions = list(ledger.get("sessions") or [])
    results: list[BenchmarkSessionResult] = []
    evaluated = 0
    passed = 0
    skipped = 0

    for session in sessions:
        candidate_path, reference_path = _session_candidate_reference(session)
        notes: list[str] = []
        scorecard: Dict[str, Any] | None = None
        parity_pass = False

        if not candidate_path or not reference_path:
            skipped += 1
            if not candidate_path:
                notes.append("missing candidate_path")
            if not reference_path:
                notes.append("missing reference_path")
        elif not Path(candidate_path).exists():
            skipped += 1
            notes.append("candidate file missing on disk")
        elif not Path(reference_path).exists():
            skipped += 1
            notes.append("reference file missing on disk")
        else:
            try:
                evaluator = MixEvaluator(reference_path, candidate_path, session.get("dsp_targets") or {})
                scorecard = evaluator.evaluate()
                evaluated += 1
                parity_pass = (
                    abs(float(scorecard["lufs_delta"])) <= 1.5
                    and abs(float(scorecard["true_peak_delta"])) <= 1.0
                    and float(scorecard["overall_match_score"]) >= 80.0
                )
                if parity_pass:
                    passed += 1
            except Exception as exc:
                skipped += 1
                notes.append(f"analysis failed: {exc}")

        results.append(
            BenchmarkSessionResult(
                id=str(session.get("id") or ""),
                status=str(session.get("acceptance_status") or ("approved" if session.get("final_proof") else "pending")),
                reference_path=reference_path,
                candidate_path=candidate_path,
                overall_match_score=float(scorecard["overall_match_score"]) if scorecard else None,
                lufs_delta=float(scorecard["lufs_delta"]) if scorecard else None,
                true_peak_delta=float(scorecard["true_peak_delta"]) if scorecard else None,
                spectral_match_percent=float(scorecard["spectral_match_percent"]) if scorecard else None,
                dynamic_match_percent=float(scorecard["dynamic_match_percent"]) if scorecard else None,
                parity_pass=parity_pass,
                notes=notes,
            )
        )

    average_score = None
    scored_results = [item.overall_match_score for item in results if item.overall_match_score is not None]
    if scored_results:
        average_score = sum(scored_results) / len(scored_results)

    return {
        "status": "ok",
        "ledger_path": str(path),
        "session_counts": {
            "total": len(sessions),
            "evaluated": evaluated,
            "passed": passed,
            "skipped": skipped,
        },
        "average_match_score": average_score,
        "results": [asdict(item) for item in results],
        "generated_from": "real-session-ledger",
    }
