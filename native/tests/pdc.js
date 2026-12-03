// Plugin delay compensation.
//
// ARCHITECTURAL NOTE, stated plainly: there is no native processing graph. The
// native side is one fixed serial MasteringEngine, a VocalChain, a Recorder and
// DSP primitives — no tracks, buses, routing or nodes. So this is not
// graph-wide PDC. It is the foundation graph-wide PDC requires: every stage
// declaring its latency, and the delivery path compensating it.
//
// The defect this closes, measured before the fix: every master the engine
// produced was 240 samples (5.02 ms) later than its source AND the same length,
// so 5 ms was truncated off the end. A customer comparing a master against
// their original saw an offset; anyone layering the two got comb filtering.
//
// Latency that is not declared cannot be compensated, which is why declaration
// is the contract rather than a convenience.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const native = require('../build/Release/echo-sound-lab.node');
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

const SR = 48000;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'esl-pdc-'));
const out = (n) => path.join(tmp, n);

/** Deterministic broadband noise: correlation against it is unambiguous. */
function noise(frames, amp = 0.2, seed = 12345) {
  const a = new Float32Array(frames);
  let s = seed;
  for (let i = 0; i < frames; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    a[i] = ((s / 0x7fffffff) * 2 - 1) * amp;
  }
  return a;
}

/** Lag at which `b` best matches `a`, searched over +/- range samples. */
function bestLag(a, b, from = 8000, len = 24000, range = 600) {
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
    if (r > best) {
      best = r;
      lag = l;
    }
  }
  return { lag, r: best };
}

// ── declaration ─────────────────────────────────────────────────────────────
console.log('\n--- every stage declares its latency ---');
{
  const e = new native.MasteringEngine(SR);
  const declared = e.getLatencySamples();

  check('the mastering chain declares a latency', declared > 0, `${declared} samples`);

  // Measured with a tiny impulse and the limiter open, so delay is the only
  // effect: the first non-zero output sample is the bulk latency.
  e.setLimiterThreshold(0);
  e.prepareForRealtime();
  const imp = new Float32Array(4800);
  imp[1000] = 0.01;
  const processed = e.processRealtime(imp, 1);

  let first = -1;
  for (let i = 0; i < processed.length; i++) {
    if (Math.abs(processed[i]) > 1e-9) { first = i; break; }
  }
  check('the declared latency matches the measured bulk delay',
    first - 1000 === declared, `declared ${declared}, measured ${first - 1000}`);

  // The vocal chain is a separate path; a stage claiming zero must actually be
  // zero, or a future graph would mis-align it.
  const v = new native.VocalChain(SR);
  const vOut = v.process(imp);
  let vFirst = -1;
  for (let i = 0; i < vOut.length; i++) {
    if (Math.abs(vOut[i]) > 1e-9) { vFirst = i; break; }
  }
  check('the vocal chain is genuinely zero-latency', vFirst === 1000,
    `first output at ${vFirst}`);
}

console.log('\n--- declared latency is a property of the chain, not the callback ---');
{
  const declared = [];
  for (const sr of [44100, 48000, 96000]) {
    const e = new native.MasteringEngine(sr);
    declared.push({ sr, latency: e.getLatencySamples() });
  }
  check('latency is reported at every sample rate',
    declared.every((d) => d.latency > 0),
    declared.map((d) => `${d.sr}:${d.latency}`).join(' '));

  // The figure must not change with block size — it is a chain property.
  const e = new native.MasteringEngine(SR);
  e.prepareForRealtime();
  const before = e.getLatencySamples();
  for (const bs of [32, 64, 512]) {
    e.processRealtime(noise(bs), 1);
  }
  check('latency is unchanged by processing at mixed block sizes',
    e.getLatencySamples() === before, `${e.getLatencySamples()}`);
}

// ── compensated delivery ────────────────────────────────────────────────────
console.log('\n--- the delivered master is aligned with its source ---');
{
  const N = SR;
  const src = noise(N);
  writeWav(out('src.wav'), [src, src], SR, 24);

  execFileSync(process.execPath,
    [path.join(__dirname, '..', 'master.js'), out('src.wav'), out('mastered.wav'),
     '--lufs', '-20', '--bits', '24'],
    { stdio: 'ignore' });

  const original = readWav(out('src.wav'));
  const mastered = readWav(out('mastered.wav'));

  check('the master is the same length as the source',
    mastered.frames === original.frames,
    `${mastered.frames} vs ${original.frames} — an uncompensated render truncates the tail`);

  const aligned = bestLag(original.planes[0], mastered.planes[0]);
  // A minimum-phase EQ shifts transients by a sample or two; that is what EQ
  // does, and is not bulk latency. The bulk 240 must be gone.
  check('the master is sample-aligned with its source',
    Math.abs(aligned.lag) <= 3,
    `lag ${aligned.lag} samples (was 242 before compensation)`);

  // Contrast: the raw engine output, uncompensated, must still show the delay.
  const e = new native.MasteringEngine(SR);
  e.setLUFSTarget(-20);
  e.setLimiterThreshold(-0.3);
  const raw = e.processStereo(original.planes[0], original.planes[1])[0];
  const rawLag = bestLag(original.planes[0], raw);
  check('the uncompensated engine output still lags by the declared latency',
    Math.abs(rawLag.lag - e.getLatencySamples()) <= 3,
    `lag ${rawLag.lag}, declared ${e.getLatencySamples()}`);
}

