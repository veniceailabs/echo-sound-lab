#!/usr/bin/env node
// Audio Unit hosting.
//
// DISCOVERY IS NOT HOSTING. A plugin counts as hosted when the actual component
// binary is loaded, a stream format is negotiated with it, real samples go in
// and real samples come back changed. Every test here uses a plugin that is
// genuinely installed on this machine; nothing is simulated.
//
// Fixtures are chosen to be reproducible rather than convenient:
//   * Apple's built-in AUs are always present and never need authorisation, so
//     the deterministic proofs use them.
//   * ValhallaSupermassive is a genuine third party and is free, so the
//     third-party proof does not depend on a licence that can lapse.
//
// Anything requiring a paid licence is deliberately NOT used as a positive
// fixture: a test that fails when a subscription ends is testing the
// subscription.
//
//   node native/tests/au-hosting.js

const assert = require('assert');
const path = require('path');
const { AudioUnitPlugin, AudioGraph } =
  require(path.join(__dirname, '..', 'build', 'Release', 'echo-sound-lab.node'));

let passed = 0;
let failed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed++; }
  catch (err) { failed++; failures.push(`${name}\n    ${err.message}`); }
}

const SR = 48000;
const BLOCK = 512;

// Apple's built-ins: always installed, no licence, stable identifiers.
const DELAY = 'aufx:dely:appl';
const LIMITER = 'aufx:lmtr:appl';       // reports 96 samples of lookahead
const DYNAMICS = 'aufx:dcmp:appl';      // reports 256 samples
const NBAND_EQ = 'aufx:nbeq:appl';
// A genuine third party, free of charge.
const VALHALLA = 'aufx:sMas:oDin';

const peak = (p) => { let m = 0; for (const v of p) m = Math.max(m, Math.abs(v)); return m; };
const maxDiff = (a, b) => {
  let m = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) m = Math.max(m, Math.abs(a[i] - b[i]));
  return m;
};
function tone(n, freq = 440, amp = 0.5) {
  const o = new Float32Array(n);
  for (let i = 0; i < n; i++) o[i] = amp * Math.sin(2 * Math.PI * freq * i / SR);
  return o;
}
function noise(n, amp = 0.4, seed = 1) {
  let s = seed;
  const o = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    o[i] = (s / 0x7fffffff * 2 - 1) * amp;
  }
  return o;
}
/** Push a signal through a loaded plugin in prepared-size blocks. */
function run(plugin, x) {
  const out = new Float32Array(x.length);
  for (let off = 0; off < x.length; off += BLOCK) {
    const n = Math.min(BLOCK, x.length - off);
    const slice = x.subarray(off, off + n);
    const r = plugin.process([slice, slice]);
    if (!r) return null;
    out.set(r[0], off);
  }
  return out;
}
function loaded(id, block = BLOCK) {
  const p = new AudioUnitPlugin();
  if (!p.load(id, SR, block, 2)) return null;
  return p;
}

// ── discovery ───────────────────────────────────────────────────────────────

test('discovery enumerates installed effects without instantiating them', () => {
  const t0 = Date.now();
  const fx = AudioUnitPlugin.discover('aufx');
  const ms = Date.now() - t0;
  assert.ok(fx.length > 0, 'no Audio Units found on this machine');
  // Metadata only. Instantiation is where plugins hang and demand
  // authorisation, so a scan that loaded each one could not be fast.
  assert.ok(ms < 3000, `discovery took ${ms} ms, which suggests it is loading plugins`);
  for (const p of fx) {
    assert.ok(p.identifier && p.identifier.split(':').length === 3, `bad identifier ${p.identifier}`);
  }
});

test('discovery finds the fixtures these tests rely on', () => {
  const ids = new Set(AudioUnitPlugin.discover('aufx').map((p) => p.identifier));
  for (const id of [DELAY, LIMITER, DYNAMICS, NBAND_EQ]) {
    assert.ok(ids.has(id), `${id} is not installed; the Apple built-ins should always be`);
  }
});

// ── instantiate, configure, process ─────────────────────────────────────────

