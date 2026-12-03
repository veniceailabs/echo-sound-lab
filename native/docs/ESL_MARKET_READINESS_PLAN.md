# Echo Sound Lab Market Readiness Plan

Owner: Andra / itsjustdra

System: Echo Sound Lab core backend

Status: Pre-market, release blocked

This document is intentionally conservative. It is not a launch claim. It defines the gates that must pass before Echo Sound Lab can be described as market ready.

## Current Evidence Snapshot

- The release readiness API reports `market_ready = false` and `release_stage = pre_market`.
- The current release gate set contains unresolved P0 blockers.
- The latest dontHoldback proof render still shows vocal placement below the target pocket and does not prove launch readiness.
- The session ledger contains one approved session and one pending session, which is not enough to support production learning.

## Release Promise

Echo Sound Lab may be sold only as:

- A technically safe stereo mastering tool.
- A constrained multitrack mixing tool for organized sessions.
- A reference-assisted workflow with honest A/B comparison.
- A human-review-backed service when confidence is low.

It must not be marketed as:

- Grammy-level by default.
- Fully autonomous.
- A replacement for an experienced engineer.
- Ready for unlimited genres or arbitrary DAW import.

## Weakness Register

### W-01: Sonic quality is not yet proven

Problem: The proof renders do not consistently outperform a human reference.

Why it matters: A technically valid WAV that sounds worse than the raw baseline is a product failure.

Fix: Rebuild the mix path around role-aware stems, phrase-aware vocal riding, section-aware automation, and blind listening validation.

Proof gate: At least 80% of qualified blind listeners prefer ESL over the baseline on launch benchmark songs.

### W-02: Lead and supporting vocals are not independently controlled

Problem: Lead, ad-lib, hook, intro, outro, and printed effect material can collapse into shared routing.

Why it matters: This creates doubled, robotic, missing, or buried vocals.

Fix: Give each vocal role its own gain, pan, EQ, dynamics, send, and automation state.

Proof gate: Every rendered vocal event is traceable to a source region and role with no unintended duplicates.

### W-03: Vocal riding is too global

Problem: A single RMS or loudness target cannot hold a rap vocal in the pocket across a full song.

Why it matters: Quiet words disappear and loud phrases jump unpredictably.

Fix: Implement phrase-aware riding with attack, release, look-ahead, maximum movement, and section targets.

Proof gate: Lead vocal level stays in the approved pocket without pumping or flattening.

### W-04: Ambience is not a verified send system

Problem: Depth is still too dependent on simple inserts and fixed delays.

Why it matters: Vocals can sound dry, pasted on, widened, or phasey.

Fix: Build tempo-aware reverb and delay sends with ducking, filtering, and mono compatibility checks.

Proof gate: Blind listeners hear depth without lyric masking, and mono fold-down remains clean.

### W-05: Exposed DSP controls are not fully contract-proven

Problem: Some named controls can exist before their audible effect is verified.

Why it matters: The UI and the learning system can drift away from the real signal path.

Fix: Create a typed DSP contract with measured signal deltas and bypass tests.

Proof gate: Every public control changes the intended property and bypass is bit-identical within format limits.

### W-06: Mastering is still being asked to rescue mix defects

Problem: Mastering can be reached before arrangement, balance, and vocal pocket are settled.

Why it matters: Mastering cannot reliably fix a broken mix.

Fix: Require a premaster approval checkpoint before the mastering stage runs.

Proof gate: Every job stores an approved premaster with defined headroom.

### W-07: Reference matching is too metric-driven

Problem: High similarity scores can coexist with poor human ratings.

Why it matters: The system can approve a bad result.

Fix: Expand reference analysis to section structure, width by band, transient behavior, depth cues, and vocal forwardness.

Proof gate: Automated scores correlate with human preference on a held-out benchmark set.

### W-08: MixVault learning can absorb weak examples

Problem: The learning store needs stricter quarantine and promotion rules.

Why it matters: Bad examples can contaminate future recommendations.

Fix: Separate candidate, quarantined, approved, and production learning tiers.

Proof gate: Only approved examples enter production learning and every item is reversible.

### W-09: Session ingestion and alignment are still fragile

Problem: The system must preserve the intended arrangement exactly.

Why it matters: Missing or shifted stems change the song.

Fix: Require a versioned session manifest with role, source path, timestamp, trim, gain, pan, and effect-print status.

Proof gate: Deterministic repeated renders reproduce the approved arrangement sample-accurately.

### W-10: Backend test coverage is still too shallow

Problem: The core needs stronger Python and golden-audio coverage.

Why it matters: DSP and timing regressions can slip through.

Fix: Add unit, integration, golden-audio, property, API, and concurrency tests.

Proof gate: CI blocks merges on clipping, NaN/Inf, timing drift, and benchmark regressions.

