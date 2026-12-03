// Automation scheduler architecture gate.
//
// The preceding suite proves master-gain automation works. This one proves the
// mechanism underneath is genuinely sample-accurate scheduling infrastructure
// rather than logic specialised to the master fader:
//
//   * events at, between and across callback boundaries
//   * several events inside a single callback
//   * steps with no ramp, and ramps butted together with no gap
//   * a command that intersects an in-flight ramp, with defined semantics
//   * behaviour after reset, and over long runs
//   * a SECOND automatable parameter driven by the same scheduler
//   * callback sizes that divide neither event positions nor ramp durations
//
// Real-time constraints carried over: no allocation, no locks, no I/O, no
// unbounded work in the callback, and an outcome that depends on absolute
// sample position rather than callback segmentation.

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
const SIZES = [32, 64, 128, 256, 512];

/** Parameter ids, mirroring AutomatableParam in automation.h. */
const PARAM_MASTER_GAIN = 0;
const PARAM_LIMITER_THRESHOLD = 1;

/** -40 dBFS probe: far below any threshold, so dynamics stay out of the way. */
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

function rmsAround(a, centre, half = 300) {
  let s = 0;
  const from = Math.max(0, centre - half);
  const to = Math.min(a.length, centre + half);
  for (let i = from; i < to; i++) s += a[i] * a[i];
  return Math.sqrt(s / (to - from));
}

/** Gain in dB at a position, relative to an unautomated render. */
function gainAt(automated, unity, at) {
  return 20 * Math.log10(rmsAround(automated, at) / rmsAround(unity, at));
}

/**
 * The chain ends in a true-peak limiter, so the audible effect of any change is
 * delayed by the engine's declared latency.
 *
 * ASKED FOR, NOT HARDCODED. This was a literal 240, measured empirically at the
 * time. When the limiter's detector kernel was lengthened the real latency
 * became 304 and the constant silently stopped describing the engine, which
 * surfaced as a ramp appearing not to reach its target. A latency that is
 * declared should be read, never copied.
 */
const LIMITER_LOOKAHEAD = new native.MasteringEngine(48000).getLatencySamples();

const SIG = probe(SR);
const UNITY = render(SIG, SIG.length).out;

/** Assert a setup renders identically at every callback size. */
function invariantAcrossSizes(label, setup, sizes = SIZES) {
  const reference = render(SIG, SIG.length, setup).out;
  let worst = 0;
  for (const bs of sizes) {
    worst = Math.max(worst, maxDiff(render(SIG, bs, setup).out, reference));
  }
  check(label, worst === 0, worst === 0 ? `exact at ${sizes.join('/')}` : `max diff ${worst.toExponential(3)}`);
  return reference;
}

// ── 1. an event beginning between callback boundaries ───────────────────────
console.log('\n--- 1. an event starting between callback boundaries ---');
{
  // 10007 is prime and divides none of the callback sizes, so every size lands
  // the start in a different position within its block.
  const START = 10007;
  const ref = invariantAcrossSizes(
    'a ramp starting at sample 10007 is identical at every callback size',
    (e) => e.scheduleMasterGainRamp(-12, START, 12000),
  );

  check('gain is untouched before the start', Math.abs(gainAt(ref, UNITY, START - 2000)) < 0.05,
    `${gainAt(ref, UNITY, START - 2000).toFixed(3)} dB`);
  check('the ramp is under way just after the start',
    gainAt(ref, UNITY, START + 3000) < -1.5,
    `${gainAt(ref, UNITY, START + 3000).toFixed(2)} dB`);
}