test('a real Audio Unit loads and reports itself', () => {
  const p = loaded(DELAY);
  assert.ok(p, 'AUDelay did not load');
  assert.strictEqual(p.isLoaded(), true);
  assert.ok(/Delay/i.test(p.info().name), `unexpected name ${p.info().name}`);
  p.unload();
  assert.strictEqual(p.isLoaded(), false);
});

test('real audio goes through a real plugin and comes back changed', () => {
  // The claim that separates hosting from discovery.
  const p = loaded(DELAY);
  assert.ok(p);
  const input = tone(4096);
  const out = run(p, input);
  assert.ok(out, `render failed: ${p.lastError()}`);
  assert.ok(peak(out) > 0.01, 'the plugin returned silence');
  assert.ok(maxDiff(out, input) > 1e-4, 'the plugin returned its input unchanged');
  for (let i = 0; i < out.length; i++) assert.ok(Number.isFinite(out[i]), `non-finite at ${i}`);
  p.unload();
});

test('a genuine third-party plugin processes audio', () => {
  // Apple's own units are first-party to the OS. This one is not, and it is
  // free, so the proof does not rest on a licence.
  const p = loaded(VALHALLA);
  if (!p) {
    assert.fail('ValhallaSupermassive is not installed; install it or update this fixture');
  }
  const input = tone(4096);
  const out = run(p, input);
  assert.ok(out, `render failed: ${p.lastError()}`);
  assert.ok(maxDiff(out, input) > 1e-4, 'the third-party plugin did not change the audio');
  assert.ok(p.getParameters().length > 0, 'no parameters enumerated');
  p.unload();
});

test('processing is deterministic for the same input', () => {
  const input = noise(4096, 0.4, 7);
  const a = (() => { const p = loaded(DELAY); const o = run(p, input); p.unload(); return o; })();
  const b = (() => { const p = loaded(DELAY); const o = run(p, input); p.unload(); return o; })();
  assert.ok(a && b);
  assert.ok(maxDiff(a, b) < 1e-9, `two identical runs differed by ${maxDiff(a, b)}`);
});

// ── parameters ──────────────────────────────────────────────────────────────

test('parameters are enumerated with usable ranges', () => {
  const p = loaded(NBAND_EQ);
  assert.ok(p);
  const params = p.getParameters();
  assert.ok(params.length > 0, 'no parameters');
  for (const q of params) {
    assert.ok(typeof q.name === 'string', 'a parameter has no name');
    assert.ok(Number.isFinite(q.min) && Number.isFinite(q.max), `${q.name} has no range`);
    assert.ok(q.max >= q.min, `${q.name} has an inverted range`);
  }
  p.unload();
});

test('changing a parameter changes the rendered audio', () => {
  // Enumeration alone proves nothing. The parameter has to reach the DSP.
  const input = tone(4096, 1000, 0.5);

  const dry = (() => {
    const p = loaded(DELAY);
    p.setParameter(1, 0.0);        // dry/wet mix at 0%
    const o = run(p, input);
    p.unload();
    return o;
  })();
  const wet = (() => {
    const p = loaded(DELAY);
    p.setParameter(1, 100.0);      // dry/wet mix at 100%
    const o = run(p, input);
    p.unload();
    return o;
  })();

  assert.ok(dry && wet);
  assert.ok(maxDiff(dry, wet) > 1e-3,
    `changing the mix parameter did not change the audio (diff ${maxDiff(dry, wet)})`);
});

test('a parameter reads back the value it was set to', () => {
  const p = loaded(DELAY);
  const params = p.getParameters();
  const q = params[0];
  const target = q.min + (q.max - q.min) * 0.37;
  assert.strictEqual(p.setParameter(q.id, target), true);
  const got = p.getParameter(q.id);
  assert.ok(Math.abs(got - target) < Math.max(1e-3, Math.abs(target) * 1e-3),
    `set ${target}, read back ${got}`);
  p.unload();
});

// ── latency ─────────────────────────────────────────────────────────────────

test('a plugin that has latency reports it', () => {
  const p = loaded(LIMITER);
  assert.ok(p);
  const lat = p.getLatencySamples();
  assert.ok(lat > 0, 'AUPeakLimiter should report its lookahead latency');
  p.unload();
});

