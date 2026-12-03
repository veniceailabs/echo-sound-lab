from __future__ import annotations

import json
import hashlib
import os
import tempfile
import shutil
import uuid
from pathlib import Path
from typing import Any, Dict, Optional
from urllib.parse import urlparse

from fastapi import BackgroundTasks, FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
import requests

from engine.analyzer import TrackAnalyzer
from engine.classifier import GenreClassifier, ReferenceMatcher
from engine.dsp_processor import PedalboardProcessor, VocalBusProcessor
from engine.llm_advisor import LocalOllamaAdvisor
from engine.memory import MixVault
from engine.product_analytics import ProductAnalytics
from engine.product_capabilities import list_capabilities, score_capabilities
from engine.market_readiness_plan import get_market_readiness_plan
from engine.premaster_checkpoint import build_premaster_checkpoint
from engine.release_benchmark import build_release_benchmark_report
from engine.release_audit import build_release_audit_report
from engine.release_readiness import get_release_readiness_report
from engine.proof_report import ProofReportBuilder
from engine.proof_trainer import ProofMixTrainer
from engine.profiles import get_profile
from engine.preflight import SessionPreflight
from engine.revision_manager import RevisionManager
from engine.separator import DemucsSeparator
from engine.export_packager import DistroPackager
from engine.queue_worker import WorkspaceManager
from engine.session_manager import SessionManager
from engine.session_manifest import build_session_manifest, preflight_session_manifest
from engine.validator import validate_and_correct
from utils.audio_io import load_audio_tensor, probe_audio, standardize_audio
from api.admin import router as admin_router
from api.billing import router as billing_router

try:
    import redis  # type: ignore
except Exception:  # pragma: no cover - optional dependency
    redis = None  # type: ignore

try:
    import boto3  # type: ignore
except Exception:  # pragma: no cover - optional dependency
    boto3 = None  # type: ignore


app = FastAPI(
    title="Echo Sound Lab Core API",
    version="1.0.0",
    description="Local-first deterministic audio processing API for Echo Sound Lab.",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "https://echo-sound-lab.vercel.app",
        "http://localhost:3000",
    ],
    allow_origin_regex=r"https://echo-sound-lab(-[a-z0-9-]+)?\.vercel\.app",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.include_router(billing_router)
app.include_router(admin_router)

OLLAMA_BASE_URL = os.getenv("ESL_OLLAMA_BASE_URL", "http://127.0.0.1:11434")
DEFAULT_OUTPUT_DIR = Path(
    os.getenv("ESL_OUTPUT_DIR", str(Path(tempfile.gettempdir()) / "echo-sound-lab-core" / "renders"))
)
DEFAULT_STEM_DIR = Path(
    os.getenv("ESL_STEM_DIR", str(Path(tempfile.gettempdir()) / "echo-sound-lab-core" / "stems"))
)
REDIS_STATUS_PREFIX = os.getenv("ESL_REDIS_STATUS_PREFIX", "esl:jobs:status:")
REDIS_COMPLETED_PREFIX = os.getenv("ESL_REDIS_COMPLETED_PREFIX", "esl:jobs:completed:")
MIX_VAULT = MixVault()
REFERENCE_MATCHER = ReferenceMatcher(vault=MIX_VAULT)
SESSION_MANAGER = SessionManager()
DISTRO_PACKAGER = DistroPackager()
WORKSPACE_MANAGER = WorkspaceManager()
PROOF_REPORT_BUILDER = ProofReportBuilder()
REVISION_MANAGER = RevisionManager()
PRODUCT_ANALYTICS = ProductAnalytics()
PROOF_MIX_TRAINER = ProofMixTrainer(vault=MIX_VAULT)
SESSION_PREFLIGHT = SessionPreflight()


class AnalyzeRequest(BaseModel):
    file_path: str = Field(..., description="Absolute path to the audio file to analyze.")
    stem_dir: Optional[str] = Field(
        default=None,
        description="Optional directory containing separated stems for vocal-forwardness analysis.",
    )
    profile_name: Optional[str] = Field(
        default=None,
        description="Optional engineer style profile to influence advisory notes.",
    )


