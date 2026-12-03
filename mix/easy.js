#!/usr/bin/env node
// One command: stems in, finished master out, in plain language.
//
//   node mix/easy.js <vocals dir|files> <beat dir|files> <out.wav> [--polish] [--loud | --lufs=-10]
//
// Uses what Echo has learned from your listening (mix/taste.js). --polish adds
// beat ducking and light vocal reverb/delay; it is opt-in until those settings
// have been scored by a human.
'use strict';
const fs = require('fs');
const path = require('path');
const { produce } = require('./lib/produce');
const taste = require('./lib/taste');
const { writeWav } = require(path.join(__dirname, '..', 'native', 'lib', 'wav.js'));

const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const polish = process.argv.includes('--polish');
// Loudness: default is streaming (-14 LUFS). --loud is competitive rap/pop (-9.5 LUFS, -1 dBTP ceiling).
const lufsFlag = process.argv.find((a) => a.startsWith('--lufs='));
const targetLufs = lufsFlag ? Number(lufsFlag.slice(7)) : (process.argv.includes('--loud') ? -9.5 : -14);
if (!Number.isFinite(targetLufs) || targetLufs > -6 || targetLufs < -24) { console.error('--lufs must be between -24 and -6'); process.exit(1); }
if (args.length !== 3) { console.error('usage: node mix/easy.js <vocals> <beat> <out.wav> [--polish]'); process.exit(1); }

function expand(spec) {
  return spec.split(',').flatMap((p) => (fs.existsSync(p) && fs.statSync(p).isDirectory()
    ? fs.readdirSync(p).sort().filter((f) => /\.(wav|aif|aiff)$/i.test(f)).map((f) => path.join(p, f))
    : [p]));
}
const [vocalFiles, beatFiles] = [expand(args[0]), expand(args[1])];
if (!vocalFiles.length || !beatFiles.length) { console.error('no audio files found'); process.exit(1); }

const lead = taste.load().vocalLead;
const r = produce({
  vocalFiles, beatFiles, targetLeadLu: lead.valueLu, targetLufs,
  ...(polish ? { duckDepthDb: 2, reverbSendDb: -16, delaySendDb: -22 } : {}),
});
writeWav(args[2], r.master, r.sampleRate, 24);
fs.writeFileSync(args[2].replace(/\.wav$/i, '') + '_REPORT.json', JSON.stringify(r.produceReport, null, 2));

const d = r.produceReport.results.domains;
console.log(`\nDone: ${args[2]}`);
console.log(`  Vocal balance target: ${lead.valueLu} LU (${lead.source === 'listening' ? 'learned from your listening' : 'default, not yet learned from you'})`);
console.log(`  File is technically clean: ${d.TECHNICAL_DELIVERY.status}`);
console.log(`  Vocal sits where intended: ${d.MIX_BALANCE.status}`);
console.log(`  Quality is NOT certified; only your listening can establish that.\n`);
