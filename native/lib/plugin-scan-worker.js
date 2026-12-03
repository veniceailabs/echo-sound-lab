#!/usr/bin/env node
// Validates ONE plugin, in its own process, and prints a JSON verdict.
//
// This file exists to be killed. Instantiating a plugin runs third-party code
// that may hang on an authorisation dialog, abort, or corrupt its own heap. Run
// in-process, any of those takes the session with it. Run here, the parent
// reaps a dead child and blacklists the plugin.
//
//   node plugin-scan-worker.js <identifier> [sampleRate] [blockSize]

const path = require('path');

function emit(o) {
  process.stdout.write(JSON.stringify(o));
  process.exit(0);
}

const identifier = process.argv[2];
const sampleRate = Number(process.argv[3] || 48000);
const blockSize = Number(process.argv[4] || 512);
if (!identifier) emit({ ok: false, reason: 'no identifier given' });

let AudioUnitPlugin;
try {
  ({ AudioUnitPlugin } = require(path.join(__dirname, '..', 'build', 'Release', 'echo-sound-lab.node')));
} catch (err) {
  emit({ ok: false, reason: `native module failed to load: ${err.message}` });
}

try {
  const p = new AudioUnitPlugin();
  if (!p.load(identifier, sampleRate, blockSize, 2)) {
    emit({ ok: false, stage: 'load', reason: p.lastError() });
  }

  // Loading is not enough to call a plugin usable: push a block through it, so
  // a plugin that instantiates and then fails to render is caught here rather
  // than in the middle of somebody's mix.
  const buf = new Float32Array(blockSize);
  for (let i = 0; i < blockSize; i++) buf[i] = 0.25 * Math.sin(2 * Math.PI * 440 * i / sampleRate);
  const out = p.process([buf, buf]);
  if (!out) emit({ ok: false, stage: 'render', reason: p.lastError(), name: p.info().name });

  let finite = true;
  for (let c = 0; c < out.length && finite; c++) {
    for (let i = 0; i < out[c].length; i++) {
      if (!Number.isFinite(out[c][i])) { finite = false; break; }
    }
  }
  if (!finite) {
    emit({ ok: false, stage: 'render', reason: 'plugin emitted non-finite samples', name: p.info().name });
  }

  const info = p.info();
  const params = p.getParameters();
  const latency = p.getLatencySamples();
  p.unload();

  emit({
    ok: true,
    identifier,
    name: info.name,
    latencySamples: latency,
    parameterCount: params.length,
  });
} catch (err) {
  emit({ ok: false, stage: 'exception', reason: String((err && err.message) || err) });
}
