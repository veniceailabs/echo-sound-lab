from __future__ import annotations

from pathlib import Path
from typing import Any, Dict, List

PLAN_DOCUMENT_PATH = Path("/Users/DRA/apps/echo-sound-lab-core/docs/ESL_MARKET_READINESS_PLAN.md")

_WEAKNESSES: List[Dict[str, Any]] = [
    {
        "id": "W-01",
        "severity": "P0",
        "title": "Sonic quality is not yet proven",
        "summary": "Proof renders do not consistently outperform a human reference.",
    },
    {
        "id": "W-02",
        "severity": "P0",
        "title": "Lead and supporting vocals are not independently controlled",
        "summary": "Vocal role routing can collapse into shared paths and produce doubled or buried vocals.",
    },
    {
        "id": "W-03",
        "severity": "P0",
        "title": "Vocal riding is too global",
        "summary": "A single RMS target does not hold a rap vocal in the pocket across a full song.",
    },
    {
        "id": "W-04",
        "severity": "P0",
        "title": "Ambience is not a verified send system",
        "summary": "Depth still depends too much on inserts and fixed delays.",
    },
    {
        "id": "W-05",
        "severity": "P0",
        "title": "Exposed DSP controls are not fully contract-proven",
        "summary": "Named controls can exist before their audible effect is verified.",
    },
    {
        "id": "W-06",
        "severity": "P0",
        "title": "Mastering is still being asked to rescue mix defects",
        "summary": "Mastering can be reached before arrangement and vocal pocket are settled.",
    },
    {
        "id": "W-07",
        "severity": "P0",
        "title": "Reference matching is too metric-driven",
        "summary": "Similarity scores can coexist with poor human ratings.",
    },
    {
        "id": "W-08",
        "severity": "P0",
        "title": "MixVault learning can absorb weak examples",
        "summary": "The learning store needs stricter quarantine and promotion rules.",
    },
    {
        "id": "W-09",
        "severity": "P0",
        "title": "Session ingestion and alignment are still fragile",
        "summary": "The system must preserve the intended arrangement exactly.",
    },
    {
        "id": "W-10",
        "severity": "P0",
        "title": "Backend test coverage is still too shallow",
        "summary": "The core needs stronger Python and golden-audio coverage.",
    },
    {
        "id": "W-11",
        "severity": "P1",
        "title": "Frontend breadth exceeds verified depth",
        "summary": "Too many surfaces can look complete before they are fully wired.",
    },
    {
        "id": "W-12",
        "severity": "P0",
        "title": "Preview and export can diverge",
        "summary": "Web audio and offline rendering are separate systems.",
    },
    {
        "id": "W-13",
        "severity": "P0",
        "title": "Production infrastructure is not fully proven",
        "summary": "Readiness claims must match the real deployment surface.",
    },
    {
        "id": "W-14",
        "severity": "P0",
        "title": "Security and privacy require production verification",
        "summary": "Path validation, tenant isolation, and deletion behavior need hard proof.",
    },
    {
        "id": "W-15",
        "severity": "P0",
        "title": "Legal, rights, and consent rules are not yet enforced enough",
        "summary": "Reference ingestion and learning need explicit consent boundaries.",
    },
    {
        "id": "W-16",
        "severity": "P1",
        "title": "Commercial workflow and support are unproven",
        "summary": "Billing, revisions, packaging, and fulfillment are not yet proven as a full journey.",
    },
]

_PHASES: List[Dict[str, Any]] = [
    {"id": 0, "name": "Truth reset", "exit_gate": "No readiness claim contradicts the gate dashboard."},
    {"id": 1, "name": "Deterministic source and session integrity", "exit_gate": "Benchmark sessions reproduce without missing or shifted audio."},
    {"id": 2, "name": "Rebuild the vocal engine", "exit_gate": "Vocal benchmark passes intelligibility and level-consistency tests."},
    {"id": 3, "name": "Rebuild mix-bus intelligence", "exit_gate": "No clipping, pumping, or phase instability across the benchmark matrix."},
    {"id": 4, "name": "Rebuild mastering as a separate approval stage", "exit_gate": "Masters translate and win blind preference tests."},
    {"id": 5, "name": "Reference intelligence and confidence", "exit_gate": "High ESL scores predict human preference on held-out songs."},
    {"id": 6, "name": "MixVault learning safety", "exit_gate": "Every recommendation can identify and roll back its supporting examples."},
    {"id": 7, "name": "One real frontend workflow", "exit_gate": "New beta users complete the workflow without developer help."},
    {"id": 8, "name": "Backend production hardening", "exit_gate": "Load and disaster-recovery tests pass without lost jobs."},
    {"id": 9, "name": "Security, privacy, legal, and billing", "exit_gate": "Security review passes and policies match behavior."},
    {"id": 10, "name": "Closed beta and market validation", "exit_gate": "At least 30 completed songs and 80% successful delivery."},
    {"id": 11, "name": "Controlled commercial launch", "exit_gate": "Four consecutive weeks meet quality, reliability, and support targets."},
]


def get_market_readiness_plan() -> Dict[str, Any]:
    p0_count = sum(1 for item in _WEAKNESSES if item["severity"] == "P0")
    p1_count = sum(1 for item in _WEAKNESSES if item["severity"] == "P1")
    return {
        "status": "pre_market",
        "owner": "Andra / itsjustdra",
        "system": "Echo Sound Lab core backend",
        "plan_document_path": str(PLAN_DOCUMENT_PATH),
        "release_promise": [
            "Technically safe stereo mastering",
            "Constrained multitrack mixing for organized sessions",
            "Reference-assisted workflow with honest A/B comparison",
            "Human-review-backed service when confidence is low",
        ],
        "weaknesses": _WEAKNESSES,
        "weakness_counts": {
            "total": len(_WEAKNESSES),
            "p0": p0_count,
            "p1": p1_count,
        },
        "launch_scope": {
            "in_scope": [
                "Stereo mastering from WAV, AIFF, and FLAC",
                "Organized multitrack mixing for constrained roles",
                "Hip-hop and R&B as validated launch genres",
                "Reference-assisted analysis without proprietary-chain claims",
                "Level-matched A/B proof and engineering reports",
                "Human review fallback when confidence is low",
            ],
            "out_of_scope": [
                "Arbitrary DAW project import",
                "Automatic comping, pitch correction, or timing repair without approval",
                "Full replacement for Logic, Pro Tools, or a human engineer",
                "Guaranteed Grammy-level results",
                "Training on customer audio without opt-in",
                "Unlimited genres before genre-specific validation exists",
            ],
        },
        "phases": _PHASES,
        "definition_of_market_ready": [
            "Preserve intended performance and arrangement decisions",
            "Make the majority of validated songs sound clearly better",
            "Keep vocal results stable, intelligible, dimensional, and artifact-free",
            "Ensure preview and export agree",
            "Correlate automated confidence with human preference",
            "Prevent bad results from entering production learning",
            "Support safe upload, payment, processing, revision, approval, download, and deletion",
            "Survive retries, worker failures, and browser closure",
        ],
    }
