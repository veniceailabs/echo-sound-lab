/**
 * The list of starter beats, kept apart from the synthesizer so the page can show the choices without
 * loading the code that makes the sound (that code runs in a Web Worker; see starterBeatRenderer.ts).
 */

export type StarterBeatId = 'night-drive' | 'golden-hour' | 'sunny-side' | 'dance-floor';

export interface StarterBeatInfo {
  id: StarterBeatId;
  name: string;
  style: string;
  bpm: number;
  feel: string;
}

export const STARTER_BEATS: readonly StarterBeatInfo[] = [
  { id: 'night-drive', name: 'Night Drive', style: 'Trap', bpm: 140, feel: 'Dark and hard, with deep 808s and bells.' },
  { id: 'golden-hour', name: 'Golden Hour', style: 'Lo-fi boom bap', bpm: 88, feel: 'Warm keys and a laid-back swing.' },
  { id: 'sunny-side', name: 'Sunny Side', style: 'Afro pop', bpm: 104, feel: 'Bright guitar and bouncy drums, made for singing.' },
  { id: 'dance-floor', name: 'Dance Floor', style: 'House', bpm: 122, feel: 'Four on the floor with pumping chords.' },
];

export type SectionName = 'Intro' | 'Verse' | 'Hook' | 'Outro';
export interface StarterBeatSection { name: SectionName; startBar: number; bars: number }

export interface RenderedStarterBeat {
  info: StarterBeatInfo;
  sampleRate: number;
  channels: [Float32Array, Float32Array];
  barSeconds: number;
  sections: StarterBeatSection[];
}

/** Where every starter beat sits: a comfortable headphone level that leaves room for the vocal. */
export const STARTER_BEAT_LUFS = -14;
