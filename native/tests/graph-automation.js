#!/usr/bin/env node
// Per-node automation on the graph.
//
// AUTOMATION IS NOT A UI ANIMATION SYSTEM. It changes the graph, and a value is
// determined by its absolute position on the sample timeline -- not by how the
// stream happened to be divided into callbacks. The load-bearing property is
// therefore this: a callback size change may never change the audible result.
//
//   node native/tests/graph-automation.js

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
const dc = (n, v = 1.0) => { const o = new Float32Array(n); o.fill(v); return o; };
const noise = (n, amp = 0.5, seed = 1) => {
  let s = seed;
  const o = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    o[i] = (s / 0x7fffffff * 2 - 1) * amp;
  }
  return o;
};

/** A graph whose output is a DC source through a fader, so gain is readable. */
function dcGraph(frames = 2000, maxBlock = 512) {
  const g = new AudioGraph(1);
  const src = g.addSource();
  const bus = g.addBus();
  g.connect(src, bus);
  g.setOutput(bus);
  g.prepare(SR, maxBlock);
  g.setSourceBuffer(src, 0, dc(frames, 1.0));
  return { g, src, bus };
}

// ── steps land on the exact sample ───────────────────────────────────────────

test('a step at sample 0 applies from the first sample', () => {
  const { g, src } = dcGraph();
  g.automateNode(src, 'fader', 0.25, 0);
  const [out] = g.process(100);
  assert.ok(Math.abs(out[0] - 0.25) < 1e-6, `first sample was ${out[0]}`);
  assert.ok(Math.abs(out[99] - 0.25) < 1e-6);
});

test('a step lands on its exact sample, not the block boundary', () => {
  const { g, src } = dcGraph();
  const AT = 137;
  g.automateNode(src, 'fader', 0.5, AT);
  const [out] = g.process(400);
  assert.ok(Math.abs(out[AT - 1] - 1.0) < 1e-6, `sample ${AT - 1} moved early: ${out[AT - 1]}`);
  assert.ok(Math.abs(out[AT] - 0.5) < 1e-6, `sample ${AT} did not move: ${out[AT]}`);
});

for (const [label, at] of [
  ['one sample before a block boundary', 511],
  ['exactly on a block boundary', 512],
  ['one sample after a block boundary', 513],
]) {
  test(`a step ${label} is sample-exact`, () => {
    const { g, src } = dcGraph(2000, 512);
    g.automateNode(src, 'fader', 0.5, at);
    const [out] = g.process(1024, 512);
    assert.ok(Math.abs(out[at - 1] - 1.0) < 1e-6, `sample ${at - 1} was ${out[at - 1]}`);
    assert.ok(Math.abs(out[at] - 0.5) < 1e-6, `sample ${at} was ${out[at]}`);
  });
}

// ── ramps ───────────────────────────────────────────────────────────────────

test('a ramp interpolates linearly between its endpoints', () => {
  const { g, src } = dcGraph();
  g.automateNode(src, 'fader', 0.0, 100, 100);   // 1.0 -> 0.0 over [100, 200)
  const [out] = g.process(400);
  assert.ok(Math.abs(out[99] - 1.0) < 1e-6, 'ramp started early');
  assert.ok(Math.abs(out[150] - 0.5) < 1e-3, `midpoint was ${out[150]}`);
  assert.ok(Math.abs(out[200] - 0.0) < 1e-6, `ramp did not finish: ${out[200]}`);
  assert.ok(Math.abs(out[300] - 0.0) < 1e-6, 'value did not hold after the ramp');
});

test('a ramp is monotonic across a block boundary', () => {
  const { g, src } = dcGraph(2000, 256);
  g.automateNode(src, 'fader', 0.0, 200, 200);   // spans 256 and 512
  const [out] = g.process(1024, 256);
  for (let i = 201; i <= 400; i++) {
    assert.ok(out[i] <= out[i - 1] + 1e-6, `ramp went backwards at ${i}`);
  }
});

// ── the property that matters: block-size independence ──────────────────────

test('automation is identical at every block size', () => {
  const build = () => {
    const { g, src } = dcGraph(4000, 4096);
    g.automateNode(src, 'fader', 0.2, 137, 500);
    g.automateNode(src, 'fader', 0.9, 1500, 1);
    g.automateNode(src, 'fader', 0.4, 2600, 900);
    return g;
  };
  const reference = build().process(4000);
  for (const block of [1, 3, 32, 64, 127, 512, 1024, 4096]) {
    const out = build().process(4000, block);
    let worst = 0;
    for (let i = 0; i < 4000; i++) worst = Math.max(worst, Math.abs(out[0][i] - reference[0][i]));
    assert.ok(worst < 1e-6, `block ${block} differs by ${worst}`);
  }
});

