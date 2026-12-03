#!/usr/bin/env node
// The graph state contract: a project format that reconstructs the live graph.
//
// THE TEST THAT MATTERS is the canonical round trip. Build a nontrivial session
// -- several tracks, parallel sends, two buses, a nested submix, unequal node
// latencies, automation, a master path -- render it, serialise it, destroy the
// graph completely, deserialise into a fresh one, and render again. The two
// renders must null. Anything the format fails to carry shows up as residue.
//
//   node native/tests/graph-session.js

const assert = require('assert');
const path = require('path');
const S = require(path.join(__dirname, '..', 'lib', 'graph-session.js'));

let passed = 0;
let failed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed++; }
  catch (err) { failed++; failures.push(`${name}\n    ${err.message}`); }
}

const SR = 48000;
const peak = (p) => { let m = 0; for (const v of p) m = Math.max(m, Math.abs(v)); return m; };
const noise = (n, amp = 0.5, seed = 1) => {
  let s = seed;
  const o = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    o[i] = (s / 0x7fffffff * 2 - 1) * amp;
  }
  return o;
};

/**
 * A deliberately nontrivial session, exactly as the contract describes.
 *
 *   vox   ──► voxHP(64) ──┐
 *                          ├─► subMix ──► master
 *   gtr   ──► gtrComp(160)─┘        ▲
 *     │                             │
 *     └── pre-fader send ──► aux ──► auxFx(96) ──┘
 *
 *   drums ──────────────────────────────────────► master   (dry, unequal path)
 */
function makeSession() {
  const s = S.createSession({ sampleRate: SR, channels: 2, maxBlockSize: 512 });

  S.addNode(s, { id: 'vox', type: 'source', role: 'track', fader: 0.8, pan: -0.3 });
  S.addNode(s, { id: 'gtr', type: 'source', role: 'track', fader: 0.6, pan: 0.4 });
  S.addNode(s, { id: 'drums', type: 'source', role: 'track', fader: 0.7 });

  S.addNode(s, { id: 'voxHP', type: 'latency', role: 'processor', params: { latencySamples: 64 } });
  S.addNode(s, { id: 'gtrComp', type: 'latency', role: 'processor', params: { latencySamples: 160 } });
  S.addNode(s, { id: 'auxFx', type: 'latency', role: 'processor', params: { latencySamples: 96 } });

  S.addNode(s, { id: 'aux', type: 'bus', role: 'aux' });
  S.addNode(s, { id: 'subMix', type: 'bus', role: 'bus' });
  S.addNode(s, { id: 'master', type: 'bus', role: 'master', fader: 0.9 });

  S.connect(s, 'vox', 'voxHP');
  S.connect(s, 'voxHP', 'subMix', { gain: 0.9 });
  S.connect(s, 'gtr', 'gtrComp');
  S.connect(s, 'gtrComp', 'subMix', { gain: 0.7 });
  S.connect(s, 'gtr', 'aux', { gain: 0.35, tap: 'pre' });   // pre-fader send
  S.connect(s, 'aux', 'auxFx');
  S.connect(s, 'auxFx', 'master', { gain: 0.5 });
  S.connect(s, 'subMix', 'master', { gain: 1.0 });
  S.connect(s, 'drums', 'master', { gain: 0.8 });           // shortest path

  S.automate(s, { node: 'vox' }, 'fader', [
    { at: 500, value: 0.4, durationSamples: 400 },
    { at: 2000, value: 0.95 },
  ]);
  S.automate(s, { node: 'gtr' }, 'pan', [
    { at: 800, value: -0.6, durationSamples: 900 },
  ]);
  S.automate(s, { node: 'drums' }, 'mute', [
    { at: 1500, value: 1.0 },
    { at: 2500, value: 0.0 },
  ]);
  S.automate(s, { send: ['auxFx', 'master'] }, 'level', [
    { at: 300, value: 0.2, durationSamples: 600 },
  ]);
  S.automate(s, { send: ['gtr', 'aux'] }, 'enable', [
    { at: 1200, value: 0.0 },
    { at: 2200, value: 1.0 },
  ]);

  S.setOutput(s, 'master');
  return s;
}

const FRAMES = 4000;
const VOX = noise(FRAMES, 0.4, 11);
const GTR = noise(FRAMES, 0.4, 13);
const DRM = noise(FRAMES, 0.4, 17);

