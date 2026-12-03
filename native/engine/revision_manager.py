from __future__ import annotations

import json
import os
import sqlite3
import tempfile
import time
import uuid
from pathlib import Path
from typing import Any, Dict, List


class RevisionManager:
    def __init__(self, db_path: Path | str | None = None) -> None:
        default = Path(tempfile.gettempdir()) / "echo-sound-lab-core" / "revisions.sqlite3"
        self.db_path = Path(os.getenv("ESL_REVISION_DB", str(db_path or default))).expanduser()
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
                CREATE TABLE IF NOT EXISTS revisions (
                    revision_id TEXT PRIMARY KEY,
                    job_id TEXT NOT NULL,
                    client_uuid TEXT,
                    request_text TEXT NOT NULL,
                    change_log_json TEXT NOT NULL,
                    status TEXT NOT NULL,
                    created_at_epoch REAL NOT NULL,
                    updated_at_epoch REAL NOT NULL
                )
                """
            )

    def create_revision(
        self,
        job_id: str,
        request_text: str,
        client_uuid: str | None = None,
        change_log: Dict[str, Any] | None = None,
    ) -> Dict[str, Any]:
        now = time.time()
        revision_id = str(uuid.uuid4())
        payload = {
            "revision_id": revision_id,
            "job_id": job_id,
            "client_uuid": client_uuid,
            "request_text": request_text,
            "change_log": change_log or {},
            "status": "requested",
            "created_at_epoch": now,
            "updated_at_epoch": now,
        }
        with self._connect() as connection:
            connection.execute(
                """
                INSERT INTO revisions
                (revision_id, job_id, client_uuid, request_text, change_log_json, status, created_at_epoch, updated_at_epoch)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    revision_id,
                    job_id,
                    client_uuid,
                    request_text,
                    json.dumps(payload["change_log"], sort_keys=True),
                    payload["status"],
                    now,
                    now,
                ),
            )
        return payload

    def list_revisions(self, job_id: str | None = None) -> List[Dict[str, Any]]:
        query = "SELECT * FROM revisions"
        args: tuple[Any, ...] = ()
        if job_id:
            query += " WHERE job_id = ?"
            args = (job_id,)
        query += " ORDER BY updated_at_epoch DESC"
        with self._connect() as connection:
            rows = connection.execute(query, args).fetchall()
        return [
            {
                "revision_id": row["revision_id"],
                "job_id": row["job_id"],
                "client_uuid": row["client_uuid"],
                "request_text": row["request_text"],
                "change_log": json.loads(row["change_log_json"]),
                "status": row["status"],
                "created_at_epoch": row["created_at_epoch"],
                "updated_at_epoch": row["updated_at_epoch"],
            }
            for row in rows
        ]
