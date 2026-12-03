/**
 * Sunshine real-audio regression.
 *
 * Runs the app's real one-tap mastering code (the same function the Master Fast and
 * Master Loud buttons use) on the user's own rough bounce of "Sunshine" and checks the
 * result with numbers: loudness lands on target, peaks stay under the ceiling, dynamics
 * survive, and the tone stays close to the rough bounce the user liked.
 *
 * It skips itself when the source file is not on this machine. The original is only read.
 *
 * Also writes listening files when asked:
 *   ESL_LISTENING_OUT="$HOME/Downloads/Echo Sound Lab - Listening Tests" npx vitest run src/tests/sunshineRealAudio.test.ts
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { describe, expect, test } from 'vitest';
import { masterToTargetLoudness, measureToneProfile, LUFS_FROM_RMS_OFFSET_DB } from '../services/postProcessing';

const require = createRequire(import.meta.url);
const wav = require('../../native/lib/wav.js') as {
  readWav: (file: string) => { planes: Float32Array[]; sampleRate: number };
  writeWav: (file: string, planes: Float32Array[], sampleRate: number, bits?: number) => void;
};

const CANDIDATES = [
  process.env.ESL_SUNSHINE_BOUNCE,
  path.join(os.homedir(), 'SESSIONS', 'Sunshine-Ready-to-Ship', 'Sunshine-rough-bounce.wav'),
  path.join(os.homedir(), 'SESSIONS', 'Sunshine_FINAL_DELIVERY', 'Sunshine-rough-bounce.wav'),
  path.join(os.homedir(), 'Music', 'SESSIONS', 'Sunshine_FINAL_DELIVERY', 'Sunshine-rough-bounce.wav'),
].filter((p): p is string => Boolean(p));
const source = CANDIDATES.find((p) => fs.existsSync(p));

const EXCERPT_SECONDS = 40;
const db = (x: number) => 20 * Math.log10(Math.max(x, 1e-12));
const rmsDb = (ch: Float32Array[]) => {
  let sum = 0;
  let n = 0;
  for (const c of ch) for (let i = 0; i < c.length; i++) { sum += c[i] * c[i]; n++; }
  return db(Math.sqrt(sum / n));
};
const peakDb = (ch: Float32Array[]) => {
  let p = 0;
  for (const c of ch) for (let i = 0; i < c.length; i++) p = Math.max(p, Math.abs(c[i]));
  return db(p);
};

function excerpt(): { channels: Float32Array[]; sampleRate: number } {
  const { planes, sampleRate } = wav.readWav(source as string);
  const len = EXCERPT_SECONDS * sampleRate;
  const start = Math.max(0, Math.floor((planes[0].length - len) / 2));
  return { channels: planes.map((p) => Float32Array.from(p.subarray(start, start + len))), sampleRate };
}

const PRESETS = [
  { name: '2-master-fast', targetLufs: -13.4, ceilingDb: -3 },
  { name: '2b-master-loud', targetLufs: -9.5, ceilingDb: -1 },
] as const;

describe.skipIf(!source)('Sunshine one-tap masters (real audio)', () => {
  const original = source ? excerpt() : null;

  test('source is a real stereo song, not a fixture', () => {
    expect(original!.channels.length).toBe(2);
    expect(original!.channels[0].length).toBeGreaterThan(EXCERPT_SECONDS * 40000);
  });

  for (const preset of PRESETS) {
    test(`${preset.name}: loudness, peak, dynamics and tone`, () => {
      const { channels, sampleRate } = original!;
      const input = channels.map((c) => Float32Array.from(c));
      const before = measureToneProfile(input.map((c) => Float32Array.from(c)), sampleRate);
      const result = masterToTargetLoudness(input, sampleRate, preset.targetLufs, preset.ceilingDb, { body: true, tone: false });

      // 1. Loudness lands near the target (or stops early to protect dynamics).
      const lufs = rmsDb(input) + LUFS_FROM_RMS_OFFSET_DB;
      expect(Math.abs(lufs - preset.targetLufs), `loudness ${lufs.toFixed(2)} vs ${preset.targetLufs}`).toBeLessThan(1.2);

      // 2. Peak stays under the ceiling.
      expect(peakDb(input)).toBeLessThanOrEqual(preset.ceilingDb + 0.05);

      // 3. Dynamics survive: never the old crushed ~5 dB crest.
      expect(result.crestDb, 'crest factor').toBeGreaterThanOrEqual(7.5);
      expect(peakDb(input) - rmsDb(input)).toBeGreaterThanOrEqual(7.5);

      // 4. Tone stays close to the rough bounce (no hollow, boxy, or harsh drift).
      const after = measureToneProfile(input.map((c) => Float32Array.from(c)), sampleRate);
      for (const band of ['lowDb', 'midDb', 'highDb'] as const) {
        expect(Math.abs(after[band] - before[band]), `${band} drift`).toBeLessThan(3.5);
      }

      // 5. No clipping, NaN, or silence.
      for (const c of input) for (let i = 0; i < c.length; i += 997) expect(Number.isFinite(c[i])).toBe(true);

      // Optional: write the file so the user can listen.
      const out = process.env.ESL_LISTENING_OUT;
      if (out) {
        fs.mkdirSync(out, { recursive: true });
        wav.writeWav(path.join(out, `${preset.name}.wav`), input, sampleRate, 24);
      }
    }, 120_000);
  }

  test('the original bounce is only read, never written', () => {
    const before = fs.statSync(source as string).mtimeMs;
    excerpt();
    expect(fs.statSync(source as string).mtimeMs).toBe(before);
  });
});