console.log('\n--- compensation holds for mono and at other sample rates ---');
{
  for (const [label, channels, sr] of [['mono 48k', 1, 48000], ['stereo 44.1k', 2, 44100]]) {
    const N = sr;
    const src = noise(N, 0.2, 999);
    const planes = channels === 1 ? [src] : [src, src];
    const inPath = out(`in-${label.replace(/[^a-z0-9]/gi, '')}.wav`);
    const outPath = out(`out-${label.replace(/[^a-z0-9]/gi, '')}.wav`);
    writeWav(inPath, planes, sr, 24);

    execFileSync(process.execPath,
      [path.join(__dirname, '..', 'master.js'), inPath, outPath, '--lufs', '-20', '--bits', '24'],
      { stdio: 'ignore' });

    const a = readWav(inPath);
    const b = readWav(outPath);
    check(`${label}: length preserved`, b.frames === a.frames, `${b.frames}`);
    const lag = bestLag(a.planes[0], b.planes[0], 6000, Math.min(20000, N - 8000));
    check(`${label}: aligned`, Math.abs(lag.lag) <= 3, `lag ${lag.lag}`);
  }
}

console.log('\n--- the tail is preserved, not truncated ---');
{
  // Content in the final milliseconds must survive. An uncompensated render
  // drops exactly `latency` samples off the end.
  const N = SR;
  const src = noise(N, 0.05);
  // Loud marker inside the final 240 samples.
  for (let i = N - 200; i < N - 100; i++) src[i] = 0.6 * Math.sin((2 * Math.PI * 1000 * i) / SR);
  writeWav(out('tail.wav'), [src, src], SR, 24);

  execFileSync(process.execPath,
    [path.join(__dirname, '..', 'master.js'), out('tail.wav'), out('tail-out.wav'),
     '--lufs', '-20', '--bits', '24'],
    { stdio: 'ignore' });

  const b = readWav(out('tail-out.wav'));
  let tailPeak = 0;
  for (let i = N - 250; i < N - 50; i++) tailPeak = Math.max(tailPeak, Math.abs(b.planes[0][i]));
  check('audio in the final 5 ms survives the render', tailPeak > 0.05,
    `tail peak ${tailPeak.toFixed(4)}`);
}

// ── real-time path ──────────────────────────────────────────────────────────
console.log('\n--- the real-time path declares latency it cannot remove ---');
{
  // Live monitoring cannot undo lookahead; the host compensates using the
  // declared figure. What matters is that the figure is correct and stable.
  const e = new native.MasteringEngine(SR);
  e.setLimiterThreshold(0);
  e.prepareForRealtime();
  const declared = e.getLatencySamples();

  const N = 9600;
  const imp = new Float32Array(N);
  imp[2000] = 0.01;

  for (const bs of [32, 64, 128, 512]) {
    const eng = new native.MasteringEngine(SR);
    eng.setLimiterThreshold(0);
    eng.prepareForRealtime();
    const res = new Float32Array(N);
    for (let off = 0; off < N; off += bs) {
      const len = Math.min(bs, N - off);
      res.set(eng.processRealtime(Float32Array.from(imp.subarray(off, off + len)), 1), off);
    }
    let first = -1;
    for (let i = 0; i < N; i++) {
      if (Math.abs(res[i]) > 1e-9) { first = i; break; }
    }
    check(`bs=${String(bs).padStart(3)}: latency is exactly the declared figure`,
      first - 2000 === declared, `measured ${first - 2000}, declared ${declared}`);
  }
}

fs.rmSync(tmp, { recursive: true, force: true });

console.log(`\n  ${passed} passed, ${failed} failed\n`);
console.log('  SCOPE: this covers latency declaration and delivery-path');
console.log('  compensation for the single serial chain that exists today.');
console.log('  Graph-wide PDC across tracks, buses and plugin slots is NOT');
console.log('  covered, because no native graph exists yet.\n');

if (failed > 0) process.exit(1);
