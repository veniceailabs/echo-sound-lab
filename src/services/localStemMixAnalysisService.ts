import type { EQSettings, MixAnalysis, Stem } from '../types';
import type { CanonicalStemRenderEntry, CanonicalStemRenderPlan } from './canonicalStemRenderService';

type StemRole = 'vocal' | 'beat' | 'bass' | 'drums' | 'other';

interface SourceEntry {
  stemId: string;
  startTimeSec: number;
  offsetSec: number;
  durationSec: number;
  gain: number;
  buffer: AudioBuffer;
}

interface StemMeasurement {
  stemId: string;
  name: string;
  role: StemRole;
  entries: SourceEntry[];
  samples: Float32Array;
  rmsDbfs: number;
  peakDbfs: number;
  activeSampleCount: number;
  stereoCorrelation: number | null;
}

export interface LocalStemMixAnalysis extends MixAnalysis {
  engine: 'esl-local-static-diagnostics-v1';
  scope: 'selected timeline regions only; no processing applied';
  diagnostics: {
    analyzedStemCount: number;
    selectedRegionCount: number;
    skippedRegionCount: number;
    outputDurationSec: number;
    sampledMonoPeakDbfs: number;
  };
}

export interface AnalyzeLocalStemMixInput {
  stems: readonly Stem[];
  plan?: CanonicalStemRenderPlan | null;
}

const SILENCE_FLOOR = 1e-5;
const MAX_TIMELINE_SAMPLES = 16_384;
const MIN_TIMELINE_SAMPLES = 512;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function toDbfs(value: number): number {
  if (!Number.isFinite(value) || value <= SILENCE_FLOOR) return -Infinity;
  return 20 * Math.log10(value);
}

function roundDb(value: number): number {
  return Math.round(value * 10) / 10;
}

function formatDb(value: number): string {
  return Number.isFinite(value) ? `${value.toFixed(1)} dBFS` : 'silence';
}

function inferRole(stem: Stem): StemRole {
  const value = `${stem.type} ${stem.name}`.toLowerCase();
  if (/(vocal|lead|verse|hook|chorus|ad.?lib|double|harmony)/.test(value)) return 'vocal';
  if (/bass|sub/.test(value)) return 'bass';
  if (/kick|snare|hat|drum|perc/.test(value)) return 'drums';
  if (/(beat|instrumental|music)/.test(value)) return 'beat';
  return 'other';
}

function bufferDurationSec(buffer: AudioBuffer): number {
  return Number.isFinite(buffer.duration)
    ? buffer.duration
    : buffer.length / Math.max(1, buffer.sampleRate);
}

function createFallbackEntries(stems: readonly Stem[]): SourceEntry[] {
  return stems.map((stem) => ({
    stemId: stem.id,
    startTimeSec: 0,
    offsetSec: 0,
    durationSec: bufferDurationSec(stem.buffer),
    gain: 1,
    buffer: stem.buffer,
  }));
}

function normalizePlanEntries(entries: readonly CanonicalStemRenderEntry[]): SourceEntry[] {
  return entries.map((entry) => ({
    stemId: entry.stemId,
    startTimeSec: entry.startTimeSec,
    offsetSec: entry.offsetSec,
    durationSec: entry.durationSec,
    gain: entry.gain,
    buffer: entry.buffer,
  }));
}

function sampleChannel(buffer: AudioBuffer, channel: number, sourceTimeSec: number): number {
  const samplePosition = sourceTimeSec * buffer.sampleRate;
  if (samplePosition < 0 || samplePosition >= buffer.length) return 0;

  const lower = Math.floor(samplePosition);
  const upper = Math.min(buffer.length - 1, lower + 1);
  const blend = samplePosition - lower;
  const data = buffer.getChannelData(Math.min(channel, buffer.numberOfChannels - 1));
  return (data[lower] ?? 0) * (1 - blend) + (data[upper] ?? 0) * blend;
}

