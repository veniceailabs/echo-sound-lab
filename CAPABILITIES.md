# What Echo Sound Lab can actually do

One page, kept honest. Roadmap documents describe intentions; this describes
what is implemented and tested **today**. Where a capability is partial, the
boundary is stated rather than blurred.

Last reviewed against the test suites at commit `61980515`.

## Plugins

| capability | status |
| --- | --- |
| Audio Unit **discovery** | supported — 603 effects enumerated in 71 ms, metadata only |
| Audio Unit **hosting / processing** | **supported** — real binaries loaded, real audio processed |
| Audio Unit parameters, state, latency | supported — enumerate, set, save, restore |
| Audio Unit latency into delay compensation | supported |
| Audio Unit scan isolation and quarantine | supported — validation runs in a child process |
| VST3 **discovery / cataloguing** | supported — 68 bundles catalogued |
| VST3 architecture, signing, module metadata | supported — read without loading anything |
| VST3 → AU counterpart matching | supported, **name heuristic** |
| VST3 **hosting / processing** | **UNSUPPORTED — in progress, no longer blocked** |
| ESL as a VST3 or AU plugin inside another DAW | **not built** |

### VST3 hosting: unblocked, not yet built

The earlier licensing blocker is **obsolete**. Steinberg relicensed the VST 3
SDK under **MIT** (verified: SDK 3.8.1, and `pluginterfaces`, `base` and
`public_sdk` all MIT). No fee, no agreement, no source-disclosure obligation —
only the requirement to retain the MIT notice for SDK-derived code that ships.
Full evidence: `native/VST3_EVALUATION.md`.

So VST3 hosting is an engineering task now. It is listed as unsupported here
because **no audio has passed through a VST3 plugin yet**, and that is the only
thing that flips this row.

**Discovering a VST3 does not make it usable.** Every catalogue entry carries
`hosted: false` and the reason. The `IEslAudioNode` and `PluginNodeState` type
unions admit only `'native' | 'au'` — `'vst3'` is deliberately absent, so a
VST3 cannot be constructed as a processing node or saved into a session that
could never be reopened. Catalogued VST3 plugins use `Vst3CatalogueEntry`,
which has no `process()` member at all.

## Audio engine

| capability | status |
| --- | --- |
| True-peak limiting | component certified against the current contract |
| Mastering chain as a whole | **under certification** |
| Routing graph, sends, delay compensation | verified against the routing/PDC test contract |
| Per-node automation, sample-accurate | supported |
| Project save / reopen / crash recovery | supported |
| Offline render | supported |
| Multitrack recording | native writer implemented; **no hardware certification** |
| Transport — play / stop / record state | supported |
| One clock shared by graph and master bus | supported — agreement is asserted, not assumed |
| Seek, with automation re-seated from the new position | supported |
| Loop / cycle, sample-exact | supported — 200 passes, zero drift |
| Punch in / out | supported — half-open region, blocks split at both edges |
| Pre-roll | supported — **in samples** |
| Input latency compensation for take placement | supported — arithmetic proven; **not yet verified against hardware** |
| Musical time — tempo, bars, beats, time signature | **absent.** The engine is sample-absolute throughout |
| Count-in in bars | **absent** — needs tempo, which does not exist |
| Recorder driven by the shared clock | **absent** — the recorder still counts its own frames |
| External sync — MTC, MIDI clock, timecode | **absent** |

## Language that is not permitted

Until the evidence exists, none of the following may be claimed anywhere in the
product, marketing, or documentation:

- "mastering certified"
- "Grammy-level" anything
- "DAW certified"
- any comparison asserting parity with, or superiority to, Logic Pro or Pro Tools
- "hosts VST3 plugins", or any phrasing that implies a discovered VST3 can be used

Permitted today: **"true peak limiter component certified against current
contract"**, and **"hosts Audio Unit plugins on macOS"**.
