from __future__ import annotations

import math
import tempfile
import unittest
import wave
from pathlib import Path

import numpy as np
from fastapi.testclient import TestClient

from api.routes import app
from engine.premaster_checkpoint import build_premaster_checkpoint


def _write_wav(path: Path, *, amplitude: float = 0.2, sample_rate: int = 48_000, seconds: float = 9.0) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    frame_count = int(sample_rate * seconds)
    timeline = np.arange(frame_count, dtype=np.float32) / float(sample_rate)
    pulse = np.where(np.sin(2.0 * math.pi * 0.16 * timeline) > 0, 1.0, 0.18)
    slow_env = pulse * (0.35 + 0.65 * (0.5 * (1 + np.sin(2.0 * math.pi * 0.22 * timeline))))
    waveform = amplitude * slow_env * np.sin(2.0 * math.pi * 220.0 * timeline)
    pcm = np.clip(waveform * 32767.0, -32768, 32767).astype(np.int16)
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(sample_rate)
        handle.writeframes(pcm.tobytes())
    return path


class PremasterCheckpointTests(unittest.TestCase):
    def test_build_checkpoint_flags_safe_premaster(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            source = _write_wav(Path(temp_dir) / "safe.wav", amplitude=0.12)
            checkpoint = build_premaster_checkpoint(source, target_profile={"target_lufs": -14.0})

            self.assertTrue(checkpoint["approved_for_mastering"])
            self.assertTrue(checkpoint["requirements"]["headroom_ok"])
            self.assertTrue(checkpoint["requirements"]["lra_ok"])
            self.assertFalse(checkpoint["blocking_reasons"])
            self.assertIn("checkpoint_id", checkpoint)

    def test_build_checkpoint_blocks_hot_premaster(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            source = _write_wav(Path(temp_dir) / "hot.wav", amplitude=0.92)
            checkpoint = build_premaster_checkpoint(source, target_profile={"target_lufs": -8.0})

            self.assertFalse(checkpoint["approved_for_mastering"])
            self.assertGreater(len(checkpoint["blocking_reasons"]), 0)

    def test_checkpoint_api_returns_report(self) -> None:
        client = TestClient(app)
        with tempfile.TemporaryDirectory() as temp_dir:
            source = _write_wav(Path(temp_dir) / "safe.wav", amplitude=0.12)
            response = client.post(
                "/api/v1/process/premaster-checkpoint",
                json={
                    "file_path": str(source),
                    "target_profile": {"target_lufs": -14.0},
                    "mix_state": {"vocals": {"volume_db": 0}},
                },
            )
            self.assertEqual(response.status_code, 200)
            payload = response.json()
            self.assertEqual(payload["status"], "ok")
            self.assertIn("checkpoint_id", payload["checkpoint"])


if __name__ == "__main__":  # pragma: no cover
    unittest.main()
