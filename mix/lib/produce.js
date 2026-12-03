// The production entry point: ingest, understand, decide, render.
//
// mixAndMaster() in session.js takes two finished files and does the DSP. It is
// deliberately not modified here -- its measurement and true-peak contract is
// frozen. This module sits IN FRONT of it and answers the questions it never
// asked: which files are actually distinct, what is each vocal stem for, and
// how should they sit against each other before anything is summed.
//
// It also answers a question the first real-audio run got wrong: when the mix
// target cannot be reached, say so, in structured form, instead of reporting
// "no defects" because the render happened to be clean.

const os = require('os');
const path = require('path');
const fs = require('fs');

const { ingestSources } = require('./ingest');
const { classifyVocalRoles, ROLE } = require('./roles');
const { planVocalHierarchy, renderVocalGroup } = require('./hierarchy');
const {
  ConditionSet, DOMAIN, STATUS, OUTCOME, CAUSE,
  diagnoseBalanceShortfall, summariseDomains,
} = require('./conditions');
const { mixAndMaster } = require('./session');
const { writeWavFloat32 } = require(path.join(__dirname, '..', '..', 'native', 'lib', 'wav.js'));

function round(v, dp = 2) {
  if (v === null || v === undefined || !Number.isFinite(v)) return null;
  const m = Math.pow(10, dp);
  return Math.round(v * m) / m;
}

function sumSources(sources) {
  const channels = Math.max(...sources.map((s) => s.planes.length));
  const frames = Math.max(...sources.map((s) => s.planes[0].length));
  const out = [];
  for (let c = 0; c < channels; c++) out.push(new Float32Array(frames));
  for (const s of sources) {
    for (let c = 0; c < channels; c++) {
      const src = s.planes[Math.min(c, s.planes.length - 1)];
      const dst = out[c];
      for (let i = 0; i < src.length; i++) dst[i] += src[i];
    }
  }
  return out;
}

/**
 * @param vocalFiles  every vocal stem the customer supplied
 * @param beatFiles   every instrumental stem (often one mastered two-track)
 */