// ── 2. an event landing exactly on a boundary ───────────────────────────────
console.log('\n--- 2. an event landing exactly on a callback boundary ---');
{
  // 12288 is a multiple of all five sizes, so it is the first sample of a block
  // in every case — the aliasing case where an off-by-one is invisible unless
  // compared against a size where it is not a boundary.
  const START = 12288;
  invariantAcrossSizes(
    'a ramp starting exactly on a boundary is identical at every size',
    (e) => e.scheduleMasterGainRamp(-9, START, 9600),
  );

  // Same move, one sample earlier: must differ from the boundary-aligned one,
  // proving the scheduler resolves to the sample and not to the block.
  const onBoundary = render(SIG, 512, (e) => e.scheduleMasterGainRamp(-9, START, 9600)).out;
  const oneEarlier = render(SIG, 512, (e) => e.scheduleMasterGainRamp(-9, START - 1, 9600)).out;
  check('a one-sample shift produces a different render',
    maxDiff(onBoundary, oneEarlier) > 0, 'block-quantised scheduling would make these identical');
}

// ── 3. several events inside one callback ───────────────────────────────────
console.log('\n--- 3. several events inside a single callback ---');
{
  // Four steps inside one 512-sample block. A single-event design cannot
  // represent this at all.
  const setup = (e) => {
    e.scheduleParameterStep(PARAM_MASTER_GAIN, -3, 20000);
    e.scheduleParameterStep(PARAM_MASTER_GAIN, -6, 20100);
    e.scheduleParameterStep(PARAM_MASTER_GAIN, -9, 20200);
    e.scheduleParameterStep(PARAM_MASTER_GAIN, -12, 20300);
  };
  const ref = invariantAcrossSizes(
    'four events inside one 512-sample block render identically at every size',
    setup,
  );

  check('the final step is in force afterwards',
    Math.abs(gainAt(ref, UNITY, 21000) + 12) < 0.15,
    `${gainAt(ref, UNITY, 21000).toFixed(2)} dB`);

  // Each intermediate step must actually be applied, not collapsed into the
  // last. The four steps are 100 samples apart — closer than the limiter's
  // 240-sample lookahead — so they cannot be resolved individually by windowed
  // measurement. Compare renders instead: if only the final step were applied,
  // this render would be identical to one scheduling just that step. Both
  // settle to the same value, so any difference is the intermediate steps.
  const onlyLast = render(SIG, 512, (e) =>
    e.scheduleParameterStep(PARAM_MASTER_GAIN, -12, 20300)).out;
  check('intermediate steps are applied, not collapsed into the last',
    maxDiff(ref, onlyLast) > 1e-6,
    `differs by ${maxDiff(ref, onlyLast).toExponential(2)} during the stepped region`);
  check('  yet both settle to the same value',
    Math.abs(gainAt(ref, UNITY, 30000) - gainAt(onlyLast, UNITY, 30000)) < 0.01);

  // Several events landing on the SAME sample. Under the replacement rule the
  // later ones supersede the earlier, so this collapses to the last — which is
  // the behaviour being pinned. (It does NOT exercise per-sample queue
  // draining: replacement means events cannot stack on one sample, so that loop
  // is defensive and a mutation to single activation passes. Recorded honestly
  // rather than claimed as coverage.)
  const sameSample = render(SIG, 256, (e) => {
    e.scheduleParameterStep(PARAM_MASTER_GAIN, -3, 25000);
    e.scheduleParameterStep(PARAM_MASTER_GAIN, -6, 25000);
    e.scheduleParameterStep(PARAM_MASTER_GAIN, -9, 25000);
    e.scheduleParameterStep(PARAM_MASTER_GAIN, -12, 25000);
  }).out;
  const lastOnly = render(SIG, 256, (e) =>
    e.scheduleParameterStep(PARAM_MASTER_GAIN, -12, 25000)).out;

  check('events sharing one sample collapse to the last, deterministically',
    maxDiff(sameSample, lastOnly) === 0);

  check('  and the shared-sample result is the final target',
    Math.abs(gainAt(sameSample, UNITY, 30000) + 12) < 0.15,
    `${gainAt(sameSample, UNITY, 30000).toFixed(2)} dB`);

  // A block that begins after several queued events have already come due must
  // still apply all of them, not just the first.
  const e = newEngine();
  e.scheduleParameterStep(PARAM_MASTER_GAIN, -3, 100);
  e.scheduleParameterStep(PARAM_MASTER_GAIN, -6, 200);
  e.scheduleParameterStep(PARAM_MASTER_GAIN, -9, 300);
  e.processRealtime(probe(4096), 1); // one block spanning all three
  check('one block spanning several due events applies them all',
    Math.abs(e.getParameterValue(PARAM_MASTER_GAIN) + 9) < 1e-3,
    `${e.getParameterValue(PARAM_MASTER_GAIN).toFixed(3)} dB`);
}

