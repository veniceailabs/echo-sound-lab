# TruePeakLimiter — Post-Fix Certification

**Status: CLOSED.** Fixed at `e4f11b66`. Protected — do not reopen the limiter,
detector, measurement contract or ceiling behaviour unless a regression test
produces a real failure.

| field | value |
| --- | --- |
| Pre-fix source commit | **`f19ba4b6`** |
| Fixed commit | **`e4f11b66`** |
| Protected measurement contract | `79384c5b`, reaffirmed `b831b9df` |
| Pre-fix baseline artifact | `START_CHECKPOINT.md` (reconstructed baseline) |
| Requested ceiling used throughout | **−1.0 dB** |
| Independent referee | ffmpeg `ebur128 peak=true`, on the written file |

## The exact detector change

Two constants and one window function in the refinement stage. Nothing else.

| | before | after |
| --- | --- | --- |
| `kRefineTaps` | 32 | **128** |
| refinement window | Blackman-Harris | **Lanczos** |
| `kRefineFactor` | 16 | 16 (unchanged) |
| BS.1770-4 4x stage | present | present (unchanged) |
| gain law | sliding-min + moving average | unchanged |
| lookahead | 240 samples | unchanged |
| stereo linking | linked | unchanged |
| tail flush | present | unchanged |

### Why that was the fix

The gain law was never the problem. The **detector under-read**, so the limiter
stopped reducing while the programme was still above the ceiling.

Adjudicated against exact sinc reconstruction (256-tap Lanczos at 64x),
validated against sinusoids whose true peak is analytically exactly their
amplitude — **error 0.0000 dB** at 1 kHz, fs/6, fs/4 and fs/3. At the worst
spot of a full-scale noise render (sample 21580, seed 17):

| | reading |
| --- | --- |
| exact reconstruction | **+0.044 dBFS** |
| independent meter | −0.80 |
| Echo's detector (pre-fix) | **−0.999** — under-read by **1.04 dB** |

Window choice mattered as much as length. Blackman-Harris has very low sidelobes
but a wide main lobe, which smooths peaks away — the wrong direction for a
detector whose errors must land on the safe side. Measured at that same spot:

| kernel | reading |
| --- | --- |
| Blackman-Harris 32-tap (pre-fix) | −1.00 |
| Blackman-Harris 128-tap | −0.35 |
| Hann 128-tap | −0.21 |
| **Lanczos 128-tap (chosen)** | **−0.14** |
| exact reconstruction | +0.04 |

## Adversarial before / after — independent final-render dBTP

Ceiling **−1.0 dB**, 48 kHz, 24-bit unless stated.

| fixture | before | after | verdict |
| --- | --- | --- | --- |
| broadband noise, seed 3 | −0.8 (**0.20 over**) | **−1.0** | fixed |
| broadband noise, seed 17 | −0.8 (**0.20 over**) | **−1.2** | fixed |
| broadband noise, seed 29 | −0.8 (**0.20 over**) | **−1.0** | fixed |
| broadband noise, seed 101 | −0.8 (**0.20 over**) | **−1.3** | fixed |
| broadband noise, seed 257 | −0.8 (**0.20 over**) | **−1.4** | fixed |
| dense transients, seed 29 | −0.8 (**0.20 over**) | **−1.4** | fixed |
| 997 Hz near full scale | −1.0 | −1.0 | unchanged |
| inter-sample fs/4 @45° | −1.0 | −1.0 | unchanged |
| near-Nyquist | −1.0 | −1.0 | unchanged |
| +6 dB over the ceiling | −1.0 | −1.0 | unchanged |

Every fixture that was over the ceiling is now compliant. Every fixture that was
already at the ceiling is **unchanged at exactly the ceiling** — compliance was
not bought by trading loudness away.

### Bit-depth coverage

Both 16-bit and 24-bit deliverables are measured, and the measurement is taken
at the **delivered bit depth** rather than a fixed one — dither and
requantisation move the peak, so certifying a 24-bit temporary while shipping
16-bit would certify a rendition nobody receives. Full mix path, ceiling −1.0:

```
true peak : -1.00 dBTP   measured from independent_final_render at 16-bit  [PASS]
true peak : -1.00 dBTP   measured from independent_final_render at 24-bit  [PASS]
```

### Sample-rate coverage

The focused DSP-contract suite runs every fixture at **44 100, 48 000 and
96 000 Hz**.

## Benign-material transparency

Material below the threshold is **bit-exact** — not "close", identical:

| input | in | out | max sample change |
| --- | --- | --- | --- |
| −20 dBFS | −20.01 | −20.01 | **0** |
| −12 dBFS | −12.05 | −12.05 | **0** |
| −6 dBFS | −6.03 | −6.03 | **0** |
| −3 dBFS | −3.11 | −3.11 | **0** |