/** Build, feed the same media, render. Media is referenced, not stored. */
function render(session, block = 0) {
  const { graph, ids } = S.buildGraph(session);
  for (const [id, buf] of [['vox', VOX], ['gtr', GTR], ['drums', DRM]]) {
    graph.setSourceBuffer(ids.get(id), 0, buf);
    graph.setSourceBuffer(ids.get(id), 1, buf);
  }
  return block > 0 ? graph.process(FRAMES, block) : graph.process(FRAMES);
}

// ── the canonical round trip ────────────────────────────────────────────────

test('a serialised session reconstructs to a bit-identical render', () => {
  const original = makeSession();
  const before = render(original);
  assert.ok(peak(before[0]) > 0.05, 'the fixture rendered silence; it proves nothing');

  const json = S.serialize(original);

  // Destroy the graph and the document completely. Nothing from the first
  // construction may survive into the second.
  const restored = S.deserialize(json);
  const after = render(restored);

  for (let c = 0; c < 2; c++) {
    let worst = 0;
    let at = -1;
    for (let i = 0; i < FRAMES; i++) {
      const d = Math.abs(before[c][i] - after[c][i]);
      if (d > worst) { worst = d; at = i; }
    }
    assert.ok(worst < 1e-9,
      `channel ${c} differs by ${worst} at sample ${at} after a save/reopen round trip`);
  }
});

test('the round trip survives a second generation', () => {
  // Serialise the deserialised document again. A format that loses a field
  // silently often survives one pass and not two.
  const a = S.serialize(makeSession());
  const b = S.serialize(S.deserialize(a));
  assert.strictEqual(a, b, 'the document changed on a second serialisation');
});

test('the reconstructed graph reports the same latency', () => {
  const original = makeSession();
  const g1 = S.buildGraph(original);
  const g2 = S.buildGraph(S.deserialize(S.serialize(original)));
  assert.strictEqual(g2.graph.getLatencySamples(), g1.graph.getLatencySamples());
  assert.ok(g1.graph.getLatencySamples() > 0, 'the fixture has no latency to compensate');
});

test('the reconstructed graph compensates the same edges', () => {
  const original = makeSession();
  const a = S.buildGraph(original);
  const b = S.buildGraph(S.deserialize(S.serialize(original)));
  for (const c of original.connections) {
    const da = a.graph.getEdgeDelay(a.ids.get(c.from), a.ids.get(c.to));
    const db = b.graph.getEdgeDelay(b.ids.get(c.from), b.ids.get(c.to));
    assert.strictEqual(db, da, `edge ${c.from} -> ${c.to} compensated differently`);
  }
});

test('the round trip holds at every block size', () => {
  const original = makeSession();
  const restored = S.deserialize(S.serialize(original));
  for (const block of [1, 32, 64, 333, 512]) {
    const a = render(original, block);
    const b = render(restored, block);
    let worst = 0;
    for (let i = 0; i < FRAMES; i++) worst = Math.max(worst, Math.abs(a[0][i] - b[0][i]));
    assert.ok(worst < 1e-9, `block ${block} differs by ${worst}`);
  }
});

// ── the format carries each thing it claims to ──────────────────────────────
//
// A round trip proves the whole is preserved. These prove WHICH field carries
// each property, so a future change that drops one is attributable.

function roundTrip(mutate) {
  const s = makeSession();
  mutate(s);
  return render(S.deserialize(S.serialize(s)));
}

test('changing a fader changes the reconstructed render', () => {
  const base = render(makeSession());
  const moved = roundTrip((s) => { s.nodes.find((n) => n.id === 'vox').fader = 0.1; });
  let worst = 0;
  for (let i = 0; i < FRAMES; i++) worst = Math.max(worst, Math.abs(base[0][i] - moved[0][i]));
  assert.ok(worst > 1e-4, 'the fader is not carried by the format');
});

test('changing a pan changes the reconstructed render', () => {
  const base = render(makeSession());
  const moved = roundTrip((s) => { s.nodes.find((n) => n.id === 'gtr').pan = -1.0; });
  let worst = 0;
  for (let i = 0; i < FRAMES; i++) worst = Math.max(worst, Math.abs(base[0][i] - moved[0][i]));
  assert.ok(worst > 1e-4, 'pan is not carried by the format');
});

test('changing a mute changes the reconstructed render', () => {
  const base = render(makeSession());
  const moved = roundTrip((s) => { s.nodes.find((n) => n.id === 'drums').muted = true; });
  let worst = 0;
  for (let i = 0; i < FRAMES; i++) worst = Math.max(worst, Math.abs(base[0][i] - moved[0][i]));
  assert.ok(worst > 1e-4, 'mute is not carried by the format');
});