// ── 4. immediate / step automation ──────────────────────────────────────────
console.log('\n--- 4. step automation with no ramp ---');
{
  const ref = invariantAcrossSizes(
    'a step is identical at every callback size',
    (e) => e.scheduleParameterStep(PARAM_MASTER_GAIN, -6, 15001),
  );

  check('before the step the gain is unity', Math.abs(gainAt(ref, UNITY, 12000)) < 0.05,
    `${gainAt(ref, UNITY, 12000).toFixed(3)} dB`);
  check('after the step the gain is the target', Math.abs(gainAt(ref, UNITY, 20000) + 6) < 0.05,
    `${gainAt(ref, UNITY, 20000).toFixed(3)} dB`);

  // A step is a discontinuity by definition. Measured clear of the limiter's
  // 240-sample lookahead, and contrasted against a genuine ramp to the same
  // target: shortly after the change the step is fully there while the ramp is
  // only part way.
  const AFTER = 15001 + LIMITER_LOOKAHEAD + 400;
  const stepAfter = gainAt(ref, UNITY, AFTER, 200);
  check('the step is fully applied shortly after its position',
    Math.abs(stepAfter + 6) < 0.2, `${stepAfter.toFixed(2)} dB`);

  const rampRef = render(SIG, 512, (e) =>
    e.scheduleMasterGainRamp(-6, 15001, 12000)).out;
  const rampAfter = gainAt(rampRef, UNITY, AFTER, 200);
  check('a ramp to the same target is only part way at that point',
    rampAfter > stepAfter + 3,
    `step ${stepAfter.toFixed(2)} dB vs ramp ${rampAfter.toFixed(2)} dB`);
}

// ── 5. back-to-back ramps with no gap ───────────────────────────────────────
console.log('\n--- 5. back-to-back ramps with no gap ---');
{
  // Second ramp begins on the exact sample the first ends.
  const setup = (e) => {
    e.scheduleMasterGainRamp(-12, 6000, 6000);   // 6000 -> 12000
    e.scheduleMasterGainRamp(0, 12000, 6000);    // 12000 -> 18000
  };
  const ref = invariantAcrossSizes('butted ramps are identical at every callback size', setup);

  // Every position here is compensated for the chain's latency. This block
  // previously read the output at the raw schedule position, so it measured the
  // ramp 304 samples BEFORE the join and called that the join. It passed only
  // because the resulting error sat just under tolerance; lengthening the
  // limiter's detector pushed it over and exposed the omission.
  const JOIN = 12000 + LIMITER_LOOKAHEAD;
  check('the first ramp reaches its target at the join',
    Math.abs(gainAt(ref, UNITY, JOIN) + 12) < 0.6, `${gainAt(ref, UNITY, JOIN).toFixed(2)} dB`);
  check('the second ramp returns to unity',
    Math.abs(gainAt(ref, UNITY, 22000 + LIMITER_LOOKAHEAD)) < 0.1,
    `${gainAt(ref, UNITY, 22000 + LIMITER_LOOKAHEAD).toFixed(3)} dB`);
  check('there is no discontinuity at the join',
    Math.abs(gainAt(ref, UNITY, JOIN - 200, 150) - gainAt(ref, UNITY, JOIN + 200, 150)) < 1.5,
    'a reset-to-start would show a jump here');
}

