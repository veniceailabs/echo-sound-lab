// Plugin scanning, isolated and quarantined.
//
// PLUGIN DISCOVERY IS HOSTILE-INPUT TERRITORY. Expect bad binaries, wrong
// architectures, plugins that hang waiting for an authorisation dialog, and
// plugins that abort. This machine has several installed that do not currently
// authorise, which is exactly the normal case rather than an edge case.
//
// TWO STAGES, DELIBERATELY SEPARATE
//
//   enumerate  metadata only, in-process, milliseconds, cannot hang.
//   validate   instantiates and renders, ALWAYS in a child process with a
//              timeout, so a hang or a crash costs one child and nothing else.
//
// A plugin that fails validation is quarantined with the reason. Startup reads
// the registry and skips quarantined plugins, so ESL cannot be made unstartable
// by one bad component.

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const { AudioUnitPlugin } = require(path.join(__dirname, '..', 'build', 'Release', 'echo-sound-lab.node'));

const WORKER = path.join(__dirname, 'plugin-scan-worker.js');
const REGISTRY_VERSION = 1;
const DEFAULT_TIMEOUT_MS = 10000;

/** Metadata for every installed unit. In-process: this cannot hang. */
function enumerate(type = 'aufx') {
  return AudioUnitPlugin.discover(type).map((p) => ({
    identifier: p.identifier,
    name: p.name,
    manufacturer: p.manufacturer,
    version: p.version,
    sandboxSafe: p.sandboxSafe,
    format: 'AudioUnit',
    architecture: process.arch,
  }));
}

/**
 * Validate one plugin in a child process.
 *
 * A timeout is not optional. A plugin waiting on a modal authorisation dialog
 * never returns, and without a deadline the scan never finishes.
 */
function validateOne(identifier, { timeoutMs = DEFAULT_TIMEOUT_MS, sampleRate = 48000, blockSize = 512 } = {}) {
  const started = Date.now();
  const proc = spawnSync(process.execPath,
    [WORKER, identifier, String(sampleRate), String(blockSize)],
    { timeout: timeoutMs, encoding: 'utf8', killSignal: 'SIGKILL' });

  const elapsedMs = Date.now() - started;

  if (proc.error && proc.error.code === 'ETIMEDOUT') {
    return { ok: false, stage: 'timeout', reason: `did not respond within ${timeoutMs} ms`, elapsedMs };
  }
  if (proc.signal) {
    // Killed by a signal: the plugin crashed the worker. That is precisely the
    // outcome isolation exists to survive.
    return { ok: false, stage: 'crash', reason: `worker killed by ${proc.signal}`, elapsedMs };
  }
  if (proc.status !== 0 && !proc.stdout) {
    return { ok: false, stage: 'crash', reason: `worker exited ${proc.status}`, elapsedMs };
  }
  try {
    return { ...JSON.parse(proc.stdout), elapsedMs };
  } catch {
    return { ok: false, stage: 'protocol', reason: 'worker produced no usable verdict', elapsedMs };
  }
}

/**
 * Scan a set of plugins and build a registry.
 *
 * Every outcome is recorded, not just the successes: a reader has to be able to
 * tell "not scanned yet" from "scanned and unusable, here is why".
 */
function scan(plugins, opts = {}) {
  const registry = {
    registryVersion: REGISTRY_VERSION,
    scannedAt: new Date().toISOString(),
    host: { platform: process.platform, arch: process.arch },
    entries: [],
  };

  for (const p of plugins) {
    const verdict = validateOne(p.identifier, opts);
    registry.entries.push({
      identifier: p.identifier,
      name: p.name,
      manufacturer: p.manufacturer,
      version: p.version,
      format: p.format,
      architecture: p.architecture,
      validation: verdict.ok ? 'passed' : 'failed',
      quarantined: !verdict.ok,
      failureStage: verdict.ok ? null : (verdict.stage || 'unknown'),
      failureReason: verdict.ok ? null : (verdict.reason || 'unspecified'),
      latencySamples: verdict.ok ? verdict.latencySamples : null,
      parameterCount: verdict.ok ? verdict.parameterCount : null,
      scanDurationMs: verdict.elapsedMs,
      lastSuccessfulScan: verdict.ok ? new Date().toISOString() : null,
    });
  }
  return registry;
}

/** Plugins safe to offer the user. */
function usable(registry) {
  return registry.entries.filter((e) => e.validation === 'passed' && !e.quarantined);
}

/** Plugins held back, with the reason each was held back. */
function quarantined(registry) {
  return registry.entries.filter((e) => e.quarantined);
}

/**
 * Load a registry from disk.
 *
 * A corrupt registry returns an empty one rather than throwing. The registry is
 * a cache of a scan; refusing to start because it cannot be parsed would be the
 * failure mode this whole module exists to prevent.
 */
function load(file) {
  try {
    const r = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (r.registryVersion !== REGISTRY_VERSION) return empty(`registry version ${r.registryVersion}`);
    if (!Array.isArray(r.entries)) return empty('registry has no entries');
    return r;
  } catch (err) {
    return empty(err.code === 'ENOENT' ? 'no registry yet' : `unreadable registry: ${err.message}`);
  }
}

function empty(reason) {
  return {
    registryVersion: REGISTRY_VERSION,
    scannedAt: null,
    host: { platform: process.platform, arch: process.arch },
    entries: [],
    note: reason,
  };
}

function save(file, registry) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // Write then rename, so an interrupted save cannot leave a half-written
  // registry that the next startup has to cope with.
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(registry, null, 2));
  fs.renameSync(tmp, file);
}

module.exports = {
  REGISTRY_VERSION,
  enumerate,
  validateOne,
  scan,
  usable,
  quarantined,
  load,
  save,
};
