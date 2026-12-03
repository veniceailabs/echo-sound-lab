// Mastering engine robustness against pathological input.
//
// The chain is stateful — the compressor, limiter and loudness meter all carry
// state between calls — so a single bad sample is not a local problem. Before
// this suite existed, one NaN contaminated the whole output buffer AND poisoned
// the engine permanently: every subsequent block came back NaN until Reset().
// A single corrupt sample from any upstream source destroyed the rest of a
// master with no indication that anything had gone wrong.
//
// These are the "NaN propagation / Infinity handling / denormal / DC" checks the
// audio science requirements call for.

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

function newEngine() {
  const e = new native.MasteringEngine(SR);
  e.setLUFSTarget(-14);
  e.setLimiterThreshold(-0.3);
  return e;
}

function tone(frames, freq = 440, amp = 0.3) {
  const out = new Float32Array(frames);
  for (let i = 0; i < frames; i++) out[i] = amp * Math.sin((2 * Math.PI * freq * i) / SR);
  return out;
}

const allFinite = (buf) => Array.from(buf).every(Number.isFinite);
const peakOf = (buf) => Array.from(buf).reduce((m, v) => Math.max(m, Math.abs(v)), 0);

// ── NaN and Infinity must not propagate ─────────────────────────────────────
console.log('\n--- a corrupt sample does not contaminate the buffer ---');
{
  for (const [label, value] of [['NaN', NaN], ['+Infinity', Infinity], ['-Infinity', -Infinity]]) {
    const e = newEngine();
    const buf = tone(SR);
    buf[1000] = value;

    const out = e.process(buf);
    check(`${label} does not contaminate the output`, allFinite(out));
    check(`${label} is counted`, e.getMetrics().non_finite_input_count === 1,
      `count=${e.getMetrics().non_finite_input_count}`);
  }
}

console.log('\n--- a corrupt sample does not poison engine state ---');
{
  const e = newEngine();

  const bad = tone(SR);
  bad[100] = NaN;
  bad[200] = Infinity;
  e.process(bad);

  // The decisive check: the engine must still work afterwards. This is what
  // made the original defect destructive rather than merely local.
  const out = e.process(tone(SR));
  check('a clean block after a corrupt block is finite', allFinite(out));
  check('and carries real signal', peakOf(out) > 0.1, `peak ${peakOf(out).toFixed(4)}`);

  const m = e.getMetrics();
  check('loudness metrics recover', Number.isFinite(m.integrated_lufs) && m.integrated_lufs > -60,
    `${m.integrated_lufs.toFixed(2)} LUFS`);
  check('both corrupt samples were counted', m.non_finite_input_count === 2,
    `count=${m.non_finite_input_count}`);
}

console.log('\n--- an all-corrupt block degrades to silence, not to NaN ---');
{
  const e = newEngine();
  const out = e.process(new Float32Array(1024).fill(NaN));
  check('output is finite', allFinite(out));
  check('output is silent', peakOf(out) === 0, `peak ${peakOf(out)}`);
  check('every sample counted', e.getMetrics().non_finite_input_count === 1024,
    `count=${e.getMetrics().non_finite_input_count}`);
}

console.log('\n--- the counter resets with the engine ---');
{
  const e = newEngine();
  const buf = tone(256);
  buf[5] = NaN;
  e.process(buf);
  check('counter is non-zero before reset', e.getMetrics().non_finite_input_count === 1);
  e.reset();
  check('counter is cleared by reset', e.getMetrics().non_finite_input_count === 0);
}

console.log('\n--- clean audio never trips the counter ---');
{
  const e = newEngine();
  e.process(tone(SR));
  check('no false positives on clean signal', e.getMetrics().non_finite_input_count === 0,
    `count=${e.getMetrics().non_finite_input_count}`);
}

// ── stereo path ─────────────────────────────────────────────────────────────
console.log('\n--- the stereo path is guarded too ---');
{
  const e = newEngine();
  const l = tone(SR, 440);
  const r = tone(SR, 441);
  l[500] = NaN;
  r[700] = Infinity;

  const out = e.processStereo(l, r);
  const left = out.left ?? out[0];
  const right = out.right ?? out[1];

  check('left channel is finite', allFinite(left));
  check('right channel is finite', allFinite(right));
  check('both corrupt samples counted', e.getMetrics().non_finite_input_count === 2,
    `count=${e.getMetrics().non_finite_input_count}`);
}

// ── denormals ───────────────────────────────────────────────────────────────
console.log('\n--- denormals do not stall or blow up the chain ---');
{
  const e = newEngine();
  // Values below the normal float range. Untreated denormals can cost orders of
  // magnitude in CPU on some hardware and are a classic real-time hazard.
  const denormal = new Float32Array(SR).fill(1e-38);

  const started = Date.now();
  const out = e.process(denormal);
  const elapsedMs = Date.now() - started;

  check('output is finite', allFinite(out));
  check('output stays near silence', peakOf(out) < 1e-3, `peak ${peakOf(out).toExponential(2)}`);
  // One second of audio should process far faster than realtime; a denormal
  // stall shows up as a dramatic slowdown.
  check('no denormal stall', elapsedMs < 1000, `${elapsedMs} ms for 1 s of audio`);
}

