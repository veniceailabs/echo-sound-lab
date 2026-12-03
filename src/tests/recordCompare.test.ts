import { describe, expect, it } from 'vitest';
import { aimFor, AIM_LOUDEST_LUFS, AIM_QUIETEST_LUFS, compareWithRecord, profileOf, type RecordProfile } from '../services/recordCompare';
import { highShelf, lowShelf, runBiquad } from '../services/dsp/filters';

const SR = 44100;

function noise(seconds: number, seed: number, amp = 0.2): Float32Array {
  let s = seed;
  return new Float32Array(Math.round(SR * seconds)).map(() => (((s = (s * 16807) % 2147483647) / 2147483647) * 2 - 1) * amp);
}

/** A stand-in song: noise with hits every half second, a little wider on one side. */
function song(seed: number, hit = 4): Float32Array[] {
  const base = noise(12, seed);
  const other = noise(12, seed + 100);
  const L = base.map((v, i) => (i % (SR / 2) < 2000 ? v * hit : v));
  const R = L.map((v, i) => v * 0.9 + other[i] * 0.05);
  return [L, R];
}

describe('comparing with a record you love', () => {
  const mine = profileOf(song(3), SR);

  it('finds nothing to say about the same song', () => {
    expect(compareWithRecord(mine, mine)).toEqual([]);
  });

  it('says the record is louder, by how much, and nothing else when only the level differs', () => {
    const louder = profileOf(song(3).map((c) => c.map((v) => v * 10 ** (3 / 20))), SR);
    const lines = compareWithRecord(mine, louder);
    expect(lines.map((l) => l.id)).toEqual(['loudness']);
    expect(lines[0].recordMore).toBe(true);
    expect(lines[0].amount).toBeCloseTo(3, 1);
    expect(lines[0].words).toBe('The record is 3.0 dB louder.');
  });

  it('finds a brighter record in the top bands and a bassier one in the low bands', () => {
    const bright = profileOf(song(3).map((c) => runBiquad(c, highShelf(5000, 6, SR))), SR);
    const brightIds = compareWithRecord(mine, bright).filter((l) => l.recordMore).map((l) => l.id);
    expect(brightIds).toContain('brightness');
    expect(brightIds).not.toContain('bass');
    const bassy = profileOf(song(3).map((c) => runBiquad(c, lowShelf(150, 6, SR))), SR);
    const bassyLines = compareWithRecord(mine, bassy);
    const bass = bassyLines.find((l) => l.id === 'bass');
    expect(bass?.recordMore).toBe(true);
    expect(bass?.words).toBe('The record has a heavier bass and kick.');
    expect(bassyLines.find((l) => l.id === 'brightness')).toBeUndefined();
  });

  it('tells punchy from squashed, and wide from narrow', () => {
    const squashed = noise(12, 5, 0.3);
    const hits = noise(12, 5, 0.05).map((v, i) => (i % (SR / 2) < 200 ? v * 15 : v));
    const punch = compareWithRecord(profileOf([squashed, squashed], SR), profileOf([hits, hits], SR)).find((l) => l.id === 'punch');
    expect(punch?.recordMore).toBe(true);
    expect(punch?.words).toBe('The record’s hits stand further out of the song.');
    const mono = profileOf([song(3)[0], song(3)[0]], SR);
    const width = compareWithRecord(mono, mine).find((l) => l.id === 'width');
    expect(width?.recordMore).toBe(true);
    expect(width?.words).toBe('The record spreads wider across the speakers.');
  });

  it('aims at the record but keeps loudness within what we will do', () => {
    const base: RecordProfile = { ...mine };
    expect(aimFor('Hot', { ...base, lufs: -5.2 }).lufs).toBe(AIM_LOUDEST_LUFS);
    expect(aimFor('Hot', { ...base, lufs: -5.2 }).recordLufs).toBe(-5.2);
    expect(aimFor('Quiet', { ...base, lufs: -18 }).lufs).toBe(AIM_QUIETEST_LUFS);
    expect(aimFor('Right', { ...base, lufs: -8.34 }).lufs).toBe(-8.3);
    expect(aimFor('Right', base).tone).toEqual(mine.toneProfile);
  });

  it('measures a mono record as centred', () => {
    const m = profileOf([noise(6, 9)], SR);
    expect(m.widthDb).toBe(-Infinity);
    expect(Number.isFinite(m.lufs)).toBe(true);
    expect(m.seconds).toBeCloseTo(6, 3);
  });
});
