from __future__ import annotations

import unittest
from pathlib import Path

from engine.proof_trainer import ProofMixTrainer, VocalCandidate


class ProofTrainerAutomationPlanTests(unittest.TestCase):
    def test_build_automation_plan_emits_section_vocal_targets_from_arrangement(self) -> None:
        trainer = ProofMixTrainer(sample_rate=48_000)
        selected_vocals = [
            VocalCandidate(path=Path("/tmp/intro.wav"), part_type="intro", duration_seconds=8.0, offset_seconds=0.0, selected=True),
            VocalCandidate(path=Path("/tmp/verse.wav"), part_type="verse", duration_seconds=24.0, offset_seconds=8.0, selected=True),
            VocalCandidate(path=Path("/tmp/hook.wav"), part_type="hook", duration_seconds=16.0, offset_seconds=32.0, selected=True),
        ]

        plan = trainer.build_automation_plan(selected_vocals, reference_style="diverze")

        targets = plan["section_vocal_targets"]
        self.assertEqual([target["role"] for target in targets], ["intro", "verse", "hook"])
        self.assertLess(targets[0]["target_ratio"], targets[1]["target_ratio"])
        self.assertGreater(targets[2]["target_ratio"], targets[1]["target_ratio"])
        self.assertEqual(targets[1]["start_seconds"], 8.0)
        self.assertEqual(targets[1]["end_seconds"], 32.0)


if __name__ == "__main__":  # pragma: no cover
    unittest.main()
