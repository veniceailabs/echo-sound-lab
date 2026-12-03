from __future__ import annotations

import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict

from engine.analyzer import TrackAnalyzer

PREMASTER_CHECKPOINT_SCHEMA_VERSION = "esl.premaster-checkpoint.v1"
PREMASTER_TRUE_PEAK_TARGET_DBTP = -6.0
PREMASTER_MIN_LRA_LU = 6.0


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _sha256_bytes(payload: bytes) -> str:
    return hashlib.sha256(payload).hexdigest()


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def build_premaster_checkpoint(
    audio_path: str | Path,
    *,
    target_profile: Dict[str, Any] | None = None,
    mix_state: Dict[str, Any] | None = None,
    profile_name: str | None = None,
    analyzer: TrackAnalyzer | None = None,
) -> Dict[str, Any]:
    source = Path(audio_path)
    track_analyzer = analyzer or TrackAnalyzer()
    loudness = track_analyzer.measure_loudness(source)

    sample_peak_db = float(loudness.get("sample_peak_db", float("-inf")))
    true_peak_db = float(loudness.get("true_peak_db", float("-inf")))
    lra_lu = float(loudness.get("loudness_range_lu", 0.0))
    integrated_lufs = float(loudness.get("integrated_lufs", float("-inf")))
    headroom_db = max(0.0, -true_peak_db) if true_peak_db != float("-inf") else 0.0
    clipping_detected = sample_peak_db > 0.0
    headroom_ok = true_peak_db <= PREMASTER_TRUE_PEAK_TARGET_DBTP
    lra_ok = lra_lu >= PREMASTER_MIN_LRA_LU

    requirements = {
        "no_clipping": not clipping_detected,
        "headroom_ok": headroom_ok,
        "lra_ok": lra_ok,
    }
    blocking_reasons: list[str] = []
    if clipping_detected:
        blocking_reasons.append("Premaster clips above 0 dBFS.")
    if not headroom_ok:
        blocking_reasons.append(
            f"Premaster true peak is {true_peak_db:.2f} dBTP and must stay at or below {PREMASTER_TRUE_PEAK_TARGET_DBTP:.1f} dBTP."
        )
    if not lra_ok:
        blocking_reasons.append(
            f"Premaster loudness range is {lra_lu:.2f} LU and must stay at or above {PREMASTER_MIN_LRA_LU:.1f} LU."
        )

    manifest_payload = {
        "schema_version": PREMASTER_CHECKPOINT_SCHEMA_VERSION,
        "source_path": str(source),
        "source_file_hash": _sha256_file(source),
        "target_profile": target_profile or {},
        "mix_state": mix_state or {},
        "profile_name": profile_name or "",
        "sample_rate": int(loudness.get("sample_rate", 0)),
        "channels": int(loudness.get("channels", 0)),
    }
    manifest_hash = _sha256_bytes(json.dumps(manifest_payload, sort_keys=True, separators=(",", ":")).encode("utf-8"))
    generated_at = _utc_now()
    checkpoint_id = _sha256_bytes(f"{manifest_hash}:{generated_at}".encode("utf-8"))[:24]

    return {
        "schema_version": PREMASTER_CHECKPOINT_SCHEMA_VERSION,
        "checkpoint_id": checkpoint_id,
        "generated_at": generated_at,
        "approved_for_mastering": all(requirements.values()),
        "manifest_hash": manifest_hash,
        "source_path": str(source),
        "source_file_hash": manifest_payload["source_file_hash"],
        "profile_name": profile_name,
        "requirements": requirements,
        "blocking_reasons": blocking_reasons,
        "metrics": {
            "integrated_lufs": integrated_lufs,
            "true_peak_db": true_peak_db,
            "sample_peak_db": sample_peak_db,
            "loudness_range_lu": lra_lu,
            "headroom_db": headroom_db,
            "sample_rate": int(loudness.get("sample_rate", 0)),
            "channels": int(loudness.get("channels", 0)),
        },
    }
