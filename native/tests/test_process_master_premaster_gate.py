from __future__ import annotations

import math
import os
import tempfile
import unittest
import wave
from pathlib import Path

import numpy as np
from fastapi.testclient import TestClient

os.environ.setdefault("ESL_SESSION_DIR", tempfile.mkdtemp(prefix="esl-test-sessions-"))

from api.routes import app  # noqa: E402


def _write_wav(path: Path, sample_rate: int = 48_000, seconds: float = 3.0) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    frame_count = int(sample_rate * seconds)
    timeline = np.arange(frame_count, dtype=np.float32) / float(sample_rate)
    waveform = 0.2 * np.sin(2.0 * math.pi * 220.0 * timeline)
    pcm = np.clip(waveform * 32767.0, -32768, 32767).astype(np.int16)
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(sample_rate)
        handle.writeframes(pcm.tobytes())
    return path


class ProcessMasterPremasterGateTests(unittest.TestCase):
    def test_mastering_blocks_without_premaster_approval(self) -> None:
        client = TestClient(app)
        with tempfile.TemporaryDirectory() as temp_dir:
            source = _write_wav(Path(temp_dir) / "source.wav")
            response = client.post(
                "/api/v1/process/master",
                json={
                    "file_path": str(source),
                    "auto_apply": True,
                    "premaster_approved": False,
                    "target_profile": {"target_lufs": -14.0},
                },
            )
            self.assertEqual(response.status_code, 422)
            detail = response.json()["detail"]
            self.assertIn("Premaster approval is required", detail)

    def test_mastering_allows_approved_premaster(self) -> None:
        client = TestClient(app)
        with tempfile.TemporaryDirectory() as temp_dir:
            source = _write_wav(Path(temp_dir) / "source.wav")
            response = client.post(
                "/api/v1/process/master",
                json={
                    "file_path": str(source),
                    "auto_apply": True,
                    "premaster_approved": True,
                    "premaster_checkpoint_id": "checkpoint-1",
                    "target_profile": {
                        "target_lufs": -14.0,
                        "premaster_approved": True,
                        "premaster_checkpoint_id": "checkpoint-1",
                    },
                },
            )
            self.assertEqual(response.status_code, 200)
            payload = response.json()
            self.assertTrue(payload["auto_apply"])
            self.assertEqual(payload["target_profile"]["premaster_checkpoint_id"], "checkpoint-1")


if __name__ == "__main__":  # pragma: no cover
    unittest.main()
