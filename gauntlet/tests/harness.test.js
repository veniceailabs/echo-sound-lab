// Tests for the gauntlet harness MECHANICS.
//
// These prove the evaluation apparatus is trustworthy. They prove nothing at
// all about whether Echo makes good mix decisions — the signals here are
// generated, and a generated signal has no opinion about music. Per the
// gauntlet rules, synthetic material never counts as commercial evidence.
//
//   node gauntlet/tests/harness.test.js

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const { writeWav } = require(path.join(__dirname, '..', '..', 'native', 'lib', 'wav.js'));
const measure = require('../lib/measure');
const { levelMatchSet, measureOffsetSamples, applyGain } = require('../lib/levelMatch');
const { assignBlindLabels, writeBlindSet, unblind, SCORE_FIELDS, PAY_QUESTION } = require('../lib/blind');

let passed = 0;
let failed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed++;
  } catch (err) {
    failed++;
    failures.push(`${name}\n    ${err.message}`);
  }
}

const SR = 48000;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gauntlet-test-'));

// ── signal generators with known properties ─────────────────────────────────

function noise(n, amp = 0.2, seed = 1) {
  let s = seed;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    out[i] = (s / 0x7fffffff * 2 - 1) * amp;
  }
  return out;
}

function tone(n, freq, amp = 0.5) {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = amp * Math.sin((2 * Math.PI * freq * i) / SR);
  return out;
}

function shifted(plane, samples) {
  const out = new Float32Array(plane.length);
  for (let i = 0; i < plane.length; i++) {
    const j = i - samples;
    out[i] = j >= 0 && j < plane.length ? plane[j] : 0;
  }
  return out;
}

function writeTmp(name, planes, bits = 24) {
  const p = path.join(tmp, name);
  writeWav(p, planes, SR, bits);
  return p;
}

// ── metric battery: signals whose answers are known in advance ──────────────

test('sample peak of a 0.5 amplitude tone is -6.02 dBFS', () => {
  const db = measure.samplePeakDbfs([tone(SR, 1000, 0.5)]);
  assert.ok(Math.abs(db - -6.0206) < 0.01, `got ${db}`);
});

test('RMS of a full-scale sine is -3.01 dBFS below its peak', () => {
  const p = [tone(SR, 1000, 1.0)];
  const crest = measure.samplePeakDbfs(p) - measure.rmsDbfs(p);
  assert.ok(Math.abs(crest - 3.0103) < 0.02, `crest ${crest}`);
});

test('crest factor of noise exceeds that of a sine', () => {
  const sine = measure.crestFactorDb([tone(SR * 2, 440, 0.5)]);
  const rand = measure.crestFactorDb([noise(SR * 2, 0.5)]);
  assert.ok(rand > sine + 1.5, `noise ${rand} vs sine ${sine}`);
});

test('DC offset is detected and signed correctly', () => {
  const n = SR;
  const p = new Float32Array(n);
  for (let i = 0; i < n; i++) p[i] = 0.1 + 0.2 * Math.sin((2 * Math.PI * 100 * i) / SR);
  const dc = measure.dcOffset([p]);
  assert.ok(Math.abs(dc[0] - 0.1) < 0.005, `got ${dc[0]}`);
});

test('clean signal reports no clipping runs', () => {
  const { runs } = measure.clippingRuns([tone(SR, 200, 0.5)]);
  assert.strictEqual(runs, 0);
});

test('flat-topped signal reports clipping runs', () => {
  const p = tone(SR, 200, 2.0);
  for (let i = 0; i < p.length; i++) p[i] = Math.max(-1, Math.min(1, p[i]));
  const { runs, longestRun } = measure.clippingRuns([p]);
  assert.ok(runs > 100, `runs ${runs}`);
  assert.ok(longestRun >= 3, `longest ${longestRun}`);
});

test('identical channels correlate at +1, inverted at -1', () => {
  const l = noise(SR, 0.3);
  const r = new Float32Array(l.length);
  for (let i = 0; i < l.length; i++) r[i] = -l[i];
  assert.ok(Math.abs(measure.stereoCorrelation([l, l]) - 1) < 1e-6);
  assert.ok(Math.abs(measure.stereoCorrelation([l, r]) + 1) < 1e-6);
});

test('spectral balance puts a 100 Hz tone in the bass band', () => {
  const bands = measure.spectralBalance(tone(SR * 2, 100, 0.5), SR);
  assert.ok(bands.bass > 0.8, `bass share ${bands.bass}`);
  assert.ok(bands.brilliance < 0.01, `brilliance share ${bands.brilliance}`);
});

