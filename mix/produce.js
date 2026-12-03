#!/usr/bin/env node
// Role-aware autonomous production.
//
//   node mix/produce.js --vocals <dir|file,file,...> --beat <dir|file,...>
//                       --out mixed.wav [--report r.json]
//                       [--lufs -14] [--ceiling -1.0] [--bits 24]
//
// Unlike mix/run.js this takes the stems as supplied, works out which are
// distinct, what each one is for, and how they should sit — before any DSP.

const fs = require('fs');
const path = require('path');
const { produce } = require('./lib/produce');
const { writeWav } = require(path.join(__dirname, '..', 'native', 'lib', 'wav.js'));

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

function expand(spec, excludeRe) {
  if (!spec) return [];
  const parts = spec.split(',').map((s) => s.trim()).filter(Boolean);
  const files = [];
  for (const p of parts) {
    if (fs.existsSync(p) && fs.statSync(p).isDirectory()) {
      for (const f of fs.readdirSync(p).sort()) {
        if (!/\.(wav|aif|aiff)$/i.test(f)) continue;
        if (excludeRe && excludeRe.test(f)) continue;
        files.push(path.join(p, f));
      }
    } else files.push(p);
  }
  return files;
}

const vocalSpec = arg('vocals');
const beatSpec = arg('beat');
const outFile = arg('out');
const excludeSpec = arg('exclude-vocals');
if (!vocalSpec || !beatSpec || !outFile) {
  console.error('usage: node mix/produce.js --vocals <dir|files> --beat <dir|files> --out <mixed.wav>');
  console.error('       [--exclude-vocals <regex>] [--lufs -14] [--ceiling -1.0] [--bits 24] [--report r.json]');
  process.exit(1);
}

const excludeRe = excludeSpec ? new RegExp(excludeSpec, 'i') : null;
const vocalFiles = expand(vocalSpec, excludeRe);
const beatFiles = expand(beatSpec, null);
if (!vocalFiles.length || !beatFiles.length) {
  console.error(`no files found (vocals: ${vocalFiles.length}, beat: ${beatFiles.length})`);
  process.exit(1);
}

const result = produce({
  vocalFiles, beatFiles,
  targetLufs: parseFloat(arg('lufs', '-14')),
  ceilingDbtp: parseFloat(arg('ceiling', '-1.0')),
  bitDepth: parseInt(arg('bits', '24'), 10),
});

writeWav(outFile, result.master, result.sampleRate, parseInt(arg('bits', '24'), 10));
const reportPath = arg('report') || outFile.replace(/\.wav$/i, '') + '_PRODUCE.json';
fs.writeFileSync(reportPath, JSON.stringify(result.produceReport, null, 2));

const R = result.produceReport;
const pad = (s, n) => String(s).padEnd(n);

console.log(`\n  INGEST`);
console.log(`    vocal stems supplied ${R.ingest.vocal.summary.supplied}, retained ${R.ingest.vocal.summary.retained}, excluded as redundant ${R.ingest.vocal.summary.excludedAsRedundant}`);
for (const e of R.ingest.vocal.excluded) console.log(`      - ${e.file}  [${e.relationship}]`);

console.log(`\n  VOCAL ROLES   (lead: ${R.roles.lead}, confidence ${R.roles.leadConfidence})`);
for (const r of R.roles.roles) {
  console.log(`    ${pad(r.role, 14)} ${pad(r.confidence, 5)} ${r.name}`);
  if (r.nameConflict) console.log(`      note: ${r.nameConflict}`);
}

console.log(`\n  HIERARCHY   (${R.hierarchy.summary.moved} of ${R.hierarchy.summary.stems} stems moved)`);
for (const p of R.hierarchy.plan) {
  const g = p.gainDb === 0 ? '  0.0' : (p.gainDb > 0 ? `+${p.gainDb.toFixed(1)}` : p.gainDb.toFixed(1));
  console.log(`    ${pad(g, 7)} dB  ${pad(p.role, 14)} ${p.name}`);
}

console.log(`\n  RESULT DOMAINS`);
for (const [k, v] of Object.entries(R.results.domains)) {
  console.log(`    ${pad(v.status, 14)} ${k}`);
}

const notable = R.conditions.filter((c) => c.severity !== 'INFO');
if (notable.length) {
  console.log(`\n  CONDITIONS`);
  for (const c of notable) {
    console.log(`    [${c.severity}] ${c.code}`);
    if (c.requested) console.log(`        requested : ${c.requested}`);
    if (c.achieved) console.log(`        achieved  : ${c.achieved}`);
    if (c.remainingErrorDb !== null) console.log(`        remaining : ${c.remainingErrorDb} dB`);
    if (c.limitingConstraint) console.log(`        limit     : ${c.limitingConstraint}`);
    if (c.detail) console.log(`        ${c.detail}`);
    for (const p of (c.probableCauses || []).slice(0, 3)) {
      console.log(`        cause: ${p.cause} (${p.confidence}) — ${p.evidence}`);
    }
    if (c.recommendedAction) console.log(`        action    : ${c.recommendedAction}`);
    if (c.automaticContinuationSafe === false) console.log(`        AUTOMATIC CONTINUATION IS NOT SAFE`);
  }
}

console.log(`\n  out    : ${outFile}`);
console.log(`  report : ${reportPath}`);
console.log(`\n  Technical delivery and mix resolution are reported separately by design.`);
console.log(`  A clean render does not mean the mix reached its target.\n`);
