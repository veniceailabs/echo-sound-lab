#!/usr/bin/env node
// The transport and the unified clock.
//
// The defect this exists to prevent is not "there is no play button". It is
// that Echo had three sample clocks -- the graph's, the mastering engine's,
// and the recorder's frame count -- each correct about itself and none of them
// able to say where the session is. A take captured at 12.0 s has to land at
// sample 576000 on the same timeline the automation was written against, and
// with three clocks there is no "the timeline".
//
// So the load-bearing assertions here are agreement and placement, not state
// bookkeeping. A test that only checked play/stop flags would pass on a
// transport that let its clocks drift apart, which is precisely the bug.
//
//   node native/tests/transport.js

const assert = require('assert');
const path = require('path');
const {
  Transport, AudioGraph, MasteringEngine,
} = require(path.join(__dirname, '..', 'build', 'Release', 'echo-sound-lab.node'));

let passed = 0;
let failed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed++; }
  catch (err) { failed++; failures.push(`${name}\n    ${err.message}`); }
}

const SR = 48000;
const dc = (n, v = 1.0) => { const o = new Float32Array(n); o.fill(v); return o; };

/** A one-channel DC graph, so any gain the graph applies is readable directly. */
function dcGraph(frames = 200000, maxBlock = 1024) {
  const g = new AudioGraph(1);
  const src = g.addSource();
  const bus = g.addBus();
  g.connect(src, bus);
  g.setOutput(bus);
  g.prepare(SR, maxBlock);
  g.setSourceBuffer(src, 0, dc(frames, 1.0));
  return { g, src, bus };
}

/** A clock implemented in JS, so drift can be forced deliberately. */
function fakeClock() {
  let pos = 0;
  return {
    getSampleClock: () => pos,
    setSampleClock: (p) => { pos = p; },
    advanceBy: (n) => { pos += n; },
    peek: () => pos,
  };
}

// ── clock membership ─────────────────────────────────────────────────────────

test('a clock joining mid-session is seeked to the transport, not left behind', () => {
  const t = new Transport(SR);
  t.seek(96000);
  const c = fakeClock();
  assert.strictEqual(c.peek(), 0, 'precondition: the clock starts at zero');
  t.addClock(c, 'late');
  assert.strictEqual(c.peek(), 96000,
    'the clock kept its own position after joining; it would read as drift later');
  assert.ok(t.clocksAgree());
});

test('the same clock cannot be registered twice', () => {
  const t = new Transport(SR);
  const c = fakeClock();
  assert.strictEqual(t.addClock(c, 'a'), true);
  assert.strictEqual(t.addClock(c, 'a'), false, 'a double registration was accepted');
  assert.strictEqual(t.clockCount(), 1);
});

test('an object that cannot be commanded is refused as a clock', () => {
  const t = new Transport(SR);
  // Accepting this would produce a transport that seeks and moves nothing,
  // which looks exactly like working until a take lands in the wrong place.
  assert.throws(() => t.addClock({ getSampleClock: () => 0 }, 'half'), /setSampleClock/);
  assert.throws(() => t.addClock({}, 'none'), /getSampleClock|setSampleClock/);
  assert.strictEqual(t.clockCount(), 0);
});

test('disagreement is detected and the culprit is named', () => {
  const t = new Transport(SR);
  const good = fakeClock();
  const bad = fakeClock();
  t.addClock(good, 'good');
  t.addClock(bad, 'strays');
  assert.ok(t.clocksAgree(), 'precondition');
  bad.advanceBy(64);            // a stage that advanced on its own
  assert.strictEqual(t.clocksAgree(), false, 'drift went undetected');
  assert.strictEqual(t.firstDisagreeingClock(), 'strays');
});

test('a removed clock is no longer commanded', () => {
  const t = new Transport(SR);
  const c = fakeClock();
  t.addClock(c, 'c');
  assert.strictEqual(t.removeClock(c), true);
  t.seek(1000);
  assert.strictEqual(c.peek(), 0, 'a detached clock was still being moved');
  assert.strictEqual(t.clockCount(), 0);
});

// ── the actual point: the graph and the mastering engine agree ───────────────

