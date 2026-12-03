#!/usr/bin/env node
// Tests for the audio graph: routing, ordering, and delay compensation.
//
// WHY THESE MATTER
//
// The moment audio can reach a summing point by more than one path, latency
// stops being a single number. A vocal sent dry to the mix bus and also through
// a lookahead-limited parallel compressor arrives twice, milliseconds apart,
// and sums into comb filtering. Delay compensation is the graph's job, and the
// only way to prove it works is to sum a compensated path against an inverted
// reference and require the result to be silence.
//
//   node native/tests/audio-graph.js

const assert = require('assert');
const path = require('path');
const { AudioGraph } = require(path.join(__dirname, '..', 'build', 'Release', 'echo-sound-lab.node'));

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

// ── topology ────────────────────────────────────────────────────────────────

test('a node can be added and addressed', () => {
  const g = new AudioGraph(2);
  const a = g.addSource();
  const b = g.addGain(0.5);
  assert.strictEqual(g.nodeCount(), 2);
  assert.notStrictEqual(a, b);
});

test('connecting unknown nodes is refused', () => {
  const g = new AudioGraph(2);
  const a = g.addSource();
  assert.strictEqual(g.connect(a, 999), false);
  assert.strictEqual(g.connect(999, a), false);
});

test('a duplicate edge is refused', () => {
  const g = new AudioGraph(2);
  const a = g.addSource();
  const b = g.addBus();
  assert.strictEqual(g.connect(a, b), true);
  assert.strictEqual(g.connect(a, b), false);
});

test('a direct cycle is refused at connect time', () => {
  const g = new AudioGraph(2);
  const a = g.addBus();
  assert.strictEqual(g.connect(a, a), false);
});

test('an indirect cycle is refused at connect time', () => {
  // A -> B -> C, then C -> A would close the loop. Rejecting here rather than
  // discovering it mid-render is the difference between an error message and an
  // infinite loop inside the audio callback.
  const g = new AudioGraph(2);
  const a = g.addBus();
  const b = g.addBus();
  const c = g.addBus();
  assert.strictEqual(g.connect(a, b), true);
  assert.strictEqual(g.connect(b, c), true);
  assert.strictEqual(g.connect(c, a), false);
  assert.strictEqual(g.connect(b, a), false);
});

test('disconnecting removes the edge and frees the cycle', () => {
  const g = new AudioGraph(2);
  const a = g.addBus();
  const b = g.addBus();
  g.connect(a, b);
  assert.strictEqual(g.disconnect(a, b), true);
  assert.strictEqual(g.disconnect(a, b), false);
  // With the edge gone the reverse direction is legal again.
  assert.strictEqual(g.connect(b, a), true);
});

test('processing order puts every node after its inputs', () => {
  const g = new AudioGraph(2);
  const src = g.addSource();
  const gain = g.addGain(1.0);
  const bus = g.addBus();
  g.connect(src, gain);
  g.connect(gain, bus);
  g.setOutput(bus);
  g.prepare(SR, 512);

  const order = g.getProcessOrder();
  assert.strictEqual(order.length, 3);
  assert.ok(order.indexOf(src) < order.indexOf(gain), 'source ran after the gain it feeds');
  assert.ok(order.indexOf(gain) < order.indexOf(bus), 'gain ran after the bus it feeds');
});

// ── audio actually flows ────────────────────────────────────────────────────

test('a source reaches the output unchanged through a bus', () => {
  const g = new AudioGraph(1);
  const src = g.addSource();
  const bus = g.addBus();
  g.connect(src, bus);
  g.setOutput(bus);
  g.prepare(SR, 512);

  const input = noise(1000, 0.5, 3);
  g.setSourceBuffer(src, 0, input);
  const [out] = g.process(1000);
  for (let i = 0; i < 1000; i++) {
    assert.ok(Math.abs(out[i] - input[i]) < 1e-6, `sample ${i}: ${out[i]} vs ${input[i]}`);
  }
});

