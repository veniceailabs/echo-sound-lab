// Vocal space: a plate-style reverb send and a slap delay send.
//
// Both are sends: the dry vocal is untouched and the wet return is added on
// top, so a send of 0 (off) is bit-identical to no processing. Levels are
// bounded so an automatic decision cannot drown the vocal.
//
// Reverb: 4 parallel damped combs into 2 series allpasses (Schroeder/Moorer),
// with different delay lengths per channel for width. The wet input is
// high-passed and the tail low-passed (damping) so it does not muddy the low
// end or sizzle on top.
'use strict';

const MAX_SEND_DB = -6;   // loudest allowed return relative to the dry vocal
const OFF = -Infinity;

const COMB_MS_L = [29.7, 37.1, 41.1, 43.7];
const COMB_MS_R = [30.9, 38.3, 42.5, 45.1];
const AP_MS = [5.0, 1.7];

function onePoleLP(fc, sr) { return Math.exp(-2 * Math.PI * fc / sr); }

function reverbChannel(x, sr, combMs, decaySec, dampHz) {
  const n = x.length;
  const out = new Float32Array(n);
  const damp = onePoleLP(dampHz, sr);
  const combs = combMs.map((ms) => {
    const len = Math.max(1, Math.round(sr * ms / 1000));
    // feedback so the loop decays 60 dB over decaySec
    const g = Math.pow(10, (-3 * (len / sr)) / decaySec);
    return { buf: new Float32Array(len), i: 0, g, lp: 0 };
  });
  const aps = AP_MS.map((ms) => ({ buf: new Float32Array(Math.max(1, Math.round(sr * ms / 1000))), i: 0 }));
  for (let t = 0; t < n; t++) {
    let s = 0;
    for (const c of combs) {
      const y = c.buf[c.i];
      c.lp = y * (1 - damp) + c.lp * damp;
      c.buf[c.i] = x[t] + c.lp * c.g;
      if (++c.i === c.buf.length) c.i = 0;
      s += y;
    }
    s *= 0.25;
    for (const a of aps) {
      const b = a.buf[a.i];
      const v = s + b * 0.5;
      a.buf[a.i] = v;
      s = b - v * 0.5;
      if (++a.i === a.buf.length) a.i = 0;
    }
    out[t] = s;
  }
  return out;
}

function highpass(x, sr, fc) {
  const a = Math.exp(-2 * Math.PI * fc / sr);
  const o = new Float32Array(x.length);
  let px = 0; let py = 0;
  for (let i = 0; i < x.length; i++) { py = a * (py + x[i] - px); px = x[i]; o[i] = py; }
  return o;
}

function mono(planes) {
  const n = Math.max(...planes.map((p) => p.length));
  const m = new Float32Array(n);
  for (const p of planes) for (let i = 0; i < p.length; i++) m[i] += p[i] / planes.length;
  return m;
}

/**
 * @param {Float32Array[]} vocalPlanes processed dry vocal
 * @param {number} sr
 * @param {{reverbSendDb?:number, delaySendDb?:number, decaySec?:number, delayMs?:number}} o
 * @returns {{planes: Float32Array[], applied: object}} stereo, dry + returns
 */
function addSpace(vocalPlanes, sr, o = {}) {
  const rev = Number.isFinite(o.reverbSendDb) ? Math.min(MAX_SEND_DB, o.reverbSendDb) : OFF;
  const dly = Number.isFinite(o.delaySendDb) ? Math.min(MAX_SEND_DB, o.delaySendDb) : OFF;
  const applied = { reverbSendDb: rev === OFF ? null : rev, delaySendDb: dly === OFF ? null : dly };
  if (rev === OFF && dly === OFF) return { planes: vocalPlanes, applied };

  const n = Math.max(...vocalPlanes.map((p) => p.length));
  const out = [0, 1].map((c) => {
    const src = vocalPlanes[Math.min(c, vocalPlanes.length - 1)];
    const d = new Float32Array(n);
    d.set(src);
    return d;
  });
  const m = mono(vocalPlanes);

  if (rev !== OFF) {
    const decay = Math.min(3, Math.max(0.4, o.decaySec || 1.2));
    const send = highpass(m, sr, 250);
    const g = Math.pow(10, rev / 20);
    const tails = [reverbChannel(send, sr, COMB_MS_L, decay, 5000), reverbChannel(send, sr, COMB_MS_R, decay, 5000)];
    for (let c = 0; c < 2; c++) for (let i = 0; i < n; i++) out[c][i] += tails[c][i] * g;
  }
  if (dly !== OFF) {
    const ms = Math.min(250, Math.max(40, o.delayMs || 90));
    const d = Math.round(sr * ms / 1000);
    const g = Math.pow(10, dly / 20);
    const lp = onePoleLP(3500, sr);
    let s = 0;
    // single repeat, darkened, alternating sides is overkill for a slap: both channels
    for (let i = d; i < n; i++) {
      s = m[i - d] * (1 - lp) + s * lp;
      out[0][i] += s * g;
      out[1][i] += s * g;
    }
  }
  return { planes: out, applied };
}

module.exports = { addSpace, MAX_SEND_DB };