test('changing a bypass changes the reconstructed render', () => {
  const base = render(makeSession());
  const moved = roundTrip((s) => { s.nodes.find((n) => n.id === 'voxHP').bypassed = true; });
  let worst = 0;
  for (let i = 0; i < FRAMES; i++) worst = Math.max(worst, Math.abs(base[0][i] - moved[0][i]));
  assert.ok(worst > 1e-4, 'bypass is not carried by the format');
});

test('changing a send level changes the reconstructed render', () => {
  const base = render(makeSession());
  const moved = roundTrip((s) => {
    s.connections.find((c) => c.from === 'subMix' && c.to === 'master').gain = 0.2;
  });
  let worst = 0;
  for (let i = 0; i < FRAMES; i++) worst = Math.max(worst, Math.abs(base[0][i] - moved[0][i]));
  assert.ok(worst > 1e-4, 'send level is not carried by the format');
});

test('changing a send tap changes the reconstructed render', () => {
  const base = render(makeSession());
  const moved = roundTrip((s) => {
    s.connections.find((c) => c.from === 'gtr' && c.to === 'aux').tap = 'post';
  });
  let worst = 0;
  for (let i = 0; i < FRAMES; i++) worst = Math.max(worst, Math.abs(base[0][i] - moved[0][i]));
  assert.ok(worst > 1e-4, 'the pre/post tap is not carried by the format');
});

test('disabling a send changes the reconstructed render', () => {
  const base = render(makeSession());
  const moved = roundTrip((s) => {
    s.connections.find((c) => c.from === 'drums' && c.to === 'master').enabled = false;
  });
  let worst = 0;
  for (let i = 0; i < FRAMES; i++) worst = Math.max(worst, Math.abs(base[0][i] - moved[0][i]));
  assert.ok(worst > 1e-4, 'the send enable flag is not carried by the format');
});

test('changing a processor latency changes the reconstructed graph', () => {
  const s = makeSession();
  const a = S.buildGraph(s).graph.getLatencySamples();
  s.nodes.find((n) => n.id === 'gtrComp').params.latencySamples = 400;
  const b = S.buildGraph(S.deserialize(S.serialize(s))).graph.getLatencySamples();
  assert.notStrictEqual(b, a, 'processor latency is not carried by the format');
});

test('dropping the automation changes the reconstructed render', () => {
  const base = render(makeSession());
  const moved = roundTrip((s) => { s.automation = []; });
  let worst = 0;
  for (let i = 0; i < FRAMES; i++) worst = Math.max(worst, Math.abs(base[0][i] - moved[0][i]));
  assert.ok(worst > 1e-4, 'automation is not carried by the format');
});

test('every automated parameter is individually carried', () => {
  const base = render(makeSession());
  for (const idx of [0, 1, 2, 3, 4]) {
    const moved = roundTrip((s) => { s.automation.splice(idx, 1); });
    let worst = 0;
    for (let i = 0; i < FRAMES; i++) worst = Math.max(worst, Math.abs(base[0][i] - moved[0][i]));
    assert.ok(worst > 1e-5,
      `removing automation lane ${idx} did not change the render, so it is not carried`);
  }
});

// ── the schema ──────────────────────────────────────────────────────────────

test('the document records its schema version', () => {
  const s = makeSession();
  assert.strictEqual(s.schemaVersion, S.SCHEMA_VERSION);
  assert.ok(JSON.parse(S.serialize(s)).schemaVersion === S.SCHEMA_VERSION);
});

test('a future schema version is refused, not guessed at', () => {
  const s = makeSession();
  const doc = JSON.parse(S.serialize(s));
  doc.schemaVersion = 999;
  assert.throws(() => S.deserialize(JSON.stringify(doc)), /schema version/i);
});

test('node roles survive the round trip', () => {
  const s = S.deserialize(S.serialize(makeSession()));
  assert.strictEqual(s.nodes.find((n) => n.id === 'master').role, 'master');
  assert.strictEqual(s.nodes.find((n) => n.id === 'aux').role, 'aux');
  assert.strictEqual(s.nodes.find((n) => n.id === 'vox').role, 'track');
  assert.strictEqual(s.nodes.find((n) => n.id === 'subMix').role, 'bus');
});

test('channel configuration survives the round trip', () => {
  const s = S.deserialize(S.serialize(makeSession()));
  assert.strictEqual(s.channels, 2);
  for (const n of s.nodes) assert.strictEqual(n.channels, 2);
});

