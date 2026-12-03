export interface MixdownOptions {
  instrumentalGainDb?: number;
  vocalGainDb?: number;
  /**
   * A sample-peak safety ceiling for the premaster. This is intentionally not
   * named "true peak" because intersample peak measurement belongs in the
   * dedicated mastering verifier.
   */
  targetPeakDbfs?: number;
}

export interface MixdownReport {
  buffer: AudioBuffer;
  outputSampleRate: number;
  sourceSampleRates: {
    instrumental: number;
    vocal: number;
  };
  preGainPeak: number;
  outputPeak: number;
  appliedGainDb: number;
  normalizedForHeadroom: boolean;
}

const DEFAULT_TARGET_PEAK_DBFS = -1;
const RESAMPLE_HALF_TAPS = 16;

function dbToLinear(db: number): number {
  return Math.pow(10, db / 20);
}

function sanitizeGainDb(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function sampleChannel(buffer: AudioBuffer, channel: number): Float32Array {
  return buffer.getChannelData(Math.min(channel, buffer.numberOfChannels - 1));
}

/**
 * Deterministic, windowed-sinc resampling for the two-source mix bridge.
 * It preserves timeline duration when a recorded vocal and beat have different
 * device sample rates without silently reading one buffer at the wrong speed.
 */
function sampleAt(
  source: Float32Array,
  sourceSampleRate: number,
  targetFrame: number,
  targetSampleRate: number,
): number {
  const sourcePosition = (targetFrame * sourceSampleRate) / targetSampleRate;
  const center = Math.floor(sourcePosition);

  if (sourceSampleRate === targetSampleRate) {
    return center >= 0 && center < source.length ? source[center] ?? 0 : 0;
  }

  const cutoff = Math.min(1, targetSampleRate / sourceSampleRate) * 0.95;
  let sample = 0;
  let weight = 0;

  for (let index = center - RESAMPLE_HALF_TAPS + 1; index <= center + RESAMPLE_HALF_TAPS; index += 1) {
    if (index < 0 || index >= source.length) continue;
    const distance = sourcePosition - index;
    const absoluteDistance = Math.abs(distance);
    if (absoluteDistance >= RESAMPLE_HALF_TAPS) continue;

    const window = 0.5 + 0.5 * Math.cos((Math.PI * distance) / RESAMPLE_HALF_TAPS);
    const sincArgument = Math.PI * distance * cutoff;
    const sinc = Math.abs(sincArgument) < 1e-12 ? 1 : Math.sin(sincArgument) / sincArgument;
    const tap = cutoff * sinc * window;
    sample += (source[index] ?? 0) * tap;
    weight += tap;
  }

  return Math.abs(weight) > 1e-12 ? sample / weight : 0;
}

function peakOf(buffer: AudioBuffer): number {
  let peak = 0;
  for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
    const samples = buffer.getChannelData(channel);
    for (let index = 0; index < samples.length; index += 1) {
      peak = Math.max(peak, Math.abs(samples[index] ?? 0));
    }
  }
  return peak;
}

export class MixCombinerService {
  /**
   * Mixes a recorded vocal and instrumental to a stereo premaster. The result
   * is never hard clipped: a single transparent gain pass creates master-stage
   * headroom while preserving the source balance and waveform shape.
   */
  public async mixDownWithReport(
    audioCtx: AudioContext,
    instrumentalBuffer: AudioBuffer,
    vocalBuffer: AudioBuffer,
    options: MixdownOptions = {},
  ): Promise<MixdownReport> {
    const outputSampleRate = Math.max(instrumentalBuffer.sampleRate, vocalBuffer.sampleRate);
    const durationSeconds = Math.max(instrumentalBuffer.duration, vocalBuffer.duration);
    const length = Math.max(1, Math.ceil(durationSeconds * outputSampleRate));
    const mixedBuffer = audioCtx.createBuffer(2, length, outputSampleRate);
    const instrumentalGain = dbToLinear(sanitizeGainDb(options.instrumentalGainDb ?? -3, -3));
    const vocalGain = dbToLinear(sanitizeGainDb(options.vocalGainDb ?? 0, 0));

    for (let channel = 0; channel < mixedBuffer.numberOfChannels; channel += 1) {
      const output = mixedBuffer.getChannelData(channel);
      const instrumental = sampleChannel(instrumentalBuffer, channel);
      const vocal = sampleChannel(vocalBuffer, channel);

      for (let frame = 0; frame < length; frame += 1) {
        output[frame] =
          sampleAt(instrumental, instrumentalBuffer.sampleRate, frame, outputSampleRate) * instrumentalGain +
          sampleAt(vocal, vocalBuffer.sampleRate, frame, outputSampleRate) * vocalGain;
      }
    }

    const preGainPeak = peakOf(mixedBuffer);
    const targetPeakDbfs = Math.min(0, sanitizeGainDb(options.targetPeakDbfs ?? DEFAULT_TARGET_PEAK_DBFS, DEFAULT_TARGET_PEAK_DBFS));
    const targetPeak = dbToLinear(targetPeakDbfs);
    const gain = preGainPeak > targetPeak && preGainPeak > 0 ? targetPeak / preGainPeak : 1;

    if (gain < 1) {
      for (let channel = 0; channel < mixedBuffer.numberOfChannels; channel += 1) {
        const output = mixedBuffer.getChannelData(channel);
        for (let frame = 0; frame < output.length; frame += 1) {
          output[frame] *= gain;
        }
      }
    }

    return {
      buffer: mixedBuffer,
      outputSampleRate,
      sourceSampleRates: {
        instrumental: instrumentalBuffer.sampleRate,
        vocal: vocalBuffer.sampleRate,
      },
      preGainPeak,
      outputPeak: peakOf(mixedBuffer),
      appliedGainDb: gain < 1 ? 20 * Math.log10(gain) : 0,
      normalizedForHeadroom: gain < 1,
    };
  }

  /**
   * Compatibility bridge for existing callers. New product surfaces should use
   * mixDownWithReport so the creator can see headroom decisions before master.
   */
  public async mixDown(
    audioCtx: AudioContext,
    instrumentalBuffer: AudioBuffer,
    vocalBuffer: AudioBuffer,
    instrumentalGainDb: number = -3,
    vocalGainDb: number = 0,
  ): Promise<AudioBuffer> {
    const result = await this.mixDownWithReport(audioCtx, instrumentalBuffer, vocalBuffer, {
      instrumentalGainDb,
      vocalGainDb,
    });
    return result.buffer;
  }
}

export const mixCombinerService = new MixCombinerService();
