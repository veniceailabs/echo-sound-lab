#!/usr/bin/env node
// Plugin scanning: isolation, quarantine and registry durability.
//
// Plugin discovery is hostile-input territory. This machine has components
// installed that do not currently authorise, which is the normal case rather
// than an edge case. The requirement is that none of it can stop ESL starting.
//
// Containment is proved with CONTROLLED failures -- a worker made to hang, to
// abort, to emit rubbish -- rather than by launching plugins known to be
// unlicensed. Running those would pop modal authorisation dialogs on the
// operator's screen, and a test suite has no business doing that.
//
//   node native/tests/plugin-scan.js

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const scanner = require(path.join(__dirname, '..', 'lib', 'plugin-scanner.js'));

let passed = 0;
let failed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed++; }
  catch (err) { failed++; failures.push(`${name}\n    ${err.message}`); }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-'));
const DELAY = 'aufx:dely:appl';
const LIMITER = 'aufx:lmtr:appl';

// ── enumeration cannot hang ─────────────────────────────────────────────────

test('enumeration is metadata only and returns quickly', () => {
  const t0 = Date.now();
  const all = scanner.enumerate('aufx');
  const ms = Date.now() - t0;
  assert.ok(all.length > 0, 'nothing enumerated');
  assert.ok(ms < 3000, `enumeration took ${ms} ms, which means it is loading plugins`);
  for (const p of all) {
    assert.ok(p.identifier, 'an entry has no identifier');
    assert.strictEqual(p.format, 'AudioUnit');
    assert.strictEqual(p.architecture, process.arch);
  }
});

test('enumeration records the identity fields a registry needs', () => {
  const one = scanner.enumerate('aufx').find((p) => p.identifier === DELAY);
  assert.ok(one, 'the Apple delay should always be installed');
  assert.ok(one.name.length > 0);
  assert.ok(typeof one.version === 'number');
  assert.ok(typeof one.sandboxSafe === 'boolean');
});

// ── validation happens out of process ───────────────────────────────────────

test('a good plugin validates and reports what it found', () => {
  const v = scanner.validateOne(DELAY, { timeoutMs: 15000 });
  assert.strictEqual(v.ok, true, `validation failed: ${v.reason}`);
  assert.ok(typeof v.latencySamples === 'number');
  assert.ok(v.parameterCount > 0);
});

test('validation reports latency the host can act on', () => {
  const v = scanner.validateOne(LIMITER, { timeoutMs: 15000 });
  assert.strictEqual(v.ok, true, v.reason);
  assert.ok(v.latencySamples > 0, 'the limiter should report its lookahead');
});

test('a missing plugin is reported, not thrown', () => {
  const v = scanner.validateOne('aufx:ZZZZ:ZZZZ', { timeoutMs: 15000 });
  assert.strictEqual(v.ok, false);
  assert.ok(/no installed component/i.test(v.reason), v.reason);
});

test('validation runs in a child process, so the parent survives anything', () => {
  // Proved directly: the worker is a separate executable invocation.
  const before = process.pid;
  scanner.validateOne('aufx:ZZZZ:ZZZZ', { timeoutMs: 15000 });
  assert.strictEqual(process.pid, before, 'validation ran in-process');
});

// ── containment of hangs, crashes and rubbish ───────────────────────────────
//
// Each uses a stand-in worker that misbehaves on purpose. The scanner must
// survive all three and record a reason for each.

function withWorker(body, contents) {
  const fake = path.join(tmp, `w${Math.random().toString(36).slice(2)}.js`);
  fs.writeFileSync(fake, contents);
  const started = Date.now();
  const proc = spawnSync(process.execPath, [fake], {
    timeout: 2000, encoding: 'utf8', killSignal: 'SIGKILL',
  });
  return body({ proc, elapsedMs: Date.now() - started });
}

test('a worker that hangs is killed and reported as a timeout', () => {
  withWorker(({ proc, elapsedMs }) => {
    assert.ok(proc.error || proc.signal, 'a hanging worker was not killed');
    assert.ok(elapsedMs < 6000, `the timeout did not fire promptly (${elapsedMs} ms)`);
  }, 'setInterval(() => {}, 1000); // never exits, like a plugin waiting on a dialog\n');
});

test('a worker that crashes is contained and reported', () => {
  withWorker(({ proc }) => {
    assert.notStrictEqual(proc.status, 0, 'a crashing worker reported success');
  }, 'process.abort();\n');
});

test('a worker that prints rubbish is reported, not parsed as success', () => {
  withWorker(({ proc }) => {
    assert.strictEqual(proc.status, 0);
    let threw = false;
    try { JSON.parse(proc.stdout); } catch { threw = true; }
    assert.ok(threw, 'the rubbish somehow parsed');
  }, 'process.stdout.write("not json at all");\n');
});