function sampleEntryAtTime(entry: SourceEntry, timelineTimeSec: number): {
  active: boolean;
  mono: number;
  left: number;
  right: number;
} {
  const localTimeSec = timelineTimeSec - entry.startTimeSec;
  if (localTimeSec < 0 || localTimeSec >= entry.durationSec) {
    return { active: false, mono: 0, left: 0, right: 0 };
  }

  const sourceTimeSec = entry.offsetSec + localTimeSec;
  const channels = Math.max(1, entry.buffer.numberOfChannels);
  let mono = 0;
  for (let channel = 0; channel < channels; channel += 1) {
    mono += sampleChannel(entry.buffer, channel, sourceTimeSec);
  }

  return {
    active: true,
    mono: (mono / channels) * entry.gain,
    left: sampleChannel(entry.buffer, 0, sourceTimeSec) * entry.gain,
    right: sampleChannel(entry.buffer, Math.min(1, channels - 1), sourceTimeSec) * entry.gain,
  };
}

function deriveTimelineSampleCount(durationSec: number): number {
  return clamp(Math.ceil(durationSec * 96), MIN_TIMELINE_SAMPLES, MAX_TIMELINE_SAMPLES);
}

function makeLevelSuggestion(
  stem: StemMeasurement,
  adjustmentDb: number,
  reasoning: string,
): MixAnalysis['stemSuggestions'][number] {
  const suggestedEq: EQSettings = [];
  return {
    stemId: stem.stemId,
    suggestedVolumeDb: roundDb(adjustmentDb),
    suggestedEq,
    reasoning,
    // Static measurements cannot know artistic intent, so every move stays opt-in.
    isSelected: false,
  };
}

function correlationForPair(left: Float32Array, right: Float32Array): { correlation: number; overlap: number } | null {
  let dot = 0;
  let leftEnergy = 0;
  let rightEnergy = 0;
  let overlap = 0;

  for (let index = 0; index < left.length; index += 1) {
    const leftSample = left[index] ?? 0;
    const rightSample = right[index] ?? 0;
    if (Math.abs(leftSample) <= SILENCE_FLOOR || Math.abs(rightSample) <= SILENCE_FLOOR) continue;
    dot += leftSample * rightSample;
    leftEnergy += leftSample * leftSample;
    rightEnergy += rightSample * rightSample;
    overlap += 1;
  }

  const minOverlap = Math.min(64, Math.max(16, Math.floor(left.length * 0.02)));
  if (overlap < minOverlap || leftEnergy <= 0 || rightEnergy <= 0) return null;
  return { correlation: dot / Math.sqrt(leftEnergy * rightEnergy), overlap };
}

function buildMeasurements(
  stems: readonly Stem[],
  entries: readonly SourceEntry[],
  outputDurationSec: number,
): StemMeasurement[] {
  const stemsById = new Map(stems.map((stem) => [stem.id, stem]));
  const entriesByStem = new Map<string, SourceEntry[]>();
  for (const entry of entries) {
    const current = entriesByStem.get(entry.stemId) ?? [];
    current.push(entry);
    entriesByStem.set(entry.stemId, current);
  }

  const sampleCount = deriveTimelineSampleCount(outputDurationSec);
  return Array.from(entriesByStem.entries()).flatMap(([stemId, stemEntries]) => {
    const stem = stemsById.get(stemId);
    if (!stem) return [];

    const samples = new Float32Array(sampleCount);
    let sumSquares = 0;
    let peak = 0;
    let activeSampleCount = 0;
    let leftRightProduct = 0;
    let leftEnergy = 0;
    let rightEnergy = 0;
    let hasStereoSource = false;

    for (let index = 0; index < sampleCount; index += 1) {
      const timelineTimeSec = outputDurationSec <= 0
        ? 0
        : (index / Math.max(1, sampleCount - 1)) * outputDurationSec;
      let mono = 0;
      let left = 0;
      let right = 0;
      let active = false;

      for (const entry of stemEntries) {
        const sample = sampleEntryAtTime(entry, timelineTimeSec);
        if (!sample.active) continue;
        active = true;
        mono += sample.mono;
        left += sample.left;
        right += sample.right;
        hasStereoSource ||= entry.buffer.numberOfChannels > 1;
      }

      samples[index] = mono;
      if (!active) continue;
      activeSampleCount += 1;
      sumSquares += mono * mono;
      peak = Math.max(peak, Math.abs(mono));
      leftRightProduct += left * right;
      leftEnergy += left * left;
      rightEnergy += right * right;
    }

    const rms = activeSampleCount > 0 ? Math.sqrt(sumSquares / activeSampleCount) : 0;
    const stereoCorrelation = hasStereoSource && leftEnergy > 0 && rightEnergy > 0
      ? leftRightProduct / Math.sqrt(leftEnergy * rightEnergy)
      : null;

    return [{
      stemId,
      name: stem.name || 'Unnamed stem',
      role: inferRole(stem),
      entries: stemEntries,
      samples,
      rmsDbfs: toDbfs(rms),
      peakDbfs: toDbfs(peak),
      activeSampleCount,
      stereoCorrelation,
    }];
  });
}