class MasterRequest(BaseModel):
    file_path: Optional[str] = Field(
        default=None,
        description="Absolute path to the audio file to master.",
    )
    source_url: Optional[str] = Field(
        default=None,
        description="Remote audio URL or cloud storage URL to download before mastering.",
    )
    target_profile: Dict[str, Any] = Field(
        default_factory=dict,
        description="Target mastering profile, usually produced by the matcher.",
    )
    premaster_approved: bool = Field(
        default=False,
        description="Explicit confirmation that the premaster checkpoint has been approved before mastering begins.",
    )
    premaster_checkpoint_id: Optional[str] = Field(
        default=None,
        description="Optional approved premaster checkpoint identifier for auditability.",
    )
    premaster_approved_at: Optional[str] = Field(
        default=None,
        description="Optional timestamp recording when the artist approved the premaster checkpoint.",
    )
    premaster_snapshot: Dict[str, Any] = Field(
        default_factory=dict,
        description="Optional premaster checkpoint metrics and manifest data captured before mastering.",
    )
    mix_state: Dict[str, Any] = Field(
        default_factory=dict,
        description="Optional stem mix state containing volume, pan, mute, and solo data.",
    )
    profile_name: Optional[str] = Field(
        default=None,
        description="Optional engineer style profile to trigger stem-level vocal processing.",
    )
    auto_apply: bool = Field(
        default=True,
        description="When true, analyze, classify, apply, and validate in one pass.",
    )
    override_bounds: bool = Field(
        default=False,
        description="When true, bypass hard DSP bounds and surface warning flags.",
    )
    output_path: Optional[str] = Field(
        default=None,
        description="Optional output path for the first mastering pass.",
    )
    client_uuid: Optional[str] = Field(
        default=None,
        description="Optional client UUID for isolated workspaces.",
    )
    job_id: Optional[str] = Field(
        default=None,
        description="Optional job UUID for isolated workspaces.",
    )


class AcceptRequest(BaseModel):
    final_audio_stats: Dict[str, Any] = Field(
        default_factory=dict,
        description="The final metrics collected after export or save.",
    )
    applied_profile: Dict[str, Any] = Field(default_factory=dict)
    manual_slider_overrides: Dict[str, Any] = Field(default_factory=dict)
    genre_label: Optional[str] = Field(default=None)


class PremasterCheckpointRequest(BaseModel):
    file_path: Optional[str] = Field(
        default=None,
        description="Absolute path to the audio file to inspect before mastering.",
    )
    source_url: Optional[str] = Field(
        default=None,
        description="Remote audio URL or cloud storage URL to inspect before mastering.",
    )
    target_profile: Dict[str, Any] = Field(
        default_factory=dict,
        description="Target mastering profile associated with this premaster checkpoint.",
    )
    mix_state: Dict[str, Any] = Field(
        default_factory=dict,
        description="Optional mix-state snapshot used to compute the premaster manifest hash.",
    )
    profile_name: Optional[str] = Field(
        default=None,
        description="Optional profile name attached to the premaster checkpoint.",
    )


class ProofTrainerRequest(BaseModel):
    beat_path: str = Field(..., description="Absolute path to the beat or instrumental upload.")
    vocal_paths: list[str] = Field(..., description="Absolute paths to raw vocal print uploads.")
    output_path: Optional[str] = Field(default=None, description="Optional WAV output path.")
    reference_master_path: Optional[str] = Field(
        default=None,
        description="Optional mastered reference used for timing alignment.",
    )
    reference_style: Optional[str] = Field(
        default=None,
        description="Optional style hint, for example Drake/40 or Navy Blue.",
    )
    accept_to_vault: bool = Field(
        default=False,
        description="When true, immediately records the proof render as a learning example.",
    )
    session_manifest: Dict[str, Any] = Field(
        default_factory=dict,
        description="Optional versioned session manifest used for deterministic intake preflight.",
    )
    feedback: Dict[str, Any] = Field(default_factory=dict)


class ProofTrainerFeedbackRequest(BaseModel):
    report_path: str = Field(..., description="Path to a proof trainer JSON report.")
    feedback: Dict[str, Any] = Field(default_factory=dict)
    genre_label: str = Field(default="accepted_proof_mix")


class RevisionRequest(BaseModel):
    job_id: str
    request_text: str
    client_uuid: Optional[str] = None
    change_log: Dict[str, Any] = Field(default_factory=dict)


class EventRequest(BaseModel):
    event_name: str
    payload: Dict[str, Any] = Field(default_factory=dict)
    session_id: Optional[str] = None


class UploadValidationRequest(BaseModel):
    file_path: str
    min_sample_rate: int = 44_100
    max_sample_rate: int = 192_000
    max_duration_seconds: float = 60 * 60


class SessionSaveRequest(BaseModel):
    job_id: str = Field(..., description="Stable local job/session identifier.")
    audio_paths: Dict[str, Any] = Field(default_factory=dict)
    dsp_state: Dict[str, Any] = Field(default_factory=dict)


class SessionRecoverRequest(BaseModel):
    job_id: Optional[str] = Field(default=None)


class SessionRecoveryAckRequest(BaseModel):
    job_id: str = Field(..., description="Job/session identifier whose ghost save was restored.")


class ReleaseMetadataRequest(BaseModel):
    artist_name: str = Field(default="Echo Sound Lab Artist")
    track_title: str = Field(default="Mastered Track")
    notes_text: str = Field(default="Created with Echo Sound Lab.")
    applied_profile: Dict[str, Any] = Field(
        default_factory=dict,
        description="The DSP profile that was actually used.",
    )
    manual_slider_overrides: Dict[str, Any] = Field(
        default_factory=dict,
        description="Any manual slider overrides the user applied.",
    )
    genre_label: Optional[str] = Field(
        default=None,
        description="Optional genre label attached to the export event.",
    )


