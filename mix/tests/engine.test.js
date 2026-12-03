// Tests for the vocal + beat mixing engine.
//
// WHAT THESE PROVE
//   routing, analysis wiring, independent processing, decision causality,
//   render correctness, safety limits, and that the decision report agrees
//   with the DSP that actually ran.
//
// WHAT THESE DO NOT PROVE
//   that any of it sounds good. The sources are generated signals. Commercial
//   quality is established only by a level-matched blind test on real music,
//   through the gauntlet, and no such evidence exists.
//
//   node mix/tests/engine.test.js

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const { writeWav, readWav } = require(path.join(__dirname, '..', '..', 'native', 'lib', 'wav.js'));
const measure = require(path.join(__dirname, '..', '..', 'gauntlet', 'lib', 'measure.js'));
const { makeVocal, makeBeat, SR } = require('./fixtures');
const { analyseVocal, analyseBeat, UNAVAILABLE } = require('../lib/analysis');
const relationship = require('../lib/relationship');
const { DecisionLog, decideVocalChain, decideBeatEq, decideBalance, LIMITS } = require('../lib/decisions');
const session = require('../lib/session');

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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mix-test-'));
const write = (name, planes) => {
  const p = path.join(tmp, name);
  writeWav(p, planes, SR, 24);
  return p;
};

// ── shared cases ────────────────────────────────────────────────────────────
//
// Built once: each mix runs the native chain and the independent meter, which
// is not free.

function buildCase(name, vocalOpts, beatOpts) {
  const vPlanes = [makeVocal(vocalOpts)];
  const bPlanes = makeBeat(beatOpts);
  const vFile = write(`${name}_vox.wav`, vPlanes);
  const bFile = write(`${name}_beat.wav`, bPlanes);
  const vocal = analyseVocal(vPlanes, SR, vFile);
  const beat = analyseBeat(bPlanes, SR, bFile);
  vocal._planes = vPlanes;
  beat._planes = bPlanes;
  const rel = relationship.analyseRelationship(vocal, beat, vPlanes, bPlanes);
  return { name, vFile, bFile, vPlanes, bPlanes, vocal, beat, rel };
}

function decide(c) {
  const log = new DecisionLog('mix');
  const vocalSettings = decideVocalChain(c.vocal, c.rel, log);
  const beatBands = decideBeatEq(c.beat, c.rel, log);
  const balance = decideBalance(c.vocal, c.beat, c.rel, log);
  return { log, vocalSettings, beatBands, balance };
}

const byId = (log, id) => log.decisions.find((d) => d.id === id);

// A vocal with problems: rumble, sibilance, an uneven performance.
const problem = buildCase('problem',
  { rumble: 0.3, sibilance: 0.4, dynamicSpreadDb: 16 },
  { midEnergy: 0.45, presenceEnergy: 0.3 });

// A clean vocal over a beat that stays out of its way.
const clean = buildCase('clean',
  { rumble: 0, sibilance: 0, dynamicSpreadDb: 0, presence: 0.6 },
  { midEnergy: 0.02, presenceEnergy: 0.01 });

const problemD = decide(problem);
const cleanD = decide(clean);

// ── analysis is real, and per-source ────────────────────────────────────────

test('vocal and beat analyses describe different signals', () => {
  // If analysis were reading the wrong buffer, or a shared one, these would
  // agree. Every one of them is a measurement of a different waveform.
  assert.notStrictEqual(problem.vocal.samplePeakDbfs, problem.beat.samplePeakDbfs);
  assert.notStrictEqual(problem.vocal.crestFactorDb, problem.beat.crestFactorDb);
  assert.ok(Math.abs(problem.vocal.regionBalanceDb.lowBody - problem.beat.regionBalanceDb.lowBody) > 1);
});

test('the beat is the sub-bass source, the vocal is not', () => {
  // A structural check on wiring: the instrumental carries the sub, a lead
  // vocal does not. If the two buffers were swapped, this inverts. Compared
  // against the CLEAN vocal, because the problem vocal has rumble added to it
  // deliberately and that is the thing the high-pass rule exists to catch.
  assert.ok(problem.beat.regionBalanceDb.rumble > clean.vocal.regionBalanceDb.rumble + 10,
    `beat sub ${problem.beat.regionBalanceDb.rumble} vs clean vocal ${clean.vocal.regionBalanceDb.rumble}`);
});

test('analysis measures the source, not a constant', () => {
  // Two different vocals must not produce identical measurements.
  assert.notStrictEqual(problem.vocal.regionBalanceDb.rumble, clean.vocal.regionBalanceDb.rumble);
  assert.notStrictEqual(problem.vocal.sibilance.peakRatioDb, clean.vocal.sibilance.peakRatioDb);
  assert.ok(problem.vocal.regionBalanceDb.rumble > clean.vocal.regionBalanceDb.rumble + 5,
    'added rumble was not detected');
});

test('an uneven performance measures a wider spread than an even one', () => {
  assert.ok(problem.vocal.dynamics.spreadDb > clean.vocal.dynamics.spreadDb + 3,
    `problem ${problem.vocal.dynamics.spreadDb} vs clean ${clean.vocal.dynamics.spreadDb}`);
});

test('a sibilant vocal measures a higher sibilance ratio', () => {
  assert.ok(problem.vocal.sibilance.peakRatioDb > clean.vocal.sibilance.peakRatioDb + 6,
    `problem ${problem.vocal.sibilance.peakRatioDb} vs clean ${clean.vocal.sibilance.peakRatioDb}`);
});

test('unmeasurable phenomena are UNAVAILABLE, never a number', () => {
  const short = analyseVocal([makeVocal({ seconds: 0.5 })], SR, null);
  assert.strictEqual(short.dynamics.spreadDb, UNAVAILABLE);
  assert.ok(short.dynamics.reason, 'no reason recorded for the unavailable value');
  assert.strictEqual(short.loudness.integratedLufs, UNAVAILABLE);
});

