# Audio graph

Routing and delay compensation for the production mixer.

```
node native/tests/audio-graph.js
```

## Why a graph rather than a chain

A chain of processors has one latency number. The moment audio can reach a
summing point by more than one path, latency stops being a number and becomes a
per-path property.

A vocal sent dry to the mix bus *and* through a lookahead-limited parallel
compressor arrives twice, milliseconds apart, and sums into comb filtering. The
fix is to delay every shorter path so all paths reach the summing point
together. That is plugin delay compensation, and it belongs to the graph — no
individual processor can know about the others.

So the graph owns three things a chain cannot:

* a **topological order**, so a node runs only after everything feeding it;
* **per-path latency accounting**; and
* the **compensating delays** that make parallel paths align.

## The compensation rule

For each node, in topological order:

```
longest_input  = max over incoming edges of (source node's output latency)
edge delay     = longest_input - source node's output latency
output latency = longest_input + this node's own latency
```

Every input to a node is therefore time-aligned before it is summed, and the
graph's total latency is the longest path to the output node.

## What is guaranteed, and tested

| property | how it is proved |
| --- | --- |
| parallel paths align | a compensated path summed against its own inversion nulls to below 1e-6 |
| compensation is not vacuous | the same graph without the asymmetry nulls exactly; introducing latency and removing compensation leaves residue |
| deep chains stay accurate | twelve serial latency stages null against a single equivalent reference |
| nested buses align | a submix inside a submix, each at a different latency |
| block-size independence | identical output at blocks of 1, 7, 32, 64, 128, 512 and 4096 |
| cycles cannot be built | rejected at `connect()` time, direct and indirect |
| fan-out reads a source once | one source into two paths sums to exactly 2x |
| reset is complete | a re-render after `reset()` is bit-identical |

Cycles are rejected when the connection is made rather than discovered during
processing, because a cycle found mid-render is either an infinite loop inside
the audio callback or a silently truncated path, and neither is something an
engineer should have to diagnose by ear.

## Block size

`Process()` refuses a block larger than the size passed to `Prepare()`, rather
than overrunning its buffers. The JS convenience layer chunks to that maximum,
because the earlier behaviour — rendering silence with no indication why — is
the wrong answer to a caller error. A test pins that.

## Sends

**A send is an edge.** It is deliberately not UI metadata that something else
interprets later: a send outside the graph cannot take part in delay
compensation, so a parallel send through a latent processor would comb against
the dry path.

```js
g.send(track, aux, { gain: 0.5, tap: 'pre', enabled: true });
g.setFader(track, 0.8);
```

| property | behaviour |
| --- | --- |
| `gain` | send level, applied after the compensating delay |
| `tap` | `'pre'` taps before the source's fader, `'post'` after it |
| `enabled` | a disabled send contributes nothing |

Level, tap and enable are **runtime** parameters: changing them takes effect
without re-preparing, because they alter what is summed rather than the topology
or the latency. Topology changes do require `prepare()`.

### Pre versus post fader

A post-fader send follows the fader, so pulling a track down takes its reverb
with it. A pre-fader send does not, which is what a headphone cue wants. The
fader is a zero-latency gain owned by the graph rather than by a node, so the
two taps have identical latency and the choice never affects compensation — and
the next phase can automate the fader without reaching inside a node.

### A muted send keeps its delay line current

Disabling a send stops it contributing, but the delay line keeps tracking the
source. If the line went stale, re-enabling would emit whatever audio was
sitting in it, delayed and wrong. A test unmutes mid-render and requires the
resumed send to null against an inverted dry path.

### What sends are proved to do

Unity send is bit-transparent; −6.0206 dB is exactly half amplitude; 0.25 + 0.75
sums to unity; multiple sources sum at one bus; a send into a nested bus reaches
the master; an aux return with its own latency aligns against the dry path;
two sends at 41 and 97 samples both null; send gain does not disturb alignment;
destinations can be moved while stopped; cyclic and self sends are refused;
non-finite gains are refused; and every one of those holds at blocks of 1, 13,
64, 111, 256, 512, 1024 and 4096.

## Automation

**Automation is not a UI animation system.** It changes the graph, and a value
is determined by its absolute position on the sample timeline — not by how the
stream happened to be divided into callbacks. The load-bearing property is that
a callback size change may never change the audible result, and it is asserted
at blocks of 1, 3, 32, 64, 127, 512, 1024 and 4096.

