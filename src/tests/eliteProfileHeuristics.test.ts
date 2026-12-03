import { describe, it, expect } from 'vitest';
import { applyEliteHeuristics } from '../services/finishing/eliteHeuristics';
import { eliteProfiles } from '../services/finishing/eliteEngineerProfiles';
import type { ProcessingConfig, EQBand } from '../types';

/**
 * Elite engineer profile -> DSP config integrity.
 *
 * These profiles previously emitted config in shapes no DSP stage consumed:
 *
 *  - `eq` was written as `{ low, mid, high, bands }` while `EQSettings` is
 *    `EQBand[]`. `setStaticEQ` indexes `settings[i]`, so index 0 was `undefined`
 *    and EVERY filter was flattened to 0 dB — selecting an elite profile actively
 *    neutralised the static EQ instead of shaping it.
 *  - `saturation` was written as `{ amount, mode }` while `SaturationConfig` is
 *    `{ type, amount }`, leaving `type` undefined.
 *  - the mid/side boost was written to `stereoWidener`, which has no consumer
 *    anywhere in the engine, so it was silently discarded.
 *
 * Every assertion below checks the emitted config against the shape the DSP
 * actually reads, so a regression to a non-consumed shape fails here.
 */

const profileIds = Object.keys(eliteProfiles) as Array<keyof typeof eliteProfiles>;

function isEQBandArray(value: unknown): value is EQBand[] {
  return Array.isArray(value);
}