test('graph and mastering engine share one position after a seek', () => {
  const t = new Transport(SR);
  const { g } = dcGraph();
  const m = new MasteringEngine();
  t.addClock(g, 'graph');
  t.addClock(m, 'master');

  t.seek(576000);   // 12.0 s
  assert.strictEqual(g.getSampleClock(), 576000, 'graph did not follow');
  assert.strictEqual(m.getSampleClock(), 576000, 'mastering engine did not follow');
  assert.ok(t.clocksAgree());
  assert.strictEqual(t.getPositionSeconds(), 12);
});

test('the graph stays in agreement while it processes', () => {
  const t = new Transport(SR);
  const { g } = dcGraph();
  t.addClock(g, 'graph');
  t.play();
  // The graph advances its own clock by exactly what it processes; the
  // transport advances by the same. If either assumption were wrong they would
  // separate here, block by block.
  for (const n of [64, 512, 33, 1024, 1, 480]) {
    const s = t.planSegment(n);
    g.process(s.length);
    t.advanceSegment(s);
    assert.ok(t.clocksAgree(),
      `drifted after a ${n}-sample block: ${t.firstDisagreeingClock()}`);
  }
  assert.strictEqual(t.getPosition(), 64 + 512 + 33 + 1024 + 1 + 480);
});

test('seeking mid-roll keeps automation on the timeline, not on playback history', () => {
  // The graph already had this property. The transport must not take it away:
  // the value at a sample is a property of the timeline, so jumping to a
  // position must give the same audio as playing into it.
  const t = new Transport(SR);
  const { g, src } = dcGraph();
  t.addClock(g, 'graph');
  g.automateNode(src, 'fader', 0.25, 10000);   // step to 0.25 at sample 10000

  t.play();
  t.seek(12000);                                // jump past the step
  const s = t.planSegment(100);
  const [out] = g.process(s.length);
  t.advanceSegment(s);
  assert.ok(Math.abs(out[0] - 0.25) < 1e-6,
    `after seeking past the step the fader read ${out[0]}, not 0.25`);
});

test('a seek backwards un-applies a move that lies ahead of the new position', () => {
  const t = new Transport(SR);
  const { g, src } = dcGraph();
  t.addClock(g, 'graph');
  g.automateNode(src, 'fader', 0.25, 10000);
  t.play();
  t.seek(12000);
  g.process(64); t.advanceSegment(t.planSegment(64));
  t.seek(500);                                  // back before the step
  const [out] = g.process(64);
  assert.ok(Math.abs(out[0] - 1.0) < 1e-6,
    `seeking back left the fader at ${out[0]}; the step at 10000 is in the future`);
});

test('a mastering-engine seek re-seats its own automation too', () => {
  const m = new MasteringEngine();
  const MASTER_GAIN_DB = 0;   // AutomatableParam::MasterGainDb
  m.scheduleParameterStep(MASTER_GAIN_DB, -6.0, 10000);
  assert.ok(Math.abs(m.getParameterValue(MASTER_GAIN_DB) - 0.0) < 1e-6, 'precondition');
  m.setSampleClock(20000);
  assert.ok(Math.abs(m.getParameterValue(MASTER_GAIN_DB) - (-6.0)) < 1e-6,
    `after seeking past the step the gain read ${m.getParameterValue(MASTER_GAIN_DB)}`);
  m.setSampleClock(0);
  assert.ok(Math.abs(m.getParameterValue(MASTER_GAIN_DB) - 0.0) < 1e-6,
    'seeking back did not un-apply the future step');
});

// ── state ────────────────────────────────────────────────────────────────────

test('a fresh transport is stopped at zero', () => {
  const t = new Transport(SR);
  assert.strictEqual(t.getState(), 'stopped');
  assert.strictEqual(t.isRolling(), false);
  assert.strictEqual(t.isRecording(), false);
  assert.strictEqual(t.getPosition(), 0);
});

test('recording implies rolling; the states cannot contradict', () => {
  const t = new Transport(SR);
  t.record();
  assert.strictEqual(t.getState(), 'recording');
  assert.strictEqual(t.isRolling(), true, 'recording while not rolling is incoherent');
  assert.strictEqual(t.isRecording(), true);
});

test('stop leaves the play head where it is', () => {
  const t = new Transport(SR);
  t.seek(48000); t.play();
  const s = t.planSegment(1000); t.advanceSegment(s);
  t.stop();
  assert.strictEqual(t.getPosition(), 49000,
    'stop returned to zero; losing the position is what makes people fear the button');
});

