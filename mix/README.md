# Revenue MVP #1 — vocal + beat mixing engine

Echo receives **a vocal file** and **a stereo instrumental**, separately, and
produces a technically safe first mix and master with a full account of what it
heard and what it did.

Source separation is deliberately **not** built. Independent vocal and
instrumental files are an explicit input requirement for this milestone — which
is also the delivery spec a customer should be given.

```
node mix/run.js --vocal vox.wav --beat beat.wav --out mixed.wav \
     [--lufs -14] [--ceiling -1.0] [--bits 24] [--mix-only mix.wav] [--report r.json]
```

Both files must be at the same sample rate. Echo does not resample, and says so
rather than resampling badly.

## The path

```
load (independently)
  -> analyse vocal          analysis.js
  -> analyse beat           analysis.js
  -> analyse relationship   relationship.js
  -> decide                 decisions.js
  -> vocal DSP (VocalChain) ─┐
  -> beat DSP (ParametricEQ) ─┴─> mix bus -> MasteringEngine -> aligned render
  -> decision report
```

The two sources are never summed before analysis or before their own
processing. If they were, Echo could not lower a beat that is covering a vocal,
which is the operation this milestone exists to perform.

## Why relationship analysis is the point

"Is this vocal bright?" is not a mix question. The same vocal needs nothing over
a dark beat and needs help over a cymbal-heavy one. So the decisions are driven
by measurements taken **across** the two sources: per-band competition, relative
loudness, presence conflict, low-mid overlap, and headroom measured by actually
summing rather than predicted from the two peaks.

## Decision Engine v1

Deterministic and rule-based, on purpose. A transparent measurement-driven
system that sounds good is worth more than an opaque model that sounds bad.

Every decision records the measurement that caused it, the rule, the parameter,
the original and resulting values, the allowed range, and whether it was
clamped. Three rules govern it:

1. **Never act on a measurement it does not have.** Unavailable measurements
   produce an `abstain` with a reason, never a default.
2. **Never process because a processor exists.** `no-change` is a first-class
   outcome, recorded with its rationale, so the report shows what Echo
   considered and declined. Saturation is never applied automatically, because
   no measurement justifies an amount.
3. **Never exceed the safety envelope.** Conservative mode caps EQ at +3/−4 dB
   over at most 4 bands, vocal gain at ±12 dB, compression at 4:1, de-essing at
   8 dB of range. A clamp is recorded on the decision that hit it.

The one declared convention is `TARGET_VOCAL_LEAD_LU = 3.0`. It is named and
commented rather than buried, and it is the first thing to revisit once real
records have been through the gauntlet.

## The limiter

`DSP::TruePeakLimiter` is a real true-peak limiter:

* **Detection** — ITU-R BS.1770-4 Annex 2 4x polyphase interpolation, plus a
  **Lanczos-windowed 16x/128-tap** refinement. The detector takes the larger of
  the two, because over-reading merely costs a little loudness while
  under-reading lets a peak through. Measured against sinusoids whose true peak
  is analytically exactly their amplitude, it is accurate to within 0.01 dB.
* **Gain** — a sliding minimum of the required gain over the lookahead window,
  then a moving average of those minima. Every term of the average is a minimum
  over a window containing the current sample, so the applied gain is provably
  never above what that sample requires. No attack coefficient is tuned and
  hoped over.
* **Stereo** — linked: the louder channel governs and both take the same gain,
  so limiting cannot shift the image.
* **Latency** — lookahead plus detector group delay, declared and compensated.

### What it was before

It detected `std::abs(sample)` — sample peak, no oversampling at all — and
smoothed gain with an exponential envelope, which approaches its target
asymptotically and therefore always sits above it during attack. Two independent
reasons to overshoot. Measured on latency-compensated renders, it shipped
masters up to **2.5 dB above the requested ceiling**; a `-0.3` dB ceiling delivered **+0.5 dBTP**, which clips in
a lossy decoder.

### The broadband residual, and how it was removed