// ── 6. a command intersecting an active ramp ────────────────────────────────
console.log('\n--- 6. a command replacing an in-flight ramp ---');
{
  // Second command lands inside the first ramp. Documented semantics: the new
  // event supersedes anything at or after its start, and begins from the value
  // the running ramp had reached.
  const setup = (e) => {
    e.scheduleMasterGainRamp(-24, 6000, 24000);  // long ramp
    e.scheduleMasterGainRamp(0, 12000, 6000);    // interrupts it at 12000
  };
  const ref = invariantAcrossSizes('an intersecting command is identical at every size', setup);

  const atInterrupt = gainAt(ref, UNITY, 12000);
  check('the first ramp is partly done when interrupted',
    atInterrupt < -3 && atInterrupt > -10, `${atInterrupt.toFixed(2)} dB at the interrupt`);
  check('the replacement completes to its own target',
    Math.abs(gainAt(ref, UNITY, 22000)) < 0.1, `${gainAt(ref, UNITY, 22000).toFixed(3)} dB`);
  check('the superseded ramp does not reassert itself',
    Math.abs(gainAt(ref, UNITY, 34000)) < 0.1,
    `${gainAt(ref, UNITY, 34000).toFixed(3)} dB long after the original would have ended`);

  // Queued-but-not-yet-started events at or after the new start are discarded.
  const e = newEngine();
  e.scheduleMasterGainRamp(-18, 30000, 1000);
  e.scheduleMasterGainRamp(-3, 20000, 1000); // earlier: supersedes the later one
  e.processRealtime(probe(40000), 1);
  check('a superseded future event is discarded',
    Math.abs(e.getMasterGainDb() + 3) < 1e-3, `${e.getMasterGainDb().toFixed(3)} dB`);
}

// ── 7. automation after reset ───────────────────────────────────────────────
console.log('\n--- 7. automation beginning after reset ---');
{
  const e = newEngine();
  e.scheduleMasterGainRamp(-12, 0, 4800);
  e.processRealtime(probe(9600), 1);
  check('a ramp completed before reset', Math.abs(e.getMasterGainDb() + 12) < 1e-3);

  e.reset();
  check('reset clears the value', e.getMasterGainDb() === 0);
  check('reset clears the clock', e.getSampleClock() === 0);
  check('reset clears scheduled events', e.isGainRampActive() === false);

  // Scheduling after reset must use the restarted clock, not stale positions.
  const afterReset = new Float32Array(SIG.length);
  e.scheduleMasterGainRamp(-6, 6000, 6000);
  for (let off = 0; off < SIG.length; off += 128) {
    const len = Math.min(128, SIG.length - off);
    afterReset.set(e.processRealtime(Float32Array.from(SIG.subarray(off, off + len)), 1), off);
  }
  check('gain is untouched before the post-reset start',
    Math.abs(gainAt(afterReset, UNITY, 3000)) < 0.05, `${gainAt(afterReset, UNITY, 3000).toFixed(3)} dB`);
  check('the post-reset ramp completes on target',
    Math.abs(gainAt(afterReset, UNITY, 20000) + 6) < 0.1,
    `${gainAt(afterReset, UNITY, 20000).toFixed(3)} dB`);
}

// ── 8. sample clock over a long run ─────────────────────────────────────────
console.log('\n--- 8. sample clock across a long run ---');
{
  const e = newEngine();
  const block = probe(512);
  const ITER = 4000; // ~42 s of audio
  for (let i = 0; i < ITER; i++) e.processRealtime(block, 1);

  const expected = ITER * 512;
  check('the clock is exact after a long run', e.getSampleClock() === expected,
    `${e.getSampleClock()} of ${expected}`);

  // Events scheduled far out must still land correctly.
  const far = expected + 24000;
  e.scheduleMasterGainRamp(-6, far, 4800);
  check('an event scheduled far ahead is queued', e.isGainRampActive() === true);
  for (let i = 0; i < 80; i++) e.processRealtime(block, 1);
  check('  and completes on target', Math.abs(e.getMasterGainDb() + 6) < 1e-3,
    `${e.getMasterGainDb().toFixed(3)} dB`);

  // Repeated scheduling must not exhaust the fixed queue: consumed events are
  // compacted away rather than accumulating.
  const e2 = newEngine();
  for (let i = 0; i < 500; i++) {
    e2.scheduleMasterGainRamp(i % 2 ? -6 : 0, e2.getSampleClock() + 64, 64);
    e2.processRealtime(probe(256), 1);
  }
  check('500 sequential moves do not overflow the queue',
    e2.getDroppedAutomationEventCount() === 0,
    `${e2.getDroppedAutomationEventCount()} dropped`);
}

