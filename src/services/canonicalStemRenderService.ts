import type { Stem } from '../types';
import { applyOutputSafetyGain, type OutputSafetyGainReport } from './audioSafetyService';

export interface CanonicalStemState {
  muted: boolean;
  solo: boolean;
  gain: number;
  pan: number;
}

export interface CanonicalStemTiming {
  startTimestampMs?: number;
  trimStartMs?: number;
  trimEndMs?: number;
}

export interface CanonicalStemCompSegment {
  timelineStartMs: number;
  timelineEndMs: number;
  label?: string;
}

export interface CanonicalStemRenderInput {
  stems: readonly Stem[];
  states: Readonly<Record<string, CanonicalStemState | undefined>>;
  timings?: Readonly<Record<string, CanonicalStemTiming | undefined>>;
  compSegmentsByStem?: Readonly<Record<string, readonly CanonicalStemCompSegment[] | undefined>>;
  compStemIds?: readonly string[];
}

export interface CanonicalStemRenderEntry {
  stemId: string;
  name: string;
  type: string;
  buffer: AudioBuffer;
  startTimeSec: number;
  offsetSec: number;
  durationSec: number;
  gain: number;
  pan: number;
}

export interface CanonicalStemRenderSkip {
  stemId: string;
  reason: 'muted' | 'not_soloed' | 'empty_after_trim' | 'not_selected_by_comp';
}

export interface CanonicalStemRenderPlan {
  schemaVersion: 'esl.canonical-stem-render.v1';
  outputSampleRate: number;
  outputChannels: 2;
  durationSec: number;
  frameLength: number;
  entries: CanonicalStemRenderEntry[];
  skipped: CanonicalStemRenderSkip[];
}

export interface CanonicalStemRenderReport extends OutputSafetyGainReport {
  schemaVersion: 'esl.canonical-stem-render-report.v1';
  outputSampleRate: number;
  durationSec: number;
  renderedStemCount: number;
  skippedStemCount: number;
  targetPeakDbfs: number;
}

