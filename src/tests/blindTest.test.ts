import { describe, expect, it } from 'vitest';
import { blindVerdict, chanceOfAtLeast, fairCoin, newRound, pickedVersion, tally, type BlindRound } from '../services/blindTest';

const rounds = (spec: [0 | 1, 'A' | 'B'][]): BlindRound[] => spec.map(([aIs, pick]) => ({ aIs, pick }));

describe('blind listening test', () => {
  it('works out which version you picked whichever side it hid behind', () => {
    expect(pickedVersion({ aIs: 0, pick: 'A' })).toBe(0);
    expect(pickedVersion({ aIs: 0, pick: 'B' })).toBe(1);
    expect(pickedVersion({ aIs: 1, pick: 'A' })).toBe(1);
    expect(pickedVersion({ aIs: 1, pick: 'B' })).toBe(0);
    expect(pickedVersion({ aIs: 1 })).toBeNull();
    expect(tally(rounds([[0, 'A'], [1, 'B'], [1, 'A'], [0, 'B']]))).toEqual([2, 2]);
  });

  it('counts the chance of luck like a fair coin', () => {
    expect(chanceOfAtLeast(6, 6)).toBeCloseTo(1 / 64, 12);
    expect(chanceOfAtLeast(5, 6)).toBeCloseTo(7 / 64, 12);
    expect(chanceOfAtLeast(0, 6)).toBe(1);
    expect(chanceOfAtLeast(7, 6)).toBe(0);
    expect(chanceOfAtLeast(9, 10)).toBeCloseTo(11 / 1024, 12);
  });

  it('calls six of six clear, five of six possibly luck, and an even split too close to call', () => {
    const labels: [string, string] = ['Before', 'After'];
    const six = blindVerdict(rounds([[0, 'B'], [1, 'A'], [0, 'B'], [1, 'A'], [0, 'B'], [1, 'A']]), labels);
    expect(six.winner).toBe(1);
    expect(six.clear).toBe(true);
    expect(six.title).toBe('After won 6 of 6 rounds');
    const five = blindVerdict(rounds([[0, 'B'], [1, 'A'], [0, 'B'], [1, 'A'], [0, 'B'], [1, 'B']]), labels);
    expect(five.picks).toEqual([1, 5]);
    expect(five.clear).toBe(false);
    expect(five.detail).toContain('luck');
    const even = blindVerdict(rounds([[0, 'A'], [0, 'B']]), labels);
    expect(even.winner).toBeNull();
    expect(even.title).toBe('Too close to call');
  });

  it('hides each version behind A about half the time', () => {
    let a0 = 0;
    for (let i = 0; i < 4000; i++) if (newRound().aIs === 0) a0 += 1;
    expect(a0 / 4000).toBeGreaterThan(0.45);
    expect(a0 / 4000).toBeLessThan(0.55);
    expect([0, 1]).toContain(fairCoin());
  });
});
