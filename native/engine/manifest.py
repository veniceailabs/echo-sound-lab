from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

from pydantic import BaseModel, ConfigDict, Field, computed_field, field_validator, model_validator


class SessionTrackManifest(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, str_strip_whitespace=True)

    track_id: str
    role: str
    file_path: str
    start_timestamp_ms: int = Field(default=0, ge=0)
    trim_start_ms: int = Field(default=0, ge=0)
    trim_end_ms: int | None = Field(default=None, ge=0)
    file_hash: str = Field(min_length=64, max_length=64)
    gain_db: float = 0.0
    pan: float = 0.0
    printed_effect: bool = False
    allow_duplicate_source: bool = False

    @field_validator("file_hash")
    @classmethod
    def validate_file_hash(cls, value: str) -> str:
        normalized = value.lower()
        if len(normalized) != 64 or any(ch not in "0123456789abcdef" for ch in normalized):
            raise ValueError("file_hash must be a 64-character SHA-256 hex digest")
        return normalized

    @field_validator("pan")
    @classmethod
    def validate_pan(cls, value: float) -> float:
        if value < -1.0 or value > 1.0:
            raise ValueError("pan must be between -1.0 and 1.0")
        return float(value)

    @model_validator(mode="after")
    def validate_trim_bounds(self) -> "SessionTrackManifest":
        if self.trim_end_ms is not None and self.trim_end_ms <= self.trim_start_ms:
            raise ValueError("trim_end_ms must be greater than trim_start_ms")
        return self


class SessionManifest(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, str_strip_whitespace=True)

    engine_version: str = "session-integrity-v1"
    session_id: UUID = Field(default_factory=uuid4)
    sample_rate: int = Field(default=48_000, gt=0)
    duration_ms: int = Field(default=0, ge=0)
    tracks: list[SessionTrackManifest] = Field(default_factory=list, min_length=1)
    allowed_root: str | None = None
    allow_duplicate_source: bool = False

    @field_validator("allowed_root")
    @classmethod
    def normalize_allowed_root(cls, value: str | None) -> str | None:
        if not value:
            return None
        return str(Path(value).expanduser().resolve())

    @model_validator(mode="after")
    def validate_tracks(self) -> "SessionManifest":
        if not self.tracks:
            raise ValueError("tracks must contain at least one track")
        if not any(track.role == "instrumental" for track in self.tracks):
            raise ValueError("tracks must contain one instrumental track")
        if self.allowed_root:
            allowed_root = Path(self.allowed_root)
            for track in self.tracks:
                resolved = Path(track.file_path).expanduser().resolve()
                if allowed_root not in resolved.parents and resolved != allowed_root:
                    raise ValueError(f"track {track.track_id} is outside allowed_root")
        return self

    def canonical_payload(self) -> dict[str, Any]:
        return {
            "engine_version": self.engine_version,
            "session_id": str(self.session_id),
            "sample_rate": self.sample_rate,
            "duration_ms": self.duration_ms,
            "tracks": [track.model_dump(mode="json") for track in self.tracks],
            "allowed_root": self.allowed_root,
            "allow_duplicate_source": self.allow_duplicate_source,
        }

    @computed_field(return_type=str)
    @property
    def manifest_hash(self) -> str:
        canonical_json = json.dumps(
            self.canonical_payload(),
            sort_keys=True,
            separators=(",", ":"),
        )
        return hashlib.sha256(canonical_json.encode("utf-8")).hexdigest()
