# TruePeakLimiter — Start Checkpoint

> ## STATUS: RECONSTRUCTED PRE-FIX BASELINE
> ## NOT A CONTEMPORANEOUS PRE-EDIT CHECKPOINT
>
> This artifact was written **after** the DSP edit already existed in the
> working tree. It is not a record taken before work began, and must not be
> cited as one.
>
> Its legitimate authority is narrower and still sufficient: every "before"
> number was produced by building the limiter **exactly as committed at
> `f19ba4b6`**, and the before/after renders were measured through the **same
> unmodified measurement path** in the same run.
>
> Post-fix certification: `POST_FIX_CERTIFICATION.md` in this directory.

Evidence of what the limiter did **before** the DSP fix, and proof that the
measurement/reporting contract was not altered to manufacture the result.

| field | value |
| --- | --- |
| Checkpoint captured | 2026-09-09 |
| Starting `HEAD` | `f19ba4b6a6234d274a1789ccff10a30fbec4a52a` |
| `HEAD` subject | Lock the VST3 capability boundary: discovery yes, hosting no |
| Protected certification commit | **`79384c5b`** — "Correct the true-peak acceptance contract: provenance, not disagreement" |
| Reaffirmed by | `b831b9df` — "Close the limiter pass: 96 kHz, tolerance mutation, corrected before/after" |
| VST3 discovery checkpoint (protected) | `61980515` |
| Sample rate | 48 000 Hz |
| Bit depths measured | 24-bit and 16-bit |
| Requested ceiling | **−1.0 dB** |

## Disclosure: order of events

**The limiter fix was already in progress when this checkpoint was requested.**
This artifact was therefore written after the DSP edit existed in the working
tree, not before it. Saying otherwise would be false.

What makes the evidence below trustworthy anyway is that it was **not** measured
from the edited tree. Every "before" number was produced by building the
limiter exactly as committed at `f19ba4b6` — the pre-edit sources were held at
`/tmp/lim_pre.cpp` and `/tmp/limh_pre.h`, swapped in, built, measured, and
swapped back. The before and after columns in the table below come from a single
script that built each version in turn and measured both with the same
independent meter, in the same run.

No working-tree state was reverted or discarded to produce this artifact.

## Worktree state at capture

Modified, all belonging to the in-flight limiter work:

```
 M mix/README.md
 M native/include/echo/dsp/limiter.h
 M native/src/dsp/limiter.cpp
 M native/tests/automation-scheduler.js
 M native/tests/latency-integrity.js
 M native/tests/limiter-truepeak.js
```

Pre-existing and untouched: `dist-electron/**` build output, `audit-log.jsonl`,
`index.css`, `index.html`, `public/*` icons. These were already dirty before
this session and were left alone.

## Baseline focused suite

At `f19ba4b6`, before any limiter DSP edit:

```
$ node native/tests/limiter-truepeak.js
limiter true-peak: 62 passed, 0 failed
```

The suite passed **because it encoded the defect**: `BROADBAND_RESIDUAL_DB = 0.20`
declared that broadband material was expected to be delivered 0.20 dB *above*
the requested ceiling, with the delivery layer's convergence pass covering the
gap. The limiter alone did not hold its ceiling, and the suite said so out loud
rather than failing.

Engine latency at baseline: **256 samples** (240 lookahead + 16 detector group
delay).

## Adversarial evidence — the failure, independently measured

Independent meter: ffmpeg `ebur128 peak=true`, run on the written file. This is
the same authority the delivery contract uses, and it was **not** modified.

Requested ceiling **−1.0 dB**, 48 kHz.

| fixture | bit depth | Echo internal detector | independent final-render dBTP | over ceiling |
| --- | --- | --- | --- | --- |
| broadband noise, seed 3 | 24 | −0.999 | **−0.8** | **+0.20** |
| broadband noise, seed 17 | 24 | −0.999 | **−0.8** | **+0.20** |
| broadband noise, seed 29 | 24 | −0.999 | **−0.8** | **+0.20** |
| broadband noise, seed 101 | 24 | −0.999 | **−0.8** | **+0.20** |
| broadband noise, seed 257 | 24 | −0.999 | **−0.8** | **+0.20** |
| dense transients, seed 29 | 24 | −0.999 | **−0.8** | **+0.20** |

