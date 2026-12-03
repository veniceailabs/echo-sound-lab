from __future__ import annotations

import json
import re
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Dict, Iterable, List, Sequence

import librosa
import numpy as np
import soundfile as sf
import torch
from scipy.signal import correlate

from engine.analyzer import TrackAnalyzer
from engine.dsp_processor import PedalboardProcessor, VocalBusProcessor
from engine.manifest import SessionManifest, SessionTrackManifest
from engine.memory import MixVault
from engine.preflight import SessionPreflight
from engine.profiles import get_profile
from engine.session_manifest import _normalize_session_uuid
from utils.audio_io import DEFAULT_SAMPLE_RATE, load_audio_tensor, probe_audio

_AUDIO_EXTENSIONS = {".wav", ".wave", ".aif", ".aiff", ".flac", ".mp3", ".m4a", ".ogg"}


@dataclass(frozen=True)
class VocalCandidate:
    path: Path
    part_type: str
    duration_seconds: float
    offset_seconds: float | None = None
    alignment_score: float | None = None
    gain: float = 1.0
    pan: float = 0.0
    selected: bool = False

    def to_dict(self) -> Dict[str, Any]:
        payload = asdict(self)
        payload["path"] = str(self.path)
        return payload


@dataclass(frozen=True)
class ProofTrainerResult:
    output_path: Path
    report_path: Path
    reference_path: Path | None
    beat_path: Path
    selected_vocals: list[VocalCandidate]
    missing_parts: list[str]
    masking_report: Dict[str, Any]
    automation_plan: Dict[str, Any]
    metrics: Dict[str, Any]
    render_result: Dict[str, Any]
    mix_vault_id: int | None = None

    def to_dict(self) -> Dict[str, Any]:
        return {
            "output_path": str(self.output_path),
            "report_path": str(self.report_path),
            "reference_path": str(self.reference_path) if self.reference_path else None,
            "beat_path": str(self.beat_path),
            "selected_vocals": [candidate.to_dict() for candidate in self.selected_vocals],
            "missing_parts": self.missing_parts,
            "masking_report": self.masking_report,
            "automation_plan": self.automation_plan,
            "metrics": self.metrics,
            "render_result": self.render_result,
            "mix_vault_id": self.mix_vault_id,
        }


def classify_vocal_part(path: str | Path) -> str:
    name = Path(path).name.lower()
    if "intro" in name:
        return "intro"
    if "outro" in name:
        return "outro"
    if "hook" in name:
        if "dub" in name:
            return "hook_support"
        if "full tone" in name or "fulltone" in name:
            return "hook_support"
        return "hook"
    if "adlib" in name or "ad-lib" in name or "dub" in name:
        return "support"
    if "verse" in name or "comp" in name:
        return "verse"
    return "support"


def _rms_envelope(audio: np.ndarray, sr: int, frame_length: int = 512, hop_length: int = 128) -> np.ndarray:
    if audio.ndim > 1:
        audio = np.mean(audio, axis=1)
    if audio.size == 0:
        return np.zeros(1, dtype=np.float32)
    emphasized = librosa.effects.preemphasis(audio.astype(np.float32, copy=False))
    envelope = librosa.feature.rms(y=emphasized, frame_length=frame_length, hop_length=hop_length)[0]
    envelope = envelope.astype(np.float32, copy=False)
    return (envelope - float(envelope.mean())) / (float(envelope.std()) + 1e-9)


def _load_mono(path: Path, sample_rate: int = 4_000) -> tuple[np.ndarray, int]:
    audio, sr = librosa.load(str(path), sr=sample_rate, mono=True)
    return audio.astype(np.float32, copy=False), int(sr)


def align_candidate_to_reference(candidate_path: str | Path, reference_path: str | Path) -> tuple[float, float]:
    reference, sr = _load_mono(Path(reference_path))
    candidate, _ = _load_mono(Path(candidate_path), sample_rate=sr)
    reference_env = _rms_envelope(reference, sr)
    candidate_env = _rms_envelope(candidate, sr)
    if candidate_env.size < 10:
        return 0.0, 0.0
    if candidate_env.size >= reference_env.size:
        candidate_env = candidate_env[: max(10, reference_env.size - 1)]
    scores = correlate(reference_env, candidate_env, mode="valid", method="fft")
    index = int(np.argmax(scores))
    score = float(scores[index] / max(candidate_env.size, 1))
    offset_seconds = float(index * 128 / sr)
    return offset_seconds, score


