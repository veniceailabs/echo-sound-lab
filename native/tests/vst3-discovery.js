#!/usr/bin/env node
// VST3 discovery. Deliberately NOT hosting.
//
// The instruction is explicit that discovery alone is not hosting, that a
// union member is not hosting, and that a database row is not hosting. These
// tests therefore assert the opposite of the usual thing: as well as checking
// that discovery works, they check that NOTHING here claims a VST3 can be
// used, because hosting is blocked on a licensing decision the project owner
// has to make.
//
//   node native/tests/vst3-discovery.js

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const V = require(path.join(__dirname, '..', 'lib', 'vst3-discovery.js'));
const scanner = require(path.join(__dirname, '..', 'lib', 'plugin-scanner.js'));

let passed = 0;
let failed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed++; }
  catch (err) { failed++; failures.push(`${name}\n    ${err.message}`); }
}

const installed = V.discover();

// ── nothing here may claim to host ──────────────────────────────────────────

test('no discovered VST3 is marked as hosted', () => {
  // The single most important assertion in this file.
  assert.ok(installed.length > 0, 'no VST3 plugins installed; this machine should have some');
  for (const p of installed) {
    assert.strictEqual(p.hosted, false, `${p.name} claims to be hosted`);
    assert.ok(p.hostingBlocked && p.hostingBlocked.length > 20,
      `${p.name} carries no reason for not being hosted`);
  }
});

test('the blocking reason names the actual obstacle', () => {
  // The obstacle used to be licensing. It is not any more: the VST 3 SDK is
  // MIT as of 3.8.1. A reason that still blames the licence would be a lie
  // that outlived its facts, so this test pins the correction in place.
  const r = V.HOSTING_BLOCKED_REASON;
  assert.ok(/SDK/i.test(r), 'the reason does not mention the SDK');
  assert.ok(/not implemented|does not exist|engineering/i.test(r),
    'the reason does not say the host layer is missing');
  assert.ok(!/GPL/i.test(r),
    'the reason still cites GPL licensing, which no longer blocks anything');
});

test('the module exposes no way to process audio', () => {
  // If a future change added one, this fails and the omission becomes a
  // deliberate act rather than an accident.
  for (const key of ['process', 'load', 'instantiate', 'render', 'createHost']) {
    assert.strictEqual(V[key], undefined,
      `vst3-discovery exports ${key}, which would imply hosting`);
  }
});

// ── discovery reads the filesystem, and loads nothing ───────────────────────

test('discovery finds installed bundles', () => {
  assert.ok(installed.length > 0);
  for (const p of installed) {
    assert.strictEqual(p.format, 'VST3');
    assert.ok(p.path.endsWith('.vst3'), `bad bundle path ${p.path}`);
    assert.ok(p.name && p.name.length > 0, 'a bundle has no name');
  }
});

test('identity is read from the bundle', () => {
  const withIdent = installed.filter((p) => p.bundleIdentifier);
  assert.ok(withIdent.length > 0, 'no bundle identifiers were read');
  const withVersion = installed.filter((p) => p.version);
  assert.ok(withVersion.length > 0, 'no versions were read');
});

test('architecture is determined without loading the binary', () => {
  const known = installed.filter((p) => Array.isArray(p.architectures) && p.architectures.length);
  assert.ok(known.length > 0, 'no architectures were read');
  for (const p of known) {
    for (const a of p.architectures) {
      assert.ok(/^(arm64|x86_64|arm64e|i386)$/.test(a), `odd architecture ${a} for ${p.name}`);
    }
  }
});

test('an architecture-incompatible plugin is identified as such', () => {
  // Knowing this WITHOUT loading is the point: an Intel-only plugin on Apple
  // Silicon should never reach a load attempt.
  const decided = installed.filter((p) => p.architectureCompatible !== null);
  assert.ok(decided.length > 0);
  const wanted = process.arch === 'arm64' ? 'arm64' : 'x86_64';
  for (const p of decided) {
    assert.strictEqual(p.architectureCompatible, p.architectures.includes(wanted),
      `${p.name}: compatibility disagrees with its architecture list`);
  }
});

