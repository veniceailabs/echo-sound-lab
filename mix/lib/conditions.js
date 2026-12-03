// Structured mix conditions, and the separation of "delivered" from "mixed".
//
// THE DEFECT THIS EXISTS TO FIX
//
// dontHoldback rendered at -14.06 LUFS, -1.00 dBTP, zero clipping, and reported
// `technical defects: none` -- while its vocal sat 11.2 dB below the balance
// Echo itself had decided was correct. Both statements were true. Reporting only
// the first is false confidence.
//
// A render can be technically perfect and musically unresolved. Those are
// different truths about different things and they get different status.

/** Result domains. A file may PASS one and FAIL another. */
const DOMAIN = {
  TECHNICAL_DELIVERY: 'TECHNICAL_DELIVERY',
  MIX_BALANCE: 'MIX_BALANCE',
  ARRANGEMENT_INTERPRETATION: 'ARRANGEMENT_INTERPRETATION',
  TONAL_QUALITY: 'TONAL_QUALITY',
  DYNAMICS: 'DYNAMICS',
  TRANSLATION: 'TRANSLATION',
  ARTISTIC_CONFIDENCE: 'ARTISTIC_CONFIDENCE',
  REFERENCE_SIMILARITY: 'REFERENCE_SIMILARITY',
};

const STATUS = {
  PASS: 'PASS',
  LIMITED: 'LIMITED',
  FAIL: 'FAIL',
  UNRESOLVED: 'UNRESOLVED',
  NOT_ASSESSED: 'NOT_ASSESSED',
  NOT_APPLICABLE: 'NOT_APPLICABLE',
};

/** How an intended change actually ended. The optimizer's vocabulary. */
const OUTCOME = {
  ACHIEVED: 'TARGET_ACHIEVED',
  APPROACHED: 'TARGET_APPROACHED_WITH_ACCEPTABLE_COST',
  SAFETY_LIMITED: 'TARGET_LIMITED_BY_SAFETY_CONSTRAINT',
  SOURCE_LIMITED: 'TARGET_LIMITED_BY_SOURCE_MATERIAL',
  HIGH_RISK: 'TARGET_WOULD_REQUIRE_HIGH_RISK_PROCESSING',
  UNRESOLVED: 'TARGET_UNRESOLVED',
};

/** Why a balance could not be reached. Chosen from measurements, never names. */
const CAUSE = {
  SOURCE_LEVEL_MISMATCH: 'SOURCE_LEVEL_MISMATCH',
  WRONG_STEM_PAIRING: 'WRONG_STEM_PAIRING',
  DUPLICATE_OR_GROUPING_ERROR: 'DUPLICATE_OR_GROUPING_ERROR',
  PREMASTERED_BACKING_TRACK: 'PREMASTERED_BACKING_TRACK',
  EXCESSIVE_DYNAMIC_RANGE: 'EXCESSIVE_DYNAMIC_RANGE',
  EXCESSIVE_EFFECTS_PRINT: 'EXCESSIVE_EFFECTS_PRINT',
  ARRANGEMENT_AMBIGUITY: 'ARRANGEMENT_AMBIGUITY',
  GENUINE_BALANCE_REQUIREMENT: 'GENUINE_BALANCE_REQUIREMENT',
  UNKNOWN: 'UNKNOWN',
};

class ConditionSet {
  constructor() { this.conditions = []; }

  /**
   * Record a condition. `automaticContinuationSafe` is the field that decides
   * whether a pipeline may keep going without a human, and it is deliberately
   * explicit rather than inferred from severity.
   */
  emit(c) {
    this.conditions.push({
      code: c.code,
      domain: c.domain,
      severity: c.severity || 'WARNING',
      requested: c.requested ?? null,
      achieved: c.achieved ?? null,
      remainingErrorDb: c.remainingErrorDb ?? null,
      limitingConstraint: c.limitingConstraint ?? null,
      affected: c.affected ?? null,
      confidence: c.confidence ?? null,
      probableCauses: c.probableCauses || [],
      recommendedAction: c.recommendedAction || null,
      automaticContinuationSafe: c.automaticContinuationSafe ?? null,
      detail: c.detail || null,
    });
    return this;
  }

  has(code) { return this.conditions.some((c) => c.code === code); }
  bySeverity(s) { return this.conditions.filter((c) => c.severity === s); }
  all() { return this.conditions; }
}

/**
 * Diagnose WHY a requested vocal balance could not be reached.
 *
 * Every branch is driven by a measurement. Filenames are not consulted: a file
 * called "beat" that measures like a mastered two-track is diagnosed as a
 * mastered two-track because of how it measures.
 */
