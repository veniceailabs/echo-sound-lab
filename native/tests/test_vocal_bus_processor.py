from __future__ import annotations

import unittest

import numpy as np
import torch

from engine.dsp_processor import VocalBusProcessor


class VocalBusProcessorTests(unittest.TestCase):
    def setUp(self) -> None:
        self.processor = VocalBusProcessor(sample_rate=48_000)

    def test_phrase_rider_reduces_phrase_level_gap(self) -> None:
        audio = np.zeros((2, 24_000), dtype=np.float32)
        phrase_a = 0.32 * np.sin(2.0 * np.pi * 220.0 * np.arange(5_000, dtype=np.float32) / 48_000.0)
        phrase_b = 0.05 * np.sin(2.0 * np.pi * 220.0 * np.arange(5_000, dtype=np.float32) / 48_000.0)
        audio[:, 2_000:7_000] = phrase_a
        audio[:, 15_000:20_000] = phrase_b
        tensor = torch.from_numpy(audio)

        ridden, report = self.processor._apply_phrase_rider(tensor, role="verse")

        first_phrase_rms = float(torch.sqrt(torch.mean(ridden[:, 2_000:7_000].pow(2)) + 1e-12).item())
        second_phrase_rms = float(torch.sqrt(torch.mean(ridden[:, 15_000:20_000].pow(2)) + 1e-12).item())
        self.assertGreaterEqual(report["phrase_count"], 1)
        self.assertLess(abs(first_phrase_rms - second_phrase_rms), 0.20)
        self.assertTrue(any(abs(event["gain_db"]) > 0.1 for event in report["events"]))

    def test_analyze_vocal_stem_flags_clipping_and_sibilance(self) -> None:
        timeline = np.arange(48_000, dtype=np.float32) / 48_000.0
        clipped = 1.25 * np.sin(2.0 * np.pi * 220.0 * timeline)
        sibilant = 0.55 * np.sin(2.0 * np.pi * 7_200.0 * timeline)
        mono = np.clip(clipped + sibilant, -1.0, 1.0)
        tensor = torch.from_numpy(np.stack([mono, mono], axis=0))

        report = self.processor.analyze_vocal_stem(tensor)

        self.assertTrue(report["clipping_detected"])
        self.assertGreater(report["sibilance_ratio"], 0.12)
        self.assertIn("apply_peak_recovery", report["recommended_actions"])
        self.assertIn("apply_deesser", report["recommended_actions"])

    def test_process_vocal_stem_returns_role_aware_report(self) -> None:
        audio = np.zeros((2, 48_000), dtype=np.float32)
        phrase_a = 0.18 * np.sin(2.0 * np.pi * 200.0 * np.arange(8_000, dtype=np.float32) / 48_000.0)
        phrase_b = 0.10 * np.sin(2.0 * np.pi * 260.0 * np.arange(10_000, dtype=np.float32) / 48_000.0)
        audio[:, 4_000:12_000] = phrase_a
        audio[:, 22_000:32_000] = phrase_b
        tensor = torch.from_numpy(audio)

        processed, report = self.processor.process_vocal_stem(
            tensor,
            "diverze_signature",
            role="hook",
            return_report=True,
        )

        self.assertEqual(report["role"], "hook")
        self.assertEqual(report["profile_name"], "diverze_signature")
        self.assertGreaterEqual(report["phrase_rider"]["phrase_count"], 1)
        self.assertTrue(report["serial_chain_stages"])
        self.assertIn("room", report["send_report"]["sends"])
        self.assertTrue(report["send_report"]["mono_compatibility"]["lead_preserved"])
        self.assertEqual(tuple(processed.shape), tuple(tensor.shape))

    def test_aux_sends_keep_support_wetter_than_dry_but_lighter_than_lead(self) -> None:
        audio = np.zeros((2, 48_000), dtype=np.float32)
        phrase = 0.14 * np.sin(2.0 * np.pi * 240.0 * np.arange(10_000, dtype=np.float32) / 48_000.0)
        audio[:, 8_000:18_000] = phrase
        tensor = torch.from_numpy(audio)

        lead_processed, lead_report = self.processor.process_vocal_stem(
            tensor,
            "diverze_signature",
            role="lead",
            return_report=True,
        )
        support_processed, support_report = self.processor.process_vocal_stem(
            tensor,
            "support_clean",
            role="adlib",
            return_report=True,
        )

        self.assertGreater(len(lead_report["send_report"]["sends"]), len(support_report["send_report"]["sends"]))
        self.assertIn("delay", lead_report["send_report"]["sends"])
        self.assertNotIn("delay", support_report["send_report"]["sends"])
        lead_delta = float(torch.mean(torch.abs(lead_processed.detach().to("cpu") - tensor)).item())
        support_delta = float(torch.mean(torch.abs(support_processed.detach().to("cpu") - tensor)).item())
        self.assertGreater(lead_delta, 0.0)
        self.assertGreater(support_delta, 0.0)


if __name__ == "__main__":  # pragma: no cover
    unittest.main()