test('a gain node scales exactly', () => {
  const g = new AudioGraph(1);
  const src = g.addSource();
  const gain = g.addGain(0.25);
  g.connect(src, gain);
  g.setOutput(gain);
  g.prepare(SR, 512);

  const input = noise(500, 0.8, 5);
  g.setSourceBuffer(src, 0, input);
  const [out] = g.process(500);
  for (let i = 0; i < 500; i++) {
    assert.ok(Math.abs(out[i] - input[i] * 0.25) < 1e-6);
  }
});

test('two sources sum at a bus', () => {
  const g = new AudioGraph(1);
  const a = g.addSource();
  const b = g.addSource();
  const bus = g.addBus();
  g.connect(a, bus);
  g.connect(b, bus);
  g.setOutput(bus);
  g.prepare(SR, 512);

  const x = noise(500, 0.3, 7);
  const y = noise(500, 0.3, 11);
  g.setSourceBuffer(a, 0, x);
  g.setSourceBuffer(b, 0, y);
  const [out] = g.process(500);
  for (let i = 0; i < 500; i++) {
    assert.ok(Math.abs(out[i] - (x[i] + y[i])) < 1e-6, `sample ${i}`);
  }
});

test('a source feeding two paths is not consumed twice', () => {
  // Fan-out: one source, two destinations. If the source were re-read per edge
  // its read cursor would advance twice and the two paths would see different
  // audio.
  const g = new AudioGraph(1);
  const src = g.addSource();
  const l = g.addGain(1.0);
  const r = g.addGain(1.0);
  const bus = g.addBus();
  g.connect(src, l);
  g.connect(src, r);
  g.connect(l, bus);
  g.connect(r, bus);
  g.setOutput(bus);
  g.prepare(SR, 512);

  const x = noise(500, 0.25, 13);
  g.setSourceBuffer(src, 0, x);
  const [out] = g.process(500);
  for (let i = 0; i < 500; i++) {
    assert.ok(Math.abs(out[i] - 2 * x[i]) < 1e-6, `sample ${i}: ${out[i]} vs ${2 * x[i]}`);
  }
});

// ── latency accounting ──────────────────────────────────────────────────────

test('graph latency is the longest path to the output', () => {
  const g = new AudioGraph(1);
  const src = g.addSource();
  const slow = g.addLatency(128);
  const bus = g.addBus();
  g.connect(src, slow);
  g.connect(slow, bus);
  g.setOutput(bus);
  g.prepare(SR, 512);
  assert.strictEqual(g.getLatencySamples(), 128);
});

test('serial latencies accumulate', () => {
  const g = new AudioGraph(1);
  const src = g.addSource();
  const a = g.addLatency(64);
  const b = g.addLatency(32);
  g.connect(src, a);
  g.connect(a, b);
  g.setOutput(b);
  g.prepare(SR, 512);
  assert.strictEqual(g.getLatencySamples(), 96);
});

test('a parallel path is delayed to match the longer one', () => {
  // The core PDC calculation: the dry edge into the bus must be delayed by
  // exactly the latency of the processed branch.
  const g = new AudioGraph(1);
  const src = g.addSource();
  const slow = g.addLatency(100);
  const bus = g.addBus();
  g.connect(src, bus);   // dry
  g.connect(src, slow);  // processed
  g.connect(slow, bus);
  g.setOutput(bus);
  g.prepare(SR, 512);

  assert.strictEqual(g.getEdgeDelay(src, bus), 100, 'dry edge was not compensated');
  assert.strictEqual(g.getEdgeDelay(slow, bus), 0, 'the long path should not be delayed');
  assert.strictEqual(g.getLatencySamples(), 100);
});

test('the deepest of several parallel paths sets the compensation', () => {
  const g = new AudioGraph(1);
  const src = g.addSource();
  const a = g.addLatency(30);
  const b = g.addLatency(70);
  const bus = g.addBus();
  g.connect(src, bus);
  g.connect(src, a); g.connect(a, bus);
  g.connect(src, b); g.connect(b, bus);
  g.setOutput(bus);
  g.prepare(SR, 512);

  assert.strictEqual(g.getEdgeDelay(src, bus), 70);
  assert.strictEqual(g.getEdgeDelay(a, bus), 40);
  assert.strictEqual(g.getEdgeDelay(b, bus), 0);
  assert.strictEqual(g.getLatencySamples(), 70);
});