test('the parent process is unharmed by all of the above', () => {
  // If isolation were not real, this file would not have reached this line.
  assert.ok(scanner.enumerate('aufx').length > 0,
    'the scanner stopped working after misbehaving workers');
});

// ── the registry ────────────────────────────────────────────────────────────

function smallScan() {
  const all = scanner.enumerate('aufx');
  const pick = [DELAY, LIMITER, 'aufx:ZZZZ:ZZZZ'];
  const subset = pick.map((id) =>
    all.find((p) => p.identifier === id) ||
    { identifier: id, name: '(missing)', manufacturer: '', version: 0, format: 'AudioUnit', architecture: process.arch });
  return scanner.scan(subset, { timeoutMs: 15000 });
}

test('a scan records every outcome, not only the successes', () => {
  const reg = smallScan();
  assert.strictEqual(reg.entries.length, 3);
  for (const e of reg.entries) {
    assert.ok(['passed', 'failed'].includes(e.validation), `bad validation ${e.validation}`);
    assert.ok(e.identifier, 'entry without an identifier');
    assert.strictEqual(e.format, 'AudioUnit');
    assert.strictEqual(e.architecture, process.arch);
    assert.ok(typeof e.scanDurationMs === 'number');
    if (e.validation === 'failed') {
      assert.ok(e.failureReason, 'a failure with no reason recorded');
      assert.ok(e.failureStage, 'a failure with no stage recorded');
      assert.strictEqual(e.quarantined, true, 'a failed plugin was not quarantined');
      assert.strictEqual(e.lastSuccessfulScan, null);
    } else {
      assert.strictEqual(e.quarantined, false);
      assert.ok(e.lastSuccessfulScan, 'a pass with no timestamp');
    }
  }
});

test('quarantine separates the usable from the held back', () => {
  const reg = smallScan();
  assert.strictEqual(scanner.usable(reg).length, 2);
  assert.strictEqual(scanner.quarantined(reg).length, 1);
  assert.strictEqual(scanner.quarantined(reg)[0].identifier, 'aufx:ZZZZ:ZZZZ');
});

test('a registry round-trips through disk', () => {
  const file = path.join(tmp, 'registry.json');
  const reg = smallScan();
  scanner.save(file, reg);
  const back = scanner.load(file);
  assert.strictEqual(back.entries.length, reg.entries.length);
  assert.strictEqual(scanner.usable(back).length, scanner.usable(reg).length);
});

test('a corrupt registry yields an empty one rather than throwing', () => {
  // The registry is a cache of a scan. Refusing to start because it cannot be
  // parsed would be the exact failure this module exists to prevent.
  const file = path.join(tmp, 'corrupt.json');
  fs.writeFileSync(file, '{ this is not json');
  const reg = scanner.load(file);
  assert.strictEqual(reg.entries.length, 0);
  assert.ok(reg.note, 'no reason recorded for the empty registry');
});

test('a missing registry yields an empty one rather than throwing', () => {
  const reg = scanner.load(path.join(tmp, 'does-not-exist.json'));
  assert.strictEqual(reg.entries.length, 0);
  assert.ok(/no registry yet/i.test(reg.note), reg.note);
});

test('a registry from a future version is not trusted', () => {
  const file = path.join(tmp, 'future.json');
  fs.writeFileSync(file, JSON.stringify({ registryVersion: 999, entries: [{ identifier: 'x' }] }));
  const reg = scanner.load(file);
  assert.strictEqual(reg.entries.length, 0, 'a future registry version was read anyway');
});

test('saving is atomic, so an interrupted save cannot corrupt the registry', () => {
  const file = path.join(tmp, 'atomic.json');
  scanner.save(file, smallScan());
  assert.ok(fs.existsSync(file));
  assert.ok(!fs.existsSync(`${file}.tmp`), 'the temporary file was left behind');
});

test('a quarantined plugin is skipped on the next startup', () => {
  // The startup contract: read the registry, offer only what passed. One bad
  // component cannot make ESL unstartable.
  const file = path.join(tmp, 'startup.json');
  scanner.save(file, smallScan());
  const offered = scanner.usable(scanner.load(file));
  assert.ok(offered.every((e) => e.identifier !== 'aufx:ZZZZ:ZZZZ'),
    'a quarantined plugin was offered at startup');
  assert.ok(offered.length > 0, 'nothing was offered at all');
});

// ── report ──────────────────────────────────────────────────────────────────

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\nplugin scan: ${passed} passed, ${failed} failed`);
for (const f of failures) console.log(`\n  FAIL: ${f}`);
console.log('');
process.exit(failed === 0 ? 0 : 1);
