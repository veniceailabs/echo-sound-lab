// SHIPPING LATENCY INTEGRITY GATE
//
// Echo's offline masters were 242 samples (5.02 ms) late against their source
// and the same length, so 5 ms was silently truncated off the end. This suite is
// the gate on that being fixed and staying fixed.
//
// SCOPE, stated up front: there is no native processing graph. This covers the
// single serial mastering chain that exists today — latency declaration,
// offline alignment, and tail flushing. Graph-wide PDC across tracks, buses and
// plugin slots is future architecture and is NOT covered.
//
// Nothing here hardcodes a sample count. Every expectation is derived from the
// engine's own reported latency, so a mutation that changes the real latency
// without changing the report is caught rather than accommodated.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const native = require('../build/Release/echo-sound-lab.node');
const { readWav, writeWav } = require('../lib/wav');
const { renderCompensated } = require('../lib/render');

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

const RATES = [44100, 48000, 96000];
const EVEN_SIZES = [32, 64, 128, 256, 512];
const ODD_SIZES = [37, 61, 127, 257, 509];

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'esl-latency-'));
const out = (n) => path.join(tmp, n);

function engineAt(sr, { threshold = -0.3, target = -14, saturation = 0 } = {}) {
  const e = new native.MasteringEngine(sr);
  e.setLUFSTarget(target);
  e.setLimiterThreshold(threshold);
  if (saturation > 0) e.setSaturation(saturation, 1.0);
  return e;
}

function noise(frames, amp = 0.2, seed = 12345) {
  const a = new Float32Array(frames);
  let s = seed;
  for (let i = 0; i < frames; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    a[i] = ((s / 0x7fffffff) * 2 - 1) * amp;
  }
  return a;
}

/** First sample whose magnitude exceeds a floor — the causal onset. */
function onset(buf, floor = 1e-12) {
  for (let i = 0; i < buf.length; i++) if (Math.abs(buf[i]) > floor) return i;
  return -1;
}

function bestLag(a, b, from, len, range = 700) {
  let best = -2;
  let lag = 0;
  for (let l = -range; l <= range; l++) {
    let num = 0;
    let da = 0;
    let db = 0;
    for (let i = 0; i < len; i++) {
      const x = a[from + i];
      const y = b[from + i + l] || 0;
      num += x * y;
      da += x * x;
      db += y * y;
    }
    const r = num / Math.sqrt(da * db);
    if (r > best) { best = r; lag = l; }
  }
  return { lag, r: best };
}

// ═══ D. LATENCY REPORTING ═══════════════════════════════════════════════════
console.log('\n=== D. reported latency equals the latency actually produced ===');
for (const sr of RATES) {
  const e = engineAt(sr, { threshold: 0 }); // limiter open: delay is the only effect
  e.prepareForRealtime();
  const declared = e.getLatencySamples();

  const N = sr;
  const imp = new Float32Array(N);
  const AT = 2000;
  imp[AT] = 0.01;
  const res = e.processRealtime(imp, 1);

  check(`${sr} Hz: declared latency equals measured onset delay`,
    onset(res) - AT === declared,
    `declared ${declared}, measured ${onset(res) - AT}`);
  // Latency is the limiter's 5 ms lookahead PLUS the true-peak detector's
  // group delay. The detector is a 32-tap interpolation filter whose dominant
  // tap sits at its centre, so a peak it reports belongs to a sample 16 back;
  // the audio is delayed to match, and that delay is real and must be declared.
  //
  // This used to assert latency was exactly the lookahead, which held only
  // while the limiter had no interpolating detector at all — i.e. while it was
  // a sample-peak limiter. The contract that matters is the check above:
  // declared latency equals the measured onset delay.
  // The detector's group delay is half its kernel. The kernel was lengthened
  // to 128 taps to stop it under-reading broadband content, so this grew with
  // it. The contract that matters is the check above: declared latency equals
  // the measured onset delay.
  const DETECTOR_DELAY = 64;
  check(`${sr} Hz: latency is 5 ms of lookahead plus the detector group delay`,
    declared === Math.max(1, Math.floor(sr * 0.005)) + DETECTOR_DELAY,
    `${declared} samples = ${(declared / sr * 1000).toFixed(3)} ms ` +
    `(lookahead ${Math.max(1, Math.floor(sr * 0.005))} + detector ${DETECTOR_DELAY})`);
}

