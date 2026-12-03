// Build a vocal group with structure instead of summing it flat.
//
// The previous run added lead, doubles, hook tones and adlibs at unity and
// called the sum "the vocal". That is not a mix decision -- it is the absence
// of one. A double at the same level as its lead does not thicken the lead, it
// competes with it; adlibs at lead level fight the phrase they are answering.
//
// WHAT THIS DOES NOT DO
//
// It does not apply a fixed table of offsets. The offsets below are STARTING
// INTENTS per role, and each is then adjusted by what the stem actually
// measures -- how loud it already is relative to its reference, and how
// confident the role assignment is. A role assigned at 0.3 confidence must not
// cause the same decisive move as one assigned at 0.85.
//
// Where confidence is too low to act, the stem is left at unity and the fact is
// recorded. Doing nothing is a legitimate decision.

const { ROLE } = require('./roles');

/**
 * Intended level relative to the stem's reference (lead or section lead).
 *
 * These are conventional starting points, not laws:
 *  - a double supports the lead from underneath
 *  - harmonies and backgrounds sit further back so the lead stays intelligible
 *  - adlibs answer rather than compete
 *  - a printed effect is already a balance decision someone else made
 */
const INTENT_DB = {
  [ROLE.LEAD]: 0,
  [ROLE.LEAD_SECTION]: 0,
  [ROLE.LEAD_DOUBLE]: -6,
  [ROLE.HARMONY]: -7,
  [ROLE.BACKGROUND]: -9,
  [ROLE.STACK]: -8,
  [ROLE.ADLIB]: -4,
  [ROLE.EFFECTS_PRINT]: -6,
  [ROLE.ALTERNATE_TAKE]: null,     // never summed automatically
  [ROLE.AMBIGUOUS]: null,
  [ROLE.UNKNOWN]: null,
};

/** Below this, a role assignment is not trusted enough to move a fader on. */
const MIN_CONFIDENCE_TO_ACT = 0.5;

/** No single stem is moved more than this by role logic alone. */
const MAX_ROLE_TRIM_DB = 9;

function round(v, dp = 2) {
  if (v === null || !Number.isFinite(v)) return null;
  const m = Math.pow(10, dp);
  return Math.round(v * m) / m;
}

/**
 * Decide a gain for every vocal stem from its role and its measured level.
 *
 * Returns the per-stem plan plus the reasoning, so every number is inspectable
 * and reversible.
 */