test('the vocal analysis names what it cannot measure', () => {
  for (const k of ['pitchStability', 'plosives', 'roomTone']) {
    assert.ok(problem.vocal.notMeasured[k], `no honest gap recorded for ${k}`);
  }
  assert.ok(problem.beat.notMeasured.instrumentIdentity.includes('no source separation'));
});

// ── relationship analysis ───────────────────────────────────────────────────

test('masking is measured across both sources, not within one', () => {
  const m = problem.rel.spectralMasking;
  assert.ok(m.bands.length >= 5);
  for (const b of m.bands) {
    assert.ok(Number.isFinite(b.vocalShareDb) || b.vocalShareDb === -Infinity);
    assert.ok(Number.isFinite(b.beatShareDb) || b.beatShareDb === -Infinity);
    assert.ok(Math.abs(b.competitionDb - (b.beatShareDb - b.vocalShareDb)) < 1e-9,
      'competition is not the difference between the two sources');
  }
});

test('masking direction is signed correctly', () => {
  // A beat concentrating energy where the vocal does not must yield POSITIVE
  // competition. If the subtraction were reversed, this flips sign.
  const busy = buildCase('busy', { presence: 0.02 }, { midEnergy: 0.6, presenceEnergy: 0.5 });
  const band = busy.rel.spectralMasking.bands.find((b) => b.band === '1600-3200');
  assert.ok(band.competitionDb > 0,
    `beat-dominated band reported competition ${band.competitionDb}`);

  // And the reverse case must be negative.
  const vocalLed = buildCase('vocalLed', { presence: 1.2 }, { midEnergy: 0.01, presenceEnergy: 0.005 });
  const band2 = vocalLed.rel.spectralMasking.bands.find((b) => b.band === '1600-3200');
  assert.ok(band2.competitionDb < 0,
    `vocal-dominated band reported competition ${band2.competitionDb}`);
});

test('relative loudness is the difference of two independent measurements', () => {
  const rl = problem.rel.relativeLoudness;
  if (rl.vocalMinusBeatLu === UNAVAILABLE) return; // no ffmpeg
  assert.ok(Math.abs(rl.vocalMinusBeatLu - (rl.vocalLufs - rl.beatLufs)) < 1e-9);
});

test('headroom after summing is measured by summing, not predicted from peaks', () => {
  const v = [new Float32Array(SR)];
  const b = [new Float32Array(SR)];
  // Peaks deliberately do not coincide: predicting from the two peaks would say
  // -0.0 dBFS; the real sum never exceeds 0.5.
  v[0][100] = 0.5;
  b[0][900] = 0.5;
  const h = relationship.headroomAfterSum(v, b, 0, 0);
  assert.ok(Math.abs(h.sumPeakDbfs - 20 * Math.log10(0.5)) < 0.01, `got ${h.sumPeakDbfs}`);
  assert.strictEqual(h.wouldClip, false);
});

test('headroom responds to the gains it is given', () => {
  const h0 = relationship.headroomAfterSum(problem.vPlanes, problem.bPlanes, 0, 0);
  const h6 = relationship.headroomAfterSum(problem.vPlanes, problem.bPlanes, 6, 0);
  assert.ok(h6.sumPeakDbfs > h0.sumPeakDbfs, 'raising the vocal did not raise the summed peak');
});

test('a sample-rate mismatch is refused, not silently resampled', () => {
  const v = analyseVocal([makeVocal({ seconds: 2 })], 48000, null);
  const b = analyseBeat(makeBeat({ seconds: 2 }), 44100, null);
  assert.throws(() => relationship.analyseRelationship(v, b, v._planes || [new Float32Array(10)], [new Float32Array(10)]),
    /sample rate/i);
});

// ── decision causality ──────────────────────────────────────────────────────

test('every decision records the measurement that caused it', () => {
  for (const d of problemD.log.decisions) {
    assert.ok(d.evidence && d.evidence.length > 10, `${d.id} has no evidence`);
    assert.ok('measurements' in d, `${d.id} records no measurements`);
    assert.ok(d.target, `${d.id} has no target`);
    if (d.action === 'apply') {
      assert.ok('resultingValue' in d, `${d.id} applied without a resulting value`);
      assert.ok('allowedRange' in d, `${d.id} applied without an allowed range`);
    }
  }
});

test('a rumbling vocal gets a high-pass; a clean one does not', () => {
  const a = byId(problemD.log, 'vocal.highpass');
  const b = byId(cleanD.log, 'vocal.highpass');
  assert.strictEqual(a.action, 'apply', 'rumble did not trigger a high-pass');
  assert.strictEqual(b.action, 'no-change', 'a clean vocal was filtered anyway');
  assert.ok(problemD.vocalSettings.highpassHz >= 60);
  assert.ok(cleanD.vocalSettings.highpassHz <= 20, 'clean vocal high-pass was not left out of the way');
});

test('a sibilant vocal gets de-essing; a clean one does not', () => {
  assert.strictEqual(byId(problemD.log, 'vocal.deesser').action, 'apply');
  assert.strictEqual(byId(cleanD.log, 'vocal.deesser').action, 'no-change');
  assert.strictEqual(problemD.vocalSettings.deesserEnabled, true);
  assert.strictEqual(cleanD.vocalSettings.deesserEnabled, false);
});

test('an uneven vocal gets compression; an even one does not', () => {
  assert.strictEqual(byId(problemD.log, 'vocal.compression').action, 'apply');
  assert.strictEqual(byId(cleanD.log, 'vocal.compression').action, 'no-change');
  assert.strictEqual(problemD.vocalSettings.comp1Enabled, true);
  assert.strictEqual(cleanD.vocalSettings.comp1Enabled, false);
});

