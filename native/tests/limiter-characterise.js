#!/usr/bin/env node
// Characterisation harness for TruePeakLimiter.
//
// Not a pass/fail suite. It builds adversarial signals, runs them through the
// limiter, and reports for each one:
//
//   input sample peak | input true peak | output sample peak |
//   output true peak (independent) | overshoot against the ceiling
//
// The independent figure comes from ffmpeg's ebur128 on a written file, which
// is the same authority the delivery contract uses. Echo's own numbers are
// never the judge here.
//
//   node native/tests/limiter-characterise.js [--ceiling -1.0]

const fs = require('fs');
const os = require('os');
const path = require('path');

const { TruePeakLimiter } = require(path.join(__dirname, '..', 'build', 'Release', 'echo-sound-lab.node'));
const { writeWav } = require(path.join(__dirname, '..', 'lib', 'wav.js'));
const measure = require(path.join(__dirname, '..', '..', 'gauntlet', 'lib', 'measure.js'));

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 && process.argv[i + 1] ? parseFloat(process.argv[i + 1]) : d;
};
const CEILING = arg('ceiling', -1.0);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'limchar-'));

const db = (x) => (x > 0 ? 20 * Math.log10(x) : -Infinity);

/**
 * Run a signal through the limiter the way a delivery actually renders it.
 *
 * The limiter's delay line starts empty, so its first `latency` output samples
 * are priming zeros. Those are never delivered — renderCompensated feeds
 * `latency` samples of silence past the end and discards `latency` from the
 * front, which is what every delivery path does. Measuring the raw output
 * instead would measure a step from silence into the programme that exists
 * nowhere but inside the limiter, and the contract is about the delivered file.
 */
function compensated(lim, input) {
  const latency = lim.getLatencySamples();
  const padded = new Float32Array(input.length + latency);
  padded.set(input, 0);
  const out = lim.process(padded);
  return out.subarray(latency, latency + input.length);
}
const samplePeak = (p) => { let m = 0; for (const v of p) m = Math.max(m, Math.abs(v)); return m; };

/** Independent true peak of the actual written file. */
function independentTruePeak(planes, sr, bits) {
  const f = path.join(tmp, `probe_${Math.random().toString(36).slice(2)}.wav`);
  writeWav(f, planes, sr, bits);
  const l = measure.loudness(f);
  fs.rmSync(f, { force: true });
  return l.available && typeof l.truePeakDbfs === 'number' ? l.truePeakDbfs : null;
}

// ── adversarial fixtures ────────────────────────────────────────────────────

function sine(n, freq, sr, amp, phase = 0) {
  const o = new Float32Array(n);
  for (let i = 0; i < n; i++) o[i] = amp * Math.sin(2 * Math.PI * freq * i / sr + phase);
  return o;
}

/**
 * The classic inter-sample peak: fs/4 at 45 degrees. Every sample lands at
 * +/-0.707*amp, so sample peak reads 3 dB LOW while the reconstructed waveform
 * reaches amp. A sample-peak detector sees nothing to limit.
 */
function interSample(n, sr, amp) {
  return sine(n, sr / 4, sr, amp, Math.PI / 4);
}

/** Alternating +/- at Nyquist: maximum inter-sample energy. */
function alternating(n, amp) {
  const o = new Float32Array(n);
  for (let i = 0; i < n; i++) o[i] = (i % 2 === 0 ? amp : -amp);
  return o;
}

function impulse(n, at, amp) {
  const o = new Float32Array(n);
  o[at] = amp;
  return o;
}

function consecutivePeaks(n, sr, amp) {
  const o = new Float32Array(n);
  for (let i = 0; i < n; i++) o[i] = 0.05 * Math.sin(2 * Math.PI * 220 * i / sr);
  for (let k = 0; k < 6; k++) {
    const at = 2000 + k * 64;
    for (let j = 0; j < 8; j++) o[at + j] = amp * (j % 2 === 0 ? 1 : -1);
  }
  return o;
}

function endOfFilePeak(n, sr, amp) {
  const o = sine(n, 440, sr, 0.1);
  for (let i = n - 12; i < n; i++) o[i] = amp * (i % 2 === 0 ? 1 : -1);
  return o;
}

function benign(n, sr) {
  // Well below any sane ceiling: must come out untouched.
  const o = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    o[i] = 0.1 * Math.sin(2 * Math.PI * 220 * i / sr) + 0.05 * Math.sin(2 * Math.PI * 1300 * i / sr);
  }
  return o;
}

function sustained(n, sr, amp) {
  const o = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    o[i] = amp * (Math.sin(2 * Math.PI * 110 * i / sr) + 0.5 * Math.sin(2 * Math.PI * 330 * i / sr)) / 1.5;
  }
  return o;
}

const RATES = [44100, 48000];
const rows = [];

