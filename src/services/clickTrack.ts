/**
 * The click you hear in the count-in and, if you turn it on, while the song plays. Short, soft and ear-safe:
 * it goes through the Studio's safety limiter like everything else you hear.
 */

const CLICK_SECONDS = 0.035;
/** How loud the click is sent to the speakers (it peaks near -8 dBFS on beat 1, softer on the others). */
export const CLICK_LEVEL = 0.8;

const waves = new Map<string, Float32Array>();

/** The click's samples. Beat 1 of the bar is higher and a little louder, like a real metronome. */
export function clickWave(sampleRate: number, accent: boolean): Float32Array {
  const key = `${sampleRate}:${accent ? 1 : 0}`;
  let wave = waves.get(key);
  if (!wave) {
    wave = new Float32Array(Math.round(CLICK_SECONDS * sampleRate));
    const f = accent ? 1760 : 1320;
    const amp = accent ? 0.5 : 0.32;
    for (let i = 0; i < wave.length; i++) {
      const t = i / sampleRate;
      const env = (1 - Math.exp(-t / 0.0008)) * Math.exp(-t / 0.007);
      wave[i] = (amp * env * (Math.sin(2 * Math.PI * f * t) + 0.3 * Math.sin(4 * Math.PI * f * t))) / 1.3;
    }
    waves.set(key, wave);
  }
  return wave;
}

const buffers = new WeakMap<BaseAudioContext, { accent: AudioBuffer; normal: AudioBuffer }>();

/** Play one click at an exact time on the audio clock. Returns the node so it can be stopped. */
export function scheduleClick(ctx: AudioContext, destination: AudioNode, when: number, accent: boolean): AudioBufferSourceNode {
  let set = buffers.get(ctx);
  if (!set) {
    const make = (a: boolean) => {
      const wave = clickWave(ctx.sampleRate, a);
      const b = ctx.createBuffer(1, wave.length, ctx.sampleRate);
      b.copyToChannel(wave, 0);
      return b;
    };
    set = { accent: make(true), normal: make(false) };
    buffers.set(ctx, set);
  }
  const gain = ctx.createGain();
  gain.gain.value = CLICK_LEVEL;
  gain.connect(destination);
  const src = ctx.createBufferSource();
  src.buffer = accent ? set.accent : set.normal;
  src.connect(gain);
  src.onended = () => gain.disconnect();
  src.start(Math.max(when, ctx.currentTime));
  return src;
}
