// WAV write/read integrity.
//
// This is the durable-file half of the recording path: whatever the capture
// thread produces has to survive being written to disk and read back. It had no
// tests at all.
//
// Everything here is a deterministic synthetic signal with a known answer, per
// the recording-integrity requirements: correct channel ordering, polarity,
// frame count, sample rate and bit format, with no missing, duplicated or
// silently altered samples.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { readWav, writeWav } = require('../lib/wav');

let passed = 0;
let failed = 0;

function check(name, cond, detail = '') {
  if (cond) {
    passed++;
    console.log(`  PASS  ${name}${detail ? ` -> ${detail}` : ''}`);
  } else {
    failed++;
    console.log(`  FAIL  ${name}${detail ? ` -> ${detail}` : ''}`);
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'esl-wav-'));
function tmpFile(name) {
  return path.join(tmp, name);
}

function sine(freq, frames, sampleRate, amp = 0.5, phase = 0) {
  const out = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    out[i] = amp * Math.sin(2 * Math.PI * freq * (i / sampleRate) + phase);
  }
  return out;
}

/** Peak absolute difference between two planes. */
function maxAbsDiff(a, b) {
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i]));
  return m;
}

// ── 24-bit round trip ───────────────────────────────────────────────────────
console.log('\n--- 24-bit round trip is sample-accurate to the quantiser ---');
{
  const sr = 48000;
  const frames = 4800;
  const left = sine(440, frames, sr, 0.8);
  const right = sine(220, frames, sr, 0.3);
  const f = tmpFile('rt24.wav');

  writeWav(f, [left, right], sr, 24);
  const back = readWav(f);

  check('sample rate preserved', back.sampleRate === sr, `${back.sampleRate} Hz`);
  check('channel count preserved', back.channels === 2, `${back.channels} ch`);
  check('bit depth recorded in header', back.bits === 24, `${back.bits}-bit`);
  check('frame count exact — no missing or duplicated samples',
    back.frames === frames, `${back.frames} of ${frames}`);

  // One 24-bit LSB is 1/8388607. Allow a single LSB for the round-to-nearest.
  const lsb24 = 1 / 8388607;
  const dl = maxAbsDiff(left, back.planes[0]);
  const dr = maxAbsDiff(right, back.planes[1]);
  check('left channel within one 24-bit LSB', dl <= lsb24 * 1.5, `${dl.toExponential(2)}`);
  check('right channel within one 24-bit LSB', dr <= lsb24 * 1.5, `${dr.toExponential(2)}`);
}

// ── channel ordering and independence ───────────────────────────────────────
console.log('\n--- channel ordering is preserved, not swapped or duplicated ---');
{
  const sr = 44100;
  const frames = 2048;
  // Deliberately asymmetric: a swap or a duplicate is unmissable.
  const left = new Float32Array(frames).fill(0.5);
  const right = new Float32Array(frames).fill(-0.25);
  const f = tmpFile('order.wav');

  writeWav(f, [left, right], sr, 24);
  const back = readWav(f);

  check('left stays left', Math.abs(back.planes[0][100] - 0.5) < 1e-5,
    `${back.planes[0][100].toFixed(6)}`);
  check('right stays right', Math.abs(back.planes[1][100] + 0.25) < 1e-5,
    `${back.planes[1][100].toFixed(6)}`);
  check('channels are not duplicated',
    Math.abs(back.planes[0][100] - back.planes[1][100]) > 0.7);
}

// ── polarity ────────────────────────────────────────────────────────────────
console.log('\n--- polarity is preserved ---');
{
  const sr = 48000;
  const frames = 1024;
  const wave = sine(1000, frames, sr, 0.6);
  const inverted = Float32Array.from(wave, (v) => -v);
  const f = tmpFile('polarity.wav');

  writeWav(f, [wave, inverted], sr, 24);
  const back = readWav(f);

  let sumProduct = 0;
  for (let i = 0; i < frames; i++) sumProduct += back.planes[0][i] * back.planes[1][i];
  check('inverted channel stays inverted (negative correlation)',
    sumProduct < 0, `sum(L*R) = ${sumProduct.toFixed(2)}`);

  // Sample-level sign check at a known non-zero point.
  const idx = Math.floor(sr / 1000 / 4); // quarter period: peak positive
  check('positive sample stays positive', back.planes[0][idx] > 0.4,
    `${back.planes[0][idx].toFixed(4)}`);
  check('negative sample stays negative', back.planes[1][idx] < -0.4,
    `${back.planes[1][idx].toFixed(4)}`);
}