test('stopAndReturn goes back to where playback started', () => {
  const t = new Transport(SR);
  t.seek(48000); t.play();
  t.advanceSegment(t.planSegment(1000));
  t.stopAndReturn();
  assert.strictEqual(t.getState(), 'stopped');
  assert.strictEqual(t.getPosition(), 48000);
});

test('play while already rolling is not a restart', () => {
  const t = new Transport(SR);
  t.seek(1000); t.play();
  t.advanceSegment(t.planSegment(500));
  t.play();
  assert.strictEqual(t.getPosition(), 1500, 'a second play restarted the transport');
  // Position alone cannot detect this: restarting from where you already are
  // lands in the same place. The entry point is what moves.
  assert.strictEqual(t.getStartPosition(), 1000,
    'the second play moved the entry point, so stopAndReturn would go to the wrong place');
  t.stopAndReturn();
  assert.strictEqual(t.getPosition(), 1000);
});

test('dropping into record while rolling does not move the play head', () => {
  // Punching in is exactly the case where a jump would be wrong.
  const t = new Transport(SR);
  t.seek(1000); t.play();
  t.advanceSegment(t.planSegment(500));
  t.record();
  assert.strictEqual(t.getPosition(), 1500);
  assert.strictEqual(t.getState(), 'recording');
});

test('a stopped transport plans nothing, so the timeline cannot run silently', () => {
  const t = new Transport(SR);
  const s = t.planSegment(512);
  assert.strictEqual(s.length, 0);
  t.advanceSegment(s);
  assert.strictEqual(t.getPosition(), 0);
});

// ── pre-roll ─────────────────────────────────────────────────────────────────

test('pre-roll backs up the entry point, and stopAndReturn honours the entry', () => {
  const t = new Transport(SR);
  t.setPreRoll(24000);
  t.seek(96000);
  t.play();
  assert.strictEqual(t.getPosition(), 72000, 'pre-roll did not back the play head up');
  assert.strictEqual(t.getStartPosition(), 96000,
    'the entry point moved; pre-roll is lead-in, not a new start');
  t.stopAndReturn();
  assert.strictEqual(t.getPosition(), 96000);
});

test('pre-roll clamps at zero rather than wrapping to a huge position', () => {
  const t = new Transport(SR);
  t.setPreRoll(48000);
  t.seek(1000);
  t.play();
  assert.strictEqual(t.getPosition(), 0,
    'unsigned underflow would put the play head near 2^64');
});

test('pre-roll moves registered clocks with it', () => {
  const t = new Transport(SR);
  const c = fakeClock();
  t.addClock(c, 'c');
  t.setPreRoll(1000);
  t.seek(5000);
  t.play();
  assert.strictEqual(c.peek(), 4000, 'the clock was left at the entry point');
});

// ── loop ─────────────────────────────────────────────────────────────────────

test('an empty or inverted loop is refused at the setter', () => {
  const t = new Transport(SR);
  assert.strictEqual(t.setLoop(1000, 1000), false, 'an empty loop was accepted');
  assert.strictEqual(t.setLoop(2000, 1000), false, 'a backwards loop was accepted');
  assert.strictEqual(t.setLoop(1000, 2000), true);
});

test('a block is split at the loop boundary rather than running past it', () => {
  const t = new Transport(SR);
  t.setLoop(1000, 1500);
  t.setLoopEnabled(true);
  t.seek(1400);
  t.play();
  const s = t.planSegment(512);
  assert.strictEqual(s.length, 100, `planned ${s.length} samples across the loop end`);
  assert.strictEqual(s.wrapsAfter, true);
  t.advanceSegment(s);
  assert.strictEqual(t.getPosition(), 1000, 'the play head did not return to the loop start');
  assert.strictEqual(t.getLoopCount(), 1);
});

