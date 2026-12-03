'use strict';
// Adaptive tone stage for the mix bus (JS port of applyAdaptiveTone in src/services/postProcessing.ts).
// Measures low (63-250 Hz) / mid (250 Hz-1 kHz) / high (4-16 kHz) balance relative to overall RMS and
// nudges the mix toward a target. Target = the tone of DRA's own rough bounce, with a little more body
// and a little less crispness (his feedback on the first listening round).

const DEFAULT_TARGET = { lowDb: -6.6, midDb: -6.3, presDb: -13.0, highDb: -14.5 };

function hp(f, q, sr) { const w = 2 * Math.PI * f / sr, c = Math.cos(w), a = Math.sin(w) / (2 * q), a0 = 1 + a; return { b0: (1 + c) / 2 / a0, b1: -(1 + c) / a0, b2: (1 + c) / 2 / a0, a1: -2 * c / a0, a2: (1 - a) / a0 }; }
function lp(f, q, sr) { const w = 2 * Math.PI * f / sr, c = Math.cos(w), a = Math.sin(w) / (2 * q), a0 = 1 + a; return { b0: (1 - c) / 2 / a0, b1: (1 - c) / a0, b2: (1 - c) / 2 / a0, a1: -2 * c / a0, a2: (1 - a) / a0 }; }
function peak(f, q, g, sr) { const A = Math.pow(10, g / 40), w = 2 * Math.PI * f / sr, c = Math.cos(w), a = Math.sin(w) / (2 * q), a0 = 1 + a / A; return { b0: (1 + a * A) / a0, b1: -2 * c / a0, b2: (1 - a * A) / a0, a1: -2 * c / a0, a2: (1 - a / A) / a0 }; }
function highShelf(f, g, sr) { const A = Math.pow(10, g / 40), w = 2 * Math.PI * f / sr, c = Math.cos(w), s = Math.sin(w), al = s / 2 * Math.SQRT2, sq = 2 * Math.sqrt(A) * al, a0 = (A + 1) - (A - 1) * c + sq; return { b0: A * ((A + 1) + (A - 1) * c + sq) / a0, b1: -2 * A * ((A - 1) + (A + 1) * c) / a0, b2: A * ((A + 1) + (A - 1) * c - sq) / a0, a1: 2 * ((A - 1) - (A + 1) * c) / a0, a2: ((A + 1) - (A - 1) * c - sq) / a0 }; }
function lowShelf(f, g, sr) { const A = Math.pow(10, g / 40), w = 2 * Math.PI * f / sr, c = Math.cos(w), s = Math.sin(w), al = s / 2 * Math.SQRT2, sq = 2 * Math.sqrt(A) * al, a0 = (A + 1) + (A - 1) * c + sq; return { b0: A * ((A + 1) - (A - 1) * c + sq) / a0, b1: 2 * A * ((A - 1) - (A + 1) * c) / a0, b2: A * ((A + 1) - (A - 1) * c - sq) / a0, a1: -2 * ((A - 1) + (A + 1) * c) / a0, a2: ((A + 1) + (A - 1) * c - sq) / a0 }; }
function run(bq, x) { const out = new Float32Array(x.length); let x1 = 0, x2 = 0, y1 = 0, y2 = 0; for (let i = 0; i < x.length; i++) { const v = x[i]; const y = bq.b0 * v + bq.b1 * x1 + bq.b2 * x2 - bq.a1 * y1 - bq.a2 * y2; out[i] = y; x2 = x1; x1 = v; y2 = y1; y1 = y; } return out; }
function rmsDb(planes) { let s = 0, n = 0; for (const d of planes) { for (let i = 0; i < d.length; i++) s += d[i] * d[i]; n += d.length; } return n && s > 0 ? 10 * Math.log10(s / n) : -Infinity; }
function bandDb(planes, sr, lo, hi) { let s = 0, n = 0; for (const d of planes) { let f = run(hp(lo, 0.7071, sr), d); f = run(hp(lo, 0.7071, sr), f); f = run(lp(hi, 0.7071, sr), f); f = run(lp(hi, 0.7071, sr), f); for (let i = 0; i < f.length; i++) s += f[i] * f[i]; n += f.length; } return n && s > 0 ? 10 * Math.log10(s / n) : -Infinity; }