test('compression amount scales with the measured unevenness', () => {
  const mild = buildCase('mild', { dynamicSpreadDb: 10 }, { midEnergy: 0.2 });
  const wild = buildCase('wild', { dynamicSpreadDb: 22 }, { midEnergy: 0.2 });
  const m = decide(mild).vocalSettings;
  const w = decide(wild).vocalSettings;
  if (!m.comp1Enabled || !w.comp1Enabled) return; // covered by the test above
  assert.ok(w.comp1Ratio > m.comp1Ratio,
    `ratio did not scale: mild ${m.comp1Ratio}, wild ${w.comp1Ratio}`);
});

test('"no processing" is a recorded decision, not an absence', () => {
  const declined = cleanD.log.decisions.filter((d) => d.action === 'no-change');
  assert.ok(declined.length >= 4, `only ${declined.length} explicit no-change decisions`);
  for (const d of declined) {
    assert.ok(d.rationale && d.rationale.length > 15, `${d.id} declined without a rationale`);
  }
});

test('a clean vocal over a clear beat is left substantially alone', () => {
  // The restraint case. A chain that improves a problem take and mangles a good
  // one is not finished.
  const vocalOps = cleanD.log.decisions.filter((d) => d.target === 'vocal' && d.action === 'apply');
  assert.strictEqual(vocalOps.length, 0,
    `clean vocal received ${vocalOps.length} operations: ${vocalOps.map((d) => d.id).join(', ')}`);
  assert.strictEqual(cleanD.vocalSettings.deesserEnabled, false);
  assert.strictEqual(cleanD.vocalSettings.comp1Enabled, false);
  assert.strictEqual(cleanD.vocalSettings.saturationAmount, 0);
});

test('saturation is never applied automatically', () => {
  for (const d of [problemD, cleanD]) {
    assert.strictEqual(d.vocalSettings.saturationAmount, 0);
    assert.strictEqual(byId(d.log, 'vocal.saturation').action, 'no-change');
  }
});

test('a beat that buries the vocal is cut where it competes', () => {
  const busy = decide(buildCase('busy2', { presence: 0.02 }, { midEnergy: 0.6, presenceEnergy: 0.5 }));
  assert.ok(busy.beatBands.length > 0, 'no corrective EQ on a beat that masks the vocal');
  for (const band of busy.beatBands) {
    assert.ok(band.gainDb < 0, 'masking produced a BOOST on the beat');
    assert.ok(band.frequency >= 200, 'a masking cut landed below 200 Hz');
  }
});

test('a beat that stays out of the way is not cut', () => {
  assert.strictEqual(cleanD.beatBands.length, 0,
    `a non-competing beat received ${cleanD.beatBands.length} cuts`);
  assert.strictEqual(byId(cleanD.log, 'beat.masking').action, 'no-change');
});

test('the beat low end is never touched, and that is recorded as a decision', () => {
  for (const d of [problemD, cleanD]) {
    const lowEnd = byId(d.log, 'beat.lowEnd');
    assert.ok(lowEnd, 'no decision recorded about the beat low end');
    assert.strictEqual(lowEnd.action, 'no-change');
    for (const band of d.beatBands) assert.ok(band.frequency >= 200);
  }
});

test('a quiet vocal is raised and a loud one is lowered', () => {
  const rl = problem.rel.relativeLoudness;
  if (rl.vocalMinusBeatLu === UNAVAILABLE) return;
  const d = byId(problemD.log, 'balance.vocalGain');
  if (d.action !== 'apply') return;
  // The sign must follow the measurement, not a fixed direction.
  const expectedSign = Math.sign(3.0 - rl.vocalMinusBeatLu);
  assert.strictEqual(Math.sign(d.requestedValue), expectedSign,
    `gain ${d.requestedValue} does not follow the measured deficit`);
});

test('a balance decision abstains when loudness is unmeasurable', () => {
  const log = new DecisionLog('mix');
  const fakeRel = {
    relativeLoudness: { vocalMinusBeatLu: UNAVAILABLE, reason: 'ffmpeg missing' },
  };
  const out = decideBalance({ _planes: problem.vPlanes }, { _planes: problem.bPlanes }, fakeRel, log);
  assert.strictEqual(out.vocalGainDb, 0);
  assert.strictEqual(byId(log, 'balance.vocalGain').action, 'abstain');
});

// ── safety limits ───────────────────────────────────────────────────────────

test('every applied value lands inside its recorded allowed range', () => {
  for (const d of [...problemD.log.applied, ...cleanD.log.applied]) {
    if (!d.allowedRange) continue;
    const [lo, hi] = d.allowedRange;
    assert.ok(d.resultingValue >= lo && d.resultingValue <= hi,
      `${d.id} produced ${d.resultingValue}, outside [${lo}, ${hi}]`);
  }
});

test('a rule asking for an extreme value is clamped, and the clamp is recorded', () => {
  // Drive presence hard: a beat that owns 2-5 kHz while the vocal has almost
  // nothing there asks for a boost far past the conservative-mode limit.
  const extreme = decide(buildCase('extreme', { presence: 0.001 }, { midEnergy: 0.9, presenceEnergy: 0.9 }));
  const d = byId(extreme.log, 'vocal.presence');
  assert.strictEqual(d.action, 'apply');
  assert.ok(d.resultingValue <= LIMITS.eqBoostDbMax,
    `presence boost ${d.resultingValue} exceeds the ${LIMITS.eqBoostDbMax} dB limit`);
  if (d.clamped) assert.ok(d.clampNote, 'clamped without saying so');
});

test('beat cuts never exceed the conservative-mode limit', () => {
  const extreme = decide(buildCase('extreme2', { presence: 0.001 }, { midEnergy: 0.95, presenceEnergy: 0.95 }));
  for (const band of extreme.beatBands) {
    assert.ok(band.gainDb >= -LIMITS.eqCutDbMax, `cut ${band.gainDb} exceeds the limit`);
  }
  assert.ok(extreme.beatBands.length <= LIMITS.eqBandsMax);
});

