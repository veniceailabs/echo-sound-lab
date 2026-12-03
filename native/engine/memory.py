from __future__ import annotations

import datetime
import json
import sqlite3
import threading
from pathlib import Path
from typing import Any, Dict, Iterable, Optional

import numpy as np


DEFAULT_VAULT_PATH = Path("/Users/DRA/apps/echo-sound-lab-core/data/mix_vault.sqlite3")


def _json_default(value: Any) -> Any:
    if isinstance(value, np.ndarray):
        return value.tolist()
    if isinstance(value, (np.floating, np.integer)):
        return value.item()
    if isinstance(value, Path):
        return str(value)
    if isinstance(value, (set, tuple)):
        return list(value)
    return value


class MixVault:
    """
    Lightweight local telemetry store for successful mix sessions.

    SQLite is used deliberately to keep the loop portable and deterministic.
    A per-thread connection plus an internal lock keeps writes safe under the
    FastAPI background-task workflow.
    """

    def __init__(self, db_path: str | Path | None = None) -> None:
        self.db_path = Path(db_path) if db_path else DEFAULT_VAULT_PATH
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._local = threading.local()
        self.initialize_db()

    def _connect(self) -> sqlite3.Connection:
        connection = getattr(self._local, "connection", None)
        if connection is None:
            connection = sqlite3.connect(
                str(self.db_path),
                timeout=30,
                check_same_thread=False,
            )
            connection.row_factory = sqlite3.Row
            connection.execute("PRAGMA journal_mode=WAL;")
            connection.execute("PRAGMA synchronous=NORMAL;")
            self._local.connection = connection
        return connection

    def initialize_db(self) -> None:
        with self._lock:
            connection = self._connect()
            connection.execute(
                """
                CREATE TABLE IF NOT EXISTS successful_mixes (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    timestamp TEXT NOT NULL,
                    genre_label TEXT,
                    raw_features_json TEXT NOT NULL,
                    applied_dsp_targets_json TEXT NOT NULL,
                    user_manual_tweaks_json TEXT,
                    final_match_score REAL,
                    learning_status TEXT NOT NULL DEFAULT 'promoted',
                    consent_state TEXT NOT NULL DEFAULT 'approved',
                    source_kind TEXT NOT NULL DEFAULT 'approved_mix',
                    lineage_json TEXT,
                    promotion_notes TEXT
                )
                """
            )
            self._ensure_column(connection, "successful_mixes", "learning_status", "TEXT NOT NULL DEFAULT 'promoted'")
            self._ensure_column(connection, "successful_mixes", "consent_state", "TEXT NOT NULL DEFAULT 'approved'")
            self._ensure_column(connection, "successful_mixes", "source_kind", "TEXT NOT NULL DEFAULT 'approved_mix'")
            self._ensure_column(connection, "successful_mixes", "lineage_json", "TEXT")
            self._ensure_column(connection, "successful_mixes", "promotion_notes", "TEXT")
            connection.commit()

    @staticmethod
    def _to_json(value: Any) -> str:
        return json.dumps(value, default=_json_default, separators=(",", ":"))

    def _ensure_column(self, connection: sqlite3.Connection, table: str, column: str, definition: str) -> None:
        cursor = connection.execute(f"PRAGMA table_info({table})")
        existing = {row[1] for row in cursor.fetchall()}
        if column not in existing:
            connection.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition}")

    def record_mix(
        self,
        features: Dict[str, Any] | Iterable[Any],
        dsp_targets: Dict[str, Any] | Iterable[Any],
        manual_tweaks: Dict[str, Any] | Iterable[Any] | None = None,
        score: float | None = None,
        genre_label: str | None = None,
        learning_status: str = "promoted",
        consent_state: str = "approved",
        source_kind: str = "approved_mix",
        lineage: Dict[str, Any] | None = None,
        promotion_notes: str | None = None,
    ) -> int:
        payload_features = features if isinstance(features, dict) else list(features)
        payload_targets = dsp_targets if isinstance(dsp_targets, dict) else list(dsp_targets)
        payload_manual = manual_tweaks if manual_tweaks is not None else {}
        timestamp = datetime.datetime.utcnow().replace(microsecond=0).isoformat() + "Z"

        with self._lock:
            connection = self._connect()
            cursor = connection.execute(
                """
                INSERT INTO successful_mixes (
                    timestamp,
                    genre_label,
                    raw_features_json,
                    applied_dsp_targets_json,
                    user_manual_tweaks_json,
                    final_match_score,
                    learning_status,
                    consent_state,
                    source_kind,
                    lineage_json,
                    promotion_notes
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    timestamp,
                    genre_label,
                    self._to_json(payload_features),
                    self._to_json(payload_targets),
                    self._to_json(payload_manual),
                    float(score) if score is not None else None,
                    learning_status,
                    consent_state,
                    source_kind,
                    self._to_json(lineage or {}),
                    promotion_notes,
                ),
            )
            connection.commit()
            return int(cursor.lastrowid)

    def fetch_successful_mixes(self) -> list[Dict[str, Any]]:
        with self._lock:
            connection = self._connect()
            cursor = connection.execute(
                """
                SELECT id, timestamp, genre_label, raw_features_json, applied_dsp_targets_json,
                       user_manual_tweaks_json, final_match_score, learning_status, consent_state,
                       source_kind, lineage_json, promotion_notes
                FROM successful_mixes
                WHERE learning_status = 'promoted' AND consent_state = 'approved'
                ORDER BY id ASC
                """
            )
            rows = []
            for row in cursor.fetchall():
                rows.append(
                    {
                        "id": int(row["id"]),
                        "timestamp": row["timestamp"],
                        "genre_label": row["genre_label"],
                        "raw_features_json": json.loads(row["raw_features_json"]),
                        "applied_dsp_targets_json": json.loads(row["applied_dsp_targets_json"]),
                        "user_manual_tweaks_json": json.loads(row["user_manual_tweaks_json"]) if row["user_manual_tweaks_json"] else {},
                        "final_match_score": row["final_match_score"],
                        "learning_status": row["learning_status"],
                        "consent_state": row["consent_state"],
                        "source_kind": row["source_kind"],
                        "lineage_json": json.loads(row["lineage_json"]) if row["lineage_json"] else {},
                        "promotion_notes": row["promotion_notes"],
                    }
                )
            return rows

    def promote_mix_by_report_path(
        self,
        report_path: str,
        feedback: Dict[str, Any] | None = None,
        genre_label: str | None = None,
    ) -> int:
        with self._lock:
            connection = self._connect()
            cursor = connection.execute(
                """
                SELECT id, user_manual_tweaks_json, lineage_json, raw_features_json, applied_dsp_targets_json,
                       final_match_score, genre_label
                FROM successful_mixes
                ORDER BY id DESC
                """
            )
            target_id = None
            target_row: sqlite3.Row | None = None
            for row in cursor.fetchall():
                manual = json.loads(row["user_manual_tweaks_json"]) if row["user_manual_tweaks_json"] else {}
                lineage = json.loads(row["lineage_json"]) if row["lineage_json"] else {}
                if manual.get("trainer_report", {}).get("report_path") == report_path or lineage.get("report_path") == report_path:
                    target_id = int(row["id"])
                    target_row = row
                    break

            if target_id is None:
                return self.record_mix(
                    {"report_path": report_path, "feedback": feedback or {}},
                    {"report_path": report_path},
                    manual_tweaks={"feedback": feedback or {}, "trainer_report_path": report_path},
                    score=float((feedback or {}).get("score", 0.0)) if feedback and (feedback.get("score") is not None) else None,
                    genre_label=genre_label,
                    learning_status="promoted",
                    consent_state="approved",
                    source_kind="trainer_feedback",
                    lineage={"report_path": report_path},
                    promotion_notes="promoted from feedback without matching quarantine row",
                )

            existing_manual = json.loads(target_row["user_manual_tweaks_json"]) if target_row and target_row["user_manual_tweaks_json"] else {}
            existing_manual.update(
                {
                    "feedback": feedback or {},
                    "trainer_report_path": report_path,
                    "promotion_state": "approved",
                }
            )
            existing_lineage = json.loads(target_row["lineage_json"]) if target_row and target_row["lineage_json"] else {}
            existing_lineage.setdefault("report_path", report_path)
            connection.execute(
                """
                UPDATE successful_mixes
                SET learning_status = 'promoted',
                    consent_state = 'approved',
                    genre_label = COALESCE(?, genre_label),
                    promotion_notes = ?,
                    user_manual_tweaks_json = ?,
                    lineage_json = COALESCE(lineage_json, ?)
                WHERE id = ?
                """,
                (
                    genre_label,
                    "promoted from feedback approval",
                    json.dumps(existing_manual, default=_json_default, separators=(",", ":")),
                    json.dumps(existing_lineage, default=_json_default, separators=(",", ":")),
                    target_id,
                ),
            )
            connection.commit()
            return target_id
