from __future__ import annotations

import json
import os
import sqlite3
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Optional


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


class SessionManager:
    """Small durable session store for local-first core jobs."""

    def __init__(self, storage_dir: Optional[Path | str] = None) -> None:
        default_dir = Path(tempfile.gettempdir()) / "echo-sound-lab-core" / "sessions"
        self.storage_dir = Path(os.getenv("ESL_SESSION_DIR", str(storage_dir or default_dir))).expanduser()
        self.storage_dir.mkdir(parents=True, exist_ok=True)
        self.wal_path = self.storage_dir / "session_wal.sqlite3"
        self._init_wal()

    def _session_path(self, job_id: str) -> Path:
        safe_job_id = "".join(ch for ch in job_id if ch.isalnum() or ch in ("-", "_", ".")).strip(".")
        if not safe_job_id:
            raise ValueError("job_id must contain at least one safe character")
        return self.storage_dir / f"{safe_job_id}.json"

    def save_session(
        self,
        job_id: str,
        audio_paths_dict: Dict[str, Any],
        dsp_state_dict: Dict[str, Any],
    ) -> Dict[str, Any]:
        existing = self.load_session(job_id, missing_ok=True) or {}
        now = _utc_now()
        session = {
            "job_id": job_id,
            "created_at": existing.get("created_at") or now,
            "updated_at": now,
            "payment_status": existing.get("payment_status", "unpaid"),
            "checkout_session_id": existing.get("checkout_session_id"),
            "audio_paths": self._serialize_paths(audio_paths_dict),
            "dsp_state": dsp_state_dict or {},
        }
        for key in ("release_metadata", "last_export_archive"):
            if key in existing:
                session[key] = existing[key]
        self._atomic_write(self._session_path(job_id), session)
        self._upsert_wal(job_id, session, is_manual_save=True)
        return session

    def load_session(self, job_id: str, missing_ok: bool = False) -> Dict[str, Any]:
        path = self._session_path(job_id)
        if not path.exists():
            if missing_ok:
                return {}
            raise FileNotFoundError(f"Session not found for job_id: {job_id}")
        return json.loads(path.read_text(encoding="utf-8"))

    def update_session(self, job_id: str, updates: Dict[str, Any]) -> Dict[str, Any]:
        session = self.load_session(job_id, missing_ok=True) or {
            "job_id": job_id,
            "created_at": _utc_now(),
            "audio_paths": {},
            "dsp_state": {},
            "payment_status": "unpaid",
        }
        session.update(updates)
        session["updated_at"] = _utc_now()
        self._atomic_write(self._session_path(job_id), session)
        self._upsert_wal(job_id, session, is_manual_save=True)
        return session

    def attach_checkout_session(self, job_id: str, checkout_session_id: str) -> Dict[str, Any]:
        return self.update_session(job_id, {"checkout_session_id": checkout_session_id})

    def set_payment_status(self, job_id: str, status: str) -> Dict[str, Any]:
        return self.update_session(job_id, {"payment_status": status})

    def autosave_session(
        self,
        job_id: str,
        audio_paths_dict: Dict[str, Any],
        dsp_state_dict: Dict[str, Any],
    ) -> Dict[str, Any]:
        existing = self.load_session(job_id, missing_ok=True) or {}
        now = _utc_now()
        payload = {
            "job_id": job_id,
            "created_at": existing.get("created_at") or now,
            "updated_at": now,
            "payment_status": existing.get("payment_status", "unpaid"),
            "checkout_session_id": existing.get("checkout_session_id"),
            "audio_paths": self._serialize_paths(audio_paths_dict),
            "dsp_state": dsp_state_dict or {},
            "ghost_save": True,
        }
        self._upsert_wal(job_id, payload, is_manual_save=False)
        return payload

    def recover_session(self, job_id: Optional[str] = None) -> Optional[Dict[str, Any]]:
        with self._connect_wal() as connection:
            if job_id:
                row = connection.execute(
                    """
                    SELECT job_id, payload_json, updated_at, manual_saved_at
                    FROM session_wal
                    WHERE job_id = ?
                    """,
                    (self._safe_job_id(job_id),),
                ).fetchone()
            else:
                row = connection.execute(
                    """
                    SELECT job_id, payload_json, updated_at, manual_saved_at
                    FROM session_wal
                    ORDER BY updated_at DESC
                    LIMIT 1
                    """
                ).fetchone()

        if row is None:
            return None

        wal_job_id, payload_json, updated_at, manual_saved_at = row
        if manual_saved_at is not None and float(updated_at) <= float(manual_saved_at):
            return None

        payload = json.loads(payload_json)
        payload["job_id"] = wal_job_id
        payload["ghost_updated_at_epoch"] = float(updated_at)
        payload["manual_saved_at_epoch"] = float(manual_saved_at or 0.0)
        return payload

    def mark_ghost_restored(self, job_id: str) -> None:
        with self._connect_wal() as connection:
            connection.execute(
                "UPDATE session_wal SET manual_saved_at = updated_at WHERE job_id = ?",
                (self._safe_job_id(job_id),),
            )

    def _serialize_paths(self, value: Dict[str, Any]) -> Dict[str, Any]:
        serialized: Dict[str, Any] = {}
        for key, item in (value or {}).items():
            if isinstance(item, Path):
                serialized[key] = str(item.expanduser().resolve())
            elif isinstance(item, dict):
                serialized[key] = self._serialize_paths(item)
            elif isinstance(item, (list, tuple)):
                serialized[key] = [str(Path(v).expanduser().resolve()) if isinstance(v, (Path, str)) else v for v in item]
            elif isinstance(item, str):
                serialized[key] = str(Path(item).expanduser().resolve()) if item else item
            else:
                serialized[key] = item
        return serialized

    def _atomic_write(self, path: Path, data: Dict[str, Any]) -> None:
        tmp_path = path.with_suffix(".json.tmp")
        tmp_path.write_text(json.dumps(data, indent=2, sort_keys=True), encoding="utf-8")
        tmp_path.replace(path)

    def _safe_job_id(self, job_id: str) -> str:
        safe_job_id = "".join(ch for ch in job_id if ch.isalnum() or ch in ("-", "_", ".")).strip(".")
        if not safe_job_id:
            raise ValueError("job_id must contain at least one safe character")
        return safe_job_id

    def _connect_wal(self) -> sqlite3.Connection:
        connection = sqlite3.connect(self.wal_path)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA journal_mode=WAL")
        connection.execute("PRAGMA synchronous=NORMAL")
        return connection

    def _init_wal(self) -> None:
        with self._connect_wal() as connection:
            connection.execute(
                """
                CREATE TABLE IF NOT EXISTS session_wal (
                    job_id TEXT PRIMARY KEY,
                    payload_json TEXT NOT NULL,
                    updated_at REAL NOT NULL,
                    manual_saved_at REAL
                )
                """
            )

    def _upsert_wal(self, job_id: str, payload: Dict[str, Any], is_manual_save: bool) -> None:
        safe_job_id = self._safe_job_id(job_id)
        now_epoch = datetime.now(timezone.utc).timestamp()
        payload = dict(payload)
        payload["updated_at"] = payload.get("updated_at") or _utc_now()
        manual_saved_at = now_epoch if is_manual_save else None
        with self._connect_wal() as connection:
            previous = connection.execute(
                "SELECT manual_saved_at FROM session_wal WHERE job_id = ?",
                (safe_job_id,),
            ).fetchone()
            if manual_saved_at is None and previous is not None:
                manual_saved_at = previous["manual_saved_at"]
            connection.execute(
                """
                INSERT INTO session_wal (job_id, payload_json, updated_at, manual_saved_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(job_id) DO UPDATE SET
                    payload_json = excluded.payload_json,
                    updated_at = excluded.updated_at,
                    manual_saved_at = excluded.manual_saved_at
                """,
                (
                    safe_job_id,
                    json.dumps(payload, sort_keys=True, separators=(",", ":")),
                    now_epoch,
                    manual_saved_at,
                ),
            )