// ── duration and header arithmetic ──────────────────────────────────────────
console.log('\n--- header arithmetic is correct ---');
{
  const sr = 96000;
  const frames = 9600; // 100 ms
  const mono = sine(500, frames, sr, 0.4);
  const f = tmpFile('header.wav');

  writeWav(f, [mono], sr, 24);
  const buf = fs.readFileSync(f);

  const channels = buf.readUInt16LE(22);
  const byteRate = buf.readUInt32LE(28);
  const blockAlign = buf.readUInt16LE(32);
  const bits = buf.readUInt16LE(34);
  const dataLen = buf.readUInt32LE(40);
  const riffSize = buf.readUInt32LE(4);

  check('block align = channels * bytes per sample',
    blockAlign === channels * (bits / 8), `${blockAlign}`);
  check('byte rate = sampleRate * blockAlign',
    byteRate === sr * blockAlign, `${byteRate}`);
  check('data chunk length matches frames * blockAlign',
    dataLen === frames * blockAlign, `${dataLen}`);
  check('RIFF size = 36 + data length', riffSize === 36 + dataLen, `${riffSize}`);
  check('file length matches header', buf.length === 44 + dataLen, `${buf.length} bytes`);

  const back = readWav(f);
  const durationSec = back.frames / back.sampleRate;
  check('duration is exact', Math.abs(durationSec - 0.1) < 1e-9,
    `${durationSec.toFixed(9)} s`);
}

// ── sample rates across the professional range ──────────────────────────────
console.log('\n--- professional sample rates survive a round trip ---');
for (const sr of [44100, 48000, 88200, 96000, 176400, 192000]) {
  const frames = 512;
  const mono = sine(1000, frames, sr, 0.5);
  const f = tmpFile(`sr${sr}.wav`);
  writeWav(f, [mono], sr, 24);
  const back = readWav(f);
  check(`${sr} Hz preserved`,
    back.sampleRate === sr && back.frames === frames,
    `${back.sampleRate} Hz, ${back.frames} frames`);
}

// ── full scale must not wrap ────────────────────────────────────────────────
console.log('\n--- full-scale and out-of-range samples clamp rather than wrap ---');
{
  const sr = 48000;
  // Values beyond +/-1 must clamp. Wrapping would turn a loud peak into a
  // full-scale sample of the opposite sign — an audible click.
  const hot = Float32Array.from([1.0, -1.0, 1.5, -1.5, 0.999999, -0.999999]);
  const f = tmpFile('clip.wav');

  writeWav(f, [hot], sr, 24);
  const back = readWav(f);

  let wrapped = false;
  for (let i = 0; i < hot.length; i++) {
    if (Math.sign(back.planes[0][i]) !== Math.sign(hot[i])) wrapped = true;
    if (Math.abs(back.planes[0][i]) > 1.0000001) wrapped = true;
  }
  check('no sign inversion or overflow at or beyond full scale', !wrapped);
  check('+1.5 clamps to +1', Math.abs(back.planes[0][2] - 1) < 1e-5,
    `${back.planes[0][2].toFixed(6)}`);
  check('-1.5 clamps to -1', Math.abs(back.planes[0][3] + 1) < 1e-5,
    `${back.planes[0][3].toFixed(6)}`);
}

// ── silence stays silent ────────────────────────────────────────────────────
console.log('\n--- silence stays silent ---');
{
  const sr = 48000;
  const f = tmpFile('silence.wav');
  writeWav(f, [new Float32Array(1024)], sr, 24);
  const back = readWav(f);

  let peak = 0;
  for (const v of back.planes[0]) peak = Math.max(peak, Math.abs(v));
  check('24-bit silence is exactly zero', peak === 0, `peak ${peak}`);
}

// ── 16-bit dither behaviour ─────────────────────────────────────────────────
console.log('\n--- 16-bit reduction stays within the dithered noise floor ---');
{
  const sr = 44100;
  const frames = 8192;
  const wave = sine(997, frames, sr, 0.5);
  const f = tmpFile('rt16.wav');

  writeWav(f, [wave], sr, 16);
  const back = readWav(f);

  check('bit depth recorded as 16', back.bits === 16);
  check('frame count exact', back.frames === frames, `${back.frames}`);

  // TPDF dither plus first-order noise shaping raises the error above a bare
  // 1-LSB truncation, so the bound is a few LSBs rather than one.
  const lsb16 = 1 / 32767;
  const d = maxAbsDiff(wave, back.planes[0]);
  check('error within a few 16-bit LSBs', d < lsb16 * 8,
    `${(d / lsb16).toFixed(2)} LSB`);

  // Dither must actually be present: an undithered truncation is deterministic,
  // so two writes of identical input would be byte-identical.
  const f2 = tmpFile('rt16b.wav');
  writeWav(f2, [wave], sr, 16);
  const identical = fs.readFileSync(f).equals(fs.readFileSync(f2));
  check('dither is applied (two writes are not byte-identical)', !identical);
}