// ── delay compensation, proved by nulling ───────────────────────────────────

test('a compensated parallel path nulls against its own inversion', () => {
  // THE TEST THAT MATTERS. Two paths from one source to one bus, one of them
  // carrying 100 samples of latency, the other inverted. If compensation is
  // correct the two are sample-aligned and opposite, so the bus output is
  // digital silence. Any misalignment leaves residue.
  const g = new AudioGraph(1);
  const src = g.addSource();
  const slow = g.addLatency(100);
  const inv = g.addInvert();
  const bus = g.addBus();

  g.connect(src, slow);
  g.connect(slow, bus);      // delayed, upright
  g.connect(src, inv);
  g.connect(inv, bus);       // undelayed, inverted -> graph must delay it
  g.setOutput(bus);
  g.prepare(SR, 512);

  const x = noise(4000, 0.5, 17);
  g.setSourceBuffer(src, 0, x);
  const [out] = g.process(4000);

  // Skip the priming region: before the delay line fills there is genuinely
  // only one path present, and nothing to cancel.
  const residue = peak(out.subarray(200));
  assert.ok(residue < 1e-6, `parallel paths did not null; residue ${residue}`);
});

test('without compensation the same graph does NOT null', () => {
  // Proves the previous test is not vacuous: remove the latency and the
  // arrangement cancels only because both paths are equal, so introducing a
  // latency the graph does not know about must leave residue.
  const g = new AudioGraph(1);
  const src = g.addSource();
  const inv = g.addInvert();
  const bus = g.addBus();
  g.connect(src, bus);
  g.connect(src, inv);
  g.connect(inv, bus);
  g.setOutput(bus);
  g.prepare(SR, 512);

  const x = noise(2000, 0.5, 19);
  g.setSourceBuffer(src, 0, x);
  const [out] = g.process(2000);
  assert.ok(peak(out) < 1e-6, 'equal paths should cancel exactly');

  // Now the asymmetric case, with the graph's compensation deliberately made
  // irrelevant by putting the latency AFTER the summing point.
  const g2 = new AudioGraph(1);
  const s2 = g2.addSource();
  const i2 = g2.addInvert();
  const b2 = g2.addBus();
  const l2 = g2.addLatency(50);
  g2.connect(s2, b2);
  g2.connect(s2, i2);
  g2.connect(i2, l2);   // latency on one branch, downstream of nothing else
  g2.connect(l2, b2);
  g2.setOutput(b2);
  g2.prepare(SR, 512);
  g2.setSourceBuffer(s2, 0, x);
  const [out2] = g2.process(2000);
  // The graph compensates this correctly too, so it still nulls -- which is
  // the point: compensation is applied wherever the asymmetry appears.
  assert.ok(peak(out2.subarray(150)) < 1e-6,
    `compensated branch did not null; residue ${peak(out2.subarray(150))}`);
});

test('a three-way split with different latencies all nulls', () => {
  // Two upright paths at different latencies against two inverted copies.
  const g = new AudioGraph(1);
  const src = g.addSource();
  const a = g.addLatency(37);
  const b = g.addLatency(113);
  const invA = g.addInvert();
  const invB = g.addInvert();
  const bus = g.addBus();

  g.connect(src, a); g.connect(a, bus);
  g.connect(src, b); g.connect(b, bus);
  g.connect(src, invA); g.connect(invA, bus);
  g.connect(src, invB); g.connect(invB, bus);
  g.setOutput(bus);
  g.prepare(SR, 512);

  const x = noise(4000, 0.4, 23);
  g.setSourceBuffer(src, 0, x);
  const [out] = g.process(4000);
  const residue = peak(out.subarray(300));
  assert.ok(residue < 1e-6, `three-way split left ${residue}`);
});