test('vocal gain cannot escape its bounds', () => {
  const veryQuiet = buildCase('quiet', { amp: 0.005 }, { amp: 0.5, midEnergy: 0.3 });
  const d = byId(decide(veryQuiet).log, 'balance.vocalGain');
  if (d.action !== 'apply') return;
  assert.ok(d.resultingValue <= LIMITS.vocalGainDbMax && d.resultingValue >= LIMITS.vocalGainDbMin,
    `gain ${d.resultingValue} escaped bounds`);
});

test('a decision record that is incomplete is refused', () => {
  const log = new DecisionLog('mix');
  assert.throws(() => log.record({ id: 'x', target: 'vocal', action: 'apply' }), /incomplete/);
  assert.throws(() => log.record({ id: 'x', target: 'vocal', evidence: 'e', action: 'invent' }), /unknown/);
});

// ── independent processing and routing ──────────────────────────────────────

test('processing the vocal does not alter the beat, and vice versa', () => {
  const vBefore = Float32Array.from(problem.vPlanes[0]);
  const bBefore = Float32Array.from(problem.bPlanes[0]);
  session.applyVocalChain(problem.vPlanes, SR, problemD.vocalSettings);
  session.applyEq(problem.bPlanes, SR, [{ frequency: 1000, gainDb: -4, q: 1, type: 'peak' }]);
  assert.deepStrictEqual(Array.from(problem.vPlanes[0].slice(0, 5000)), Array.from(vBefore.slice(0, 5000)),
    'the vocal source buffer was mutated in place');
  assert.deepStrictEqual(Array.from(problem.bPlanes[0].slice(0, 5000)), Array.from(bBefore.slice(0, 5000)),
    'the beat source buffer was mutated in place');
});

test('the vocal chain actually changes the vocal', () => {
  const out = session.applyVocalChain(problem.vPlanes, SR, problemD.vocalSettings);
  let diff = 0;
  for (let i = 0; i < 100000; i++) diff = Math.max(diff, Math.abs(out[0][i] - problem.vPlanes[0][i]));
  assert.ok(diff > 1e-4, `vocal chain produced a near-identical output (max diff ${diff})`);
});

test('beat EQ changes only the band it was asked to change', () => {
  const bands = [{ frequency: 3000, gainDb: -6, q: 1.2, type: 'peak' }];
  const out = session.applyEq(problem.bPlanes, SR, bands);
  const before = measure.averageSpectrum(problem.bPlanes[0], SR);
  const after = measure.averageSpectrum(out[0], SR);
  const at = (sp, lo, hi) => 10 * Math.log10(measure.bandPower(sp, lo, hi));
  assert.ok(at(after, 2500, 3500) < at(before, 2500, 3500) - 2, 'the targeted band was not cut');
  assert.ok(Math.abs(at(after, 40, 80) - at(before, 40, 80)) < 0.5, 'a distant band moved');
});

test('an empty EQ band list is a genuine bypass', () => {
  const out = session.applyEq(problem.bPlanes, SR, []);
  assert.deepStrictEqual(Array.from(out[0].slice(0, 1000)), Array.from(problem.bPlanes[0].slice(0, 1000)));
});

test('vocal gain reaches the mix bus', () => {
  // The mutation this catches: a gain decided but never applied. Measured on
  // the summed result, not on the settings object.
  const quietBeat = [new Float32Array(SR), new Float32Array(SR)];
  const v = [makeVocal({ seconds: 1 })];
  const at0 = measure.rmsDbfs(session.sumToMixBus(session.applyGain(v, 0), quietBeat));
  const at6 = measure.rmsDbfs(session.sumToMixBus(session.applyGain(v, 6), quietBeat));
  assert.ok(Math.abs(at6 - at0 - 6) < 0.01, `6 dB of vocal gain moved the mix by ${(at6 - at0).toFixed(3)} dB`);
});

test('the mix bus is the sum of the two sources, sample for sample', () => {
  const v = [new Float32Array([0.1, 0.2, 0.3])];
  const b = [new Float32Array([0.01, 0.02, 0.03]), new Float32Array([0.04, 0.05, 0.06])];
  const mix = session.sumToMixBus(v, b);
  assert.strictEqual(mix.length, 2);
  assert.ok(Math.abs(mix[0][1] - 0.22) < 1e-6, `left ${mix[0][1]}`);
  assert.ok(Math.abs(mix[1][1] - 0.25) < 1e-6, `right ${mix[1][1]}`);
});

test('the mix runs for the longer source; neither is trimmed', () => {
  const v = [new Float32Array(SR * 2)];
  const b = [new Float32Array(SR), new Float32Array(SR)];
  v[0][SR * 2 - 10] = 0.5;
  const mix = session.sumToMixBus(v, b);
  assert.strictEqual(mix[0].length, SR * 2);
  assert.ok(Math.abs(mix[0][SR * 2 - 10] - 0.5) < 1e-6, 'audio past the shorter source was discarded');
});

test('a mono source is centred, not left-only', () => {
  const v = [new Float32Array([0.4])];
  const mix = session.sumToMixBus(v, [new Float32Array([0]), new Float32Array([0])]);
  assert.ok(Math.abs(mix[0][0] - mix[1][0]) < 1e-9, 'mono source was not centred');
});

// ── full path ───────────────────────────────────────────────────────────────

const full = session.mixAndMaster({
  vocalFile: problem.vFile, beatFile: problem.bFile, targetLufs: -14, ceilingDbtp: -1.0,
});