// ── 9. a second automatable parameter ───────────────────────────────────────
console.log('\n--- 9. the scheduler drives a second parameter ---');
{
  const e = newEngine();
  check('the limiter threshold reports its configured value',
    Math.abs(e.getParameterValue(PARAM_LIMITER_THRESHOLD) + 0.3) < 1e-3,
    `${e.getParameterValue(PARAM_LIMITER_THRESHOLD).toFixed(3)} dB`);

  e.scheduleParameterRamp(PARAM_LIMITER_THRESHOLD, -6, 4800, 4800);
  check('the threshold accepts automation',
    e.isParameterAutomated(PARAM_LIMITER_THRESHOLD) === true);
  check('automating one parameter leaves the other alone',
    e.isParameterAutomated(PARAM_MASTER_GAIN) === false);

  // Hot signal so the limiter is actually working and the threshold matters.
  const hot = probe(SR, 1000, 0.9);
  for (let off = 0; off < hot.length; off += 256) {
    const len = Math.min(256, hot.length - off);
    e.processRealtime(Float32Array.from(hot.subarray(off, off + len)), 1);
  }
  check('the threshold ramp completes on target',
    Math.abs(e.getParameterValue(PARAM_LIMITER_THRESHOLD) + 6) < 1e-3,
    `${e.getParameterValue(PARAM_LIMITER_THRESHOLD).toFixed(3)} dB`);

  // The threshold genuinely affects the audio: a lower ceiling means a quieter
  // peak. This is what distinguishes a wired parameter from a stored number.
  function renderHot(thresholdDb) {
    const eng = newEngine();
    eng.setLimiterThreshold(thresholdDb);
    eng.setMasterGainDb(12);
    let peak = 0;
    for (let off = 0; off < hot.length; off += 256) {
      const len = Math.min(256, hot.length - off);
      const out = eng.processRealtime(Float32Array.from(hot.subarray(off, off + len)), 1);
      for (const v of out) peak = Math.max(peak, Math.abs(v));
    }
    return 20 * Math.log10(peak);
  }
  const loose = renderHot(-0.3);
  const tight = renderHot(-12);
  check('a lower threshold produces a lower peak', tight < loose - 3,
    `${loose.toFixed(2)} dBFS vs ${tight.toFixed(2)} dBFS`);

  // The decisive check: automating the threshold must change the AUDIO, not
  // merely the stored number. A hot signal is rendered twice — once with the
  // threshold held, once with it ramped down — and the peak after the ramp must
  // drop. Without this, a scheduler that tracks a value nothing reads would
  // still pass.
  function renderPeakAfter(sampleFrom, setup) {
    const eng = newEngine();
    eng.setMasterGainDb(12); // drive the limiter
    setup(eng);
    let peak = 0;
    let pos = 0;
    while (pos < hot.length) {
      const len = Math.min(256, hot.length - pos);
      const out = eng.processRealtime(Float32Array.from(hot.subarray(pos, pos + len)), 1);
      for (let i = 0; i < out.length; i++) {
        if (pos + i >= sampleFrom) peak = Math.max(peak, Math.abs(out[i]));
      }
      pos += len;
    }
    return 20 * Math.log10(peak);
  }

  const held = renderPeakAfter(24000, () => {});
  const automated = renderPeakAfter(24000, (eng) =>
    eng.scheduleParameterRamp(PARAM_LIMITER_THRESHOLD, -12, 0, 12000));

  check('automating the threshold changes the rendered audio',
    automated < held - 3,
    `held ${held.toFixed(2)} dBFS vs automated ${automated.toFixed(2)} dBFS`);

  // And a stepped threshold change must land at its scheduled position.
  const early = renderPeakAfter(30000, (eng) =>
    eng.scheduleParameterStep(PARAM_LIMITER_THRESHOLD, -15, 6000));
  check('a stepped threshold change reaches the limiter',
    early < held - 5, `${early.toFixed(2)} dBFS`);

  // Both parameters automated at once, independently.
  const e3 = newEngine();
  e3.scheduleParameterRamp(PARAM_MASTER_GAIN, -6, 2400, 2400);
  e3.scheduleParameterRamp(PARAM_LIMITER_THRESHOLD, -9, 2400, 2400);
  for (let off = 0; off < SR; off += 128) e3.processRealtime(probe(128), 1);
  check('two parameters automate independently and both settle',
    Math.abs(e3.getParameterValue(PARAM_MASTER_GAIN) + 6) < 1e-3 &&
    Math.abs(e3.getParameterValue(PARAM_LIMITER_THRESHOLD) + 9) < 1e-3,
    `gain ${e3.getParameterValue(PARAM_MASTER_GAIN).toFixed(2)}, ` +
    `threshold ${e3.getParameterValue(PARAM_LIMITER_THRESHOLD).toFixed(2)}`);
}