test('spectral balance puts a 10 kHz tone in the brilliance band', () => {
  const bands = measure.spectralBalance(tone(SR * 2, 10000, 0.5), SR);
  assert.ok(bands.brilliance > 0.8, `brilliance share ${bands.brilliance}`);
  assert.ok(bands.bass < 0.01, `bass share ${bands.bass}`);
});

test('spectral band shares sum to 1', () => {
  const bands = measure.spectralBalance(noise(SR * 2, 0.3), SR);
  const sum = Object.values(bands).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sum - 1) < 1e-9, `sum ${sum}`);
});

test('macro dynamics separates a steady signal from a swinging one', () => {
  const n = SR * 8;
  const steady = new Float32Array(n);
  const swinging = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const carrier = Math.sin((2 * Math.PI * 300 * i) / SR);
    steady[i] = 0.4 * carrier;
    // 20 dB swing between loud and quiet halves.
    swinging[i] = (t % 4 < 2 ? 0.4 : 0.04) * carrier;
  }
  const a = measure.macroDynamicsDb(steady, SR);
  const b = measure.macroDynamicsDb(swinging, SR);
  assert.ok(a < 1, `steady spread ${a}`);
  assert.ok(b > 15, `swinging spread ${b}`);
});

// ── independence: the evaluator must not be Echo ────────────────────────────

test('measure.js does not import Echo DSP or metering', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'measure.js'), 'utf8');
  for (const forbidden of ['lufsMetering', 'audioEngine', 'mastering-engine', 'echo-sound-lab']) {
    assert.ok(!src.includes(forbidden), `measure.js references ${forbidden}`);
  }
});

test('loudness comes from ffmpeg, or honestly reports it cannot', () => {
  const f = writeTmp('loud.wav', [tone(SR * 3, 1000, 0.5), tone(SR * 3, 1000, 0.5)]);
  const l = measure.loudness(f);
  if (!l.available) {
    assert.ok(typeof l.reason === 'string' && l.reason.length > 0, 'unavailable without a reason');
    return;
  }
  // A 1 kHz sine at -6 dBFS in both channels: K-weighting is ~0 dB at 1 kHz and
  // the stereo weighted sum adds 3.01 dB, so integrated lands near -6 LUFS.
  assert.ok(Math.abs(l.integratedLufs - -6) < 1.5, `got ${l.integratedLufs} LUFS`);
});

test('a 3 dB level change moves measured loudness by 3 LU', () => {
  const base = [noise(SR * 4, 0.25, 3), noise(SR * 4, 0.25, 9)];
  const a = measure.loudness(writeTmp('lvl_a.wav', base));
  const b = measure.loudness(writeTmp('lvl_b.wav', applyGain(base, -3)));
  if (!a.available || !b.available) return; // no ffmpeg; covered by the test above
  const delta = a.integratedLufs - b.integratedLufs;
  assert.ok(Math.abs(delta - 3) < 0.2, `delta ${delta} LU`);
});

// ── level matching ──────────────────────────────────────────────────────────

const haveFfmpeg = measure.loudness(writeTmp('probe.wav', [noise(SR, 0.3)])).available;

test('level matching brings differing renders to a common loudness', function () {
  if (!haveFfmpeg) return;
  const quiet = [noise(SR * 4, 0.05, 11), noise(SR * 4, 0.05, 12)];
  const loud = applyGain(quiet, 9);
  const qf = writeTmp('match_quiet.wav', quiet);
  const lf = writeTmp('match_loud.wav', loud);

  const out = fs.mkdtempSync(path.join(tmp, 'match-'));
  const res = levelMatchSet([{ label: 'RAW', file: qf }, { label: 'ECHO', file: lf }], out);
  assert.ok(!res.error, res.error);

  for (const m of res.matched) {
    assert.ok(m.matchErrorLu !== null, `${m.label} not verified`);
    assert.ok(Math.abs(m.matchErrorLu) < 0.15, `${m.label} match error ${m.matchErrorLu} LU`);
  }
});

