#!/usr/bin/env node
// Tests for sends as real graph edges.
//
// A send is an edge with a level and a tap point. It is deliberately not UI
// metadata that something else interprets later: a send outside the graph
// cannot take part in delay compensation, so a parallel send through a latent
// processor would comb against the dry path. Every test here therefore acts on
// the production graph, and every identity that should be exact is proved by
// nulling rather than by comparing to a tolerance nobody justified.
//
//   node native/tests/graph-sends.js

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
const DB = (db) => Math.pow(10, db / 20);

// ── send level ──────────────────────────────────────────────────────────────

test('a unity send passes the source through unchanged', () => {
  const g = new AudioGraph(1);
  const src = g.addSource();
  const bus = g.addBus();
  assert.strictEqual(g.send(src, bus, { gain: 1.0 }), true);
  g.setOutput(bus);
  g.prepare(SR, 512);

  const x = noise(500, 0.5, 3);
  g.setSourceBuffer(src, 0, x);
  const [out] = g.process(500);
  for (let i = 0; i < 500; i++) assert.ok(Math.abs(out[i] - x[i]) < 1e-6, `sample ${i}`);
});

test('a -6.0206 dB send is exactly half amplitude', () => {
  const g = new AudioGraph(1);
  const src = g.addSource();
  const bus = g.addBus();
  g.send(src, bus, { gain: DB(-6.0205999132796239) });
  g.setOutput(bus);
  g.prepare(SR, 512);

  const x = noise(500, 0.5, 5);
  g.setSourceBuffer(src, 0, x);
  const [out] = g.process(500);
  for (let i = 0; i < 500; i++) {
    assert.ok(Math.abs(out[i] - x[i] * 0.5) < 1e-6, `sample ${i}: ${out[i]} vs ${x[i] * 0.5}`);
  }
});

test('two sends from one source sum predictably', () => {
  const g = new AudioGraph(1);
  const src = g.addSource();
  const a = g.addBus();
  const b = g.addBus();
  const master = g.addBus();
  g.send(src, a, { gain: 0.25 });
  g.send(src, b, { gain: 0.75 });
  g.connect(a, master);
  g.connect(b, master);
  g.setOutput(master);
  g.prepare(SR, 512);

  const x = noise(500, 0.4, 7);
  g.setSourceBuffer(src, 0, x);
  const [out] = g.process(500);
  for (let i = 0; i < 500; i++) {
    assert.ok(Math.abs(out[i] - x[i]) < 1e-6, `sample ${i}: 0.25 + 0.75 should be unity`);
  }
});

test('send gain can be changed without re-preparing', () => {
  // Send level is a runtime parameter, not topology. Requiring a re-prepare to
  // move a send fader would mean reallocating buffers mid-mix.
  const g = new AudioGraph(1);
  const src = g.addSource();
  const bus = g.addBus();
  g.send(src, bus, { gain: 1.0 });
  g.setOutput(bus);
  g.prepare(SR, 512);

  const x = noise(200, 0.5, 11);
  g.setSourceBuffer(src, 0, x);
  const first = g.process(200);

  assert.strictEqual(g.setSendGain(src, bus, 0.5), true);
  assert.ok(Math.abs(g.getSendGain(src, bus) - 0.5) < 1e-9);
  g.reset();
  g.setSourceBuffer(src, 0, x);
  const second = g.process(200);
  for (let i = 0; i < 200; i++) {
    assert.ok(Math.abs(second[0][i] - first[0][i] * 0.5) < 1e-6, `sample ${i}`);
  }
});

test('setting a send parameter on a missing edge is refused', () => {
  const g = new AudioGraph(1);
  const a = g.addBus();
  const b = g.addBus();
  assert.strictEqual(g.setSendGain(a, b, 0.5), false);
  assert.strictEqual(g.setSendEnabled(a, b, false), false);
  assert.strictEqual(g.setSendTap(a, b, 'pre'), false);
});

// ── mute ────────────────────────────────────────────────────────────────────

