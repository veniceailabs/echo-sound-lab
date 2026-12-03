/**
 * What a finished song measures, next to the numbers released records show.
 *
 * These measure; they do not judge. A song can hit every range here and still sound worse than a record by a
 * great engineer, because what makes that record great (the performance, the arrangement, a thousand small
 * choices) is not a number. So the numbers are used two ways only: to catch defects (too squashed, too hot,
 * a buried vocal, a smeared low end), and to say how a song differs from a record the artist chose. Whether
 * it is as good is settled by ears, in a level-matched blind test.
 *
 * Every function is plain math over channel arrays, so it runs in a worker, in tests and in node.
 */

import { integratedLoudness, kWeight, truePeakDb } from './loudness';
import { highpass, lowpass, runBiquad } from './filters';

const powerToLufs = (p: number) => (p > 0 ? -0.691 + 10 * Math.log10(p) : -Infinity);

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return NaN;
  const idx = Math.min(sorted.length - 1, Math.max(0, (sorted.length - 1) * p));
  const lo = Math.floor(idx); const hi = Math.ceil(idx);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

/** Mean square of K-weighted audio in consecutive 100 ms pieces, summed over channels. */
function kWeightedSlices(channels: ReadonlyArray<Float32Array>, sr: number): { slices: Float64Array; slice: number } {
  const slice = Math.max(1, Math.floor(0.1 * sr));
  const weighted = kWeight(channels, sr);
  const count = Math.floor((weighted[0]?.length ?? 0) / slice);
  const slices = new Float64Array(count);
  for (const data of weighted) {
    for (let j = 0; j < count; j++) {
      let sum = 0;
      for (let i = j * slice; i < (j + 1) * slice; i++) sum += data[i] * data[i];
      slices[j] += sum / slice;
    }
  }
  return { slices, slice };
}

/** Loudness of each window of `windowSlices` x 100 ms, moving 100 ms at a time (LUFS). */
function windowLoudness(slices: Float64Array, windowSlices: number): number[] {
  const out: number[] = [];
  let sum = 0;
  for (let j = 0; j < slices.length; j++) {
    sum += slices[j];
    if (j >= windowSlices) sum -= slices[j - windowSlices];
    if (j >= windowSlices - 1) out.push(powerToLufs(sum / windowSlices));
  }
  return out;
}

export interface LoudnessShape {
  /** EBU R 128 loudness range: how far the loud parts sit above the quiet parts (LU). */
  lra: number;
  /** The loudest 3 seconds (LUFS). */
  shortTermMax: number;
  /** The loudest 400 ms (LUFS). */
  momentaryMax: number;
}

/** EBU Tech 3342 loudness range plus the loudest short-term and momentary readings. */
export function loudnessShape(channels: ReadonlyArray<Float32Array>, sr: number): LoudnessShape {
  const { slices } = kWeightedSlices(channels, sr);
  const shortTerm = windowLoudness(slices, 30);
  const momentary = windowLoudness(slices, 4);
  const abs = shortTerm.filter((l) => l > -70);
  let lra = 0;
  if (abs.length > 0) {
    const meanPower = abs.reduce((s, l) => s + 10 ** ((l + 0.691) / 10), 0) / abs.length;
    const rel = powerToLufs(meanPower) - 20;
    const kept = abs.filter((l) => l > rel).sort((a, b) => a - b);
    lra = kept.length > 1 ? percentile(kept, 0.95) - percentile(kept, 0.1) : 0;
  }
  return {
    lra,
    shortTermMax: shortTerm.length ? Math.max(...shortTerm) : -Infinity,
    momentaryMax: momentary.length ? Math.max(...momentary) : -Infinity,
  };
}

/**
 * The "DR" number of the Pleasurize Music / foobar2000 dynamic range meter, so a song can sit next to the
 * values published for released albums. Per channel: 3-second blocks; RMS doubled in power (so a full-scale
 * sine reads 0 dB); the loudest 20% of blocks; the second highest block peak. DR = peak2 / RMS(top 20%).
 */
