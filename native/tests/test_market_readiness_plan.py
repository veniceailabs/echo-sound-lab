from __future__ import annotations

import unittest

from engine.market_readiness_plan import get_market_readiness_plan


class MarketReadinessPlanTests(unittest.TestCase):
    def test_plan_exposes_pre_market_status_and_gate_counts(self) -> None:
        plan = get_market_readiness_plan()
        self.assertEqual(plan["status"], "pre_market")
        self.assertIn("weaknesses", plan)
        self.assertGreaterEqual(plan["weakness_counts"]["p0"], 1)
        self.assertGreaterEqual(plan["weakness_counts"]["total"], 16)
        self.assertTrue(any(item["id"] == "W-01" for item in plan["weaknesses"]))

    def test_plan_includes_roadmap_and_definition(self) -> None:
        plan = get_market_readiness_plan()
        self.assertEqual(len(plan["phases"]), 12)
        self.assertTrue(any(phase["id"] == 0 for phase in plan["phases"]))
        self.assertTrue(any("Preserve intended performance" in item for item in plan["definition_of_market_ready"]))


if __name__ == "__main__":  # pragma: no cover
    unittest.main()