test('a muted send contributes nothing', () => {
  const g = new AudioGraph(1);
  const src = g.addSource();
  const bus = g.addBus();
  g.send(src, bus, { gain: 1.0, enabled: false });
  g.setOutput(bus);
  g.prepare(SR, 512);
  g.setSourceBuffer(src, 0, noise(300, 0.5, 13));
  const [out] = g.process(300);
  assert.strictEqual(peak(out), 0);
  assert.strictEqual(g.isSendEnabled(src, bus), false);
});

test('unmuting a compensated send resumes correctly aligned audio', () => {
  // A muted send keeps its delay line current. If the line went stale while
  // muted, unmuting would emit whatever audio was sitting in it -- delayed and
  // wrong -- until the line refilled.
  //
  // The muted send must be one that CARRIES a compensating delay, or there is
  // no delay line to go stale and the test proves nothing. Here the dry path is
  // the short one, so the graph delays it by 64 to meet the processed branch,
  // and the dry path is what gets muted.
  const g = new AudioGraph(1);
  const src = g.addSource();
  const slow = g.addLatency(64);
  const bus = g.addBus();
  g.connect(src, slow);
  g.send(slow, bus, { gain: 1.0 });               // wet, 64 late, always on
  const dry = g.addInvert();
  g.connect(src, dry);
  g.send(dry, bus, { gain: 1.0, enabled: false }); // dry, delayed by 64, muted
  g.setOutput(bus);
  g.prepare(SR, 512);

  assert.strictEqual(g.getEdgeDelay(dry, bus), 64,
    'the muted send must carry a compensating delay for this test to mean anything');

  const x = noise(2000, 0.4, 17);
  g.setSourceBuffer(src, 0, x);
  const first = g.process(1000);           // run muted: only the wet path
  assert.ok(peak(first[0].subarray(200)) > 0.05, 'wet path should be audible while dry is muted');

  g.setSendEnabled(dry, bus, true);        // unmute
  const [out] = g.process(1000);
  // The null must hold from the FIRST sample after unmuting, not merely once
  // the delay line has refilled. That distinction is the whole point: a line
  // kept current is correct immediately, while a stale one is wrong for its
  // own length and then silently recovers. Checking only past the refill would
  // let exactly that defect through.
  assert.ok(peak(out.subarray(0, 64)) < 1e-6,
    `the first 64 samples after unmuting were wrong (residue ${peak(out.subarray(0, 64))}); ` +
    'the delay line went stale while muted');
  assert.ok(peak(out) < 1e-6, `unmuted send was misaligned; residue ${peak(out)}`);
});

// ── pre versus post fader ───────────────────────────────────────────────────

test('a post-fader send follows the fader', () => {
  const g = new AudioGraph(1);
  const src = g.addSource();
  const bus = g.addBus();
  g.send(src, bus, { gain: 1.0, tap: 'post' });
  g.setOutput(bus);
  g.setNodeFaderOrSkip = null;
  assert.strictEqual(g.setFader(src, 0.5), true);
  g.prepare(SR, 512);

  const x = noise(400, 0.5, 19);
  g.setSourceBuffer(src, 0, x);
  const [out] = g.process(400);
  for (let i = 0; i < 400; i++) {
    assert.ok(Math.abs(out[i] - x[i] * 0.5) < 1e-6, `sample ${i}: post-fader ignored the fader`);
  }
});

test('a pre-fader send ignores the fader', () => {
  const g = new AudioGraph(1);
  const src = g.addSource();
  const bus = g.addBus();
  g.send(src, bus, { gain: 1.0, tap: 'pre' });
  g.setOutput(bus);
  g.setFader(src, 0.5);
  g.prepare(SR, 512);

  const x = noise(400, 0.5, 23);
  g.setSourceBuffer(src, 0, x);
  const [out] = g.process(400);
  for (let i = 0; i < 400; i++) {
    assert.ok(Math.abs(out[i] - x[i]) < 1e-6, `sample ${i}: pre-fader followed the fader`);
  }
});