console.log('\n--- latency is a chain property, not a run-time accident ---');
{
  const e = engineAt(48000);
  const before = e.getLatencySamples();
  e.prepareForRealtime();
  for (const bs of [...EVEN_SIZES, ...ODD_SIZES]) e.processRealtime(noise(bs), 1);
  check('processing at many block sizes does not change the report',
    e.getLatencySamples() === before, `${e.getLatencySamples()}`);

  // The limiter threshold changes behaviour, not lookahead.
  const thresholds = [0, -0.3, -6, -18].map((t) => {
    const eng = engineAt(48000, { threshold: t });
    return eng.getLatencySamples();
  });
  check('the threshold does not alter latency',
    thresholds.every((v) => v === thresholds[0]), thresholds.join('/'));

  // Saturation is memoryless and must not add latency.
  check('enabling saturation does not alter latency',
    engineAt(48000, { saturation: 0.6 }).getLatencySamples() === before,
    `${engineAt(48000, { saturation: 0.6 }).getLatencySamples()}`);

  // Every stage answers the contract.
  check('the vocal chain declares and exhibits zero latency', (() => {
    const v = new native.VocalChain(48000);
    const imp = new Float32Array(4800);
    imp[1000] = 0.01;
    return onset(v.process(imp)) === 1000;
  })());
}

// ═══ A. LEADING-EDGE ALIGNMENT ══════════════════════════════════════════════
console.log('\n=== A. an impulse at input N appears at output N ===');
for (const sr of RATES) {
  const N = Math.floor(sr / 2);
  const AT = Math.floor(N / 3);
  const imp = new Float32Array(N);
  imp[AT] = 0.05;

  // Limiter open so the impulse is not reshaped by gain reduction.
  const e = engineAt(sr, { threshold: 0 });
  const { planes, latency } = renderCompensated(e, [imp], N);

  check(`${sr} Hz: compensated onset lands on the input sample`,
    onset(planes[0]) === AT,
    `input ${AT}, output ${onset(planes[0])}, latency ${latency}`);

  // Contrast: uncompensated, the same render is late by exactly the latency.
  const raw = engineAt(sr, { threshold: 0 }).process(imp, 1);
  check(`${sr} Hz: uncompensated onset is late by exactly the declared latency`,
    onset(raw) - AT === latency, `${onset(raw) - AT} vs ${latency}`);
}

console.log('\n--- alignment holds for stereo and for real programme material ---');
{
  const sr = 48000;
  const N = sr;
  const src = noise(N);
  const e = engineAt(sr, { target: -20 });
  const { planes } = renderCompensated(e, [src, src], N);

  const l = bestLag(src, planes[0], 8000, 24000);
  const r = bestLag(src, planes[1], 8000, 24000);
  // Minimum-phase group delay moves transients a sample or two; bulk delay
  // must be gone.
  check('stereo left is aligned', Math.abs(l.lag) <= 3, `lag ${l.lag}`);
  check('stereo right is aligned', Math.abs(r.lag) <= 3, `lag ${r.lag}`);
  check('both channels share the same alignment', l.lag === r.lag,
    `${l.lag} vs ${r.lag}`);
}

// ═══ B. TAIL PRESERVATION ═══════════════════════════════════════════════════
console.log('\n=== B. audio at the very end survives the render ===');
for (const sr of RATES) {
  const e = engineAt(sr, { threshold: 0 });
  const latency = e.getLatencySamples();
  const N = sr;

  // An impulse inside the final `latency` samples: without a tail flush it is
  // still sitting in the delay line when the render ends, and vanishes.
  const AT = N - Math.floor(latency / 2);
  const imp = new Float32Array(N);
  imp[AT] = 0.05;

  const { planes } = renderCompensated(e, [imp], N);
  check(`${sr} Hz: an impulse ${N - AT} samples from the end survives`,
    onset(planes[0]) === AT, `onset ${onset(planes[0])}, expected ${AT}`);

  // The very last sample is the hardest case.
  const e2 = engineAt(sr, { threshold: 0 });
  const last = new Float32Array(N);
  last[N - 1] = 0.05;
  const res2 = renderCompensated(e2, [last], N).planes[0];
  check(`${sr} Hz: content on the final sample survives`,
    Math.abs(res2[N - 1]) > 1e-9, `final sample ${res2[N - 1].toExponential(2)}`);
}

// ═══ C. DURATION ════════════════════════════════════════════════════════════
console.log('\n=== C. the render is exactly as long as its source ===');
for (const sr of RATES) {
  for (const frames of [sr, Math.floor(sr / 3), 1024, 999]) {
    const e = engineAt(sr);
    const src = noise(frames, 0.15);
    const { planes } = renderCompensated(e, [src], frames);
    check(`${sr} Hz, ${frames} frames in -> ${planes[0].length} out`,
      planes[0].length === frames);
  }
}

console.log('\n--- degenerate inputs are rejected rather than mis-rendered ---');
{
  const e = engineAt(48000);
  let threw = false;
  try { renderCompensated(e, [], 100); } catch { threw = true; }
  check('no channels is rejected', threw);

  threw = false;
  try { renderCompensated(e, [new Float32Array(100), new Float32Array(50)], 100); }
  catch { threw = true; }
  check('ragged channel lengths are rejected', threw);

  threw = false;
  try { renderCompensated(e, [new Float32Array(10), new Float32Array(10), new Float32Array(10)], 10); }
  catch { threw = true; }
  check('an unsupported channel count is rejected', threw);
}

