import { describe, expect, test } from 'vitest';
import { parseScenes, styleFromText } from '../components/MakeVideo';

describe('video scenes from words', () => {
  test('colors and motifs come from the words', () => {
    const s = styleFromText('dark red neon city', 0);
    expect(s.motif).toBe('rain'); // city / neon
    expect(s.c1[0]).toBeGreaterThan(200); // red
    expect(styleFromText('gold embers rising', 0).motif).toBe('embers');
    expect(styleFromText('deep blue ocean', 0).motif).toBe('bubbles');
  });

  test('no description gives one default scene', () => {
    const scenes = parseScenes('', 120);
    expect(scenes).toHaveLength(1);
    expect(scenes[0].start).toBe(0);
  });

  test('lines share the song evenly when they have no times', () => {
    const scenes = parseScenes('red fire\nblue ocean\npurple stars', 90);
    expect(scenes.map((s) => Math.round(s.start))).toEqual([0, 30, 60]);
  });

  test('a time at the start of a line sets when the scene begins', () => {
    const scenes = parseScenes('dark city\n0:45 gold embers\n1:30 blue ocean', 180);
    expect(scenes.map((s) => s.start)).toEqual([0, 45, 90]);
    expect(scenes[1].text).toBe('gold embers');
    expect(scenes[1].style.motif).toBe('embers');
  });
});
