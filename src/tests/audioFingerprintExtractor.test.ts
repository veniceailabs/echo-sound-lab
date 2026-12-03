import { describe, it, expect, vi } from 'vitest';
import { AudioFingerprintExtractor } from '../services/knowledge/audioFingerprintExtractor';

// The LUFS service is exercised by its own suite and needs an OfflineAudioContext
// that Node does not provide; stub it so these assertions isolate the fingerprint
// maths. The values are distinct and recognisable so a pass-through failure shows.
vi.mock('../services/lufsMetering', () => ({
  lufsMeteringService: {
    calculateIntegratedLUFS: vi.fn().mockResolvedValue(-14.3),
    calculateTruePeak: vi.fn().mockResolvedValue(-1.2),
  },
}));

/**
 * Fingerprint extraction correctness.
 *
 * The extractor previously returned a hardcoded object — `lufs: -11.4`,
 * `stereoWidth: 0.82`, `transientDensity: 4.2` — behind a `setTimeout(300)` that
 * imitated processing. Downstream consumers presented those constants as
 * measurements of the user's audio.
 *
 * These tests construct signals whose properties are known in advance and assert
 * that the extractor reports them. A return to constants fails immediately,
 * because different inputs must produce different outputs.
 */

const SR = 44100;

class FakeAudioBuffer {
  numberOfChannels: number;
  length: number;
  sampleRate: number;
  private channels: Float32Array[];

  constructor(channels: Float32Array[], sampleRate = SR) {
    this.channels = channels;
    this.numberOfChannels = channels.length;
    this.length = channels[0].length;
    this.sampleRate = sampleRate;
  }
  get duration() { return this.length / this.sampleRate; }
  getChannelData(i: number) { return this.channels[i] ?? this.channels[0]; }
}

function sine(freq: number, seconds: number, amp = 0.5, sampleRate = SR): Float32Array {
  const n = Math.floor(seconds * sampleRate);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = amp * Math.sin((2 * Math.PI * freq * i) / sampleRate);
  return out;
}

function buffer(channels: Float32Array[]): AudioBuffer {
  return new FakeAudioBuffer(channels) as unknown as AudioBuffer;
}

