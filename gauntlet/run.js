#!/usr/bin/env node
// Revenue Quality Gauntlet runner.
//
//   node gauntlet/run.js status
//   node gauntlet/run.js evaluate --source <raw.wav> --echo <echo.wav> [--reference <ref.wav>]
//                                 --id <testId> --category <name> [--out <dir>]
//   node gauntlet/run.js unblind --id <testId> [--out <dir>]
//
// Produces, per evaluation:
//   * level-matched comparison copies (production renders untouched)
//   * an objective measurement report
//   * a blind score sheet, and a separate key
//   * a machine-readable result JSON for cross-version comparison
//
// It does NOT decide whether a mix is good. It measures, and it prepares a fair
// blind test. Quality is established by the listener answering the pay question.

const fs = require('fs');
const path = require('path');
const { readWav } = require(path.join(__dirname, '..', 'native', 'lib', 'wav.js'));
const { measureFile, diffAgainstSource, technicalDefects } = require('./lib/measure');
const { levelMatchSet, measureOffsetSamples } = require('./lib/levelMatch');
const { assignBlindLabels, writeBlindSet, unblind } = require('./lib/blind');

const RESULTS_DIR = path.join(__dirname, 'results');

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

function echoVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
    let commit = null;
    try {
      commit = require('child_process')
        .execSync('git rev-parse --short HEAD', { cwd: path.join(__dirname, '..'), encoding: 'utf8' })
        .trim();
    } catch { /* not a git checkout */ }
    return { name: pkg.name, version: pkg.version, commit };
  } catch {
    return { name: 'echo-sound-lab', version: 'unknown', commit: null };
  }
}

// ── status ──────────────────────────────────────────────────────────────────

function cmdStatus() {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures.json'), 'utf8'));
  const counts = {};
  for (const s of manifest.slots) counts[s.status] = (counts[s.status] || 0) + 1;

  console.log('\nRevenue Quality Gauntlet — fixture status\n');
  for (const s of manifest.slots) {
    const mark = s.status === 'READY' ? 'READY         ' : s.status.padEnd(14);
    console.log(`  ${s.id}  ${mark}  ${s.category}`);
  }
  console.log('');
  for (const [k, v] of Object.entries(counts)) console.log(`  ${k}: ${v}`);

  const ready = counts.READY || 0;
  console.log('');
  if (ready === 0) {
    console.log('  NO commercial gauntlet evidence exists. The harness is built and');
    console.log('  testable, but every slot lacks rights-cleared audio, so nothing');
    console.log('  can be said yet about whether Echo makes good decisions.');
  } else {
    console.log(`  ${ready} of ${manifest.slots.length} slots have real audio.`);
  }
  console.log('');
}

// ── evaluate ────────────────────────────────────────────────────────────────

