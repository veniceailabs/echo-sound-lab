"""
Mastering engine and API checks, runnable with the standard library:

    python -m unittest backend.tests.test_mastering_engine

Stereo takes arrive as channels x samples (librosa mono=False). The engine
treated the first axis as time, so every stereo master failed. The compressor
and limiter now use one linked detector for both channels, the meter adds the
channels' power as BS.1770 does, and analysis reads the mid signal.
"""

import json
import unittest

import numpy as np

from backend.mastering_engine import (
    CompressorProcessor,
    LimiterProcessor,
    MasteringEngine,
    _forward_window_max,
)

SR = 48000


def song(seconds=2.0, seed=7):
    rng = np.random.default_rng(seed)
    t = np.arange(int(SR * seconds)) / SR
    x = 0.4 * np.sin(2 * np.pi * 110 * t) + 0.2 * np.sin(2 * np.pi * 440 * t) + 0.05 * rng.standard_normal(t.size)
    x[::4800] += 0.6
    return x


class LimiterTest(unittest.TestCase):
    def test_window_max_matches_a_plain_scan(self):
        values = np.abs(np.random.default_rng(1).standard_normal(5000))
        for window in (1, 2, 7, 480):
            expected = np.array([values[i:i + window].max() for i in range(values.size)])
            np.testing.assert_array_equal(_forward_window_max(values, window), expected)

    def test_holds_the_ceiling(self):
        x = song()
        out = LimiterProcessor.apply_limiter(x, 0.8, 50, SR)
        self.assertLessEqual(float(np.max(np.abs(out))), 0.8 + 1e-9)

    def test_stereo_is_linked(self):
        x = song()
        out = LimiterProcessor.apply_limiter(np.stack([x, x * 0.5]), 0.8, 50, SR)
        # Same gain on both channels, so the right stays exactly half the left.
        np.testing.assert_allclose(out[1], out[0] * 0.5, atol=1e-12)


class CompressorTest(unittest.TestCase):
    def test_stereo_is_linked(self):
        x = song()
        out = CompressorProcessor.apply_compression(np.stack([x, x * 0.5]), SR, -12, 4, 10, 100, 0)
        np.testing.assert_allclose(out[1], out[0] * 0.5, atol=1e-12)

    def test_reduces_peaks_above_threshold(self):
        x = song()
        out = CompressorProcessor.apply_compression(x, SR, -12, 4, 1, 100, 0)
        self.assertLess(float(np.max(np.abs(out))), float(np.max(np.abs(x))))


class MasterTest(unittest.TestCase):
    def setUp(self):
        self.engine = MasteringEngine(sr=SR)

    def test_mono_master_finishes(self):
        out, meta = self.engine.master(song(), genre='pop', style='balanced', target_loudness=-14.0)
        self.assertEqual(out.ndim, 1)
        self.assertTrue(np.isfinite(out).all())
        self.assertTrue(np.isfinite(meta['integrated_loudness']))

    def test_stereo_master_keeps_both_channels_and_the_louder_side(self):
        x = song()
        out, meta = self.engine.master(np.stack([x, x * 0.5]), genre='pop', style='balanced', target_loudness=-14.0)
        self.assertEqual(out.shape, (2, x.size))
        self.assertTrue(np.isfinite(out).all())
        self.assertGreater(float(np.sqrt(np.mean(out[0] ** 2))), float(np.sqrt(np.mean(out[1] ** 2))))
        self.assertLessEqual(float(np.max(np.abs(out))), 1.0 + 1e-9)
        self.assertTrue(np.isfinite(meta['integrated_loudness']))

    def test_identical_channels_stay_identical(self):
        x = song()
        out, _ = self.engine.master(np.stack([x, x]), genre='pop', style='balanced', target_loudness=-14.0)
        np.testing.assert_allclose(out[0], out[1], atol=1e-12)


class ApiJsonTest(unittest.TestCase):
    def test_engine_numbers_become_plain_json(self):
        from backend.mastering_api import _json_safe

        value = _json_safe({
            'lufs': np.float32(-14.25),
            'stages': np.int64(9),
            'bands': np.array([1.5, 2.5]),
            'nested': [np.float64('nan'), np.float32(np.inf), 'pop', True],
        })
        self.assertEqual(json.loads(json.dumps(value, allow_nan=False)), {
            'lufs': -14.25,
            'stages': 9,
            'bands': [1.5, 2.5],
            'nested': [None, None, 'pop', True],
        })


if __name__ == '__main__':
    unittest.main()