function profile(planes, sr) { const o = rmsDb(planes); return { lowDb: bandDb(planes, sr, 63, 250) - o, midDb: bandDb(planes, sr, 250, 1000) - o, presDb: bandDb(planes, sr, 2000, 4000) - o, highDb: bandDb(planes, sr, 4000, Math.min(16000, sr * 0.45)) - o }; }

function applyAdaptiveTone(planes, sr, { target = DEFAULT_TARGET, strength = 0.85, maxDb = 6 } = {}) {
  const before = profile(planes, sr);
  const cl = (v) => Math.max(-maxDb, Math.min(maxDb, v * strength));
  const lowDb = cl(target.lowDb - before.lowDb), midDb = cl(target.midDb - before.midDb), highDb = cl(target.highDb - before.highDb);
  const f = [];
  if (Math.abs(lowDb) >= 0.2) f.push(lowShelf(120, lowDb, sr));
  if (Math.abs(midDb) >= 0.2) f.push(peak(500, 0.6, midDb, sr));
  if (Math.abs(highDb) >= 0.2) f.push(highShelf(5000, highDb, sr));
  for (const d of planes) { let o = d; for (const bq of f) o = run(bq, o); if (o !== d) d.set(o); }
  return { before, lowDb, midDb, highDb };
}

module.exports = { applyAdaptiveTone, profile, DEFAULT_TARGET };
// ── closed-loop tone match with a harmonic "air" exciter ─────────────────────────────────────────
// EQ cannot boost what the stems do not contain; the reference bounce had air from a Logic chain. The exciter
// generates it: soft-saturate the 3-8 kHz band, keep only what lands above 7 kHz, blend it in. Each pass is
// measured and corrected, with hard caps, so a mix that is already fine is barely touched.

function exciterLayer(planes, sr, drive) {
  return planes.map((d) => {
    let b = run(hp(3000, 0.7071, sr), d); b = run(lp(8000, 0.7071, sr), b);
    const sat = new Float32Array(b.length);
    for (let i = 0; i < b.length; i++) sat[i] = Math.tanh(b[i] * drive) / drive;
    let hiOnly = run(hp(7000, 0.7071, sr), sat); hiOnly = run(hp(7000, 0.7071, sr), hiOnly);
    return hiOnly;
  });
}

function matchTone(planes, sr, { target = DEFAULT_TARGET, passes = 4, maxEqDb = 5, maxExciteMix = 1.2 } = {}) {
  const before = profile(planes, sr);
  let eqMid = 0, eqLow = 0, eqHigh = 0, eqPres = 0, excite = 0;
  for (let pass = 0; pass < passes; pass++) {
    const p = profile(planes, sr);
    const eMid = target.midDb - p.midDb, eLow = target.lowDb - p.lowDb, eHigh = target.highDb - p.highDb, ePres = (target.presDb ?? p.presDb) - p.presDb;
    const f = [];
    const dMid = Math.max(-3, Math.min(3, eMid * 0.8));
    const dLow = Math.max(-2.5, Math.min(2.5, eLow * 0.7));
    if (Math.abs(dMid) >= 0.2 && Math.abs(eqMid + dMid) <= maxEqDb) { f.push(peak(500, 0.6, dMid, sr)); eqMid += dMid; }
    if (Math.abs(dLow) >= 0.2 && Math.abs(eqLow + dLow) <= maxEqDb) { f.push(peak(150, 0.7, dLow, sr)); eqLow += dLow; }
    const dPres = Math.max(-3, Math.min(3.5, ePres * 0.8));
    if (Math.abs(dPres) >= 0.2 && Math.abs(eqPres + dPres) <= 6) { f.push(peak(3000, 0.7, dPres, sr)); eqPres += dPres; }
    if (eHigh > 1.5) {
      const dHigh = Math.min(3, eHigh * 0.5);
      if (eqHigh + dHigh <= maxEqDb) { f.push(highShelf(5000, dHigh, sr)); eqHigh += dHigh; }
      // add air in proportion to the remaining gap, never past the cap
      const layer = exciterLayer(planes, sr, 4);
      const mixAmt = Math.min(0.35, eHigh * 0.05);
      if (excite + mixAmt <= maxExciteMix) {
        for (let c = 0; c < planes.length; c++) for (let i = 0; i < planes[c].length; i++) planes[c][i] += layer[c][i] * mixAmt * 8;
        excite += mixAmt;
      }
    } else if (eHigh < -2) {
      const dHigh = Math.max(-3, eHigh * 0.5);
      f.push(highShelf(5000, dHigh, sr)); eqHigh += dHigh;
    }
    for (const d of planes) { let o = d; for (const bq of f) o = run(bq, o); if (o !== d) d.set(o); }
  }
  return { before, after: profile(planes, sr), eqLow, eqMid, eqHigh, eqPres, excite };
}

