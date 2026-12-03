from __future__ import annotations

import os
from typing import Any, Dict

from fastapi import APIRouter, Header, HTTPException

from engine.queue_worker import WorkspaceManager


router = APIRouter(prefix="/api/v1/admin", tags=["admin"])
WORKSPACE_MANAGER = WorkspaceManager()


def _require_admin_token(x_esl_admin_token: str | None) -> None:
    expected = os.getenv("ESL_ADMIN_TOKEN")
    if expected and x_esl_admin_token != expected:
        raise HTTPException(status_code=403, detail="Invalid admin token")


@router.get("/queue")
def get_admin_queue(x_esl_admin_token: str | None = Header(default=None)) -> Dict[str, Any]:
    _require_admin_token(x_esl_admin_token)
    jobs = WORKSPACE_MANAGER.list_jobs()
    buckets = {"active": [], "pending": [], "completed": []}
    for job in jobs:
        status = str(job.get("status") or "pending").lower()
        if status in {"processing", "active", "running"}:
            buckets["active"].append(job)
        elif status == "completed":
            buckets["completed"].append(job)
        else:
            buckets["pending"].append(job)
    return {
        "status": "ok",
        "total": len(jobs),
        "active": buckets["active"],
        "pending": buckets["pending"],
        "completed": buckets["completed"],
        "jobs": jobs,
    }
