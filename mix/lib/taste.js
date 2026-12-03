// Taste: what Echo has learned from a human, and from records that human chose.
//
// Echo's decision thresholds are engineering judgement, not evidence. This
// module is how they become evidence. Two sources, both supplied by the owner:
//
//   1. LISTENING  - blind scores on renders made at different settings. A
//      "preference sweep" renders one song at several vocal leads; the human
//      scores them blind; the lead that wins is what the profile learns.
//   2. REFERENCES - finished records the owner chooses as the target (e.g. the
//      owner's picks of Dr. Dre, Ryan Lewis, Manny Marroquin or 40 productions).
//      Echo measures them. It never copies their processing; it learns the
//      measured shape of the finish the owner wants to reach.
//
// Rules that keep this honest:
//   - Nothing here invents a rating. No scores in, no learning out.
//   - Learned values stay inside hard bounds; a handful of ratings cannot drive
//     the engine somewhere unsafe.
//   - Every learned value carries its provenance (how many ratings, from whom,
//     when). With fewer than MIN_RATINGS the default stays and says why.
//   - Audio never leaves the machine. Only measurements are stored.
//
// The profile is a plain JSON file so it can be read, diffed and reset.

'use strict';

const fs = require('fs');
const path = require('path');

const MIN_RATINGS = 4;
// Negative leads put the vocal below the instrumental's loudness. The owner's
// first listening (2026-10-28) preferred the quietest renders, so the lower
// bound must reach below zero.
const LEAD_BOUNDS_LU = [-12, 8];
const DEFAULT_LEAD_LU = 3.0;
// A score at or below this is "acceptable or worse" and carries no preference.
const NEUTRAL_SCORE = 3;

const PROFILE_PATH = path.join(__dirname, '..', 'taste', 'profile.json');

function emptyProfile() {
  return {
    version: 1,
    vocalLead: { valueLu: DEFAULT_LEAD_LU, source: 'default', ratings: 0, reason: 'no listening data yet' },
    references: [],
    listeningSessions: [],
  };
}

function load(file = PROFILE_PATH) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return emptyProfile();
  }
}

function save(profile, file = PROFILE_PATH) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(profile, null, 2));
}

/**
 * Learn the preferred vocal lead from scored renders.
 *
 * @param {Array<{leadLu:number, score:number|null}>} ratings one per scored render
 * @returns {{valueLu:number, source:string, ratings:number, reason:string, spread?:number}}
 */
function learnVocalLead(ratings) {
  const usable = ratings.filter(
    (r) => Number.isFinite(r.leadLu) && Number.isFinite(r.score),
  );
  if (usable.length < MIN_RATINGS) {
    return {
      valueLu: DEFAULT_LEAD_LU, source: 'default', ratings: usable.length,
      reason: `${usable.length} usable rating(s); at least ${MIN_RATINGS} are needed before the default moves`,
    };
  }

  // Weight each tested lead by how far its score beats "acceptable". If nothing
  // beat acceptable, the human did not like any of them and nothing is learned.
  let weightSum = 0;
  let weighted = 0;
  for (const r of usable) {
    const w = Math.max(0, r.score - NEUTRAL_SCORE);
    weightSum += w;
    weighted += w * r.leadLu;
  }
  if (weightSum === 0) {
    return {
      valueLu: DEFAULT_LEAD_LU, source: 'default', ratings: usable.length,
      reason: 'no render was scored above acceptable, so there is no preference to learn from',
    };
  }

  const raw = weighted / weightSum;
  const valueLu = Math.min(LEAD_BOUNDS_LU[1], Math.max(LEAD_BOUNDS_LU[0], raw));
  const leads = usable.map((r) => r.leadLu);
  return {
    valueLu: Math.round(valueLu * 10) / 10,
    source: 'listening',
    ratings: usable.length,
    spread: Math.round((Math.max(...leads) - Math.min(...leads)) * 10) / 10,
    reason: `score-weighted mean of the leads tested (${usable.length} ratings)`,
    clamped: valueLu !== raw,
  };
}

/** Record a reference record's measured finish. Measurements only, never audio. */
function referenceFingerprint(label, measured) {
  return {
    label,
    measuredAt: new Date().toISOString(),
    integratedLufs: measured.loudness && measured.loudness.integratedLufs,
    loudnessRangeLu: measured.loudness && measured.loudness.loudnessRangeLu,
    truePeakDbtp: measured.loudness && measured.loudness.truePeakDbtp,
    crestFactorDb: measured.technical && measured.technical.crestFactorDb,
    stereoCorrelation: measured.technical && measured.technical.stereoCorrelation,
    spectral: measured.spectral,
    macroDynamicsDb: measured.dynamics && measured.dynamics.macroDynamicsDb,
  };
}

/** Median of the numeric field across references, or null. Needs 3 to mean anything. */
function referenceTarget(profile, pick) {
  const vals = profile.references.map(pick).filter(Number.isFinite).sort((a, b) => a - b);
  if (vals.length < 3) return null;
  const mid = Math.floor(vals.length / 2);
  return vals.length % 2 ? vals[mid] : (vals[mid - 1] + vals[mid]) / 2;
}

/**
 * Fold a completed, unblinded preference sweep into the profile.
 *
 * @param {object} profile
 * @param {object} unblinded result of gauntlet/lib/blind.unblind()
 * @param {Record<string,number>} leadByLabel label -> the lead (LU) that render used
 */
function applySweep(profile, unblinded, leadByLabel, { by = 'owner' } = {}) {
  if (!unblinded || !unblinded.results || unblinded.results.length === 0) {
    throw new Error('applySweep needs a completed unblinded sheet; no listening, no learning');
  }
  const ratings = unblinded.results
    .filter((r) => leadByLabel[r.label] !== undefined)
    .map((r) => ({
      leadLu: leadByLabel[r.label],
      // balance is the dimension this parameter controls; fall back to overall
      score: Number.isFinite(r.scores.vocalInstrumentBalance)
        ? r.scores.vocalInstrumentBalance : r.scores.overallPreference,
    }));

  const next = JSON.parse(JSON.stringify(profile));
  next.listeningSessions.push({
    testId: unblinded.testId, by, at: new Date().toISOString(), ratings,
  });
  // Learn from every session so far, not just this one.
  const all = next.listeningSessions.flatMap((s) => s.ratings);
  const learned = learnVocalLead(all);
  // A stated preference stands until real ratings replace it.
  next.vocalLead = (learned.source === 'default' && profile.vocalLead.source === 'owner-statement')
    ? profile.vocalLead : learned;
  return next;
}

/** Record a preference the owner stated in words, with what it was based on. */
function recordStatement(profile, { valueLu, basis }) {
  if (!Number.isFinite(valueLu) || valueLu < LEAD_BOUNDS_LU[0] || valueLu > LEAD_BOUNDS_LU[1]) {
    throw new Error(`lead must be within ${LEAD_BOUNDS_LU.join(' to ')} LU`);
  }
  const next = JSON.parse(JSON.stringify(profile));
  next.vocalLead = {
    valueLu, source: 'owner-statement', ratings: 0, reason: basis, statedAt: new Date().toISOString(),
  };
  return next;
}

module.exports = {
  recordStatement, emptyProfile, load, save, learnVocalLead, referenceFingerprint,
  referenceTarget, applySweep,
  MIN_RATINGS, LEAD_BOUNDS_LU, DEFAULT_LEAD_LU, PROFILE_PATH,
};
