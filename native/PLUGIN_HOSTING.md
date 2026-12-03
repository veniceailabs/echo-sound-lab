# Plugin hosting: the framework decision

The instruction was to investigate before selecting a framework, and not to
reach for JUCE, Tracktion, iPlug or anything else merely because DAWs commonly
use one. This records what was found and what was chosen.

## What the repository already had

```
$ grep -r JUCE|tracktion|iPlug|vst3sdk  (excluding node_modules)
  absent
```

No plugin framework was present. `native/binding.gyp` already linked
**CoreAudio, AudioToolbox, AudioUnit, CoreServices and CoreFoundation** for the
existing PortAudio device I/O, so the AU host adds no new dependency at all.

Platform: macOS 26.6, **arm64**.

## The decision

**AU hosting uses the AudioToolbox / AudioUnit C API directly. No third-party
framework.**

The goal anticipated this: *"If native platform APIs provide a cleaner path for
AU while VST3 needs a separate host layer, that is acceptable."* That is exactly
the situation.

| criterion | native AudioToolbox | JUCE | iPlug2 |
| --- | --- | --- | --- |
| licence | Apple SDK, already a dependency | GPL, or paid commercial | permissive |
| redistribution | nothing to ship | must ship or link the framework | source in tree |
| binary size added | **0** — frameworks already linked | tens of MB | moderate |
| architecture fit | speaks planar float, as the graph does | imposes its own audio/graph model | oriented at *building* plugins |
| AU support | first-class, it is the platform API | yes | yes |
| VST3 support | **none** — needs a separate layer | yes | yes |
| latency reporting | `kAudioUnitProperty_Latency` | wrapped | wrapped |
| state serialisation | `kAudioUnitProperty_ClassInfo` | wrapped | wrapped |
| parameter enumeration | `kAudioUnitProperty_ParameterList` | wrapped | wrapped |
| Apple Silicon | native | yes | yes |
| code signing / notarisation | nothing extra to sign | another binary to sign | another binary |

The deciding factors were **zero added dependency** for a capability the
platform already provides, and **architecture fit**: JUCE would bring its own
graph and buffer model alongside one this project has already built and
null-tested. Adopting it to host a plugin would mean owning two audio
architectures.

### What this decision does not cover

**VST3 is not addressed by this choice.** It needs a separate host layer built
against the VST 3 SDK. That SDK is MIT-licensed as of 3.8.1 (verified — see
`native/VST3_EVALUATION.md`), so the licence review that once gated this is
settled; what remains is the host layer itself, which is unwritten. That is a
later plugin task and is deliberately not pretended to be solved here.

## What is implemented

`native/include/echo/plugin/au-host.h`, `native/src/plugin/au-host.cpp`.

Discovery is metadata-only and does not instantiate anything — **603 effect
units enumerated in 71 ms** on this machine. Instantiation is where plugins
hang, demand authorisation and crash, so the two are separate operations by
design.

A loaded plugin negotiates a non-interleaved 32-bit float stream format at the
engine's own rate and block size, and is driven with `AudioUnitRender` through a
pull callback that hands it the caller's planar buffers.

### Plugin latency is graph latency

There is no separate delay-compensation subsystem for plugins. `PluginNode`
declares the plugin's reported latency as its own, and the graph's existing
machinery aligns everything else. Verified against real plugins: series
accumulation, two different latent plugins in parallel, a latent plugin on an
aux send, and one inside a nested bus.

## Fixtures, and why these

| fixture | why |
| --- | --- |
| Apple AUDelay / AUPeakLimiter / AUDynamicsProcessor / AUNBandEQ | always installed, never need authorisation, stable identifiers — so the deterministic proofs cannot break for licensing reasons |
| ValhallaSupermassive | a genuine third party, and free of charge |

Anything requiring a paid licence is deliberately **not** a positive fixture. A
test that fails when a subscription lapses is testing the subscription. This
machine has Antares and Waves installed and several do not currently authorise;
they are useful as *negative* fixtures and useless as positive ones.

Measured latencies used in the PDC proofs: AUPeakLimiter **96 samples**,
AUDynamicsProcessor **256 samples**.

## Status

**AU hosting: real.** A component binary is loaded, a format negotiated, real
samples pushed through, parameters enumerated and changed with audible effect,
latency reported and fed into graph compensation, state saved and restored
across a full destroy/reopen cycle, and failures contained.

Not yet done: VST3, plugin GUI embedding, sidechain inputs, MIDI, and
out-of-process scanning at the point of discovery (the scanner below isolates
instantiation, which is where the risk is).