test('looping is sample-exact over many passes and does not drift', () => {
  // Drift is the failure mode that hides: one sample per pass is inaudible for
  // a few bars and catastrophic over a take.
  const t = new Transport(SR);
  const LOOP_START = 4321;
  const LOOP_END = 9999;            // 5678 samples, coprime with the block size
  t.setLoop(LOOP_START, LOOP_END);
  t.setLoopEnabled(true);
  t.seek(LOOP_START);
  t.play();

  let processed = 0;
  const BLOCK = 512;
  // Bounded on purpose. If the loop end is not clipped, the play head runs past
  // the region and never wraps again, and an unbounded `while (loopCount < 200)`
  // spins forever instead of failing -- a test that hangs reports nothing at all.
  const MAX_BLOCKS = Math.ceil(200 * (LOOP_END - LOOP_START) / BLOCK) + 400;
  let blocks = 0;
  while (t.getLoopCount() < 200) {
    assert.ok(++blocks <= MAX_BLOCKS,
      `after ${blocks} blocks only ${t.getLoopCount()} passes completed and the ` +
      `head is at ${t.getPosition()}; the loop end is not being clipped`);
    const s = t.planSegment(BLOCK);
    assert.ok(s.length > 0, 'the loop stalled on a zero-length segment');
    processed += s.length;
    t.advanceSegment(s);
  }
  assert.strictEqual(t.getLoopCount(), 200);
  assert.strictEqual(processed, 200 * (LOOP_END - LOOP_START),
    'the number of samples processed does not equal 200 exact passes');
  assert.strictEqual(t.getPosition(), LOOP_START,
    `after 200 passes the play head is at ${t.getPosition()}, not the loop start`);
});

test('a loop wrap re-seats the clocks, so automation is right on every pass', () => {
  const t = new Transport(SR);
  const { g, src } = dcGraph();
  t.addClock(g, 'graph');
  g.automateNode(src, 'fader', 0.5, 1200);      // a step inside the loop
  t.setLoop(1000, 1500);
  t.setLoopEnabled(true);
  t.seek(1000);
  t.play();

  for (let pass = 0; pass < 3; pass++) {
    // before the step
    let s = t.planSegment(100);
    let [out] = g.process(s.length);
    t.advanceSegment(s);
    assert.ok(Math.abs(out[0] - 1.0) < 1e-6,
      `pass ${pass}: expected 1.0 before the step, got ${out[0]}`);
    // across the step and out to the loop end
    s = t.planSegment(400);
    [out] = g.process(s.length);
    t.advanceSegment(s);
    assert.ok(Math.abs(out[s.length - 1] - 0.5) < 1e-6,
      `pass ${pass}: expected 0.5 after the step, got ${out[s.length - 1]}`);
  }
  assert.strictEqual(t.getLoopCount(), 3);
});

test('enabling the loop does not yank a play head that sits past its end', () => {
  const t = new Transport(SR);
  t.setLoop(1000, 2000);
  t.setLoopEnabled(true);
  t.seek(50000);
  t.play();
  const s = t.planSegment(512);
  assert.strictEqual(s.length, 512, 'a head outside the loop was clipped by it');
  assert.strictEqual(s.wrapsAfter, false);
  t.advanceSegment(s);
  assert.strictEqual(t.getPosition(), 50512,
    'enabling a loop acted as a seek, which it is not');
});

test('a head parked exactly on the loop end is not wrapped by it', () => {
  // This is the case that distinguishes a real bounds check from one that only
  // appears to work: past the end, unsigned subtraction underflows to a huge
  // number and no clipping happens either way. At the end exactly, an unguarded
  // check computes a zero-length remainder and wraps a head that is not in the
  // loop at all.
  const t = new Transport(SR);
  t.setLoop(1000, 2000);
  t.setLoopEnabled(true);
  t.seek(2000);
  t.play();
  const s = t.planSegment(512);
  assert.strictEqual(s.length, 512, `planned ${s.length} samples at the loop end`);
  assert.strictEqual(s.wrapsAfter, false, 'a head sitting on the loop end was wrapped');
  t.advanceSegment(s);
  assert.strictEqual(t.getPosition(), 2512, 'the head jumped from the loop end');
  assert.strictEqual(t.getLoopCount(), 0, 'a pass was counted without playing the loop');
});

test('a disabled loop does not split blocks', () => {
  const t = new Transport(SR);
  t.setLoop(1000, 1500);
  t.setLoopEnabled(false);
  t.seek(1400);
  t.play();
  const s = t.planSegment(512);
  assert.strictEqual(s.length, 512);
  assert.strictEqual(s.wrapsAfter, false);
});

