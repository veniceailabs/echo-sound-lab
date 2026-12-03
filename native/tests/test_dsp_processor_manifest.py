from __future__ import annotations

from pathlib import Path
import unittest
from uuid import uuid4

import torch

from engine.dsp_processor import PedalboardProcessor
from engine.manifest import SessionManifest, SessionTrackManifest


class ManifestMixResolutionTests(unittest.TestCase):
    def test_manifest_alignment_respects_trim_and_start_offsets(self) -> None:
        processor = PedalboardProcessor(sample_rate=48_000)
        manifest = SessionManifest(
            session_id=uuid4(),
            sample_rate=48_000,
            duration_ms=500,
            tracks=[
                SessionTrackManifest(
                    track_id="beat",
                    role="instrumental",
                    file_path="/tmp/beat.wav",
                    start_timestamp_ms=0,
                    trim_start_ms=0,
                    trim_end_ms=4,
                    file_hash="a" * 64,
                ),
                SessionTrackManifest(
                    track_id="lead",
                    role="lead",
                    file_path="/tmp/lead.wav",
                    start_timestamp_ms=2,
                    trim_start_ms=1,
                    trim_end_ms=4,
                    file_hash="b" * 64,
                ),
            ],
        )
        track_tensors = {
            "beat": torch.tensor([[1.0, 1.0, 1.0, 1.0], [1.0, 1.0, 1.0, 1.0]], dtype=torch.float32),
            "lead": torch.tensor([[0.0, 2.0, 2.0, 2.0], [0.0, 2.0, 2.0, 2.0]], dtype=torch.float32),
        }

        vocals, instrumentals, report = processor._resolve_manifest_mix_inputs(manifest, track_tensors, 1000)

        self.assertEqual(vocals.shape[-1], 5)
        self.assertEqual(instrumentals["other"].shape[-1], 5)
        self.assertTrue(torch.equal(vocals[0].cpu(), torch.tensor([0.0, 0.0, 2.0, 2.0, 2.0])))
        self.assertTrue(torch.equal(instrumentals["other"][0].cpu(), torch.tensor([1.0, 1.0, 1.0, 1.0, 0.0])))
        self.assertEqual(report["track_count"], 2)
        self.assertEqual(len(report["placements"]), 2)

    def test_manifest_resolution_keeps_support_roles_separate(self) -> None:
        processor = PedalboardProcessor(sample_rate=48_000)
        manifest = SessionManifest(
            session_id=uuid4(),
            sample_rate=48_000,
            duration_ms=500,
            tracks=[
                SessionTrackManifest(
                    track_id="beat",
                    role="instrumental",
                    file_path="/tmp/beat.wav",
                    start_timestamp_ms=0,
                    trim_start_ms=0,
                    trim_end_ms=6,
                    file_hash="a" * 64,
                ),
                SessionTrackManifest(
                    track_id="lead",
                    role="lead",
                    file_path="/tmp/lead.wav",
                    start_timestamp_ms=0,
                    trim_start_ms=0,
                    trim_end_ms=4,
                    file_hash="b" * 64,
                ),
                SessionTrackManifest(
                    track_id="adlib",
                    role="adlib",
                    file_path="/tmp/adlib.wav",
                    start_timestamp_ms=1,
                    trim_start_ms=0,
                    trim_end_ms=4,
                    file_hash="c" * 64,
                ),
            ],
        )
        track_tensors = {
            "beat": torch.tensor([[1.0, 1.0, 1.0, 1.0, 1.0, 1.0], [1.0, 1.0, 1.0, 1.0, 1.0, 1.0]], dtype=torch.float32),
            "lead": torch.tensor([[0.5, 0.5, 0.5, 0.5], [0.5, 0.5, 0.5, 0.5]], dtype=torch.float32),
            "adlib": torch.tensor([[0.25, 0.25, 0.25, 0.25], [0.25, 0.25, 0.25, 0.25]], dtype=torch.float32),
        }

        vocals, stems, report = processor._resolve_manifest_mix_inputs(manifest, track_tensors, 1000)

        self.assertIn("vocal_support_adlib", stems)
        self.assertEqual(report["support_role_counts"]["adlib"], 1)
        self.assertTrue(torch.equal(vocals[0].cpu(), torch.tensor([0.5, 0.5, 0.5, 0.5, 0.0, 0.0])))
        self.assertTrue(torch.equal(stems["vocal_support_adlib"][0].cpu(), torch.tensor([0.0, 0.25, 0.25, 0.25, 0.25, 0.0])))

    def test_support_ducking_reduces_support_gain_under_active_lead(self) -> None:
        processor = PedalboardProcessor(sample_rate=1000)
        lead = torch.zeros((2, 1000), dtype=torch.float32)
        lead[:, 200:700] = 0.4
        support = {"vocal_support_adlib": torch.full((2, 1000), 0.2, dtype=torch.float32)}

        ducked, report = processor._duck_support_vocals(
            lead,
            support,
            1000,
            {"support_duck_threshold_rms": 0.01, "support_duck_db": -3.0, "adlib_duck_db": -6.0},
        )

        active_rms = float(torch.sqrt(torch.mean(ducked[:, 280:620].pow(2)) + 1e-12).item())
        idle_rms = float(torch.sqrt(torch.mean(ducked[:, 0:120].pow(2)) + 1e-12).item())
        self.assertTrue(report["enabled"])
        self.assertLess(active_rms, idle_rms)
        self.assertIn("vocal_support_adlib", report["roles"])

    def test_sum_and_master_uses_section_vocal_targets(self) -> None:
        processor = PedalboardProcessor(sample_rate=1000)
        captured: dict[str, torch.Tensor] = {}

        def fake_apply_mastering_chain(
            summed_mix: torch.Tensor,
            profile_targets: dict[str, object],
            output_path: str | Path,
            **_: object,
        ) -> dict[str, object]:
            captured["summed"] = summed_mix.detach().to("cpu").clone()
            return {
                "output_path": Path(output_path),
                "warning_flag": [],
                "applied_profile": dict(profile_targets),
                "clip_output": True,
                "output_codec": None,
                "loudness_correction_db": 0.0,
            }

        processor.apply_mastering_chain = fake_apply_mastering_chain  # type: ignore[method-assign]

        vocal = torch.full((2, 3000), 0.1, dtype=torch.float32)
        beat = torch.full((2, 3000), 0.1, dtype=torch.float32)
        result = processor.sum_and_master(
            vocal,
            {"other": beat},
            {
                "profile_name": "diverze_signature",
                "target_vocal_to_beat_rms_ratio": 1.0,
                "instrumental_gain_db": 0.0,
                "enable_vocal_sidechain": False,
                "section_vocal_targets": [
                    {"role": "verse", "start_seconds": 0.0, "end_seconds": 1.5, "target_ratio": 0.6, "min_gain_db": -6.0, "max_gain_db": 0.0},
                    {"role": "hook", "start_seconds": 1.5, "end_seconds": 3.0, "target_ratio": 1.8, "min_gain_db": 0.0, "max_gain_db": 6.0},
                ],
            },
            output_path="/tmp/section-target-test.wav",
            override_bounds=True,
            sample_rate=1000,
        )

        adjusted_vocals = captured["summed"] - beat
        verse_rms = float(torch.sqrt(torch.mean(adjusted_vocals[:, :1400].pow(2)) + 1e-12).item())
        hook_rms = float(torch.sqrt(torch.mean(adjusted_vocals[:, 1700:2900].pow(2)) + 1e-12).item())

        self.assertGreater(hook_rms, verse_rms)
        self.assertEqual(result["section_vocal_report"]["mode"], "section")
        self.assertEqual(result["section_vocal_report"]["section_count"], 2)
        reported_roles = {section["role"] for section in result["section_vocal_report"]["sections"]}
        self.assertEqual(reported_roles, {"verse", "hook"})


if __name__ == "__main__":  # pragma: no cover
    unittest.main()