test('a plugin with no latency reports zero', () => {
  const p = loaded(NBAND_EQ);
  assert.ok(p);
  assert.strictEqual(p.getLatencySamples(), 0);
  p.unload();
});

// ── plugin latency IS graph latency ─────────────────────────────────────────

test('a plugin loaded into the graph contributes its latency to the graph', () => {
  const g = new AudioGraph(2);
  const src = g.addSource();
  const fx = g.addPlugin(LIMITER, SR, BLOCK);
  assert.notStrictEqual(fx, null, `plugin failed to load: ${g.pluginLastError()}`);
  const bus = g.addBus();
  g.connect(src, fx);
  g.connect(fx, bus);
  g.setOutput(bus);
  g.prepare(SR, BLOCK);

  const standalone = (() => { const p = loaded(LIMITER); const l = p.getLatencySamples(); p.unload(); return l; })();
  assert.strictEqual(g.getLatencySamples(), standalone,
    'the graph did not adopt the plugin\'s reported latency');
  assert.ok(standalone > 0, 'the fixture reports no latency, so this proves nothing');
});

test('the graph compensates a dry path against a latent plugin', () => {
  // There is no separate delay-compensation subsystem for plugins: the plugin
  // declares its latency, and the graph's existing machinery aligns the rest.
  const g = new AudioGraph(2);
  const src = g.addSource();
  const fx = g.addPlugin(LIMITER, SR, BLOCK);
  assert.notStrictEqual(fx, null);
  const bus = g.addBus();
  g.connect(src, fx); g.connect(fx, bus);   // plugin path
  g.connect(src, bus);                      // dry path, must be delayed
  g.setOutput(bus);
  g.prepare(SR, BLOCK);

  const lat = g.getNodeLatency(fx);
  assert.ok(lat > 0);
  assert.strictEqual(g.getEdgeDelay(src, bus), lat,
    'the dry path was not delayed to meet the plugin path');
});

test('two latent plugins in series accumulate in the graph', () => {
  const g = new AudioGraph(2);
  const src = g.addSource();
  const a = g.addPlugin(LIMITER, SR, BLOCK);
  const b = g.addPlugin(DYNAMICS, SR, BLOCK);
  assert.notStrictEqual(a, null);
  assert.notStrictEqual(b, null);
  const bus = g.addBus();
  g.connect(src, a); g.connect(a, b); g.connect(b, bus);
  g.setOutput(bus);
  g.prepare(SR, BLOCK);

  const la = (() => { const p = loaded(LIMITER); const l = p.getLatencySamples(); p.unload(); return l; })();
  const lb = (() => { const p = loaded(DYNAMICS); const l = p.getLatencySamples(); p.unload(); return l; })();
  assert.strictEqual(g.getLatencySamples(), la + lb,
    `series latency should be ${la} + ${lb}`);
});

test('two different latent plugins in parallel are aligned', () => {
  const g = new AudioGraph(2);
  const src = g.addSource();
  const a = g.addPlugin(LIMITER, SR, BLOCK);
  const b = g.addPlugin(DYNAMICS, SR, BLOCK);
  assert.notStrictEqual(a, null);
  assert.notStrictEqual(b, null);
  const bus = g.addBus();
  g.connect(src, a); g.connect(a, bus);
  g.connect(src, b); g.connect(b, bus);
  g.setOutput(bus);
  g.prepare(SR, BLOCK);

  const la = g.getNodeLatency(a);
  const lb = g.getNodeLatency(b);
  assert.notStrictEqual(la, lb, 'the two fixtures have equal latency, so this proves nothing');
  const deeper = Math.max(la, lb);
  assert.strictEqual(g.getEdgeDelay(a, bus), deeper - la);
  assert.strictEqual(g.getEdgeDelay(b, bus), deeper - lb);
  assert.strictEqual(g.getLatencySamples(), deeper);
});

