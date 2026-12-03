from __future__ import annotations

import math
import shutil
import tempfile
import unittest
import wave
from pathlib import Path

import numpy as np

from engine.preflight import SessionPreflight


def _write_wav(
    path: Path,
    *,
    sample_rate: int = 48_000,
    seconds: float = 0.5,
    frequency: float = 220.0,
    leading_silence_seconds: float = 0.0,
) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    frame_count = int(sample_rate * seconds)
    silence_frames = int(sample_rate * leading_silence_seconds)
    timeline = np.arange(frame_count, dtype=np.float32) / float(sample_rate)
    waveform = 0.2 * np.sin(2.0 * math.pi * frequency * timeline)
    if silence_frames:
        waveform = np.concatenate([np.zeros(silence_frames, dtype=np.float32), waveform], axis=0)
    pcm = np.clip(waveform * 32767.0, -32768, 32767).astype(np.int16)
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(sample_rate)
        handle.writeframes(pcm.tobytes())
    return path


@unittest.skipIf(shutil.which("ffmpeg") is None, "ffmpeg is required for audio probing in tests")
class SessionPreflightTests(unittest.TestCase):
    def test_detect_duplicates_quarantines_identical_files(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            original = _write_wav(root / "hook.wav", frequency=440.0)
            duplicate = root / "hook copy.wav"
            duplicate.write_bytes(original.read_bytes())
            unique = _write_wav(root / "verse.wav", frequency=330.0)

            report = SessionPreflight().detect_duplicates([original, duplicate, unique])

            self.assertEqual([path.name for path in report["unique_files"]], ["hook.wav", "verse.wav"])
            self.assertEqual(len(report["duplicates"]), 1)
            self.assertIn("Skipped duplicate upload", report["warnings"][0])

    def test_silence_aware_trim_preserves_offset_in_milliseconds(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            path = _write_wav(
                Path(temp_dir) / "lead.wav",
                frequency=330.0,
                leading_silence_seconds=0.12,
            )

            trim = SessionPreflight().silence_aware_trim(path)

            self.assertGreaterEqual(trim["trim_start_ms"], 90)
            self.assertLessEqual(trim["trim_start_ms"], 140)
            self.assertGreater(trim["trim_end_ms"], trim["trim_start_ms"])

    def test_detect_duplicates_flags_correlated_and_phase_inverted_content(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            rng = np.random.default_rng(7)
            sample_rate = 48_000
            dry_signal = np.clip(rng.standard_normal(sample_rate // 2).astype(np.float32) * 0.12, -0.9, 0.9)

            def _write_custom(path: Path, signal: np.ndarray, silence_seconds: float) -> Path:
                silence = np.zeros(int(sample_rate * silence_seconds), dtype=np.float32)
                waveform = np.concatenate([silence, signal], axis=0)
                pcm = np.clip(waveform * 32767.0, -32768, 32767).astype(np.int16)
                with wave.open(str(path), "wb") as handle:
                    handle.setnchannels(1)
                    handle.setsampwidth(2)
                    handle.setframerate(sample_rate)
                    handle.writeframes(pcm.tobytes())
                return path

            original = _write_custom(root / "lead.wav", dry_signal, 0.12)
            shifted_duplicate = _write_custom(root / "lead_shifted.wav", dry_signal, 0.02)

            inverted = root / "lead_inverted.wav"
            with wave.open(str(original), "rb") as source:
                frames = source.readframes(source.getnframes())
                sample_rate = source.getframerate()
            pcm = np.frombuffer(frames, dtype=np.int16).copy()
            inverted_pcm = (-pcm).astype(np.int16)
            with wave.open(str(inverted), "wb") as handle:
                handle.setnchannels(1)
                handle.setsampwidth(2)
                handle.setframerate(sample_rate)
                handle.writeframes(inverted_pcm.tobytes())

            report = SessionPreflight().detect_duplicates([original, shifted_duplicate, inverted])

            self.assertEqual(len(report["duplicates"]), 0)
            self.assertEqual(len(report["correlated_duplicates"]), 1)
            self.assertEqual(report["correlated_duplicates"][0]["relationship"], "aligned_duplicate")
            self.assertGreaterEqual(len(report["polarity_warnings"]), 1)
            self.assertTrue(
                all(item["relationship"] == "phase_inverted_duplicate" for item in report["polarity_warnings"])
            )
            self.assertTrue(any("highly correlated vocal content" in warning for warning in report["warnings"]))
            self.assertTrue(any("polarity-inverted duplicate" in warning for warning in report["warnings"]))


if __name__ == "__main__":  # pragma: no cover
    unittest.main()
