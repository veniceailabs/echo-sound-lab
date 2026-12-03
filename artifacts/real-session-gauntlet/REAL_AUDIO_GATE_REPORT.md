# Revenue MVP — Real-Audio Gate: completion report

**This is a diagnostic run, not a certification.** Three real songs went
through Echo end to end. Nothing was tuned to them, and nothing was changed
after seeing a measurement. The renders below are Echo's first opinion of real
music, unedited.

**No quality claim is made here.** Whether these sound good is not something
this report is allowed to answer.

---

## 1. Real sessions inspected

Source root `/Users/DRA/Music/SESSIONS` — 35 GB, 57 sessions, 48 `.logicx`,
1383 audio files over 1 MB. Sessions inspected in detail: **7**.

| session | verdict |
| --- | --- |
| `"Sunshine." prod. puh-GEEZ (with beat stems)` | **USED** — candidate 1 |
| `LateNite. feat. Kota Savia prod. Oliver Zhang` | **USED** — candidate 3 |
| `"dontHoldback." prod. Kenneth English` | **USED** — candidate 2 |
| `“OVERTIME.” (INTERLUDE) prod. CODE441` | **REJECTED — ambiguous.** Vocals are fragments (13–107 s) against 173 s and 192 s beats. Their timeline positions live in the `.logicx`, which Echo cannot read. Reported rather than guessed. |
| `"MasterPeace." prod. KeyZz Y` | **REJECTED — ambiguous.** Same fragment problem, plus one file reporting a 48 315-second duration (13.4 hours), which is a corrupt or mis-written header. |
| `“SaveMyself.” (SMS) feat. Amar Miller prod. Raspy` | **REJECTED** — only a 64 s vocal fragment against a 160 s beat. |
| `“GLDNSIDE.” w: WizzleDaWzRd prod. B.Young` | **REJECTED for this run** — vocals exist only pre-mixed ("Just my vocals premixed"), so it tests Echo against someone else's mix decisions, not raw material. |

### Source protection — verified, not asserted

Every file was SHA-256 checksummed at source, copied with `cp -p`, re-checksummed
at the destination, and the original's mtime re-read afterwards.

**28 files copied. 28 hash matches. 0 originals modified.** Per-file records in
each workspace's `source/CHECKSUMS.txt`. Nothing under `SESSIONS` was opened for
writing, renamed, moved, resampled, normalised or deleted, and no session audio
left this machine.

---

## 2. Usable vocal + beat pairs found

The enabler is a **common export length** — stems bounced from a shared origin,
which makes alignment a fact rather than an assumption.

| # | song | vocal | beat | rate | aligned by |
| --- | --- | --- | --- | --- | --- |
| 1 | **Sunshine** (clean rap) | 6 distinct stems → mono, 171.688 s | 6 distinct stems → stereo, 171.688 s | 44.1 k | identical full-length export |
| 2 | **dontHoldback** (difficult) | 7 distinct stems → mono, 154.500 s | stereo, 154.500 s | 44.1 k | identical full-length export |
| 3 | **LateNite** (melodic/R&B) | 7 distinct stems → mono, 133.000 s | stereo licensed beat, 128.005 s | 44.1 k | common zero origin |

**Duplicate detection mattered.** Logic exports the same part several times.
On Sunshine, `(verse).wav` / `(verse) - L_1.wav` and `(adlibs).wav` /
`(adlibs)_3.wav` had different hashes but near-identical levels. Null tests
(invert one, sum) left residuals only ~19 dB and ~10 dB below source — highly
correlated, i.e. the same performance twice. Summing both would have doubled
those parts. One of each pair was used. `Hook Regular Tone` vs `Hook High Tone`
nulled to only −6.4 dB below source, i.e. genuinely different, and both were
kept. No duplicate detection was needed on the other two songs — all stems
hashed distinct.

**Not fabricated:** no stem was invented, no missing part synthesised, no
synthetic fixture used anywhere in this run. On LateNite, Kota Savia's feature
vocals were **excluded** because they export at 127.875 s against DRA's 133.000 s
and the offset is not recoverable without the `.logicx`.

---

## 3. The autonomous render path — demonstrated, not inferred

It already existed. **No general graph was built.** Two sources, as instructed.

`mix/run.js` → `mixAndMaster()` in `mix/lib/session.js:119`:

```
loadSource(vocal) ─┐
loadSource(beat)  ─┤ separate buffers, never pre-summed
                   ↓
analyseVocal() / analyseBeat()        (mix/lib/analysis.js)
                   ↓
analyseRelationship()                 (mix/lib/relationship.js)
                   ↓
decideVocalChain() / decideBeatEq() / decideBalance()   (mix/lib/decisions.js)
                   ↓
applyVocalChain() → VocalChain (native)   applyEq() → ParametricEQ (native)
applyGain(balance.vocalGainDb)            applyGain(balance.beatGainDb)
                   ↓
sumToMixBus()                         ← the sum happens HERE, after separate DSP
                   ↓
MasteringEngine (native) + TruePeakLimiter, renderCompensated()
                   ↓
independent ffmpeg true-peak verification of the written file, at delivery bit depth
                   ↓
writeWav() + DECISIONS.json
```

