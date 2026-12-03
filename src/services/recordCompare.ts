/**
 * "Compare with a record you love": measure a released record the way we measure a finished song, then say in
 * plain words where the two differ, and give the finisher something to aim at.
 *
 * Engineers mix against a reference record played at the same loudness, because louder always sounds better
 * for a moment. These numbers point at differences you can hear; they never add up to a score, because a song
 * is not better for being closer to someone else's. The ears decide, in the blind test.
 *
 * Pure number crunching (no Web Audio), so it runs in a worker and in tests. The record never leaves the device.
 */

import { integratedLoudness } from './dsp/loudness';
import { drValue, stereoShape, thirdOctaveTone, THIRD_OCTAVE_HZ } from './dsp/finishMeasures';
import { measureToneProfile, type ToneProfile } from './postProcessing';
import { fmtDb } from './finishSong';

export interface RecordProfile {
  seconds: number;
  /** Integrated loudness (LUFS). */
  lufs: number;
  /** Punch: the foobar/TT DR value. Higher means the hits stand further out of the song. */
  dr: number;
  /** Side against middle (dB). Higher is wider. */
  widthDb: number;
  /** Long-term spectrum in third octaves, normalised to the 200 Hz to 4 kHz average (dB). */
  tone: number[];
  /** The four bands the tone stage aims at. */
  toneProfile: ToneProfile;
}

export function profileOf(channels: Float32Array[], sr: number): RecordProfile {
  const stereo = channels.length > 1 ? channels : [channels[0], channels[0]];
  return {
    seconds: (stereo[0]?.length ?? 0) / sr,
    lufs: integratedLoudness(stereo, sr),
    dr: drValue(stereo, sr),
    widthDb: stereoShape(stereo, sr).widthDb,
    tone: thirdOctaveTone(stereo, sr),
    toneProfile: measureToneProfile(stereo, sr),
  };
}

export type RecordLineId = 'loudness' | 'punch' | 'width' | 'deep' | 'bass' | 'warmth' | 'clarity' | 'brightness' | 'air';

export interface RecordLine {
  id: RecordLineId;
  /** One word or two, for the row's name. */
  label: string;
  /** What is different, in plain words. */
  words: string;
  /** How big the difference is, in the line's own unit: dB for tone, loudness and width, DR points for punch. */
  amount: number;
  /** The record has more of it (true) or your song does (false). */
  recordMore: boolean;
}

/** Tone bands, with what each one is to a listener. Third-octave centres, inclusive. */
const TONE_BANDS: { id: RecordLineId; label: string; from: number; to: number; more: string; less: string }[] = [
  { id: 'deep', label: 'Deep bass', from: 31.5, to: 63, more: 'more of the low rumble you feel', less: 'less of the low rumble you feel' },
  { id: 'bass', label: 'Bass and kick', from: 80, to: 160, more: 'a heavier bass and kick', less: 'a lighter bass and kick' },
  { id: 'warmth', label: 'Warmth', from: 200, to: 400, more: 'a warmer, fuller middle', less: 'a leaner middle' },
  { id: 'clarity', label: 'Clarity', from: 2000, to: 4000, more: 'words and snares that cut through more', less: 'softer words and snares' },
  { id: 'brightness', label: 'Brightness', from: 5000, to: 10000, more: 'a brighter top', less: 'a darker top' },
  { id: 'air', label: 'Air', from: 12500, to: 16000, more: 'more shimmer above everything', less: 'less shimmer above everything' },
];

/** Smaller differences than these are hard to hear on a whole song, so they are not worth a line. */
export const RECORD_LINE_MIN = { toneDb: 1.5, loudnessDb: 1, punchDr: 2, widthDb: 3 } as const;

function bandAverage(tone: number[], from: number, to: number): number {
  let sum = 0; let count = 0;
  THIRD_OCTAVE_HZ.forEach((f, i) => {
    if (f >= from && f <= to && Number.isFinite(tone[i])) { sum += tone[i]; count += 1; }
  });
  return count ? sum / count : NaN;
}

/**
 * Where your song and the record differ enough to hear, biggest first: loudness, then punch and width, then up
 * to four tone bands. An empty list means they sit close in everything we measure.
 */
export function compareWithRecord(song: RecordProfile, record: RecordProfile): RecordLine[] {
  const lines: RecordLine[] = [];
  const loud = record.lufs - song.lufs;
  if (Number.isFinite(loud) && Math.abs(loud) >= RECORD_LINE_MIN.loudnessDb) {
    lines.push({
      id: 'loudness', label: 'Loudness', amount: Math.abs(loud), recordMore: loud > 0,
      words: loud > 0 ? `The record is ${fmtDb(loud)} dB louder.` : `Your song is ${fmtDb(-loud)} dB louder.`,
    });
  }
  const punch = record.dr - song.dr;
  if (Number.isFinite(punch) && Math.abs(punch) >= RECORD_LINE_MIN.punchDr) {
    lines.push({
      id: 'punch', label: 'Punch', amount: Math.abs(punch), recordMore: punch > 0,
      words: punch > 0 ? 'The record’s hits stand further out of the song.' : 'Your song’s hits stand further out than the record’s.',
    });
  }
  const width = record.widthDb - song.widthDb;
  const bothWide = Number.isFinite(record.widthDb) || Number.isFinite(song.widthDb);
  if (bothWide && (!Number.isFinite(width) || Math.abs(width) >= RECORD_LINE_MIN.widthDb)) {
    const recordWider = !Number.isFinite(song.widthDb) || (Number.isFinite(width) && width > 0);
    lines.push({
      id: 'width', label: 'Width', amount: Number.isFinite(width) ? Math.abs(width) : 0, recordMore: recordWider,
      words: recordWider ? 'The record spreads wider across the speakers.' : 'Your song spreads wider across the speakers.',
    });
  }
  const tone: RecordLine[] = [];
  for (const band of TONE_BANDS) {
    const diff = bandAverage(record.tone, band.from, band.to) - bandAverage(song.tone, band.from, band.to);
    if (!Number.isFinite(diff) || Math.abs(diff) < RECORD_LINE_MIN.toneDb) continue;
    tone.push({
      id: band.id, label: band.label, amount: Math.abs(diff), recordMore: diff > 0,
      words: `The record has ${diff > 0 ? band.more : band.less}.`,
    });
  }
  tone.sort((a, b) => b.amount - a.amount);
  return [...lines, ...tone.slice(0, 4)];
}

/** What "Aim for this record" asks of the finisher. */
export interface FinishAim {
  /** The record's name, for the words on screen. */
  name: string;
  /** The loudness to finish at (LUFS), kept within what we will do. */
  lufs: number;
  /** The record's loudness before it was kept within range, to say so when it was. */
  recordLufs: number;
  tone: ToneProfile;
}

/** The loudest we finish (LUFS): louder squashes the punch out of a song, and released records rarely go past it. */
export const AIM_LOUDEST_LUFS = -7;
/** The quietest: below this a song sounds weak next to everything else on a playlist. */
export const AIM_QUIETEST_LUFS = -14;

export function aimFor(name: string, record: RecordProfile): FinishAim {
  const lufs = Number.isFinite(record.lufs) ? Math.max(AIM_QUIETEST_LUFS, Math.min(AIM_LOUDEST_LUFS, record.lufs)) : -9.5;
  return { name, lufs: Math.round(lufs * 10) / 10, recordLufs: record.lufs, tone: { ...record.toneProfile } };
}
