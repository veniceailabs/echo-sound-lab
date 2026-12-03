// Vocal-keyed ducking: the instrumental yields a little while the vocal sings.
//
// A static fader move buries the beat all the time; an engineer ducks it only
// when the vocal is present. Broadband, shallow and slow on purpose: this is a
// glue move of a few dB, not a pumping effect. Depth is bounded.
//
// The vocal activity envelope is a smoothed RMS of the (processed) vocal. Gain
// reduction follows it through a smoothstep between a quiet floor and a
// "present" level relative to the vocal's own loud passages, so breaths and
// room noise do not trigger it.
'use strict';

const MAX_DEPTH_DB = 4.0;

function envelope(vocalPlanes, sampleRate, attackMs, releaseMs) {
  const n = Math.max(...vocalPlanes.map((p) => p.length));
  const aA = Math.exp(-1 / (sampleRate * attackMs / 1000));
  const aR = Math.exp(-1 / (sampleRate * releaseMs / 1000));
  const env = new Float32Array(n);
  let e = 0;
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (const p of vocalPlanes) { const x = i < p.length ? p[i] : 0; s += x * x; }
    const inst = Math.sqrt(s / vocalPlanes.length);
    e = inst > e ? aA * e + (1 - aA) * inst : aR * e + (1 - aR) * inst;
    env[i] = e;
  }
  return env;
}

/**
 * @param {Float32Array[]} beatPlanes
 * @param {Float32Array[]} vocalPlanes the vocal AFTER its own processing and gain
 * @param {number} sampleRate
 * @param {number} depthDb  maximum reduction, 0..MAX_DEPTH_DB
 * @returns {{planes: Float32Array[], maxReductionDb: number, activeFraction: number}}
 */
function duckBeat(beatPlanes, vocalPlanes, sampleRate, depthDb) {
  const depth = Math.min(MAX_DEPTH_DB, Math.max(0, depthDb));
  if (depth === 0) return { planes: beatPlanes, maxReductionDb: 0, activeFraction: 0 };

  const env = envelope(vocalPlanes, sampleRate, 20, 250);
  let peak = 0;
  for (let i = 0; i < env.length; i++) if (env[i] > peak) peak = env[i];
  if (peak === 0) return { planes: beatPlanes, maxReductionDb: 0, activeFraction: 0 };

  // present = within 18 dB of the vocal's loudest passage; floor = 36 dB below
  const hi = peak * Math.pow(10, -18 / 20);
  const lo = peak * Math.pow(10, -36 / 20);
  const gain = new Float32Array(env.length);
  let maxRed = 0;
  let active = 0;
  // The reduction itself is smoothed (15 ms in, 200 ms out) so that a sudden
  // vocal entry cannot make the beat's gain step fast enough to click.
  const kIn = 1 - Math.exp(-1 / (sampleRate * 0.015));
  const kOut = 1 - Math.exp(-1 / (sampleRate * 0.200));
  let red = 0;
  for (let i = 0; i < env.length; i++) {
    const t = Math.min(1, Math.max(0, (env[i] - lo) / (hi - lo)));
    const s = t * t * (3 - 2 * t);
    const target = depth * s;
    red += (target > red ? kIn : kOut) * (target - red);
    gain[i] = Math.pow(10, -red / 20);
    if (red > maxRed) maxRed = red;
    if (red > depth * 0.5) active++;
  }

  const planes = beatPlanes.map((p) => {
    const o = new Float32Array(p.length);
    for (let i = 0; i < p.length; i++) o[i] = p[i] * (i < gain.length ? gain[i] : 1);
    return o;
  });
  return { planes, maxReductionDb: maxRed, activeFraction: active / env.length };
}

module.exports = { duckBeat, MAX_DEPTH_DB };