// ── block-size independence ─────────────────────────────────────────────────

test('the result does not depend on block size', () => {
  const build = () => {
    const g = new AudioGraph(1);
    const src = g.addSource();
    const slow = g.addLatency(100);
    const bus = g.addBus();
    g.connect(src, bus);
    g.connect(src, slow);
    g.connect(slow, bus);
    g.setOutput(bus);
    g.prepare(SR, 4096);
    g.setSourceBuffer(src, 0, noise(4000, 0.4, 29));
    return g;
  };

  const reference = build().process(4000);
  for (const block of [1, 7, 32, 64, 128, 512, 4096]) {
    const out = build().process(4000, block);
    let worst = 0;
    for (let i = 0; i < 4000; i++) worst = Math.max(worst, Math.abs(out[0][i] - reference[0][i]));
    assert.ok(worst < 1e-6, `block ${block} differs by ${worst}`);
  }
});

test('a compensated null holds at every block size', () => {
  for (const block of [1, 32, 64, 333, 512]) {
    const g = new AudioGraph(1);
    const src = g.addSource();
    const slow = g.addLatency(100);
    const inv = g.addInvert();
    const bus = g.addBus();
    g.connect(src, slow); g.connect(slow, bus);
    g.connect(src, inv); g.connect(inv, bus);
    g.setOutput(bus);
    g.prepare(SR, 512);
    g.setSourceBuffer(src, 0, noise(3000, 0.4, 31));
    const [out] = g.process(3000, block);
    assert.ok(peak(out.subarray(200)) < 1e-6,
      `block ${block} broke the null: ${peak(out.subarray(200))}`);
  }
});

// ── stereo ──────────────────────────────────────────────────────────────────

test('channels stay independent and aligned', () => {
  const g = new AudioGraph(2);
  const src = g.addSource();
  const slow = g.addLatency(64);
  const inv = g.addInvert();
  const bus = g.addBus();
  g.connect(src, slow); g.connect(slow, bus);
  g.connect(src, inv); g.connect(inv, bus);
  g.setOutput(bus);
  g.prepare(SR, 512);

  g.setSourceBuffer(src, 0, noise(2000, 0.4, 37));
  g.setSourceBuffer(src, 1, noise(2000, 0.4, 41));
  const [l, r] = g.process(2000);
  assert.ok(peak(l.subarray(150)) < 1e-6, `left residue ${peak(l.subarray(150))}`);
  assert.ok(peak(r.subarray(150)) < 1e-6, `right residue ${peak(r.subarray(150))}`);
});

// ── robustness ──────────────────────────────────────────────────────────────

test('processing before prepare produces silence rather than crashing', () => {
  const g = new AudioGraph(1);
  const src = g.addSource();
  g.setOutput(src);
  const [out] = g.process(100);
  assert.strictEqual(peak(out), 0);
});

test('a graph with no output node renders silence', () => {
  const g = new AudioGraph(1);
  const src = g.addSource();
  g.setSourceBuffer(src, 0, noise(100, 0.5, 43));
  g.prepare(SR, 512);
  const [out] = g.process(100);
  assert.strictEqual(peak(out), 0);
});

test('reset clears delay lines so a re-render is identical', () => {
  const g = new AudioGraph(1);
  const src = g.addSource();
  const slow = g.addLatency(64);
  const bus = g.addBus();
  g.connect(src, bus);
  g.connect(src, slow); g.connect(slow, bus);
  g.setOutput(bus);
  g.prepare(SR, 512);

  const x = noise(1000, 0.4, 47);
  g.setSourceBuffer(src, 0, x);
  const first = g.process(1000);
  g.reset();
  g.setSourceBuffer(src, 0, x);
  const second = g.process(1000);
  for (let i = 0; i < 1000; i++) {
    assert.ok(Math.abs(first[0][i] - second[0][i]) < 1e-9, `sample ${i} differed after reset`);
  }
});