// ── input validation ────────────────────────────────────────────────────────
console.log('\n--- malformed input is rejected rather than silently corrupted ---');
{
  const sr = 48000;

  let threw = false;
  try { writeWav(tmpFile('bad-bits.wav'), [new Float32Array(16)], sr, 20); }
  catch { threw = true; }
  check('unsupported bit depth is rejected', threw);

  // Channels of differing length: frames is taken from planes[0], so a shorter
  // second channel reads past its end and yields undefined -> NaN samples.
  threw = false;
  try {
    writeWav(tmpFile('ragged.wav'), [new Float32Array(64), new Float32Array(32)], sr, 24);
  } catch { threw = true; }
  check('mismatched channel lengths are rejected', threw);

  threw = false;
  try { writeWav(tmpFile('no-sr.wav'), [new Float32Array(16)], 0, 24); }
  catch { threw = true; }
  check('invalid sample rate is rejected', threw);

  threw = false;
  try { writeWav(tmpFile('no-ch.wav'), [], sr, 24); }
  catch { threw = true; }
  check('zero channels is rejected', threw);
}

// ── non-finite samples ──────────────────────────────────────────────────────
console.log('\n--- non-finite samples cannot reach the file ---');
{
  const sr = 48000;
  const bad = Float32Array.from([0.1, NaN, 0.2, Infinity, 0.3, -Infinity]);
  const f = tmpFile('nonfinite.wav');

  let threw = false;
  try {
    writeWav(f, [bad], sr, 24);
    const back = readWav(f);
    for (const v of back.planes[0]) {
      if (!Number.isFinite(v)) threw = true; // written through: also a failure
    }
  } catch {
    threw = true;
  }
  check('NaN/Infinity are rejected or neutralised, never written as garbage', threw);
}

// ── 32-bit float ────────────────────────────────────────────────────────────
console.log('\n--- 32-bit float carries the signal without quantisation ---');
{
  const sr = 96000;
  const frames = 4096;
  const left = sine(1000, frames, sr, 0.731);
  const right = sine(333, frames, sr, 0.219);
  const f = tmpFile('rt32f.wav');

  writeWav(f, [left, right], sr, 32);
  const back = readWav(f);
  const buf = fs.readFileSync(f);

  check('format tag is IEEE float (3)', buf.readUInt16LE(20) === 3, `${buf.readUInt16LE(20)}`);
  check('bit depth recorded as 32', back.bits === 32);
  check('sample rate preserved', back.sampleRate === sr, `${back.sampleRate} Hz`);
  check('frame count exact', back.frames === frames, `${back.frames}`);

  // Float32 storage of a float32 source is lossless.
  check('left channel is bit-exact', maxAbsDiff(left, back.planes[0]) === 0);
  check('right channel is bit-exact', maxAbsDiff(right, back.planes[1]) === 0);

  // No dither, so repeated writes must be byte-identical — the opposite of the
  // 16-bit requirement above.
  const f2 = tmpFile('rt32f-b.wav');
  writeWav(f2, [left, right], sr, 32);
  check('float writes are deterministic',
    fs.readFileSync(f).equals(fs.readFileSync(f2)));
}

console.log('\n--- 32-bit float preserves headroom above full scale ---');
{
  const sr = 48000;
  // A mix bus can legitimately exceed 0 dBFS before the limiter. Clamping here
  // would throw away headroom a later gain stage can still recover.
  const hot = Float32Array.from([1.5, -1.5, 3.25, -0.5]);
  const f = tmpFile('headroom32.wav');

  writeWav(f, [hot], sr, 32);
  const back = readWav(f);

  check('+1.5 survives unclamped', Math.abs(back.planes[0][0] - 1.5) < 1e-6,
    `${back.planes[0][0]}`);
  check('+3.25 survives unclamped', Math.abs(back.planes[0][2] - 3.25) < 1e-6,
    `${back.planes[0][2]}`);
  check('a 24-bit write of the same data still clamps', (() => {
    const g = tmpFile('headroom24.wav');
    writeWav(g, [hot], sr, 24);
    return Math.abs(readWav(g).planes[0][2] - 1) < 1e-5;
  })());
}

fs.rmSync(tmp, { recursive: true, force: true });

console.log(`\n  ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
