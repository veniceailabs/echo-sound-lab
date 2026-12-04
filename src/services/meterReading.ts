/**
 * Real BS.1770 / EBU R128 readings for the compact meter under the player: integrated loudness, true peak
 * and loudness range. Pure, so it runs the same in a worker and on the main thread.
 */

import { integratedLoudness, truePeakLinear } from './dsp/loudness';
import { loudnessShape } from './dsp/finishMeasures';

export interface MeterReading { lufs: number; truePeak: number; lra: number }

export function meterReadingOf(channels: ReadonlyArray<Float32Array>, sampleRate: number): MeterReading {
  const tpLinear = truePeakLinear(channels);
  return {
    lufs: integratedLoudness(channels, sampleRate),
    truePeak: tpLinear > 0 ? 20 * Math.log10(tpLinear) : -Infinity,
    lra: loudnessShape(channels, sampleRate).lra,
  };
}