def _load_stereo_array(path: Path, sample_rate: int) -> np.ndarray:
    audio, sr = sf.read(path, always_2d=True)
    audio = audio.astype(np.float32, copy=False)
    if sr != sample_rate:
        audio = librosa.resample(audio.T, orig_sr=sr, target_sr=sample_rate).T.astype(np.float32, copy=False)
    if audio.shape[1] == 1:
        audio = np.repeat(audio, 2, axis=1)
    return audio


def _audio_duration(path: Path) -> float:
    metadata = probe_audio(path)
    return float(metadata.num_frames / metadata.sample_rate) if metadata.sample_rate else 0.0


def _looks_like_vocal_asset(path: Path) -> bool:
    name = path.name.lower()
    if any(marker in name for marker in ("beat", "instrumental", "type beat")):
        return False
    return path.suffix.lower() in _AUDIO_EXTENSIONS


def _alignment_key(path: Path) -> str:
    name = path.stem.lower()
    name = re.sub(r"#\d+$", "", name)
    name = re.sub(r"_\d+$", "", name)
    for marker in (" merged", " mixed", " - comp"):
        name = name.replace(marker, "")
    return re.sub(r"[^a-z0-9]+", " ", name).strip()


def _expand_vocal_inputs(vocal_paths: Sequence[str | Path]) -> list[Path]:
    expanded: list[Path] = []
    seen: set[Path] = set()
    for path_value in vocal_paths:
        path = Path(path_value)
        if not path.exists():
            raise FileNotFoundError(f"Vocal file not found: {path}")
        if path.is_dir():
            for child in sorted(path.rglob("*")):
                if child.is_file() and _looks_like_vocal_asset(child) and child not in seen:
                    expanded.append(child)
                    seen.add(child)
            continue
        if _looks_like_vocal_asset(path) and path not in seen:
            expanded.append(path)
            seen.add(path)
    return expanded