export function drValue(channels: ReadonlyArray<Float32Array>, sr: number): number {
  const block = Math.max(1, Math.round(3 * sr));
  const perChannel: number[] = [];
  for (const data of channels) {
    const rms: number[] = [];
    const peaks: number[] = [];
    for (let start = 0; start < data.length; start += block) {
      const end = Math.min(data.length, start + block);
      if (end - start < sr * 0.5 && rms.length > 0) break; // ignore a tiny tail, as the meter does
      let sum = 0; let peak = 0;
      for (let i = start; i < end; i++) {
        const v = data[i];
        sum += v * v;
        const a = Math.abs(v);
        if (a > peak) peak = a;
      }
      rms.push(Math.sqrt((2 * sum) / (end - start)));
      peaks.push(peak);
    }
    if (rms.length === 0) continue;
    rms.sort((a, b) => b - a);
    peaks.sort((a, b) => b - a);
    const top = Math.max(1, Math.floor(rms.length * 0.2));
    let p = 0;
    for (let i = 0; i < top; i++) p += rms[i] * rms[i];
    const rmsTop = Math.sqrt(p / top);
    const peak2 = peaks.length > 1 ? peaks[1] : peaks[0];
    if (rmsTop > 0 && peak2 > 0) perChannel.push(20 * Math.log10(peak2 / rmsTop));
  }
  return perChannel.length ? perChannel.reduce((s, v) => s + v, 0) / perChannel.length : 0;
}

export interface StereoShape {
  /** Correlation of left and right over the song: 1 is mono, 0 is unrelated, below 0 cancels on phones. */
  correlation: number;
  /** Side energy against middle energy (dB). Around -10 to -6 dB is a normal wide mix; -inf is mono. */
  widthDb: number;
  /** The same, below 120 Hz only. Low end that is not centred loses punch on club systems and vinyl. */
  lowWidthDb: number;
}

export function stereoShape(channels: ReadonlyArray<Float32Array>, sr: number): StereoShape {
  const L = channels[0];
  const R = channels[1] ?? channels[0];
  const n = Math.min(L.length, R.length);
  const mid = new Float32Array(n);
  const side = new Float32Array(n);
  let lr = 0; let ll = 0; let rr = 0;
  for (let i = 0; i < n; i++) {
    mid[i] = (L[i] + R[i]) * 0.5;
    side[i] = (L[i] - R[i]) * 0.5;
    lr += L[i] * R[i]; ll += L[i] * L[i]; rr += R[i] * R[i];
  }
  const energy = (x: Float32Array) => { let s = 0; for (let i = 0; i < x.length; i++) s += x[i] * x[i]; return s; };
  const ratio = (s: number, m: number) => (s <= 0 ? -Infinity : m <= 0 ? Infinity : 10 * Math.log10(s / m));
  const lp = lowpass(120, Math.SQRT1_2, sr);
  const lowMid = runBiquad(runBiquad(mid, lp), lp);
  const lowSide = runBiquad(runBiquad(side, lp), lp);
  return {
    correlation: ll > 0 && rr > 0 ? lr / Math.sqrt(ll * rr) : 1,
    widthDb: ratio(energy(side), energy(mid)),
    lowWidthDb: ratio(energy(lowSide), energy(lowMid)),
  };
}

// ── tone: long-term spectrum in third-octave bands ──

/** Third-octave centres from 31.5 Hz to 16 kHz (ISO 266 nominal). */
export const THIRD_OCTAVE_HZ = [31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600,
  2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500, 16000] as const;

function fftInPlace(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang); const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1; let ci = 0;
      const half = len >> 1;
      for (let k = 0; k < half; k++) {
        const a = i + k; const b = a + half;
        const vr = re[b] * cr - im[b] * ci;
        const vi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - vr; im[b] = im[a] - vi;
        re[a] += vr; im[a] += vi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}

/**
 * Long-term average spectrum of the middle (L+R) in third-octave bands, in dB, shifted so the bands from
 * 200 Hz to 4 kHz average 0. Same normalisation as published averages of commercial records, so two songs
 * compare by shape, not by level. Quiet stretches (more than 30 dB under the loud ones) are left out, so a
 * fade or a gap does not tilt the result.
 */
