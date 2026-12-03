from __future__ import annotations

from typing import Any, Mapping


def is_premaster_approved(profile_targets: Mapping[str, Any] | None) -> bool:
    if not profile_targets:
        return False
    if bool(profile_targets.get("premaster_approved", False)):
        return True
    if str(profile_targets.get("approval_status") or "").strip().lower() in {"approved", "premaster_approved"}:
        return True
    return False


def require_premaster_approval(profile_targets: Mapping[str, Any] | None, *, context: str = "mastering") -> None:
    if is_premaster_approved(profile_targets):
        return
    checkpoint_id = ""
    if profile_targets:
        checkpoint_id = str(profile_targets.get("premaster_checkpoint_id") or "").strip()
    detail = "Premaster approval is required before mastering can begin."
    if checkpoint_id:
        detail = f"{detail} checkpoint_id={checkpoint_id}"
    raise RuntimeError(f"{context}: {detail}")