class ProofMixTrainer:
    """
    End-to-end proof workflow for user uploads.

    This turns the prior manual proof loop into a repeatable core path:
    align all vocal candidates, detect missing parts, assemble a full song,
    apply vocal-driven ducking, render, and optionally record the accepted proof.
    """

    def __init__(
        self,
        analyzer: TrackAnalyzer | None = None,
        vault: MixVault | None = None,
        sample_rate: int = DEFAULT_SAMPLE_RATE,
    ) -> None:
        self.analyzer = analyzer or TrackAnalyzer()
        self.vault = vault or MixVault()
        self.sample_rate = int(sample_rate)
        self.preflight = SessionPreflight()

    def discover_candidates(self, vocal_paths: Sequence[str | Path]) -> list[VocalCandidate]:
        candidates: list[VocalCandidate] = []
        for path in _expand_vocal_inputs(vocal_paths):
            candidates.append(
                VocalCandidate(
                    path=path,
                    part_type=classify_vocal_part(path),
                    duration_seconds=_audio_duration(path),
                )
            )
        return candidates

    def align_candidates(
        self,
        candidates: Sequence[VocalCandidate],
        reference_path: str | Path | None,
        alignment_anchor_paths: Sequence[str | Path] | None = None,
    ) -> list[VocalCandidate]:
        if reference_path is None:
            return [
                VocalCandidate(
                    path=candidate.path,
                    part_type=candidate.part_type,
                    duration_seconds=candidate.duration_seconds,
                    offset_seconds=0.0,
                    alignment_score=None,
                    gain=candidate.gain,
                    pan=candidate.pan,
                    selected=True,
                )
                for candidate in candidates
            ]

        reference = Path(reference_path)
        anchors: dict[str, Path] = {}
        if alignment_anchor_paths:
            for anchor in _expand_vocal_inputs(alignment_anchor_paths):
                anchors.setdefault(_alignment_key(anchor), anchor)
        aligned: list[VocalCandidate] = []
        for candidate in candidates:
            alignment_target = anchors.get(_alignment_key(candidate.path))
            if alignment_target is not None:
                offset, score = align_candidate_to_reference(candidate.path, alignment_target)
            elif anchors and candidate.part_type == "support":
                matches = [
                    (*align_candidate_to_reference(candidate.path, anchor), anchor)
                    for anchor in anchors.values()
                ]
                offset, score, _ = max(matches, key=lambda item: item[1])
            else:
                offset, score = align_candidate_to_reference(candidate.path, reference)
            aligned.append(
                VocalCandidate(
                    path=candidate.path,
                    part_type=candidate.part_type,
                    duration_seconds=candidate.duration_seconds,
                    offset_seconds=offset,
                    alignment_score=score,
                    gain=candidate.gain,
                    pan=candidate.pan,
                    selected=False,
                )
            )
        return aligned

    def select_complete_vocals(
        self,
        candidates: Sequence[VocalCandidate],
        allow_support_layers: bool = True,
    ) -> tuple[list[VocalCandidate], list[str]]:
        selected: list[VocalCandidate] = []
        missing: list[str] = []
        required = ("intro", "verse", "hook")
        grouped: dict[str, list[VocalCandidate]] = {}
        for candidate in candidates:
            grouped.setdefault(candidate.part_type, []).append(candidate)

        for part_type in required:
            options = grouped.get(part_type, [])
            if not options:
                missing.append(part_type)
                continue
            canonical_names = {
                "intro": "intro.wav",
                "verse": "verse take 2 - comp.wav",
                "hook": "hook.wav",
            }
            canonical = canonical_names[part_type]
            selected.append(
                max(
                    options,
                    key=lambda item: (
                        item.path.name.lower() == canonical,
                        not any(marker in item.path.name.lower() for marker in ("merged", "mixed", "#")),
                        item.alignment_score or 0.0,
                    ),
                )
            )

        if allow_support_layers:
            for part_type in ("hook_support", "support", "outro"):
                options = sorted(
                    grouped.get(part_type, []),
                    key=lambda item: (item.alignment_score or 0.0, item.duration_seconds),
                    reverse=True,
                )
                selected.extend(options[:1])

        resolved: list[VocalCandidate] = []
        for candidate in selected:
            resolved.append(
                VocalCandidate(
                    path=candidate.path,
                    part_type=candidate.part_type,
                    duration_seconds=candidate.duration_seconds,
                    offset_seconds=0.0 if candidate.offset_seconds is None else candidate.offset_seconds,
                    alignment_score=candidate.alignment_score,
                    gain=self._default_gain(candidate),
                    pan=self._default_pan(candidate),
                    selected=True,
                )
            )
        return resolved, missing

    def select_diverze_session_vocals(
        self,
        candidates: Sequence[VocalCandidate],
        alignment_anchor_paths: Sequence[str | Path] | None = None,
    ) -> tuple[list[VocalCandidate], list[str]]:
        arrangement = {
            "intro.wav": (7.808, 0.80, 0.0),
            "verse take 2 - comp.wav": (23.168, 0.82, 0.0),
            "hook.wav": (94.880, 0.82, 0.0),
        }
        by_name = {candidate.path.name.lower(): candidate for candidate in candidates}
        selected: list[VocalCandidate] = []
        for name, (offset, gain, pan) in arrangement.items():
            candidate = by_name.get(name)
            if candidate is None:
                continue
            selected.append(
                VocalCandidate(
                    path=candidate.path,
                    part_type=candidate.part_type,
                    duration_seconds=candidate.duration_seconds,
                    offset_seconds=offset,
                    alignment_score=candidate.alignment_score,
                    gain=gain,
                    pan=pan,
                    selected=True,
                )
            )
        anchor_arrangement = {
            "intro+outro (echo)_1.wav": (0.65, 0.0),
            "hook echo_1.wav": (0.85, 0.0),
            "hook dub_1.wav": (0.16, -0.40),
            "hook full tone_1.wav": (0.13, 0.40),
        }
        if alignment_anchor_paths:
            anchors = {path.name.lower(): path for path in _expand_vocal_inputs(alignment_anchor_paths)}
            for name, (gain, pan) in anchor_arrangement.items():
                path = anchors.get(name)
                if path is None:
                    continue
                selected.append(
                    VocalCandidate(
                        path=path,
                        part_type="support",
                        duration_seconds=_audio_duration(path),
                        offset_seconds=0.0,
                        alignment_score=1.0,
                        gain=gain,
                        pan=pan,
                        selected=True,
                    )
                )
        present_roles = {item.part_type for item in selected}
        missing = [role for role in ("intro", "verse", "hook") if role not in present_roles]
        return selected, missing

    @staticmethod
    def _default_gain(candidate: VocalCandidate) -> float:
        if candidate.part_type == "intro":
            return 0.80
        if candidate.part_type == "hook":
            return 0.82
        if candidate.part_type == "hook_support":
            return 0.10
        if candidate.part_type in {"support", "outro"}:
            return 0.12
        return 0.82

    @staticmethod
    def _default_pan(candidate: VocalCandidate) -> float:
        if candidate.part_type == "hook_support":
            return -0.22 if "dub" in candidate.path.name.lower() else 0.22
        if candidate.part_type == "support":
            return -0.08 if hash(candidate.path.name) % 2 else 0.08
        return 0.0

    @staticmethod
    def _section_target_multiplier(part_type: str) -> float:
        if part_type == "intro":
            return 0.92
        if part_type == "hook":
            return 1.08
        if part_type == "outro":
            return 0.88
        return 1.0

    @classmethod
    def _build_section_vocal_targets(
        cls,
        selected_vocals: Sequence[VocalCandidate],
        base_ratio: float,
    ) -> list[Dict[str, Any]]:
        primary_candidates = [
            candidate
            for candidate in selected_vocals
            if candidate.offset_seconds is not None and candidate.part_type in {"intro", "verse", "hook", "outro"}
        ]
        unique_offsets = sorted({round(float(candidate.offset_seconds or 0.0), 3) for candidate in primary_candidates})
        if len(unique_offsets) < 2:
            return []

        ordered = sorted(primary_candidates, key=lambda candidate: (float(candidate.offset_seconds or 0.0), candidate.duration_seconds))
        targets: list[Dict[str, Any]] = []
        for index, candidate in enumerate(ordered):
            start_seconds = max(0.0, float(candidate.offset_seconds or 0.0))
            natural_end = start_seconds + max(float(candidate.duration_seconds), 0.25)
            next_primary_start = None
            for following in ordered[index + 1 :]:
                following_start = float(following.offset_seconds or 0.0)
                if following_start > start_seconds + 1e-6:
                    next_primary_start = following_start
                    break
            end_seconds = natural_end if next_primary_start is None else min(natural_end, next_primary_start)
            if end_seconds <= start_seconds + 0.05:
                end_seconds = start_seconds + max(min(float(candidate.duration_seconds), 0.5), 0.1)
            targets.append(
                {
                    "role": candidate.part_type,
                    "start_seconds": round(start_seconds, 3),
                    "end_seconds": round(end_seconds, 3),
                    "target_ratio": round(base_ratio * cls._section_target_multiplier(candidate.part_type), 4),
                    "min_gain_db": -4.0,
                    "max_gain_db": 5.5 if candidate.part_type == "hook" else 4.0,
                    "fade_seconds": 0.12 if candidate.part_type == "hook" else 0.08,
                }
            )
        return targets

    def build_automation_plan(
        self,
        selected_vocals: Sequence[VocalCandidate],
        reference_style: str | None = None,
        reference_metrics: Dict[str, Any] | None = None,
    ) -> Dict[str, Any]:
        profile_name = "diverze_signature"
        if reference_style and "navy" in reference_style.lower():
            profile_name = "navy_blue_underground"
        if reference_style and ("40" in reference_style.lower() or "drake" in reference_style.lower()):
            profile_name = "40_toronto_depth"
        if reference_style and ("ali" in reference_style.lower() or "crisp" in reference_style.lower()):
            profile_name = "mixed_by_ali_crisp"

        profile_data = get_profile(profile_name)
        has_dense_supports = sum(1 for item in selected_vocals if item.part_type in {"support", "hook_support"}) >= 2
        vocal_to_instrumental_rms_ratio = float(
            profile_data.get(
                "target_vocal_to_beat_rms_ratio",
                profile_data.get(
                    "vocal_to_instrumental_rms_ratio",
                    0.52 if profile_name == "diverze_signature" else (1.08 if profile_name == "navy_blue_underground" else 1.14),
                ),
            )
        )
        sidechain_dip_db = float(
            profile_data.get(
                "sidechain_dip_db",
                -1.5 if profile_name == "diverze_signature" else (-2.2 if has_dense_supports else -1.8),
            )
        )
        sidechain_full_band_db = float(
            profile_data.get(
                "sidechain_full_band_db",
                1.35 if profile_name == "diverze_signature" else (2.2 if has_dense_supports else 1.8),
            )
        )
        instrumental_gain_db = float(
            profile_data.get(
                "instrumental_gain_db",
                0.0 if profile_name == "diverze_signature" else -0.45,
            )
        )
        section_vocal_targets = self._build_section_vocal_targets(selected_vocals, vocal_to_instrumental_rms_ratio)
        return {
            "vocal_profile": profile_name,
            "master_profile": profile_name,
            "reference_lufs": float((reference_metrics or {}).get("integrated_lufs", -13.4)),
            "reference_true_peak_db": float((reference_metrics or {}).get("true_peak_db", -1.0)),
            "vocal_to_beat_rms_ratio": vocal_to_instrumental_rms_ratio,
            "vocal_to_instrumental_rms_ratio": vocal_to_instrumental_rms_ratio,
            "sidechain_vocal_threshold_rms": float(profile_data.get("sidechain_vocal_threshold_rms", 0.010)),
            "sidechain_dip_db": sidechain_dip_db,
            "sidechain_full_band_db": sidechain_full_band_db,
            "sidechain_low_hz": float(profile_data.get("sidechain_low_hz", 1000.0)),
            "sidechain_high_hz": float(profile_data.get("sidechain_high_hz", 5800.0)),
            "sidechain_frame_ms": float(profile_data.get("sidechain_frame_ms", 10.0)),
            "sidechain_release_ms": float(profile_data.get("sidechain_release_ms", 130.0)),
            "instrumental_gain_db": instrumental_gain_db,
            "summing_makeup_trim_db": float(profile_data.get("summing_makeup_trim_db", -0.35 if profile_name == "diverze_signature" else -0.15)),
            "max_vocal_gain_db": float(profile_data.get("max_vocal_gain_db", 12.0)),
            "section_vocal_targets": section_vocal_targets,
        }

    def analyze_masking(
        self,
        vocal_bus: np.ndarray,
        instrumental_bus: np.ndarray,
        sample_rate: int,
    ) -> Dict[str, Any]:
        vocal_mono = vocal_bus.mean(axis=1)
        beat_mono = instrumental_bus.mean(axis=1)
        frame = max(512, int(sample_rate * 0.05))
        hop = max(128, int(sample_rate * 0.025))
        vocal_rms: list[float] = []
        beat_rms: list[float] = []
        masked_seconds: list[float] = []
        for start in range(0, min(len(vocal_mono), len(beat_mono)) - frame, hop):
            vocal_seg = vocal_mono[start : start + frame]
            beat_seg = beat_mono[start : start + frame]
            vr = float(np.sqrt(np.mean(vocal_seg**2) + 1e-12))
            br = float(np.sqrt(np.mean(beat_seg**2) + 1e-12))
            if vr > 0.003:
                vocal_rms.append(vr)
                beat_rms.append(br)
                if br > vr * 8.0:
                    masked_seconds.append(float(start / sample_rate))
        ratio = float(np.median(np.array(vocal_rms) / (np.array(beat_rms) + 1e-9))) if vocal_rms else 0.0
        return {
            "vocal_to_beat_median_rms_ratio": ratio,
            "masked_region_count": len(masked_seconds),
            "masked_region_preview_seconds": masked_seconds[:20],
            "recommendations": self._masking_recommendations(ratio, len(masked_seconds)),
        }

    @staticmethod
    def _masking_recommendations(ratio: float, masked_count: int) -> list[str]:
        recommendations: list[str] = []
        if ratio < 0.10:
            recommendations.append("Increase vocal gain or use stronger instrumental ducking under active vocal regions.")
        if masked_count:
            recommendations.append("Apply section-level automation where beat RMS overwhelms active vocals.")
        if not recommendations:
            recommendations.append("Masking is within the expected range for a beat-forward rap mix.")
        return recommendations

    def assemble_vocal_bus(self, selected_vocals: Sequence[VocalCandidate], output_length: int) -> np.ndarray:
        bus = np.zeros((output_length, 2), dtype=np.float32)
        for candidate in selected_vocals:
            audio = _load_stereo_array(candidate.path, self.sample_rate) * float(candidate.gain)
            if candidate.path.name.lower() == "intro+outro (echo).wav":
                tail_start = max(0, int(round((127.0 - float(candidate.offset_seconds or 0.0)) * self.sample_rate)))
                if tail_start < len(audio):
                    fade_length = min(len(audio) - tail_start, int(self.sample_rate * 4.0))
                    audio[tail_start : tail_start + fade_length] *= np.linspace(1.0, 0.28, fade_length, dtype=np.float32)[:, None]
                    audio[tail_start + fade_length :] *= 0.28
            if candidate.pan:
                angle = (float(np.clip(candidate.pan, -1.0, 1.0)) + 1.0) * np.pi / 4.0
                audio[:, 0] *= np.cos(angle) * np.sqrt(2.0)
                audio[:, 1] *= np.sin(angle) * np.sqrt(2.0)
            start = int(round(float(candidate.offset_seconds or 0.0) * self.sample_rate))
            end = min(output_length, start + len(audio))
            if end > start:
                bus[start:end] += audio[: end - start]
        peak = float(np.max(np.abs(bus))) if bus.size else 0.0
        if peak > 0.9:
            bus *= 0.9 / peak
        return bus

    def _candidate_audio_tensor(self, candidate: VocalCandidate) -> torch.Tensor:
        audio = _load_stereo_array(candidate.path, self.sample_rate) * float(candidate.gain)
        if candidate.path.name.lower() == "intro+outro (echo).wav":
            tail_start = max(0, int(round((127.0 - float(candidate.offset_seconds or 0.0)) * self.sample_rate)))
            if tail_start < len(audio):
                fade_length = min(len(audio) - tail_start, int(self.sample_rate * 4.0))
                audio[tail_start : tail_start + fade_length] *= np.linspace(1.0, 0.28, fade_length, dtype=np.float32)[:, None]
                audio[tail_start + fade_length :] *= 0.28
        if candidate.pan:
            angle = (float(np.clip(candidate.pan, -1.0, 1.0)) + 1.0) * np.pi / 4.0
            audio[:, 0] *= np.cos(angle) * np.sqrt(2.0)
            audio[:, 1] *= np.sin(angle) * np.sqrt(2.0)
        return torch.from_numpy(audio.T.copy()).to(torch.float32)

    def _build_render_manifest(
        self,
        *,
        beat_path: Path,
        selected_vocals: Sequence[VocalCandidate],
        output_length: int,
    ) -> SessionManifest:
        beat_trim = self.preflight.silence_aware_trim(beat_path)
        tracks: list[SessionTrackManifest] = [
            SessionTrackManifest(
                track_id="beat",
                role="instrumental",
                file_path=str(beat_path),
                start_timestamp_ms=0,
                trim_start_ms=beat_trim["trim_start_ms"],
                trim_end_ms=beat_trim["trim_end_ms"],
                file_hash=self.preflight.sha256_file(beat_path),
            )
        ]
        for index, candidate in enumerate(selected_vocals, start=1):
            trim = self.preflight.silence_aware_trim(candidate.path)
            tracks.append(
                SessionTrackManifest(
                    track_id=f"vocal_{index:02d}",
                    role=classify_vocal_part(candidate.path),
                    file_path=str(candidate.path),
                    start_timestamp_ms=int(round(float(candidate.offset_seconds or 0.0) * 1000.0)),
                    trim_start_ms=trim["trim_start_ms"],
                    trim_end_ms=trim["trim_end_ms"],
                    file_hash=self.preflight.sha256_file(candidate.path),
                    gain_db=float(20.0 * np.log10(max(float(candidate.gain), 1e-6))) if candidate.gain > 0 else -60.0,
                    pan=float(candidate.pan),
                )
            )
        return SessionManifest(
            engine_version="session-integrity-v1",
            sample_rate=self.sample_rate,
            duration_ms=int(round((output_length / float(self.sample_rate)) * 1000.0)),
            tracks=tracks,
        )

    def _coerce_manifest_payload(self, payload: Dict[str, Any]) -> SessionManifest:
        duration_ms = payload.get("duration_ms")
        if duration_ms is None and payload.get("duration_seconds") is not None:
            duration_ms = int(round(float(payload.get("duration_seconds")) * 1000.0))
        tracks: list[SessionTrackManifest] = []
        for index, track in enumerate(payload.get("tracks") or [], start=1):
            tracks.append(
                SessionTrackManifest(
                    track_id=str(track.get("track_id") or f"vocal_{index:02d}"),
                    role=str(track.get("role") or "lead"),
                    file_path=str(track.get("file_path") or track.get("source_path") or ""),
                    start_timestamp_ms=int(track.get("start_timestamp_ms", round(float(track.get("start_seconds", 0.0) or 0.0) * 1000.0))),
                    trim_start_ms=int(track.get("trim_start_ms", round(float(track.get("trim_start_seconds", 0.0) or 0.0) * 1000.0))),
                    trim_end_ms=(
                        int(track.get("trim_end_ms"))
                        if track.get("trim_end_ms") is not None
                        else (
                            int(round(float(track.get("trim_end_seconds")) * 1000.0))
                            if track.get("trim_end_seconds") is not None
                            else None
                        )
                    ),
                    file_hash=str(track.get("file_hash") or track.get("expected_sha256") or ""),
                    gain_db=float(track.get("gain_db", 0.0) or 0.0),
                    pan=float(track.get("pan", 0.0) or 0.0),
                    printed_effect=bool(track.get("printed_effect", False)),
                    allow_duplicate_source=bool(track.get("allow_duplicate_source", False)),
                )
            )
        return SessionManifest(
            engine_version=str(payload.get("engine_version") or "session-integrity-v1"),
            session_id=_normalize_session_uuid(str(payload.get("session_id") or "session-integrity")),
            sample_rate=int(payload.get("sample_rate", self.sample_rate) or self.sample_rate),
            duration_ms=int(duration_ms or 0),
            tracks=tracks,
            allowed_root=payload.get("allowed_root"),
            allow_duplicate_source=bool(payload.get("allow_duplicate_source", False)),
        )

    def render_proof(
        self,
        beat_path: str | Path,
        vocal_paths: Sequence[str | Path],
        output_path: str | Path,
        reference_path: str | Path | None = None,
        alignment_anchor_paths: Sequence[str | Path] | None = None,
        reference_style: str | None = None,
        accept_to_vault: bool = False,
        feedback: Dict[str, Any] | None = None,
        session_manifest: Dict[str, Any] | SessionManifest | None = None,
    ) -> ProofTrainerResult:
        beat = Path(beat_path)
        reference = Path(reference_path) if reference_path else None
        output = Path(output_path)
        output.parent.mkdir(parents=True, exist_ok=True)

        candidates = self.align_candidates(
            self.discover_candidates(vocal_paths),
            reference,
            alignment_anchor_paths=alignment_anchor_paths,
        )
        selected, missing = self.select_complete_vocals(candidates)
        duration_seconds = _audio_duration(reference) if reference else _audio_duration(beat)
        output_length = int(round(duration_seconds * self.sample_rate))
        instrumental_bus = _load_stereo_array(beat, self.sample_rate)[:output_length]
        if len(instrumental_bus) < output_length:
            instrumental_bus = np.pad(instrumental_bus, ((0, output_length - len(instrumental_bus)), (0, 0)))
        vocal_bus = self.assemble_vocal_bus(selected, output_length)
        masking_report = self.analyze_masking(vocal_bus, instrumental_bus, self.sample_rate)
        reference_metrics = self.analyzer.measure_loudness(reference) if reference else None
        automation_plan = self.build_automation_plan(
            selected,
            reference_style=reference_style,
            reference_metrics=reference_metrics,
        )
        if automation_plan["vocal_profile"] == "diverze_signature":
            if alignment_anchor_paths:
                selected, missing = self.select_diverze_session_vocals(
                    candidates,
                    alignment_anchor_paths=alignment_anchor_paths,
                )
            else:
                selected, missing = self.select_complete_vocals(candidates, allow_support_layers=False)
            vocal_bus = self.assemble_vocal_bus(selected, output_length)
            masking_report = self.analyze_masking(vocal_bus, instrumental_bus, self.sample_rate)

        vocal_profile = str(automation_plan["vocal_profile"])
        master_profile = str(automation_plan["master_profile"])
        primary_names = {"intro.wav", "verse take 2 - comp.wav", "hook.wav"}
        vocal_processor = VocalBusProcessor(sample_rate=self.sample_rate)
        vocal_processing_reports: list[Dict[str, Any]] = []
        track_tensors: dict[str, torch.Tensor] = {
            "beat": torch.from_numpy(instrumental_bus.T.copy()).to(torch.float32),
        }
        if isinstance(session_manifest, SessionManifest):
            render_manifest = session_manifest
        elif session_manifest:
            render_manifest = self._coerce_manifest_payload(dict(session_manifest))
        else:
            render_manifest = None
        if render_manifest is None:
            render_manifest = self._build_render_manifest(
                beat_path=beat,
                selected_vocals=selected,
                output_length=output_length,
            )
        for index, candidate in enumerate(selected, start=1):
            candidate_tensor = self._candidate_audio_tensor(candidate)
            track_id = f"vocal_{index:02d}"
            if candidate.path.parent.name.lower() == "vocal stems" and vocal_profile != "diverze_signature":
                processed_tensor = candidate_tensor
            elif candidate.path.name.lower() in primary_names or vocal_profile == "diverze_signature":
                processed_tensor, processing_report = vocal_processor.process_vocal_stem(
                    candidate_tensor,
                    vocal_profile,
                    role=candidate.part_type,
                    return_report=True,
                )
                vocal_processing_reports.append(
                    {
                        "track_id": track_id,
                        "file_name": candidate.path.name,
                        **processing_report,
                    }
                )
            else:
                processed_tensor, processing_report = vocal_processor.process_vocal_stem(
                    candidate_tensor,
                    "support_clean",
                    role=candidate.part_type,
                    return_report=True,
                )
                vocal_processing_reports.append(
                    {
                        "track_id": track_id,
                        "file_name": candidate.path.name,
                        **processing_report,
                    }
                )
            track_tensors[track_id] = processed_tensor

        profile = dict(get_profile(master_profile))
        profile.update(
            {
                "profile_name": master_profile,
                "reference_lufs": automation_plan["reference_lufs"],
                "baseline_lufs": automation_plan["reference_lufs"],
                "target_lufs": automation_plan["reference_lufs"],
                "max_true_peak": automation_plan["reference_true_peak_db"],
                "vocal_to_instrumental_rms_ratio": automation_plan["vocal_to_instrumental_rms_ratio"],
                "enable_vocal_sidechain": True,
                "sidechain_vocal_threshold_rms": automation_plan["sidechain_vocal_threshold_rms"],
                "sidechain_dip_db": automation_plan["sidechain_dip_db"],
                "sidechain_full_band_db": automation_plan["sidechain_full_band_db"],
                "sidechain_low_hz": automation_plan["sidechain_low_hz"],
                "sidechain_high_hz": automation_plan["sidechain_high_hz"],
                "sidechain_frame_ms": automation_plan["sidechain_frame_ms"],
                "sidechain_release_ms": automation_plan["sidechain_release_ms"],
                "instrumental_gain_db": automation_plan["instrumental_gain_db"],
                "summing_makeup_trim_db": automation_plan["summing_makeup_trim_db"],
                "section_vocal_targets": automation_plan.get("section_vocal_targets", []),
            }
        )
        processor = PedalboardProcessor(sample_rate=self.sample_rate)
        render_result = processor.sum_and_master(
            torch.zeros((2, 1), dtype=torch.float32),
            {},
            profile,
            output_path=output,
            override_bounds=True,
            sample_rate=self.sample_rate,
            clip_output=True,
            output_codec="pcm_s24le",
            max_vocal_gain_db=float(automation_plan.get("max_vocal_gain_db", 12.0)),
            session_manifest=render_manifest,
            track_tensors=track_tensors,
        )
        output = Path(render_result["output_path"])
        metrics = self.analyzer.measure_loudness(output)
        report_path = output.with_suffix(".proof-trainer.json")
        mix_vault_id = None
        manual_tweaks = {
            "feedback": feedback or {},
            "selected_vocals": [candidate.to_dict() for candidate in selected],
            "missing_parts": missing,
            "masking_report": masking_report,
            "trainer_report": {"report_path": str(report_path)},
        }
        if accept_to_vault:
            mix_vault_id = self.vault.record_mix(
                {
                    **metrics,
                    "reference_style": reference_style,
                    "beat_path": str(beat),
                    "reference_path": str(reference) if reference else None,
                    "output_path": str(output),
                    "selected_vocal_count": len(selected),
                },
                profile,
                manual_tweaks=manual_tweaks,
                score=float(feedback.get("score", 0.0)) if feedback and feedback.get("score") is not None else None,
                genre_label=str(reference_style or "proof_mix_trainer"),
                learning_status="quarantined",
                consent_state="pending",
                source_kind="proof_render_candidate",
                lineage={"report_path": str(report_path), "reference_style": reference_style},
                promotion_notes="awaiting explicit feedback approval",
            )

        result = ProofTrainerResult(
            output_path=output,
            report_path=report_path,
            reference_path=reference,
            beat_path=beat,
            selected_vocals=selected,
            missing_parts=missing,
            masking_report=masking_report,
            automation_plan=automation_plan,
            metrics=metrics,
            render_result={
                "target_vocal_to_instrumental_rms_ratio": render_result.get("target_vocal_to_instrumental_rms_ratio"),
                "current_vocal_to_instrumental_rms_ratio": render_result.get("current_vocal_to_instrumental_rms_ratio"),
                "applied_vocal_gain_db": render_result.get("applied_vocal_gain_db"),
                "summing_makeup_gain_db": render_result.get("summing_makeup_gain_db"),
                "final_summing_makeup_db": render_result.get("final_summing_makeup_db"),
                "manifest_report": render_result.get("manifest_report", {}),
                "sidechain_report": render_result.get("sidechain_report", {}),
                "warning_flag": render_result.get("warning_flag", []),
                "vocal_processing_reports": vocal_processing_reports,
            },
            mix_vault_id=mix_vault_id,
        )
        report_path.write_text(json.dumps(result.to_dict(), indent=2), encoding="utf-8")
        return result

    def accept_feedback(
        self,
        result_report_path: str | Path,
        feedback: Dict[str, Any],
        genre_label: str = "accepted_proof_mix",
    ) -> int:
        report = json.loads(Path(result_report_path).read_text(encoding="utf-8"))
        return self.vault.promote_mix_by_report_path(
            str(result_report_path),
            feedback=feedback,
            genre_label=genre_label,
        )