test('a latent plugin on an aux send is compensated', () => {
  const g = new AudioGraph(2);
  const src = g.addSource();
  const aux = g.addBus();
  const fx = g.addPlugin(DYNAMICS, SR, BLOCK);
  assert.notStrictEqual(fx, null);
  const master = g.addBus();
  g.send(src, aux, { gain: 0.5 });
  g.connect(aux, fx);
  g.connect(fx, master);
  g.send(src, master, { gain: 1.0 });    // dry, shorter path
  g.setOutput(master);
  g.prepare(SR, BLOCK);

  assert.strictEqual(g.getEdgeDelay(src, master), g.getNodeLatency(fx),
    'the dry send was not compensated against the plugin on the aux');
});

test('a latent plugin inside a nested bus is compensated', () => {
  const g = new AudioGraph(2);
  const src = g.addSource();
  const sub = g.addBus();
  const fx = g.addPlugin(LIMITER, SR, BLOCK);
  const master = g.addBus();
  assert.notStrictEqual(fx, null);
  g.connect(src, sub);
  g.connect(sub, fx);
  g.connect(fx, master);
  g.connect(src, master);                // shallow path
  g.setOutput(master);
  g.prepare(SR, BLOCK);
  assert.strictEqual(g.getEdgeDelay(src, master), g.getNodeLatency(fx));
});

test('bypassing a plugin node does not change graph latency', () => {
  const g = new AudioGraph(2);
  const src = g.addSource();
  const fx = g.addPlugin(LIMITER, SR, BLOCK);
  assert.notStrictEqual(fx, null);
  const bus = g.addBus();
  g.connect(src, fx); g.connect(fx, bus);
  g.setOutput(bus);
  g.prepare(SR, BLOCK);
  const before = g.getLatencySamples();
  g.setBypassed(fx, true);
  g.prepare(SR, BLOCK);
  assert.strictEqual(g.getLatencySamples(), before,
    'bypassing a plugin re-timed the graph');
});

test('audio actually flows through a plugin inside the graph', () => {
  const g = new AudioGraph(2);
  const src = g.addSource();
  const fx = g.addPlugin(VALHALLA, SR, BLOCK);
  assert.notStrictEqual(fx, null, `plugin failed to load: ${g.pluginLastError()}`);
  const bus = g.addBus();
  g.connect(src, fx); g.connect(fx, bus);
  g.setOutput(bus);
  g.prepare(SR, BLOCK);

  const input = tone(4096);
  g.setSourceBuffer(src, 0, input);
  g.setSourceBuffer(src, 1, input);
  const [out] = g.process(4096, BLOCK);
  assert.ok(peak(out) > 0.001, 'the graph rendered silence through the plugin');
  assert.ok(maxDiff(out, input) > 1e-4, 'the plugin did not change the audio inside the graph');
  assert.strictEqual(g.pluginRenderFailures(fx), 0, 'the plugin reported render failures');
});

// ── state ───────────────────────────────────────────────────────────────────

test('plugin state saves, and restores across a destroy/reopen cycle', () => {
  // The session-reopen contract: instantiate, set up, save, destroy entirely,
  // instantiate again, restore, and get the same audio.
  const input = tone(4096, 1000, 0.5);
  const params = (() => { const p = loaded(DELAY); const q = p.getParameters(); p.unload(); return q; })();
  const target = params.find((q) => /mix|wet/i.test(q.name)) || params[1] || params[0];

  let blob = null;
  let before = null;
  {
    const p = loaded(DELAY);
    p.setParameter(target.id, target.min + (target.max - target.min) * 0.8);
    blob = p.saveState();
    assert.ok(blob && blob.length > 0, `saveState returned nothing: ${p.lastError()}`);
    before = run(p, input);
    p.unload();                      // destroyed completely
  }

  const p2 = loaded(DELAY);          // a fresh instance, default state
  const defaults = run(p2, input);
  p2.unload();

  const p3 = loaded(DELAY);
  assert.strictEqual(p3.restoreState(blob), true, `restoreState failed: ${p3.lastError()}`);
  const after = run(p3, input);
  p3.unload();

  assert.ok(before && defaults && after);
  assert.ok(maxDiff(before, defaults) > 1e-4,
    'the configured and default renders are identical, so this proves nothing');
  assert.ok(maxDiff(before, after) < 1e-6,
    `restored render differs from the saved one by ${maxDiff(before, after)}`);
});