function cmdEvaluate() {
  const testId = arg('id');
  const sourceFile = arg('source');
  const echoFile = arg('echo');
  const referenceFile = arg('reference');
  const category = arg('category', 'uncategorised');
  const outDir = arg('out', path.join(RESULTS_DIR, testId || 'untitled'));

  if (!testId || !sourceFile || !echoFile) {
    console.error('usage: run.js evaluate --id <testId> --source <raw.wav> --echo <echo.wav> [--reference <ref.wav>] [--category <name>]');
    process.exit(1);
  }
  for (const [label, f] of [['source', sourceFile], ['echo', echoFile], ['reference', referenceFile]]) {
    if (f && !fs.existsSync(f)) {
      console.error(`${label} file not found: ${f}`);
      process.exit(1);
    }
  }
  fs.mkdirSync(outDir, { recursive: true });

  // ── objective measurement, on the PRODUCTION renders ──
  const sourceWav = readWav(sourceFile);
  const echoWav = readWav(echoFile);
  const source = measureFile(sourceFile, sourceWav);
  const echo = measureFile(echoFile, echoWav);
  const reference = referenceFile ? measureFile(referenceFile, readWav(referenceFile)) : null;

  const alignment = measureOffsetSamples(sourceWav.planes, echoWav.planes, sourceWav.sampleRate);

  const result = {
    schemaVersion: 1,
    testId,
    category,
    evaluatedAt: new Date().toISOString(),
    echoVersion: echoVersion(),

    files: {
      source: sourceFile,
      echo: echoFile,
      reference: referenceFile,
    },

    alignment: {
      echoVsSourceLagSamples: alignment.lag,
      correlation: alignment.correlation,
      selfSimilarityAtLag: alignment.selfSimilarityAtLag,
      ambiguous: alignment.ambiguous,
      reliable: alignment.reliable,
      unreliableReason: alignment.reason,
      note: 'A non-zero lag means the processed render is time-shifted against its source.',
    },

    measurements: { source, echo, reference },
    echoVsSource: diffAgainstSource(echo, source),
    referenceVsSource: reference ? diffAgainstSource(reference, source) : null,

    technicalDefects: {
      echo: technicalDefects(echo, source),
      reference: reference ? technicalDefects(reference, source) : null,
    },

    levelMatching: null,
    blind: null,

    // Filled in after a human scores the sheet. Deliberately null here: the
    // harness never assigns a quality verdict.
    listeningResult: null,

    verdict: {
      technicalPass: null,
      qualityEstablished: false,
      note: 'technicalPass covers integrity defects only. Quality requires the blind listening result.',
    },
  };
  result.verdict.technicalPass = result.technicalDefects.echo.length === 0;

  // ── level-matched comparison copies ──
  const entries = [
    { label: 'RAW', role: 'RAW', file: sourceFile },
    { label: 'ECHO', role: 'ECHO', file: echoFile },
  ];
  if (referenceFile) entries.push({ label: 'REFERENCE', role: 'REFERENCE', file: referenceFile });

  const matching = levelMatchSet(entries, outDir);
  if (matching.error) {
    result.levelMatching = { error: matching.error };
    console.error(`\n  LEVEL MATCHING FAILED: ${matching.error}`);
    console.error('  Blind comparison NOT prepared: an unmatched test measures loudness, not quality.\n');
  } else {
    result.levelMatching = {
      targetLufs: matching.targetLufs,
      entries: matching.matched,
      note: 'Comparison copies only. The production renders above are untouched.',
    };

    const roleFor = new Map(entries.map((e) => [e.label, e.role]));
    const assignment = assignBlindLabels(
      matching.matched.map((m) => ({ role: roleFor.get(m.label), comparisonFile: m.comparisonFile })),
    );
    const { sheetPath, keyPath } = writeBlindSet(assignment, outDir, testId);
    result.blind = {
      scoreSheet: sheetPath,
      key: keyPath,
      note: 'The key contains the label-to-role mapping. Do not open it before scoring.',
    };
  }

  const resultPath = path.join(outDir, `${testId}_RESULT.json`);
  fs.writeFileSync(resultPath, JSON.stringify(result, null, 2));

  // ── console summary ──
  console.log(`\nGauntlet evaluation — ${testId} (${category})\n`);
  const lufs = (m) => (m.loudness.available ? `${m.loudness.integratedLufs.toFixed(2)} LUFS` : 'unavailable');
  console.log(`  source : ${lufs(source)}   peak ${source.technical.samplePeakDbfs.toFixed(2)} dBFS   crest ${source.technical.crestFactorDb?.toFixed(2)} dB`);
  console.log(`  echo   : ${lufs(echo)}   peak ${echo.technical.samplePeakDbfs.toFixed(2)} dBFS   crest ${echo.technical.crestFactorDb?.toFixed(2)} dB`);
  if (reference) {
    console.log(`  ref    : ${lufs(reference)}   peak ${reference.technical.samplePeakDbfs.toFixed(2)} dBFS   crest ${reference.technical.crestFactorDb?.toFixed(2)} dB`);
  }

  if (alignment.reliable) {
    console.log(`\n  alignment: echo lags source by ${alignment.lag} samples`);
  } else {
    console.log(`\n  alignment: NOT MEASURABLE (${alignment.reason})`);
    console.log(`             best-fit lag was ${alignment.lag} samples — do not treat it as an offset`);
  }

  const d = result.echoVsSource;
  console.log('\n  spectral change vs source (dB):');
  for (const [band, v] of Object.entries(d.spectralDeltaDb)) {
    if (v !== null) console.log(`    ${band.padEnd(11)} ${v >= 0 ? '+' : ''}${v.toFixed(2)}`);
  }
  console.log(`\n  crest factor change : ${d.crestFactorDeltaDb !== null ? d.crestFactorDeltaDb.toFixed(2) + ' dB' : 'n/a'}`);
  console.log(`  macro dynamics      : ${d.macroDynamicsDeltaDb !== null ? d.macroDynamicsDeltaDb.toFixed(2) + ' dB' : 'n/a'}`);
  console.log(`  transient density   : ${d.transientDensityDelta !== null ? d.transientDensityDelta.toFixed(2) + '/s' : 'n/a'}`);

  if (result.technicalDefects.echo.length === 0) {
    console.log('\n  technical defects   : none');
  } else {
    console.log('\n  technical defects   :');
    for (const def of result.technicalDefects.echo) console.log(`    ${def.code}: ${def.detail}`);
  }

  if (result.levelMatching && !result.levelMatching.error) {
    console.log('\n  level-matched to    : ' + matching.targetLufs.toFixed(2) + ' LUFS');
    for (const m of matching.matched) {
      console.log(`    ${m.label.padEnd(10)} gain ${m.comparisonGainDb >= 0 ? '+' : ''}${m.comparisonGainDb.toFixed(2)} dB` +
        (m.matchErrorLu !== null ? `  (verified ${m.matchErrorLu >= 0 ? '+' : ''}${m.matchErrorLu.toFixed(2)} LU)` : ''));
    }
    console.log(`\n  score sheet: ${path.basename(result.blind.scoreSheet)}`);
  }

  console.log(`\n  result: ${resultPath}`);
  console.log('\n  QUALITY IS NOT ESTABLISHED until the blind sheet is scored.');
  console.log('  The measurements above find defects and changes, not merit.\n');
}