function buildConflicts(measurements: readonly StemMeasurement[]): string[] {
  const conflicts: string[] = [];

  for (const stem of measurements) {
    if (stem.stereoCorrelation !== null && stem.stereoCorrelation < 0.25) {
      conflicts.push(
        `${stem.name} has low left/right correlation (${stem.stereoCorrelation.toFixed(2)}). Check it in mono before widening, polarity changes, or mastering.`
      );
    }
  }

  for (let leftIndex = 0; leftIndex < measurements.length; leftIndex += 1) {
    for (let rightIndex = leftIndex + 1; rightIndex < measurements.length; rightIndex += 1) {
      const left = measurements[leftIndex]!;
      const right = measurements[rightIndex]!;
      const pair = correlationForPair(left.samples, right.samples);
      if (!pair) continue;

      if (pair.correlation <= -0.65) {
        conflicts.push(
          `${left.name} and ${right.name} are strongly anti-correlated during overlapping audio (r=${pair.correlation.toFixed(2)}). Check polarity and duplicate routing before processing.`
        );
      } else if (
        pair.correlation >= 0.97 &&
        (
          (left.role === 'vocal' && right.role === 'vocal') ||
          (left.role === right.role && left.role !== 'beat')
        )
      ) {
        conflicts.push(
          `${left.name} and ${right.name} are highly correlated during overlapping audio (r=${pair.correlation.toFixed(2)}). Audition them separately to confirm they are intentional doubles rather than duplicate lanes.`
        );
      }

      if (conflicts.length >= 6) return conflicts;
    }
  }

  return conflicts;
}

function buildLevelSuggestions(measurements: readonly StemMeasurement[]): MixAnalysis['stemSuggestions'] {
  const suggestions: MixAnalysis['stemSuggestions'] = [];
  const strongestNonVocal = measurements
    .filter((stem) => stem.role !== 'vocal' && Number.isFinite(stem.rmsDbfs))
    .sort((left, right) => right.rmsDbfs - left.rmsDbfs)[0];

  if (!strongestNonVocal) return suggestions;

  for (const vocal of measurements.filter((stem) => stem.role === 'vocal' && Number.isFinite(stem.rmsDbfs))) {
    const differenceDb = strongestNonVocal.rmsDbfs - vocal.rmsDbfs;
    if (differenceDb >= 12) {
      const adjustmentDb = clamp((differenceDb - 8) * 0.16, 0.5, 2);
      suggestions.push(makeLevelSuggestion(
        vocal,
        adjustmentDb,
        `${vocal.name} measures ${differenceDb.toFixed(1)} dB below ${strongestNonVocal.name} across its active regions. Try this small level move, then judge phrases against the instrumental; no EQ or dynamics were changed.`,
      ));
    } else if (differenceDb <= -4) {
      const adjustmentDb = -clamp(Math.abs(differenceDb + 2) * 0.2, 0.5, 2);
      suggestions.push(makeLevelSuggestion(
        vocal,
        adjustmentDb,
        `${vocal.name} measures ${Math.abs(differenceDb).toFixed(1)} dB above ${strongestNonVocal.name} across its active regions. Try this small level move only if it matches the song's intended foreground balance.`,
      ));
    }
  }

  return suggestions;
}

