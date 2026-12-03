from __future__ import annotations

import json
import os
import sqlite3
import tempfile
import time
import uuid
from pathlib import Path
from typing import Any, Dict, List


class ProductAnalytics:
    def __init__(self, db_path: Path | str | None = None) -> None:
        default = Path(tempfile.gettempdir()) / "echo-sound-lab-core" / "analytics.sqlite3"
        self.db_path = Path(os.getenv("ESL_ANALYTICS_DB", str(db_path or default))).expanduser()
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init()

    def _connect(self) -> sqlite3.Connection:
        connection = sqlite3.connect(self.db_path)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA journal_mode=WAL")
        return connection

    def _init(self) -> None:
        with self._connect() as connection:
            connection.execute(
                """
                CREATE TABLE IF NOT EXISTS events (
                    event_id TEXT PRIMARY KEY,
                    session_id TEXT,
                    event_name TEXT NOT NULL,
                    payload_json TEXT NOT NULL,
                    created_at_epoch REAL NOT NULL
                )
                """
            )

    def record_event(self, event_name: str, payload: Dict[str, Any] | None = None, session_id: str | None = None) -> Dict[str, Any]:
        event = {
            "event_id": str(uuid.uuid4()),
            "session_id": session_id,
            "event_name": event_name,
            "payload": payload or {},
            "created_at_epoch": time.time(),
        }
        with self._connect() as connection:
            connection.execute(
                """
                INSERT INTO events (event_id, session_id, event_name, payload_json, created_at_epoch)
                VALUES (?, ?, ?, ?, ?)
                """,
                (
                    event["event_id"],
                    event["session_id"],
                    event["event_name"],
                    json.dumps(event["payload"], sort_keys=True),
                    event["created_at_epoch"],
                ),
            )
        return event

    def funnel(self) -> Dict[str, Any]:
        with self._connect() as connection:
            rows = connection.execute(
                "SELECT event_name, COUNT(*) AS count FROM events GROUP BY event_name ORDER BY count DESC"
            ).fetchall()
            recent = connection.execute(
                "SELECT event_name, session_id, payload_json, created_at_epoch FROM events ORDER BY created_at_epoch DESC LIMIT 50"
            ).fetchall()
        counts = {row["event_name"]: int(row["count"]) for row in rows}
        ordered = ["visit", "upload", "analyze", "master", "ab_play", "export", "checkout", "revision"]
        return {
            "counts": counts,
            "ordered_funnel": [{"event": event, "count": counts.get(event, 0)} for event in ordered],
            "recent": [
                {
                    "event_name": row["event_name"],
                    "session_id": row["session_id"],
                    "payload": json.loads(row["payload_json"]),
                    "created_at_epoch": row["created_at_epoch"],
                }
                for row in recent
            ],
        }
