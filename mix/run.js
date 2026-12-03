#!/usr/bin/env node
// Autonomous vocal + beat mix and master.
//
//   node mix/run.js --vocal vox.wav --beat beat.wav --out mixed.wav
//                   [--lufs -14] [--ceiling -1.0] [--bits 24] [--report r.json]
//                   [--mix-only mix.wav]
//
// Both files must be supplied separately and at the same sample rate. Echo does
// not perform source separation at this milestone and does not need to: an
// independent vocal and instrumental is an explicit input requirement.

const fs = require('fs');
const path = require('path');
const { mixAndMaster, writeWav } = require('./lib/session');

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const vocalFile = arg('vocal');
const beatFile = arg('beat');
const outFile = arg('out');
const mixOnly = arg('mix-only');
const reportFile = arg('report');
const targetLufs = parseFloat(arg('lufs', '-14'));
const ceiling = parseFloat(arg('ceiling', '-1.0'));
const bits = parseInt(arg('bits', '24'), 10);

if (!vocalFile || !beatFile || !outFile) {
  console.error('usage: node mix/run.js --vocal <vox.wav> --beat <beat.wav> --out <mixed.wav>');
  console.error('       [--lufs -14] [--ceiling -1.0] [--bits 16|24|32] [--report r.json] [--mix-only mix.wav]');
  process.exit(1);
}
for (const [label, f] of [['vocal', vocalFile], ['beat', beatFile]]) {
  if (!fs.existsSync(f)) {
    console.error(`${label} file not found: ${f}`);
    process.exit(1);
  }
}

let result;
try {
  result = mixAndMaster({ vocalFile, beatFile, targetLufs, ceilingDbtp: ceiling, bitDepth: bits });
} catch (err) {
  console.error(`\n  ${err.message}\n`);
  process.exit(1);
}

const { mix, master, report, sampleRate } = result;
writeWav(outFile, master, sampleRate, bits);
if (mixOnly) writeWav(mixOnly, mix, sampleRate, bits);

const reportPath = reportFile || outFile.replace(/\.wav$/i, '') + '_DECISIONS.json';
fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));

// ── console summary ─────────────────────────────────────────────────────────

const n = (v, d = 1) => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(d) : String(v));

console.log(`\nEcho autonomous mix — ${path.basename(vocalFile)} + ${path.basename(beatFile)}\n`);

const v = report.vocalAnalysis;
const b = report.beatAnalysis;
console.log('  VOCAL   ' +
  `${n(v.loudness.integratedLufs)} LUFS   peak ${n(v.samplePeakDbfs)} dBFS   ` +
  `spread ${n(v.dynamics.spreadDb)} dB   sibilance ${n(v.sibilance.peakRatioDb)} dB`);
console.log('  BEAT    ' +
  `${n(b.loudness.integratedLufs)} LUFS   peak ${n(b.samplePeakDbfs)} dBFS   ` +
  `crest ${n(b.crestFactorDb)} dB   low-end ${n(b.lowEndDominanceDb)} dB`);

const rel = report.relationshipAnalysis;
console.log(`\n  RELATIONSHIP`);
console.log(`    vocal vs beat      : ${n(rel.relativeLoudness.vocalMinusBeatLu)} LU`);
console.log(`    presence conflict  : ${n(rel.presenceCompetition.vocalMinusBeatDb)} dB (vocal minus beat, 2-5 kHz)`);
if (rel.spectralMasking.worst) {
  const w = rel.spectralMasking.worst;
  console.log(`    worst masking      : ${w.band} Hz, beat leads by ${n(w.competitionDb)} dB`);
}
console.log(`    headroom at unity  : ${n(rel.headroomAtUnityGain.sumPeakDbfs, 2)} dBFS peak`);

console.log(`\n  MIX DECISIONS`);
for (const d of report.mixDecisions) {
  const mark = d.action === 'apply' ? '+' : d.action === 'no-change' ? '·' : '?';
  const value = d.action === 'apply' ? ` -> ${n(d.resultingValue, 2)}${d.clamped ? ' (clamped)' : ''}` : '';
  console.log(`    ${mark} ${d.id}${value}`);
  console.log(`        ${d.evidence}`);
}

console.log(`\n  MASTER DECISIONS`);
for (const d of report.masterDecisions) {
  const mark = d.action === 'apply' ? '+' : d.action === 'no-change' ? '·' : '?';
  const value = d.action === 'apply' ? ` -> ${n(d.resultingValue, 2)}${d.clamped ? ' (clamped)' : ''}` : '';
  console.log(`    ${mark} ${d.id}${value}`);
  console.log(`        ${d.evidence}`);
}

const tv = report.technicalValidation;
console.log(`\n  TECHNICAL VALIDATION`);
console.log(`    mix bus peak       : ${n(tv.mixBusPeakDbfs, 2)} dBFS  ${tv.mixBusWithinCeiling ? 'within ceiling' : 'ABOVE CEILING'}`);
console.log(`    master             : ${n(tv.masterIntegratedLufs, 2)} LUFS, LRA ${n(tv.masterLoudnessRangeLu, 2)} LU`);
console.log(`    true peak          : ${n(tv.masterTruePeakDbtp, 2)} dBTP against a ${n(tv.requestedCeilingDb, 1)} dB ceiling  ` +
  `[${tv.truePeakValidation.pass ? 'PASS' : 'FAIL'}]`);
console.log(`      measured from    : ${tv.truePeakMeasurementSource} at ${tv.truePeakMeasuredAtBitDepth}-bit`);
if (!tv.truePeakValidation.pass) console.log(`      FAILURE          : ${tv.truePeakValidation.reason}`);
console.log(`      echo internal    : ${n(tv.echoInternalTruePeakDbfs, 2)} dBTP (diagnostic only, not a pass condition)`);
console.log(`    clipping runs      : ${tv.clipping.runs}`);
console.log(`    non-finite inputs  : ${tv.nonFiniteInputCount}`);

const applied = report.mixDecisions.filter((d) => d.action === 'apply').length;
const declined = report.mixDecisions.filter((d) => d.action === 'no-change').length;
const abstained = report.mixDecisions.filter((d) => d.action === 'abstain').length;
console.log(`\n  ${applied} operations applied, ${declined} declined, ${abstained} abstained for want of a measurement`);
console.log(`  out    : ${outFile}`);
if (mixOnly) console.log(`  mix    : ${mixOnly} (pre-master)`);
console.log(`  report : ${reportPath}`);
console.log('\n  NOT a quality claim. Whether this sounds good is established by a blind');
console.log('  listening test on real music, which has not been run.\n');