describe('AudioFingerprintExtractor', () => {
  const extractor = new AudioFingerprintExtractor();

  it('rejects an empty buffer instead of returning plausible constants', async () => {
    await expect(
      extractor.extractFingerprint(buffer([new Float32Array(0)])),
    ).rejects.toThrow(/at least one sample/);
  });

  it('measures RMS of a known sine correctly', async () => {
    // RMS of a sine of amplitude a is a/sqrt(2). For a = 0.5 that is 0.3536,
    // i.e. -9.03 dBFS.
    const fp = await extractor.extractFingerprint(buffer([sine(1000, 1.0, 0.5)]));
    expect(fp.rms).toBeCloseTo(20 * Math.log10(0.5 / Math.SQRT2), 1);
  });

  it('places a low tone\'s energy in the low band and a high tone\'s in the high band', async () => {
    const low = await extractor.extractFingerprint(buffer([sine(80, 1.0)]));
    expect(low.spectralBalance.low).toBeGreaterThan(0.8);
    expect(low.spectralBalance.high).toBeLessThan(0.05);

    const high = await extractor.extractFingerprint(buffer([sine(9000, 1.0)]));
    expect(high.spectralBalance.high).toBeGreaterThan(0.8);
    expect(high.spectralBalance.low).toBeLessThan(0.05);
  });

  it('produces a spectral balance that sums to 1', async () => {
    const fp = await extractor.extractFingerprint(buffer([sine(440, 1.0)]));
    const sum = Object.values(fp.spectralBalance).reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1, 5);
  });

  it('reports identical channels as mono: zero width, unity correlation', async () => {
    const s = sine(440, 1.0);
    const fp = await extractor.extractFingerprint(buffer([s, s]));
    expect(fp.stereoWidth).toBeCloseTo(0, 6);
    expect(fp.phaseCorrelation).toBeCloseTo(1, 6);
  });

  it('reports inverted channels as maximally wide and negatively correlated', async () => {
    const s = sine(440, 1.0);
    const inverted = new Float32Array(s.length);
    for (let i = 0; i < s.length; i++) inverted[i] = -s[i];

    const fp = await extractor.extractFingerprint(buffer([s, inverted]));
    expect(fp.stereoWidth).toBeGreaterThan(0.95);
    expect(fp.phaseCorrelation).toBeCloseTo(-1, 5);
  });

  it('reports uncorrelated channels as near-zero correlation', async () => {
    const n = SR;
    const l = new Float32Array(n);
    const r = new Float32Array(n);
    let seed = 12345;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return (seed / 0x7fffffff) * 2 - 1;
    };
    for (let i = 0; i < n; i++) { l[i] = rand() * 0.3; r[i] = rand() * 0.3; }

    const fp = await extractor.extractFingerprint(buffer([l, r]));
    expect(Math.abs(fp.phaseCorrelation)).toBeLessThan(0.1);
  });

  it('detects more onsets in a pulse train than in a sustained tone', async () => {
    const sustained = await extractor.extractFingerprint(buffer([sine(440, 2.0)]));

    // Ten clicks per second.
    const n = SR * 2;
    const pulses = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      if (i % Math.floor(SR / 10) < 200) pulses[i] = 0.8 * Math.sin((2 * Math.PI * 1000 * i) / SR);
    }
    const pulsed = await extractor.extractFingerprint(buffer([pulses]));

    // A sustained tone has no attacks; a naive adaptive threshold reports ~18/s
    // of numerical noise here, so this is the assertion that matters.
    expect(sustained.transientDensity, 'a held tone must not register onsets').toBeLessThan(1);

    // The pulse train is 10 per second by construction; the detector should land
    // near that rather than merely "more than the tone".
    expect(pulsed.transientDensity).toBeGreaterThan(7);
    expect(pulsed.transientDensity).toBeLessThan(13);
  });

  it('reports high sibilance for 5-10 kHz content and low for a bass tone', async () => {
    const sibilant = await extractor.extractFingerprint(buffer([sine(7000, 1.0)]));
    const bass = await extractor.extractFingerprint(buffer([sine(80, 1.0)]));

    expect(sibilant.sibilanceIndex).toBeGreaterThan(0.8);
    expect(bass.sibilanceIndex).toBeLessThan(0.05);
  });

  it('scores low-end translation by harmonic support, not sub energy alone', async () => {
    // A 30 Hz tone alone: nothing for a small speaker to work with.
    const subOnly = await extractor.extractFingerprint(buffer([sine(30, 1.0)]));
    expect(subOnly.lowEndTranslationScore).toBeLessThan(0.2);

    // Fundamental plus harmonic support in the 60-250 Hz region.
    const supported = await extractor.extractFingerprint(buffer([sine(120, 1.0)]));
    expect(supported.lowEndTranslationScore).toBeGreaterThan(0.8);
  });

  it('passes LUFS and true peak through from the metering service', async () => {
    const fp = await extractor.extractFingerprint(buffer([sine(440, 1.0)]));
    expect(fp.lufs).toBe(-14.3);
    expect(fp.truePeak).toBe(-1.2);
  });

  it('produces different fingerprints for different audio', async () => {
    // The decisive guard against a return to hardcoded values.
    const a = await extractor.extractFingerprint(buffer([sine(80, 1.0, 0.2)]));
    const b = await extractor.extractFingerprint(buffer([sine(9000, 1.0, 0.8)]));

    expect(a.rms).not.toBeCloseTo(b.rms, 3);
    expect(a.spectralBalance.low).not.toBeCloseTo(b.spectralBalance.low, 3);
    expect(a.sibilanceIndex).not.toBeCloseTo(b.sibilanceIndex, 3);
  });

  it('emits only finite values in valid ranges', async () => {
    const fp = await extractor.extractFingerprint(buffer([sine(440, 1.0), sine(445, 1.0)]));

    expect(Number.isFinite(fp.rms)).toBe(true);
    expect(fp.stereoWidth).toBeGreaterThanOrEqual(0);
    expect(fp.stereoWidth).toBeLessThanOrEqual(1);
    expect(fp.phaseCorrelation).toBeGreaterThanOrEqual(-1);
    expect(fp.phaseCorrelation).toBeLessThanOrEqual(1);
    expect(fp.sibilanceIndex).toBeGreaterThanOrEqual(0);
    expect(fp.sibilanceIndex).toBeLessThanOrEqual(1);
    expect(fp.maskingIndicators).toBeGreaterThanOrEqual(0);
    expect(fp.maskingIndicators).toBeLessThanOrEqual(1);
    expect(fp.lowEndTranslationScore).toBeGreaterThanOrEqual(0);
    expect(fp.lowEndTranslationScore).toBeLessThanOrEqual(1);
    expect(fp.transientDensity).toBeGreaterThanOrEqual(0);
  });
});