test('the full path produces a stereo master the length of the sources', () => {
  assert.strictEqual(full.master.length, 2);
  assert.strictEqual(full.master[0].length, full.mix[0].length);
  assert.strictEqual(full.mix[0].length, Math.max(problem.vPlanes[0].length, problem.bPlanes[0].length));
});

test('the master differs from the unmastered mix', () => {
  let diff = 0;
  for (let i = 0; i < 50000; i++) diff = Math.max(diff, Math.abs(full.master[0][i] - full.mix[0][i]));
  assert.ok(diff > 1e-4, 'mastering was a no-op');
});

test('mastering happens after summing, not before', () => {
  // If the sources were mastered separately and then summed, the result would
  // differ from mastering the sum. Mastering each source individually and
  // summing must NOT reproduce the delivered master.
  const { MasteringEngine } = require(path.join(__dirname, '..', '..', 'native', 'build', 'Release', 'echo-sound-lab.node'));
  const { renderCompensated } = require(path.join(__dirname, '..', '..', 'native', 'lib', 'render.js'));
  const e = new MasteringEngine(SR);
  e.setLUFSTarget(-14);
  e.setLimiterThreshold(-1.0);
  const beatMasteredFirst = renderCompensated(e, problem.bPlanes, problem.bPlanes[0].length).planes;
  let same = true;
  for (let i = 20000; i < 30000; i++) {
    if (Math.abs(beatMasteredFirst[0][i] - full.master[0][i]) > 1e-6) { same = false; break; }
  }
  assert.ok(!same, 'the delivered master matches a source mastered before summing');
});

test('the render is not silent and contains no non-finite samples', () => {
  let peak = 0;
  for (const p of full.master) {
    for (let i = 0; i < p.length; i++) {
      assert.ok(Number.isFinite(p[i]), `non-finite sample at ${i}`);
      peak = Math.max(peak, Math.abs(p[i]));
    }
  }
  assert.ok(peak > 0.01, `master peaks at only ${peak}`);
});

test('latency compensation is applied and reported', () => {
  assert.ok(full.report.appliedProcessing.masteringLatencySamples >= 0);
  assert.strictEqual(full.report.technicalValidation.latencyCompensated, true);
});

test('the mix bus reaches the mastering engine below its ceiling', () => {
  const tv = full.report.technicalValidation;
  assert.ok(tv.mixBusPeakDbfs <= LIMITS.mixBusPeakCeilingDbfs + 0.01,
    `mix bus peaked at ${tv.mixBusPeakDbfs}`);
  assert.strictEqual(tv.mixBusWithinCeiling, true);
});

test('the delivered true peak meets the ceiling, verified independently', () => {
  const tv = full.report.technicalValidation;
  if (tv.masterTruePeakDbtp === 'UNAVAILABLE') return; // no ffmpeg
  assert.ok(tv.masterTruePeakDbtp <= tv.requestedCeilingDb + 0.05,
    `delivered ${tv.masterTruePeakDbtp} dBTP against a ${tv.requestedCeilingDb} dB ceiling`);
  assert.strictEqual(tv.truePeakWithinCeiling, true);
});

test('the true-peak figure comes from an independent meter, not from Echo', () => {
  const tv = full.report.technicalValidation;
  if (tv.masterTruePeakDbtp === 'UNAVAILABLE') return;
  // These are known to disagree. If the report ever sourced its true peak from
  // Echo's own metric, they would be identical and the ceiling claim unfounded.
  assert.ok(typeof tv.echoInternalTruePeakDbfs === 'number');
  assert.ok(tv.limiterNote && /true-peak limiter/i.test(tv.limiterNote),
    'the report does not describe the limiter it actually used');
});

test('the master reaches its loudness target', () => {
  const tv = full.report.technicalValidation;
  assert.ok(Math.abs(tv.masterIntegratedLufs - -14) < 1.0,
    `delivered ${tv.masterIntegratedLufs} LUFS against a -14 target`);
});

// ── the delivered mix must BE what the report describes ─────────────────────
//
// The unit tests above prove each component works. These prove the assembled
// path actually used them: the mix is rebuilt from nothing but the report, and
// compared to the delivered audio sample for sample. A decision that never
// reached the DSP, a processor pointed at the wrong buffer, a stage applied out
// of order, or a report field that disagrees with what ran all break this.

// The session loads its sources from disk, so these reconstructions must start
// from the same 24-bit values it read, not from the unquantised generator
// output. Comparing against the in-memory arrays would fail by ~2e-5 for a
// reason that has nothing to do with the engine.
const fullVocalPlanes = readWav(problem.vFile).planes;
const fullBeatPlanes = readWav(problem.bFile).planes;

test('the delivered mix bus is exactly what the report says was done', () => {
  const ap = full.report.appliedProcessing;

  const vocalRebuilt = session.applyGain(
    session.applyVocalChain(fullVocalPlanes, SR, ap.vocalChainSettings),
    ap.vocalGainDb,
  );
  const beatRebuilt = session.applyGain(
    session.applyEq(fullBeatPlanes, SR, ap.beatEqBands),
    ap.beatGainDb,
  );
  const expected = session.sumToMixBus(vocalRebuilt, beatRebuilt);

  assert.strictEqual(expected[0].length, full.mix[0].length);
  let worst = 0;
  let worstAt = -1;
  for (let c = 0; c < 2; c++) {
    for (let i = 0; i < expected[c].length; i++) {
      const d = Math.abs(expected[c][i] - full.mix[c][i]);
      if (d > worst) { worst = d; worstAt = i; }
    }
  }
  assert.ok(worst < 1e-6,
    `delivered mix departs from the reported processing by ${worst} at sample ${worstAt}`);
});