function diagnoseBalanceShortfall({
  remainingDb, vocal, beat, relationship, roleModel, ingest, limits,
}) {
  const causes = [];

  // A mastered or near-mastered instrumental: loud, dense, low crest, already
  // limited. This is a different production problem, not a gain problem.
  const beatCrest = beat.crestFactorDb;
  const beatLoud = beat.loudness.integratedLufs;
  const beatPeak = beat.samplePeakDbfs;
  const premastered = beatLoud > -13 && beatCrest < 14 && beatPeak > -1.5;
  if (premastered) {
    causes.push({
      cause: CAUSE.PREMASTERED_BACKING_TRACK,
      confidence: 0.85,
      evidence: `instrumental is ${beatLoud} LUFS with ${round(beatCrest)} dB crest and peaks at ${round(beatPeak)} dBFS — already limited and loud before Echo sees it`,
      implication: 'raising the vocal cannot create space that the instrumental has already consumed; the instrumental has to yield, spectrally or dynamically',
    });
  }

  // Vocal stems delivered at raw tracking level against a finished beat.
  const vocalLoud = vocal.loudness.integratedLufs;
  if (vocalLoud < -26 && (beatLoud - vocalLoud) > 14) {
    causes.push({
      cause: CAUSE.SOURCE_LEVEL_MISMATCH,
      confidence: 0.8,
      evidence: `vocal integrates at ${vocalLoud} LUFS against a ${beatLoud} LUFS instrumental — a ${round(beatLoud - vocalLoud)} LU gap`,
      implication: 'the two sources were prepared at different stages of production; this is normal for raw stems and is not itself an error',
    });
  }

  // A vocal whose own dynamic range is so wide that a single fader cannot sit
  // it correctly: quiet passages need more than loud ones.
  if (vocal.dynamics && vocal.dynamics.spreadDb > 12) {
    causes.push({
      cause: CAUSE.EXCESSIVE_DYNAMIC_RANGE,
      confidence: 0.6,
      evidence: `vocal block loudness spans ${round(vocal.dynamics.spreadDb)} dB`,
      implication: 'one static gain cannot serve both the quietest and loudest phrases; this argues for time-varying level rather than more static gain',
    });
  }

  // Wet prints inflate a stem's measured energy without adding intelligibility,
  // so the balance target is being computed against something partly artificial.
  const wetCount = roleModel
    ? roleModel.roles.filter((r) => r.role === 'EFFECTS_PRINT').length : 0;
  if (wetCount > 0) {
    causes.push({
      cause: CAUSE.EXCESSIVE_EFFECTS_PRINT,
      confidence: 0.5,
      evidence: `${wetCount} vocal stem(s) classified as printed effects rather than dry performances`,
      implication: 'effect tails add measured energy but not clarity; balancing against them misstates how loud the actual performance is',
    });
  }

  // If grouping is uncertain, the target itself may be wrong.
  if (roleModel && roleModel.leadConfidence < 0.6) {
    causes.push({
      cause: CAUSE.ARRANGEMENT_AMBIGUITY,
      confidence: 0.5,
      evidence: `the lead vocal was elected with low confidence (margin ${roleModel.leadMargin})`,
      implication: 'if the wrong stem is treated as the lead, the balance target is being computed for the wrong thing',
    });
  }
  if (ingest && ingest.warnings && ingest.warnings.length > 0) {
    causes.push({
      cause: CAUSE.DUPLICATE_OR_GROUPING_ERROR,
      confidence: 0.4,
      evidence: `${ingest.warnings.length} related-performance warning(s) during ingest`,
      implication: 'related stems summed flat can inflate or comb the vocal group',
    });
  }

  if (causes.length === 0) {
    causes.push({
      cause: remainingDb > 6 ? CAUSE.UNKNOWN : CAUSE.GENUINE_BALANCE_REQUIREMENT,
      confidence: 0.3,
      evidence: `no measured condition explains a ${round(remainingDb)} dB shortfall`,
      implication: 'insufficient evidence to attribute the shortfall; a human should look at the pairing',
    });
  }

  causes.sort((a, b) => b.confidence - a.confidence);
  return causes;
}

function round(v, dp = 2) {
  if (v === null || !Number.isFinite(v)) return null;
  const m = Math.pow(10, dp);
  return Math.round(v * m) / m;
}

/**
 * Roll per-domain statuses up WITHOUT collapsing them into one verdict.
 *
 * There is deliberately no single overall PASS/FAIL. A caller that wants one
 * must decide which domains it cares about, which forces the question to be
 * asked honestly.
 */
function summariseDomains(domains) {
  const failing = Object.entries(domains)
    .filter(([, d]) => d.status === STATUS.FAIL || d.status === STATUS.UNRESOLVED)
    .map(([k]) => k);
  const limited = Object.entries(domains)
    .filter(([, d]) => d.status === STATUS.LIMITED).map(([k]) => k);
  return {
    domains,
    failingDomains: failing,
    limitedDomains: limited,
    deliverable: domains[DOMAIN.TECHNICAL_DELIVERY]
      ? domains[DOMAIN.TECHNICAL_DELIVERY].status === STATUS.PASS : null,
    mixResolved: domains[DOMAIN.MIX_BALANCE]
      ? domains[DOMAIN.MIX_BALANCE].status === STATUS.PASS : null,
    note: 'There is no single overall verdict by design. Technical delivery and mix resolution are separate truths; a file can pass one and fail the other.',
  };
}

module.exports = {
  ConditionSet, DOMAIN, STATUS, OUTCOME, CAUSE,
  diagnoseBalanceShortfall, summariseDomains,
};