export function thirdOctaveTone(channels: ReadonlyArray<Float32Array>, sr: number, fftSize = 8192, maxFrames = 240): number[] {
  const L = channels[0]; const R = channels[1] ?? channels[0];
  const n = Math.min(L.length, R.length);
  const hop = fftSize / 2;
  const bins = fftSize / 2;
  // First pass: each frame's energy (cheap), so quiet frames are skipped before any FFT is spent on them.
  const starts: number[] = []; const energies: number[] = [];
  for (let start = 0; start + fftSize <= n; start += hop) {
    let energy = 0;
    for (let i = start; i < start + fftSize; i++) { const v = (L[i] + R[i]) * 0.5; energy += v * v; }
    starts.push(start); energies.push(energy);
  }
  if (starts.length === 0) return THIRD_OCTAVE_HZ.map(() => 0);
  const loudest = Math.max(...energies);
  const kept = starts.filter((_, j) => energies[j] > loudest * 1e-3);
  // A long song is sampled evenly: a few hundred frames describe its tone as well as all of them.
  const stride = Math.max(1, kept.length / maxFrames);
  const win = new Float64Array(fftSize);
  for (let i = 0; i < fftSize; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / fftSize);
  const re = new Float64Array(fftSize); const im = new Float64Array(fftSize);
  const avg = new Float64Array(bins);
  for (let f = 0; f < kept.length; f += stride) {
    const start = kept[Math.floor(f)];
    for (let i = 0; i < fftSize; i++) { re[i] = (L[start + i] + R[start + i]) * 0.5 * win[i]; im[i] = 0; }
    fftInPlace(re, im);
    for (let k = 0; k < bins; k++) avg[k] += re[k] * re[k] + im[k] * im[k];
  }
  const binHz = sr / fftSize;
  const levels = THIRD_OCTAVE_HZ.map((fc) => {
    const lo = fc / 2 ** (1 / 6); const hi = fc * 2 ** (1 / 6);
    let sum = 0;
    for (let k = Math.max(1, Math.ceil(lo / binHz)); k <= Math.min(bins - 1, Math.floor(hi / binHz)); k++) sum += avg[k];
    // Very low bands can fall between bins; take the nearest bin's power, scaled to the band width.
    if (sum === 0) {
      const k = Math.max(1, Math.round(fc / binHz));
      sum = avg[Math.min(bins - 1, k)] * Math.max(1, (hi - lo) / binHz);
    }
    return 10 * Math.log10(sum + 1e-30);
  });
  const ref = THIRD_OCTAVE_HZ.map((f, i) => ({ f, l: levels[i] })).filter((b) => b.f >= 200 && b.f <= 4000);
  const offset = ref.reduce((s, b) => s + b.l, 0) / ref.length;
  return levels.map((l) => l - offset);
}

export interface ToneDifference {
  /** Average distance between the two curves from 40 Hz to 12.5 kHz (dB). */
  meanAbsDb: number;
  /** The band that differs most, and by how much (positive: this song has more there). */
  worstHz: number;
  worstDb: number;
  /** Per band, this minus that (dB). */
  perBand: number[];
}

export function toneDifference(mine: number[], theirs: number[]): ToneDifference {
  const perBand = mine.map((m, i) => m - theirs[i]);
  let sum = 0; let count = 0; let worstHz = 0; let worstDb = 0;
  THIRD_OCTAVE_HZ.forEach((f, i) => {
    if (f < 40 || f > 12500) return;
    sum += Math.abs(perBand[i]); count += 1;
    if (Math.abs(perBand[i]) > Math.abs(worstDb)) { worstDb = perBand[i]; worstHz = f; }
  });
  return { meanAbsDb: count ? sum / count : 0, worstHz, worstDb, perBand };
}

// ── vocal ──

export interface VocalShape {
  /** Loudness of the vocal while it sings (LUFS, gated). */
  lufs: number;
  /** How much the words jump around: spread of the 400 ms loudness while singing, 90th minus 10th percentile (LU). */
  steadinessLu: number;
  /** How far the loudest "s" moments rise above the vocal's usual level (dB, 5 to 10 kHz, 10 ms windows). */
  sibilancePeakDb: number;
  /** Rumble and pops: energy under 80 Hz against the whole vocal (dB). */
  rumbleDb: number;
}