test('single-sample blocks give the same result as one large block', () => {
  const build = () => {
    const { g, src } = dcGraph(600, 600);
    g.automateNode(src, 'fader', 0.0, 100, 300);
    return g;
  };
  const whole = build().process(600);
  const single = build().process(600, 1);
  for (let i = 0; i < 600; i++) {
    assert.ok(Math.abs(whole[0][i] - single[0][i]) < 1e-6, `sample ${i} differed`);
  }
});

// ── the settled value follows the timeline ──────────────────────────────────

test('reading a parameter back reflects what the audio did', () => {
  const { g, src } = dcGraph();
  g.automateNode(src, 'fader', 0.3, 50);
  g.process(200);
  assert.ok(Math.abs(g.getNodeParam(src, 'fader') - 0.3) < 1e-6,
    `reported ${g.getNodeParam(src, 'fader')}`);
  assert.ok(Math.abs(g.getFader(src) - 0.3) < 1e-6, 'the plain getter disagrees with the timeline');
});

test('setting a parameter directly supersedes its timeline', () => {
  // A direct set is an operator action. Leaving queued events to fire after it
  // would make the control fight the automation.
  const { g, src } = dcGraph();
  g.automateNode(src, 'fader', 0.1, 500);
  g.setFader(src, 0.75);
  const [out] = g.process(1000);
  for (let i = 0; i < 1000; i++) {
    assert.ok(Math.abs(out[i] - 0.75) < 1e-6, `sample ${i} was ${out[i]}, a stale event fired`);
  }
});

// ── mute and bypass ─────────────────────────────────────────────────────────

test('automated mute silences from its exact sample', () => {
  const { g, src } = dcGraph();
  g.automateNode(src, 'mute', 1.0, 300);
  const [out] = g.process(600);
  assert.ok(Math.abs(out[299] - 1.0) < 1e-6, 'muted early');
  assert.strictEqual(out[300], 0, 'did not mute on the sample');
  assert.strictEqual(out[500], 0);
});

test('automated unmute restores from its exact sample', () => {
  const { g, src } = dcGraph();
  g.setMuted(src, true);
  g.automateNode(src, 'mute', 0.0, 200);
  const [out] = g.process(400);
  assert.strictEqual(out[199], 0);
  assert.ok(Math.abs(out[200] - 1.0) < 1e-6, `unmute did not land: ${out[200]}`);
});

test('a bypassed node passes audio through untouched', () => {
  const g = new AudioGraph(1);
  const src = g.addSource();
  const gain = g.addGain(0.1);
  g.connect(src, gain);
  g.setOutput(gain);
  g.setBypassed(gain, true);
  g.prepare(SR, 512);
  g.setSourceBuffer(src, 0, dc(200, 1.0));
  const [out] = g.process(200);
  for (let i = 0; i < 200; i++) {
    assert.ok(Math.abs(out[i] - 1.0) < 1e-6, `bypass did not pass through at ${i}: ${out[i]}`);
  }
});

test('bypass does NOT change declared latency', () => {
  // Dropping a bypassed node's latency would re-time every other path in the
  // graph the instant the button was pressed. Hosts keep it, and so does this.
  const g = new AudioGraph(1);
  const src = g.addSource();
  const slow = g.addLatency(128);
  const bus = g.addBus();
  g.connect(src, slow);
  g.connect(slow, bus);
  g.setOutput(bus);
  g.prepare(SR, 512);
  const before = g.getLatencySamples();
  g.setBypassed(slow, true);
  g.prepare(SR, 512);
  assert.strictEqual(g.getLatencySamples(), before,
    'bypassing a node changed the graph latency');
});

// ── send automation ─────────────────────────────────────────────────────────

test('an automated send level lands on its sample', () => {
  const g = new AudioGraph(1);
  const src = g.addSource();
  const bus = g.addBus();
  g.send(src, bus, { gain: 1.0 });
  g.setOutput(bus);
  g.prepare(SR, 512);
  g.setSourceBuffer(src, 0, dc(1000, 1.0));
  g.automateSend(src, bus, 'level', 0.25, 400);
  const [out] = g.process(800);
  assert.ok(Math.abs(out[399] - 1.0) < 1e-6);
  assert.ok(Math.abs(out[400] - 0.25) < 1e-6, `send level did not land: ${out[400]}`);
});