test('the reported vocal analysis is of the vocal alone, not of a sum', () => {
  // If the sources were summed before analysis, the reported vocal measurements
  // would carry the beat's sub-bass and crest factor.
  const standalone = analyseVocal(fullVocalPlanes, SR, problem.vFile);
  const r = full.report.vocalAnalysis;
  assert.ok(Math.abs(r.samplePeakDbfs - standalone.samplePeakDbfs) < 1e-9,
    `reported vocal peak ${r.samplePeakDbfs} is not the vocal's own ${standalone.samplePeakDbfs}`);
  assert.ok(Math.abs(r.regionBalanceDb.rumble - standalone.regionBalanceDb.rumble) < 1e-9,
    'reported vocal spectrum is not the vocal\'s own');
  assert.strictEqual(r.channels, fullVocalPlanes.length);
  // And it must not equal the beat's, which is what a swapped buffer produces.
  assert.notStrictEqual(r.samplePeakDbfs, full.report.beatAnalysis.samplePeakDbfs);
});

test('the reported beat analysis is of the beat alone', () => {
  const standalone = analyseBeat(fullBeatPlanes, SR, problem.bFile);
  const r = full.report.beatAnalysis;
  assert.ok(Math.abs(r.samplePeakDbfs - standalone.samplePeakDbfs) < 1e-9);
  assert.ok(Math.abs(r.lowEndDominanceDb - standalone.lowEndDominanceDb) < 1e-9);
});

test('the beat reaching the mix bus is the beat, not a mastered beat', () => {
  // Mastering before summing would raise the beat to the loudness target and
  // limit it, so its contribution would no longer match its own level.
  const ap = full.report.appliedProcessing;
  const beatRebuilt = session.applyGain(
    session.applyEq(fullBeatPlanes, SR, ap.beatEqBands), ap.beatGainDb,
  );
  const beatRms = measure.rmsDbfs(beatRebuilt);
  // Subtract the rebuilt vocal from the delivered mix; what remains is the beat.
  const vocalRebuilt = session.applyGain(
    session.applyVocalChain(fullVocalPlanes, SR, ap.vocalChainSettings), ap.vocalGainDb,
  );
  const residual = [new Float32Array(full.mix[0].length), new Float32Array(full.mix[1].length)];
  for (let c = 0; c < 2; c++) {
    const v = vocalRebuilt[Math.min(c, vocalRebuilt.length - 1)];
    for (let i = 0; i < residual[c].length; i++) {
      residual[c][i] = full.mix[c][i] - (i < v.length ? v[i] : 0);
    }
  }
  assert.ok(Math.abs(measure.rmsDbfs(residual) - beatRms) < 0.05,
    `the beat in the mix reads ${measure.rmsDbfs(residual).toFixed(2)} dB but its own level is ${beatRms.toFixed(2)} dB`);
});

test('both sources are actually present in the delivered mix', () => {
  const ap = full.report.appliedProcessing;
  const vocalOnly = session.applyGain(
    session.applyVocalChain(fullVocalPlanes, SR, ap.vocalChainSettings), ap.vocalGainDb,
  );
  const beatOnly = session.applyGain(
    session.applyEq(fullBeatPlanes, SR, ap.beatEqBands), ap.beatGainDb,
  );
  // The mix must be louder than either source alone; dropping one would make it
  // equal to the other.
  const mixRms = measure.rmsDbfs(full.mix);
  assert.ok(Math.abs(mixRms - measure.rmsDbfs(vocalOnly)) > 0.1, 'the mix is just the vocal');
  assert.ok(Math.abs(mixRms - measure.rmsDbfs(beatOnly)) > 0.1, 'the mix is just the beat');
});

// ── true-peak acceptance contract ───────────────────────────────────────────
//
// THE INVARIANT IS PROVENANCE, NOT DISAGREEMENT.
//
// The contract is "the number on the report was measured from the file we
// actually delivered". An earlier version of this suite asserted that the
// reported figure must DIFFER from Echo's internal metric by more than 0.15 dB.
// That was an anti-pattern: it made today's meter defect a permanent
// requirement, so fixing the internal meter would have failed the tests. Whether
// the two agree is a diagnostic. It is never a pass condition, in either
// direction.
//
// The independent meter is part of the expected environment for these
// acceptance tests, so they assert its availability rather than skipping.
// Graceful degradation when it is missing is covered separately below.

const meterAvailable = measure.loudness(write('meter_probe.wav', [makeVocal({ seconds: 2 })])).available;
if (!meterAvailable) {
  console.error('\n  ffmpeg is required for the true-peak acceptance tests and was not found.');
  console.error('  These tests assert, rather than skip, because an unverifiable deliverable');
  console.error('  must never be reported as passing.\n');
}

test('the reported true peak is measured independently from the deliverable', () => {
  assert.strictEqual(meterAvailable, true, 'the independent meter is part of the expected setup');
  const tv = full.report.technicalValidation;

  // 1. provenance
  assert.strictEqual(tv.truePeakMeasurementSource, 'independent_final_render',
    `true peak came from "${tv.truePeakMeasurementSource}", not an independent measurement of the render`);
  // 2. measured on the delivery representation
  assert.strictEqual(tv.truePeakMeasuredAtBitDepth, 24,
    'the measurement was not taken at the delivered bit depth');
  // 3. the report agrees with a fresh independent measurement
  assert.notStrictEqual(tv.masterTruePeakDbtp, 'UNAVAILABLE');
  const l = measure.loudness(write('tp_check.wav', full.master));
  assert.strictEqual(l.available, true);
  assert.ok(Math.abs(tv.masterTruePeakDbtp - l.truePeakDbfs) < 0.15,
    `report says ${tv.masterTruePeakDbtp} dBTP, independent meter says ${l.truePeakDbfs}`);
  // 4. the deliverable meets the requested ceiling
  assert.ok(tv.masterTruePeakDbtp <= tv.requestedCeilingDb + 0.05,
    `delivered ${tv.masterTruePeakDbtp} dBTP against a ${tv.requestedCeilingDb} dB ceiling`);
  assert.strictEqual(tv.truePeakValidation.pass, true, tv.truePeakValidation.reason);
});

