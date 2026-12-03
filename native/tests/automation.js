// Master gain automation across callback boundaries.
//
// A fader move must sound the same whatever the audio driver's buffer size. The
// engine positions every ramp on an absolute sample clock, so the gain applied
// to sample N is a pure function of N — where a callback boundary happens to
// fall cannot change it.
//
// This is the gate for automation. PDC work does not begin until it passes.
//
// Measurement note: the chain ends in a true-peak limiter with lookahead, so
// reading a gain curve straight off the output is contaminated by that delay and
// by the dynamics stages. Two techniques are used instead:
//   * block-size comparisons, which need no compensation because both sides go
//     through the identical chain;
//   * a -40 dBFS probe tone, far below any threshold, compared against an
//     otherwise identical unity render.

const native = require('../build/Release/echo-sound-lab.node');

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

const SR = 48000;
const CALLBACK_SIZES = [32, 64, 128, 256, 512, 1024, 2048];

/** -40 dBFS probe: quiet enough that compression and limiting stay out of the way. */
function probe(frames, freq = 1000, amp = 0.01) {
  const a = new Float32Array(frames);
  for (let i = 0; i < frames; i++) a[i] = amp * Math.sin((2 * Math.PI * freq * i) / SR);
  return a;
}

function newEngine() {
  const e = new native.MasteringEngine(SR);
  e.setLUFSTarget(-14);
  e.setLimiterThreshold(-0.3);
  e.prepareForRealtime();
  return e;
}

/** Render `signal` in fixed-size callbacks, running `setup` before the first. */
function render(signal, blockSize, setup = () => {}) {
  const e = newEngine();
  setup(e);
  const out = new Float32Array(signal.length);
  for (let off = 0; off < signal.length; off += blockSize) {
    const len = Math.min(blockSize, signal.length - off);
    out.set(e.processRealtime(Float32Array.from(signal.subarray(off, off + len)), 1), off);
  }
  return { out, engine: e };
}

const maxDiff = (a, b) => {
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i]));
  return m;
};

function rmsAround(a, centre, half = 400) {
  let s = 0;
  const from = Math.max(0, centre - half);
  const to = Math.min(a.length, centre + half);
  for (let i = from; i < to; i++) s += a[i] * a[i];
  return Math.sqrt(s / (to - from));
}

// ── 1. the headline invariant ───────────────────────────────────────────────
console.log('\n--- a ramp sounds identical at every callback size ---');
{
  const sig = probe(SR);
  const setup = (e) => e.rampMasterGainDb(-12, 500);
  const reference = render(sig, sig.length, setup).out;

  for (const bs of CALLBACK_SIZES) {
    const got = render(sig, bs, setup).out;
    const d = maxDiff(got, reference);
    check(`${String(bs).padStart(4)} sample callbacks are bit-identical`, d === 0,
      d === 0 ? 'exact' : `max diff ${d.toExponential(3)}`);
  }
}

console.log('\n--- a ramp crossing many boundaries is still exact ---');
{
  // 10 ms at 32 samples is ~15 callbacks inside one move: the boundary-crossing
  // case most likely to expose state loss.
  const sig = probe(SR / 2);
  const setup = (e) => e.rampMasterGainDb(-24, 10);
  const reference = render(sig, sig.length, setup).out;
  const chopped = render(sig, 32, setup).out;
  check('a 10 ms ramp split across ~15 callbacks matches whole-buffer',
    maxDiff(chopped, reference) === 0);
}

// ── 2. the ramp is the right shape ──────────────────────────────────────────
console.log('\n--- the ramp is linear in dB and reaches its target ---');
{
  const sig = probe(SR);
  const unity = render(sig, sig.length).out;
  const ramped = render(sig, sig.length, (e) => e.rampMasterGainDb(-12, 500)).out;

  // 500 ms at 48 kHz is 24000 samples.
  const points = [
    [6000, -3],
    [12000, -6],
    [18000, -9],
    [36000, -12], // settled
  ];
  for (const [at, expected] of points) {
    const db = 20 * Math.log10(rmsAround(ramped, at) / rmsAround(unity, at));
    // 0.25 dB covers the limiter's ~240 sample lookahead shifting the window.
    check(`  ${String(at).padStart(5)} samples in: ${db.toFixed(2)} dB`,
      Math.abs(db - expected) < 0.25, `expected ${expected} dB`);
  }
}