test('pulling the fader to silence leaves a pre-fader send playing', () => {
  // The behaviour that distinguishes the two taps in practice: a headphone cue
  // must survive the fader, a reverb send must not.
  const g = new AudioGraph(1);
  const src = g.addSource();
  const pre = g.addBus();
  const post = g.addBus();
  g.send(src, pre, { gain: 1.0, tap: 'pre' });
  g.send(src, post, { gain: 1.0, tap: 'post' });
  g.setFader(src, 0.0);
  g.setOutput(pre);
  g.prepare(SR, 512);
  g.setSourceBuffer(src, 0, noise(300, 0.5, 29));
  assert.ok(peak(g.process(300)[0]) > 0.1, 'pre-fader send died with the fader');

  const g2 = new AudioGraph(1);
  const s2 = g2.addSource();
  const p2 = g2.addBus();
  g2.send(s2, p2, { gain: 1.0, tap: 'post' });
  g2.setFader(s2, 0.0);
  g2.setOutput(p2);
  g2.prepare(SR, 512);
  g2.setSourceBuffer(s2, 0, noise(300, 0.5, 29));
  assert.strictEqual(peak(g2.process(300)[0]), 0, 'post-fader send survived a closed fader');
});

test('the tap can be switched at runtime', () => {
  const g = new AudioGraph(1);
  const src = g.addSource();
  const bus = g.addBus();
  g.send(src, bus, { gain: 1.0, tap: 'post' });
  g.setFader(src, 0.5);
  g.setOutput(bus);
  g.prepare(SR, 512);
  assert.strictEqual(g.getSendTap(src, bus), 'post');

  assert.strictEqual(g.setSendTap(src, bus, 'pre'), true);
  assert.strictEqual(g.getSendTap(src, bus), 'pre');
  const x = noise(200, 0.5, 31);
  g.setSourceBuffer(src, 0, x);
  const [out] = g.process(200);
  for (let i = 0; i < 200; i++) assert.ok(Math.abs(out[i] - x[i]) < 1e-6);
});

// ── sends and delay compensation ────────────────────────────────────────────

test('a send through a latent processor stays aligned with the dry path', () => {
  // The reason sends must be graph edges. An aux send through a lookahead
  // processor and a dry path to the same bus must arrive together.
  const g = new AudioGraph(1);
  const src = g.addSource();
  const fx = g.addLatency(128);
  const bus = g.addBus();

  g.send(src, fx, { gain: 1.0 });
  g.send(fx, bus, { gain: 1.0 });
  const dry = g.addInvert();
  g.send(src, dry, { gain: 1.0 });
  g.send(dry, bus, { gain: 1.0 });
  g.setOutput(bus);
  g.prepare(SR, 512);

  assert.strictEqual(g.getEdgeDelay(dry, bus), 128, 'dry send was not compensated');
  g.setSourceBuffer(src, 0, noise(3000, 0.4, 37));
  const [out] = g.process(3000);
  assert.ok(peak(out.subarray(250)) < 1e-6, `wet/dry send left ${peak(out.subarray(250))}`);
});

test('two sends with different latencies both align', () => {
  const g = new AudioGraph(1);
  const src = g.addSource();
  const fxA = g.addLatency(41);
  const fxB = g.addLatency(97);
  const bus = g.addBus();
  g.send(src, fxA, { gain: 1.0 }); g.send(fxA, bus, { gain: 1.0 });
  g.send(src, fxB, { gain: 1.0 }); g.send(fxB, bus, { gain: 1.0 });
  const invA = g.addInvert();
  const invB = g.addInvert();
  g.send(src, invA, { gain: 1.0 }); g.send(invA, bus, { gain: 1.0 });
  g.send(src, invB, { gain: 1.0 }); g.send(invB, bus, { gain: 1.0 });
  g.setOutput(bus);
  g.prepare(SR, 512);

  g.setSourceBuffer(src, 0, noise(4000, 0.3, 41));
  const [out] = g.process(4000);
  assert.ok(peak(out.subarray(300)) < 1e-6, `unequal-latency sends left ${peak(out.subarray(300))}`);
});

