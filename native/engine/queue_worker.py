from __future__ import annotations

import json
import os
import shutil
import time
import uuid
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, Iterable, Optional
from urllib.parse import urlparse

import requests

try:
    import redis  # type: ignore
except Exception:  # pragma: no cover - optional dependency
    redis = None  # type: ignore

try:
    import boto3  # type: ignore
except Exception:  # pragma: no cover - optional dependency
    boto3 = None  # type: ignore

from engine.dsp_processor import PedalboardProcessor, VocalBusProcessor
from engine.mastering_governance import require_premaster_approval
from engine.validator import validate_and_correct
from utils.audio_io import load_audio_tensor


PENDING_QUEUE = os.getenv("ESL_REDIS_PENDING_QUEUE", "esl:jobs:pending")
STATUS_PREFIX = os.getenv("ESL_REDIS_STATUS_PREFIX", "esl:jobs:status:")
COMPLETED_PREFIX = os.getenv("ESL_REDIS_COMPLETED_PREFIX", "esl:jobs:completed:")
DEFAULT_WORKSPACE_ROOT = Path(__file__).resolve().parents[1] / "tests" / "fixtures" / "workspaces"
DEFAULT_DELIVERY_VAULT = Path(__file__).resolve().parents[1] / "tests" / "fixtures" / "delivery_vault"


def _safe_uuid(value: str | None) -> str:
    if not value:
        return str(uuid.uuid4())
    try:
        return str(uuid.UUID(str(value)))
    except ValueError as exc:
        raise ValueError(f"Expected UUID value, got: {value}") from exc


@dataclass(frozen=True)
class JobArtifact:
    job_id: str
    client_uuid: str
    source_path: str
    output_path: str
    download_url: str
    workspace_archive_path: str


