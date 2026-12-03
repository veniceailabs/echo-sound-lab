from __future__ import annotations

import os
import tempfile
import unittest

from fastapi.testclient import TestClient

os.environ.setdefault("ESL_SESSION_DIR", tempfile.mkdtemp(prefix="esl-test-sessions-"))

from api.routes import app


class MarketReadinessPlanApiTests(unittest.TestCase):
    def test_market_readiness_plan_endpoint(self) -> None:
        client = TestClient(app)
        response = client.get("/api/v1/product/market-readiness-plan")
        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["status"], "ok")
        self.assertEqual(payload["plan"]["status"], "pre_market")
        self.assertGreaterEqual(payload["plan"]["weakness_counts"]["p0"], 1)
        self.assertTrue(any(item["id"] == "W-01" for item in payload["plan"]["weaknesses"]))

    def test_product_readiness_embeds_market_readiness_plan(self) -> None:
        client = TestClient(app)
        response = client.get("/api/v1/product/readiness")
        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["readiness"]["market_readiness_plan"]["status"], "pre_market")
        self.assertGreaterEqual(payload["readiness"]["market_readiness_plan"]["weakness_counts"]["total"], 16)


if __name__ == "__main__":  # pragma: no cover
    unittest.main()