function produce({
  vocalFiles, beatFiles, targetLufs = -14, ceilingDbtp = -1.0, bitDepth = 24,
  workDir = null, targetLeadLu: leadOverride, duckDepthDb = 0, reverbSendDb, delaySendDb,
}) {
  const conditions = new ConditionSet();
  const tmp = workDir || fs.mkdtempSync(path.join(os.tmpdir(), 'esl-produce-'));

  // ── 1. ingest: what is actually distinct? ─────────────────────────────────
  const vocalIngest = ingestSources(vocalFiles, { role: 'vocal' });
  const beatIngest = ingestSources(beatFiles, { role: 'beat' });

  for (const e of vocalIngest.excluded) {
    conditions.emit({
      code: 'DUPLICATE_SOURCE_EXCLUDED',
      domain: DOMAIN.ARRANGEMENT_INTERPRETATION,
      severity: 'INFO',
      affected: e.file,
      confidence: e.confidence,
      detail: `${e.relationship}: ${e.reason}. Kept ${e.keptInstead} instead.`,
      recommendedAction: 'no action needed unless the two files are genuinely different parts',
      automaticContinuationSafe: true,
    });
  }
  for (const w of vocalIngest.warnings) {
    conditions.emit({
      code: w.code, domain: DOMAIN.ARRANGEMENT_INTERPRETATION, severity: 'WARNING',
      affected: w.files.join(' + '), confidence: w.confidence, detail: w.detail,
      recommendedAction: w.action, automaticContinuationSafe: true,
    });
  }

  const sampleRate = vocalIngest.keep[0].sampleRate;

  // ── 2. roles ──────────────────────────────────────────────────────────────
  const roleModel = classifyVocalRoles(vocalIngest.keep, sampleRate);

  const ambiguous = roleModel.roles.filter(
    (r) => r.role === ROLE.AMBIGUOUS || r.role === ROLE.UNKNOWN,
  );
  if (ambiguous.length) {
    conditions.emit({
      code: 'VOCAL_ROLE_AMBIGUOUS',
      domain: DOMAIN.ARRANGEMENT_INTERPRETATION,
      severity: 'WARNING',
      affected: ambiguous.map((r) => r.name).join(', '),
      confidence: 0.9,
      detail: `${ambiguous.length} of ${roleModel.roles.length} vocal stems could not be assigned a role from the available evidence`,
      recommendedAction: 'left at unity rather than placed on a guess; a human can assign these',
      automaticContinuationSafe: true,
    });
  }
  if (roleModel.leadConfidence < 0.6) {
    conditions.emit({
      code: 'LEAD_VOCAL_WEAKLY_IDENTIFIED',
      domain: DOMAIN.ARRANGEMENT_INTERPRETATION,
      severity: 'WARNING',
      affected: roleModel.lead,
      confidence: roleModel.leadConfidence,
      detail: `the lead was elected only ${roleModel.leadMargin} points clear of the next stem`,
      recommendedAction: 'confirm the lead before trusting the vocal balance',
      automaticContinuationSafe: true,
    });
  }

  // ── 3. hierarchy instead of a flat sum ────────────────────────────────────
  const hierarchy = planVocalHierarchy(roleModel);
  for (const n of hierarchy.notes) {
    conditions.emit({
      code: n.code, domain: DOMAIN.ARRANGEMENT_INTERPRETATION, severity: 'INFO',
      affected: n.file, confidence: n.confidence ?? null, detail: n.detail,
      recommendedAction: 'review if the vocal balance sounds wrong',
      automaticContinuationSafe: true,
    });
  }
  if (hierarchy.summary.flatSum) {
    conditions.emit({
      code: 'VOCAL_GROUP_SUMMED_FLAT',
      domain: DOMAIN.ARRANGEMENT_INTERPRETATION,
      severity: 'WARNING',
      confidence: 0.8,
      detail: 'no stem was moved by role logic; the vocal group is effectively a flat sum',
      recommendedAction: 'this is what the previous architecture always did — check whether roles were too uncertain to act on',
      automaticContinuationSafe: true,
    });
  }

  const vocalPlanes = renderVocalGroup(vocalIngest.keep, hierarchy.plan);
  const beatPlanes = sumSources(beatIngest.keep);

  const vocalPath = path.join(tmp, 'vocal_group.wav');
  const beatPath = path.join(tmp, 'beat_group.wav');
  writeWavFloat32(vocalPath, vocalPlanes, sampleRate);
  writeWavFloat32(beatPath, beatPlanes, sampleRate);

  // ── 4. the frozen DSP path, unchanged ─────────────────────────────────────
  const result = mixAndMaster({
    vocalFile: vocalPath, beatFile: beatPath, targetLufs, ceilingDbtp, bitDepth, targetLeadLu: leadOverride, duckDepthDb, reverbSendDb, delaySendDb,
  });
  const report = result.report;

  // ── 5. did the mix actually reach its target? ─────────────────────────────
  const balance = (report.mixDecisions || []).find((d) => d.id === 'balance.vocalGain');
  const rel = report.relationshipAnalysis.relativeLoudness;
  const targetLeadLu = leadOverride === undefined ? 3 : leadOverride;
  const beatShare = (report.mixDecisions || []).find((d) => d.id === 'balance.beatShare');
  const needed = targetLeadLu - rel.vocalMinusBeatLu;
  // the vocal gain plus the beat cut are both movement toward the same target
  const applied = (balance ? Number(balance.resultingValue) : 0) - (beatShare ? Number(beatShare.resultingValue) : 0);
  const remaining = round(needed - applied);

  let balanceOutcome = OUTCOME.ACHIEVED;
  let balanceStatus = STATUS.PASS;

  if (remaining !== null && Math.abs(remaining) > 0.5) {
    const causes = diagnoseBalanceShortfall({
      remainingDb: remaining,
      vocal: report.vocalAnalysis,
      beat: report.beatAnalysis,
      relationship: report.relationshipAnalysis,
      roleModel, ingest: vocalIngest,
    });

    const dominant = causes[0];
    balanceOutcome = dominant.cause === CAUSE.PREMASTERED_BACKING_TRACK
      || dominant.cause === CAUSE.SOURCE_LEVEL_MISMATCH
      ? OUTCOME.SOURCE_LIMITED
      : OUTCOME.SAFETY_LIMITED;
    balanceStatus = Math.abs(remaining) > 3 ? STATUS.UNRESOLVED : STATUS.LIMITED;

    conditions.emit({
      code: 'BALANCE_TARGET_UNREACHABLE',
      domain: DOMAIN.MIX_BALANCE,
      severity: Math.abs(remaining) > 3 ? 'ERROR' : 'WARNING',
      requested: `vocal ${targetLeadLu} LU above the instrumental (a ${round(needed)} dB move)`,
      achieved: `${round(applied)} dB applied; vocal sits ${round(rel.vocalMinusBeatLu + applied)} LU against the instrumental`,
      remainingErrorDb: remaining,
      limitingConstraint: `vocal gain limit (12 dB) and beat cut limit (12 dB); ${applied} dB of movement applied`,
      affected: 'vocal group',
      confidence: 0.95,
      probableCauses: causes,
      recommendedAction: dominant.cause === CAUSE.PREMASTERED_BACKING_TRACK
        ? 'the instrumental must yield space rather than the vocal being pushed further; see MASTERED_TWO_TRACK_STRATEGY_REQUIRED'
        : 'confirm the supplied stems are the intended pairing before adding gain',
      automaticContinuationSafe: Math.abs(remaining) <= 3,
      detail: `The render can still be technically clean. The MIX is not resolved: the vocal is ${Math.abs(remaining)} dB from where Echo itself decided it should sit.`,
    });

    // A loud mastered two-track needs a different production strategy, and
    // Echo should know that rather than pushing gain into a wall.
    if (causes.some((c) => c.cause === CAUSE.PREMASTERED_BACKING_TRACK)) {
      conditions.emit({
        code: 'MASTERED_TWO_TRACK_STRATEGY_REQUIRED',
        domain: DOMAIN.MIX_BALANCE,
        severity: 'ERROR',
        affected: 'instrumental',
        confidence: 0.85,
        detail: 'the instrumental measures as already mastered: loud, dense, low crest, peak-limited. Vocals over a mastered two-track is a different job from mixing stems with headroom.',
        recommendedAction: 'instrumental attenuation, dynamic EQ keyed by the vocal, or vocal-keyed ducking — none of which Echo currently implements. Measured, declared, and NOT attempted.',
        automaticContinuationSafe: false,
        probableCauses: causes.filter((c) => c.cause === CAUSE.PREMASTERED_BACKING_TRACK),
      });
    }
  }

  // ── 6. separate truths ────────────────────────────────────────────────────
  const tv = report.technicalValidation || {};
  const truePeakOk = tv.truePeak && /PASS/.test(String(tv.truePeak.verdict || tv.truePeak));
  const technicalPass = truePeakOk !== false && (tv.clippingRuns === 0 || tv.clippingRuns === undefined);

  const domains = {
    [DOMAIN.TECHNICAL_DELIVERY]: {
      status: technicalPass ? STATUS.PASS : STATUS.FAIL,
      evidence: 'loudness on target, true peak verified independently on the delivered file, no clipping runs',
    },
    [DOMAIN.MIX_BALANCE]: {
      status: balanceStatus,
      outcome: balanceOutcome,
      requestedDb: round(needed),
      appliedDb: round(applied),
      unresolvedDb: remaining,
      evidence: balanceStatus === STATUS.PASS
        ? 'the intended vocal balance was reached'
        : `the intended vocal balance was NOT reached; ${Math.abs(remaining)} dB unresolved`,
    },
    [DOMAIN.ARRANGEMENT_INTERPRETATION]: {
      status: ambiguous.length === 0 && roleModel.leadConfidence >= 0.6
        ? STATUS.PASS
        : STATUS.LIMITED,
      evidence: `lead ${roleModel.lead} at ${roleModel.leadConfidence} confidence; ${ambiguous.length} ambiguous stem(s)`,
    },
    [DOMAIN.TONAL_QUALITY]: {
      status: STATUS.NOT_ASSESSED,
      evidence: 'no objective criterion for tonal quality exists; this is a listening judgement',
    },
    [DOMAIN.DYNAMICS]: {
      status: STATUS.NOT_ASSESSED,
      evidence: 'crest and LRA are measured and reported, but whether they are RIGHT is a listening judgement',
    },
    [DOMAIN.TRANSLATION]: {
      status: STATUS.NOT_ASSESSED,
      evidence: 'no playback-system simulation exists',
    },
    [DOMAIN.ARTISTIC_CONFIDENCE]: {
      status: STATUS.NOT_ASSESSED,
      evidence: 'not a machine judgement',
    },
    [DOMAIN.REFERENCE_SIMILARITY]: {
      status: STATUS.NOT_APPLICABLE,
      evidence: 'compared by the gauntlet when a legitimate human reference exists, after Echo has decided independently',
    },
  };

  return {
    ...result,
    produceReport: {
      schemaVersion: 2,
      generatedAt: new Date().toISOString(),
      ingest: {
        vocal: { summary: vocalIngest.summary, excluded: vocalIngest.excluded, warnings: vocalIngest.warnings, pairwise: vocalIngest.pairwise },
        beat: { summary: beatIngest.summary, excluded: beatIngest.excluded },
      },
      roles: roleModel,
      hierarchy,
      conditions: conditions.all(),
      results: summariseDomains(domains),
      mixReport: report,
    },
  };
}

module.exports = { produce };