Sample rate is validated, never resampled — there is no resampler, and a
mismatch is refused as an input requirement rather than silently degraded.

---

## 4. Measurements that actually fed decisions

All measured from the real audio. Nothing fabricated; unavailable things are
named as unavailable.

**Vocal:** integrated LUFS, LRA, true peak, sample peak, RMS, crest factor,
headroom, DC offset, clipping runs, 7-band spectral balance, region balance
(rumble / lowBody / mud / bodyMid / intelligibility / sibilance / air), 400 ms
block dynamics, macro dynamics, transient density, sibilance peak/mean ratio,
noise floor (with its own caveat).

**Beat:** the same, plus low-end dominance, mid density, presence energy,
stereo correlation, mono compatibility.

**Relationship:** 6-band spectral masking with per-band competition, relative
loudness, presence competition (2–5 kHz), low-mid overlap (200–500 Hz),
headroom at unity gain, duration relationship.

**Declared unavailable rather than invented:** pitch stability, plosives, room
tone, breath placement, tempo, key, instrument identity, arrangement sections,
timing alignment.

---

## 5. Decisions that actually caused DSP

Traced per song in the decision reports: measurement → decision → parameter →
DSP → rendered result. Worked example (Sunshine):

| measurement | decision | parameter | DSP | result |
| --- | --- | --- | --- | --- |
| sibilance peak ratio **+10.9 dB** vs 2–5 kHz (threshold −6) | de-ess | `deessRangeDb 8`, ratio 4, thr −28 | native `VocalChain` | applied |
| 400 ms block loudness spans **10.0 dB** (threshold 8) | compress | ratio **1.83**, thr **−13.31** | native `VocalChain` | applied |
| rumble at −21.2 dB | high-pass | **80 Hz** | native `VocalChain` | applied |
| vocal **−12.6 LU** vs beat, target +3 | raise vocal | `vocalGainDb` | `applyGain` | **+12 dB, clamped** |
| sum would peak **+8.73 dBFS** vs −3 bus ceiling | trim | −11.73 dB | `applyGain` | applied |

The compressor ratio and threshold are *computed from the measured spread*, not
picked from a table — 1.83:1 is not a preset.

**Declining is a real outcome, and it happened.** Across the three songs, 7
operations applied and 4–5 declined each time, with the evidence for declining
recorded: presence boost declined because the vocal already held 17.5 dB more
2–5 kHz than the beat; masking EQ declined because the worst band competed by
−4.9 dB against a +3 dB threshold; saturation declined because *no measurement
distinguishes a vocal that needs harmonic density from one that does not*.
**Beat EQ bands applied: 0 on all three songs.**

---

## 6. Real mixes rendered