### W-11: Frontend breadth exceeds verified depth

Problem: Too many surfaces can look complete before they are fully wired.

Why it matters: Users may trust controls that do not change the export.

Fix: Label or hide analysis-only actions and keep one obvious workflow path.

Proof gate: Every visible production action has an end-to-end test or is clearly marked analysis-only.

### W-12: Preview and export can diverge

Problem: Web audio and offline rendering are separate systems.

Why it matters: The approved preview may not match the exported file.

Fix: Define one authoritative render graph and test parity.

Proof gate: Preview/export differences remain below defined gain, timing, EQ, and dynamics tolerances.

### W-13: Production infrastructure is not fully proven

Problem: Readiness claims must match the real deployment surface.

Why it matters: Users may hit an unavailable or unsafe production path.

Fix: Maintain a current deployment manifest and automated smoke test.

Proof gate: Signup, upload, payment authorization, render, revision, export, deletion, and refund handling all pass in production.

### W-14: Security and privacy require production verification

Problem: Path validation, tenant isolation, and deletion behavior need hard proof.

Why it matters: Private music must not leak across users.

Fix: Enforce upload validation, signed access, RBAC, deletion SLAs, and audit logs.

Proof gate: Independent security review and automated tenant-isolation tests pass with no critical or high findings.

### W-15: Legal, rights, and consent rules are not yet enforced enough

Problem: Reference ingestion and learning need explicit consent boundaries.

Why it matters: The product must not retain or learn from audio without permission.

Fix: Make consent, retention, deletion, and complaint handling technically enforced.

Proof gate: Policies match actual behavior and are tested in code.

### W-16: Commercial workflow and support are unproven

Problem: Billing, revisions, packaging, and fulfillment are not yet proven as a full customer journey.

Why it matters: A customer may pay and still not receive a usable result.

Fix: Define turnaround, revision limits, support SLA, refund policy, and recovery flow.

Proof gate: Ten consecutive external beta orders complete without manual repair or lost audio.

## Launch Scope

### In scope for first market release

1. Stereo mastering from WAV, AIFF, and FLAC.
2. Organized multitrack mixing for constrained roles.
3. Hip-hop and R&B as the validated launch genres.
4. Reference-assisted analysis without copying a proprietary chain.
5. Level-matched A/B proof, revision controls, WAV/MP3 delivery, and an engineering report.
6. Human review fallback when confidence is low.

### Explicitly out of scope

1. Arbitrary DAW project import.
2. Automatic comping, pitch correction, or timing repair without approval.
3. Full replacement for Logic, Pro Tools, or a human engineer.
4. Guaranteed Grammy-level results.
5. Training on customer audio without opt-in.
6. Unlimited genres before genre-specific validation exists.

## Phased Execution Roadmap

### Phase 0: Truth reset

Goal: Stop overclaiming and establish one source of truth.

Actions:

- Mark ESL internally as pre-market.
- Audit all documentation and UI claims.
- Remove or qualify unsupported marketing language.
- Keep the release dashboard aligned with the verified gates.

Exit gate:

- No public or internal readiness claim contradicts the gate dashboard.

### Phase 1: Deterministic source and session integrity

Goal: Render the correct song before changing its sound.

Actions:

- Keep the session manifest schema versioned.
- Require role, source path, timestamp, trim, gain, pan, and effect-print status.
- Detect duplicates and overlapping correlation.
- Preserve BWF timestamps where available.
- Add preflight warnings for missing roles.

Exit gate:

- The dontHoldback arrangement and benchmark sessions reproduce without missing, doubled, shifted, or substituted audio.

### Phase 2: Rebuild the vocal engine

Goal: Produce a stable, intelligible, dimensional lead vocal.

Actions:

- Separate cleanup, tone, dynamics, routing, effects, automation, and output trim.
- Add plosive, sibilance, harshness, room/noise, clipping, and proximity diagnostics.
- Implement serial compression with telemetry.
- Add phrase-aware vocal riding with constrained movement.
- Add de-essing and dynamic EQ from detected problems.
- Add parallel density and saturation with level-matched bypass.
- Build tempo-aware reverb and delay sends with ducking.
- Keep doubles and widening out of the dry lead path.

Exit gate:

- Vocal benchmark passes intelligibility, naturalness, depth, phase, and level-consistency tests.

### Phase 3: Rebuild mix-bus intelligence

Goal: Make the instrumental and vocal behave as one record.

Actions:

- Detect kick, bass, percussion, melodic, and vocal masking relationships.
- Implement frequency-selective ducking instead of blunt full-band reduction.
- Add section segmentation and section-specific targets.
- Preserve kick and bass envelopes.
- Add bus compression only after balance approval.

Exit gate:

- No clipping, pumping, low-end collapse, vocal masking, or phase instability across the benchmark matrix.

### Phase 4: Rebuild mastering as a separate approval stage

Goal: Improve translation and finish without rescuing mix defects.

Actions:

- Require an approved premaster checkpoint.
- Add tonal correction, dynamic EQ, saturation, bus compression, clipping, and limiting as auditable stages.
- Measure LUFS-I, short-term LUFS, LRA, sample peak, true peak, crest factor, correlation, and band-limited width.
- Add codec preview for MP3 and AAC artifacts.

Exit gate:

- Masters translate across devices and win blind preference tests.

### Phase 5: Reference intelligence and confidence

Goal: Turn references into useful constraints instead of cosmetic similarity.

Actions:

- Align comparable sections before analysis.
- Extract tonal tilt, band dynamics, transient density, low-end envelope, stereo width by band, vocal forwardness, and depth cues.
- Report confidence and uncertainty.
- Refuse automatic application when source/reference compatibility is low.

Exit gate:

- High ESL scores reliably predict human preference on held-out songs.

### Phase 6: MixVault learning safety

Goal: Learn only from approved, explainable outcomes.

Actions:

- Separate candidate, quarantined, approved, and production learning tiers.
- Store source context, processor graph, parameter deltas, metrics, feedback, consent, and engine version.
- Add rollback and index rebuild.

Exit gate:

- Every production recommendation can identify its supporting examples and can be rolled back.

### Phase 7: One real frontend workflow

Goal: Make the product understandable and make every visible action real.

Actions:

- Keep the path as intake, preflight, analyze, mix, review, revise, master, approve, export.
- Hide unfinished panels and simulated actions.
- Show stem roles and timeline before processing.
- Show what ESL changed and why.

Exit gate:

- New beta users complete the workflow without developer help.

### Phase 8: Backend production hardening

Goal: Make renders secure, repeatable, recoverable, and scalable.

Actions:

- Deploy authoritative backend and worker environments.
- Use object storage with signed access and lifecycle deletion.
- Add durable jobs, idempotency, retries, cancellation, timeouts, and dead-letter handling.
- Pin DSP models and dependencies by version.

Exit gate:

- Load, interruption, retry, and disaster-recovery tests pass without duplicate charges or lost jobs.

### Phase 9: Security, privacy, legal, and billing

Goal: Protect customers and the business.

Actions:

- Complete authentication and role-based authorization.
- Test tenant isolation on every session, file, report, and export endpoint.
- Validate uploads and block unsafe paths.
- Implement consent, retention, export, and deletion controls.
- Verify billing, refunds, disputes, and idempotency.

Exit gate:

- Security review passes and policies match behavior.

### Phase 10: Closed beta and market validation

Goal: Prove customer value before public launch.

Actions:

- Recruit 10-20 hip-hop/R&B artists with authentic sessions.
- Capture raw, ESL, human reference, revisions, turnaround, and preference ratings.
- Track completion, failure, refund intent, revision count, and recommendation intent.

Exit gate:

- At least 30 completed songs, no critical data incidents, at least 80% successful delivery, median satisfaction at least 8/10.

### Phase 11: Controlled commercial launch

Goal: Sell only what has been proven.

Actions:

- Launch with limited genres, file types, duration, track count, and daily capacity.
- Offer transparent turnaround and revision limits.
- Keep owner review available.
- Publish authentic before/after examples with permission.

Exit gate:

- Four consecutive weeks meet quality, reliability, support, security, and unit-economics targets.

## Immediate 30-Day Priority Order

1. Freeze feature expansion and remove unsupported readiness claims.
2. Build the weakness and readiness dashboard from this document.
3. Add backend Python tests and a small licensed golden-audio fixture set.
4. Create the deterministic session manifest and intake preflight.
5. Reproduce dontHoldback with exact arrangement integrity before processing.
6. Split lead, doubles, ad-libs, effects, and printed stems into independent buses.
7. Implement phrase-aware vocal riding and proper effect sends.
8. Enforce premaster approval before mastering.
9. Add blind, level-matched listening capture.
10. Quarantine MixVault learning until explicit approval and lineage exist.

## Definition of Market Ready

ESL is market ready only when all of the following are true:

- It preserves every intended performance and arrangement decision.
- It makes the majority of validated songs sound clearly better, not merely louder.
- Its vocal results are stable, intelligible, dimensional, and artifact-free.
- Preview and export agree.
- Automated confidence correlates with human preference.
- Bad results do not enter production learning.
- Customers can upload, pay, process, revise, approve, download, and delete safely.
- Jobs survive retries, worker failures, and browser closure.
- Marketing language is supported by reproducible evidence.

Until those conditions are proven, ESL should be presented as an active private beta with human review, not as a finished autonomous studio.