export function vocalShape(channels: ReadonlyArray<Float32Array>, sr: number): VocalShape {
  const lufs = integratedLoudness(channels, sr);
  const { slices } = kWeightedSlices(channels, sr);
  const momentary = windowLoudness(slices, 4).filter((l) => l > lufs - 20 && l > -70).sort((a, b) => a - b);
  const steadinessLu = momentary.length > 1 ? percentile(momentary, 0.9) - percentile(momentary, 0.1) : 0;

  const mono = new Float32Array(channels[0].length);
  for (const c of channels) for (let i = 0; i < mono.length; i++) mono[i] += c[i] / channels.length;
  const hp = highpass(5000, Math.SQRT1_2, sr);
  const lp = lowpass(10000, Math.SQRT1_2, sr);
  const sib = runBiquad(runBiquad(runBiquad(runBiquad(mono, hp), hp), lp), lp);
  const w = Math.max(1, Math.round(0.01 * sr));
  const sibLevels: number[] = [];
  const fullLevels: number[] = [];
  for (let start = 0; start + w <= mono.length; start += w) {
    let s = 0; let f = 0;
    for (let i = start; i < start + w; i++) { s += sib[i] * sib[i]; f += mono[i] * mono[i]; }
    if (f > 0) { sibLevels.push(10 * Math.log10(s / w + 1e-30)); fullLevels.push(10 * Math.log10(f / w)); }
  }
  const loudFull = [...fullLevels].sort((a, b) => a - b);
  const typical = percentile(loudFull.filter((l) => l > percentile(loudFull, 0.99) - 30), 0.5);
  const sibilancePeakDb = sibLevels.length ? percentile([...sibLevels].sort((a, b) => a - b), 0.995) - typical : -Infinity;

  const lowHz = lowpass(80, Math.SQRT1_2, sr);
  const low = runBiquad(runBiquad(mono, lowHz), lowHz);
  let el = 0; let ea = 0;
  for (let i = 0; i < mono.length; i++) { el += low[i] * low[i]; ea += mono[i] * mono[i]; }
  return { lufs, steadinessLu, sibilancePeakDb, rumbleDb: ea > 0 ? 10 * Math.log10(el / ea + 1e-30) : -Infinity };
}

/** The vocal's loudness over the beat's, both as they sit in the final mix (LU). Released pop sits near +1. */
export function vocalLeadLu(vocal: ReadonlyArray<Float32Array>, beat: ReadonlyArray<Float32Array>, sr: number): number {
  return integratedLoudness(vocal, sr) - integratedLoudness(beat, sr);
}

// ── the whole song ──

export interface SongMeasures {
  lufs: number;
  truePeakDb: number;
  /** True peak over integrated loudness (dB): low means squashed. */
  plrDb: number;
  dr: number;
  lra: number;
  shortTermMax: number;
  stereo: StereoShape;
  tone: number[];
  /** Samples at or above full scale, counted in runs (a run of 3+ is audible clipping). */
  clippedRuns: number;
  dcOffset: number;
}

export function measureSong(channels: ReadonlyArray<Float32Array>, sr: number): SongMeasures {
  const lufs = integratedLoudness(channels, sr);
  const tp = truePeakDb(channels);
  const shape = loudnessShape(channels, sr);
  let clippedRuns = 0; let dc = 0; let count = 0;
  for (const data of channels) {
    let run = 0;
    for (let i = 0; i < data.length; i++) {
      dc += data[i]; count += 1;
      if (Math.abs(data[i]) >= 0.999) run += 1;
      else { if (run >= 3) clippedRuns += 1; run = 0; }
    }
    if (run >= 3) clippedRuns += 1;
  }
  return {
    lufs,
    truePeakDb: tp,
    plrDb: tp - lufs,
    dr: drValue(channels, sr),
    lra: shape.lra,
    shortTermMax: shape.shortTermMax,
    stereo: stereoShape(channels, sr),
    tone: thirdOctaveTone(channels, sr),
    clippedRuns,
    dcOffset: count ? dc / count : 0,
  };
}

/**
 * Ranges released records show, with where each comes from. Used to catch defects, never to call a song good.
 * - Loudness: most 2024 chart songs measure -9 to -7 LUFS (HOFA College, 45 Billboard/German chart songs, 2024);
 *   rap singles commonly -10 to -8.
 * - Punch: Drake's Take Care (2011, engineered by Noah "40" Shebib) measures DR7 for the album, DR4 to DR11 by
 *   track (dr.loudness-war.info).
 * - Vocal level: lead vocals in Billboard hits have sat about 1 dB above the backing since the mid 1970s,
 *   higher in rap (Gerdes and Siedenburg, JASA Express Letters 2023).
 * - Streaming: services play songs back near -14 LUFS and ask for true peaks under -1 dBTP.
 */
export const RELEASED_RANGES = {
  loudLufs: [-10, -7] as const,
  streamingLufs: [-15, -13] as const,
  truePeakMaxDb: -1,
  dr: [5, 11] as const,
  vocalLeadLu: [-1, 4] as const,
  lowWidthMaxDb: -12,
  correlationMin: 0.2,
};
