# Track B — Transport + Clock: CERTIFICATION

| | |
| --- | --- |
| Checkpoint commit | `1329e3aa` (inventory, written before any edit) |
| Baseline suite | transport **46 passed, 0 failed** |
| Mutation result | **29 of 30 killed** |
| Full native suite | 24 suites green, including limiter **63** unchanged |
| Frozen and untouched | `e4f11b66` limiter; `gauntlet/lib/measure.js`; `mix/lib/session.js` |

## What was built

`native/include/echo/transport/transport.h`, `native/src/transport/transport.cpp`,
`native/src/transport/transport-binding.cpp`, `native/tests/transport.js`,
`native/TRANSPORT.md`. One additive change to the mastering engine:
`MasteringEngine::SeekTo`, which it lacked and which the graph already had.

The design is in `native/TRANSPORT.md`. In short: one authoritative position,
and the other clocks become `SyncedClock` slaves that are told where they are.
`AudioGraph` needed no change at all — the interface names what it and the
mastering engine already had in common.

## Success criteria, as recorded in the checkpoint before implementation

The criteria below are quoted from `START_CHECKPOINT.md`, written before any
code existed, so they could not be trimmed to fit what got built.

### 1. One authoritative clock, demonstrated rather than inspected — **met**

`clocksAgree()` is asserted after every block in the processing tests, and the
end-to-end test drives 5 loop passes with a punch region and asserts agreement
at every step. Registering a clock seeks it on arrival, so one joining
mid-session is not left behind. Disagreement names the culprit
(`firstDisagreeingClock`), proven by a test that forces a clock to advance on
its own.

### 2. Transport state explicit and non-contradictory — **met**

`stopped` / `playing` / `recording`, with `recording` implying rolling — a
transport cannot be recording while stopped. A stopped transport plans
zero-length segments, so a caller that ignores state renders silence rather
than running the timeline.

### 3. A take at position P lands at P, latency compensated — **partially met**

`CompensatedTakeStart` subtracts the declared input latency and clamps at zero.
The arithmetic is proven by test, including the clamp — a negative position
reported as a huge unsigned number is the specific bug it prevents.

**Not met: this is not verified against hardware, and the recorder is not yet
driven by this clock.** `Recorder` still counts its own frames and is not a
`SyncedClock`. Take placement is therefore proven as arithmetic, not as an
end-to-end null test through a real interface. The criterion asked for a
measured sample offset; that measurement has not been made, and this lane does
not claim it.

### 4. Seek keeps automation correct — **met**

Three tests: seeking forward past a step applies it; seeking backwards
un-applies a step that now lies in the future; and the mastering engine's own
`SeekTo` re-seats its timelines the same way. The property the graph already
had was not taken away.

### 5. Loop boundaries sample-exact, no drift — **met**

200 passes over a 5678-sample region with a 512-sample block (deliberately not
a divisor): samples processed equal exactly `200 × 5678`, and the head lands
exactly on the loop start. Automation is verified correct on each of three
passes, not merely the first. A loop shorter than the block size advances one
pass at a time. Enabling a loop does not move a head outside it, and a head
parked exactly on the loop end is not wrapped by it.

### 6. Mutation tested — **met**, 29 of 30

### 7. Nothing claimed without a test; gaps listed as absent — **met**, below

## Mutation results

29 of 30 killed against a clean 46-test baseline. Mutations covered clock
propagation, loop arithmetic and boundaries, punch semantics and block
splitting, state transitions, pre-roll, latency compensation, argument
validation, and segment advancement.

Several pin specific reasoning rather than general behaviour: wrapping to zero
instead of the loop start (4 failures), an off-by-one at the loop boundary (1),
a punch region made inclusive of its end (3), latency compensation left to
underflow (1), and a punch edge misreported as a jump (2).

### The surviving mutation — identity and behaviour

**T23: removing the duplicate-registration guard from `Transport::AddClock`
fails no test.**

