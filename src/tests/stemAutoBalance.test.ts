import { describe, expect, test } from 'vitest';
import { computeAutoBalance, isVocalStemName } from '../services/stemAutoBalance';

const SR = 8000;
const tone = (seconds: number, amp: number, hz = 220) => {
  const d = new Float32Array(SR * seconds);
  for (let i = 0; i < d.length; i++) d[i] = amp * Math.sin((2 * Math.PI * hz * i) / SR);
  return [d];
};

describe('stem auto balance', () => {
  test('recognises vocal-ish stem names', () => {
    for (const n of ['Lead Vocal.wav', 'verse 1', 'Hook', 'adlibs', 'VOX']) expect(isVocalStemName(n)).toBe(true);
    for (const n of ['Beat.wav', 'drums', '808 bass']) expect(isVocalStemName(n)).toBe(false);
  });

  test('turns the beat down when the vocal is too quiet', () => {
    const r = computeAutoBalance([
      { id: 'b', name: 'Beat', channels: tone(5, 0.5), sampleRate: SR },
      { id: 'v', name: 'Lead Vocal', channels: tone(5, 0.05), sampleRate: SR },
    ]);
    expect(r.gains.v).toBe(1);
    expect(r.gains.b).toBeLessThan(1);
    // vocal is 20 dB under the beat; target is 8 dB under, so the beat moves down ~12 dB
    expect(r.beatMoveDb).toBeCloseTo(-12, 0);
  });

  test('turns the vocal down when it is too loud', () => {
    const r = computeAutoBalance([
      { id: 'b', name: 'Beat', channels: tone(5, 0.1), sampleRate: SR },
      { id: 'v', name: 'vox', channels: tone(5, 0.5), sampleRate: SR },
    ]);
    expect(r.gains.b).toBe(1);
    expect(r.gains.v).toBeLessThan(1);
  });

  test('does nothing when there is no vocal stem', () => {
    const r = computeAutoBalance([{ id: 'b', name: 'Beat', channels: tone(3, 0.4), sampleRate: SR }]);
    expect(r.gains.b).toBe(1);
    expect(r.note).toMatch(/could not find a vocal/);
  });
});