console.log('\n--- the ramp settles exactly on target and holds ---');
{
  const sig = probe(SR);
  const unity = render(sig, sig.length).out;
  const { out, engine } = render(sig, 64, (e) => e.rampMasterGainDb(-6, 100));

  const settled = 20 * Math.log10(rmsAround(out, 40000) / rmsAround(unity, 40000));
  check('holds the target long after the ramp', Math.abs(settled + 6) < 0.05,
    `${settled.toFixed(3)} dB`);
  check('the ramp retires once complete', engine.isGainRampActive() === false);
  check('the settled value becomes the static gain',
    Math.abs(engine.getMasterGainDb() + 6) < 1e-4, `${engine.getMasterGainDb().toFixed(4)} dB`);
}

// ── 3. sample-accurate scheduling ───────────────────────────────────────────
console.log('\n--- scheduling is sample-accurate, not block-accurate ---');
{
  const sig = probe(SR);
  // Start at 10000 — deliberately not a multiple of any callback size, so a
  // block-quantised implementation lands in a different place at each size.
  const setup = (e) => e.scheduleMasterGainRamp(-18, 10000, 12000);
  const reference = render(sig, sig.length, setup).out;

  for (const bs of [32, 64, 128, 512, 1024]) {
    const got = render(sig, bs, setup).out;
    check(`start at sample 10000 lands identically at bs=${String(bs).padStart(4)}`,
      maxDiff(got, reference) === 0);
  }

  // Before the scheduled start the gain must be untouched.
  const unity = render(sig, sig.length).out;
  const early = 20 * Math.log10(rmsAround(reference, 5000) / rmsAround(unity, 5000));
  check('gain is unchanged before the scheduled start', Math.abs(early) < 0.05,
    `${early.toFixed(3)} dB at sample 5000`);
}

console.log('\n--- the sample clock tracks processed audio ---');
{
  const e = newEngine();
  check('clock starts at zero', e.getSampleClock() === 0);
  e.processRealtime(probe(256), 1);
  check('clock advances by the block length', e.getSampleClock() === 256,
    `${e.getSampleClock()}`);
  e.processRealtime(probe(64), 1);
  check('clock accumulates across callbacks', e.getSampleClock() === 320,
    `${e.getSampleClock()}`);
  e.reset();
  check('reset returns the clock to zero', e.getSampleClock() === 0);
}

// ── 4. no zipper noise ──────────────────────────────────────────────────────
console.log('\n--- ramping avoids the click an instant jump produces ---');
{
  const sig = probe(SR / 4, 1000, 0.3);

  // Instant change mid-stream: a step discontinuity in the waveform.
  const jumped = render(sig, 64, () => {}).out;
  const eJump = newEngine();
  const jumpOut = new Float32Array(sig.length);
  for (let off = 0; off < sig.length; off += 64) {
    if (off === 4800) eJump.setMasterGainDb(-12); // hard change part-way through
    const len = Math.min(64, sig.length - off);
    jumpOut.set(eJump.processRealtime(Float32Array.from(sig.subarray(off, off + len)), 1), off);
  }

  const eRamp = newEngine();
  const rampOut = new Float32Array(sig.length);
  for (let off = 0; off < sig.length; off += 64) {
    if (off === 4800) eRamp.rampMasterGainDb(-12, 20); // same move, 20 ms glide
    const len = Math.min(64, sig.length - off);
    rampOut.set(eRamp.processRealtime(Float32Array.from(sig.subarray(off, off + len)), 1), off);
  }

  const biggestStep = (a, from, to) => {
    let m = 0;
    for (let i = from + 1; i < to; i++) m = Math.max(m, Math.abs(a[i] - a[i - 1]));
    return m;
  };

  const jumpStep = biggestStep(jumpOut, 4700, 5200);
  const rampStep = biggestStep(rampOut, 4700, 5200);
  check('a glided move has a smaller worst-case step than an instant one',
    rampStep < jumpStep, `ramp ${rampStep.toExponential(2)} vs jump ${jumpStep.toExponential(2)}`);
  void jumped;
}

// ── 5. interacting moves ────────────────────────────────────────────────────
console.log('\n--- chained and interrupted moves behave sensibly ---');
{
  const sig = probe(SR);
  const unity = render(sig, sig.length).out;

  // A second ramp starting mid-first must continue from the value in force,
  // not snap back to where the first began.
  const e = newEngine();
  const out = new Float32Array(sig.length);
  for (let off = 0; off < sig.length; off += 64) {
    if (off === 0) e.rampMasterGainDb(-12, 500);
    if (off === 12032) e.rampMasterGainDb(0, 500); // reverse roughly half way
    const len = Math.min(64, sig.length - off);
    out.set(e.processRealtime(Float32Array.from(sig.subarray(off, off + len)), 1), off);
  }

  const atTurn = 20 * Math.log10(rmsAround(out, 12000) / rmsAround(unity, 12000));
  check('the reversal starts from the current value, not the original',
    atTurn < -4 && atTurn > -8, `${atTurn.toFixed(2)} dB at the turn`);

  const back = 20 * Math.log10(rmsAround(out, 40000) / rmsAround(unity, 40000));
  check('the reversal completes back to unity', Math.abs(back) < 0.1,
    `${back.toFixed(3)} dB`);
}

