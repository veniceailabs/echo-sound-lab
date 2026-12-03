from __future__ import annotations

import json
import math
import tempfile
import unittest
import wave
from pathlib import Path

import numpy as np

from engine.release_benchmark import build_release_benchmark_report


def _write_wav(path: Path, sample_rate: int = 48_000, seconds: float = 1.0, frequency: float = 220.0) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    frame_count = int(sample_rate * seconds)
    timeline = np.arange(frame_count, dtype=np.float32) / float(sample_rate)
    waveform = 0.15 * np.sin(2.0 * math.pi * frequency * timeline)
    pcm = np.clip(waveform * 32767.0, -32768, 32767).astype(np.int16)
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(sample_rate)
        handle.writeframes(pcm.tobytes())
    return path


class ReleaseBenchmarkTests(unittest.TestCase):
    def test_benchmark_report_scores_local_sessions(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            reference = _write_wav(root / "reference.wav", frequency=330.0)
            candidate = _write_wav(root / "candidate.wav", frequency=330.0)
            ledger = {
                "schema_version": 1,
                "created_at": "2026-06-20",
                "source": "test",
                "purpose": "benchmark test",
                "global_lessons": [],
                "sessions": [
                    {
                        "id": "approved_session",
                        "session_root": str(root),
                        "final_proof": str(candidate),
                        "reference_master": str(reference),
                        "accepted_direction": "test",
                        "metrics": {},
                    }
                ],
            }
            ledger_path = root / "ledger.json"
            ledger_path.write_text(json.dumps(ledger), encoding="utf-8")
            report = build_release_benchmark_report(ledger_path)
            self.assertEqual(report["session_counts"]["total"], 1)
            self.assertEqual(report["session_counts"]["evaluated"], 1)
            self.assertGreaterEqual(report["average_match_score"], 0.0)
            self.assertTrue(report["results"][0]["parity_pass"])


if __name__ == "__main__":  # pragma: no cover
    unittest.main()