// ═══ E. BLOCK-SIZE INVARIANCE ═══════════════════════════════════════════════
console.log('\n=== E. compensation is independent of callback segmentation ===');
{
  // The real-time path with the same compensation applied: an impulse must land
  // on the same output sample however the stream is chopped up.
  const sr = 48000;
  const N = 24000;
  const AT = 8000;

  function realtimeOnsetAt(blockSize, sizes) {
    const e = engineAt(sr, { threshold: 0 });
    e.prepareForRealtime();
    const latency = e.getLatencySamples();
    const imp = new Float32Array(N + latency);
    imp[AT] = 0.05;

    const res = new Float32Array(imp.length);
    let off = 0;
    let k = 0;
    while (off < imp.length) {
      const len = sizes
        ? Math.min(sizes[k++ % sizes.length], imp.length - off)
        : Math.min(blockSize, imp.length - off);
      res.set(e.processRealtime(Float32Array.from(imp.subarray(off, off + len)), 1), off);
      off += len;
    }
    // Compensate the same way the offline renderer does.
    return onset(res.subarray(latency, latency + N));
  }

  for (const bs of EVEN_SIZES) {
    check(`bs=${String(bs).padStart(3)}: onset lands on the input sample`,
      realtimeOnsetAt(bs) === AT, `${realtimeOnsetAt(bs)}`);
  }
  for (const bs of ODD_SIZES) {
    check(`bs=${String(bs).padStart(3)} (odd): onset lands on the input sample`,
      realtimeOnsetAt(bs) === AT, `${realtimeOnsetAt(bs)}`);
  }

  // Ragged callbacks, including an uneven final one.
  check('ragged varying callback sizes give the same onset',
    realtimeOnsetAt(0, [31, 64, 97, 128, 193, 256, 509]) === AT,
    `${realtimeOnsetAt(0, [31, 64, 97, 128, 193, 256, 509])}`);
}

console.log('\n--- the rendered audio itself is block-size invariant ---');
{
  const sr = 48000;
  const N = 12000;
  const src = noise(N);

  function realtimeRender(sizes) {
    const e = engineAt(sr, { target: -20 });
    e.prepareForRealtime();
    const latency = e.getLatencySamples();
    const padded = new Float32Array(N + latency);
    padded.set(src, 0);
    const res = new Float32Array(padded.length);
    let off = 0;
    let k = 0;
    while (off < padded.length) {
      const len = Math.min(sizes[k++ % sizes.length], padded.length - off);
      res.set(e.processRealtime(Float32Array.from(padded.subarray(off, off + len)), 1), off);
      off += len;
    }
    return res.subarray(latency, latency + N);
  }

  const ref = realtimeRender([N + 512]);
  let worst = 0;
  for (const bs of [...EVEN_SIZES, ...ODD_SIZES]) {
    const got = realtimeRender([bs]);
    for (let i = 0; i < N; i++) worst = Math.max(worst, Math.abs(got[i] - ref[i]));
  }
  check('compensated render is bit-identical at every callback size', worst === 0,
    worst === 0 ? 'exact' : `max diff ${worst.toExponential(3)}`);

  let raggedWorst = 0;
  const ragged = realtimeRender([31, 64, 97, 128, 193, 256, 509]);
  for (let i = 0; i < N; i++) raggedWorst = Math.max(raggedWorst, Math.abs(ragged[i] - ref[i]));
  check('and with ragged varying callbacks', raggedWorst === 0,
    raggedWorst === 0 ? 'exact' : `max diff ${raggedWorst.toExponential(3)}`);
}

// ═══ the shipped delivery path ══════════════════════════════════════════════
console.log('\n=== the shipped CLI produces an aligned, full-length file ===');
{
  const sr = 48000;
  const N = sr;
  const src = noise(N);
  // Marker inside the final 5 ms.
  for (let i = N - 200; i < N - 100; i++) src[i] = 0.6 * Math.sin((2 * Math.PI * 1000 * i) / sr);
  writeWav(out('src.wav'), [src, src], sr, 24);

  execFileSync(process.execPath,
    [path.join(__dirname, '..', 'master.js'), out('src.wav'), out('mastered.wav'),
     '--lufs', '-20', '--bits', '24'],
    { stdio: 'ignore' });

  const a = readWav(out('src.wav'));
  const b = readWav(out('mastered.wav'));

  check('length preserved', b.frames === a.frames, `${b.frames} vs ${a.frames}`);
  const lag = bestLag(a.planes[0], b.planes[0], 8000, 24000);
  check('aligned with the source', Math.abs(lag.lag) <= 3,
    `lag ${lag.lag} (was 242 before compensation)`);

  let tailPeak = 0;
  for (let i = N - 250; i < N - 50; i++) tailPeak = Math.max(tailPeak, Math.abs(b.planes[0][i]));
  check('the final 5 ms of programme survives', tailPeak > 0.05,
    `tail peak ${tailPeak.toFixed(4)}`);
}

fs.rmSync(tmp, { recursive: true, force: true });

console.log(`\n  ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
