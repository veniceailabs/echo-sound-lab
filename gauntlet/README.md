# Revenue Quality Gauntlet

The objective evaluation system for Revenue MVP #1. It exists to answer one
question honestly: **would somebody who sent us $100 feel the delivered record
was worth their money?**

## What it does and does not do

It **measures** and it **prepares a fair blind test**. It never decides that a
mix is good. There is deliberately no function anywhere in `lib/` that combines
numbers into a quality score — "LUFS in range + spectral slope in range = good
mix" is exactly the category error that produced the fabricated fingerprint
extractor. Objective measurement finds *defects* and *changes*; blind human
preference establishes *quality*.

## Independence

The harness does not use Echo's meters or Echo's DSP. Loudness, loudness range
and true peak come from **ffmpeg's ebur128** — an independent BS.1770
implementation — and everything else is computed from a self-contained FFT in
`lib/measure.js`. If Echo's metering were wrong, grading Echo with Echo's own
meter would hide it.

## Level matching

Louder is reliably preferred in listening tests, and mastering raises loudness
by design, so an unmatched comparison measures loudness rather than quality.
Every comparison copy is matched to the **quietest** render in the set, so
matching only ever attenuates and cannot push a loud master into clipping. Two
renders are kept strictly separate:

* **PRODUCTION** — what the customer receives. Never modified by the harness.
* **COMPARISON** — level-matched copies, used only for evaluation.

The applied gain and the *verified* post-match loudness are both recorded, so a
reader can confirm the matching actually landed.

## Blinding

Labels A–E are assigned with `crypto.randomInt`. The score sheet and the
label-to-role key are written to separate files, and the audio the evaluator is
pointed at is copied to neutrally named files (`<id>_A.wav`), because a file
called `ECHO_LEVEL_MATCHED.wav` is not blind. Every sheet carries eleven scoring
dimensions plus the mandatory question that actually decides whether this is a
business: **would you pay for this as a finished record?**

## Usage

```
node gauntlet/run.js status
node gauntlet/run.js evaluate --id G01 --category "modern rap" \
     --source raw.wav --echo mastered.wav [--reference human_mix.wav]
node gauntlet/run.js unblind --id G01
```

`unblind` refuses to reveal roles for a sheet nobody has scored.

## Fixtures

`fixtures.json` holds the ten commercial slots. **Synthetic signals exercise the
harness mechanics; they do not count toward the commercial gauntlet.** A slot
backed by generated audio stays `SYNTHETIC_ONLY`, and a slot cannot move to
`READY` without recorded provenance. See the rights policy in the manifest.

## Tests

```
node gauntlet/tests/harness.test.js
```

These prove the *apparatus* is trustworthy. They prove nothing about whether
Echo makes good mix decisions — the signals are generated, and a generated
signal has no opinion about music.