```js
g.automateNode(track, 'fader', 0.25, 48000, 4800);  // ramp over 100 ms
g.automateNode(track, 'mute',  1.0,  96000);        // step
g.automateSend(track, aux, 'level', 0.5, 48000, 2400);
g.setSampleClock(120000);                           // seek, loop, offline start
```

Automatable now: node `fader`, `pan`, `mute`, `bypass`; send `level` and
`enable`. Each is one `ParameterAutomation` timeline — the same allocation-free,
cursor-based scheduler the mastering engine already uses, so there is one data
model rather than two, and a later Read/Write/Touch/Latch/Trim layer has
somewhere authoritative to attach.

### Evaluated once per sample, not once per channel

`ValueAt` is a forward-only cursor, so it must advance exactly once per sample
position. Calling it inside a per-channel loop would advance it N times per
sample and read a different point of the ramp for each channel — wrong, and a
stereo image that drifts. Values are rendered into a curve first, then applied
across channels.

### The baseline

A timeline is a baseline plus events. Seeking back before the first event
returns to the baseline rather than keeping whatever the last fired event left
behind; without that, a loop or a rewind starts from the wrong value. Setting a
parameter directly re-seats the baseline and clears the queue, because a direct
set is an operator action that supersedes what was scheduled rather than a value
the next event should ramp away from.

### Seek, loop and offline render read the same timeline

`setSampleClock()` re-seats every timeline at the new position and re-evaluates
it, so seeking into the middle of a ramp yields the interpolated value at that
point. A render that starts at sample N is asserted to match one that played
through to N.

### Bypass does not change latency

A bypassed node passes audio through untouched, but its **declared latency is
unchanged**. Dropping it would re-time every other path in the graph the instant
a bypass button was pressed, which is why hosts keep a bypassed plugin's delay
in the compensation. A test pins it.

### Pan is a balance law

Unity at centre, attenuating the far side without ever boosting the near one —
what a stereo track's control does. A constant-power mono pan belongs with a
distinct mono-source concept, which does not exist here yet.

## The project format

**The live C++ objects are not the project format.** A session document
describes a graph; `buildGraph` constructs a live one from it. Nothing reads the
C++ objects back to save — a format derived from whatever the engine holds in
memory drifts as the engine changes, and reopening then depends on engine
internals rather than a written contract.

```js
const S = require('./lib/graph-session');
const s = S.createSession({ sampleRate: 48000, channels: 2 });
S.addNode(s, { id: 'vox', type: 'source', role: 'track', fader: 0.8, pan: -0.3 });
S.connect(s, 'vox', 'master', { gain: 0.9, tap: 'pre' });
S.automate(s, { node: 'vox' }, 'fader', [{ at: 48000, value: 0.4, durationSamples: 4800 }]);
const json = S.serialize(s);
const { graph, ids } = S.buildGraph(S.deserialize(json));
```

Nodes are addressed by **string id**. The numeric NodeId the graph hands out
depends on construction order, so a format built on it would break the moment a
node was added earlier in the file.

### Why automation lives in the document, not the scheduler

`ParameterAutomation` is a realtime queue: fixed capacity, forward-only cursor,
and it compacts events once consumed — so after playing a session it no longer
holds the events that already fired. Correct for the audio path, useless as a
project format. The authoritative timeline is the document; the engine receives
it. That is how a DAW is arranged.

### The canonical reconstruction test

Build a nontrivial session — three tracks, parallel sends, a pre-fader send, an
aux with its own processor, two buses, a nested submix, latencies of 64/96/160,
five automation lanes, a master path — render it, serialise, destroy the graph
completely, deserialise into a fresh one, render again. The renders must match
within 1e-9, at blocks of 1, 32, 64, 333 and 512.

### The round trip alone is not enough

It compares two renders built the same way, so a field the format drops
**consistently** is invisible: both sides lose it and they still null. Seven
mutations survived on that basis until tests were added that check the document
records what it was given, and that the built graph reflects the document. All
fifteen are killed now.

### Reserved for plugins from the start

Every node carries a `plugin` slot and the session a `plugins` array, so plugin
identity, state reference and reported latency attach to a defined place rather
than growing a parallel format later.

## What this is not, yet

No plugin hosting, no sidechain inputs, no
multi-channel-width negotiation. Nodes are mono-or-stereo planar and every node
sees the same channel count. Those are the next pieces of the mixer, not
properties of the graph itself.
