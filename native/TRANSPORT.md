# Transport and the unified clock

## The problem this solves

Echo had **three sample clocks**: the audio graph's (`AudioGraph::sample_clock_`),
the mastering engine's (`MasteringEngine::sample_clock_`), and the recorder's
frame count. Each was correct about itself. None of them could answer *where is
the session*, because there was no "the session" — there were three timelines
that happened to start together and had nothing keeping them together.

That is fine while every path is a one-shot offline render, which is what Echo
was. It stops being fine the moment audio is captured against material already
playing, which is what a complete-record path is. A take that arrives at 12.0 s
has to land at sample 576 000 **on the same timeline the automation was written
against**, or every downstream stage inherits an offset that no meter shows.

## The design

One position, owned by `Transport`. The other clocks become **slaves**:

```cpp
class SyncedClock {
  virtual void SeekClock(uint64_t position) = 0;
  virtual uint64_t GetClock() const = 0;
  virtual const char* ClockName() const = 0;
};
```

The interface names what the graph and the mastering engine already had in
common rather than imposing anything new on either. `AudioGraph` needed no
change at all — it already had `SetSampleClock`/`GetSampleClock`.
`MasteringEngine` gained `SeekTo`, which it lacked, and which re-seats every
automation timeline exactly as the graph's does.

**Agreement is asserted, not assumed.** `ClocksAgree()` is the class's own
contract made checkable, and `FirstDisagreeingClock()` names the culprit. A
transport that let its clocks drift would otherwise look like it worked.

### Why blocks are planned rather than just processed

```cpp
Segment s = transport.PlanSegment(512);
graph.Process(s.length);
transport.AdvanceSegment(s);
```

A block that straddles the loop end cannot be processed in one piece: the
samples after the boundary belong to the loop start, not to the position after
the end. The same is true at a punch edge, where the samples on either side are
captured differently. `PlanSegment` returns the largest run that can be
processed without the play head jumping or its capture status changing, so
looping is **sample-exact** rather than approximately right, and the transport
never has to own a buffer.

Clocks are only re-seeked when the play head **jumps** — at a loop wrap. Through
a normal block each slave advanced by exactly the samples it processed and is
already correct; re-seating every automation timeline on every callback would be
real work with nothing to show for it.

### Real-time safety

Everything an audio callback can reach — `PlanSegment`, `AdvanceSegment`,
`GetPosition`, `IsRecordingAt`, `GetState` — allocates nothing, locks nothing,
and does no I/O. The clock vector is only ever grown from the control thread.

The **JS binding is not** on that path. `JsClock` calls into JavaScript, so it
belongs to the control thread, offline render and tests. A native real-time host
implements `SyncedClock` directly in C++, which is why the interface is not
defined in terms of the binding.

### Input latency compensation

A sample arriving at the callback was in the outside world `input_latency`
samples ago. `CompensatedTakeStart` subtracts it, clamped at zero — reporting a
negative position as a huge unsigned number is the specific bug the clamp
exists to prevent. This is the same class of error PDC already fixed *inside*
the graph, reappearing at the boundary where audio enters.

The arithmetic is proven. **It has not been verified against hardware**, and
until it is, the round-trip figure fed to it is an input, not a measurement.

## What is deliberately absent

**There is no musical time.** No tempo, no BPM, no bars, no beats, no time
signature — not in this file and not anywhere in the engine, which is
sample-absolute throughout. A musical grid is a real feature needing real work;
inventing a half-one here so the class looked complete would be worse than its
absence.

Pre-roll is therefore measured in **samples**, and is not called a count-in,
because a count-in without tempo is meaningless.

Also absent: the recorder is **not yet driven by this clock** — it still counts
its own frames, so `Recorder` is not a `SyncedClock` and take placement is not
yet wired end to end. There is no external sync of any kind (MTC, MIDI clock,
timecode).

## Semantics worth stating

| behaviour | why |
| --- | --- |
| `Stop()` keeps the position | Losing the position on stop is what makes people afraid of the button. |
| `StopAndReturn()` goes to the entry point | The other half of that choice, made explicit rather than overloaded onto `Stop`. |
| `Play()` while rolling is a no-op | Not a restart; a restart from where you already are is invisible in the position and would move the entry point. |
| `Record()` while rolling does not move the head | Punching in is exactly the case where a jump would be wrong. |
| A stopped transport plans zero samples | A caller that ignores state renders silence rather than running the timeline. |
| Punch is half-open `[start, end)` | So adjacent regions cannot both claim the same sample. |
| Empty and inverted loop/punch regions are refused at the setter | Where there is somewhere to report it, rather than in the callback, where there is not. |
| Enabling a loop does not move a play head outside it | Otherwise "enable loop" would silently be a seek. |