It is not dead code, and it is not equivalent. The reason it survives is
structural: the JS binding keeps its own duplicate check, because each JS
object gets a freshly allocated `JsClock` adapter and the C++ guard compares
pointers — two adapters wrapping the same JS object are two different pointers,
so the C++ check cannot see the duplicate. The binding's check is therefore
necessary, and it is what the JS test actually exercises.

The C++ guard protects **native** callers that register the same
`SyncedClock*` twice, which a real-time host would do and which the JS suite
cannot reach at all. Both guards are load-bearing for different callers.

No test was contrived to kill it. Doing so would mean adding a C++-only test
harness for a one-line guard, or removing the binding's check and making
duplicate registration in JS actually possible — trading a real defence for a
mutation score.

## What remains absent

Stated as plainly as the checkpoint stated it, and unchanged by this work:

| capability | status |
| --- | --- |
| Musical time — tempo, BPM, bars, beats, time signature | **Absent.** The engine is sample-absolute throughout. Not invented here. |
| Count-in in bars | **Absent** — needs tempo. Pre-roll is in samples and is not called a count-in. |
| Recorder driven by the shared clock | **Absent.** Still counts its own frames; not a `SyncedClock`. |
| Take placement verified against hardware | **Absent.** Arithmetic proven, round trip not measured. |
| Native transport reachable from the UI | **Absent.** The UI transport is still Web Audio, in seconds, in a separate world. |
| External sync — MTC, MIDI clock, timecode | **Absent.** Out of scope for this lane. |

So of the three clocks the checkpoint identified, **two are now unified** and
the third — the recorder — is not. That is the next piece of the
complete-record path, and until it is done, "record → land at the right place"
remains proven in arithmetic only.

## Test-harness defects found and fixed during this work

Recorded because each of them would have produced a false certification, and
two of them nearly did.

1. **node-gyp did not rebuild when only a header changed.** A mutated
   `transport.h` stayed compiled into the binary after the source was restored,
   so every mutation after it ran against a contaminated build. Caught because
   the sweep's own **baseline came back red** — the check that exists precisely
   for this.
2. **make's one-second mtime granularity let mutants build as no-ops.** After
   fixing (1) with `touch`, six mutations were reported as survivors that die
   immediately when actually compiled. Caught by hand-verifying one survivor
   rather than trusting the sweep. The harness now **deletes the object files**
   instead of trusting timestamps.
3. **A test of mine could hang instead of failing.** An unbounded
   `while (loopCount < 200)` spun for 34 minutes under the "loop end not
   clipped" mutant, because that mutant makes the head run past the region and
   never wrap. It is now bounded and reports what it saw; the harness has a
   120-second timeout, and a hung run counts as killed.
4. **Three tests could not fail.** The rewind test wrapped a loop back to zero
   first, leaving the clock already at zero — "rewind moved it" and "rewind did
   nothing" were the same observation. The seconds test used 2.5 s at 48 kHz,
   which is exact, so truncation and rounding agreed. The loop-bounds test put
   the head *past* the loop end, where unsigned underflow makes the guarded and
   unguarded forms behave identically. All three were rewritten to observe the
   difference; all three mutations now die.

The first two are the same class of error as the vacuous round-trip tests found
during the session-format work: a green result that was never capable of being
red.

## Certification integrity

The limiter, the independent meter, and the measurement contract were not
touched by this lane:

```
$ git diff --stat 1329e3aa..HEAD -- native/src/dsp/limiter.cpp \
    native/include/echo/dsp/limiter.h gauntlet/ mix/lib/
  (no output)
```

`native/tests/limiter-truepeak.js` reports **63 passed, 0 failed** on the same
build that carries the transport, and the full native suite is green: 24 suites
including latency-integrity 56, automation-scheduler 53, automation 42, pdc 17,
realtime-master-bus 37, graph-session 35, au-hosting 28, plus mix 72 and
gauntlet 37.