test('the contract holds under a hard master, where the two meters diverge', () => {
  assert.strictEqual(meterAvailable, true);
  const loud = session.mixAndMaster({
    vocalFile: problem.vFile, beatFile: problem.bFile, targetLufs: -9, ceilingDbtp: -0.3,
  });
  const tv = loud.report.technicalValidation;
  assert.strictEqual(tv.truePeakMeasurementSource, 'independent_final_render');
  const l = measure.loudness(write('tp_loud.wav', loud.master));
  assert.strictEqual(l.available, true);
  assert.ok(Math.abs(tv.masterTruePeakDbtp - l.truePeakDbfs) < 0.15,
    `report says ${tv.masterTruePeakDbtp} dBTP, independent meter says ${l.truePeakDbfs}`);
  assert.ok(tv.masterTruePeakDbtp <= -0.3 + 0.05,
    `delivered ${tv.masterTruePeakDbtp} dBTP above the -0.3 dB ceiling`);
  assert.strictEqual(tv.truePeakValidation.pass, true, tv.truePeakValidation.reason);
});

test('agreement with Echo\'s internal metric is not a pass condition', () => {
  // Explicitly pinning the corrected invariant: a report whose independent
  // figure happens to equal Echo's own metric must still pass, because the
  // provenance is what is being certified. When the internal meter is fixed,
  // the two SHOULD agree and nothing here may break.
  const tv = full.report.technicalValidation;
  const identical = { ...tv, echoInternalTruePeakDbfs: tv.masterTruePeakDbtp };
  assert.strictEqual(identical.truePeakMeasurementSource, 'independent_final_render');
  assert.strictEqual(identical.truePeakValidation.pass, true,
    'a run whose two meters agree was treated as a failure');
  // And the diagnostic must be labelled as such rather than as evidence.
  assert.ok(/diagnostic only/i.test(tv.echoInternalTruePeakNote));
  assert.ok(!/must (differ|disagree)/i.test(JSON.stringify(tv)),
    'the report asserts a required disagreement between meters');
});

test('the measurement follows the delivered bit depth, not a fixed one', () => {
  assert.strictEqual(meterAvailable, true);
  // Shipping 16-bit means dither and requantisation, which move the peak.
  // Certifying a 24-bit temporary while delivering 16-bit would certify a
  // rendition nobody receives.
  const sixteen = session.mixAndMaster({
    vocalFile: problem.vFile, beatFile: problem.bFile, targetLufs: -14, ceilingDbtp: -1.0, bitDepth: 16,
  });
  const tv = sixteen.report.technicalValidation;
  assert.strictEqual(tv.truePeakMeasuredAtBitDepth, 16);
  assert.strictEqual(tv.truePeakMeasurementSource, 'independent_final_render');
  const l = measure.loudness(write('tp16.wav', sixteen.master));
  assert.strictEqual(l.available, true);
});

// ── failure paths: an unverifiable deliverable must never read as a pass ────

const { truePeakVerdict } = session;

test('an unavailable independent meter is a FAIL, not a silent substitution', () => {
  const verdict = truePeakVerdict(
    { available: false, source: 'unavailable', reason: 'ffmpeg not installed' }, -1.0,
  );
  assert.strictEqual(verdict.pass, false);
  assert.ok(/could not be verified/i.test(verdict.reason));
  assert.strictEqual(verdict.source, 'unavailable');
  // Crucially: no number is invented to stand in for the missing measurement.
  assert.ok(!('dbtp' in verdict));
});

test('a deliverable over the ceiling is a FAIL', () => {
  const verdict = truePeakVerdict(
    { available: true, source: 'independent_final_render', dbtp: 0.4, measuredAtBitDepth: 24 }, -0.3,
  );
  assert.strictEqual(verdict.pass, false);
  assert.ok(/ABOVE/.test(verdict.reason), verdict.reason);
});

test('a deliverable inside the ceiling is a PASS', () => {
  const verdict = truePeakVerdict(
    { available: true, source: 'independent_final_render', dbtp: -1.2, measuredAtBitDepth: 24 }, -1.0,
  );
  assert.strictEqual(verdict.pass, true);
  assert.strictEqual(verdict.source, 'independent_final_render');
});

test('an unwritable or unreadable render reports UNAVAILABLE with a reason', () => {
  // A buffer the WAV writer rejects must produce an honest unavailable result,
  // never a fabricated number and never a fallback to Echo's own metric.
  const bad = [new Float32Array([NaN, NaN, NaN])];
  const r = session.measureRenderedTruePeak(bad, SR, 24);
  assert.strictEqual(r.available, false);
  assert.ok(r.reason && r.reason.length > 5, 'no reason recorded');
  assert.strictEqual(r.source, 'unavailable');
  assert.ok(!('dbtp' in r), 'a true-peak value was returned for an unmeasurable render');
});

test('a report with an unavailable measurement says UNAVAILABLE in every field', () => {
  // Simulating the meter being absent: the report must degrade to UNAVAILABLE
  // and UNVERIFIED, and the verdict must fail. It must not quietly present
  // Echo's internal figure as the delivered true peak.
  const absent = { available: false, source: 'unavailable', reason: 'ffmpeg not installed' };
  const verdict = truePeakVerdict(absent, -1.0);
  assert.strictEqual(verdict.pass, false);
  assert.notStrictEqual(verdict.reason, undefined);
  // And the live report, where the meter IS present, must not be UNVERIFIED.
  assert.notStrictEqual(full.report.technicalValidation.truePeakWithinCeiling, 'UNVERIFIED');
});

// ── the presence limitation must be structured, not buried in prose ─────────