// ── unblind ─────────────────────────────────────────────────────────────────

function cmdUnblind() {
  const testId = arg('id');
  const outDir = arg('out', path.join(RESULTS_DIR, testId || ''));
  if (!testId) {
    console.error('usage: run.js unblind --id <testId> [--out <dir>]');
    process.exit(1);
  }
  const sheetPath = path.join(outDir, `${testId}_SCORESHEET.json`);
  const keyPath = path.join(outDir, `${testId}_KEY.json`);
  for (const f of [sheetPath, keyPath]) {
    if (!fs.existsSync(f)) {
      console.error(`not found: ${f}`);
      process.exit(1);
    }
  }

  const revealed = unblind(sheetPath, keyPath);
  if (!revealed.complete && revealed.reason) {
    console.error(`\n  ${revealed.reason}\n`);
    process.exit(1);
  }

  console.log(`\nUnblinded — ${revealed.testId}\n`);
  for (const r of revealed.results) {
    console.log(`  ${r.label} = ${r.role}`);
    console.log(`     would pay: ${r.wouldPay ?? 'unanswered'}`);
    const scored = Object.entries(r.scores).filter(([, v]) => v !== null);
    if (scored.length) {
      console.log('     ' + scored.map(([k, v]) => `${k}=${v}`).join('  '));
    }
    if (r.notes) console.log(`     notes: ${r.notes}`);
  }
  if (!revealed.complete) {
    console.log(`\n  INCOMPLETE — unanswered pay question for: ${revealed.incompleteLabels.join(', ')}`);
  }

  // Merge into the result file so the dataset carries the listening outcome.
  const resultPath = path.join(outDir, `${testId}_RESULT.json`);
  if (fs.existsSync(resultPath)) {
    const result = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
    result.listeningResult = revealed;
    result.verdict.qualityEstablished = revealed.complete;
    fs.writeFileSync(resultPath, JSON.stringify(result, null, 2));
    console.log(`\n  merged into ${path.basename(resultPath)}\n`);
  }
}

const cmd = process.argv[2];
if (cmd === 'status') cmdStatus();
else if (cmd === 'evaluate') cmdEvaluate();
else if (cmd === 'unblind') cmdUnblind();
else {
  console.error('usage: run.js <status|evaluate|unblind> [options]');
  process.exit(1);
}