test('level matching only ever attenuates, so it cannot clip a loud master', () => {
  if (!haveFfmpeg) return;
  const quiet = [noise(SR * 4, 0.05, 21)];
  const loud = applyGain(quiet, 9);
  const out = fs.mkdtempSync(path.join(tmp, 'atten-'));
  const res = levelMatchSet(
    [{ label: 'RAW', file: writeTmp('att_q.wav', quiet) }, { label: 'ECHO', file: writeTmp('att_l.wav', loud) }],
    out,
  );
  assert.ok(!res.error, res.error);
  for (const m of res.matched) assert.ok(m.comparisonGainDb <= 1e-9, `${m.label} gained ${m.comparisonGainDb} dB`);
});

test('level matching leaves the production renders untouched', () => {
  if (!haveFfmpeg) return;
  const planes = [noise(SR * 4, 0.2, 31)];
  const prod = writeTmp('production.wav', planes);
  const before = fs.readFileSync(prod);
  const out = fs.mkdtempSync(path.join(tmp, 'untouched-'));
  levelMatchSet(
    [{ label: 'RAW', file: prod }, { label: 'ECHO', file: writeTmp('production_b.wav', applyGain(planes, 5)) }],
    out,
  );
  assert.ok(before.equals(fs.readFileSync(prod)), 'production render was modified');
});

test('level matching refuses to guess when loudness cannot be measured', () => {
  // A file ffmpeg cannot decode must produce an error, never a fabricated match.
  const broken = path.join(tmp, 'broken.wav');
  fs.writeFileSync(broken, Buffer.from('not a wav file at all'));
  let res;
  try {
    res = levelMatchSet([{ label: 'RAW', file: broken }], fs.mkdtempSync(path.join(tmp, 'refuse-')));
  } catch (err) {
    return; // readWav rejecting it outright is an equally honest refusal
  }
  assert.ok(res.error, 'accepted an unmeasurable file');
  assert.strictEqual(res.matched.length, 0);
});

test('applyGain scales by exactly the requested decibels', () => {
  const [out] = applyGain([tone(1000, 1000, 0.5)], -6.0206);
  assert.ok(Math.abs(Math.max(...out.map(Math.abs)) - 0.25) < 1e-4);
});

// ── alignment ───────────────────────────────────────────────────────────────

test('a known 300-sample delay is recovered from broadband material', () => {
  const src = [noise(SR * 4, 0.3, 41)];
  const del = [shifted(src[0], 300)];
  const r = measureOffsetSamples(src, del, SR);
  assert.ok(r.reliable, `unreliable: ${r.reason}`);
  assert.strictEqual(r.lag, 300, `lag ${r.lag}`);  // positive lag = b delayed
});

test('an unshifted copy reports zero lag', () => {
  const src = [noise(SR * 4, 0.3, 43)];
  const r = measureOffsetSamples(src, [Float32Array.from(src[0])], SR);
  assert.ok(r.reliable);
  assert.strictEqual(r.lag, 0);
});

test('level differences do not confuse the lag estimate', () => {
  const src = [noise(SR * 4, 0.3, 47)];
  const quieter = applyGain([shifted(src[0], 120)], -12);
  const r = measureOffsetSamples(src, quieter, SR);
  assert.ok(r.reliable);
  assert.strictEqual(r.lag, 120);
});

test('periodic material is reported as ambiguous, not as a confident offset', () => {
  // A sustained tone matches itself a period away. The harness must refuse to
  // name an offset here rather than emit a plausible-looking wrong number.
  const src = [tone(SR * 4, 220, 0.5)];
  const r = measureOffsetSamples(src, [shifted(src[0], 50)], SR);
  assert.ok(!r.reliable, `claimed a reliable lag of ${r.lag} on a pure tone`);
  assert.ok(r.ambiguous, 'did not flag ambiguity');
  // Either guard is sufficient: rival peaks at unrelated lags, or the source
  // matching itself at the winning lag.
  assert.ok(r.rivalPeaks > 0 || r.selfSimilarityAtLag > 0.5,
    `neither guard fired (rivals ${r.rivalPeaks}, self-similarity ${r.selfSimilarityAtLag})`);
});

test('high correlation alone is not accepted as reliability', () => {
  const src = [tone(SR * 4, 220, 0.5)];
  const r = measureOffsetSamples(src, [shifted(src[0], 50)], SR);
  assert.ok(r.correlation > 0.9, `correlation ${r.correlation}`);
  assert.ok(!r.reliable, 'a strong but ambiguous peak was treated as reliable');
});

// ── defect detection ────────────────────────────────────────────────────────

