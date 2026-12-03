// Device I/O contract.
//
// Enumeration is the first thing a recording workflow depends on: if the device
// list is wrong, every later choice — channel count, sample rate, latency
// reporting, which input is armed — is wrong too. It had no tests.
//
// This exercises the REAL PortAudio host on this machine. It deliberately does
// NOT open a stream or capture any audio: doing so would record the operator's
// room. Hardware capture is a separate, consent-gated step and nothing here
// should be read as certifying it.
//
// Where no input device exists (CI, a headless box), the hardware-dependent
// checks are reported as SKIPPED rather than silently passing.

const native = require('../build/Release/echo-sound-lab.node');

let passed = 0;
let failed = 0;
let skipped = 0;

function check(name, cond, detail = '') {
  if (cond) {
    passed++;
    console.log(`  PASS  ${name}${detail ? ` -> ${detail}` : ''}`);
  } else {
    failed++;
    console.log(`  FAIL  ${name}${detail ? ` -> ${detail}` : ''}`);
  }
}

function skip(name, why) {
  skipped++;
  console.log(`  SKIP  ${name} -> ${why}`);
}

console.log('\n--- device enumeration ---');

let devices;
try {
  devices = native.Recorder.listDevices();
  check('listDevices() returns an array', Array.isArray(devices),
    `${Array.isArray(devices) ? devices.length : typeof devices} entries`);
} catch (err) {
  check('listDevices() does not throw', false, err.message);
  console.log(`\n  ${passed} passed, ${failed} failed, ${skipped} skipped\n`);
  process.exit(1);
}

check('enumeration is repeatable', (() => {
  const again = native.Recorder.listDevices();
  return again.length === devices.length;
})(), `${devices.length} devices on both calls`);

if (devices.length === 0) {
  skip('per-device contract', 'no input devices on this host');
  skip('default input device', 'no input devices on this host');
} else {
  console.log(`\n--- per-device contract (${devices.length} device(s)) ---`);

  const REQUIRED = [
    ['index', 'number'],
    ['name', 'string'],
    ['maxInputChannels', 'number'],
    ['defaultSampleRate', 'number'],
    ['lowInputLatencyMs', 'number'],
    ['isDefaultInput', 'boolean'],
    ['hostApi', 'string'],
  ];

  let shapeOk = true;
  let valuesOk = true;
  let latencyOk = true;
  let rateOk = true;

  for (const d of devices) {
    for (const [field, type] of REQUIRED) {
      if (typeof d[field] !== type) {
        shapeOk = false;
        console.log(`        device ${d.index}: ${field} is ${typeof d[field]}, expected ${type}`);
      }
    }
    // An input device must offer at least one input channel, or it should not
    // be in an input enumeration at all.
    if (!(d.maxInputChannels >= 1)) valuesOk = false;
    if (!Number.isInteger(d.index) || d.index < 0) valuesOk = false;
    if (d.name.length === 0) valuesOk = false;

    // Latency must be a real, finite, non-negative measurement. A device
    // reporting a nonsense figure would corrupt any delay compensation built
    // on top of it.
    if (!Number.isFinite(d.lowInputLatencyMs) || d.lowInputLatencyMs < 0) latencyOk = false;
    // Sanity bound: anything over a second is not a usable input latency and
    // indicates a unit error rather than a slow device.
    if (d.lowInputLatencyMs > 1000) latencyOk = false;

    // Professional hosts report a real default rate.
    if (!Number.isFinite(d.defaultSampleRate) || d.defaultSampleRate < 8000) rateOk = false;
  }

  check('every device has the full descriptor shape', shapeOk);
  check('channel counts, indices and names are sane', valuesOk);
  check('reported input latency is finite and plausible', latencyOk,
    devices.map((d) => `${d.lowInputLatencyMs.toFixed(2)}ms`).join(', '));
  check('default sample rates are plausible', rateOk,
    [...new Set(devices.map((d) => d.defaultSampleRate))].join(', ') + ' Hz');

  const indices = devices.map((d) => d.index);
  check('device indices are unique', new Set(indices).size === indices.length);

  console.log('\n--- default input device ---');
  const defaults = devices.filter((d) => d.isDefaultInput);
  check('at most one device is marked default', defaults.length <= 1,
    `${defaults.length} marked`);
  check('a default input is identified', defaults.length === 1,
    defaults.length === 1 ? defaults[0].name : 'none');

  if (defaults.length === 1) {
    check('the default device can actually take input',
      defaults[0].maxInputChannels >= 1,
      `${defaults[0].maxInputChannels} channel(s)`);
  }
}

// ── recorder lifecycle, without opening a stream ────────────────────────────
console.log('\n--- recorder state machine (no capture) ---');
{
  const { Recorder } = native;
  const rec = new Recorder();

  // Status before starting must be well-formed and report "not recording"
  // rather than throwing or returning a partially-populated object.
  let status;
  let threw = false;
  try {
    status = rec.getStatus();
  } catch {
    threw = true;
  }
  check('getStatus() before start does not throw', !threw);
  if (!threw) {
    check('reports not recording', status.recording === false,
      `recording=${status.recording}`);
  }

  // Stopping a recorder that never started must be an explicit error, not a
  // silent no-op that a caller could mistake for a completed take.
  let stopThrew = false;
  try {
    rec.stop();
  } catch {
    stopThrew = true;
  }
  check('stop() without start is rejected, not silently ignored', stopThrew);
}

console.log(`\n  ${passed} passed, ${failed} failed, ${skipped} skipped\n`);
console.log('  NOTE: no audio was captured. Hardware recording is NOT certified');
console.log('  by this suite — that requires opening an input stream, which');
console.log('  records the operator\'s environment and needs explicit consent.\n');

if (failed > 0) process.exit(1);