test('send gain does not disturb alignment', () => {
  // A half-level send against a half-level inverted dry path must still null.
  const g = new AudioGraph(1);
  const src = g.addSource();
  const fx = g.addLatency(64);
  const bus = g.addBus();
  g.send(src, fx, { gain: 1.0 });
  g.send(fx, bus, { gain: 0.5 });
  const inv = g.addInvert();
  g.send(src, inv, { gain: 1.0 });
  g.send(inv, bus, { gain: 0.5 });
  g.setOutput(bus);
  g.prepare(SR, 512);
  g.setSourceBuffer(src, 0, noise(2500, 0.4, 43));
  const [out] = g.process(2500);
  assert.ok(peak(out.subarray(200)) < 1e-6, `gained sends left ${peak(out.subarray(200))}`);
});

// ── topology: buses, aux returns, nesting ───────────────────────────────────

test('multiple sources feed one bus', () => {
  const g = new AudioGraph(1);
  const a = g.addSource();
  const b = g.addSource();
  const c = g.addSource();
  const bus = g.addBus();
  g.send(a, bus, { gain: 1.0 });
  g.send(b, bus, { gain: 1.0 });
  g.send(c, bus, { gain: 1.0 });
  g.setOutput(bus);
  g.prepare(SR, 512);

  const x = noise(300, 0.2, 47);
  const y = noise(300, 0.2, 53);
  const z = noise(300, 0.2, 59);
  g.setSourceBuffer(a, 0, x);
  g.setSourceBuffer(b, 0, y);
  g.setSourceBuffer(c, 0, z);
  const [out] = g.process(300);
  for (let i = 0; i < 300; i++) {
    assert.ok(Math.abs(out[i] - (x[i] + y[i] + z[i])) < 1e-6, `sample ${i}`);
  }
});

test('a send into a nested bus reaches the master', () => {
  const g = new AudioGraph(1);
  const src = g.addSource();
  const sub = g.addBus();
  const aux = g.addBus();
  const master = g.addBus();
  g.send(src, sub, { gain: 0.5 });
  g.send(sub, aux, { gain: 1.0 });   // aux return
  g.send(aux, master, { gain: 1.0 });
  g.setOutput(master);
  g.prepare(SR, 512);

  const x = noise(300, 0.4, 61);
  g.setSourceBuffer(src, 0, x);
  const [out] = g.process(300);
  for (let i = 0; i < 300; i++) assert.ok(Math.abs(out[i] - x[i] * 0.5) < 1e-6, `sample ${i}`);
});

test('an aux return with its own latency aligns against the dry master path', () => {
  const g = new AudioGraph(1);
  const src = g.addSource();
  const aux = g.addBus();
  const fx = g.addLatency(75);
  const master = g.addBus();

  g.send(src, aux, { gain: 1.0 });
  g.send(aux, fx, { gain: 1.0 });
  g.send(fx, master, { gain: 1.0 });     // wet return, 75 late
  const inv = g.addInvert();
  g.send(src, inv, { gain: 1.0 });
  g.send(inv, master, { gain: 1.0 });    // dry, must be delayed to match
  g.setOutput(master);
  g.prepare(SR, 512);

  assert.strictEqual(g.getEdgeDelay(inv, master), 75);
  g.setSourceBuffer(src, 0, noise(3000, 0.4, 67));
  const [out] = g.process(3000);
  assert.ok(peak(out.subarray(200)) < 1e-6, `aux return left ${peak(out.subarray(200))}`);
});

// ── routing changes ─────────────────────────────────────────────────────────

