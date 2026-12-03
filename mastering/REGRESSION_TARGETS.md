# Mastering architecture regression targets

Fixtures that the mastering chain does **not** yet handle well, recorded so the
next architecture pass has a concrete bar rather than a vibe.

Each entry states what happens today, why, and what "solved" would mean. None of
them is a reason to weaken the true-peak limiter, which is component certified
and whose job is compliance, not loudness.

---

## MAT-001 — loudness stalls at −16.98 LUFS against a −14 target

**Fixture** `beta_final_smoke_instrumental.wav` (44.1 kHz, stereo, 12 s)
**Requested** −14 LUFS integrated, −0.3 dB ceiling
**Delivered** −16.98 LUFS, ceiling-limited at −0.29 dBTP
**Shortfall** 2.98 LU

### What is actually happening

Measured, the gain-to-loudness curve saturates completely:

| makeup gain into the limiter | delivered RMS |
| --- | --- |
| 0 dB | −22.21 dB |
| +3 dB | −19.99 dB |
| +6 dB | −19.25 dB |
| +9 dB | −19.23 dB |
| +12 dB | −19.23 dB |
| +18 dB | −19.23 dB |

Above about +6 dB of drive, **more input gain produces no more output
loudness at all**. This is not a limiter defect. Once the peaks are pinned at
the ceiling, a limiter that applies smooth gain preserves the waveform's shape,
so its crest factor — and therefore its loudness — cannot rise further. Getting
louder past that point requires *reducing crest factor*, which is the job of
compression, saturation, clipping and multiband dynamics, upstream.

The source itself measures −0.64 dBTP with an RMS of −22.21 dB: a crest factor
of roughly 21 dB. That is what has to come down.

### Why the old chain "passed"

Before `705fca71` the limiter detected sample peak only and shipped this
material up to 2.5 dB above the true-peak ceiling. The loudness it appeared to
deliver was ceiling violation, not headroom that existed.

### What solved looks like

Not "hit −14 somehow". Solved means:

1. reach the requested target when it is reasonably achievable,
2. hold the true-peak contract throughout, measured independently on the
   delivered file,
3. attribute every decibel of crest-factor reduction to a named stage with its
   own measurement,
4. quantify the cost — transient preservation, distortion products, spectral
   change, stereo correlation — and
5. if −14 is only reachable through unacceptable damage, **report the trade-off
   rather than fabricate success**.

### Not allowed as a fix

Raising the ceiling; widening report tolerance; blanket attenuation; clipping
samples; loosening the limiter's detection or gain law; declaring the target met
on Echo's internal meter.
