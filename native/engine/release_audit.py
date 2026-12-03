from __future__ import annotations

import json
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Dict, List

LEDGER_PATH = Path("/Users/DRA/apps/echo-sound-lab-core/data/learning/andra-proof-sessions-2026-06-20.json")


@dataclass(frozen=True)
class SessionAudit:
    id: str
    status: str
    session_root: str
    final_proof: str | None = None
    latest_candidate: str | None = None
    reference_master: str | None = None
    accepted_direction: str | None = None
    metrics: Dict[str, Any] = field(default_factory=dict)


@dataclass(frozen=True)
class AuditGate:
    id: str
    title: str
    status: str
    evidence: str
    evidence_paths: List[str] = field(default_factory=list)


def _read_ledger(path: Path = LEDGER_PATH) -> Dict[str, Any]:
    if not path.exists():
        return {"schema_version": 0, "sessions": [], "global_lessons": []}
    return json.loads(path.read_text(encoding="utf-8"))


def _session_status(item: Dict[str, Any]) -> str:
    if item.get("final_proof"):
        return "approved"
    return str(item.get("acceptance_status") or "pending")


def build_release_audit_report(path: Path = LEDGER_PATH) -> Dict[str, Any]:
    ledger = _read_ledger(path)
    sessions: list[Dict[str, Any]] = list(ledger.get("sessions") or [])
    audits: list[SessionAudit] = []
    approved = 0
    pending = 0
    for item in sessions:
        status = _session_status(item)
        if status == "approved":
            approved += 1
        else:
            pending += 1
        audits.append(
            SessionAudit(
                id=str(item.get("id") or ""),
                status=status,
                session_root=str(item.get("session_root") or ""),
                final_proof=item.get("final_proof"),
                latest_candidate=item.get("latest_candidate"),
                reference_master=item.get("reference_master"),
                accepted_direction=item.get("accepted_direction"),
                metrics=dict(item.get("metrics") or {}),
            )
        )

    dont_holdback = next((item for item in sessions if item.get("id") == "dont_holdback_kenneth_english"), None)
    stories = next((item for item in sessions if item.get("id") == "stories_about_my_brother_dom_cruz"), None)
    lesson_text = list(ledger.get("global_lessons") or [])

    gates: list[AuditGate] = [
        AuditGate(
            id="W-01",
            title="Sonic quality does not yet meet the launch promise",
            status="failed" if dont_holdback and not dont_holdback.get("final_proof") else "unknown",
            evidence="dontHoldback remains pending user review and the ledger still treats the user's Final Mix as the reference standard.",
            evidence_paths=[str(dont_holdback.get("latest_candidate"))] if dont_holdback and dont_holdback.get("latest_candidate") else [],
        ),
        AuditGate(
            id="W-02",
            title="Lead and supporting vocals are not independently controlled end to end",
            status="failed" if dont_holdback else "unknown",
            evidence="The dontHoldback session contains multiple explicit vocal roles and support layers, but the proof is not yet approved.",
            evidence_paths=[str(dont_holdback.get("session_root"))] if dont_holdback and dont_holdback.get("session_root") else [],
        ),
        AuditGate(
            id="W-08",
            title="MixVault learning still needs promotion control",
            status="failed" if pending else "passing",
            evidence=f"{pending} sessions are still pending user review and should not be treated as promoted benchmark data.",
            evidence_paths=[str(item.get("latest_candidate") or item.get("final_proof") or "") for item in sessions if item.get("latest_candidate") or item.get("final_proof")],
        ),
        AuditGate(
            id="W-09",
            title="Session ingestion and alignment still require deterministic manifests",
            status="failed" if dont_holdback and not dont_holdback.get("final_proof") else "passing",
            evidence="The ledger records exact session roots, source files, and placements, and the core test suite now verifies repeated-render checksums for both the manifest path and a real ocean_eyes fixture, but dontHoldback remains unfinished and the full benchmark matrix is still incomplete.",
            evidence_paths=[str(dont_holdback.get("reference_master"))] if dont_holdback and dont_holdback.get("reference_master") else [],
        ),
        AuditGate(
            id="W-16",
            title="Commercial workflow and support are not yet proven at scale",
            status="failed" if approved < 2 else "unknown",
            evidence="One session is approved and one is pending; the external-order loop is not yet proven repeatedly.",
            evidence_paths=[str(stories.get("final_proof"))] if stories and stories.get("final_proof") else [],
        ),
    ]

    return {
        "status": "ok",
        "schema_version": ledger.get("schema_version", 0),
        "created_at": ledger.get("created_at"),
        "source": ledger.get("source"),
        "purpose": ledger.get("purpose"),
        "global_lessons": lesson_text,
        "session_counts": {
            "total": len(sessions),
            "approved": approved,
            "pending": pending,
        },
        "sessions": [asdict(item) for item in audits],
        "gates": [asdict(item) for item in gates],
        "ledger_path": str(path),
    }