for (const sr of RATES) {
  const N = sr; // one second
  const fixtures = [
    ['sine 997 Hz @ -0.1 dB', sine(N, 997, sr, 0.988)],
    ['sine 1 kHz full scale', sine(N, 1000, sr, 1.0)],
    ['inter-sample fs/4 @45deg', interSample(N, sr, 0.99)],
    ['near-Nyquist sine', sine(N, sr * 0.49, sr, 0.95)],
    ['alternating +/- (Nyquist)', alternating(N, 0.95)],
    ['isolated impulse', impulse(N, 5000, 0.99)],
    ['consecutive large peaks', consecutivePeaks(N, sr, 0.98)],
    ['end-of-file peak', endOfFilePeak(N, sr, 0.97)],
    ['sustained limiting', sustained(N, sr, 0.95)],
    ['benign, below threshold', benign(N, sr)],
  ];

  for (const [name, input] of fixtures) {
    const lim = new TruePeakLimiter(sr, 5.0);
    lim.setParameters(CEILING, 0.5, 100);
    const out = compensated(lim, input);

    const inSp = db(samplePeak(input));
    const inTp = independentTruePeak([input], sr, 24);
    const detected = lim.detectTruePeak(input);
    const outSp = db(samplePeak(out));
    const outTp24 = independentTruePeak([out], sr, 24);
    const outTp16 = independentTruePeak([out], sr, 16);

    rows.push({
      sr, name,
      inSp, inTp, detected, outSp, outTp24, outTp16,
      overshoot24: outTp24 === null ? null : outTp24 - CEILING,
      overshoot16: outTp16 === null ? null : outTp16 - CEILING,
    });
  }
}

// ── block-boundary behaviour ────────────────────────────────────────────────

const sr = 48000;
const straddle = (() => {
  const o = new Float32Array(sr);
  for (let i = 0; i < sr; i++) o[i] = 0.05 * Math.sin(2 * Math.PI * 300 * i / sr);
  // A burst placed exactly across a 512-sample boundary.
  for (let j = 0; j < 16; j++) o[512 - 8 + j] = 0.98 * (j % 2 === 0 ? 1 : -1);
  return o;
})();

const blockRows = [];
for (const block of [0, 32, 64, 512, 4096]) {
  const lim = new TruePeakLimiter(sr, 5.0);
  lim.setParameters(CEILING, 0.5, 100);
  const latency = lim.getLatencySamples();
  const padded = new Float32Array(straddle.length + latency);
  padded.set(straddle, 0);
  const raw = block === 0 ? lim.process(padded) : lim.process(padded, block);
  const out = raw.subarray(latency, latency + straddle.length);
  blockRows.push({
    block: block === 0 ? 'whole' : String(block),
    outSp: db(samplePeak(out)),
    outTp: independentTruePeak([out], sr, 24),
  });
}

// ── stereo linking ──────────────────────────────────────────────────────────

const stereoRows = [];
{
  const L = new Float32Array(sr);
  const R = new Float32Array(sr);
  for (let i = 0; i < sr; i++) {
    L[i] = 0.2 * Math.sin(2 * Math.PI * 300 * i / sr);
    R[i] = 0.2 * Math.sin(2 * Math.PI * 300 * i / sr);
  }
  // Peaks at different times in different channels.
  for (let j = 0; j < 10; j++) L[10000 + j] = 0.99 * (j % 2 ? -1 : 1);
  for (let j = 0; j < 10; j++) R[20000 + j] = 0.99 * (j % 2 ? -1 : 1);

  const lim = new TruePeakLimiter(sr, 5.0);
  lim.setParameters(CEILING, 0.5, 100);
  const lat = lim.getLatencySamples();
  const pL = new Float32Array(L.length + lat); pL.set(L, 0);
  const pR = new Float32Array(R.length + lat); pR.set(R, 0);
  const [rawL, rawR] = lim.processStereo(pL, pR);
  const oL = rawL.subarray(lat, lat + L.length);
  const oR = rawR.subarray(lat, lat + R.length);
  stereoRows.push({
    outSpL: db(samplePeak(oL)), outSpR: db(samplePeak(oR)),
    outTp: independentTruePeak([oL, oR], sr, 24),
  });
}

// ── output ──────────────────────────────────────────────────────────────────

const f = (v, d = 2) => (v === null || v === undefined ? '   n/a' : (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(d).padStart(6) : String(v).padStart(6)));

console.log(`\nTruePeakLimiter characterisation — ceiling ${CEILING} dB`);
console.log('  independent figures are ffmpeg ebur128 on the written file\n');
console.log('   sr    fixture                      inSP   inTP  detect  outSP  outTP24 outTP16  over24');
console.log('  ' + '-'.repeat(96));
for (const r of rows) {
  const flag = r.overshoot24 !== null && r.overshoot24 > 0.05 ? '  <== OVER' : '';
  console.log(`  ${String(r.sr).padStart(5)}  ${r.name.padEnd(26)} ${f(r.inSp)} ${f(r.inTp)} ${f(r.detected)} ${f(r.outSp)} ${f(r.outTp24)}  ${f(r.outTp16)} ${f(r.overshoot24)}${flag}`);
}

console.log('\n  block-boundary invariance (peak straddling sample 512)');
for (const b of blockRows) {
  console.log(`    block ${b.block.padEnd(6)} outSP ${f(b.outSp)}  outTP ${f(b.outTp)}`);
}

console.log('\n  stereo, peaks at different times per channel');
for (const s of stereoRows) {
  console.log(`    outSP L ${f(s.outSpL)}  R ${f(s.outSpR)}   outTP ${f(s.outTp)}`);
}

const over = rows.filter((r) => r.overshoot24 !== null && r.overshoot24 > 0.05);
console.log(`\n  ${over.length} of ${rows.length} fixtures exceed the ceiling on the independently measured 24-bit render`);
if (over.length) {
  const worst = over.reduce((a, b) => (b.overshoot24 > a.overshoot24 ? b : a));
  console.log(`  worst: "${worst.name}" at ${worst.sr} Hz, ${worst.overshoot24.toFixed(2)} dB over\n`);
} else {
  console.log('');
}

fs.rmSync(tmp, { recursive: true, force: true });