function planVocalHierarchy(roleModel, log = null) {
  const plan = [];
  const notes = [];

  for (const r of roleModel.roles) {
    const intent = INTENT_DB[r.role];
    const measured = r.relativeToLead;      // dB relative to its reference

    if (r.role === ROLE.LEAD) {
      plan.push({
        name: r.name, role: r.role, gainDb: 0, confidence: r.confidence,
        reason: 'the lead defines the vocal level; everything else is placed relative to it',
        outcome: 'REFERENCE',
      });
      continue;
    }

    if (intent === null) {
      plan.push({
        name: r.name, role: r.role, gainDb: 0, confidence: r.confidence,
        reason: `role is ${r.role}; no level intent is defined for it, so the stem is left exactly as supplied`,
        outcome: 'NO_CHANGE_ROLE_UNDEFINED',
      });
      notes.push({
        code: 'ROLE_WITHOUT_INTENT', file: r.name, role: r.role,
        detail: r.role === ROLE.ALTERNATE_TAKE
          ? 'an alternate take is usually a choice between takes, not a layer to add; summing it is a decision a human should make'
          : 'the role could not be determined confidently enough to place this stem',
      });
      continue;
    }

    if (r.confidence < MIN_CONFIDENCE_TO_ACT) {
      plan.push({
        name: r.name, role: r.role, gainDb: 0, confidence: r.confidence,
        reason: `classified ${r.role} at only ${r.confidence} confidence — below the ${MIN_CONFIDENCE_TO_ACT} threshold to act on, so the stem is left as supplied rather than moved on a guess`,
        outcome: 'NO_CHANGE_LOW_CONFIDENCE',
      });
      notes.push({
        code: 'ROLE_CONFIDENCE_TOO_LOW_TO_ACT', file: r.name, role: r.role,
        confidence: r.confidence,
        detail: 'a confidently wrong role causes a deliberate move in the wrong direction; unity is the safer default',
      });
      continue;
    }

    if (measured === null || !Number.isFinite(measured)) {
      plan.push({
        name: r.name, role: r.role, gainDb: 0, confidence: r.confidence,
        reason: 'no measured level relative to its reference; nothing to correct toward',
        outcome: 'NO_CHANGE_UNMEASURED',
      });
      continue;
    }

    // The move is the gap between where the stem sits and where the role wants
    // it -- not the intent applied blindly. A double already 6 dB down needs
    // nothing.
    const rawMove = intent - measured;
    const clamped = Math.max(-MAX_ROLE_TRIM_DB, Math.min(MAX_ROLE_TRIM_DB, rawMove));
    const wasClamped = Math.abs(rawMove - clamped) > 0.01;

    // Confidence scales the move. A 0.5-confidence call moves half as far as a
    // certain one.
    const scaled = clamped * Math.min(1, r.confidence / 0.85);

    plan.push({
      name: r.name, role: r.role, gainDb: round(scaled), confidence: r.confidence,
      measuredRelativeDb: round(measured), intendedRelativeDb: intent,
      reason: Math.abs(scaled) < 0.5
        ? `already sits ${round(measured)} dB against its reference, close to the ${intent} dB intended for a ${r.role} — no meaningful move needed`
        : `sits ${round(measured)} dB against ${r.supports || 'its reference'}; a ${r.role} is intended at ${intent} dB, so ${round(scaled)} dB is applied${r.confidence < 0.85 ? ` (scaled down from ${round(clamped)} dB because the role is only ${r.confidence} confident)` : ''}`,
      outcome: wasClamped ? 'ROLE_TRIM_CLAMPED' : 'ROLE_TRIM_APPLIED',
      supports: r.supports || null,
    });

    if (wasClamped) {
      notes.push({
        code: 'ROLE_TRIM_CLAMPED', file: r.name, role: r.role,
        requestedDb: round(rawMove), appliedDb: round(clamped), limitDb: MAX_ROLE_TRIM_DB,
        detail: `placing this stem where its role wants it would need ${round(rawMove)} dB; role logic alone will not move a single stem more than ${MAX_ROLE_TRIM_DB} dB`,
      });
    }

    if (log) {
      log.record({
        id: `vocal.hierarchy.${r.name}`, target: 'vocalGroup', parameter: 'stemGainDb',
        action: Math.abs(scaled) < 0.5 ? 'no-change' : 'apply',
        evidence: `${r.role} (confidence ${r.confidence}) measured at ${round(measured)} dB against ${r.supports || 'the lead'}`,
        measurements: { measuredRelativeDb: round(measured), intendedRelativeDb: intent, confidence: r.confidence },
        originalValue: 0, resultingValue: round(scaled),
        rationale: r.reason,
      });
    }
  }

  const acted = plan.filter((p) => Math.abs(p.gainDb) >= 0.5).length;
  return {
    plan,
    notes,
    summary: {
      stems: plan.length,
      moved: acted,
      leftAtUnity: plan.length - acted,
      flatSum: acted === 0,
    },
    policy: {
      intents: INTENT_DB,
      minConfidenceToAct: MIN_CONFIDENCE_TO_ACT,
      maxRoleTrimDb: MAX_ROLE_TRIM_DB,
      note: 'Intents are starting points adjusted by measurement and scaled by confidence, not a fixed table of offsets applied blindly.',
    },
  };
}

/** Sum the vocal stems at their planned gains into one mono/stereo group. */
function renderVocalGroup(sources, plan) {
  const byName = new Map(plan.map((p) => [p.name, p]));
  const channels = Math.max(...sources.map((s) => s.planes.length));
  const frames = Math.max(...sources.map((s) => s.planes[0].length));
  const out = [];
  for (let c = 0; c < channels; c++) out.push(new Float32Array(frames));

  for (const s of sources) {
    const p = byName.get(s.name);
    if (!p) continue;
    const g = Math.pow(10, (p.gainDb || 0) / 20);
    for (let c = 0; c < channels; c++) {
      const src = s.planes[Math.min(c, s.planes.length - 1)];
      const dst = out[c];
      for (let i = 0; i < src.length; i++) dst[i] += g * src[i];
    }
  }
  return out;
}

module.exports = { planVocalHierarchy, renderVocalGroup, INTENT_DB, MIN_CONFIDENCE_TO_ACT, MAX_ROLE_TRIM_DB };
