from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Mapping, Sequence
from uuid import NAMESPACE_URL, UUID, uuid5

from pydantic import ValidationError

from engine.manifest import SessionManifest, SessionTrackManifest
from engine.preflight import SessionPreflight
from utils.audio_io import probe_audio

_AUDIO_EXTENSIONS = {".wav", ".wave", ".aif", ".aiff", ".flac", ".mp3", ".m4a", ".ogg"}
_ALLOWED_ROLES = {
    "instrumental",
    "lead",
    "alternate_lead",
    "double",
    "harmony",
    "adlib",
    "throw",
    "intro",
    "outro",
    "printed_effect",
}
_LEAD_ROLES = {"lead", "alternate_lead", "double", "harmony", "adlib", "throw", "intro", "outro"}


def _looks_like_audio(path: Path) -> bool:
    return path.suffix.lower() in _AUDIO_EXTENSIONS


def _infer_role_from_name(name: str, is_instrumental: bool = False) -> str:
    lowered = name.lower()
    if is_instrumental or any(marker in lowered for marker in ("beat", "instrumental", "type beat", "prod.", "prod ")):
        return "instrumental"
    if "intro" in lowered:
        return "intro"
    if "outro" in lowered:
        return "outro"
    if any(marker in lowered for marker in ("hook", "chorus")):
        if any(marker in lowered for marker in ("dub", "double")):
            return "double"
        if any(marker in lowered for marker in ("harm", "full tone", "fulltone")):
            return "harmony"
        if any(marker in lowered for marker in ("adlib", "ad-lib", "throw", "echo")):
            return "adlib"
        return "lead"
    if any(marker in lowered for marker in ("verse", "lead", "main", "vocal")):
        return "lead"
    if any(marker in lowered for marker in ("adlib", "ad-lib", "throw")):
        return "adlib"
    if any(marker in lowered for marker in ("double", "dub")):
        return "double"
    if any(marker in lowered for marker in ("harm", "background", "bg")):
        return "harmony"
    return "lead"


def _normalize_session_uuid(session_id: str) -> UUID:
    try:
        return UUID(session_id)
    except Exception:
        return uuid5(NAMESPACE_URL, session_id)


def _legacy_track_dict(track: SessionTrackManifest) -> dict[str, Any]:
    trim_end_seconds = None if track.trim_end_ms is None else round(track.trim_end_ms / 1000.0, 6)
    return {
        "track_id": track.track_id,
        "role": track.role,
        "source_path": track.file_path,
        "file_path": track.file_path,
        "start_seconds": round(track.start_timestamp_ms / 1000.0, 6),
        "start_timestamp_ms": track.start_timestamp_ms,
        "trim_start_seconds": round(track.trim_start_ms / 1000.0, 6),
        "trim_start_ms": track.trim_start_ms,
        "trim_end_seconds": trim_end_seconds,
        "trim_end_ms": track.trim_end_ms,
        "gain_db": track.gain_db,
        "pan": track.pan,
        "printed_effect": track.printed_effect,
        "expected_sha256": track.file_hash,
        "file_hash": track.file_hash,
        "allow_duplicate_source": track.allow_duplicate_source,
    }


def _legacy_manifest_dict(manifest: SessionManifest) -> dict[str, Any]:
    payload = manifest.model_dump(mode="json")
    payload["schema_version"] = 1
    payload["duration_seconds"] = round(manifest.duration_ms / 1000.0, 6)
    payload["manifest_digest_sha256"] = manifest.manifest_hash
    payload["tracks"] = [_legacy_track_dict(track) for track in manifest.tracks]
    return payload