test('a loop shorter than the block size still advances one pass at a time', () => {
  const t = new Transport(SR);
  t.setLoop(0, 64);
  t.setLoopEnabled(true);
  t.play();
  for (let i = 0; i < 10; i++) {
    const s = t.planSegment(512);
    assert.strictEqual(s.length, 64, 'a short loop did not clip a large block');
    t.advanceSegment(s);
  }
  assert.strictEqual(t.getLoopCount(), 10);
  assert.strictEqual(t.getPosition(), 0);
});

// ── punch ────────────────────────────────────────────────────────────────────

test('nothing is captured when the transport is merely playing', () => {
  const t = new Transport(SR);
  t.play();
  assert.strictEqual(t.isRecordingAt(0), false);
  assert.strictEqual(t.isRecordingAt(999999), false);
});

test('with punch off, recording captures everywhere', () => {
  const t = new Transport(SR);
  t.record();
  assert.strictEqual(t.isRecordingAt(0), true);
  assert.strictEqual(t.isRecordingAt(999999), true);
});

test('punch captures inside the region and nowhere else', () => {
  const t = new Transport(SR);
  t.setPunch(1000, 2000);
  t.setPunchEnabled(true);
  t.record();
  assert.strictEqual(t.isRecordingAt(999), false, 'captured before punch-in');
  assert.strictEqual(t.isRecordingAt(1000), true, 'missed the punch-in sample');
  assert.strictEqual(t.isRecordingAt(1999), true, 'dropped the last sample of the region');
  assert.strictEqual(t.isRecordingAt(2000), false,
    'captured at punch-out; the region is half-open [start, end)');
});

test('a block is split at the punch-in edge', () => {
  const t = new Transport(SR);
  t.setPunch(1000, 2000);
  t.setPunchEnabled(true);
  t.seek(900);
  t.record();
  const s = t.planSegment(512);
  assert.strictEqual(s.length, 100, `planned ${s.length} samples across the punch-in`);
  assert.strictEqual(s.recording, false, 'the pre-punch run was marked as captured');
  t.advanceSegment(s);
  const s2 = t.planSegment(512);
  assert.strictEqual(s2.recording, true, 'the run at the punch point was not captured');
  assert.strictEqual(s2.length, 512, 'the run after punch-in was clipped for no reason');
});

test('a block is split at the punch-out edge', () => {
  const t = new Transport(SR);
  t.setPunch(1000, 2000);
  t.setPunchEnabled(true);
  t.seek(1900);
  t.record();
  const s = t.planSegment(512);
  assert.strictEqual(s.length, 100, `planned ${s.length} samples across the punch-out`);
  assert.strictEqual(s.recording, true);
  t.advanceSegment(s);
  assert.strictEqual(t.planSegment(512).recording, false, 'still capturing past punch-out');
});

test('a punch edge is not a loop wrap', () => {
  const t = new Transport(SR);
  t.setPunch(1000, 2000);
  t.setPunchEnabled(true);
  t.seek(900);
  t.record();
  const s = t.planSegment(512);
  assert.strictEqual(s.wrapsAfter, false, 'a punch edge was reported as a jump');
  t.advanceSegment(s);
  assert.strictEqual(t.getPosition(), 1000, 'the play head jumped at a punch edge');
});

test('an empty or inverted punch region is refused', () => {
  const t = new Transport(SR);
  assert.strictEqual(t.setPunch(500, 500), false);
  assert.strictEqual(t.setPunch(900, 500), false);
  assert.strictEqual(t.setPunch(500, 900), true);
});

// ── input latency compensation ───────────────────────────────────────────────

test('a take is placed earlier by exactly the input latency', () => {
  // The same class of error PDC fixed inside the graph, reappearing where
  // audio enters: a sample arriving now was in the world `latency` ago.
  const t = new Transport(SR);
  t.setInputLatencySamples(304);        // the limiter's declared latency
  assert.strictEqual(t.compensatedTakeStart(48000), 48000 - 304);
});

test('compensation clamps at zero instead of wrapping', () => {
  const t = new Transport(SR);
  t.setInputLatencySamples(1000);
  assert.strictEqual(t.compensatedTakeStart(100), 0,
    'a negative position reported as a huge unsigned one is the bug this prevents');
});

test('with no latency declared a take lands exactly at the play head', () => {
  const t = new Transport(SR);
  assert.strictEqual(t.getInputLatencySamples(), 0);
  assert.strictEqual(t.compensatedTakeStart(48000), 48000);
});

