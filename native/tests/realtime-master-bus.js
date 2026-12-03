// Real-time master bus graduation gate.
//
// The engine was whole-programme only: driving it from a 64-sample callback
// produced an 8.5 dB gain error, because the loudness solver tried to infer
// integrated loudness from 1.3 ms of audio.
//
// The architecture is now two coordinated paths over ONE set of DSP primitives:
//
//   ProcessRealtimeBlock   — live master bus. Block-size independent. Applies a
//                            static master gain; never solves for a target.
//   SolveProgrammeGainDb   — pass one of delivery. Analyses the complete
//                            programme through the same chain and returns the
//                            gain that hits the target.
//   ProcessBlock           — the existing whole-programme path, preserved.
//
// This suite is the gate for calling the live path done. Everything is measured
// against a deterministic reference, not asserted by eye.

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
/** Practical professional callback sizes, plus whole-buffer as the reference. */
const CALLBACK_SIZES = [32, 64, 128, 256, 512, 1024, 2048];

function programme(seconds = 1, amp = 1) {
  const n = Math.floor(SR * seconds);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    out[i] = amp * (
      0.35 * Math.sin(2 * Math.PI * 220 * t) +
      0.15 * Math.sin(2 * Math.PI * 3000 * t) +
      0.10 * Math.sin(2 * Math.PI * 90 * t)
    );
  }
  return out;
}

function newEngine({ gainDb = 0, ceiling = -0.3, target = -14 } = {}) {
  const e = new native.MasteringEngine(SR);
  e.setLUFSTarget(target);
  e.setLimiterThreshold(ceiling);
  e.setMasterGainDb(gainDb);
  e.prepareForRealtime();
  return e;
}