test('a send level ramp interpolates', () => {
  const g = new AudioGraph(1);
  const src = g.addSource();
  const bus = g.addBus();
  g.send(src, bus, { gain: 1.0 });
  g.setOutput(bus);
  g.prepare(SR, 512);
  g.setSourceBuffer(src, 0, dc(1000, 1.0));
  g.automateSend(src, bus, 'level', 0.0, 100, 200);
  const [out] = g.process(600);
  assert.ok(Math.abs(out[200] - 0.5) < 1e-3, `midpoint was ${out[200]}`);
  assert.ok(Math.abs(out[300]) < 1e-6);
});

test('an automated send enable mutes and restores on the sample', () => {
  const g = new AudioGraph(1);
  const src = g.addSource();
  const bus = g.addBus();
  g.send(src, bus, { gain: 1.0 });
  g.setOutput(bus);
  g.prepare(SR, 512);
  g.setSourceBuffer(src, 0, dc(1000, 1.0));
  g.automateSend(src, bus, 'enable', 0.0, 200);
  g.automateSend(src, bus, 'enable', 1.0, 600);
  const [out] = g.process(900);
  assert.ok(Math.abs(out[199] - 1.0) < 1e-6);
  assert.strictEqual(out[200], 0, 'send did not disable on its sample');
  assert.strictEqual(out[599], 0);
  assert.ok(Math.abs(out[600] - 1.0) < 1e-6, 'send did not re-enable on its sample');
});

// ── pan ─────────────────────────────────────────────────────────────────────

test('pan is a balance law: unity at centre, no boost at the extremes', () => {
  const g = new AudioGraph(2);
  const src = g.addSource();
  const bus = g.addBus();
  g.connect(src, bus);
  g.setOutput(bus);
  g.prepare(SR, 512);
  g.setSourceBuffer(src, 0, dc(300, 1.0));
  g.setSourceBuffer(src, 1, dc(300, 1.0));

  const [l0, r0] = g.process(100);
  assert.ok(Math.abs(l0[0] - 1.0) < 1e-6 && Math.abs(r0[0] - 1.0) < 1e-6,
    'centre pan is not unity on both channels');

  g.reset();
  g.setNodePanHardLeft = null;
  g.setPan(src, -1.0);
  g.setSourceBuffer(src, 0, dc(300, 1.0));
  g.setSourceBuffer(src, 1, dc(300, 1.0));
  const [l1, r1] = g.process(100);
  assert.ok(Math.abs(l1[0] - 1.0) < 1e-6, `hard left boosted the left channel: ${l1[0]}`);
  assert.strictEqual(r1[0], 0, `hard left did not silence the right: ${r1[0]}`);
});

test('automated pan sweeps between the channels', () => {
  const g = new AudioGraph(2);
  const src = g.addSource();
  const bus = g.addBus();
  g.connect(src, bus);
  g.setOutput(bus);
  g.prepare(SR, 512);
  g.setSourceBuffer(src, 0, dc(1000, 1.0));
  g.setSourceBuffer(src, 1, dc(1000, 1.0));
  g.automateNode(src, 'pan', 1.0, 100, 400);   // centre -> hard right
  const [l, r] = g.process(800);
  assert.ok(Math.abs(l[99] - 1.0) < 1e-6, 'pan started early');
  assert.ok(l[300] < l[150], 'left channel did not fall as pan moved right');
  assert.ok(Math.abs(l[500]) < 1e-6, `left should be silent at hard right: ${l[500]}`);
  assert.ok(Math.abs(r[500] - 1.0) < 1e-6, `right should stay unity: ${r[500]}`);
});

// ── seek, loop and offline render read the same timeline ────────────────────

test('seeking yields the value the timeline says belongs there', () => {
  const { g, src } = dcGraph(4000, 512);
  g.automateNode(src, 'fader', 0.0, 1000, 1000);   // ramp over [1000, 2000)

  g.setSampleClock(1500);                           // seek into the middle
  const [out] = g.process(10);
  assert.ok(Math.abs(out[0] - 0.5) < 1e-2,
    `seek into a ramp gave ${out[0]}, not the interpolated value`);
});

test('a render starting at N matches one that played through to N', () => {
  // The offline-render contract. Both must read the same timeline.
  const played = (() => {
    const { g, src } = dcGraph(4000, 4096);
    g.automateNode(src, 'fader', 0.2, 500, 800);
    g.automateNode(src, 'fader', 0.8, 2000, 400);
    return g.process(3000)[0];
  })();

  const seeked = (() => {
    const { g, src } = dcGraph(4000, 4096);
    g.automateNode(src, 'fader', 0.2, 500, 800);
    g.automateNode(src, 'fader', 0.8, 2000, 400);
    g.setSampleClock(2500);
    return g.process(500)[0];
  })();

  // The seeked render begins at 2500, so compare it to that slice.
  for (let i = 0; i < 500; i++) {
    assert.ok(Math.abs(seeked[i] - played[2500 + i]) < 1e-5,
      `offset ${i}: seeked ${seeked[i]} vs played ${played[2500 + i]}`);
  }
});

