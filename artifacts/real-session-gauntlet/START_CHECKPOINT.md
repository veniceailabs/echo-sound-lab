# Real Session Gauntlet — START CHECKPOINT

> ## STATUS: CONTEMPORANEOUS PRE-WORK CHECKPOINT
> Written **before** ESL has touched any real session. Nothing has been copied,
> converted, rendered, or written at the time of writing. This is an inventory
> and a set of rules.

| | |
| --- | --- |
| Source root | `/Users/DRA/Music/SESSIONS` |
| Total size | **35 GB** |
| Top-level sessions | **57** |
| Logic projects | **48 `.logicx`** |
| Audio files > 1 MB | **1383** |
| Authorisation | Explicit, from the project owner, for **read-only** use |

## Correction to an earlier finding

An earlier inventory in this session reported that "the local Logic sessions
contain no local audio — 2.0 MB, zero audio files over 100 KB". **That was
wrong, and it was wrong because it looked at the wrong directory.**

`~/Music/SESSIONS.nosync` is an iCloud-evicted stub: real directory structure,
no file contents. `~/Music/SESSIONS` — the path the owner supplied — is the
actual library, and it is fully present locally. Every conclusion drawn from
the earlier reading (that the gauntlet would have to be assembled from loose
files scattered across `~/Desktop` and `~/Documents`) is withdrawn.

The lesson worth keeping: an evicted cloud directory reports as present and
empty, which is indistinguishable from "empty" unless you check for it.

## The rules, as given

These are the owner's words and they govern everything in this lane:

1. **Never modify the original sessions or original audio files.**
2. Treat originals as **read-only source material**.
3. **Create dedicated test copies/workspaces** before ESL changes anything.
4. Do **not** upload, publish, transmit, or expose session audio externally.
5. Do **not** delete, rename, move, consolidate, or rewrite the originals.
6. Record source paths **privately in the local artifact** where needed for
   reproducibility.
7. **Do not assume every project is suitable; inspect first.**

### How each rule is enforced, concretely

| rule | enforcement |
| --- | --- |
| read-only originals | Nothing in this lane opens a file under `SESSIONS` for writing. Work happens on copies in a workspace outside it. |
| dedicated workspace | `artifacts/real-session-gauntlet/workspace/` — created on first use, and the **only** directory this lane writes to. |
| no external exposure | No upload, no network call, no external service. The independent meter is local ffmpeg. Filenames stay local; this artifact is not published. |
| no destructive ops | No `rm`, `mv`, or rename ever targets a path under `SESSIONS`. |
| inspect first | Suitability is assessed per session before use, and unsuitable ones are recorded as unsuitable rather than forced. |

A copy-then-verify step precedes any processing: the copy's checksum must match
the original's, and the original's mtime must be unchanged afterwards. That is
what makes "read-only" a checked fact instead of an intention.

## Inventory: sessions with a usable beat + vocal split

Revenue MVP #1 takes **two separate WAVs** — a vocal and a beat — and does not
do source separation. So the question that decides suitability is whether a
session actually contains an isolated instrumental *and* isolated vocals.

Counts are of files over 1 MB whose names match beat/instrumental and
vocal/verse/hook/adlib patterns respectively. "ref" counts rough/mix/master
files, which matter because they give the gauntlet something the owner already
accepted as a finished result to compare against.

| beat | vox | ref | session |
| --- | --- | --- | --- |
| 71 | 23 | 3 | `"Sunshine." prod. puh-GEEZ (with beat stems)` |
| 65 | 125 | 230 | `C.O.D.E (EP)` |
| 7 | 14 | 56 | `“getmedown…” prod. Oliver Zhang` |
| 6 | 105 | 146 | `"Flashback." feat. Skoob. & Taylin Archini (prod. nk music)` |
| 4 | 39 | 5 | `“GLDNSIDE.” w: WizzleDaWzRd prod. B.Young` |
| 4 | 3 | 0 | `SPITEFUL. prod. River Beats {135bpm}` |
| 3 | 46 | 7 | `"dontHoldback." prod. Kenneth English` |
| 3 | 38 | 1 | `“SaveMyself.” (SMS) feat. Amar Miller prod. Raspy` |
| 3 | 28 | 44 | `"MasterPeace." prod. KeyZz Y` |
| 2 | 18 | 2 | `"Apple Notes." prod. Jazzy Lion Man` |
| 1 | 18 | 2 | `“Stories About My Brother.” w: Dom Cruz` |
| 1 | 14 | 2 | `Exercise #1` |
| 1 | 8 | 1 | `🪼 “In My Lane.” 🪼` |

### First candidate, inspected

`"Sunshine." prod. puh-GEEZ (with beat stems)` — 3.3 GB, 1 `.logicx`, 74 audio
files over 1 MB. Structure: `Audio Files/`, `Full Length Stems/`, `Bounces/`,
`Freeze Files/`, and a separate `(Beat Stems)` folder.

It has exactly the shape MVP #1 needs:

* **A beat as one file** — `sunshine beat prod. puh-GEEZ.wav`, with a 24-bit
  sibling `-24b.wav`.
* **Isolated vocals**, multi-take — `"itsjustdra" (verse)#01/#05`,
  `(Hook)#01/#03/#05`, `(Hook) - Double`, `(Hook) - High Tone`, `(adlibs)#01`.
* **Beat stems**, if per-element work is ever wanted — drum loops, kit, and a
  Grover Washington Jr. sample source.
* **Reference results the owner already accepted** — `"Sunshine." (rough)`,
  `(rough #2)`, and `(rough #2) ... (mastered rough)`.

There are also `Sunshine-Ready-to-Ship` (2.5 GB) and `Sunshine_FINAL_DELIVERY`
(533 MB) as separate sessions, which means a delivered master exists to compare
against for this song specifically.

**Not yet verified** for this or any session: sample rate, bit depth, channel
count, length agreement between vocal and beat, whether takes are time-aligned
to the beat, and whether any file is a Logic-internal format rather than plain
WAV. Those are inspection steps, and they have not been run — listing a
candidate is not the same as certifying it usable.

## Deliberately not assumed

* **That the `.logicx` projects can be read.** ESL cannot parse Logic projects
  and there is no plan here to reverse-engineer the format. The gauntlet uses
  the **audio files**, not the sessions' arrangement data. A session's mix
  decisions live in the `.logicx` and are not available.
* **That a rough or master in a folder corresponds to the stems beside it.** A
  bounce may predate the takes next to it. Any pairing used as a reference must
  be confirmed by listening or by length/content match, not by folder adjacency.
* **That vocals are dry.** Names like `_bip` and the presence of `Freeze Files`
  suggest processed and printed material. Feeding an already-processed vocal to
  a mixing engine tests something different from feeding a raw one, and which
  it is must be established per file.
* **That plugin-dependent material is reproducible.** The owner's Antares
  plugins are unlicensed and must not be opened. Any session whose audio
  depends on them can only be used as printed audio.

## What this lane will produce

A workspace under `artifacts/real-session-gauntlet/workspace/`, populated by
copying — never moving — from the paths recorded above, and a result set
measured by the existing independent harness (`gauntlet/lib/measure.js`, local
ffmpeg). The gauntlet measures; it does not judge quality. That contract is
unchanged and is not weakened for real material.
