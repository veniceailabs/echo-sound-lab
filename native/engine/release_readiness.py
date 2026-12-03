from __future__ import annotations

from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from typing import Any, Dict, List

from engine.market_readiness_plan import get_market_readiness_plan
from engine.release_audit import build_release_audit_report


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


@dataclass(frozen=True)
class ReleaseGate:
    id: str
    title: str
    severity: str
    status: str
    evidence: str
    closure_gate: str
    owner: str = "core"
    updated_at: str = field(default_factory=_utc_now)


_RELEASE_GATES: List[ReleaseGate] = [
    ReleaseGate(
        id="W-01",
        title="Sonic quality is not yet proven at launch standard",
        severity="P0",
        status="failed",
        evidence="The documented dontHoldBack proof was rated 4/10 and the current engine has not passed the blind-listening closure gate.",
        closure_gate="At least 80% of qualified blind listeners prefer ESL over the raw/static baseline on launch benchmark songs.",
    ),
    ReleaseGate(
        id="W-02",
        title="Lead and supporting vocals are not independently proven across the full workflow",
        severity="P0",
        status="failed",
        evidence="The current proof flow still builds vocals from shared assembly paths and has previously shown doubled, robotic, and missing-vocal behavior.",
        closure_gate="No unintended duplicate source can enter the sum and every rendered vocal event is traceable to a source region and role.",
    ),
    ReleaseGate(
        id="W-03",
        title="Vocal riding is not yet musical enough for release",
        severity="P0",
        status="failed",
        evidence="Existing proof logic still relies on global ratio correction and the user reported vocals that were too low, too loud, or hard to hear.",
        closure_gate="Lead-vocal short-term level stays in the approved pocket without audible pumping or flattened expression.",
    ),
    ReleaseGate(
        id="W-04",
        title="Depth and ambience are not yet modeled as a verified send system",
        severity="P0",
        status="failed",
        evidence="Current effects are still insert-heavy and have produced dry or phase-like results in proof renders.",
        closure_gate="Blind listeners identify depth without masking and mono fold-down preserves the lead vocal.",
    ),
    ReleaseGate(
        id="W-05",
        title="Public DSP controls are not fully contract-proven",
        severity="P0",
        status="failed",
        evidence="Several profile parameters exist before their causal signal effects are verified by contract tests.",
        closure_gate="Every public control changes the intended signal property and bypass is bit-identical within the defined format.",
    ),
    ReleaseGate(
        id="W-06",
        title="Mastering is still carrying unresolved mix problems",
        severity="P0",
        status="failed",
        evidence="The current workflow can still arrive at mastering before arrangement, balance, and vocal pocket are fully proven.",
        closure_gate="Every job stores an approved premaster checkpoint with headroom before mastering begins.",
    ),
    ReleaseGate(
        id="W-07",
        title="Reference matching remains too metric-driven",
        severity="P0",
        status="failed",
        evidence="A high objective match has already coexisted with a poor human rating, so the current score is not a readiness proof.",
        closure_gate="Automated quality scores correlate with panel preference and low-confidence results require human review.",
    ),
    ReleaseGate(
        id="W-08",
        title="MixVault learning is not yet quarantined enough for production",
        severity="P0",
        status="failed",
        evidence="The learning store does not yet enforce consent, quarantine, rollback, and promotion stages as hard gates.",
        closure_gate="Only approved examples enter the production index and every learned item is traceable, reversible, and consented.",
    ),
    ReleaseGate(
        id="W-09",
        title="Session ingestion still needs deterministic manifest guarantees",
        severity="P0",
        status="failed",
        evidence="The manifest path now has repeated-render checksum verification in both unit coverage and a real ocean_eyes benchmark fixture, but the closure gate is still open because the full benchmark matrix is not yet enforced.",
        closure_gate="A deterministic session manifest reproduces the approved arrangement sample-accurately across repeated renders.",
    ),
    ReleaseGate(
        id="W-10",
        title="Backend test coverage is still too shallow for release",
        severity="P0",
        status="failed",
        evidence="The backend still lacks the breadth of Python unit, integration, golden-audio, and concurrency tests required by the plan.",
        closure_gate="CI blocks merges on DSP contract failures, timing drift, NaN/Inf, clipping, nondeterminism, API regressions, and benchmark degradation.",
    ),
    ReleaseGate(
        id="W-11",
        title="Frontend breadth exceeds verified depth",
        severity="P1",
        status="failed",
        evidence="The UI still exposes many partially connected surfaces, so some visible controls remain analysis-only or under-verified.",
        closure_gate="Every production-visible action has an end-to-end test and auditable effect, or is clearly labeled analysis-only.",
    ),
    ReleaseGate(
        id="W-12",
        title="Preview and offline render parity is not yet demonstrated",
        severity="P0",
        status="failed",
        evidence="The preview and offline render stacks are still separate enough that equivalent names do not guarantee equivalent output.",
        closure_gate="Preview/export difference stays below defined tolerances for gain, timing, EQ, dynamics, and automation.",
    ),
    ReleaseGate(
        id="W-13",
        title="Production infrastructure is incomplete or inconsistently documented",
        severity="P0",
        status="failed",
        evidence="The release story still contains mismatch between claimed readiness and verified deployment surface.",
        closure_gate="A clean production smoke test completes signup, upload, payment authorization, render, revision, export, deletion, and refund handling.",
    ),
    ReleaseGate(
        id="W-14",
        title="Security and privacy controls still need production verification",
        severity="P0",
        status="failed",
        evidence="Local-path intake and partial admin protection remain higher-risk than the launch standard requires.",
        closure_gate="Independent security review and automated tenant-isolation tests pass with no critical or high findings.",
    ),
    ReleaseGate(
        id="W-15",
        title="Legal, rights, and consent rules are not yet enforced as product gates",
        severity="P0",
        status="failed",
        evidence="Reference ingestion and MixVault learning still need technically enforced consent and deletion boundaries.",
        closure_gate="Counsel-approved policies match actual behavior and consent plus deletion are technically enforced and tested.",
    ),
    ReleaseGate(
        id="W-16",
        title="Commercial workflow and support are not yet proven end to end",
        severity="P1",
        status="failed",
        evidence="Billing, revisions, packaging, and client intake exist, but the complete external-order loop has not been proven repeatedly.",
        closure_gate="Ten consecutive external beta orders complete without manual database repair or lost audio.",
    ),
]


def get_release_readiness_report(capability_summary: Dict[str, Any] | None = None) -> Dict[str, Any]:
    audit = build_release_audit_report()
    plan = get_market_readiness_plan()
    gates = [asdict(gate) for gate in _RELEASE_GATES]
    p0_gates = [gate for gate in gates if gate["severity"] == "P0"]
    passing_p0 = [gate for gate in p0_gates if gate["status"] == "passing"]
    blockers = [gate for gate in p0_gates if gate["status"] != "passing"]
    capability_summary = capability_summary or {}
    implementation_progress = float(capability_summary.get("implementation_progress_percent", 0.0))
    return {
        "status": "ok",
        "market_ready": False,
        "release_stage": "pre_market",
        "implementation_progress_percent": round(implementation_progress, 1),
        "gate_counts": {
            "total": len(gates),
            "p0_total": len(p0_gates),
            "p0_passing": len(passing_p0),
            "blocked": len(blockers),
        },
        "p0_blockers": [gate["id"] for gate in blockers],
        "gates": gates,
        "market_readiness_plan": plan,
        "audit": audit,
        "updated_at": _utc_now(),
    }