test('seeking backwards re-reads earlier events', () => {
  // ValueAt is a forward-only cursor, so a backwards jump must re-seat it or it
  // points past the events it is about to need.
  const { g, src } = dcGraph(4000, 512);
  g.automateNode(src, 'fader', 0.25, 100);
  g.process(1000);
  assert.ok(Math.abs(g.getNodeParam(src, 'fader') - 0.25) < 1e-6);

  g.setSampleClock(0);
  const [out] = g.process(50);
  assert.ok(Math.abs(out[0] - 1.0) < 1e-6,
    `after seeking to 0 the value should be the pre-event one, got ${out[0]}`);
  assert.ok(Math.abs(out[49] - 1.0) < 1e-6);
});

test('the sample clock advances with processing', () => {
  const { g } = dcGraph();
  assert.strictEqual(g.getSampleClock(), 0);
  g.process(300, 128);
  assert.strictEqual(g.getSampleClock(), 300);
});

test('reset returns the play head and the timelines to zero', () => {
  const { g, src } = dcGraph();
  g.automateNode(src, 'fader', 0.5, 100);
  g.process(500);
  g.reset();
  assert.strictEqual(g.getSampleClock(), 0);
  g.setSourceBuffer(src, 0, dc(500, 1.0));
  const [out] = g.process(500);
  assert.ok(Math.abs(out[0] - 1.0) < 1e-6, 'value did not return to its pre-event state');
  assert.ok(Math.abs(out[200] - 0.5) < 1e-6, 'the event did not fire again after reset');
});

// ── automation and delay compensation coexist ───────────────────────────────

test('automating a fader does not disturb delay compensation', () => {
  const g = new AudioGraph(1);
  const src = g.addSource();
  const slow = g.addLatency(96);
  const bus = g.addBus();
  g.connect(src, slow); g.connect(slow, bus);
  const inv = g.addInvert();
  g.connect(src, inv); g.connect(inv, bus);
  g.setOutput(bus);
  g.prepare(SR, 512);

  // Move a fader that is NOT on either summing path, so the null must survive.
  g.automateNode(bus, 'fader', 0.3, 500, 400);
  g.setSourceBuffer(src, 0, noise(3000, 0.4, 11));
  const [out] = g.process(3000);
  assert.ok(peak(out.subarray(200)) < 1e-6,
    `automation broke the null; residue ${peak(out.subarray(200))}`);
});

// ── robustness ──────────────────────────────────────────────────────────────

test('an unknown parameter name is refused', () => {
  const { g, src } = dcGraph();
  assert.throws(() => g.automateNode(src, 'nonsense', 1.0, 0), /fader/);
});

test('a non-finite automation target is refused', () => {
  const { g, src } = dcGraph();
  assert.strictEqual(g.automateNode(src, 'fader', NaN, 100), false);
  assert.strictEqual(g.automateNode(src, 'fader', Infinity, 100), false);
});

test('automating a missing send is refused', () => {
  const g = new AudioGraph(1);
  const a = g.addSource();
  const b = g.addBus();
  assert.strictEqual(g.automateSend(a, b, 'level', 0.5, 100), false);
});

test('overflowing a parameter queue is counted, not silently dropped', () => {
  const { g, src } = dcGraph();
  // Schedule far more events than the fixed queue can hold. Increasing sample
  // positions, so replacement does not simply discard them.
  for (let i = 0; i < 200; i++) g.automateNode(src, 'fader', 0.5, 1000 + i * 10);
  assert.ok(g.droppedAutomationEvents() > 0, 'queue overflow was not reported');
});

test('output stays finite under heavy automation', () => {
  const { g, src } = dcGraph(4000, 512);
  for (let i = 0; i < 30; i++) {
    g.automateNode(src, 'fader', (i % 2) ? 0.9 : 0.1, i * 100, 50);
  }
  const [out] = g.process(3000, 64);
  for (let i = 0; i < out.length; i++) assert.ok(Number.isFinite(out[i]), `non-finite at ${i}`);
});

// ── report ──────────────────────────────────────────────────────────────────

console.log(`\ngraph automation: ${passed} passed, ${failed} failed`);
for (const f of failures) console.log(`\n  FAIL: ${f}`);
console.log('');
process.exit(failed === 0 ? 0 : 1);