def _redis_client():
    if redis is None:
        return None
    redis_url = os.getenv("ESL_REDIS_URL")
    redis_host = os.getenv("ESL_REDIS_HOST", "127.0.0.1")
    redis_port = int(os.getenv("ESL_REDIS_PORT", "6379"))
    redis_db = int(os.getenv("ESL_REDIS_DB", "0"))
    if redis_url:
        return redis.Redis.from_url(redis_url, decode_responses=True)
    return redis.Redis(host=redis_host, port=redis_port, db=redis_db, decode_responses=True)


def _s3_client():
    if boto3 is None:
        raise RuntimeError("boto3 is not installed")
    return boto3.client(
        "s3",
        endpoint_url=os.getenv("ESL_S3_ENDPOINT"),
        aws_access_key_id=os.getenv("ESL_S3_ACCESS_KEY_ID"),
        aws_secret_access_key=os.getenv("ESL_S3_SECRET_ACCESS_KEY"),
        region_name=os.getenv("ESL_S3_REGION", "auto"),
    )


def _resolve_audio_source(request: MasterRequest) -> Path:
    if request.file_path:
        source = Path(request.file_path)
        if source.exists():
            return source
        raise FileNotFoundError(f"Audio file not found: {source}")

    if not request.source_url:
        raise ValueError("Either file_path or source_url must be provided.")

    source_url = request.source_url
    work_root = Path(tempfile.gettempdir()) / "echo-sound-lab-core" / "incoming"
    work_root.mkdir(parents=True, exist_ok=True)
    digest = hashlib.sha256(source_url.encode("utf-8")).hexdigest()[:24]
    local_path = work_root / f"master-{digest}.wav"

    if source_url.startswith("s3://"):
        parsed = urlparse(source_url)
        _s3_client().download_file(parsed.netloc, parsed.path.lstrip("/"), str(local_path))
        return local_path

    response = requests.get(source_url, timeout=300)
    response.raise_for_status()
    local_path.write_bytes(response.content)
    return local_path


def _persist_upload(upload: UploadFile, target_path: Path) -> Path:
    target_path.parent.mkdir(parents=True, exist_ok=True)
    with target_path.open("wb") as handle:
        shutil.copyfileobj(upload.file, handle)
    try:
        upload.file.close()
    except Exception:
        pass
    return target_path


def _build_proof_trainer_preflight(
    *,
    beat_path: Path,
    vocal_paths: list[str | Path],
    reference_path: Path | None,
    session_manifest_json: str = "",
) -> Dict[str, Any]:
    duplicate_report = SESSION_PREFLIGHT.detect_duplicates(vocal_paths)
    unique_vocal_paths = [str(path) for path in duplicate_report["unique_files"]]
    if not unique_vocal_paths:
        raise HTTPException(status_code=422, detail="No unique vocal files remained after duplicate detection.")

    if session_manifest_json:
        session_manifest = json.loads(session_manifest_json)
    else:
        session_manifest = build_session_manifest(
            session_id=beat_path.stem,
            beat_path=beat_path,
            vocal_paths=unique_vocal_paths,
            reference_master_path=reference_path,
        )

    preflight = preflight_session_manifest(session_manifest)
    preflight["warnings"] = list(preflight.get("warnings", [])) + duplicate_report["warnings"]
    preflight["duplicate_report"] = {
        "duplicates": duplicate_report["duplicates"],
        "correlated_duplicates": duplicate_report.get("correlated_duplicates", []),
        "polarity_warnings": duplicate_report.get("polarity_warnings", []),
        "unique_count": len(unique_vocal_paths),
        "submitted_count": len(list(vocal_paths)),
    }
    preflight["input_summary"] = {
        "beat_path": str(beat_path),
        "reference_path": str(reference_path) if reference_path else None,
        "vocal_paths": unique_vocal_paths,
    }
    return preflight


@app.get("/health")
def health() -> Dict[str, str]:
    return {"status": "ok", "service": "echo-sound-lab-core"}


@app.get("/api/v1/health")
def api_health() -> Dict[str, str]:
    return {"status": "online", "engine": "m2-pro"}


@app.post("/api/v1/session/save")
def save_session(request: SessionSaveRequest) -> Dict[str, Any]:
    try:
        session = SESSION_MANAGER.save_session(request.job_id, request.audio_paths, request.dsp_state)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Session save failed: {exc}") from exc
    return {"status": "saved", "session": session}