test('technicalDefects flags a clipped render', () => {
  const clipped = tone(SR * 2, 200, 2.0);
  for (let i = 0; i < clipped.length; i++) clipped[i] = Math.max(-1, Math.min(1, clipped[i]));
  const echo = measure.measureFile('clipped.wav', { planes: [clipped], sampleRate: SR });
  const source = measure.measureFile('src.wav', { planes: [tone(SR * 2, 200, 0.5)], sampleRate: SR });
  const defects = measure.technicalDefects(echo, source);
  assert.ok(defects.some((d) => /CLIP/i.test(d.code)), JSON.stringify(defects));
});

test('technicalDefects flags DC offset', () => {
  const n = SR * 2;
  const p = new Float32Array(n);
  for (let i = 0; i < n; i++) p[i] = 0.15 + 0.3 * Math.sin((2 * Math.PI * 300 * i) / SR);
  const echo = measure.measureFile('dc.wav', { planes: [p], sampleRate: SR });
  const source = measure.measureFile('src.wav', { planes: [tone(n, 300, 0.3)], sampleRate: SR });
  const defects = measure.technicalDefects(echo, source);
  assert.ok(defects.some((d) => /DC/i.test(d.code)), JSON.stringify(defects));
});

test('a clean render reports no technical defects', () => {
  const source = measure.measureFile('src.wav', { planes: [noise(SR * 2, 0.2, 51), noise(SR * 2, 0.2, 52)], sampleRate: SR });
  const echo = measure.measureFile('echo.wav', { planes: applyGain(source.planes ?? [noise(SR * 2, 0.2, 51), noise(SR * 2, 0.2, 52)], -1), sampleRate: SR });
  assert.deepStrictEqual(measure.technicalDefects(echo, source), []);
});

test('diffAgainstSource reports the direction of a spectral change', () => {
  const dark = measure.measureFile('dark.wav', { planes: [tone(SR * 2, 100, 0.5)], sampleRate: SR });
  const bright = measure.measureFile('bright.wav', { planes: [tone(SR * 2, 10000, 0.5)], sampleRate: SR });
  const d = measure.diffAgainstSource(bright, dark);
  assert.ok(d.spectralDeltaDb.brilliance > 10, `brilliance delta ${d.spectralDeltaDb.brilliance}`);
  assert.ok(d.spectralDeltaDb.bass < -10, `bass delta ${d.spectralDeltaDb.bass}`);
});

// ── blinding ────────────────────────────────────────────────────────────────

// Real files, because writeBlindSet copies them to neutral, label-named
// destinations — which is exactly the behaviour these tests must exercise.
const entries = [
  { role: 'RAW', comparisonFile: writeTmp('RAW_LEVEL_MATCHED.wav', [noise(SR, 0.2, 61)]) },
  { role: 'ECHO', comparisonFile: writeTmp('ECHO_LEVEL_MATCHED.wav', [noise(SR, 0.2, 62)]) },
  { role: 'REFERENCE', comparisonFile: writeTmp('REFERENCE_LEVEL_MATCHED.wav', [noise(SR, 0.2, 63)]) },
];

test('every entry gets exactly one distinct label', () => {
  const a = assignBlindLabels(entries);
  assert.strictEqual(a.length, 3);
  assert.strictEqual(new Set(a.map((x) => x.label)).size, 3);
  assert.deepStrictEqual(new Set(a.map((x) => x.role)), new Set(['RAW', 'ECHO', 'REFERENCE']));
});

test('unseeded assignment is not a fixed order', () => {
  // 200 draws of 3 items: seeing only one arrangement would mean it is not random.
  const seen = new Set();
  for (let i = 0; i < 200; i++) seen.add(assignBlindLabels(entries).map((x) => x.role).join(''));
  assert.ok(seen.size > 1, 'blind assignment produced a constant order');
});

test('the score sheet does not reveal any role', () => {
  const out = fs.mkdtempSync(path.join(tmp, 'blind-'));
  const { sheetPath, keyPath } = writeBlindSet(assignBlindLabels(entries), out, 'T1');
  const sheetText = fs.readFileSync(sheetPath, 'utf8');
  for (const role of ['RAW', 'ECHO', 'REFERENCE', 'LEVEL_MATCHED']) {
    assert.ok(!sheetText.includes(role), `score sheet leaks "${role}"`);
  }
  // The files the evaluator is pointed at must exist and be neutrally named.
  for (const e of JSON.parse(sheetText).entries) {
    assert.ok(fs.existsSync(path.join(out, e.file)), `missing blind file ${e.file}`);
    assert.ok(/^T1_[A-E]\.wav$/.test(e.file), `non-neutral filename ${e.file}`);
  }
  assert.ok(fs.readFileSync(keyPath, 'utf8').includes('ECHO'), 'key is missing the mapping');
  assert.notStrictEqual(sheetPath, keyPath);
});