test('compensatedTakeStart with no argument uses the current position', () => {
  const t = new Transport(SR);
  t.setInputLatencySamples(64);
  t.seek(10000);
  assert.strictEqual(t.compensatedTakeStart(), 9936);
});

// ── seconds, rate, rewind ────────────────────────────────────────────────────

test('seconds convert against the transport sample rate', () => {
  const t = new Transport(SR);
  t.seekSeconds(2.5);
  assert.strictEqual(t.getPosition(), 120000);
  assert.strictEqual(t.getPositionSeconds(), 2.5);
});

test('a fractional sample position is rounded, not truncated', () => {
  // 2.5 s at 48 kHz lands exactly on a sample, so it cannot tell rounding from
  // truncation. One third of a second can: 16000.0 - it must not become 15999.
  const t = new Transport(SR);
  t.seekSeconds(1 / 3);
  assert.strictEqual(t.getPosition(), 16000,
    'the position was truncated; repeated seeks would creep backwards');
  t.seekSeconds(0.9999999);
  assert.strictEqual(t.getPosition(), 48000, 'a position just short of a sample rounded down');
});

test('a negative time seeks to zero rather than underflowing', () => {
  const t = new Transport(SR);
  t.seekSeconds(-5);
  assert.strictEqual(t.getPosition(), 0);
});

test('the sample rate is honoured, not assumed to be 48k', () => {
  const t = new Transport(96000);
  assert.strictEqual(t.getSampleRate(), 96000);
  t.seekSeconds(1.0);
  assert.strictEqual(t.getPosition(), 96000);
});

test('an impossible sample rate is ignored rather than adopted', () => {
  const t = new Transport(SR);
  t.setSampleRate(0);
  assert.strictEqual(t.getSampleRate(), SR);
  t.setSampleRate(-44100);
  assert.strictEqual(t.getSampleRate(), SR);
});

test('rewind returns everything to zero, clocks included', () => {
  const t = new Transport(SR);
  const c = fakeClock();
  t.addClock(c, 'c');
  // No loop here, and the head is left well away from zero. An earlier version
  // of this test wrapped a loop back to 0 first, which left the clock already
  // at 0 -- so "rewind moved it" and "rewind did nothing" were the same
  // observation and the assertion could not fail.
  t.seek(50000);
  assert.strictEqual(c.peek(), 50000, 'precondition: the clock is far from zero');
  t.play();
  t.advanceSegment(t.planSegment(1000));
  t.rewind();
  assert.strictEqual(t.getPosition(), 0);
  assert.strictEqual(t.getState(), 'stopped');
  assert.strictEqual(t.getLoopCount(), 0);
  assert.strictEqual(c.peek(), 0, 'a clock was left behind by rewind');
  assert.ok(t.clocksAgree());
});

// ── the end-to-end property ──────────────────────────────────────────────────

test('graph and master agree after looped playback, seeks and a punch', () => {
  // Everything at once, because the failure this lane exists to prevent is an
  // accumulated disagreement, not a single wrong call.
  const t = new Transport(SR);
  const { g } = dcGraph();
  const m = new MasteringEngine();
  t.addClock(g, 'graph');
  t.addClock(m, 'master');
  t.setLoop(2000, 7000);
  t.setLoopEnabled(true);
  t.setPunch(3000, 5000);
  t.setPunchEnabled(true);
  t.seek(2000);
  t.record();

  let captured = 0;
  let guard = 0;
  while (t.getLoopCount() < 5) {
    assert.ok(++guard <= 1000,
      `only ${t.getLoopCount()} passes after ${guard} blocks; the loop is not wrapping`);
    const s = t.planSegment(333);
    g.process(s.length);
    // The mastering engine is driven by the same segment lengths; a real host
    // would push the graph's output through it.
    m.setSampleClock(m.getSampleClock() + s.length);
    if (s.recording) captured += s.length;
    t.advanceSegment(s);
    assert.ok(t.clocksAgree(),
      `clocks separated at ${t.getPosition()}: ${t.firstDisagreeingClock()}`);
  }
  assert.strictEqual(captured, 5 * 2000,
    `captured ${captured} samples; 5 passes through a 2000-sample punch is 10000`);
  assert.strictEqual(t.getPosition(), 2000);
});

console.log(`transport: ${passed} passed, ${failed} failed`);
if (failures.length) { console.log('\n' + failures.join('\n')); process.exit(1); }