describe('elite profile heuristics emit DSP-consumable config', () => {
  it('has profiles to test', () => {
    expect(profileIds.length).toBeGreaterThan(0);
  });

  it('returns the config untouched when no profile is selected', () => {
    const base: ProcessingConfig = { targetGainDb: -3 };
    expect(applyEliteHeuristics(base)).toBe(base);
    expect(applyEliteHeuristics({ ...base, eliteProfile: 'none' })).toEqual({
      ...base,
      eliteProfile: 'none',
    });
  });

  describe.each(profileIds)('profile: %s', (id) => {
    const profile = eliteProfiles[id];
    const out = applyEliteHeuristics({ eliteProfile: id });

    it('emits eq as an EQBand array, never an object with .bands', () => {
      if (out.eq === undefined) return;
      expect(isEQBandArray(out.eq), 'eq must be EQBand[] — setStaticEQ indexes it').toBe(true);
      expect(out.eq as unknown as Record<string, unknown>).not.toHaveProperty('bands');
    });

    it('emits only EQ bands the engine can realise', () => {
      if (!isEQBandArray(out.eq)) return;
      for (const band of out.eq) {
        expect(Number.isFinite(band.frequency)).toBe(true);
        expect(band.frequency).toBeGreaterThan(0);
        expect(Number.isFinite(band.gain)).toBe(true);
        expect(['lowshelf', 'peaking', 'highshelf', 'lowpass', 'highpass', 'bandpass', 'notch'])
          .toContain(band.type);
      }
    });

    it('emits saturation with a valid `type`, not a `mode`', () => {
      if (!out.saturation) return;
      expect(out.saturation).not.toHaveProperty('mode');
      expect(out.saturation.type, 'saturation.type drives the DSP switch').toBeDefined();
      expect([
        'tape', 'tube', 'transformer', 'digital', 'density',
        'console', 'spiral', 'channel', 'totape', 'purestdrive',
      ]).toContain(out.saturation.type);
      expect(out.saturation.amount).toBeGreaterThanOrEqual(0);
    });

    it('never emits the non-consumed stereoWidener field', () => {
      expect(out).not.toHaveProperty('stereoWidener');
    });

    it('emits a structurally valid stereo imager when it sets one', () => {
      if (!out.stereoImager) return;
      const im = out.stereoImager;
      for (const w of [im.lowWidth, im.midWidth, im.highWidth]) {
        expect(Number.isFinite(w)).toBe(true);
        expect(w).toBeGreaterThanOrEqual(0);
      }
      expect(im.crossovers).toHaveLength(2);
      expect(im.crossovers[0]).toBeLessThan(im.crossovers[1]);
    });
  });

  it('the side-boost heuristic reaches the stereo imager, not a dead field', () => {
    const withSideBoost = profileIds.find(
      (id) => eliteProfiles[id].heuristics.midSideSaturationSideBoostDb,
    );
    if (!withSideBoost) return; // no profile exercises this heuristic

    const out = applyEliteHeuristics({ eliteProfile: withSideBoost });
    const boost = eliteProfiles[withSideBoost].heuristics.midSideSaturationSideBoostDb as number;

    expect(out.stereoImager).toBeDefined();
    expect(out.stereoImager!.midWidth).toBeCloseTo(1 + boost * 0.1, 6);
    expect(out.saturation?.amount).toBeGreaterThanOrEqual(0.4);
    expect(out.saturation?.type).toBeDefined();
  });

  it('the sub-mono anchor reaches the imager and sets the low crossover', () => {
    const withAnchor = profileIds.find(
      (id) => eliteProfiles[id].heuristics.subMonoAnchorFreqHz,
    );
    if (!withAnchor) return;

    const freq = eliteProfiles[withAnchor].heuristics.subMonoAnchorFreqHz as number;
    const out = applyEliteHeuristics({ eliteProfile: withAnchor });

    expect(out.stereoImager!.lowWidth, 'sub content must be anchored to mono').toBe(0);
    expect(out.stereoImager!.crossovers[0]).toBe(freq);
  });

  it('the vocal pocket cut produces a real peaking band at the stated frequency', () => {
    const withPocket = profileIds.find(
      (id) =>
        eliteProfiles[id].heuristics.vocalPocketCutDb &&
        eliteProfiles[id].heuristics.vocalPocketFreqHz,
    );
    if (!withPocket) return;

    const h = eliteProfiles[withPocket].heuristics;
    const out = applyEliteHeuristics({ eliteProfile: withPocket });

    expect(isEQBandArray(out.eq)).toBe(true);
    const band = (out.eq as EQBand[]).find(
      (b) => b.frequency === h.vocalPocketFreqHz && b.type === 'peaking',
    );
    expect(band, 'vocal pocket cut must exist as an addressable EQ band').toBeDefined();
    expect(band!.gain).toBe(h.vocalPocketCutDb);
  });

  it('does not mutate the caller\'s config or its nested objects', () => {
    // `{ ...config }` is a shallow copy: the nested saturation / imager objects
    // and the imager's `crossovers` array were previously shared with the caller
    // and written through, so applying a profile mutated its own input.
    const withAnchor = profileIds.find((id) => eliteProfiles[id].heuristics.subMonoAnchorFreqHz);
    if (!withAnchor) return;

    const input: ProcessingConfig = {
      eliteProfile: withAnchor,
      saturation: { type: 'tape', amount: 0.1 },
      stereoImager: { lowWidth: 1, midWidth: 1, highWidth: 1, crossovers: [200, 2000] },
    };
    const snapshot = structuredClone(input);

    applyEliteHeuristics(input);

    expect(input, 'input config must be untouched').toEqual(snapshot);
  });

  it('is idempotent — applying twice equals applying once', () => {
    for (const id of profileIds) {
      const once = applyEliteHeuristics({ eliteProfile: id });
      const twice = applyEliteHeuristics(applyEliteHeuristics({ eliteProfile: id }));
      expect(twice.stereoImager, `${id}: imager compounded on re-application`)
        .toEqual(once.stereoImager);
      expect(twice.inputTrimDb, `${id}: input trim compounded on re-application`)
        .toBe(once.inputTrimDb);
    }
  });

  it('preserves EQ bands already present on the incoming config', () => {
    const existing: EQBand = { frequency: 1000, gain: 2, type: 'peaking', q: 1 };
    const withAnchor = profileIds.find((id) => eliteProfiles[id].heuristics.subMonoAnchorFreqHz);
    if (!withAnchor) return;

    const out = applyEliteHeuristics({ eliteProfile: withAnchor, eq: [existing] });
    expect(isEQBandArray(out.eq)).toBe(true);
    expect(out.eq as EQBand[]).toContainEqual(existing);
    expect((out.eq as EQBand[]).length).toBeGreaterThan(1);
  });
});