// ── 10. awkward callback sizes ──────────────────────────────────────────────
console.log('\n--- 10. callback sizes dividing neither position nor duration ---');
{
  // Prime start, prime duration, prime-ish callback sizes: nothing lines up.
  const setup = (e) => e.scheduleMasterGainRamp(-15, 7919, 9973);
  const reference = render(SIG, SIG.length, setup).out;

  for (const bs of [37, 61, 127, 257, 509]) {
    const got = render(SIG, bs, setup).out;
    check(`bs=${String(bs).padStart(3)} (divides neither 7919 nor 9973)`,
      maxDiff(got, reference) === 0);
  }

  // Ragged callbacks: a driver whose buffer size varies between callbacks.
  const e = newEngine();
  e.scheduleMasterGainRamp(-15, 7919, 9973);
  const ragged = new Float32Array(SIG.length);
  const pattern = [31, 64, 97, 128, 193, 256];
  let off = 0;
  let k = 0;
  while (off < SIG.length) {
    const len = Math.min(pattern[k++ % pattern.length], SIG.length - off);
    ragged.set(e.processRealtime(Float32Array.from(SIG.subarray(off, off + len)), 1), off);
    off += len;
  }
  check('varying callback sizes give the same render as a fixed one',
    maxDiff(ragged, reference) === 0, 'outcome depends on sample position, not segmentation');
}

// ── real-time safety ────────────────────────────────────────────────────────
console.log('\n--- real-time safety of the scheduler ---');
{
  // Queue overflow must be reported, never silent.
  const e = newEngine();
  let refused = 0;
  for (let i = 0; i < 200; i++) {
    // All far in the future and strictly increasing, so none are superseded.
    if (!e.scheduleParameterRamp(PARAM_MASTER_GAIN, -6, 100000 + i * 1000, 100)) refused++;
  }
  check('a full queue refuses events rather than growing', refused > 0,
    `${refused} refused of 200`);
  check('refusals are counted and reportable', e.getDroppedAutomationEventCount() === refused,
    `${e.getDroppedAutomationEventCount()} recorded`);

  // Automation must not make the callback slower than realtime.
  const e2 = newEngine();
  e2.scheduleMasterGainRamp(-12, 0, SR * 5);
  const block = probe(64);
  const started = Date.now();
  const iters = Math.floor((SR * 5) / 64);
  for (let i = 0; i < iters; i++) e2.processRealtime(block, 1);
  const elapsed = Date.now() - started;
  const ratio = 5000 / Math.max(elapsed, 1);
  check('5 s of continuously automated 64-sample callbacks beats realtime',
    ratio > 1, `${ratio.toFixed(1)}x realtime (${elapsed} ms)`);
}

console.log(`\n  ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