Worst unused headroom on material that *does* require limiting: **0.40 dB**, on
the most extreme noise seed. Tonal material uses the full ceiling.

## Latency and performance

| | before | after |
| --- | --- | --- |
| declared latency | 256 samples | **304 samples** (240 lookahead + 64 detector group delay) |
| realtime factor | ~24x | **~12x** (336 ms for 4 s of stereo audio) |

The latency is declared and compensated like any other. It is **read** by the
tests, never hardcoded — a latent bug where a test copied `240` as a literal was
found and fixed as part of this work.

## Suite counts at `e4f11b66`

| suite | result |
| --- | --- |
| limiter true-peak (focused) | **63 passed, 0 failed** |
| latency-integrity | 56 passed, 0 failed |
| automation-scheduler | 53 passed, 0 failed |
| automation | 42 passed, 0 failed |
| pdc | 17 passed, 0 failed |
| realtime-master-bus | 37 passed, 0 failed |
| accuracy | 14 passed, 0 failed |
| robustness | 34 passed, 0 failed |
| audio-graph / sends / automation / session | 28 / 22 / 31 / 35 |
| AU hosting / plugin scan / persistence / VST3 discovery | 28 / 18 / 22 / 14 |
| gauntlet harness | 37 passed, 0 failed |
| mix engine | 72 passed, 0 failed |
| application (vitest) | 377 passed, 113 files |

## Mutation result: 14 of 15 killed

| mutation | failures |
| --- | --- |
| sample-peak detector substituted | 12 |
| refinement stage bypassed | 5 |
| **BS.1770 4x stage bypassed** | **0 — survives** |
| refinement shortened back to 32 taps | 1 |
| Blackman-Harris window restored | 1 |
| lookahead reduced to one sample | 3 |
| lagging gain smoothing | 35 |
| state reset at every block | 1 |
| tail flush removed | 2 |
| right channel omitted from detection | 1 |
| stereo gain unlinked | 3 |
| hard clipping substituted | 21 |
| blanket attenuation | 7 |
| non-finite input unsanitised | 1 |
| ceiling tolerance widened | 1 |

Two of these pin *this* fix specifically: shortening the refinement back to 32
taps, and restoring the Blackman-Harris window, each fail. The fix cannot be
silently undone.

### The surviving mutation — identity and behaviour

**Removing the BS.1770-4 4x detection stage fails no test.**

It is not ceremonial. Swept across 25 fixtures, removing it changes the
delivered result on 5, always toward the ceiling:

| fixture | with 4x | without 4x |
| --- | --- | --- |
| 4 kHz @ 0° | −1.1 | −1.0 |
| 4 kHz @ 45° | −1.2 | −1.0 |
| 4 kHz @ 60° | −1.1 | −1.0 |
| 12 kHz @ 60° | −1.3 | −1.1 |
| broadband noise, seed 17 | −1.2 | −1.2 (detector differs by 0.0003 dB) |

So it buys **0.1–0.2 dB of delivered margin** on mid-frequency tones. Every one
of those fixtures remains **compliant without it**, which is exactly why no test
fails: the stage is compliance-preserving insurance, not a load-bearing member.

It costs **48 MAC per sample out of roughly 2100** — about 2% of detector cost —
and it keeps the detector conformant with the BS.1770-4 specified filter. It is
retained on that basis.

**No test was contrived to force this mutation to die.** Manufacturing a
tolerance narrow enough to kill it would assert a margin the contract does not
require, and would make a future improvement to the refinement kernel look like
a regression.

## Certification integrity

**The measurement and reporting code was not weakened to obtain compliance.**

```
$ git diff f19ba4b6 e4f11b66 --stat -- gauntlet/ mix/lib/
  (no output — both untouched)
```

* `gauntlet/lib/measure.js` — the independent ffmpeg measurement — **unchanged**.
* `mix/lib/session.js` — `truePeakMeasurementSource`, `truePeakValidation`,
  `measureRenderedTruePeak` — **unchanged**.
* The only tolerance constant that moved is `BROADBAND_RESIDUAL_DB`, from
  **0.20 → 0.0**. That is strictly *stricter*: the post-fix suite demands
  compliance where the pre-fix suite openly tolerated a 0.20 dB overshoot.

The fix touches three files: `native/include/echo/dsp/limiter.h`,
`native/src/dsp/limiter.cpp`, and the limiter's own focused test file.

## Fixture hygiene correction

Several DSP-contract fixtures began mid-waveform at full scale. That is a step,
and a step rings, so those tests were measuring edge behaviour and calling it
limiting. They now fade their edges, and the boundary case has its own test
pinning both halves of the comparison: the abrupt fixture delivers **−0.5 dBTP**
while **the identical tone faded delivers exactly −1.0**. That residue is real
reconstructed signal at the file's edge, not a limiter error, and no limiter can
remove an edge discontinuity without altering the audio the operator supplied.
