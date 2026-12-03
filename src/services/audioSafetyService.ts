/**
 * Shared output-safety helpers for ESL renderers.
 *
 * The peak estimate is intentionally a local safety estimate, not certified
 * true-peak metering. When a render exceeds the requested ceiling, the helper
 * uses one transparent global attenuation instead of hard clipping samples.
 */

export interface OutputSafetyGainReport {
  preGainPeak: number;
  postGainPeak: number;
  appliedGainDb: number;
  normalizedForHeadroom: boolean;
}

export function estimateIntersamplePeakLinear(channels: readonly Float32Array[]): number {
  let maxPeak = 0;

  for (const channel of channels) {
    const length = channel.length;
    for (let index = 0; index < length; index += 1) {
      const sample = channel[index] ?? 0;
      maxPeak = Math.max(maxPeak, Math.abs(sample));
      if (index >= length - 1) continue;

      const previous = index > 0 ? channel[index - 1] ?? sample : sample;
      const next = channel[index + 1] ?? sample;
      const afterNext = index < length - 2 ? channel[index + 2] ?? next : next;

      for (let phase = 1; phase < 4; phase += 1) {
        const t = phase / 4;
        const t2 = t * t;
        const t3 = t2 * t;
        const interpolated = 0.5 * (
          (-previous + 3 * sample - 3 * next + afterNext) * t3 +
          (2 * previous - 5 * sample + 4 * next - afterNext) * t2 +
          (-previous + next) * t +
          2 * sample
        );
        maxPeak = Math.max(maxPeak, Math.abs(interpolated));
      }
    }
  }

  return maxPeak;
}

export function applyOutputSafetyGain(
  channels: readonly Float32Array[],
  ceilingLinear: number,
): OutputSafetyGainReport {
  const safeCeiling = Math.max(0, ceilingLinear);
  const preGainPeak = estimateIntersamplePeakLinear(channels);
  if (preGainPeak <= safeCeiling || preGainPeak <= 1e-12) {
    return {
      preGainPeak,
      postGainPeak: preGainPeak,
      appliedGainDb: 0,
      normalizedForHeadroom: false,
    };
  }

  const gain = safeCeiling / preGainPeak;
  for (const channel of channels) {
    for (let index = 0; index < channel.length; index += 1) {
      channel[index] *= gain;
    }
  }

  return {
    preGainPeak,
    postGainPeak: estimateIntersamplePeakLinear(channels),
    appliedGainDb: 20 * Math.log10(gain),
    normalizedForHeadroom: true,
  };
}
