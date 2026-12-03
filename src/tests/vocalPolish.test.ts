import { describe, expect, it } from 'vitest';
import { carveBeatForVocal, polishVocal } from '../services/vocalPolish';
import { monoLows } from '../services/finishSong';
import { bandpass, highShelf, highpass, lowpass, runBiquad } from '../services/dsp/filters';
import { integratedLoudness, truePeakDb } from '../services/dsp/loudness';
import { stereoShape, vocalShape } from '../services/dsp/finishMeasures';

const SR = 44100;

function rng(seed: number) {
  let s = seed;
  return () => ((s = (s * 16807) % 2147483647) / 2147483647) * 2 - 1;
}

/**
 * A home take with the usual faults: phrases that come and go in level (one word in eight 8 dB hot), hot "s"
 * sounds, mic pops under 100 Hz and a little hiss. A voiced buzz through two formants stands in for the voice.
 */
function homeTake(seconds = 16, seed = 5): Float32Array {
  const n = SR * seconds;
  const out = new Float32Array(n);
  const rnd = rng(seed);
  const syll = Math.round(0.18 * SR);
  const f1 = bandpass(600, 4, SR); const f2 = bandpass(1800, 6, SR); const s = bandpass(7000, 1.5, SR);
  const phraseDb = [0, -8, -3, -10];
  let phase = 0;
  for (let start = SR / 4, k = 0; start + syll < n; start += syll, k++) {
    const phrase = Math.floor(start / (2 * SR));
    if ((start / SR) % 2 > 1.7) continue; // a rest at the end of each phrase
    const g = 10 ** ((phraseDb[phrase % 4] + (k % 8 === 3 ? 8 : 0) - 12) / 20);
    const voiced = new Float32Array(syll);
    for (let i = 0; i < syll; i++) {
      phase += (120 + 10 * Math.sin(k)) / SR;
      voiced[i] = (phase % 1) < 0.5 ? 1 : -1;
    }
    const a = runBiquad(voiced, f1); const b = runBiquad(voiced, f2);
    for (let i = 0; i < syll; i++) {
      const env = Math.sin((Math.PI * i) / syll);
      out[start + i] += (a[i] + 0.5 * b[i]) * g * env;
    }
    if (k % 4 === 1) { // an "s"
      const noise = new Float32Array(Math.round(0.06 * SR)).map(() => rnd());
      const hiss = runBiquad(runBiquad(noise, s), s);
      for (let i = 0; i < hiss.length; i++) out[start + i] += hiss[i] * g * 4 * Math.sin((Math.PI * i) / hiss.length);
    }
    if (k % 5 === 2) { // a "p"
      for (let i = 0; i < 0.03 * SR; i++) out[start + i] += Math.sin((2 * Math.PI * 55 * i) / SR) * g * 2.5 * Math.exp(-i / (0.01 * SR));
    }
  }
  for (let i = 0; i < n; i++) out[i] += rnd() * 0.0005;
  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(out[i]));
  for (let i = 0; i < n; i++) out[i] *= 0.5 / peak;
  return out;
}

const stereoOf = (x: Float32Array) => [x, Float32Array.from(x)];

describe('vocal polish', () => {
  const take = homeTake();
  const input = stereoOf(take);
  const before = vocalShape(input, SR);
  const { channels, report } = polishVocal(input, SR, { bpm: 90, space: 'dry' });
  const after = vocalShape(channels, SR);

  it('cleans pops and boom, softens the "s", and evens out the level', () => {
    expect(report.applied).toBe(true);
    expect(after.rumbleDb).toBeLessThan(before.rumbleDb - 6);
    expect(after.sibilancePeakDb).toBeLessThan(before.sibilancePeakDb - 4);
    expect(report.spreadAfterLu).toBeLessThan(report.spreadBeforeLu - 1);
    expect(report.deEssDb).toBeGreaterThan(0);
    expect(report.deEssDb).toBeLessThanOrEqual(8);
    expect(report.popsDb).toBeGreaterThan(3);
  });

  it('keeps the take as loud as it was and never raises its peaks', () => {
    expect(Math.abs(integratedLoudness(channels, SR) - integratedLoudness(input, SR))).toBeLessThan(1);
    expect(truePeakDb(channels)).toBeLessThanOrEqual(truePeakDb(input) + 0.1);
    for (const c of channels) expect(c.every(Number.isFinite)).toBe(true);
  });

  it('never changes the take it was given, and gives the same result every time', () => {
    expect(input[0]).toEqual(take);
    const again = polishVocal(stereoOf(take), SR, { bpm: 90, space: 'dry' });
    expect(again.channels[0]).toEqual(channels[0]);
  });

  it('adds space that lives between the words, in stereo, and dies away', () => {
    const wet = polishVocal(input, SR, { bpm: 90, space: 'room' }).channels;
    const shape = stereoShape(wet, SR);
    expect(shape.correlation).toBeLessThan(0.999); // the plate is wider than the dry voice
    expect(shape.correlation).toBeGreaterThan(0.5); // but the voice stays centred
    // a single burst: the tail is well down two seconds later
    const burst = new Float32Array(SR * 4);
    const rnd = rng(9);
    for (let i = 0; i < SR * 0.3; i++) burst[i] = rnd() * 0.3 * Math.sin((Math.PI * i) / (SR * 0.3));
    const tail = polishVocal(stereoOf(burst), SR, { space: 'lush' }).channels[0];
    const energy = (a: number, b: number) => { let e = 0; for (let i = a; i < b; i++) e += tail[i] * tail[i]; return e; };
    expect(10 * Math.log10(energy(SR * 2.5, SR * 3) / energy(0, SR * 0.5))).toBeLessThan(-40);
  });

  it('claims no pops or "s" sounds for a held note that starts and stops abruptly', () => {
    const note = new Float32Array(SR * 6);
    for (let i = SR; i < SR * 5; i++) note[i] = 0.3 * Math.sin((2 * Math.PI * 330 * i) / SR);
    const out = polishVocal(stereoOf(note), SR, { space: 'dry' });
    expect(out.report.applied).toBe(true);
    expect(out.report.popsDb).toBe(0);
    expect(out.report.deEssDb).toBe(0);
  });

  it('leaves a take too short to judge alone', () => {
    const short = stereoOf(homeTake(16).subarray(0, SR / 2));
    const out = polishVocal(short, SR);
    expect(out.report.applied).toBe(false);
    expect(out.channels[0]).toEqual(short[0]);
    const silent = polishVocal([new Float32Array(SR * 3), new Float32Array(SR * 3)], SR);
    expect(silent.report.applied).toBe(false);
    expect(silent.channels[0].every((v) => v === 0)).toBe(true);
  });

  it('lifts the words band of a dull voice, and leaves a bright one alone', () => {
    const rnd = rng(3);
    const raw = new Float32Array(SR * 12).map((_, i) => rnd() * ((i / SR * 4) % 1 < 0.7 ? 0.2 : 0.004));
    const speech = runBiquad(runBiquad(runBiquad(raw, highpass(100, 0.7, SR)), lowpass(600, 0.5, SR)), highShelf(2000, 3, SR));
    const dull = runBiquad(runBiquad(speech, lowpass(2500, 0.7, SR)), lowpass(2500, 0.7, SR));
    const bright = runBiquad(speech, highShelf(2000, 8, SR));
    const presence = (x: Float32Array) => polishVocal(stereoOf(x), SR, { space: 'dry' }).report.presenceDb;
    const p = { dull: presence(dull), speech: presence(speech), bright: presence(bright) };
    expect(p.dull).toBeGreaterThan(p.speech);
    expect(p.speech).toBeGreaterThanOrEqual(p.bright);
    expect(p.bright).toBe(0);
    expect(p.dull).toBeLessThanOrEqual(3);
  });
});