| | Sunshine | dontHoldback | LateNite |
| --- | --- | --- | --- |
| Echo master | −14.06 LUFS, LRA 9.04 | −14.06 LUFS, LRA 8.55 | −14.03 LUFS, LRA 11.55 |
| true peak (independent, 24-bit) | **−1.00 dBTP PASS** | **−1.00 dBTP PASS** | **−1.00 dBTP PASS** |
| clipping runs in master | 0 | 0 | 0 |
| non-finite inputs | 0 | 0 | 0 |
| technical defects (gauntlet) | **none** | **none** | **none** |
| crest change vs raw | −4.28 dB | +3.75 dB | +0.44 dB |
| human reference available | yes (rough #2) | **yes (Final Mix)** | no |

Render time ≈ 83 s for a 172 s song, single-threaded.

Against the human references, Echo lands in a plausible neighbourhood: on
Sunshine, Echo crest **16.31 dB** vs human **15.61 dB**; the gauntlet
level-matched all three to a common LUFS before any comparison.

---

## 7. Technical defects found

**In Echo's output: none.** The independent meter found no defect in any master.

**In the source material — SOURCE QUALITY LIMITATION, correctly detected:**

* Sunshine's summed beat peaks at **+3.99 dBFS** with **439 clipping runs**
  (longest 152 samples). Raw stems without the producer's fader settings exceed
  full scale. Float32 carried it without clipping, and Echo measured and
  reported it rather than silently clipping.
* dontHoldback's beat is a mastered type beat at **−0.00 dBFS, 44 clipping runs**
  — already limited before Echo saw it.
* Six 24-bit stems produced `Invalid PCM packet` on the final partial sample —
  a trailing odd byte in the Logic-written WAV. Cosmetic; no audible effect.

---

## 8. Operations Echo could not perform

| gap | classification |
| --- | --- |
| **Vocal gain clamped at +12 dB on all three songs** (details below) | **DECISION FAILURE** |
| No beat EQ ever applied — masking threshold never met on real material | **DECISION FAILURE (suspected)** |
| Cannot read `.logicx`, so fragment sessions are unusable | **SOURCE / TOOLING LIMITATION** |
| No resampler — mixed-rate sessions refused | **DSP CAPABILITY GAP** (deliberate) |
| No pitch, plosive, room, breath, tempo, key, section detection | **ANALYSIS GAP** (declared) |
| No stereo processing of any kind at this milestone | **DSP CAPABILITY GAP** |
| No de-reverb — wet printed vocals cannot be dried | **DSP CAPABILITY GAP** |

### The dominant finding: the +12 dB clamp is hit every time

`LIMITS.vocalGainDbMax = 12.0` (`mix/lib/decisions.js:37`). Its stated intent:
*"A first mix should not need more than 12 dB of relative movement; if it does,
the supplied files are mismatched and a human should see that."*

| song | vocal vs beat | needed for +3 LU lead | applied | **short by** |
| --- | --- | --- | --- | --- |
| Sunshine | −12.6 LU | +15.6 dB | +12 (clamped) | **3.6 dB** |
| LateNite | −9.2 LU | +12.2 dB | +12 (clamped) | **0.2 dB** |
| dontHoldback | **−20.2 LU** | **+23.2 dB** | +12 (clamped) | **11.2 dB** |

**3 of 3 songs hit the clamp.** The limit was calibrated for material that is
already roughly balanced; raw multitrack stems are not. On dontHoldback the
vocal is delivered **more than 11 dB below Echo's own stated target** — and the
mix still shipped with `technical defects: none`, because a clamped balance is
not currently treated as a validation failure.

The clamp itself may well be right — a human *should* see a 23 dB mismatch. What
is wrong is that the consequence is recorded only as `(clamped)` inside the
decision log, and is not elevated to the technical validation the operator
actually reads.

**I have not changed this constant, or anything else.** If the vocals sound
buried, this table is the reason, and the fix is a decision about what Echo
should do when sources are this mismatched — which is yours to make after
listening.

---

## 9. Files generated for blind listening

Per song, in `artifacts/real-session-gauntlet/workspace/<song>/`:

* `input/vocal_f32.wav`, `input/beat_f32.wav` — untouched summed sources
* `render/<song>_ECHO_master.wav` — production output, **never altered for scoring**
* `render/<song>_ECHO_mix.wav` — pre-master
* `render/<song>_RAW_sum.wav` — unity sum, no processing
* `render/<song>_HUMAN_reference*.wav` — where one legitimately exists
* `render/<song>_DECISIONS.json` — full decision report
* `gauntlet/<id>_A.wav`, `_B.wav`, `_C.wav` — **neutrally labelled, level-matched**
* `gauntlet/<id>_SCORESHEET.json`, `_KEY.json` (sealed), `_RESULT.json`

Level matching is verified (`verified +0.00 LU` on every file), so nothing wins
by being louder.

| song | test id | blind files |
| --- | --- | --- |
| Sunshine | `sunshine-real-01` | A / B / C (raw, echo, human) |
| dontHoldback | `dontholdback-real-03` | A / B / C (raw, echo, human) |
| LateNite | `latenite-real-02` | A / B (raw, echo) |

To reveal: `node gauntlet/run.js unblind --id <testId> --out <that gauntlet dir>`.

---

## 10. Anything preventing honest human A/B testing

Nothing blocks it. Four caveats a listener should know:

1. **The vocal comps are mine, not the artist's.** Which stems constitute "the
   vocal" was decided by duplicate analysis, not by the arrangement. On
   Sunshine the doubles, high-tone and adlib layers are summed flat with the
   lead; a human would have balanced them against each other first.
2. **Sunshine's human reference is a different edit** — 169 s against the
   stems' 171.7 s, so it is the same song but not sample-aligned. Judge it as a
   reference for tone and balance, not as a null comparison. dontHoldback's
   reference is a `Final Mix` and is the stronger comparison.
3. **LateNite has no human reference** — A/B only.
4. **Raw sums exceed full scale** (Sunshine +4.18 dBFS) and are level-matched
   down for the test, so the RAW entry is quieter and duller by construction —
   that is what "unprocessed" sounds like here, not a defect in the comparison.

---

## The commercial question

**Not answered here, deliberately.** *"Could Ramone reasonably deliver this to a
paying Fiverr customer?"* is a listening question, and the renders exist so you
can answer it.

What can be said without listening: the masters are technically clean —
on-target loudness, verified true peak, no clipping, no detected defects, and
every decision traceable to a measurement. And on one of three songs the vocal
is knowingly delivered 11 dB below Echo's own target, which is the first thing
to listen for.

**Stopping here.** No recorder work, no Track B, no tuning to these songs.
