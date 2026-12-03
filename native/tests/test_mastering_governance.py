from __future__ import annotations

import tempfile
import unittest

from engine.mastering_governance import is_premaster_approved, require_premaster_approval


class MasteringGovernanceTests(unittest.TestCase):
    def test_is_premaster_approved_accepts_explicit_flags(self) -> None:
        self.assertTrue(is_premaster_approved({"premaster_approved": True}))
        self.assertTrue(is_premaster_approved({"approval_status": "approved"}))
        self.assertFalse(is_premaster_approved({"premaster_approved": False}))
        self.assertFalse(is_premaster_approved(None))

    def test_require_premaster_approval_raises_without_gate(self) -> None:
        with self.assertRaises(RuntimeError):
            require_premaster_approval({}, context="unit-test")


if __name__ == "__main__":  # pragma: no cover
    unittest.main()