export interface CanonicalStemRenderResult {
  buffer: AudioBuffer;
  plan: CanonicalStemRenderPlan;
  report: CanonicalStemRenderReport;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function bufferDurationSec(buffer: AudioBuffer): number {
  return Number.isFinite(buffer.duration)
    ? buffer.duration
    : buffer.length / Math.max(1, buffer.sampleRate);
}

function resolveState(state?: CanonicalStemState): CanonicalStemState {
  return {
    muted: Boolean(state?.muted),
    solo: Boolean(state?.solo),
    gain: clamp(Number.isFinite(state?.gain) ? state!.gain : 1, 0, 4),
    pan: clamp(Number.isFinite(state?.pan) ? state!.pan : 0, -1, 1),
  };
}

function resolveTiming(stem: Stem, timing?: CanonicalStemTiming): Required<CanonicalStemTiming> {
  const durationMs = bufferDurationSec(stem.buffer) * 1000;
  const trimStartMs = clamp(timing?.trimStartMs ?? 0, 0, Math.max(0, durationMs));
  const trimEndMs = clamp(timing?.trimEndMs ?? durationMs, trimStartMs, durationMs);
  return {
    startTimestampMs: Math.max(0, timing?.startTimestampMs ?? 0),
    trimStartMs,
    trimEndMs,
  };
}

/**
 * Builds the source-of-truth plan used by both playback and offline export.
 * It contains only deterministic timeline, gain, pan, mute, and solo choices.
 */
export function buildCanonicalStemRenderPlan(input: CanonicalStemRenderInput): CanonicalStemRenderPlan {
  if (input.stems.length === 0) {
    throw new Error('No stems are available to render.');
  }

  const resolvedStates = new Map(input.stems.map((stem) => [stem.id, resolveState(input.states[stem.id])]))
  const hasSolo = Array.from(resolvedStates.values()).some((state) => state.solo && !state.muted);
  const compStemIds = new Set(input.compStemIds ?? []);
  const outputSampleRate = Math.max(...input.stems.map((stem) => stem.buffer.sampleRate));
  let durationSec = 0;
  const entries: CanonicalStemRenderEntry[] = [];
  const skipped: CanonicalStemRenderSkip[] = [];

  for (const stem of input.stems) {
    const timing = resolveTiming(stem, input.timings?.[stem.id]);
    const startTimeSec = timing.startTimestampMs / 1000;
    const offsetSec = timing.trimStartMs / 1000;
    const durationSecForStem = Math.max(0, (timing.trimEndMs - timing.trimStartMs) / 1000);
    durationSec = Math.max(durationSec, startTimeSec + durationSecForStem);

    if (durationSecForStem <= 0) {
      skipped.push({ stemId: stem.id, reason: 'empty_after_trim' });
      continue;
    }

    const state = resolvedStates.get(stem.id)!;
    if (state.muted) {
      skipped.push({ stemId: stem.id, reason: 'muted' });
      continue;
    }
    if (hasSolo && !state.solo) {
      skipped.push({ stemId: stem.id, reason: 'not_soloed' });
      continue;
    }

    const selectedSegments = input.compSegmentsByStem?.[stem.id];
    if (compStemIds.has(stem.id) && (!selectedSegments || selectedSegments.length === 0)) {
      skipped.push({ stemId: stem.id, reason: 'not_selected_by_comp' });
      continue;
    }

    if (!selectedSegments || selectedSegments.length === 0) {
      entries.push({
        stemId: stem.id,
        name: stem.name,
        type: stem.type,
        buffer: stem.buffer,
        startTimeSec,
        offsetSec,
        durationSec: durationSecForStem,
        gain: state.gain,
        pan: state.pan,
      });
      continue;
    }

    for (const segment of selectedSegments) {
      const sourceStartMs = clamp(
        segment.timelineStartMs - timing.startTimestampMs,
        timing.trimStartMs,
        timing.trimEndMs,
      );
      const sourceEndMs = clamp(
        segment.timelineEndMs - timing.startTimestampMs,
        sourceStartMs,
        timing.trimEndMs,
      );
      const segmentDurationSec = Math.max(0, (sourceEndMs - sourceStartMs) / 1000);
      if (segmentDurationSec <= 0) continue;

      entries.push({
        stemId: stem.id,
        name: segment.label ? `${stem.name} - ${segment.label}` : stem.name,
        type: stem.type,
        buffer: stem.buffer,
        startTimeSec: segment.timelineStartMs / 1000,
        offsetSec: sourceStartMs / 1000,
        durationSec: segmentDurationSec,
        gain: state.gain,
        pan: state.pan,
      });
    }
  }

  return {
    schemaVersion: 'esl.canonical-stem-render.v1',
    outputSampleRate,
    outputChannels: 2,
    durationSec,
    frameLength: Math.max(1, Math.ceil(durationSec * outputSampleRate)),
    entries,
    skipped,
  };
}

export async function renderCanonicalStemMix(
  plan: CanonicalStemRenderPlan,
  options: { targetPeakDbfs?: number } = {},
): Promise<CanonicalStemRenderResult> {
  if (plan.entries.length === 0) {
    throw new Error('No audible stems are available to render.');
  }
  if (typeof OfflineAudioContext === 'undefined') {
    throw new Error('Offline rendering is unavailable in this browser.');
  }

  const targetPeakDbfs = options.targetPeakDbfs ?? -1;
  const offlineContext = new OfflineAudioContext(plan.outputChannels, plan.frameLength, plan.outputSampleRate);
  const masterGain = offlineContext.createGain();
  masterGain.gain.value = 1;
  masterGain.connect(offlineContext.destination);

  for (const entry of plan.entries) {
    const source = offlineContext.createBufferSource();
    source.buffer = entry.buffer;

    const gain = offlineContext.createGain();
    gain.gain.value = entry.gain;
    const panner = offlineContext.createStereoPanner();
    panner.pan.value = entry.pan;

    source.connect(gain);
    gain.connect(panner);
    panner.connect(masterGain);
    source.start(entry.startTimeSec, entry.offsetSec, entry.durationSec);
  }

  const buffer = await offlineContext.startRendering();
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, channel) => buffer.getChannelData(channel));
  const safety = applyOutputSafetyGain(channels, Math.pow(10, targetPeakDbfs / 20));

  return {
    buffer,
    plan,
    report: {
      schemaVersion: 'esl.canonical-stem-render-report.v1',
      outputSampleRate: plan.outputSampleRate,
      durationSec: buffer.duration,
      renderedStemCount: plan.entries.length,
      skippedStemCount: plan.skipped.length,
      targetPeakDbfs,
      ...safety,
    },
  };
}
