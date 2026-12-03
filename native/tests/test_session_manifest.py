from __future__ import annotations

import math
import tempfile
import unittest
import wave
from pathlib import Path

import numpy as np

from engine.session_manifest import build_session_manifest, preflight_session_manifest


def _write_wav(path: Path, sample_rate: int = 48_000, seconds: float = 0.5, frequency: float = 220.0) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    frame_count = int(sample_rate * seconds)
    timeline = np.arange(frame_count, dtype=np.float32) / float(sample_rate)
    waveform = 0.2 * np.sin(2.0 * math.pi * frequency * timeline)
    pcm = np.clip(waveform * 32767.0, -32768, 32767).astype(np.int16)
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(sample_rate)
        handle.writeframes(pcm.tobytes())
    return path


class SessionManifestTests(unittest.TestCase):
    def test_valid_manifest_passes_preflight(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            beat = _write_wav(root / "beat.wav")
            vocal = _write_wav(root / "verse_take_2.wav", frequency=330.0)
            manifest = build_session_manifest(
                session_id="session-1",
                beat_path=beat,
                vocal_paths=[vocal],
                sample_rate=48_000,
                duration_seconds=0.5,
                allowed_root=root,
            )
            report = preflight_session_manifest(manifest)
            self.assertTrue(report["safe_to_render"])
            self.assertEqual(report["status"], "ok")
            self.assertEqual(report["errors"], [])
            self.assertEqual(report["manifest"]["schema_version"], 1)
            self.assertEqual(len(report["manifest_digest_sha256"]), 64)
            self.assertTrue(report["canonical_manifest_json"].startswith("{"))
            self.assertTrue(report["canonical_manifest_json"].endswith("}"))

    def test_manifest_without_lead_fails(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            beat = _write_wav(root / "beat.wav")
            manifest = build_session_manifest(
                session_id="session-2",
                beat_path=beat,
                vocal_paths=[],
                sample_rate=48_000,
                duration_seconds=0.5,
                allowed_root=root,
            )
            report = preflight_session_manifest(manifest)
            self.assertFalse(report["safe_to_render"])
            self.assertTrue(any("lead-class vocal" in err for err in report["errors"]))

    def test_duplicate_track_fingerprint_fails(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            beat = _write_wav(root / "beat.wav")
            vocal = _write_wav(root / "lead.wav", frequency=330.0)
            manifest = {
                "schema_version": 1,
                "session_id": "session-3",
                "sample_rate": 48_000,
                "duration_seconds": 0.5,
                "allowed_root": str(root),
                "tracks": [
                    {
                        "track_id": "beat",
                        "role": "instrumental",
                        "source_path": str(beat),
                        "start_seconds": 0.0,
                    },
                    {
                        "track_id": "lead_a",
                        "role": "lead",
                        "source_path": str(vocal),
                        "start_seconds": 0.0,
                    },
                    {
                        "track_id": "lead_b",
                        "role": "lead",
                        "source_path": str(vocal),
                        "start_seconds": 0.0,
                    },
                ],
            }
            report = preflight_session_manifest(manifest)
            self.assertFalse(report["safe_to_render"])
            self.assertTrue(any("duplicate track fingerprint" in err for err in report["errors"]))

    def test_path_outside_allowed_root_fails(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir, tempfile.TemporaryDirectory() as other_dir:
            root = Path(temp_dir)
            beat = _write_wav(Path(other_dir) / "beat.wav")
            vocal = _write_wav(root / "lead.wav", frequency=330.0)
            manifest = {
                "schema_version": 1,
                "session_id": "session-4",
                "sample_rate": 48_000,
                "duration_seconds": 0.5,
                "allowed_root": str(root),
                "tracks": [
                    {
                        "track_id": "beat",
                        "role": "instrumental",
                        "source_path": str(beat),
                        "start_seconds": 0.0,
                    },
                    {
                        "track_id": "lead",
                        "role": "lead",
                        "source_path": str(vocal),
                        "start_seconds": 0.0,
                    },
                ],
            }
            report = preflight_session_manifest(manifest)
            self.assertFalse(report["safe_to_render"])
            self.assertTrue(any("outside allowed_root" in err for err in report["errors"]))

    def test_sha_mismatch_fails(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            beat = _write_wav(root / "beat.wav")
            vocal = _write_wav(root / "lead.wav", frequency=330.0)
            manifest = {
                "schema_version": 1,
                "session_id": "session-5",
                "sample_rate": 48_000,
                "duration_seconds": 0.5,
                "allowed_root": str(root),
                "tracks": [
                    {
                        "track_id": "beat",
                        "role": "instrumental",
                        "source_path": str(beat),
                        "start_seconds": 0.0,
                    },
                    {
                        "track_id": "lead",
                        "role": "lead",
                        "source_path": str(vocal),
                        "start_seconds": 0.0,
                        "expected_sha256": "deadbeef",
                    },
                ],
            }
            report = preflight_session_manifest(manifest)
            self.assertFalse(report["safe_to_render"])
            self.assertTrue(any("sha256 mismatch" in err for err in report["errors"]))

    def test_invalid_timing_fails(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            beat = _write_wav(root / "beat.wav")
            vocal = _write_wav(root / "lead.wav", frequency=330.0)
            manifest = {
                "schema_version": 1,
                "session_id": "session-6",
                "sample_rate": 48_000,
                "duration_seconds": 0.5,
                "allowed_root": str(root),
                "tracks": [
                    {
                        "track_id": "beat",
                        "role": "instrumental",
                        "source_path": str(beat),
                        "start_seconds": 1.0,
                    },
                    {
                        "track_id": "lead",
                        "role": "lead",
                        "source_path": str(vocal),
                        "start_seconds": 0.0,
                        "trim_start_seconds": 0.2,
                        "trim_end_seconds": 0.1,
                    },
                ],
            }
            report = preflight_session_manifest(manifest)
            self.assertFalse(report["safe_to_render"])
            self.assertTrue(any("starts after session duration" in err for err in report["errors"]))
            self.assertTrue(any("trim_end_seconds <= trim_start_seconds" in err for err in report["errors"]))

    def test_equivalent_manifests_have_stable_digest(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            beat = _write_wav(root / "beat.wav")
            vocal = _write_wav(root / "lead.wav", frequency=330.0)
            manifest_a = {
                "schema_version": 1,
                "session_id": "session-7",
                "sample_rate": 48_000,
                "duration_seconds": 0.5,
                "allowed_root": str(root),
                "tracks": [
                    {
                        "track_id": "beat",
                        "role": "instrumental",
                        "source_path": str(beat),
                        "start_seconds": 0.0,
                    },
                    {
                        "track_id": "lead",
                        "role": "lead",
                        "source_path": str(vocal),
                        "start_seconds": 0.0,
                    },
                ],
            }
            manifest_b = {
                "duration_seconds": 0.5,
                "sample_rate": 48_000,
                "schema_version": 1,
                "session_id": "session-7",
                "allowed_root": str(root),
                "tracks": [
                    {
                        "role": "instrumental",
                        "source_path": str(beat),
                        "track_id": "beat",
                        "start_seconds": 0.0,
                    },
                    {
                        "source_path": str(vocal),
                        "role": "lead",
                        "start_seconds": 0.0,
                        "track_id": "lead",
                    },
                ],
            }
            report_a = preflight_session_manifest(manifest_a)
            report_b = preflight_session_manifest(manifest_b)
            self.assertEqual(report_a["manifest_digest_sha256"], report_b["manifest_digest_sha256"])
            self.assertEqual(report_a["canonical_manifest_json"], report_b["canonical_manifest_json"])


if __name__ == "__main__":  # pragma: no cover
    unittest.main()