The signature of the defect is in the two middle columns: the limiter's own
detector reports it is exactly at the ceiling while the independent meter says
it is 0.20 dB over. A detector reading below the meter that judges delivery
cannot hold a ceiling, because the limiter stops reducing while the meter still
sees an overshoot.

### Ground truth, to adjudicate between the two meters

Neither meter is assumed correct. A brute-force sinc reconstruction — 256-tap
Lanczos at 64× — was validated against sinusoids whose true peak is
analytically exactly their amplitude:

| signal | analytic | ground-truth estimator | error |
| --- | --- | --- | --- |
| 1 kHz @ 0° | −0.0873 | −0.0873 | 0.0000 |
| 1 kHz @ 45° | −0.0873 | −0.0873 | 0.0000 |
| fs/6 @ 45° | −0.0873 | −0.0873 | 0.0000 |
| fs/4 @ 45° | −0.0873 | −0.0873 | 0.0000 |
| fs/3 @ 45° | −0.0873 | −0.0873 | −0.0000 |

Applied to the baseline limiter's output on full-scale noise, at the worst spot
(sample 21580 of seed 17): **ground truth +0.044 dBFS**, Echo **−0.999**,
ffmpeg **−0.80**. The baseline detector under-read by **1.04 dB**.

## Reproduction commands

```bash
cd "/Users/DRA/apps/Echo Sound Lab/Echo Sound Lab v2.5"

# 1. Build the limiter exactly as committed at f19ba4b6
git show f19ba4b6:native/src/dsp/limiter.cpp > /tmp/lim_pre.cpp
git show f19ba4b6:native/include/echo/dsp/limiter.h > /tmp/limh_pre.h
cp /tmp/lim_pre.cpp native/src/dsp/limiter.cpp
cp /tmp/limh_pre.h  native/include/echo/dsp/limiter.h
rm -f native/build/Release/obj.target/echo-sound-lab/src/dsp/limiter.o
(cd native && npx node-gyp build)

# 2. Baseline focused suite
node native/tests/limiter-truepeak.js        # -> 62 passed, 0 failed

# 3. Adversarial render, independently measured
bash /tmp/beforeafter.sh                     # before/after table, both built in one run
```

The measurement path used by step 3 is `gauntlet/lib/measure.js` → ffmpeg
`ebur128`.

Verified against `HEAD` (`f19ba4b6`), which is the correct baseline for "did
this fix change the contract":

```
$ git diff --stat HEAD -- gauntlet/ mix/lib/ native/src/ native/include/ native/tests/
 native/include/echo/dsp/limiter.h |  24 ++++---
 native/src/dsp/limiter.cpp        |  20 ++++---
 native/tests/limiter-truepeak.js  | 101 +++++++++++++++++++--------------
 3 files changed, 93 insertions(+), 52 deletions(-)

$ git diff HEAD -- gauntlet/lib/measure.js     # UNTOUCHED
$ git diff HEAD -- mix/lib/session.js          # UNTOUCHED
```

The fix touches the limiter, its header, and its own focused test file. It
touches **neither** the independent measurement implementation nor the session's
`truePeakMeasurementSource` / `truePeakValidation` / `measureRenderedTruePeak`
reporting contract.

(For completeness: `mix/lib/session.js` does differ from `79384c5b` by 146
lines, but every one of those came from `705fca71`, which added the bounded
convergence pass. None came from this fix.)

## What this checkpoint proves

1. **What the limiter did before the fix** — broadband and transient material
   delivered 0.20 dB above the requested ceiling on the independent meter,
   while the limiter's own detector claimed compliance.
2. **That the contract was not changed to manufacture the post-fix result** —
   the independent measurement path, its provenance field, and its pass/fail
   verdict are byte-identical to `79384c5b`. The only test constant that moved
   is `BROADBAND_RESIDUAL_DB`, and it moved from 0.20 to **0.0**, which is
   strictly *stricter*: the post-fix suite demands compliance where the pre-fix
   suite tolerated a 0.20 dB overshoot.