module.exports.matchTone = matchTone;


// One correction pass driven by a MEASURED profile (of the mastered output). Applies to the pre-master planes.
// `state` carries cumulative gains so repeated passes respect the same caps.
function correctFromProfile(planes, sr, measured, { target = DEFAULT_TARGET, state, maxEqDb = 8, maxExciteMix = 1.6 } = {}) {
  const st = state || { eqLow: 0, eqMid: 0, eqPres: 0, eqHigh: 0, excite: 0 };
  const eMid = target.midDb - measured.midDb, eLow = target.lowDb - measured.lowDb, eHigh = target.highDb - measured.highDb, ePres = (target.presDb ?? measured.presDb) - measured.presDb;
  const f = [];
  const dMid = Math.max(-3, Math.min(3, eMid * 0.9));
  const dLow = Math.max(-3, Math.min(3, eLow * 0.8));
  const dPres = Math.max(-3.5, Math.min(3.5, ePres * 0.9));
  if (Math.abs(dMid) >= 0.3 && Math.abs(st.eqMid + dMid) <= maxEqDb) { f.push(peak(500, 0.6, dMid, sr)); st.eqMid += dMid; }
  if (Math.abs(dLow) >= 0.3 && Math.abs(st.eqLow + dLow) <= maxEqDb) { f.push(peak(110, 0.7, dLow, sr)); st.eqLow += dLow; }
  if (Math.abs(dPres) >= 0.3 && Math.abs(st.eqPres + dPres) <= maxEqDb) { f.push(peak(3000, 0.7, dPres, sr)); st.eqPres += dPres; }
  if (eHigh > 1.5) {
    const dHigh = Math.min(3, eHigh * 0.5);
    if (st.eqHigh + dHigh <= maxEqDb) { f.push(highShelf(5000, dHigh, sr)); st.eqHigh += dHigh; }
    const mixAmt = Math.min(0.3, eHigh * 0.04);
    if (st.excite + mixAmt <= maxExciteMix) {
      const layer = exciterLayer(planes, sr, 4);
      for (let c = 0; c < planes.length; c++) for (let i = 0; i < planes[c].length; i++) planes[c][i] += layer[c][i] * mixAmt * 8;
      st.excite += mixAmt;
    }
  } else if (eHigh < -1.5) {
    const dHigh = Math.max(-3, eHigh * 0.6);
    f.push(highShelf(5000, dHigh, sr)); st.eqHigh += dHigh;
    st.excite = Math.max(0, st.excite - 0.1);
  }
  for (const d of planes) { let o = d; for (const bq of f) o = run(bq, o); if (o !== d) d.set(o); }
  return { changed: f.length > 0, state: st };
}

module.exports.correctFromProfile = correctFromProfile;
