# Track B — Transport + Clock: START CHECKPOINT

> ## STATUS: CONTEMPORANEOUS PRE-EDIT CHECKPOINT
> Written **before** any transport or clock code was changed. Nothing in this
> lane has been edited at the time of writing. This file records what exists
> today so that whatever is claimed later can be checked against it.

| | |
| --- | --- |
| Written at commit | **`2f7a7a04`** |
| Working tree | clean |
| Prior lane | VST3 discovery, `61980515` (catalogue only) |
| Frozen, do not touch | `e4f11b66` limiter; `gauntlet/lib/measure.js`; `mix/lib/session.js` measurement contract |

This checkpoint records **no** transport or clock changes. It is an inventory.
The instruction it answers is explicit: *do not manufacture unsupported
features merely to satisfy this list — first inventory the actual architecture
and state what exists versus what remains absent.*

---

## What actually exists

### 1. A sample clock in the audio graph — real, and better than it sounds

`native/include/echo/graph/audio-graph.h:217-226`, implemented in
`src/graph/audio-graph.cpp`:

```cpp
uint64_t GetSampleClock() const { return sample_clock_; }
void SetSampleClock(uint64_t position);   // move the play head without processing
```

Exposed to JavaScript as `getSampleClock()` / `setSampleClock()`
(`native/src/graph/graph-binding.cpp:222-223`).

This is a genuine absolute play head in samples, and the important property is
already proven: **seeking re-seats automation.** `SetSampleClock` re-evaluates
every node and edge timeline from the new position via `Automation::SeekTo`
(`native/include/echo/automation.h:159`), so the same timeline produces the same
values regardless of where playback begins. That is the hard half of a
transport, and it is done and covered — `graph-automation` 31 tests,
`automation-scheduler` 53, `automation` 42, mutation-tested 11 of 11 killed
including "sample clock never advances" and "seek does not re-seat the
timelines".

### 2. A second, independent sample clock in the mastering engine

`native/include/echo/mastering-engine.h:182, 337-338` carries its own
`sample_clock_` for the real-time master path, with its own scheduled ramps and
`GainDbAtSample`.

**These two clocks do not know about each other.** That is the single most
important finding in this inventory and it is recorded here before any attempt
to fix it.

### 3. Real multi-channel capture

`native/src/audio-io/recorder.cpp`, 701 lines, and it is not a stub: PortAudio
callback → lock-free SPSC ring → writer thread → de-interleaved 32-bit float
WAV, N destination files from one input stream. Real-time-safe by construction
(no allocation, no locks, no I/O on the callback). Covered by `device-io` (13)
and `multitrack` (27).

JS surface is exactly three methods: `start`, `stop`, `getStatus`.

### 4. An application-level playback transport, in TypeScript, on Web Audio

`src/services/AudioPlaybackEngine.ts` — `playFrom(sec)`, `seek(sec)`,
`getIsPlaying()`, plus a playhead driven through `App.tsx`
(`timelinePlayheadSecondsRef`, `currentPlayheadSeconds`). This is what the user
sees today. It runs in the browser/Electron renderer on Web Audio and is a
**separate world from the native graph** — different clock, different units
(seconds, not samples), no shared position.

---

## What is absent

Stated plainly, with no pretence that a near-miss counts.

| capability | status |
| --- | --- |
| A `Transport` object of any kind | **Absent.** No file, class, or module by that name exists in `native/`. |
| Play / stop / pause as engine state | **Absent.** The graph processes when called; it has no notion of running vs stopped. |
| Record-arm, punch-in / punch-out | **Absent.** `Recorder` starts and stops; there is no arming state and no punch region. |
| Loop / cycle region | **Absent.** `SetSampleClock` makes looping *possible* (the header even says "for seeking, looping"), but nothing implements a loop. |
| Musical time — tempo, BPM, bars/beats, time signature | **Absent entirely.** Not one grep hit outside unrelated UI text. Everything in the engine is absolute samples. |
| One clock shared by graph, master bus and recorder | **Absent.** Three independent positions, listed above. |
| Recorder position expressed on the graph's timeline | **Absent.** `getStatus` reports frames written by the recorder, not a position on any shared play head. |
| Native transport reachable from the UI | **Absent.** The UI's transport is Web Audio and does not address the native graph. |
| Count-in, pre-roll | **Absent.** |
| Timecode, MTC, MIDI clock, external sync | **Absent.** Out of scope for this lane. |

---

## The real problem this lane has to solve

Not "add a play button". The problem is that **Echo currently has three clocks
and no agreement between them**, and a complete-record path — record → edit →
route → plugins → automation → mix → master → deliver — requires that a
position mean the same thing in all of them. A take captured at 12.0 s must
land at sample 576 000 on the graph's timeline, and automation written against
that timeline must line up with it, or every downstream stage inherits a
silent offset.

There is also latency to account for. The graph already does plugin delay
compensation and reports latency per node; the limiter alone declares 304
samples. Recording through a monitored path and placing the take at the play
head's value without compensating that would push every take late by the
round-trip. The compensation machinery exists (`pdc`, 17 tests, null-tested);
what does not exist is the transport that would have to consult it.

## Success criteria for this lane

Recorded now, so they cannot be adjusted later to match whatever gets built.

1. One authoritative clock. Graph, master bus and recorder read the same
   position, and that is demonstrated by a test that advances one and observes
   the others, not by inspection.
2. Transport state — stopped / playing / recording — is explicit, queryable,
   and cannot be internally contradictory (e.g. recording while stopped).
3. A take captured with the transport at position P lands at P, **latency
   compensated**, proven by a null test or a measured sample offset, not by an
   assertion that the offset is "small".
4. Seek during playback keeps automation correct — already true for the graph;
   must remain true once the transport owns the clock.
5. Loop boundaries are sample-exact and produce no click and no drift over
   many passes.
6. Mutation-tested. A transport whose tests survive breaking it is not
   certified, whatever the pass count says.
7. Nothing above is claimed unless a test proves it, and anything not reached
   is listed as absent in the closing artifact exactly as it is listed here.

## Baseline suite state at `2f7a7a04`

Native: limiter 63, latency-integrity 56, automation-scheduler 53, audio-graph
28, graph-sends 22, graph-automation 31, graph-session 35, au-hosting 28,
plugin-scan 18, project-persistence 22, vst3-discovery 14, accuracy 14,
automation 42, crossover 5, device-io 13, multitrack 27, pdc 17,
realtime-master-bus 37, robustness 34, smoke 10, stereo 14, vocal 11,
wav-integrity 47. Gauntlet 37. Mix 72. Application 377 across 113 files.
All green. Any red in this lane is caused by this lane.

Known pre-existing and unrelated: `npx tsc --noEmit` reports errors in
`src/action-authority/__tests__/adversarial/RedGhostDirector.ts` (missing
`ForensicAuditLog` methods). Untouched by this lane; recorded so it is not
mistaken for damage caused here.