console.log('\n--- an explicit set overrides an in-flight ramp ---');
{
  const sig = probe(SR);
  const unity = render(sig, sig.length).out;

  const e = newEngine();
  const out = new Float32Array(sig.length);
  for (let off = 0; off < sig.length; off += 64) {
    if (off === 0) e.rampMasterGainDb(-24, 500);
    if (off === 6016) e.setMasterGainDb(0); // cancel part-way
    const len = Math.min(64, sig.length - off);
    out.set(e.processRealtime(Float32Array.from(sig.subarray(off, off + len)), 1), off);
  }

  check('the ramp is cancelled', e.isGainRampActive() === false);
  const after = 20 * Math.log10(rmsAround(out, 20000) / rmsAround(unity, 20000));
  check('the set value takes effect immediately', Math.abs(after) < 0.05,
    `${after.toFixed(3)} dB`);
}

console.log('\n--- degenerate schedules are handled ---');
{
  const e = newEngine();
  e.rampMasterGainDb(-6, 0); // zero duration: an instant, sample-positioned move
  e.processRealtime(probe(128), 1);
  check('a zero-length ramp lands on target', Math.abs(e.getMasterGainDb() + 6) < 1e-4,
    `${e.getMasterGainDb().toFixed(4)} dB`);

  const e2 = newEngine();
  e2.processRealtime(probe(4800), 1);
  // Scheduled in the past: should start now rather than be dropped.
  e2.scheduleMasterGainRamp(-6, 0, 2400);
  check('a ramp scheduled in the past is still honoured', e2.isGainRampActive() === true);
  e2.processRealtime(probe(4800), 1);
  check('  and completes', Math.abs(e2.getMasterGainDb() + 6) < 1e-4,
    `${e2.getMasterGainDb().toFixed(4)} dB`);

  const e3 = newEngine();
  let threw = false;
  try { e3.scheduleMasterGainRamp(-6, -1, 100); } catch { threw = true; }
  check('a negative start sample is rejected', threw);
}

// ── 6. stereo ───────────────────────────────────────────────────────────────
console.log('\n--- both channels take the identical curve ---');
{
  const l = probe(SR, 1000, 0.01);
  const r = probe(SR, 1000, 0.01); // identical input

  function renderStereo(bs) {
    const e = newEngine();
    e.rampMasterGainDb(-12, 500);
    const outL = new Float32Array(l.length);
    const outR = new Float32Array(r.length);
    for (let off = 0; off < l.length; off += bs) {
      const len = Math.min(bs, l.length - off);
      const res = e.processRealtimeStereo(
        Float32Array.from(l.subarray(off, off + len)),
        Float32Array.from(r.subarray(off, off + len)),
      );
      outL.set(res[0], off);
      outR.set(res[1], off);
    }
    return { outL, outR, engine: e };
  }

  const whole = renderStereo(l.length);
  check('identical input gives identical output on both channels',
    maxDiff(whole.outL, whole.outR) === 0,
    'a per-channel curve would skew the image');

  const chopped = renderStereo(64);
  check('stereo automation is block-size invariant (L)',
    maxDiff(whole.outL, chopped.outL) === 0);
  check('stereo automation is block-size invariant (R)',
    maxDiff(whole.outR, chopped.outR) === 0);
  check('the stereo clock advances once per callback, not once per channel',
    chopped.engine.getSampleClock() === l.length, `${chopped.engine.getSampleClock()}`);
}

// ── 7. determinism ──────────────────────────────────────────────────────────
console.log('\n--- automated renders are reproducible ---');
{
  const sig = probe(SR);
  const setup = (e) => e.scheduleMasterGainRamp(-9, 8000, 16000);
  const a = render(sig, 64, setup).out;
  const b = render(sig, 64, setup).out;
  check('two automated renders are bit-identical', maxDiff(a, b) === 0);
}

console.log('\n--- automation survives reset ---');
{
  const e = newEngine();
  e.rampMasterGainDb(-12, 500);
  e.processRealtime(probe(1024), 1);
  check('a ramp is in flight before reset', e.isGainRampActive() === true);
  e.reset();
  check('reset clears the ramp', e.isGainRampActive() === false);
  check('reset clears the gain back to unity', e.getMasterGainDb() === 0,
    `${e.getMasterGainDb()}`);
}

console.log(`\n  ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