test('a place for plugin identity, state and latency exists from the start', () => {
  // Reserved deliberately, so plugin work attaches to a defined place rather
  // than growing a parallel format later.
  const s = S.deserialize(S.serialize(makeSession()));
  assert.ok(Array.isArray(s.plugins));
  for (const n of s.nodes) assert.ok('plugin' in n);
});

test('the output node survives the round trip', () => {
  const s = S.deserialize(S.serialize(makeSession()));
  assert.strictEqual(s.output, 'master');
});

// ── the document records what was asked for ────────────────────────────────
//
// The round trip above compares two renders built the same way, so a field the
// format drops CONSISTENTLY is invisible to it: both sides lose it and they
// still null. These tests close that hole by checking the document itself, and
// then that the built graph reflects the document.

test('addNode records the mixer state it was given', () => {
  const s = S.createSession();
  S.addNode(s, {
    id: 'n', type: 'gain', role: 'track',
    params: { gain: 0.3 }, fader: 0.42, pan: -0.7, muted: true, bypassed: true,
  });
  const n = s.nodes[0];
  assert.strictEqual(n.fader, 0.42, 'fader was not recorded');
  assert.strictEqual(n.pan, -0.7, 'pan was not recorded');
  assert.strictEqual(n.muted, true, 'mute was not recorded');
  assert.strictEqual(n.bypassed, true, 'bypass was not recorded');
  assert.strictEqual(n.role, 'track', 'role was not recorded');
  assert.strictEqual(n.params.gain, 0.3, 'construction params were not recorded');
  assert.ok('plugin' in n, 'no plugin slot was reserved');
});

test('connect records the send parameters it was given', () => {
  const s = S.createSession();
  S.addNode(s, { id: 'a', type: 'source' });
  S.addNode(s, { id: 'b', type: 'bus' });
  S.connect(s, 'a', 'b', { gain: 0.33, tap: 'pre', enabled: false });
  const c = s.connections[0];
  assert.strictEqual(c.gain, 0.33, 'send level was not recorded');
  assert.strictEqual(c.tap, 'pre', 'send tap was not recorded');
  assert.strictEqual(c.enabled, false, 'send enable was not recorded');
});

test('automate records ramp durations, not just positions', () => {
  const s = S.createSession();
  S.addNode(s, { id: 'a', type: 'source' });
  S.automate(s, { node: 'a' }, 'fader', [{ at: 100, value: 0.5, durationSamples: 250 }]);
  assert.strictEqual(s.automation[0].events[0].durationSamples, 250,
    'the ramp duration was not recorded, so every ramp would reconstruct as a step');
});

test('the built graph reflects every mixer field in the document', () => {
  const s = S.createSession();
  S.addNode(s, { id: 'src', type: 'source', fader: 0.42, pan: -0.7, muted: true });
  S.addNode(s, { id: 'proc', type: 'latency', params: { latencySamples: 123 }, bypassed: true });
  S.addNode(s, { id: 'out', type: 'bus' });
  S.connect(s, 'src', 'proc');
  S.connect(s, 'proc', 'out', { gain: 0.33, tap: 'pre', enabled: false });
  S.setOutput(s, 'out');

  const { graph, ids } = S.buildGraph(S.deserialize(S.serialize(s)));
  assert.ok(Math.abs(graph.getFader(ids.get('src')) - 0.42) < 1e-6, 'fader did not reach the graph');
  assert.ok(Math.abs(graph.getPan(ids.get('src')) - -0.7) < 1e-6, 'pan did not reach the graph');
  assert.strictEqual(graph.isMuted(ids.get('src')), true, 'mute did not reach the graph');
  assert.strictEqual(graph.isBypassed(ids.get('proc')), true, 'bypass did not reach the graph');
  assert.ok(Math.abs(graph.getSendGain(ids.get('proc'), ids.get('out')) - 0.33) < 1e-6,
    'send level did not reach the graph');
  assert.strictEqual(graph.getSendTap(ids.get('proc'), ids.get('out')), 'pre',
    'send tap did not reach the graph');
  assert.strictEqual(graph.isSendEnabled(ids.get('proc'), ids.get('out')), false,
    'send enable did not reach the graph');
  assert.strictEqual(graph.getLatencySamples(), 123,
    'processor construction params did not reach the graph');
});