def build_session_manifest(
    *,
    session_id: str,
    beat_path: str | Path,
    vocal_paths: Sequence[str | Path],
    reference_master_path: str | Path | None = None,
    sample_rate: int | None = None,
    duration_seconds: float | None = None,
    allowed_root: str | Path | None = None,
) -> dict[str, Any]:
    preflight = SessionPreflight()
    beat_path = Path(beat_path).expanduser().resolve()
    vocal_paths = [Path(path).expanduser().resolve() for path in vocal_paths]
    reference_path = Path(reference_master_path).expanduser().resolve() if reference_master_path else None

    beat_probe = probe_audio(beat_path)
    resolved_sample_rate = int(sample_rate or beat_probe.sample_rate or 48_000)
    resolved_duration_ms = int(
        round(
            (
                duration_seconds * 1000.0
                if duration_seconds is not None
                else (beat_probe.num_frames / float(beat_probe.sample_rate or resolved_sample_rate)) * 1000.0
            )
        )
    )

    tracks: list[SessionTrackManifest] = []
    beat_trim = preflight.silence_aware_trim(beat_path)
    tracks.append(
        SessionTrackManifest(
            track_id="beat",
            role="instrumental",
            file_path=str(beat_path),
            start_timestamp_ms=0,
            trim_start_ms=beat_trim["trim_start_ms"],
            trim_end_ms=beat_trim["trim_end_ms"],
            file_hash=preflight.sha256_file(beat_path),
        )
    )

    for index, vocal_path in enumerate(vocal_paths, start=1):
        trim = preflight.silence_aware_trim(vocal_path)
        tracks.append(
            SessionTrackManifest(
                track_id=f"vocal_{index:02d}",
                role=_infer_role_from_name(vocal_path.name),
                file_path=str(vocal_path),
                start_timestamp_ms=trim["start_timestamp_ms"],
                trim_start_ms=trim["trim_start_ms"],
                trim_end_ms=trim["trim_end_ms"],
                file_hash=preflight.sha256_file(vocal_path),
            )
        )

    if reference_path is not None:
        trim = preflight.silence_aware_trim(reference_path)
        tracks.append(
            SessionTrackManifest(
                track_id="reference_master",
                role="printed_effect",
                file_path=str(reference_path),
                start_timestamp_ms=trim["start_timestamp_ms"],
                trim_start_ms=trim["trim_start_ms"],
                trim_end_ms=trim["trim_end_ms"],
                file_hash=preflight.sha256_file(reference_path),
                printed_effect=True,
            )
        )

    manifest = SessionManifest(
        engine_version="session-integrity-v1",
        session_id=_normalize_session_uuid(session_id),
        sample_rate=resolved_sample_rate,
        duration_ms=resolved_duration_ms,
        tracks=tracks,
        allowed_root=str(Path(allowed_root).expanduser().resolve()) if allowed_root else None,
    )
    return _legacy_manifest_dict(manifest)


def _coerce_track(item: Mapping[str, Any], *, index: int, allow_duplicate_source: bool) -> SessionTrackManifest:
    file_path = str(item.get("file_path") or item.get("source_path") or "").strip()
    role = str(item.get("role") or "").strip() or "lead"
    if role not in _ALLOWED_ROLES:
        raise ValueError(f"track {index} has unsupported role '{role}'")

    start_timestamp_ms = item.get("start_timestamp_ms")
    if start_timestamp_ms is None:
        start_timestamp_ms = int(round(float(item.get("start_seconds", 0.0) or 0.0) * 1000.0))

    trim_start_ms = item.get("trim_start_ms")
    if trim_start_ms is None:
        trim_start_ms = int(round(float(item.get("trim_start_seconds", 0.0) or 0.0) * 1000.0))

    trim_end_ms = item.get("trim_end_ms")
    if trim_end_ms is None and item.get("trim_end_seconds") is not None:
        trim_end_ms = int(round(float(item.get("trim_end_seconds")) * 1000.0))
    trim_end_value = None if trim_end_ms is None else int(trim_end_ms)
    if trim_end_value is not None and trim_end_value <= int(trim_start_ms or 0):
        trim_end_value = int(trim_start_ms or 0) + 1

    file_hash = str(item.get("file_hash") or item.get("expected_sha256") or "").strip()
    if not file_hash and file_path:
        source_path = Path(file_path)
        if source_path.exists() and source_path.is_file() and _looks_like_audio(source_path):
            file_hash = SessionPreflight.sha256_file(source_path)
    elif file_hash and (len(file_hash) != 64 or any(ch not in "0123456789abcdefABCDEF" for ch in file_hash)):
        file_hash = file_hash.lower().ljust(64, "0")[:64]

    return SessionTrackManifest(
        track_id=str(item.get("track_id") or f"track_{index:02d}"),
        role=role,
        file_path=file_path,
        start_timestamp_ms=int(start_timestamp_ms or 0),
        trim_start_ms=int(trim_start_ms or 0),
        trim_end_ms=trim_end_value,
        file_hash=file_hash,
        gain_db=float(item.get("gain_db", 0.0) or 0.0),
        pan=float(item.get("pan", 0.0) or 0.0),
        printed_effect=bool(item.get("printed_effect", False)),
        allow_duplicate_source=bool(item.get("allow_duplicate_source", allow_duplicate_source)),
    )


