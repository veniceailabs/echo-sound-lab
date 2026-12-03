from __future__ import annotations

import unittest

from engine.release_audit import build_release_audit_report


class ReleaseAuditTests(unittest.TestCase):
    def test_audit_report_reads_session_ledger(self) -> None:
        report = build_release_audit_report()
        self.assertEqual(report["schema_version"], 1)
        self.assertGreaterEqual(report["session_counts"]["total"], 2)
        self.assertGreaterEqual(report["session_counts"]["approved"], 1)
        self.assertGreaterEqual(len(report["gates"]), 1)
        self.assertTrue(any(gate["id"] == "W-09" for gate in report["gates"]))


if __name__ == "__main__":  # pragma: no cover
    unittest.main()