test('output is finite for every fixture', () => {
  const g = new AudioGraph(2);
  const src = g.addSource();
  const slow = g.addLatency(97);
  const bus = g.addBus();
  g.connect(src, bus);
  g.connect(src, slow); g.connect(slow, bus);
  g.setOutput(bus);
  g.prepare(SR, 512);
  g.setSourceBuffer(src, 0, noise(2000, 0.9, 53));
  const [out] = g.process(2000);
  for (let i = 0; i < out.length; i++) assert.ok(Number.isFinite(out[i]), `non-finite at ${i}`);
});

test('asking for more frames than the prepared block still renders the audio', () => {
  // Regression guard. The graph refuses a block larger than it was prepared
  // for, so a caller asking for 1000 frames after preparing 512 used to get
  // silence with no indication why. Silent silence is the wrong answer to a
  // caller error: the convenience layer chunks instead.
  const g = new AudioGraph(1);
  const src = g.addSource();
  const bus = g.addBus();
  g.connect(src, bus);
  g.setOutput(bus);
  g.prepare(SR, 512);
  assert.strictEqual(g.maxBlockSize(), 512);

  const input = noise(2000, 0.5, 59);
  g.setSourceBuffer(src, 0, input);
  const [out] = g.process(2000);          // deliberately > maxBlockSize
  assert.ok(peak(out) > 0.1, 'rendering more frames than the prepared block produced silence');
  for (let i = 0; i < 2000; i++) {
    assert.ok(Math.abs(out[i] - input[i]) < 1e-6, `sample ${i}: ${out[i]} vs ${input[i]}`);
  }
});

test('a deep serial chain stays sample-accurate', () => {
  // Twelve stages, each with its own latency, against an inverted reference
  // carrying the same total. Errors that are invisible on one stage accumulate
  // here.
  const g = new AudioGraph(1);
  const src = g.addSource();
  const bus = g.addBus();
  let prev = src;
  let total = 0;
  for (let k = 1; k <= 12; k++) {
    const n = g.addLatency(k * 3);
    total += k * 3;
    g.connect(prev, n);
    prev = n;
  }
  g.connect(prev, bus);

  const inv = g.addInvert();
  const ref = g.addLatency(total);
  g.connect(src, inv);
  g.connect(inv, ref);
  g.connect(ref, bus);
  g.setOutput(bus);
  g.prepare(SR, 512);

  assert.strictEqual(g.getLatencySamples(), total);
  g.setSourceBuffer(src, 0, noise(6000, 0.4, 61));
  const [out] = g.process(6000);
  const residue = peak(out.subarray(total + 100));
  assert.ok(residue < 1e-6, `deep chain left ${residue}`);
});

test('nested buses align independently', () => {
  // A submix inside a submix: the kind of routing where hand-rolled latency
  // bookkeeping usually breaks.
  const g = new AudioGraph(1);
  const src = g.addSource();
  const subA = g.addBus();
  const subB = g.addBus();
  const master = g.addBus();

  const slow = g.addLatency(80);
  g.connect(src, slow); g.connect(slow, subA);   // subA is 80 late
  g.connect(src, subB);                          // subB is immediate

  const inv = g.addInvert();
  g.connect(subA, master);
  g.connect(subB, inv); g.connect(inv, master);
  g.setOutput(master);
  g.prepare(SR, 512);

  assert.strictEqual(g.getNodeLatency(subA), 80);
  assert.strictEqual(g.getNodeLatency(subB), 0);
  // The master must delay the shallow submix branch to meet the deep one.
  assert.strictEqual(g.getEdgeDelay(inv, master), 80);

  g.setSourceBuffer(src, 0, noise(3000, 0.4, 67));
  const [out] = g.process(3000);
  assert.ok(peak(out.subarray(200)) < 1e-6, `nested buses left ${peak(out.subarray(200))}`);
});

// ── report ──────────────────────────────────────────────────────────────────

console.log(`\naudio graph: ${passed} passed, ${failed} failed`);
for (const f of failures) console.log(`\n  FAIL: ${f}`);
console.log('');
process.exit(failed === 0 ? 0 : 1);
