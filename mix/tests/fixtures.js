// Synthetic vocal and beat generators.
//
// These exercise ROUTING, ANALYSIS WIRING, DECISION CAUSALITY, RENDER
// CORRECTNESS and SAFETY LIMITS. They cannot and do not demonstrate commercial
// mix quality: a generated signal has no performance in it. Nothing produced
// from these fixtures may be presented as gauntlet evidence.

const SR = 48000;

function rng(seed = 1) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return (s / 0x7fffffff) * 2 - 1;
  };
}

/**
 * A vocal-shaped signal: a fundamental with harmonics, phrase gating, and
 * optional rumble, sibilance and dynamic unevenness, so a specific rule can be
 * driven on or off deliberately.
 */
function makeVocal({
  seconds = 8, f0 = 180, amp = 0.3, rumble = 0, sibilance = 0,
  dynamicSpreadDb = 0, presence = 0.18, seed = 7,
} = {}) {
  const n = Math.floor(SR * seconds);
  const out = new Float32Array(n);
  const rnd = rng(seed);

  for (let i = 0; i < n; i++) {
    const t = i / SR;
    // Phrases: 1.5 s on, 0.5 s off, so there is real silence to measure against.
    const phrase = (t % 2) < 1.5;
    if (!phrase) continue;

    // Alternating loud and quiet phrases create a controlled dynamic spread.
    const phraseIndex = Math.floor(t / 2);
    const level = dynamicSpreadDb > 0 && phraseIndex % 2 === 1
      ? Math.pow(10, -dynamicSpreadDb / 20)
      : 1;

    let v = 0;
    v += 1.00 * Math.sin(2 * Math.PI * f0 * t);
    v += 0.50 * Math.sin(2 * Math.PI * f0 * 2 * t);
    v += 0.30 * Math.sin(2 * Math.PI * f0 * 4 * t);
    v += presence * Math.sin(2 * Math.PI * 2800 * t);  // intelligibility region
    out[i] = v * amp * level * 0.4;

    // Rumble and sibilance scale with the phrase level too: a quieter phrase
    // has quieter proximity rumble. Leaving them at full level through the quiet
    // phrases would fill in the gaps and hide the dynamic spread being asked for.
    if (rumble > 0) out[i] += rumble * amp * level * Math.sin(2 * Math.PI * 45 * t);
    // Sibilance bursts at the end of each phrase, like a word ending in "s".
    if (sibilance > 0 && (t % 2) > 1.38) out[i] += sibilance * amp * level * rnd() * 0.9;
  }
  return out;
}

/**
 * A beat-shaped stereo signal: sub, kick transients, and a controllable
 * midrange bed so masking against the vocal can be dialled in.
 */
function makeBeat({
  seconds = 8, amp = 0.3, midEnergy = 0.2, presenceEnergy = 0.1,
  width = 0.15, seed = 13,
} = {}) {
  const n = Math.floor(SR * seconds);
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  const rnd = rng(seed);
  const kickEvery = Math.floor(SR * 0.5);

  for (let i = 0; i < n; i++) {
    const t = i / SR;
    let v = 0;
    v += 0.9 * Math.sin(2 * Math.PI * 50 * t);                  // sub
    v += midEnergy * Math.sin(2 * Math.PI * 700 * t);           // midrange bed
    v += midEnergy * 0.8 * Math.sin(2 * Math.PI * 2400 * t);    // upper mid
    v += presenceEnergy * Math.sin(2 * Math.PI * 5200 * t);     // presence
    const k = i % kickEvery;
    if (k < 200) v += 1.2 * Math.exp(-k / 40);                  // kick transient
    v *= amp * 0.35;
    L[i] = v;
    R[i] = v + width * amp * rnd() * 0.2;
  }
  return [L, R];
}

module.exports = { makeVocal, makeBeat, SR };