// ── DC ──────────────────────────────────────────────────────────────────────
console.log('\n--- constant DC is handled without instability ---');
{
  const e = newEngine();
  const out = e.process(new Float32Array(SR).fill(0.5));
  check('output is finite', allFinite(out));
  check('output respects the ceiling', peakOf(out) <= 1.0, `peak ${peakOf(out).toFixed(4)}`);
}

// ── silence ─────────────────────────────────────────────────────────────────
console.log('\n--- silence in, silence out ---');
{
  const e = newEngine();
  const out = e.process(new Float32Array(SR));
  check('output is exactly silent', peakOf(out) === 0, `peak ${peakOf(out)}`);
  check('no non-finite values introduced', allFinite(out));
}

// ── empty and tiny buffers ──────────────────────────────────────────────────
console.log('\n--- degenerate buffer sizes are handled ---');
{
  const e = newEngine();
  let ok = true;
  try {
    const empty = e.process(new Float32Array(0));
    ok = empty.length === 0;
  } catch {
    ok = false;
  }
  check('empty buffer returns empty without throwing', ok);

  let tinyOk = true;
  try {
    tinyOk = allFinite(e.process(new Float32Array([0.1])));
  } catch {
    tinyOk = false;
  }
  check('single-sample buffer is handled', tinyOk);
}


// ── whole-programme contract ────────────────────────────────────────────────
console.log('\n--- the engine is a whole-programme processor, and says so ---');
{
  const N = SR; // 1 second

  function renderInBlocks(blockSize) {
    const e = newEngine();
    const sig = tone(N, 440, 0.3);
    const out = new Float32Array(N);
    for (let off = 0; off < N; off += blockSize) {
      const len = Math.min(blockSize, N - off);
      out.set(e.process(Float32Array.from(sig.subarray(off, off + len))), off);
    }
    return { out, engine: e };
  }

  const rms = (a) => Math.sqrt(Array.from(a).reduce((s, v) => s + v * v, 0) / a.length);

  const whole = renderInBlocks(N);
  const chopped = renderInBlocks(64);

  // This is a REAL limitation, pinned deliberately rather than asserted away.
  // The loudness stage solves one gain from the loudness of the buffer it is
  // given; 64 samples is 1.3 ms and BS.1770 needs 400 ms, so short blocks
  // measure noise and apply the wrong gain. Documented on ProcessBlock.
  const wholeRms = rms(whole.out);
  const choppedRms = rms(chopped.out);
  const deltaDb = 20 * Math.log10(choppedRms / wholeRms);

  check('whole-programme render is the reference', wholeRms > 0.05,
    `RMS ${wholeRms.toFixed(4)}`);
  // The limitation is still real, but it is no longer catastrophic. It used to
  // be asserted at more than 3 dB; the loudness solver now estimates its own
  // gain-to-loudness slope, caps each step, and keeps the best point it found,
  // so a nonsense loudness reading from a 1.3 ms block no longer drives a wild
  // makeup gain. The error is around 0.3 dB.
  //
  // What must stay true is that the misuse still CHANGES the result — short
  // blocks are not equivalent to a whole-programme render — and that it is
  // counted rather than left for a caller to discover by ear.
  check('short blocks still differ from a whole-programme render',
    Math.abs(deltaDb) > 0.05, `${deltaDb.toFixed(2)} dB`);

  // The condition must be detectable, not something a caller discovers by ear.
  check('whole-programme call reports no short blocks',
    whole.engine.getMetrics().short_block_call_count === 0);
  check('block-wise misuse is counted',
    chopped.engine.getMetrics().short_block_call_count === Math.ceil(N / 64),
    `${chopped.engine.getMetrics().short_block_call_count} short calls`);

  // A buffer at or above the BS.1770 window must not be flagged.
  const e = newEngine();
  e.process(tone(Math.ceil(SR * 0.4)));
  check('a 400 ms buffer is not flagged as short',
    e.getMetrics().short_block_call_count === 0);
}

console.log('\n--- render determinism ---');
{
  // Identical input must produce an identical render. Anything else makes a
  // master unreproducible and breaks recall of a finished session.
  const sig = tone(SR, 440, 0.3);
  const a = newEngine().process(Float32Array.from(sig));
  const b = newEngine().process(Float32Array.from(sig));

  let identical = a.length === b.length;
  for (let i = 0; identical && i < a.length; i++) if (a[i] !== b[i]) identical = false;
  check('two renders of identical input are bit-identical', identical);
}

console.log(`\n  ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