test('a restored parameter reads back its saved value', () => {
  const p = loaded(DELAY);
  const q = p.getParameters()[0];
  const value = q.min + (q.max - q.min) * 0.61;
  p.setParameter(q.id, value);
  const blob = p.saveState();
  p.unload();

  const p2 = loaded(DELAY);
  p2.restoreState(blob);
  const got = p2.getParameter(q.id);
  p2.unload();
  assert.ok(Math.abs(got - value) < Math.max(1e-2, Math.abs(value) * 1e-2),
    `saved ${value}, restored ${got}`);
});

test('plugin state round-trips through the graph', () => {
  const g = new AudioGraph(2);
  const fx = g.addPlugin(DELAY, SR, BLOCK);
  assert.notStrictEqual(fx, null);
  const params = g.pluginGetParameters(fx);
  assert.ok(params.length > 0);
  g.pluginSetParameter(fx, params[0].id, params[0].max);
  const blob = g.pluginSaveState(fx);
  assert.ok(blob && blob.length > 0);

  const g2 = new AudioGraph(2);
  const fx2 = g2.addPlugin(DELAY, SR, BLOCK);
  assert.strictEqual(g2.pluginRestoreState(fx2, blob), true);
});

// ── failure containment ─────────────────────────────────────────────────────

test('a missing plugin fails cleanly and does not take down the session', () => {
  const p = new AudioUnitPlugin();
  assert.strictEqual(p.load('aufx:ZZZZ:ZZZZ', SR, BLOCK, 2), false);
  assert.ok(/no installed component/i.test(p.lastError()), `unhelpful error: ${p.lastError()}`);
  assert.strictEqual(p.isLoaded(), false);

  // And the process is still perfectly usable afterwards.
  const ok = loaded(DELAY);
  assert.ok(ok, 'a failed load broke subsequent loads');
  ok.unload();
});

test('a malformed identifier is refused with a reason', () => {
  const p = new AudioUnitPlugin();
  assert.strictEqual(p.load('nonsense', SR, BLOCK, 2), false);
  assert.ok(/malformed/i.test(p.lastError()), p.lastError());
});

test('a graph survives a plugin that will not load', () => {
  const g = new AudioGraph(2);
  const src = g.addSource();
  const missing = g.addPlugin('aufx:ZZZZ:ZZZZ', SR, BLOCK);
  assert.strictEqual(missing, null, 'a missing plugin should not yield a node');
  assert.ok(g.pluginLastError().length > 0, 'no reason was recorded');

  // The rest of the session still builds and renders.
  const bus = g.addBus();
  g.connect(src, bus);
  g.setOutput(bus);
  g.prepare(SR, BLOCK);
  g.setSourceBuffer(src, 0, tone(1024));
  g.setSourceBuffer(src, 1, tone(1024));
  assert.ok(peak(g.process(1024, BLOCK)[0]) > 0.01,
    'the session stopped working after a plugin failed to load');
});

test('operations on an unloaded plugin are refused, not crashes', () => {
  const p = new AudioUnitPlugin();
  assert.strictEqual(p.isLoaded(), false);
  assert.strictEqual(p.process([new Float32Array(64), new Float32Array(64)]), null);
  assert.strictEqual(p.getLatencySamples(), 0);
  assert.deepStrictEqual(p.getParameters(), []);
  assert.strictEqual(p.saveState(), null);
  assert.strictEqual(p.setParameter(0, 1.0), false);
});

test('a block larger than the plugin was prepared for is refused, not overrun', () => {
  const p = loaded(DELAY, 256);
  assert.ok(p);
  const tooBig = new Float32Array(4096);
  assert.strictEqual(p.process([tooBig, tooBig]), null);
  assert.ok(/block larger/i.test(p.lastError()), p.lastError());
  p.unload();
});

test('unloading twice is safe', () => {
  const p = loaded(DELAY);
  p.unload();
  p.unload();
  assert.strictEqual(p.isLoaded(), false);
});

// ── report ──────────────────────────────────────────────────────────────────

console.log(`\nAU hosting: ${passed} passed, ${failed} failed`);
for (const f of failures) console.log(`\n  FAIL: ${f}`);
console.log('');
process.exit(failed === 0 ? 0 : 1);