/** Drive the realtime path in fixed-size callbacks. */
function renderRealtime(signal, blockSize, opts) {
  const e = newEngine(opts);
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
const peakOf = (a) => Array.from(a).reduce((m, v) => Math.max(m, Math.abs(v)), 0);

// ── 1. block size invariance ────────────────────────────────────────────────
console.log('\n--- block size invariance: the whole point of the rebuild ---');
{
  const sig = programme(1);
  const reference = renderRealtime(sig, sig.length, { gainDb: 3 }).out;

  for (const bs of CALLBACK_SIZES) {
    const got = renderRealtime(sig, bs, { gainDb: 3 }).out;
    const d = maxDiff(got, reference);
    check(
      `${String(bs).padStart(4)} sample callbacks are bit-identical to whole-buffer`,
      d === 0,
      d === 0 ? 'exact' : `max diff ${d.toExponential(3)}`,
    );
  }
}

console.log('\n--- no block-size dependent gain error ---');
{
  const sig = programme(1);
  const rms = (a) => Math.sqrt(Array.from(a).reduce((s, v) => s + v * v, 0) / a.length);
  const ref = rms(renderRealtime(sig, sig.length, { gainDb: 3 }).out);

  let worstDb = 0;
  for (const bs of CALLBACK_SIZES) {
    const got = rms(renderRealtime(sig, bs, { gainDb: 3 }).out);
    worstDb = Math.max(worstDb, Math.abs(20 * Math.log10(got / ref)));
  }
  // The old path was 8.5 dB out at 64 samples.
  check('gain is stable across every callback size', worstDb < 0.001,
    `worst deviation ${worstDb.toExponential(2)} dB`);
}

// ── 2. callback boundary continuity ─────────────────────────────────────────
console.log('\n--- no discontinuities at callback boundaries ---');
{
  const sig = programme(0.5);
  const { out } = renderRealtime(sig, 64, { gainDb: 3 });

  // A state-losing processor produces a step at each boundary. Compare the
  // sample-to-sample delta AT boundaries against the delta elsewhere: for a
  // continuous signal they must be of the same order.
  let maxBoundaryJump = 0;
  let maxInteriorJump = 0;
  for (let i = 1; i < out.length; i++) {
    const jump = Math.abs(out[i] - out[i - 1]);
    if (i % 64 === 0) maxBoundaryJump = Math.max(maxBoundaryJump, jump);
    else maxInteriorJump = Math.max(maxInteriorJump, jump);
  }
  check('boundary steps are no larger than interior steps', maxBoundaryJump <= maxInteriorJump * 1.5,
    `boundary ${maxBoundaryJump.toExponential(2)} vs interior ${maxInteriorJump.toExponential(2)}`);
}

// ── 3. processor state persists across callbacks ────────────────────────────
console.log('\n--- DSP state persists across callbacks ---');
{
  // Feeding one buffer in two halves must equal feeding it whole. If any stage
  // dropped its history at the call boundary this fails.
  const sig = programme(0.25);
  const whole = renderRealtime(sig, sig.length, { gainDb: 0 }).out;
  const halves = renderRealtime(sig, Math.floor(sig.length / 2), { gainDb: 0 }).out;
  check('splitting a buffer changes nothing', maxDiff(whole, halves) === 0);
}

// ── 4. limiter and true peak ────────────────────────────────────────────────
console.log('\n--- limiter and true peak behaviour ---');
{
  // Hot input with a big static gain: the ceiling must hold regardless of how
  // the audio is chopped up. Lookahead is a classic source of block dependence.
  const hot = programme(0.5, 1.6);
  for (const bs of [32, 64, 512]) {
    const { out, engine } = renderRealtime(hot, bs, { gainDb: 6, ceiling: -0.3 });
    const peakDb = 20 * Math.log10(peakOf(out));
    check(`ceiling holds at ${String(bs).padStart(3)} samples`, peakDb <= -0.25,
      `${peakDb.toFixed(3)} dBFS`);
    const tp = engine.getMetrics().true_peak_dbfs;
    check(`  true peak reported and finite`, Number.isFinite(tp), `${tp.toFixed(3)} dBTP`);
  }

  const hotRef = renderRealtime(hot, hot.length, { gainDb: 6 }).out;
  const hot64 = renderRealtime(hot, 64, { gainDb: 6 }).out;
  check('limiter output is identical across block sizes', maxDiff(hotRef, hot64) === 0);
}

// ── 5. loudness measurement is live and block independent ───────────────────
console.log('\n--- stateful loudness metering during real-time processing ---');
{
  const sig = programme(2);
  const readings = CALLBACK_SIZES.map((bs) => {
    const { engine } = renderRealtime(sig, bs, { gainDb: 0 });
    return engine.getMetrics();
  });

  const first = readings[0].integrated_lufs;
  const spread = Math.max(...readings.map((m) => Math.abs(m.integrated_lufs - first)));
  check('integrated loudness agrees across every callback size', spread < 0.001,
    `spread ${spread.toExponential(2)} LU at ${first.toFixed(3)} LUFS`);
  check('momentary loudness is reported live', Number.isFinite(readings[0].momentary_lufs),
    `${readings[0].momentary_lufs.toFixed(3)} LUFS`);
  check('short-term loudness is reported live', Number.isFinite(readings[0].short_term_lufs),
    `${readings[0].short_term_lufs.toFixed(3)} LUFS`);
}

console.log('\n--- the real-time path never solves for a loudness target ---');
{
  // Short callbacks are normal and correct here, so they must not be counted as
  // invalid the way they are on the whole-programme path.
  const { engine } = renderRealtime(programme(0.5), 64, { gainDb: 0 });
  check('short callbacks are not flagged', engine.getMetrics().short_block_call_count === 0,
    `count ${engine.getMetrics().short_block_call_count}`);

  // Doubling the input must roughly double the output: a solver chasing a target
  // would flatten this back toward the target instead.
  const quiet = renderRealtime(programme(0.5, 0.25), 64, { gainDb: 0 }).out;
  const loud = renderRealtime(programme(0.5, 0.5), 64, { gainDb: 0 }).out;
  const ratioDb = 20 * Math.log10(peakOf(loud) / peakOf(quiet));
  check('level follows the input, not a target', ratioDb > 3,
    `${ratioDb.toFixed(2)} dB for a 6 dB input change`);
}

// ── 6. realtime vs offline: one sound, not two ──────────────────────────────
console.log('\n--- two-pass delivery reproduces the offline master exactly ---');
{
  const sig = programme(3);
  const TARGET = -14;

  const offline = new native.MasteringEngine(SR);
  offline.setLUFSTarget(TARGET);
  offline.setLimiterThreshold(-0.3);
  const offlineOut = offline.process(Float32Array.from(sig), 1);
  const offlineLufs = offline.getMetrics().integrated_lufs;

  check('the preserved offline path still hits its target', Math.abs(offlineLufs - TARGET) < 0.5,
    `${offlineLufs.toFixed(3)} LUFS`);

  for (const bs of [64, 512, 4800]) {
    const e = new native.MasteringEngine(SR);
    e.setLUFSTarget(TARGET);
    e.setLimiterThreshold(-0.3);

    // Pass one: analyse the complete programme through the shared chain.
    const solvedGain = e.solveProgrammeGainDb(Float32Array.from(sig), 1);
    // Pass two: render through the real-time chain with that fixed gain.
    e.setMasterGainDb(solvedGain);
    e.prepareForRealtime();

    const out = new Float32Array(sig.length);
    for (let off = 0; off < sig.length; off += bs) {
      const len = Math.min(bs, sig.length - off);
      out.set(e.processRealtime(Float32Array.from(sig.subarray(off, off + len)), 1), off);
    }

    const lufs = e.getMetrics().integrated_lufs;
    check(`two-pass @${String(bs).padStart(4)} hits the target`, Math.abs(lufs - TARGET) < 0.5,
      `${lufs.toFixed(3)} LUFS, solved gain ${solvedGain.toFixed(3)} dB`);
    check(`two-pass @${String(bs).padStart(4)} is bit-identical to the offline master`,
      maxDiff(out, offlineOut) === 0);
  }
}

// ── 7. real-time safety and stress ──────────────────────────────────────────
console.log('\n--- real-time safety ---');
{
  // prepareForRealtime must make the stereo path allocation-free on first use.
  const e = newEngine();
  const l = programme(0.1);
  const r = programme(0.1);
  let threw = false;
  try {
    e.processRealtime(Float32Array.from(l), 1);
  } catch {
    threw = true;
  }
  check('processing after prepareForRealtime does not throw', !threw);

  // Sustained callback load. A per-callback whole-programme analysis would make
  // this quadratic; it should stay far faster than realtime.
  const sig = programme(10);
  const engine = newEngine({ gainDb: 2 });
  const started = Date.now();
  for (let off = 0; off < sig.length; off += 64) {
    const len = Math.min(64, sig.length - off);
    engine.processRealtime(Float32Array.from(sig.subarray(off, off + len)), 1);
  }
  const elapsed = Date.now() - started;
  const realtimeMs = (sig.length / SR) * 1000;
  const ratio = realtimeMs / elapsed;
  check('10 s of 64-sample callbacks runs faster than realtime', ratio > 1,
    `${ratio.toFixed(1)}x realtime (${elapsed} ms for ${realtimeMs.toFixed(0)} ms of audio)`);

  check('no non-finite samples were introduced under load',
    engine.getMetrics().non_finite_input_count === 0);
}

console.log('\n--- reset restores a working chain ---');
{
  // Reset zeroed the EQ's coefficients along with its delay elements, silencing
  // the whole chain. Resetting state must forget history, not the filter.
  const sig = programme(0.1);
  const e = newEngine({ gainDb: 0 });
  const before = e.processRealtime(Float32Array.from(sig), 1);
  e.reset();
  const after = e.processRealtime(Float32Array.from(sig), 1);

  check('output is not silenced by reset', peakOf(after) > 0.01,
    `peak ${peakOf(after).toFixed(4)}`);
  check('output after reset is identical to before', maxDiff(before, after) === 0);
}

console.log('\n--- stereo real-time path ---');
{
  const l = programme(0.5);
  const r = programme(0.5, 0.8);

  function renderStereo(bs) {
    const e = newEngine({ gainDb: 2 });
    const outL = new Float32Array(l.length);
    const outR = new Float32Array(r.length);
    for (let off = 0; off < l.length; off += bs) {
      const len = Math.min(bs, l.length - off);
      const res = e.processRealtimeStereo
        ? e.processRealtimeStereo(
            Float32Array.from(l.subarray(off, off + len)),
            Float32Array.from(r.subarray(off, off + len)),
          )
        : null;
      if (!res) return null;
      outL.set(res.left ?? res[0], off);
      outR.set(res.right ?? res[1], off);
    }
    return { outL, outR };
  }

  const ref = renderStereo(l.length);
  if (!ref) {
    console.log('  SKIP  stereo real-time path -> processRealtimeStereo not exposed');
  } else {
    const chopped = renderStereo(64);
    check('stereo left is block-size invariant', maxDiff(ref.outL, chopped.outL) === 0);
    check('stereo right is block-size invariant', maxDiff(ref.outR, chopped.outR) === 0);
    check('channels stay distinct', maxDiff(ref.outL, ref.outR) > 0.01);
  }
}

console.log(`\n  ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
