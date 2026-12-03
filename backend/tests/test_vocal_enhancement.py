"""
Vocal enhancement engine checks, runnable with the standard library:

    python -m unittest backend.tests.test_vocal_enhancement

Two bugs made /enhance-vocal fail on every request: the doubling stage blended
a time-stretched copy that came out shorter than the take, and stereo takes
(channels x samples, as librosa loads them with mono=False) were analyzed as if
the first axis were time.
"""

import unittest

import numpy as np

from backend.vocal_enhancement_engine import VocalEnhancementEngine, VocalProcessor

SR = 48000


def tone(seconds=1.0, freq=220.0):
    t = np.arange(int(SR * seconds)) / SR
    return (0.3 * np.sin(2 * np.pi * freq * t) + 0.1 * np.sin(2 * np.pi * 3 * freq * t)).astype(np.float32)


class DoublingTest(unittest.TestCase):
    def test_keeps_the_take_length_for_mono_and_stereo(self):
        mono = tone()
        stereo = np.stack([mono, mono * 0.5])
        for take in (mono, stereo):
            out = VocalProcessor.apply_doubling(take, delay_ms=20, amount=0.3)
            self.assertEqual(out.shape, take.shape)
            self.assertTrue(np.isfinite(out).all())

    def test_delays_along_time_not_across_channels(self):
        left = np.zeros(SR, dtype=np.float32)
        right = np.zeros(SR, dtype=np.float32)
        right[1000] = 1.0
        out = VocalProcessor.apply_doubling(np.stack([left, right]), delay_ms=20, amount=0.3)
        # Silence in, silence out: the left channel must not pick up the right one.
        self.assertLess(float(np.max(np.abs(out[0]))), 1e-6)


class EnhanceTest(unittest.TestCase):
    def setUp(self):
        self.engine = VocalEnhancementEngine(sr=SR)

    def test_every_intensity_finishes_for_mono(self):
        for intensity in ('subtle', 'balanced', 'aggressive'):
            out, analysis = self.engine.enhance(tone(), intensity=intensity)
            self.assertEqual(out.shape, (SR,))
            self.assertTrue(np.isfinite(out).all())
            self.assertLessEqual(float(np.max(np.abs(out))), 0.951)
            self.assertIsNotNone(analysis.voice_type)

    def test_stereo_keeps_both_channels_and_their_balance(self):
        mono = tone()
        stereo = np.stack([mono, mono * 0.5])
        out, _ = self.engine.enhance(stereo, intensity='balanced')
        self.assertEqual(out.shape, stereo.shape)
        left = float(np.sqrt(np.mean(out[0] ** 2)))
        right = float(np.sqrt(np.mean(out[1] ** 2)))
        self.assertGreater(left, right)

    def test_a_stereo_reference_is_accepted(self):
        mono = tone()
        out, _ = self.engine.enhance(mono, reference=np.stack([tone(freq=330), tone(freq=330)]))
        self.assertEqual(out.shape, mono.shape)


if __name__ == '__main__':
    unittest.main()