export function analyzeLocalStemMix(input: AnalyzeLocalStemMixInput): LocalStemMixAnalysis {
  const entries = input.plan
    ? normalizePlanEntries(input.plan.entries)
    : createFallbackEntries(input.stems);
  const outputDurationSec = input.plan?.durationSec ?? Math.max(
    0,
    ...entries.map((entry) => entry.startTimeSec + entry.durationSec),
  );

  if (entries.length === 0 || outputDurationSec <= 0) {
    return {
      engine: 'esl-local-static-diagnostics-v1',
      scope: 'selected timeline regions only; no processing applied',
      diagnostics: {
        analyzedStemCount: 0,
        selectedRegionCount: 0,
        skippedRegionCount: input.plan?.skipped.length ?? 0,
        outputDurationSec: 0,
        sampledMonoPeakDbfs: -Infinity,
      },
      conflicts: ['No audible stem regions are selected. Unmute or solo at least one timeline region before diagnosing the mix.'],
      stemSuggestions: [],
      masterSuggestions: ['No processing was applied.'],
    };
  }

  const measurements = buildMeasurements(input.stems, entries, outputDurationSec);
  const conflicts = buildConflicts(measurements);
  const stemSuggestions = buildLevelSuggestions(measurements);
  let sampledPeak = 0;
  const sampleCount = measurements[0]?.samples.length ?? 0;
  for (let index = 0; index < sampleCount; index += 1) {
    let sample = 0;
    for (const measurement of measurements) sample += measurement.samples[index] ?? 0;
    sampledPeak = Math.max(sampledPeak, Math.abs(sample));
  }
  const sampledMonoPeakDbfs = toDbfs(sampledPeak);
  const masterSuggestions = [
    `Measured ${measurements.length} audible stem${measurements.length === 1 ? '' : 's'} across ${entries.length} selected timeline region${entries.length === 1 ? '' : 's'} locally. No audio was changed.`,
    'This is a static diagnostic pass, not a musical approval or true-peak measurement. Confirm decisions with normal playback controls, headphones, speakers, and a mono check.',
  ];

  if (Number.isFinite(sampledMonoPeakDbfs) && sampledMonoPeakDbfs > -1) {
    masterSuggestions.push(
      `The sampled mono sum reaches ${formatDb(sampledMonoPeakDbfs)} before output safety. Render a premaster and inspect the final headroom report before mastering.`,
    );
  }
  if (input.plan && input.plan.skipped.length > 0) {
    masterSuggestions.push(
      `${input.plan.skipped.length} muted, non-soloed, empty, or unselected-comp region${input.plan.skipped.length === 1 ? ' was' : 's were'} excluded from this diagnostic.`,
    );
  }
  if (conflicts.length === 0) {
    masterSuggestions.push('No strong static polarity or duplicate-lane warning was found. Continue with phrase-level listening; masking and performance choices still need human review.');
  }

  return {
    engine: 'esl-local-static-diagnostics-v1',
    scope: 'selected timeline regions only; no processing applied',
    diagnostics: {
      analyzedStemCount: measurements.length,
      selectedRegionCount: entries.length,
      skippedRegionCount: input.plan?.skipped.length ?? 0,
      outputDurationSec,
      sampledMonoPeakDbfs,
    },
    conflicts,
    stemSuggestions,
    masterSuggestions,
  };
}
