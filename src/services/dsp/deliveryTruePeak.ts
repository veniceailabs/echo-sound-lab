import { truePeakDb } from './loudness';

/** A 192 kHz read-only delivery meter. Kept separate from the limiter and render path. */
const outputRate = 192000;
const taps = 32;
const right = 16;
const left = taps - right - 1;
const beta = 9;
const block = 128;
type FilterBank = { up: number; down: number; weights: Float64Array; maxWeight: number };
const banks = new Map<number, FilterBank>();

function besselI0(x: number): number {
  const square = x * x / 4;
  let term = 1;
  let sum = 1;
  for (let k = 1; k <= 24; k++) {
    term *= square / (k * k);
    sum += term;
    if (term < sum * 1e-15) break;
  }
  return sum;
}
const i0Beta = besselI0(beta);
function filterBank(rate: number): FilterBank {
  const saved = banks.get(rate);
  if (saved) return saved;
  let a = outputRate, b = rate;
  while (b) [a, b] = [b, a % b];
  const up = outputRate / a, down = rate / a;
  const weights = new Float64Array(up * taps);
  let maxWeight = 1;
  for (let phase = 0; phase < up; phase++) {
    let sum = 0;
    for (let k = 0; k < taps; k++) {
      const offset = k - left - phase / up;
      const sinc = Math.abs(offset) < 1e-12 ? 1 : Math.sin(Math.PI * offset) / (Math.PI * offset);
      const ratio = offset / right;
      const win = Math.abs(ratio) <= 1 ? besselI0(beta * Math.sqrt(1 - ratio * ratio)) / i0Beta : 0;
      const w = sinc * win;
      weights[phase * taps + k] = w;
      sum += w;
    }
    let absSum = 0;
    for (let k = 0; k < taps; k++) {
      const i = phase * taps + k;
      weights[i] /= sum;
      absSum += Math.abs(weights[i]);
    }
    maxWeight = Math.max(maxWeight, absSum);
  }
  const value = { up, down, weights, maxWeight };
  if (banks.size >= 4) banks.clear();
  banks.set(rate, value);
  return value;
}

/**
 * Read actual delivered samples using a finite, windowed-sinc interpolation grid.
 * At common rates the grid matches the independent 192 kHz QA reference. The
 * bound lets quiet blocks be skipped without dropping a candidate intersample peak.
 * Does not alter PCM. Unusual rates use the existing oversampled meter.
 */
export function deliveryTruePeakDb(channels: ReadonlyArray<Float32Array>, rate: number): number {
  if (!Number.isInteger(rate) || rate < 8000 || rate >= outputRate || rate % 100 !== 0) {
    return truePeakDb(channels);
  }
  const { up, down, weights, maxWeight } = filterBank(rate);
  let peak = 0;
  for (const samples of channels) {
    for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]));
  }
  if (peak === 0) return -Infinity;
  for (const samples of channels) {
    const n = samples.length;
    for (let start = 0; start < n; start += block) {
      const end = Math.min(n, start + block);
      let limit = 0;
      for (let i = Math.max(0, start - left); i < Math.min(n, end + right); i++) {
        limit = Math.max(limit, Math.abs(samples[i]));
      }
      if (limit * maxWeight <= peak) continue;
      const first = Math.ceil(start * up / down) * down;
      for (let position = first; position < end * up; position += down) {
        const index = Math.floor(position / up) - left;
        const offset = (position % up) * taps;
        let sum = 0;
        if (index >= 0 && index + taps <= n) {
          for (let k = 0; k < taps; k++) sum += samples[index + k] * weights[offset + k];
        } else {
          for (let k = Math.max(0, -index); k < Math.min(taps, n - index); k++) {
            sum += samples[index + k] * weights[offset + k];
          }
        }
        const abs = Math.abs(sum);
        if (abs > peak) peak = abs;
      }
    }
  }
  return 20 * Math.log10(peak);
}