test('a send destination can be moved while stopped', () => {
  const g = new AudioGraph(1);
  const src = g.addSource();
  const a = g.addBus();
  const b = g.addBus();
  g.send(src, a, { gain: 1.0 });
  g.setOutput(a);
  g.prepare(SR, 512);
  g.setSourceBuffer(src, 0, noise(200, 0.5, 71));
  assert.ok(peak(g.process(200)[0]) > 0.1);

  assert.strictEqual(g.disconnect(src, a), true);
  assert.strictEqual(g.send(src, b, { gain: 1.0 }), true);
  g.setOutput(b);
  g.prepare(SR, 512);
  g.setSourceBuffer(src, 0, noise(200, 0.5, 71));
  assert.ok(peak(g.process(200)[0]) > 0.1, 'audio did not follow the moved send');

  // And the old destination is genuinely disconnected.
  g.setOutput(a);
  g.prepare(SR, 512);
  g.setSourceBuffer(src, 0, noise(200, 0.5, 71));
  assert.strictEqual(peak(g.process(200)[0]), 0, 'old destination still receiving audio');
});

test('a send that would create a cycle is refused', () => {
  const g = new AudioGraph(1);
  const a = g.addBus();
  const b = g.addBus();
  g.send(a, b, { gain: 1.0 });
  assert.strictEqual(g.send(b, a, { gain: 1.0 }), false, 'cyclic send accepted');
  assert.strictEqual(g.send(a, a, { gain: 1.0 }), false, 'self send accepted');
});

test('a send with a non-finite gain is refused', () => {
  const g = new AudioGraph(1);
  const a = g.addSource();
  const b = g.addBus();
  assert.strictEqual(g.send(a, b, { gain: NaN }), false);
  assert.strictEqual(g.send(a, b, { gain: Infinity }), false);
  assert.strictEqual(g.send(a, b, { gain: 1.0 }), true);
  assert.strictEqual(g.setSendGain(a, b, NaN), false);
  assert.ok(Math.abs(g.getSendGain(a, b) - 1.0) < 1e-9, 'a refused gain was applied anyway');
});

// ── block-size independence ─────────────────────────────────────────────────

test('send routing gives the same result at any block size', () => {
  const build = () => {
    const g = new AudioGraph(1);
    const src = g.addSource();
    const fx = g.addLatency(90);
    const aux = g.addBus();
    const master = g.addBus();
    g.setFader(src, 0.8);
    g.send(src, master, { gain: 0.7, tap: 'post' });
    g.send(src, aux, { gain: 0.6, tap: 'pre' });
    g.send(aux, fx, { gain: 1.0 });
    g.send(fx, master, { gain: 0.4 });
    g.setOutput(master);
    g.prepare(SR, 4096);
    g.setSourceBuffer(src, 0, noise(4000, 0.4, 73));
    return g;
  };
  const reference = build().process(4000);
  for (const block of [1, 13, 64, 256, 1024, 4096]) {
    const out = build().process(4000, block);
    let worst = 0;
    for (let i = 0; i < 4000; i++) worst = Math.max(worst, Math.abs(out[0][i] - reference[0][i]));
    assert.ok(worst < 1e-6, `block ${block} differs by ${worst}`);
  }
});

test('a wet/dry send null holds at every block size', () => {
  for (const block of [1, 32, 111, 512]) {
    const g = new AudioGraph(1);
    const src = g.addSource();
    const fx = g.addLatency(128);
    const bus = g.addBus();
    g.send(src, fx, { gain: 1.0 }); g.send(fx, bus, { gain: 1.0 });
    const inv = g.addInvert();
    g.send(src, inv, { gain: 1.0 }); g.send(inv, bus, { gain: 1.0 });
    g.setOutput(bus);
    g.prepare(SR, 512);
    g.setSourceBuffer(src, 0, noise(3000, 0.4, 79));
    const [out] = g.process(3000, block);
    assert.ok(peak(out.subarray(250)) < 1e-6, `block ${block} broke the null`);
  }
});

// ── report ──────────────────────────────────────────────────────────────────

console.log(`\ngraph sends: ${passed} passed, ${failed} failed`);
for (const f of failures) console.log(`\n  FAIL: ${f}`);
console.log('');
process.exit(failed === 0 ? 0 : 1);