describe('making room in the beat', () => {
  it('dips the beat\'s word range only while the vocal sings', () => {
    const rnd = rng(4);
    const n = SR * 6;
    const beat = [0, 1].map(() => new Float32Array(n).map(() => rnd() * 0.2));
    const original = beat.map((c) => Float32Array.from(c));
    const vocal = new Float32Array(n);
    for (let i = 0; i < n / 2; i++) vocal[i] = 0.3 * Math.sin((2 * Math.PI * 2500 * i) / SR);
    const dip = carveBeatForVocal(beat, [vocal, vocal], SR, 3);
    expect(dip).toBeGreaterThan(1.5);
    expect(dip).toBeLessThanOrEqual(3);
    const band = bandpass(2500, 2, SR);
    const level = (x: Float32Array, a: number, b: number) => {
      const y = runBiquad(x, band);
      let e = 0;
      for (let i = a; i < b; i++) e += y[i] * y[i];
      return 10 * Math.log10(e);
    };
    expect(level(original[0], SR, 2 * SR) - level(beat[0], SR, 2 * SR)).toBeGreaterThan(1.5); // while singing
    expect(Math.abs(level(original[0], 4 * SR, 5 * SR) - level(beat[0], 4 * SR, 5 * SR))).toBeLessThan(0.2); // in the gap
  });
});

describe('mono lows', () => {
  it('centres wide bass and leaves the rest of the width alone', () => {
    const n = SR * 3;
    const rnd = rng(8);
    const hiL = runBiquad(new Float32Array(n).map(() => rnd() * 0.1), highpass(2000, 0.7, SR));
    const hiR = runBiquad(new Float32Array(n).map(() => rnd() * 0.1), highpass(2000, 0.7, SR));
    const L = new Float32Array(n); const R = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const bass = 0.3 * Math.sin((2 * Math.PI * 50 * i) / SR);
      const wide = 0.2 * Math.sin((2 * Math.PI * 60 * i) / SR);
      L[i] = bass + wide + hiL[i];
      R[i] = bass - wide + hiR[i];
    }
    const highWidth = (l: Float32Array, r: Float32Array) => {
      const hp = highpass(1000, 0.7, SR);
      const a = runBiquad(l, hp); const b = runBiquad(r, hp);
      let side = 0; let mid = 0;
      for (let i = 0; i < n; i++) { side += (a[i] - b[i]) ** 2; mid += (a[i] + b[i]) ** 2; }
      return 10 * Math.log10(side / mid);
    };
    const beforeShape = stereoShape([L, R], SR);
    const beforeHigh = highWidth(L, R);
    expect(monoLows([L, R], SR)).toBe(true);
    const afterShape = stereoShape([L, R], SR);
    expect(afterShape.lowWidthDb).toBeLessThan(beforeShape.lowWidthDb - 20);
    expect(Math.abs(highWidth(L, R) - beforeHigh)).toBeLessThan(0.2); // the highs stay as wide as they were
  });

  it('does nothing to lows that are already centred', () => {
    const n = SR * 2;
    const L = new Float32Array(n).map((_, i) => 0.3 * Math.sin((2 * Math.PI * 50 * i) / SR));
    const R = L.map((v) => v * 0.99);
    const copy = [Float32Array.from(L), Float32Array.from(R)];
    expect(monoLows([L, R], SR)).toBe(false);
    expect(L).toEqual(copy[0]);
    expect(R).toEqual(copy[1]);
  });
});