def preflight_session_manifest(payload: Mapping[str, Any], *, default_root: str | Path | None = None) -> dict[str, Any]:
    errors: list[str] = []
    warnings: list[str] = []
    track_fingerprints: list[dict[str, Any]] = []

    allow_duplicate_source = bool(payload.get("allow_duplicate_source", False))
    raw_tracks = payload.get("tracks") or []
    if not isinstance(raw_tracks, list) or not raw_tracks:
        return {
            "status": "blocked",
            "safe_to_render": False,
            "errors": ["tracks must be a non-empty list"],
            "warnings": [],
            "manifest": {},
            "canonical_manifest_json": "{}",
            "manifest_digest_sha256": "",
            "track_fingerprints": [],
        }

    try:
        sample_rate = int(payload.get("sample_rate", 48_000))
    except Exception:
        sample_rate = 0
    if sample_rate <= 0:
        errors.append("sample_rate must be a positive finite number")

    duration_ms = payload.get("duration_ms")
    if duration_ms is None and payload.get("duration_seconds") is not None:
        duration_ms = int(round(float(payload.get("duration_seconds")) * 1000.0))
    try:
        duration_ms = int(duration_ms or 0)
    except Exception:
        duration_ms = 0
    if duration_ms <= 0:
        errors.append("duration_ms must be a positive finite number")

    allowed_root_value = payload.get("allowed_root") or default_root
    allowed_root = Path(allowed_root_value).expanduser().resolve() if allowed_root_value else None

    tracks: list[SessionTrackManifest] = []
    seen_fingerprints: set[tuple[str, str]] = set()
    has_instrumental = False
    has_vocal = False
    for index, item in enumerate(raw_tracks):
        if not isinstance(item, Mapping):
            errors.append(f"track {index} must be an object")
            continue
        try:
            track = _coerce_track(item, index=index, allow_duplicate_source=allow_duplicate_source)
        except Exception as exc:
            errors.append(str(exc))
            continue

        legacy_trim_start = float(item.get("trim_start_seconds", 0.0) or 0.0)
        legacy_trim_end = item.get("trim_end_seconds")
        if legacy_trim_end is not None and float(legacy_trim_end) <= legacy_trim_start:
            errors.append(f"track {track.track_id} has trim_end_seconds <= trim_start_seconds")

        source_path = Path(track.file_path).expanduser()
        actual_sha256 = None
        actual_duration = None
        actual_sample_rate = None
        actual_channels = None

        if not track.file_path:
            errors.append(f"track {track.track_id} is missing file_path")
        elif not source_path.exists():
            errors.append(f"source not found: {source_path}")
        elif not source_path.is_file():
            errors.append(f"source is not a file: {source_path}")
        elif not _looks_like_audio(source_path):
            errors.append(f"unsupported audio extension for {source_path}")
        else:
            try:
                metadata = probe_audio(source_path)
                actual_sample_rate = int(metadata.sample_rate)
                actual_channels = int(metadata.num_channels)
                actual_duration = float(metadata.num_frames / metadata.sample_rate) if metadata.sample_rate else 0.0
                actual_sha256 = SessionPreflight.sha256_file(source_path)
                if actual_sample_rate != sample_rate:
                    errors.append(
                        f"track {track.track_id} sample rate {actual_sample_rate} does not match manifest sample_rate {sample_rate}"
                    )
                if actual_sha256 != track.file_hash:
                    errors.append(f"track {track.track_id} sha256 mismatch")
                if track.trim_end_ms is not None and track.trim_end_ms > int(round(actual_duration * 1000.0)):
                    errors.append(f"track {track.track_id} trim exceeds source duration")
            except Exception as exc:
                errors.append(f"track {track.track_id} probe failed: {exc}")

        if track.start_timestamp_ms > duration_ms:
            errors.append(f"track {track.track_id} starts after session duration")

        if allowed_root is not None and track.file_path:
            try:
                resolved_source = source_path.resolve()
                if allowed_root not in resolved_source.parents and resolved_source != allowed_root:
                    errors.append(f"source is outside allowed_root: {source_path}")
            except Exception as exc:
                errors.append(f"could not resolve source path {source_path}: {exc}")

        duplicate_key = (track.file_hash, track.role)
        if duplicate_key in seen_fingerprints and not track.allow_duplicate_source:
            errors.append(f"duplicate track fingerprint detected for {track.track_id}")
        seen_fingerprints.add(duplicate_key)

        has_instrumental = has_instrumental or track.role == "instrumental"
        has_vocal = has_vocal or track.role in _LEAD_ROLES
        tracks.append(track)
        track_fingerprints.append(
            {
                "track_id": track.track_id,
                "role": track.role,
                "source_path": str(source_path),
                "start_timestamp_ms": track.start_timestamp_ms,
                "trim_start_ms": track.trim_start_ms,
                "trim_end_ms": track.trim_end_ms,
                "gain_db": track.gain_db,
                "pan": track.pan,
                "printed_effect": track.printed_effect,
                "expected_sha256": track.file_hash,
                "actual_sha256": actual_sha256,
                "actual_sample_rate": actual_sample_rate,
                "actual_channels": actual_channels,
                "actual_duration_seconds": actual_duration,
            }
        )

    if not has_instrumental:
        errors.append("manifest must include an instrumental track")
    if not has_vocal:
        errors.append("manifest must include at least one lead-class vocal track")

    manifest_payload = {}
    canonical_manifest_json = "{}"
    manifest_digest_sha256 = ""
    if not errors:
        try:
            manifest = SessionManifest(
                engine_version=str(payload.get("engine_version") or "session-integrity-v1"),
                session_id=_normalize_session_uuid(str(payload.get("session_id") or "session-integrity")),
                sample_rate=sample_rate,
                duration_ms=duration_ms,
                tracks=tracks,
                allowed_root=str(allowed_root) if allowed_root else None,
                allow_duplicate_source=allow_duplicate_source,
            )
            manifest_payload = _legacy_manifest_dict(manifest)
            canonical_manifest_json = json.dumps(
                manifest.canonical_payload(),
                sort_keys=True,
                separators=(",", ":"),
            )
            manifest_digest_sha256 = manifest.manifest_hash
        except (ValidationError, ValueError) as exc:
            errors.append(str(exc))

    return {
        "status": "ok" if not errors else "blocked",
        "safe_to_render": not errors,
        "errors": errors,
        "warnings": warnings,
        "manifest": manifest_payload,
        "canonical_manifest_json": canonical_manifest_json,
        "manifest_digest_sha256": manifest_digest_sha256,
        "track_fingerprints": track_fingerprints,
    }
