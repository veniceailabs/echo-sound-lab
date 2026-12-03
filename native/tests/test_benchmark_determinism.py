from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from uuid import uuid4

import torch

from engine.dsp_processor import PedalboardProcessor
from engine.manifest import SessionManifest, SessionTrackManifest
from engine.render_determinism import verify_repeated_render_determinism
from utils.audio_io import load_audio_tensor, save_audio_tensor_as_wav


FIXTURE_ROOT = Path("/Users/DRA/apps/echo-sound-lab-core/tests/fixtures/benchmarks/ocean_eyes")
INSTRUMENTAL_FIXTURE = FIXTURE_ROOT / "golden_master.wav"
LEAD_FIXTURE = FIXTURE_ROOT / "stems" / "Tracking Vocal#177.wav"


class BenchmarkDeterminismTests(unittest.TestCase):
    def test_ocean_eyes_fixture_repeats_bit_identically(self) -> None:
        if not INSTRUMENTAL_FIXTURE.exists() or not LEAD_FIXTURE.exists():
            self.skipTest("ocean_eyes benchmark fixture is not available")

        sample_rate = 48_000
        clip_ms = 1500
        clip_samples = int(sample_rate * (clip_ms / 1000.0))
        beat_tensor, _ = load_audio_tensor(INSTRUMENTAL_FIXTURE, target_sample_rate=sample_rate)
        lead_tensor, _ = load_audio_tensor(LEAD_FIXTURE, target_sample_rate=sample_rate)
        beat_tensor = beat_tensor[:, :clip_samples]
        lead_tensor = lead_tensor[:, :clip_samples]

        manifest = SessionManifest(
            session_id=uuid4(),
            sample_rate=sample_rate,
            duration_ms=clip_ms + 250,
            tracks=[
                SessionTrackManifest(
                    track_id="beat",
                    role="instrumental",
                    file_path=str(INSTRUMENTAL_FIXTURE),
                    start_timestamp_ms=0,
                    trim_start_ms=0,
                    trim_end_ms=clip_ms,
                    file_hash="a" * 64,
                ),
                SessionTrackManifest(
                    track_id="lead",
                    role="lead",
                    file_path=str(LEAD_FIXTURE),
                    start_timestamp_ms=250,
                    trim_start_ms=0,
                    trim_end_ms=clip_ms,
                    file_hash="b" * 64,
                ),
            ],
        )
        track_tensors = {"beat": beat_tensor, "lead": lead_tensor}
        processor = PedalboardProcessor(sample_rate=sample_rate)

        def deterministic_mastering_chain(
            summed_mix: torch.Tensor,
            profile_targets: dict[str, object],
            output_path: str | Path,
            **_: object,
        ) -> dict[str, object]:
            saved_path = save_audio_tensor_as_wav(summed_mix, sample_rate, output_path, codec="pcm_s24le")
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
                    output_path=temp_root / f"ocean-eyes-repeat-{index}.wav",
                    override_bounds=True,
                    sample_rate=sample_rate,
                    session_manifest=manifest,
                    track_tensors=track_tensors,
                )
                return Path(result["output_path"])

            report = verify_repeated_render_determinism(manifest, render_once, repeats=2)

        self.assertTrue(report["deterministic"])
        self.assertEqual(report["manifest_hash"], manifest.manifest_hash)
        self.assertEqual(report["engine_version"], manifest.engine_version)
        self.assertEqual(len({run["output_sha256"] for run in report["runs"]}), 1)


if __name__ == "__main__":  # pragma: no cover
    unittest.main()
