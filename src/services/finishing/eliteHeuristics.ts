import type { ProcessingConfig, EQBand, StereoImagerConfig } from '../../types';
import { eliteProfiles } from './eliteEngineerProfiles';

/**
 * Elite engineer profile -> DSP configuration.
 *
 * Extracted from `audioEngine.ts` so it can be tested without constructing an
 * `AudioContext`: importing the engine module instantiates its singleton, whose
 * constructor touches `window`, making this pure logic untestable in Node.
 *
 * Every field written here must be one the DSP actually reads. See
 * `src/tests/eliteProfileHeuristics.test.ts`, which pins the emitted shapes.
 */

const DEFAULT_IMAGER: StereoImagerConfig = {
  lowWidth: 1,
  midWidth: 1,
  highWidth: 1,
  crossovers: [200, 2000],
};

function cloneImager(existing?: StereoImagerConfig): StereoImagerConfig {
  const base = existing ?? DEFAULT_IMAGER;
  // crossovers must be copied: the original is shared with the caller's config
  // and was previously mutated in place by the sub-mono anchor heuristic.
  return { ...base, crossovers: [base.crossovers[0], base.crossovers[1]] };
}

export const applyEliteHeuristics = (config: ProcessingConfig): ProcessingConfig => {
  const profileId = config.eliteProfile;
  if (!profileId || profileId === 'none') return config;

  const profile = eliteProfiles[profileId];
  if (!profile) return config;

  // Idempotence guard. `targetLufs` accumulates into `inputTrimDb`, so applying a
  // profile to a config that already carries its own output compounds the trim
  // (-4.5 dB per pass for a -9.5 LUFS profile). The engine re-derives from the
  // raw request internally, but callers legitimately round-trip a derived config
  // through React state, so the transform itself must be safe to repeat.
  if (config.eliteHeuristicsApplied === profileId) return config;

  // Shallow copy alone is not enough: the nested saturation / imager / compression
  // objects would still be shared with the caller, so applying a profile mutated
  // the input config and repeated application compounded its own output.
  const out: ProcessingConfig = { ...config };
  const h = profile.heuristics;

  if (h.midSideSaturationSideBoostDb) {
    // SaturationConfig is { type, amount }. This previously emitted
    // `{ amount, mode }`, leaving `type` undefined so the saturation stage fell
    // through its type switch and applied nothing.
    const saturation = out.saturation ? { ...out.saturation } : { type: 'tube' as const, amount: 0 };
    saturation.amount = Math.max(saturation.amount, 0.4);
    out.saturation = saturation;

    // The side boost drives the stereo imager. It was previously written to
    // `stereoWidener`, a field with no consumer anywhere in the engine, so the
    // heuristic was silently discarded.
    const sideBoost = h.midSideSaturationSideBoostDb * 0.1;
    const imager = cloneImager(out.stereoImager);
    imager.midWidth += sideBoost;
    imager.highWidth += sideBoost;
    out.stereoImager = imager;
  }

  if (h.glueCompression) {
    out.compression = {
      ...out.compression,
      threshold: h.glueCompression.thresholdDb,
      ratio: h.glueCompression.ratio,
      attack: h.glueCompression.attackMs,
      release: h.glueCompression.releaseMs,
    };
  }

  // EQSettings is EQBand[]. This previously built `{ low, mid, high, bands }` and
  // assigned to `.bands`; `setStaticEQ` indexes `settings[i]`, so index 0 was
  // undefined and every filter was flattened to 0 dB. Selecting an elite profile
  // therefore neutralised the static EQ rather than shaping it.
  const customBands: EQBand[] = [...(out.eq ?? [])];

  if (h.lpfInstrumentalFreqHz) {
    customBands.push({ type: 'lowpass', frequency: h.lpfInstrumentalFreqHz, gain: 0, q: 0.7 });
  }

  if (h.vocalPocketCutDb && h.vocalPocketFreqHz) {
    customBands.push({ type: 'peaking', frequency: h.vocalPocketFreqHz, gain: h.vocalPocketCutDb, q: 2.0 });
  }

  if (h.subMonoAnchorFreqHz) {
    customBands.push({ type: 'lowshelf', frequency: h.subMonoAnchorFreqHz, gain: 2.0, q: 1.0 });
    const imager = cloneImager(out.stereoImager);
    imager.lowWidth = 0; // anchor sub content to mono
    imager.crossovers[0] = h.subMonoAnchorFreqHz;
    out.stereoImager = imager;
  }

  out.eq = customBands;

  if (h.targetLufs) {
    out.targetGainDb = out.targetGainDb || 0;
    const lufsDelta = -14 - h.targetLufs;
    out.inputTrimDb = (out.inputTrimDb || 0) + lufsDelta;
  }

  // Records which profile is baked into this config so a repeat application is
  // recognised and skipped. Checked by the guard at the top of this function.
  out.eliteHeuristicsApplied = profileId;

  return out;
};
