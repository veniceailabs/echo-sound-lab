from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from uuid import uuid4

import torch

from engine.dsp_processor import PedalboardProcessor
from engine.manifest import SessionManifest, SessionTrackManifest
from engine.render_determinism import sha256_file, verify_repeated_render_determinism
from utils.audio_io import save_audio_tensor_as_wav


class RenderDeterminismTests(unittest.TestCase):
    def test_sha256_file_is_stable(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            path = Path(temp_dir) / "example.bin"
            path.write_bytes(b"echo-sound-lab-deterministic")
            digest_a = sha256_file(path)
            digest_b = sha256_file(path)
            self.assertEqual(digest_a, digest_b)

    def test_verify_repeated_render_determinism_reports_matching_hashes(self) -> None:
        manifest = SessionManifest(
            session_id=uuid4(),
            sample_rate=48_000,
            duration_ms=250,
            tracks=[
                SessionTrackManifest(
                    track_id="beat",
                    role="instrumental",
                    file_path="/tmp/beat.wav",
                    start_timestamp_ms=0,
                    trim_start_ms=0,
                    trim_end_ms=2,
                    file_hash="a" * 64,
                ),
            ],
        )
        with tempfile.TemporaryDirectory() as temp_dir:
            payload = b"same-bytes"

            def render_once(index: int) -> Path:
                output = Path(temp_dir) / f"render-{index}.bin"
                output.write_bytes(payload)
                return output

            report = verify_repeated_render_determinism(manifest, render_once, repeats=3)

        self.assertTrue(report["deterministic"])
        self.assertEqual(report["repeats"], 3)
        self.assertEqual(report["manifest_hash"], manifest.manifest_hash)
        self.assertEqual(len({run["output_sha256"] for run in report["runs"]}), 1)

    def test_sum_and_master_is_bit_identical_for_same_manifest(self) -> None:
        manifest = SessionManifest(
            session_id=uuid4(),
            sample_rate=1000,
            duration_ms=3000,
            tracks=[
                SessionTrackManifest(
                    track_id="beat",
                    role="instrumental",
                    file_path="/tmp/beat.wav",
                    start_timestamp_ms=0,
                    trim_start_ms=0,
                    trim_end_ms=3000,
                    file_hash="a" * 64,
                ),
                SessionTrackManifest(
                    track_id="lead",
                    role="lead",
                    file_path="/tmp/lead.wav",
                    start_timestamp_ms=500,
                    trim_start_ms=0,
                    trim_end_ms=2000,
                    file_hash="b" * 64,
                ),
            ],
        )
        track_tensors = {
            "beat": torch.full((2, 3000), 0.1, dtype=torch.float32),
            "lead": torch.full((2, 2000), 0.05, dtype=torch.float32),
        }
        processor = PedalboardProcessor(sample_rate=1000)

        def deterministic_mastering_chain(
            summed_mix: torch.Tensor,
            profile_targets: dict[str, object],
            output_path: str | Path,
            **_: object,
        ) -> dict[str, object]:
            saved_path = save_audio_tensor_as_wav(summed_mix, 1000, output_path, codec="pcm_s24le")
            return {
                "output_path": saved_path,
                "warning_flag": [],
                "applied_profile": dict(profile_targets),
                "clip_output": True,
                "output_codec": "pcm_s24le",
                "loudness_correction_db": 0.0,
            }

        processor.apply_mastering_chain = deterministic_mastering_chain  # type: ignore[method-assign]

        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)

            def render_once(index: int) -> Path:
                result = processor.sum_and_master(
                    torch.zeros((2, 1), dtype=torch.float32),
                    {},
                    {
                        "profile_name": "diverze_signature",
                        "enable_vocal_sidechain": False,
                        "instrumental_gain_db": 0.0,
                    },
                    output_path=temp_root / f"render-{index}.wav",
                    override_bounds=True,
                    sample_rate=1000,
                    session_manifest=manifest,
                    track_tensors=track_tensors,
                )
                return Path(result["output_path"])

            report = verify_repeated_render_determinism(manifest, render_once, repeats=3)

        self.assertTrue(report["deterministic"])
        self.assertEqual(report["engine_version"], manifest.engine_version)
        self.assertEqual(len(report["runs"]), 3)
        self.assertEqual(len({run["output_sha256"] for run in report["runs"]}), 1)


if __name__ == "__main__":  # pragma: no cover
    unittest.main()
