from __future__ import annotations

import unittest

from engine.product_capabilities import score_capabilities
from engine.release_readiness import get_release_readiness_report


class ReleaseReadinessTests(unittest.TestCase):
    def test_score_capabilities_exposes_implementation_progress_only(self) -> None:
        summary = score_capabilities()
        self.assertIn("implementation_progress_percent", summary)
        self.assertIn("market_ready", summary)
        self.assertIn("release_stage", summary)
        self.assertNotIn("readiness_percent", summary)

    def test_release_readiness_is_pre_market_with_blockers(self) -> None:
        report = get_release_readiness_report(score_capabilities())
        self.assertFalse(report["market_ready"])
        self.assertEqual(report["release_stage"], "pre_market")
        self.assertGreater(report["gate_counts"]["blocked"], 0)
        self.assertIn("W-01", report["p0_blockers"])
        self.assertTrue(any(gate["severity"] == "P0" for gate in report["gates"]))
        self.assertEqual(report["market_readiness_plan"]["status"], "pre_market")
        self.assertGreaterEqual(report["market_readiness_plan"]["weakness_counts"]["p0"], 1)


if __name__ == "__main__":  # pragma: no cover
    unittest.main()
