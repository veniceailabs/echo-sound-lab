import { describe, expect, test } from 'vitest';
import { deliveryTruePeakDb } from '../services/dsp/deliveryTruePeak';

describe('read-only 192 kHz delivery peak measurement', () => {
  test('silence has no finite true peak', () => {
    expect(deliveryTruePeakDb([new Float32Array(512)], 48000)).toBe(-Infinity);
  });
  test('detects an intersample peak rather than reporting only sample peak', () => {
    const rate=48000, a=Float32Array.from({length:rate},(_,i) => 0.8*Math.sin(2*Math.PI*12000*i/rate + Math.PI/4));
    const raw=20*Math.log10(Math.max(...a));
    expect(deliveryTruePeakDb([a],rate)).toBeGreaterThan(raw+2.5);
    expect(deliveryTruePeakDb([a],rate)).toBeCloseTo(20*Math.log10(.8),0);
  });
  test('44.1 kHz stereo peak uses both channels and never mutates PCM', () => {
    const rate=44100, a=Float32Array.from({length:rate},(_,i) => .3*Math.sin(2*Math.PI*1000*i/rate)), b=Float32Array.from(a,x=>2*x);
    const expected=b.slice();
    expect(deliveryTruePeakDb([a,b],rate)).toBeCloseTo(20*Math.log10(.6),1);
    expect(b).toEqual(expected);
  });
});
