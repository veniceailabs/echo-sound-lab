import { beforeAll, describe, expect, test } from 'vitest';
import {
  renderStarterBeat, STARTER_BEATS, STARTER_BEAT_LUFS, type RenderedStarterBeat,
} from '../services/starterBeats';
import { integratedLoudness, truePeakDb } from '../services/dsp/loudness';

const SR = 44100;
const rendered = new Map<string, RenderedStarterBeat>();

beforeAll(() => {
  for (const info of STARTER_BEATS) rendered.set(info.id, renderStarterBeat(info.id, SR));
}, 120_000);

const sectionLoudness = (r: RenderedStarterBeat, name: string) => {
  const s = r.sections.find((x) => x.name === name)!;
  const a = Math.round(s.startBar * r.barSeconds * r.sampleRate);
  const b = Math.round((s.startBar + s.bars) * r.barSeconds * r.sampleRate);
  return integratedLoudness(r.channels.map((c) => c.subarray(a, b)), r.sampleRate);
};

describe('starter beats', () => {
  test('there are four, each with a name, a style and a tempo a singer can count', () => {
    expect(STARTER_BEATS).toHaveLength(4);
    for (const b of STARTER_BEATS) {
      expect(b.name.length).toBeGreaterThan(0);
      expect(b.style.length).toBeGreaterThan(0);
      expect(b.bpm).toBeGreaterThanOrEqual(70);
      expect(b.bpm).toBeLessThanOrEqual(150);
    }
  });

  test.each(STARTER_BEATS.map((b) => [b.name, b.id]))('%s is a full song: stereo, over a minute, every sample finite', (_name, id) => {
    const r = rendered.get(id)!;
    expect(r.channels).toHaveLength(2);
    const [L, R] = r.channels;
    expect(L.length).toBe(R.length);
    expect(L.length / SR).toBeGreaterThan(60);
    for (let i = 0; i < L.length; i++) {
      if (!Number.isFinite(L[i]) || !Number.isFinite(R[i])) throw new Error(`sample ${i} is not finite`);
    }
  });

  test.each(STARTER_BEATS.map((b) => [b.name, b.id]))('%s sits at streaming loudness (-14 LUFS) with true peak under -1 dBTP', (_name, id) => {
    const r = rendered.get(id)!;
    expect(Math.abs(integratedLoudness(r.channels, SR) - STARTER_BEAT_LUFS)).toBeLessThanOrEqual(0.5);
    expect(truePeakDb(r.channels)).toBeLessThanOrEqual(-1);
  });

  test.each(STARTER_BEATS.map((b) => [b.name, b.id]))('%s is arranged: intro and outro quieter than the hook, and it is really stereo', (_name, id) => {
    const r = rendered.get(id)!;
    expect(r.sections.map((s) => s.name)).toEqual(['Intro', 'Verse', 'Hook', 'Verse', 'Hook', 'Outro']);
    const hook = sectionLoudness(r, 'Hook');
    expect(sectionLoudness(r, 'Intro')).toBeLessThan(hook);
    expect(sectionLoudness(r, 'Outro')).toBeLessThan(hook);
    const [L, R] = r.channels;
    let mid = 0; let side = 0;
    for (let i = 0; i < L.length; i++) { mid += (L[i] + R[i]) ** 2; side += (L[i] - R[i]) ** 2; }
    const sideToMidDb = 10 * Math.log10(side / mid);
    expect(sideToMidDb).toBeGreaterThan(-30); // not mono
    expect(sideToMidDb).toBeLessThan(-3); // and nothing out of phase
  });

  test('sections line up with the bar grid and the tempo', () => {
    for (const info of STARTER_BEATS) {
      const r = rendered.get(info.id)!;
      expect(r.barSeconds).toBeCloseTo((60 / info.bpm) * 4, 6);
      let bar = 0;
      for (const s of r.sections) { expect(s.startBar).toBe(bar); bar += s.bars; }
      expect(r.channels[0].length / SR).toBeGreaterThanOrEqual(bar * r.barSeconds);
    }
  });

  test('the same beat renders to exactly the same samples every time', () => {
    const a = renderStarterBeat('night-drive', 22050);
    const b = renderStarterBeat('night-drive', 22050);
    expect(a.channels[0].length).toBe(b.channels[0].length);
    for (let c = 0; c < 2; c++) {
      for (let i = 0; i < a.channels[c].length; i++) {
        if (a.channels[c][i] !== b.channels[c][i]) throw new Error(`channel ${c} differs at ${i}`);
      }
    }
  }, 30_000);

  test('the four beats sound different from each other', () => {
    const ids = STARTER_BEATS.map((b) => b.id);
    for (let x = 0; x < ids.length; x++) {
      for (let y = x + 1; y < ids.length; y++) {
        const A = rendered.get(ids[x])!.channels[0];
        const B = rendered.get(ids[y])!.channels[0];
        const n = Math.min(A.length, B.length, SR * 30);
        let dot = 0; let aa = 0; let bb = 0;
        for (let i = 0; i < n; i++) { dot += A[i] * B[i]; aa += A[i] * A[i]; bb += B[i] * B[i]; }
        expect(Math.abs(dot / Math.sqrt(aa * bb))).toBeLessThan(0.5);
      }
    }
  });

  test('an unknown beat is refused with a clear message', () => {
    // @ts-expect-error not a beat id
    expect(() => renderStarterBeat('nope', SR)).toThrow(/Unknown starter beat/);
  });
});
