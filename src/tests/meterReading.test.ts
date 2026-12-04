import { describe, expect, it } from 'vitest';
import { meterReadingOf } from '../services/meterReading';

const sine = (seconds: number, sr: number, peakDb: number, hz = 997) => {
  const amp = 10 ** (peakDb / 20);
  const out = new Float32Array(Math.round(seconds * sr));
  for (let i = 0; i < out.length; i++) out[i] = amp * Math.sin((2 * Math.PI * hz * i) / sr);
  return out;
};

describe('meterReadingOf', () => {
  it('reads a -20 dBFS stereo 997 Hz sine as about -20 LUFS and -20 dBTP', () => {
    const sr = 48000;
    const ch = sine(10, sr, -20);
    const reading = meterReadingOf([ch, Float32Array.from(ch)], sr);
    expect(reading.lufs).toBeGreaterThan(-20.3);
    expect(reading.lufs).toBeLessThan(-19.7);
    expect(reading.truePeak).toBeGreaterThan(-20.2);
    expect(reading.truePeak).toBeLessThan(-19.8);
    expect(reading.lra).toBeLessThan(0.5);
  });

  it('reads a quieter copy as quieter, so a processed file never shows the original numbers', () => {
    const sr = 44100;
    const loud = sine(8, sr, -6);
    const quiet = sine(8, sr, -16);
    const a = meterReadingOf([loud, loud], sr);
    const b = meterReadingOf([quiet, quiet], sr);
    expect(a.lufs - b.lufs).toBeGreaterThan(9.5);
    expect(a.lufs - b.lufs).toBeLessThan(10.5);
    expect(a.truePeak - b.truePeak).toBeGreaterThan(9.5);
  });

  it('gives -Infinity true peak for silence instead of throwing', () => {
    const sr = 44100;
    const silent = new Float32Array(sr * 3);
    const reading = meterReadingOf([silent, silent], sr);
    expect(reading.truePeak).toBe(-Infinity);
  });
});