class WorkspaceManager:
    """Strict per-client/per-job filesystem sandbox for Fiverr-scale queues."""

    def __init__(
        self,
        workspace_root: Path | str | None = None,
        delivery_vault: Path | str | None = None,
    ) -> None:
        self.workspace_root = Path(
            os.getenv("ESL_WORKSPACE_ROOT", str(workspace_root or DEFAULT_WORKSPACE_ROOT))
        ).expanduser().resolve()
        self.delivery_vault = Path(
            os.getenv("ESL_DELIVERY_VAULT", str(delivery_vault or DEFAULT_DELIVERY_VAULT))
        ).expanduser().resolve()
        self.workspace_root.mkdir(parents=True, exist_ok=True)
        self.delivery_vault.mkdir(parents=True, exist_ok=True)

    def create_workspace(self, client_uuid: str | None = None, job_id: str | None = None) -> tuple[str, str, Path]:
        safe_client_uuid = _safe_uuid(client_uuid)
        safe_job_id = _safe_uuid(job_id)
        workspace = (self.workspace_root / safe_client_uuid / safe_job_id).resolve()
        self._assert_inside(workspace, self.workspace_root)
        if workspace.exists():
            shutil.rmtree(workspace)
        workspace.mkdir(parents=True, exist_ok=True)
        self.record_job(
            safe_client_uuid,
            safe_job_id,
            {
                "status": "pending",
                "workspace_path": str(workspace),
                "created_at_epoch": time.time(),
            },
        )
        return safe_client_uuid, safe_job_id, workspace

    def assert_in_workspace(self, path: Path | str, workspace: Path) -> Path:
        resolved = Path(path).expanduser().resolve()
        self._assert_inside(resolved, workspace.resolve())
        return resolved

    def complete_workspace(
        self,
        client_uuid: str,
        job_id: str,
        workspace: Path,
        metadata: Dict[str, Any] | None = None,
        cleanup: bool = True,
    ) -> Path:
        safe_client_uuid = _safe_uuid(client_uuid)
        safe_job_id = _safe_uuid(job_id)
        workspace = workspace.resolve()
        self._assert_inside(workspace, self.workspace_root)
        archive_dir = self.delivery_vault / safe_client_uuid
        archive_dir.mkdir(parents=True, exist_ok=True)
        archive_path = archive_dir / f"{safe_job_id}.zip"
        if archive_path.exists():
            archive_path.unlink()
        with zipfile.ZipFile(archive_path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            for item in workspace.rglob("*"):
                if item.is_file():
                    archive.write(item, arcname=item.relative_to(workspace))
        record = {
            "status": "completed",
            "client_uuid": safe_client_uuid,
            "job_id": safe_job_id,
            "workspace_archive_path": str(archive_path),
            "completed_at_epoch": time.time(),
            **(metadata or {}),
        }
        self.record_job(safe_client_uuid, safe_job_id, record)
        if cleanup and workspace.exists():
            shutil.rmtree(workspace)
        return archive_path

    def record_job(self, client_uuid: str, job_id: str, metadata: Dict[str, Any]) -> Path:
        safe_client_uuid = _safe_uuid(client_uuid)
        safe_job_id = _safe_uuid(job_id)
        state_dir = self.delivery_vault / safe_client_uuid
        state_dir.mkdir(parents=True, exist_ok=True)
        state_path = state_dir / f"{safe_job_id}.json"
        existing = {}
        if state_path.exists():
            existing = json.loads(state_path.read_text(encoding="utf-8"))
        payload = {
            **existing,
            **metadata,
            "client_uuid": safe_client_uuid,
            "job_id": safe_job_id,
            "updated_at_epoch": time.time(),
        }
        tmp_path = state_path.with_suffix(".json.tmp")
        tmp_path.write_text(json.dumps(payload, indent=2, sort_keys=True), encoding="utf-8")
        tmp_path.replace(state_path)
        return state_path

    def list_jobs(self) -> list[Dict[str, Any]]:
        jobs: list[Dict[str, Any]] = []
        for state_path in sorted(self.delivery_vault.glob("*/*.json")):
            try:
                jobs.append(json.loads(state_path.read_text(encoding="utf-8")))
            except (OSError, json.JSONDecodeError):
                continue
        return sorted(jobs, key=lambda item: float(item.get("updated_at_epoch", 0.0)), reverse=True)

    @staticmethod
    def _assert_inside(path: Path, root: Path) -> None:
        path.resolve().relative_to(root.resolve())


def _redis_client():
    if redis is None:
        raise RuntimeError("redis package is not installed")

    redis_url = os.getenv("ESL_REDIS_URL")
    redis_host = os.getenv("ESL_REDIS_HOST", "127.0.0.1")
    redis_port = int(os.getenv("ESL_REDIS_PORT", "6379"))
    redis_db = int(os.getenv("ESL_REDIS_DB", "0"))

    if redis_url:
        return redis.Redis.from_url(redis_url, decode_responses=True)
    return redis.Redis(host=redis_host, port=redis_port, db=redis_db, decode_responses=True)


def _json_loads(payload: str | bytes | None) -> Dict[str, Any]:
    if not payload:
        return {}
    if isinstance(payload, bytes):
        payload = payload.decode("utf-8")
    data = json.loads(payload)
    if not isinstance(data, dict):
        raise ValueError("Job payload must be a JSON object")
    return data


def _json_dumps(value: Dict[str, Any]) -> str:
    return json.dumps(value, separators=(",", ":"), sort_keys=True)


def _download_raw_audio(source_url: str, destination: Path) -> Path:
    destination.parent.mkdir(parents=True, exist_ok=True)
    if source_url.startswith("s3://"):
        if boto3 is None:
            raise RuntimeError("boto3 package is not installed")
        parsed = urlparse(source_url)
        bucket = parsed.netloc
        key = parsed.path.lstrip("/")
        client = boto3.client(
            "s3",
            endpoint_url=os.getenv("ESL_S3_ENDPOINT"),
            aws_access_key_id=os.getenv("ESL_S3_ACCESS_KEY_ID"),
            aws_secret_access_key=os.getenv("ESL_S3_SECRET_ACCESS_KEY"),
            region_name=os.getenv("ESL_S3_REGION", "auto"),
        )
        client.download_file(bucket, key, str(destination))
        return destination

    response = requests.get(source_url, timeout=300)
    response.raise_for_status()
    destination.write_bytes(response.content)
    return destination


def _upload_rendered_audio(local_path: Path, job_id: str) -> str:
    bucket = os.getenv("ESL_S3_BUCKET")
    if boto3 is None or not bucket:
        return local_path.as_uri()

    endpoint_url = os.getenv("ESL_S3_ENDPOINT")
    client = boto3.client(
        "s3",
        endpoint_url=endpoint_url,
        aws_access_key_id=os.getenv("ESL_S3_ACCESS_KEY_ID"),
        aws_secret_access_key=os.getenv("ESL_S3_SECRET_ACCESS_KEY"),
        region_name=os.getenv("ESL_S3_REGION", "auto"),
    )
    key = f"esl/renders/{job_id}/{local_path.name}"
    client.upload_file(str(local_path), bucket, key)
    if endpoint_url:
        return f"{endpoint_url.rstrip('/')}/{bucket}/{key}"
    return f"s3://{bucket}/{key}"


class JobWorker:
    def __init__(self) -> None:
        self.redis = _redis_client()
        self.processor = PedalboardProcessor()
        self.workspace_manager = WorkspaceManager()

    def poll_queue(self) -> None:
        while True:
            item = self.redis.brpop(PENDING_QUEUE, timeout=5)
            if not item:
                time.sleep(5)
                continue
            _, raw_payload = item
            payload = _json_loads(raw_payload)
            self.process_job(payload)

    def _status_key(self, job_id: str) -> str:
        return f"{STATUS_PREFIX}{job_id}"

    def _completed_key(self, job_id: str) -> str:
        return f"{COMPLETED_PREFIX}{job_id}"

    def process_job(self, job_payload: Dict[str, Any]) -> JobArtifact:
        client_uuid = _safe_uuid(job_payload.get("client_uuid"))
        job_id = _safe_uuid(job_payload.get("job_id"))
        source_url = str(job_payload["source_url"])
        target_profile = dict(job_payload.get("target_profile") or {})
        profile_name = job_payload.get("profile_name")
        owner_mode = bool(job_payload.get("owner_mode", False))

        self.redis.set(self._status_key(job_id), "processing")
        client_uuid, job_id, work_root = self.workspace_manager.create_workspace(client_uuid, job_id)
        self.workspace_manager.record_job(
            client_uuid,
            job_id,
            {
                "status": "processing",
                "source_url": source_url,
                "profile_name": profile_name,
                "owner_mode": owner_mode,
            },
        )

        source_path = _download_raw_audio(source_url, work_root / "source.wav")
        output_path = work_root / "rendered.wav"
        self.workspace_manager.assert_in_workspace(source_path, work_root)
        self.workspace_manager.assert_in_workspace(output_path, work_root)

        if profile_name:
            vocals_path = work_root / "vocals.wav"
            vocals_waveform, sample_rate = load_audio_tensor(source_path)
            vocal_processor = VocalBusProcessor(sample_rate=sample_rate)
            processed_vocal = vocal_processor.process_vocal_stem(vocals_waveform, str(profile_name))
            require_premaster_approval(target_profile, context="queue_worker.process_job")
            render_result = self.processor.apply_mastering_chain(
                processed_vocal,
                target_profile,
                output_path,
                override_bounds=False,
            )
            final_path = Path(render_result["output_path"])
        else:
            require_premaster_approval(target_profile, context="queue_worker.process_job")
            render_result = self.processor.apply_mastering_chain(
                source_path,
                target_profile,
                output_path,
                override_bounds=False,
            )
            final_path = Path(render_result["output_path"])

        validated_path = validate_and_correct(final_path, target_profile)
        validated_path = self.workspace_manager.assert_in_workspace(validated_path, work_root)
        download_url = _upload_rendered_audio(Path(validated_path), job_id)
        workspace_archive_path = self.workspace_manager.complete_workspace(
            client_uuid,
            job_id,
            work_root,
            {
                "download_url": download_url,
                "output_path": str(validated_path),
                "match_score": job_payload.get("match_score"),
                "owner_mode": owner_mode,
            },
        )

        artifact = JobArtifact(
            job_id=job_id,
            client_uuid=client_uuid,
            source_path=str(source_path),
            output_path=str(validated_path),
            download_url=download_url,
            workspace_archive_path=str(workspace_archive_path),
        )

        completed_payload = {
            "job_id": artifact.job_id,
            "client_uuid": artifact.client_uuid,
            "status": "completed",
            "download_url": artifact.download_url,
            "output_path": artifact.output_path,
            "workspace_archive_path": artifact.workspace_archive_path,
            "owner_mode": owner_mode,
        }
        self.redis.set(self._status_key(job_id), "completed")
        self.redis.set(self._completed_key(job_id), _json_dumps(completed_payload))
        return artifact