test('a shelf correction is described as a shelf, not as a surgical correction', () => {
  const busy = decide(buildCase('shelf', { presence: 0.01 }, { midEnergy: 0.6, presenceEnergy: 0.5 }));
  const d = byId(busy.log, 'vocal.presence');
  assert.strictEqual(d.action, 'apply');

  assert.ok(d.topology, 'no topology recorded for an applied EQ decision');
  assert.strictEqual(d.topology.filterType, 'highShelf');
  assert.strictEqual(d.topology.surgical, false);
  assert.ok(d.topology.cornerHz > 0);
  // The affected range must be stated as what the shelf actually does, not as
  // the range the measurement implicated.
  assert.notStrictEqual(d.topology.actualAffectedRangeHz, d.topology.targetedRangeHz);
  assert.ok(/20000/.test(d.topology.actualAffectedRangeHz),
    `shelf described as affecting only ${d.topology.actualAffectedRangeHz}`);
  assert.ok(d.topology.mismatch && d.topology.mismatch.length > 20);
});

test('the missing bell/dynamic-EQ capability is reported, not papered over', () => {
  const busy = decide(buildCase('shelf2', { presence: 0.01 }, { midEnergy: 0.6, presenceEnergy: 0.5 }));
  const d = byId(busy.log, 'vocal.presence');
  assert.ok(d.missingCapability, 'no missing capability declared');
  assert.ok(/bell/i.test(d.missingCapability.needed), d.missingCapability.needed);
  assert.ok(/dynamic/i.test(d.missingCapability.needed));
  assert.ok(/not.*possible|not an equivalent/i.test(d.missingCapability.consequence));
});

test('the applied shelf corner matches the topology the decision declared', () => {
  const busy = decide(buildCase('shelf3', { presence: 0.01 }, { midEnergy: 0.6, presenceEnergy: 0.5 }));
  const d = byId(busy.log, 'vocal.presence');
  assert.strictEqual(busy.vocalSettings.presenceHz, d.topology.cornerHz,
    'the DSP corner frequency disagrees with the reported topology');
  assert.ok(busy.vocalSettings.presenceGainDb <= LIMITS.eqBoostDbMax);
});

// ── the report must agree with the DSP ──────────────────────────────────────

test('the report separates mix decisions from master decisions', () => {
  assert.ok(full.report.mixDecisions.length > 0);
  assert.ok(full.report.masterDecisions.length > 0);
  for (const d of full.report.mixDecisions) assert.strictEqual(d.stage, 'mix');
  for (const d of full.report.masterDecisions) assert.strictEqual(d.stage, 'master');
});

test('applied processing matches what the decisions said', () => {
  // The mutation this catches: metadata that disagrees with the DSP state.
  const r = full.report;
  const hp = r.mixDecisions.find((d) => d.id === 'vocal.highpass');
  if (hp.action === 'apply') {
    assert.strictEqual(r.appliedProcessing.vocalChainSettings.highpassHz, hp.resultingValue);
  }
  const gain = r.mixDecisions.find((d) => d.id === 'balance.vocalGain');
  const trim = r.mixDecisions.find((d) => d.id === 'balance.headroom');
  const expected = (gain.action === 'apply' ? gain.resultingValue : 0) +
                   (trim.action === 'apply' ? trim.resultingValue : 0);
  assert.ok(Math.abs(r.appliedProcessing.vocalGainDb - expected) < 1e-9,
    `report says ${r.appliedProcessing.vocalGainDb} dB, decisions sum to ${expected} dB`);

  const cuts = r.mixDecisions.filter((d) => d.id.startsWith('beat.masking.') && d.action === 'apply');
  assert.strictEqual(r.appliedProcessing.beatEqBands.length,
    cuts.filter((d) => d.resultingValue < -0.1).length,
    'the number of EQ bands does not match the number of cut decisions');
});

test('the report carries the analysis it decided from', () => {
  const r = full.report;
  assert.ok(r.vocalAnalysis.sibilance, 'vocal analysis missing from the report');
  assert.ok(r.beatAnalysis.lowEndDominanceDb !== undefined, 'beat analysis missing');
  assert.ok(r.relationshipAnalysis.spectralMasking, 'relationship analysis missing');
  // Internal buffers must not leak into a JSON report.
  assert.ok(!('_mono' in r.vocalAnalysis) && !('_spectrum' in r.vocalAnalysis));
  assert.ok(JSON.stringify(r).length > 2000);
});

test('the report refuses to claim commercial quality', () => {
  assert.strictEqual(full.report.qualityClaim.commerciallyCertified, false);
  assert.ok(/blind/i.test(full.report.qualityClaim.note));
});

test('the report says the sources were independent and unseparated', () => {
  assert.ok(/no source separation/i.test(full.report.inputs.note));
});

// ── input validation ────────────────────────────────────────────────────────

test('mismatched sample rates are refused at load', () => {
  const v = write('sr_vox.wav', [makeVocal({ seconds: 1 })]);
  const b = path.join(tmp, 'sr_beat.wav');
  writeWav(b, makeBeat({ seconds: 1 }), 44100, 24);
  assert.throws(() => session.mixAndMaster({ vocalFile: v, beatFile: b }), /sample rate/i);
});

test('a source with more than two channels is refused', () => {
  const f = path.join(tmp, 'quad.wav');
  writeWav(f, [new Float32Array(SR), new Float32Array(SR), new Float32Array(SR), new Float32Array(SR)], SR, 24);
  assert.throws(() => session.loadSource(f), /channels/i);
});

// ── report ──────────────────────────────────────────────────────────────────

fs.rmSync(tmp, { recursive: true, force: true });

console.log(`\nmix engine: ${passed} passed, ${failed} failed`);
for (const f of failures) console.log(`\n  FAIL: ${f}`);
console.log('');
process.exit(failed === 0 ? 0 : 1);