test('a reconstructed ramp is still a ramp, not a step', () => {
  // If the duration were dropped, the value would jump at `at` instead of
  // sliding to its target. Checked on the rebuilt graph, mid-ramp.
  const s = S.createSession({ sampleRate: SR, channels: 1, maxBlockSize: 512 });
  S.addNode(s, { id: 'src', type: 'source' });
  S.addNode(s, { id: 'out', type: 'bus' });
  S.connect(s, 'src', 'out');
  S.setOutput(s, 'out');
  S.automate(s, { node: 'src' }, 'fader', [{ at: 100, value: 0.0, durationSamples: 200 }]);

  const { graph, ids } = S.buildGraph(S.deserialize(S.serialize(s)));
  const dc = new Float32Array(500).fill(1.0);
  graph.setSourceBuffer(ids.get('src'), 0, dc);
  const [out] = graph.process(500);
  assert.ok(Math.abs(out[99] - 1.0) < 1e-6, 'the ramp started early');
  assert.ok(out[200] > 0.3 && out[200] < 0.7,
    `mid-ramp value was ${out[200]}; a dropped duration turns this into a step`);
  assert.ok(Math.abs(out[300]) < 1e-6, 'the ramp did not reach its target');
});

test('the output node reaches the rebuilt graph', () => {
  const s = S.createSession({ sampleRate: SR, channels: 1 });
  S.addNode(s, { id: 'src', type: 'source' });
  S.addNode(s, { id: 'out', type: 'bus' });
  S.connect(s, 'src', 'out');
  S.setOutput(s, 'out');
  const { graph, ids } = S.buildGraph(S.deserialize(S.serialize(s)));
  graph.setSourceBuffer(ids.get('src'), 0, noise(300, 0.5, 5));
  assert.ok(peak(graph.process(300)[0]) > 0.05,
    'the rebuilt graph rendered silence, so the output node was not restored');
});

// ── validation ──────────────────────────────────────────────────────────────

test('a duplicate node id is refused', () => {
  const s = S.createSession();
  S.addNode(s, { id: 'a', type: 'bus' });
  assert.throws(() => S.addNode(s, { id: 'a', type: 'bus' }), /duplicate/);
});

test('an unknown node type is refused', () => {
  const s = S.createSession();
  assert.throws(() => S.addNode(s, { id: 'a', type: 'reverb' }), /unknown node type/);
});

test('a connection to a missing node is refused', () => {
  const s = S.createSession();
  S.addNode(s, { id: 'a', type: 'bus' });
  assert.throws(() => S.connect(s, 'a', 'ghost'), /unknown node/);
});

test('an invalid tap is refused', () => {
  const s = S.createSession();
  S.addNode(s, { id: 'a', type: 'source' });
  S.addNode(s, { id: 'b', type: 'bus' });
  assert.throws(() => S.connect(s, 'a', 'b', { tap: 'sideways' }), /tap must be/);
});

test('automation on a non-automatable parameter is refused', () => {
  const s = S.createSession();
  S.addNode(s, { id: 'a', type: 'source' });
  assert.throws(() => S.automate(s, { node: 'a' }, 'wobble', [{ at: 0, value: 1 }]),
    /not automatable/);
});

test('automation on a send that does not exist is refused', () => {
  const s = S.createSession();
  S.addNode(s, { id: 'a', type: 'source' });
  S.addNode(s, { id: 'b', type: 'bus' });
  S.automate(s, { send: ['a', 'b'] }, 'level', [{ at: 0, value: 0.5 }]);
  assert.throws(() => S.validate(s), /send that does not exist/);
});

test('a document describing a cycle is refused at build time', () => {
  const s = S.createSession();
  S.addNode(s, { id: 'a', type: 'bus' });
  S.addNode(s, { id: 'b', type: 'bus' });
  S.connect(s, 'a', 'b');
  s.connections.push({ from: 'b', to: 'a', gain: 1.0, tap: 'post', enabled: true });
  assert.throws(() => S.buildGraph(s), /cyclic|could not connect/i);
});

test('a non-finite automation value is refused', () => {
  const s = S.createSession();
  S.addNode(s, { id: 'a', type: 'source' });
  assert.throws(() => S.automate(s, { node: 'a' }, 'fader', [{ at: 0, value: NaN }]), /finite/);
});

// ── report ──────────────────────────────────────────────────────────────────

console.log(`\ngraph session: ${passed} passed, ${failed} failed`);
for (const f of failures) console.log(`\n  FAIL: ${f}`);
console.log('');
process.exit(failed === 0 ? 0 : 1);