Broadband material used to be delivered **0.20 dB above** the ceiling: the
limiter held its own detector to −1.00 exactly while the independent meter read
−0.80, and the delivery layer's convergence pass covered the gap. The limiter
was not holding its own ceiling.

The cause was the detector, not the gain law. Measured against exact sinc
reconstruction — validated to 0.0000 dB on tones whose peak is analytically
known — the previous 32-tap Blackman-Harris refinement read **1.04 dB low** at
the worst spot of a full-scale noise render: −1.00 dBFS where the reconstructed
waveform reached +0.04 and the meter read −0.80. A detector reading below the
meter that judges delivery cannot hold a ceiling.

Window choice mattered as much as length: Blackman-Harris has very low sidelobes
but a wide main lobe, which smooths peaks away — the wrong direction for a
detector whose errors must land on the safe side. Lanczos at 128 taps reads
−0.14 on that same spot.

| fixture (ceiling −1.0) | before | after |
| --- | --- | --- |
| broadband noise, 5 seeds | −0.8 (**0.2 over**) | −1.0 to −1.4 |
| dense transients | −0.8 (**0.2 over**) | −1.4 |
| 997 Hz near full scale | −1.0 | −1.0 |
| inter-sample fs/4 | −1.0 | −1.0 |
| near-Nyquist | −1.0 | −1.0 |
| +6 dB over the ceiling | −1.0 | −1.0 |
| benign −16 dBFS | untouched | untouched |

Every tonal fixture is **unchanged at exactly the ceiling** — compliance was not
bought by trading loudness away. Worst unused headroom is 0.40 dB on the most
extreme noise seed. Cost: ~12x realtime instead of 24x, and declared latency
256 → **304 samples**, reported and compensated like any other.

### The one case that still exceeds the ceiling

A file whose first sample is already at full scale with near-Nyquist content is
a step, and a step rings. Such a fixture delivers −0.5 dBTP, while **the
identical tone with faded edges delivers exactly −1.0**. That is real
reconstructed signal at the file's edge, not a limiter error, and no limiter can
remove an edge discontinuity without altering the supplied audio. Both halves of
that comparison are pinned by a test.

### The true-peak acceptance contract

The invariant is **provenance**, not disagreement:

> The number on the report was measured from the file we actually delivered.

Not "our second meter disagreed with our first one". Concretely:

1. `truePeakMeasurementSource` must be `independent_final_render`.
2. The measurement runs on a file written at the **delivered bit depth** —
   certifying a 24-bit temporary while shipping dithered 16-bit would certify a
   rendition nobody receives.
3. The reported figure must match a fresh independent measurement within
   0.15 dB.
4. The deliverable must meet the requested ceiling.
5. `echoInternalTruePeakDbfs` is **diagnostic only**. Agreement or disagreement
   with it is never a pass condition — when Echo's internal meter is fixed the
   two should agree, and that must remain a pass.

`truePeakValidation` carries an explicit `pass` verdict with three outcomes, and
only one is a pass: measured and inside the ceiling. Measured and over the
ceiling is a FAIL, and **not measurable is also a FAIL** — "we could not check"
must never read as "it was fine", and Echo's own metric is never substituted.

### Describing a shelf as a shelf

The presence correction is measured in 2–5 kHz but `VocalChain` offers only a
high shelf, which acts from 4 kHz upward. Every presence decision therefore
carries structured `topology` (`filterType`, `cornerHz`, `targetedRangeHz`,
`actualAffectedRangeHz`, `surgical: false`, and the mismatch) and a
`missingCapability` naming the absent bell and dynamic EQ. Echo does not claim a
surgical correction when a shelf is what ran.

## Tests

```
node mix/tests/engine.test.js
```

72 assertions covering routing, analysis wiring, decision causality, independent
processing, render correctness, safety limits, and agreement between the report
and the DSP that actually ran. The strongest of them rebuild the delivered mix
from nothing but the report and compare it sample for sample.

They prove the machinery. They **do not** prove anything sounds good — the
sources are generated signals. Commercial quality is established only by a
level-matched blind test on real music through `gauntlet/`, and no such evidence
exists.