@app.get("/api/v1/session/load/{job_id}")
def load_session(job_id: str) -> Dict[str, Any]:
    try:
        session = SESSION_MANAGER.load_session(job_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Session load failed: {exc}") from exc
    return {"status": "loaded", "session": session}


@app.patch("/api/v1/session/autosave")
def autosave_session(request: SessionSaveRequest) -> Dict[str, Any]:
    try:
        session = SESSION_MANAGER.autosave_session(request.job_id, request.audio_paths, request.dsp_state)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Session autosave failed: {exc}") from exc
    return {"status": "autosaved", "session": session}


@app.get("/api/v1/session/recover")
def recover_session(job_id: Optional[str] = None) -> Dict[str, Any]:
    try:
        session = SESSION_MANAGER.recover_session(job_id)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Session recovery check failed: {exc}") from exc
    return {"status": "available" if session else "empty", "session": session}


@app.post("/api/v1/session/recover/ack")
def acknowledge_recovery(request: SessionRecoveryAckRequest) -> Dict[str, Any]:
    try:
        SESSION_MANAGER.mark_ghost_restored(request.job_id)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Session recovery acknowledgement failed: {exc}") from exc
    return {"status": "acknowledged", "job_id": request.job_id}


@app.get("/api/v1/product/capabilities")
def product_capabilities() -> Dict[str, Any]:
    return {
        "status": "ok",
        "summary": score_capabilities(),
        "capabilities": list_capabilities(),
    }


@app.get("/api/v1/product/readiness")
def product_readiness() -> Dict[str, Any]:
    return {
        "status": "ok",
        "readiness": get_release_readiness_report(score_capabilities()),
    }


@app.get("/api/v1/product/market-readiness-plan")
def product_market_readiness_plan() -> Dict[str, Any]:
    return {
        "status": "ok",
        "plan": get_market_readiness_plan(),
    }


@app.get("/api/v1/product/release-audit")
def product_release_audit() -> Dict[str, Any]:
    return {
        "status": "ok",
        "audit": build_release_audit_report(),
    }


@app.get("/api/v1/product/release-benchmark")
def product_release_benchmark() -> Dict[str, Any]:
    return {
        "status": "ok",
        "benchmark": build_release_benchmark_report(),
    }


@app.post("/api/v1/session/preflight")
def session_preflight(request: Dict[str, Any]) -> Dict[str, Any]:
    return preflight_session_manifest(request)


@app.get("/api/v1/product/proof/{job_id}")
def product_proof(job_id: str) -> Dict[str, Any]:
    try:
        session = SESSION_MANAGER.load_session(job_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    before_metrics = (session.get("dsp_state") or {}).get("before_metrics") or {}
    after_metrics = (session.get("dsp_state") or {}).get("after_metrics") or {}
    proof = (session.get("dsp_state") or {}).get("proof_report")
    if not proof:
        proof = PROOF_REPORT_BUILDER.build(before_metrics, after_metrics)
    return {
        "status": "ok",
        "job_id": job_id,
        "proof_report": proof,
        "session": session,
    }


@app.get("/api/v1/product/revisions/{job_id}")
def product_revisions(job_id: str) -> Dict[str, Any]:
    return {"status": "ok", "job_id": job_id, "revisions": REVISION_MANAGER.list_revisions(job_id)}


@app.post("/api/v1/product/revision")
def product_revision(request: RevisionRequest) -> Dict[str, Any]:
    revision = REVISION_MANAGER.create_revision(
        request.job_id,
        request.request_text,
        client_uuid=request.client_uuid,
        change_log=request.change_log,
    )
    return {"status": "created", "revision": revision}


@app.post("/api/v1/product/event")
def product_event(request: EventRequest) -> Dict[str, Any]:
    event = PRODUCT_ANALYTICS.record_event(request.event_name, request.payload, session_id=request.session_id)
    return {"status": "recorded", "event": event}


@app.get("/api/v1/product/analytics")
def product_analytics() -> Dict[str, Any]:
    return {"status": "ok", "analytics": PRODUCT_ANALYTICS.funnel()}


@app.post("/api/v1/product/validate-upload")
def validate_upload(request: UploadValidationRequest) -> Dict[str, Any]:
    try:
        metadata = probe_audio(request.file_path)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Upload validation failed: {exc}") from exc

    warnings = []
    if metadata.sample_rate < request.min_sample_rate:
        warnings.append("Sample rate is below the recommended floor")
    if metadata.sample_rate > request.max_sample_rate:
        warnings.append("Sample rate is above the supported ceiling")
    duration_seconds = metadata.num_frames / metadata.sample_rate if metadata.sample_rate else 0.0
    if duration_seconds > request.max_duration_seconds:
        warnings.append("File duration exceeds the supported length")

    standardized = standardize_audio(request.file_path)
    return {
        "status": "ok",
        "validated": True,
        "metadata": {
            "sample_rate": metadata.sample_rate,
            "num_channels": metadata.num_channels,
            "num_frames": metadata.num_frames,
            "bits_per_sample": metadata.bits_per_sample,
            "duration_seconds": duration_seconds,
        },
        "standardized_path": str(standardized.output_path),
        "warnings": warnings,
    }


@app.get("/api/status")
def job_status(jobId: str) -> Dict[str, Any]:
    client = _redis_client()
    if client is None:
        raise HTTPException(status_code=503, detail="Job status store unavailable")

    completed = client.get(f"{REDIS_COMPLETED_PREFIX}{jobId}")
    if completed:
        return json.loads(completed)

    status = client.get(f"{REDIS_STATUS_PREFIX}{jobId}") or "queued"
    return {"job_id": jobId, "status": status}


@app.post("/api/v1/process/analyze")
def process_analyze(request: AnalyzeRequest) -> Dict[str, Any]:
    source = Path(request.file_path)
    if not source.exists():
        raise HTTPException(status_code=404, detail=f"Audio file not found: {source}")

    analyzer = TrackAnalyzer()
    classifier = GenreClassifier()
    advisor = LocalOllamaAdvisor(base_url=OLLAMA_BASE_URL)

    try:
        features = analyzer.extract_features(source)
        loudness = analyzer.measure_loudness(source)
        genre = classifier.predict_genre(features)
        target_profile = REFERENCE_MATCHER.get_target_profile(genre, features)
        stem_analysis = analyzer.analyze_stems(request.stem_dir) if request.stem_dir else None
        warning_flags = []
        if float(loudness["true_peak_db"]) > -1.0:
            warning_flags.append("True Peak is above -1.0 dBFS")
        if float(loudness["integrated_lufs"]) > float(target_profile.get("target_lufs", -14.0)) + 3.0:
            warning_flags.append("Integrated loudness is hotter than the target profile by more than 3 LU")
        producer_notes = advisor.generate_producer_notes(
            {
                "genre": genre,
                "features": features,
                "loudness": loudness,
                "target_profile": target_profile,
                "stem_analysis": stem_analysis,
            },
            warning_flags,
        )
        PRODUCT_ANALYTICS.record_event(
            "analyze",
            {"file_path": str(source), "genre": genre, "target_profile": target_profile},
            session_id=request.stem_dir,
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Analysis failed: {exc}") from exc

    return {
        "file_path": str(source),
        "genre": genre,
        "target_profile": target_profile,
        "features": features,
        "loudness": loudness,
        "stem_analysis": stem_analysis,
        "producer_notes": producer_notes,
    }


@app.post("/api/v1/process/master")
def process_master(request: MasterRequest) -> Dict[str, Any]:
    analyzer = TrackAnalyzer()
    classifier = GenreClassifier()
    processor = PedalboardProcessor()
    profile_name = request.profile_name or request.target_profile.get("profile_name")
    selected_profile = get_profile(profile_name)

    if request.auto_apply and not request.premaster_approved:
        detail = "Premaster approval is required before mastering can begin."
        if request.premaster_checkpoint_id:
            detail = f"{detail} checkpoint_id={request.premaster_checkpoint_id}"
        raise HTTPException(status_code=422, detail=detail)

    try:
        source = _resolve_audio_source(request)
        client_uuid, job_uuid, workspace = WORKSPACE_MANAGER.create_workspace(request.client_uuid, request.job_id)
        sandbox_source = workspace / source.name
        if source.resolve() != sandbox_source.resolve():
            shutil.copy2(source, sandbox_source)
        source = WORKSPACE_MANAGER.assert_in_workspace(sandbox_source, workspace)
        features = analyzer.extract_features(source)
        before_metrics = analyzer.measure_loudness(source)
        genre = classifier.predict_genre(features)
        derived_profile = REFERENCE_MATCHER.get_target_profile(genre, features)
        target_profile = {**derived_profile, **selected_profile, **(request.target_profile or {})}
        if profile_name:
            target_profile["profile_name"] = profile_name
        target_profile["premaster_approved"] = bool(request.premaster_approved)
        if request.premaster_checkpoint_id:
            target_profile["premaster_checkpoint_id"] = request.premaster_checkpoint_id
        if request.premaster_approved_at:
            target_profile["premaster_approved_at"] = request.premaster_approved_at
        if request.premaster_snapshot:
            target_profile["premaster_snapshot"] = request.premaster_snapshot

        if not request.auto_apply:
            return {
                "file_path": str(source),
                "auto_apply": False,
                "genre": genre,
                "target_profile": target_profile,
                "features": features,
                "before_metrics": before_metrics,
                "profile_name": profile_name,
                "warning_flag": [],
            }

        initial_output = workspace / "renders" / f"{source.stem}.mastered.wav"
        initial_output.parent.mkdir(parents=True, exist_ok=True)
        if profile_name:
            separator = DemucsSeparator()
            separation_dir = workspace / "stems" / source.stem
            separation = separator.separate_stems(source, separation_dir)
            vocals_waveform, _ = load_audio_tensor(separation.stem_paths["vocals"])
            instrumental_stems = {}
            for stem_name in ("drums", "bass", "other"):
                stem_waveform, _ = load_audio_tensor(separation.stem_paths[stem_name])
                instrumental_stems[stem_name] = stem_waveform

            vocal_processor = VocalBusProcessor(sample_rate=separation.sample_rate)
            processed_vocal = vocal_processor.process_vocal_stem(vocals_waveform, profile_name)
            render_result = processor.sum_and_master(
                processed_vocal,
                instrumental_stems,
                target_profile,
                mix_state=request.mix_state,
                output_path=initial_output,
                override_bounds=request.override_bounds,
                sample_rate=separation.sample_rate,
            )
        else:
            render_result = processor.apply_mastering_chain(
                source,
                target_profile,
                initial_output,
                override_bounds=request.override_bounds,
            )
        initial_render = render_result["output_path"]
        warning_flag = list(render_result.get("warning_flag", []))
        validated_render = validate_and_correct(initial_render, target_profile)
        validated_render = WORKSPACE_MANAGER.assert_in_workspace(validated_render, workspace)
        after_metrics = analyzer.measure_loudness(validated_render)
        proof_report = PROOF_REPORT_BUILDER.build(before_metrics, after_metrics)
        archive_path = WORKSPACE_MANAGER.complete_workspace(
            client_uuid,
            job_uuid,
            workspace,
            {
                "status": "completed",
                "match_score": after_metrics.get("overall_match_score") if isinstance(after_metrics, dict) else None,
                "profile_name": profile_name,
                "output_path": str(validated_render),
                "proof_report": proof_report,
            },
            cleanup=True,
        )
        PRODUCT_ANALYTICS.record_event(
            "master",
            {
                "job_id": job_uuid,
                "client_uuid": client_uuid,
                "profile_name": profile_name,
                "proof_report": proof_report,
            },
            session_id=job_uuid,
        )
    except HTTPException:
        raise
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Mastering failed: {exc}") from exc

    response = {
        "file_path": str(source),
        "auto_apply": True,
        "genre": genre,
        "profile_name": profile_name,
        "initial_output_path": str(initial_render),
        "final_output_path": str(validated_render),
        "before_metrics": before_metrics,
        "after_metrics": after_metrics,
        "target_profile": target_profile,
        "warning_flag": warning_flag,
        "mix_state": request.mix_state,
        "mix_report": render_result.get("mix_report", {}),
        "sidechain_report": render_result.get("sidechain_report", {}),
    }
    job_id = job_uuid
    SESSION_MANAGER.save_session(
        job_id,
        {
            "source": str(source),
            "initial_output_path": str(initial_render),
            "final_output_path": str(validated_render),
            "workspace_archive_path": str(archive_path),
        },
        {
            "client_uuid": client_uuid,
            "genre": genre,
            "profile_name": profile_name,
            "target_profile": target_profile,
            "before_metrics": before_metrics,
            "after_metrics": after_metrics,
            "proof_report": proof_report,
            "warning_flag": warning_flag,
        },
    )
    SESSION_MANAGER.update_session(
        job_id,
        {
            "client_uuid": client_uuid,
            "workspace_archive_path": str(archive_path),
            "proof_report": proof_report,
        },
    )
    response["job_id"] = job_id
    response["client_uuid"] = client_uuid
    response["workspace_archive_path"] = str(archive_path)
    response["proof_report"] = proof_report
    return response


@app.post("/api/v1/process/premaster-checkpoint")
def process_premaster_checkpoint(request: PremasterCheckpointRequest) -> Dict[str, Any]:
    try:
        master_request = MasterRequest(
            file_path=request.file_path,
            source_url=request.source_url,
            target_profile=request.target_profile,
            mix_state=request.mix_state,
            profile_name=request.profile_name,
            auto_apply=False,
        )
        source = _resolve_audio_source(master_request)
        checkpoint = build_premaster_checkpoint(
            source,
            target_profile=request.target_profile,
            mix_state=request.mix_state,
            profile_name=request.profile_name,
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Premaster checkpoint failed: {exc}") from exc

    return {
        "status": "ok",
        "checkpoint": checkpoint,
    }


@app.get("/api/v1/process/download/{job_id}")
def process_download(
    job_id: str,
    artist_name: str = "Echo Sound Lab Artist",
    track_title: str = "Mastered Track",
    notes_text: str = "Created with Echo Sound Lab.",
) -> FileResponse:
    try:
        session = SESSION_MANAGER.load_session(job_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    if session.get("payment_status") != "paid":
        raise HTTPException(status_code=402, detail="Payment required before release archive download")

    audio_paths = session.get("audio_paths") or {}
    vault_archive = session.get("workspace_archive_path") or audio_paths.get("workspace_archive_path")
    if vault_archive and Path(vault_archive).exists():
        return FileResponse(
            Path(vault_archive),
            media_type="application/zip",
            filename=Path(vault_archive).name,
        )
    master_path = (
        audio_paths.get("final_output_path")
        or audio_paths.get("master_wav_path")
        or audio_paths.get("mastered")
        or audio_paths.get("source")
    )
    if not master_path:
        raise HTTPException(status_code=404, detail="No master audio path is stored for this session")

    try:
        archive_path = DISTRO_PACKAGER.create_release_archive(
            master_path,
            artist_name=artist_name,
            track_title=track_title,
            notes_text=notes_text,
        )
        SESSION_MANAGER.update_session(
            job_id,
            {
                "release_metadata": {
                    "artist_name": artist_name,
                    "track_title": track_title,
                    "notes_text": notes_text,
                },
                "last_export_archive": str(archive_path),
            },
        )
        PRODUCT_ANALYTICS.record_event(
            "export",
            {
                "job_id": job_id,
                "archive_path": str(archive_path),
                "artist_name": artist_name,
                "track_title": track_title,
            },
            session_id=job_id,
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Release archive failed: {exc}") from exc

    return FileResponse(
        archive_path,
        media_type="application/zip",
        filename=archive_path.name,
    )


@app.post("/api/v1/process/accept")
def process_accept(request: AcceptRequest, background_tasks: BackgroundTasks) -> Dict[str, Any]:
    try:
        final_stats = dict(request.final_audio_stats or {})
        applied_profile = dict(request.applied_profile or {})
        manual_overrides = dict(request.manual_slider_overrides or {})
        genre_label = request.genre_label or final_stats.get("genre_label") or applied_profile.get("matched_genre")
        score = (
            final_stats.get("overall_match_score")
            or final_stats.get("final_match_score")
            or final_stats.get("score")
        )
        mix_id = MIX_VAULT.record_mix(
            final_stats,
            applied_profile,
            manual_tweaks=manual_overrides,
            score=float(score) if score is not None else None,
            genre_label=str(genre_label) if genre_label is not None else None,
            learning_status="promoted",
            consent_state="approved",
            source_kind="approved_mix",
            lineage={"source": "process_accept"},
            promotion_notes="user approved final mix",
        )
        background_tasks.add_task(REFERENCE_MATCHER.rebuild_index)
        PRODUCT_ANALYTICS.record_event(
            "checkout",
            {
                "mix_id": mix_id,
                "genre_label": genre_label,
                "score": float(score) if score is not None else None,
            },
            session_id=str(mix_id),
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Telemetry accept failed: {exc}") from exc

    return {
        "status": "accepted",
        "mix_id": mix_id,
        "genre_label": genre_label,
        "queued_rebuild": True,
    }


@app.post("/api/v1/proof-trainer/render")
def proof_trainer_render(request: ProofTrainerRequest, background_tasks: BackgroundTasks) -> Dict[str, Any]:
    try:
        beat_path = Path(request.beat_path)
        if not beat_path.exists():
            raise FileNotFoundError(f"Beat file not found: {beat_path}")
        for vocal_path in request.vocal_paths:
            source = Path(vocal_path)
            if not source.exists():
                raise FileNotFoundError(f"Vocal file not found: {source}")
        reference_path = Path(request.reference_master_path) if request.reference_master_path else None
        if reference_path and not reference_path.exists():
            raise FileNotFoundError(f"Reference master not found: {reference_path}")
        preflight = _build_proof_trainer_preflight(
            beat_path=beat_path,
            vocal_paths=request.vocal_paths,
            reference_path=reference_path,
            session_manifest_json=json.dumps(dict(request.session_manifest or {})) if request.session_manifest else "",
        )
        if not preflight["safe_to_render"]:
            raise HTTPException(status_code=422, detail={"message": "Session manifest failed preflight", "preflight": preflight})
        unique_vocal_paths = list(preflight.get("input_summary", {}).get("vocal_paths", []))

        output_path = (
            Path(request.output_path)
            if request.output_path
            else DEFAULT_OUTPUT_DIR / f"proof-trainer-{uuid.uuid4().hex[:12]}.wav"
        )
        result = PROOF_MIX_TRAINER.render_proof(
            beat_path=beat_path,
            vocal_paths=unique_vocal_paths,
            output_path=output_path,
            reference_path=reference_path,
            reference_style=request.reference_style,
            accept_to_vault=request.accept_to_vault,
            feedback=request.feedback,
            session_manifest=preflight["manifest"],
        )
        if request.accept_to_vault:
            background_tasks.add_task(REFERENCE_MATCHER.rebuild_index)
        PRODUCT_ANALYTICS.record_event(
            "proof_trainer_render",
            {
                "output_path": str(result.output_path),
                "reference_path": str(reference_path) if reference_path else None,
                "selected_vocal_count": len(result.selected_vocals),
                "missing_parts": result.missing_parts,
                "mix_vault_id": result.mix_vault_id,
            },
            session_id=str(result.mix_vault_id or result.output_path),
        )
    except HTTPException:
        raise
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Proof trainer render failed: {exc}") from exc

    return {"status": "rendered", "result": result.to_dict(), "session_preflight": preflight}


@app.post("/api/v1/proof-trainer/preflight-upload")
def proof_trainer_preflight_upload(
    beat: UploadFile = File(...),
    vocal_files: list[UploadFile] = File(...),
    reference_master: UploadFile | None = File(None),
    session_manifest_json: str = Form(default=""),
) -> Dict[str, Any]:
    try:
        with tempfile.TemporaryDirectory(prefix="esl-proof-preflight-") as temp_dir:
            temp_root = Path(temp_dir)
            beat_path = _persist_upload(beat, temp_root / "beat" / (beat.filename or "beat.wav"))
            uploaded_vocals = [
                _persist_upload(
                    item,
                    temp_root / "vocals" / f"{index:02d}-{item.filename or f'vocal-{index}.wav'}",
                )
                for index, item in enumerate(vocal_files, start=1)
            ]
            reference_path = None
            if reference_master is not None:
                reference_path = _persist_upload(
                    reference_master,
                    temp_root / "reference" / (reference_master.filename or "reference.wav"),
                )
            preflight = _build_proof_trainer_preflight(
                beat_path=beat_path,
                vocal_paths=uploaded_vocals,
                reference_path=reference_path,
                session_manifest_json=session_manifest_json,
            )
    except HTTPException:
        raise
    except json.JSONDecodeError as exc:
        raise HTTPException(status_code=400, detail=f"Invalid session manifest JSON: {exc}") from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Proof trainer preflight failed: {exc}") from exc

    return {"status": "ok", "session_preflight": preflight}


@app.post("/api/v1/proof-trainer/render-upload")
def proof_trainer_render_upload(
    background_tasks: BackgroundTasks,
    beat: UploadFile = File(...),
    vocal_files: list[UploadFile] = File(...),
    reference_master: UploadFile | None = File(None),
    output_path: str | None = Form(default=None),
    reference_style: str | None = Form(default=None),
    accept_to_vault: bool = Form(default=False),
    session_manifest_json: str = Form(default=""),
    feedback_json: str = Form(default="{}"),
) -> Dict[str, Any]:
    try:
        feedback = json.loads(feedback_json or "{}")
        with tempfile.TemporaryDirectory(prefix="esl-proof-trainer-") as temp_dir:
            temp_root = Path(temp_dir)
            beat_path = _persist_upload(beat, temp_root / "beat" / (beat.filename or "beat.wav"))
            uploaded_vocals = [
                _persist_upload(
                    item,
                    temp_root / "vocals" / f"{index:02d}-{item.filename or f'vocal-{index}.wav'}",
                )
                for index, item in enumerate(vocal_files, start=1)
            ]
            reference_path = None
            if reference_master is not None:
                reference_path = _persist_upload(
                    reference_master,
                    temp_root / "reference" / (reference_master.filename or "reference.wav"),
                )
            preflight = _build_proof_trainer_preflight(
                beat_path=beat_path,
                vocal_paths=uploaded_vocals,
                reference_path=reference_path,
                session_manifest_json=session_manifest_json,
            )
            if not preflight["safe_to_render"]:
                raise HTTPException(
                    status_code=422,
                    detail={"message": "Session manifest failed preflight", "preflight": preflight},
                )
            unique_uploaded_vocals = list(preflight.get("input_summary", {}).get("vocal_paths", []))

            resolved_output = (
                Path(output_path)
                if output_path
                else DEFAULT_OUTPUT_DIR / f"proof-trainer-{uuid.uuid4().hex[:12]}.wav"
            )
            result = PROOF_MIX_TRAINER.render_proof(
                beat_path=beat_path,
                vocal_paths=unique_uploaded_vocals,
                output_path=resolved_output,
                reference_path=reference_path,
                reference_style=reference_style,
                accept_to_vault=accept_to_vault,
                feedback=feedback,
                session_manifest=preflight["manifest"],
            )
            if accept_to_vault:
                background_tasks.add_task(REFERENCE_MATCHER.rebuild_index)
            PRODUCT_ANALYTICS.record_event(
                "proof_trainer_render_upload",
                {
                    "output_path": str(result.output_path),
                    "reference_path": str(reference_path) if reference_path else None,
                    "selected_vocal_count": len(result.selected_vocals),
                    "missing_parts": result.missing_parts,
                    "mix_vault_id": result.mix_vault_id,
                },
                session_id=str(result.mix_vault_id or result.output_path),
            )
    except HTTPException:
        raise
    except json.JSONDecodeError as exc:
        raise HTTPException(status_code=400, detail=f"Invalid feedback JSON: {exc}") from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Proof trainer upload render failed: {exc}") from exc

    return {"status": "rendered", "result": result.to_dict(), "session_preflight": preflight}


@app.post("/api/v1/proof-trainer/feedback")
def proof_trainer_feedback(request: ProofTrainerFeedbackRequest, background_tasks: BackgroundTasks) -> Dict[str, Any]:
    try:
        mix_id = PROOF_MIX_TRAINER.accept_feedback(
            request.report_path,
            feedback=request.feedback,
            genre_label=request.genre_label,
        )
        background_tasks.add_task(REFERENCE_MATCHER.rebuild_index)
        PRODUCT_ANALYTICS.record_event(
            "proof_trainer_feedback",
            {
                "mix_id": mix_id,
                "genre_label": request.genre_label,
                "feedback": request.feedback,
            },
            session_id=str(mix_id),
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Proof trainer feedback failed: {exc}") from exc

    return {"status": "accepted", "mix_id": mix_id, "queued_rebuild": True}