test('the score sheet carries every scoring dimension and the pay question', () => {
  const out = fs.mkdtempSync(path.join(tmp, 'sheet-'));
  const { sheetPath } = writeBlindSet(assignBlindLabels(entries), out, 'T2');
  const sheet = JSON.parse(fs.readFileSync(sheetPath, 'utf8'));
  for (const e of sheet.entries) {
    for (const f of SCORE_FIELDS) assert.ok(f.key in e.scores, `missing ${f.key}`);
    assert.ok(PAY_QUESTION.key in e, 'missing the pay question');
  }
});

test('unblinding an unscored sheet is refused', () => {
  const out = fs.mkdtempSync(path.join(tmp, 'unscored-'));
  const { sheetPath, keyPath } = writeBlindSet(assignBlindLabels(entries), out, 'T3');
  const r = unblind(sheetPath, keyPath);
  assert.strictEqual(r.complete, false);
  assert.ok(r.reason, 'no reason given');
  assert.ok(!r.results, 'revealed roles for an unscored sheet');
});

test('unblinding a scored sheet restores the correct roles', () => {
  const out = fs.mkdtempSync(path.join(tmp, 'scored-'));
  const assignment = assignBlindLabels(entries);
  const { sheetPath, keyPath } = writeBlindSet(assignment, out, 'T4');
  const sheet = JSON.parse(fs.readFileSync(sheetPath, 'utf8'));
  for (const e of sheet.entries) {
    e[PAY_QUESTION.key] = 'yes';
    e.scores.overallPreference = 4;
  }
  fs.writeFileSync(sheetPath, JSON.stringify(sheet, null, 2));

  const r = unblind(sheetPath, keyPath);
  assert.ok(r.complete);
  const expected = new Map(assignment.map((a) => [a.label, a.role]));
  for (const res of r.results) assert.strictEqual(res.role, expected.get(res.label));
});

test('a partially scored sheet is reported incomplete, naming the gaps', () => {
  const out = fs.mkdtempSync(path.join(tmp, 'partial-'));
  const { sheetPath, keyPath } = writeBlindSet(assignBlindLabels(entries), out, 'T5');
  const sheet = JSON.parse(fs.readFileSync(sheetPath, 'utf8'));
  sheet.entries[0][PAY_QUESTION.key] = 'no';
  fs.writeFileSync(sheetPath, JSON.stringify(sheet, null, 2));
  const r = unblind(sheetPath, keyPath);
  assert.strictEqual(r.complete, false);
  assert.strictEqual(r.incompleteLabels.length, 2);
});

// ── the harness must never award quality on its own ─────────────────────────

test('no module exports a function that grades a mix', () => {
  const banned = /\b(qualityScore|gradeMix|isGoodMix|overallQuality|mixScore)\b/;
  for (const f of ['measure.js', 'levelMatch.js', 'blind.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'lib', f), 'utf8');
    assert.ok(!banned.test(src), `${f} defines a quality verdict`);
  }
});

test('fixtures manifest states that synthetic audio is not commercial evidence', () => {
  const m = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures.json'), 'utf8'));
  assert.strictEqual(m.slots.length, 10);
  assert.ok(/do NOT count/i.test(m.description), 'manifest does not exclude synthetic audio');
  assert.ok(m.rightsPolicy && m.rightsPolicy.length > 40, 'no rights policy');
  for (const s of m.slots) {
    assert.ok(['MISSING_SOURCE', 'READY', 'SYNTHETIC_ONLY'].includes(s.status), `${s.id} bad status`);
    if (s.status === 'READY') assert.ok(s.provenance, `${s.id} is READY without provenance`);
  }
});

// ── report ──────────────────────────────────────────────────────────────────

fs.rmSync(tmp, { recursive: true, force: true });

console.log(`\ngauntlet harness: ${passed} passed, ${failed} failed`);
if (!haveFfmpeg) {
  console.log('  NOTE: ffmpeg unavailable — loudness and level-matching tests were skipped.');
}
for (const f of failures) console.log(`\n  FAIL: ${f}`);
console.log('');
process.exit(failed === 0 ? 0 : 1);
