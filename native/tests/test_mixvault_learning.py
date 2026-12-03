from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from engine.memory import MixVault


class MixVaultLearningTests(unittest.TestCase):
    def test_quarantined_rows_are_excluded_until_promoted(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            vault = MixVault(Path(temp_dir) / "vault.sqlite3")
            quarantined_id = vault.record_mix(
                {"feature": 1},
                {"target": 2},
                manual_tweaks={"trainer_report": {"report_path": "/tmp/report.json"}},
                score=0.9,
                genre_label="test",
                learning_status="quarantined",
                consent_state="pending",
                source_kind="proof_render_candidate",
                lineage={"report_path": "/tmp/report.json"},
                promotion_notes="awaiting approval",
            )
            self.assertEqual(quarantined_id, 1)
            self.assertEqual(vault.fetch_successful_mixes(), [])

            promoted_id = vault.promote_mix_by_report_path("/tmp/report.json", feedback={"score": 1.0}, genre_label="accepted")
            self.assertEqual(promoted_id, quarantined_id)
            mixes = vault.fetch_successful_mixes()
            self.assertEqual(len(mixes), 1)
            self.assertEqual(mixes[0]["learning_status"], "promoted")
            self.assertEqual(mixes[0]["consent_state"], "approved")
            self.assertEqual(mixes[0]["genre_label"], "accepted")


if __name__ == "__main__":  # pragma: no cover
    unittest.main()
