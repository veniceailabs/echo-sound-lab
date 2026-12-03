from __future__ import annotations

import json
import os
import tempfile
import uuid
from pathlib import Path
from typing import Any, Dict
from urllib.parse import urlparse

import boto3
import modal
import requests

from engine.analyzer import TrackAnalyzer
from engine.dsp_processor import PedalboardProcessor, VocalBusProcessor
from engine.mastering_governance import require_premaster_approval
from engine.profiles import get_profile
from engine.separator import DemucsSeparator
from utils.audio_io import load_audio_tensor, save_audio_tensor_as_wav


BASE_DIR = Path(__file__).resolve().parents[1]
RUNTIME_ROOT = Path(tempfile.gettempdir()) / "echo-sound-lab-modal"
RUNTIME_ROOT.mkdir(parents=True, exist_ok=True)

app = modal.App("esl-gpu-fallback")
esl_image = (
    modal.Image.debian_slim(python_version="3.10")
    .apt_install("ffmpeg")
    .pip_install_from_requirements(str(BASE_DIR / "requirements.txt"))
)


def _s3_client():
    return boto3.client(
        "s3",
        endpoint_url=os.getenv("ESL_S3_ENDPOINT"),
        aws_access_key_id=os.getenv("ESL_S3_ACCESS_KEY_ID"),
        aws_secret_access_key=os.getenv("ESL_S3_SECRET_ACCESS_KEY"),
        region_name=os.getenv("ESL_S3_REGION", "auto"),
    )


def _download_audio(audio_url: str, destination: Path) -> Path:
    destination.parent.mkdir(parents=True, exist_ok=True)
    if audio_url.startswith("s3://"):
        parsed = urlparse(audio_url)
        bucket = parsed.netloc
        key = parsed.path.lstrip("/")
        _s3_client().download_file(bucket, key, str(destination))
        return destination

    response = requests.get(audio_url, timeout=300)
    response.raise_for_status()
    destination.write_bytes(response.content)
    return destination


def _upload_audio(local_path: Path, job_id: str) -> str:
    bucket = os.getenv("ESL_S3_BUCKET")
    if not bucket:
        return local_path.as_uri()

    key = f"esl/modal/{job_id}/{local_path.name}"
    client = _s3_client()
    client.upload_file(str(local_path), bucket, key)
    endpoint = os.getenv("ESL_S3_ENDPOINT")
    if endpoint:
        return f"{endpoint.rstrip('/')}/{bucket}/{key}"
    return f"s3://{bucket}/{key}"


def _flatten_target_profile(profile_targets: Dict[str, Any], profile_name: str | None) -> Dict[str, Any]:
    selected_profile = get_profile(profile_name)
    merged = {**selected_profile, **(profile_targets or {})}
    if profile_name:
        merged["profile_name"] = profile_name
    return merged


@app.function(image=esl_image, gpu="T4")
def run_cloud_master(audio_url: str, profile_targets: Dict[str, Any], profile_name: str | None = None) -> Dict[str, Any]:
    job_id = str(profile_targets.get("job_id") or uuid.uuid4())
    merged_profile = _flatten_target_profile(profile_targets, profile_name)

    work_dir = RUNTIME_ROOT / job_id
    work_dir.mkdir(parents=True, exist_ok=True)
    source_path = _download_audio(audio_url, work_dir / "source.wav")
    output_path = work_dir / "cloud-master.wav"

    analyzer = TrackAnalyzer()
    processor = PedalboardProcessor()
    features = analyzer.extract_features(source_path)

    if profile_name:
        separator = DemucsSeparator()
        separation = separator.separate_stems(source_path, work_dir / "stems")
        vocals_waveform, _ = load_audio_tensor(separation.stem_paths["vocals"])
        instrumental_stems = {}
        for stem_name in ("drums", "bass", "other"):
            stem_waveform, _ = load_audio_tensor(separation.stem_paths[stem_name])
            instrumental_stems[stem_name] = stem_waveform
        vocal_processor = VocalBusProcessor(sample_rate=separation.sample_rate)
        processed_vocal = vocal_processor.process_vocal_stem(vocals_waveform, profile_name)
        require_premaster_approval(merged_profile, context="run_cloud_master")
        render_result = processor.sum_and_master(
            processed_vocal,
            instrumental_stems,
            merged_profile,
            output_path=output_path,
            override_bounds=False,
            sample_rate=separation.sample_rate,
        )
    else:
        require_premaster_approval(merged_profile, context="run_cloud_master")
        render_result = processor.apply_mastering_chain(
            source_path,
            merged_profile,
            output_path,
            override_bounds=False,
        )

    final_path = Path(render_result["output_path"])
    final_url = _upload_audio(final_path, job_id)
    return {
        "job_id": job_id,
        "status": "completed",
        "final_url": final_url,
        "output_path": str(final_path),
        "target_profile": merged_profile,
        "features": features,
    }