test('code signing is reported', () => {
  const signed = installed.filter((p) => p.signature && p.signature.signed);
  assert.ok(signed.length > 0, 'nothing reported as signed, which is implausible');
  for (const p of signed) {
    assert.ok(typeof p.signature.identifier === 'string' || p.signature.identifier === null);
  }
});

test('moduleinfo.json is parsed where present, and its absence is not an error', () => {
  const withInfo = installed.filter((p) => p.hasModuleInfo);
  const without = installed.filter((p) => !p.hasModuleInfo);
  // Most installed plugins predate VST3 3.7.5, so both groups should exist.
  assert.ok(withInfo.length > 0, 'no moduleinfo.json was parsed at all');
  assert.ok(without.length > 0, 'every plugin had moduleinfo.json, which is implausible');
  for (const p of withInfo) {
    assert.ok(Array.isArray(p.classes), `${p.name} has no class list`);
    for (const c of p.classes) {
      assert.ok(c.cid && c.cid.length > 0, `${p.name} has a class with no CID`);
      assert.ok(/Audio Module Class/i.test(c.category), `${p.name} kept a non-audio class`);
    }
  }
  for (const p of without) {
    assert.deepStrictEqual(p.classes, [], `${p.name} invented classes without moduleinfo.json`);
  }
});

test('a bundle with trailing commas in moduleinfo.json still parses', () => {
  // The format permits them; strict JSON.parse does not.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'v3-'));
  const bundle = path.join(tmp, 'Trailing.vst3');
  fs.mkdirSync(path.join(bundle, 'Contents', 'Resources'), { recursive: true });
  fs.writeFileSync(path.join(bundle, 'Contents', 'Resources', 'moduleinfo.json'),
    '{ "Name": "Trailing", "Version": "1.0", "Classes": [ { "CID": "AA", "Category": "Audio Module Class", "Name": "T", }, ], }');
  const info = V.inspectBundle(bundle);
  assert.strictEqual(info.name, 'Trailing');
  assert.strictEqual(info.classes.length, 1);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('a malformed bundle is catalogued, not thrown', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'v3bad-'));
  fs.mkdirSync(path.join(tmp, 'Broken.vst3'));       // no Contents at all
  const found = V.discover([tmp]);
  assert.strictEqual(found.length, 1);
  assert.strictEqual(found[0].hosted, false);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('a missing plug-in directory is not an error', () => {
  assert.deepStrictEqual(V.discover(['/no/such/directory']), []);
});

// ── the AU counterpart, which IS hostable ───────────────────────────────────

test('VST3 plugins are matched to their Audio Unit counterparts', () => {
  // The practical value while hosting is blocked: on this machine every
  // installed VST3 also ships an AU, and the AU can actually be used.
  const au = scanner.enumerate('aufx');
  const matches = V.matchToAudioUnits(installed, au);
  assert.strictEqual(matches.length, installed.length);
  const matched = matches.filter((m) => m.audioUnit);
  assert.ok(matched.length > 0, 'no VST3 was matched to an AU, which is implausible here');
  for (const m of matched) {
    assert.strictEqual(m.matchConfidence, 'name-heuristic',
      'a match claimed more confidence than a name heuristic earns');
  }
});

test('an unmatched VST3 says so rather than guessing', () => {
  const matches = V.matchToAudioUnits(
    [{ name: 'Definitely Not Installed Anywhere', path: '/x.vst3' }],
    [{ name: 'Apple: AUDelay', identifier: 'aufx:dely:appl' }]);
  assert.strictEqual(matches[0].audioUnit, null);
  assert.strictEqual(matches[0].matchConfidence, 'none');
});

// ── report ──────────────────────────────────────────────────────────────────

console.log(`\nVST3 discovery: ${passed} passed, ${failed} failed`);
for (const f of failures) console.log(`\n  FAIL: ${f}`);
console.log('');
process.exit(failed === 0 ? 0 : 1);
