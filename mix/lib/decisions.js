// Decision Engine v1.
//
// Deterministic and rule-based, on purpose. A transparent measurement-driven
// system that sounds good is worth more than an opaque model that sounds bad,
// and every rule here can be pointed at the number that triggered it.
//
// THREE THINGS THIS ENGINE MUST NEVER DO
//
//  1. Act on a measurement it does not have. Every rule checks for UNAVAILABLE
//     first and abstains, recording why.
//  2. Process because a processor exists. "No change" is a first-class outcome
//     and is recorded as a decision with its evidence, so the report shows what
//     Echo considered and declined.
//  3. Exceed the safety envelope. Every parameter is clamped, and a clamp is
//     recorded on the decision that hit it — a silently truncated value would
//     make the decision report disagree with the DSP.

const { UNAVAILABLE } = require('./analysis');

/**
 * Safety envelope for conservative mode.
 *
 * These are bounds on what an AUTOMATIC decision may do without a human, not
 * claims about what the processors can do. They exist because an autonomous
 * system making a 9 dB EQ move on a measurement it half-understands does more
 * damage than one that does nothing. Each is justified below.
 */
const LIMITS = {
  // Corrective EQ. +/-4 dB is audible and useful; beyond that a single band is
  // no longer correcting, it is rearranging the record.
  eqBoostDbMax: 3.0,
  eqCutDbMax: 4.0,
  eqBandsMax: 4,

  // Level. A first mix should not need more than 12 dB of relative movement; if
  // it does, the supplied files are mismatched and a human should see that.
  vocalGainDbMax: 12.0,
  vocalGainDbMin: -12.0,
  beatGainDbMax: 6.0,
  beatGainDbMin: -12.0,

  // Compression. Ratio 4:1 with 6 dB of reduction is firm but not crushed.
  compRatioMax: 4.0,
  compReductionDbMax: 6.0,

  // De-essing. Above ~8 dB of range a de-esser lisps.
  deessRangeDbMax: 8.0,

  // Saturation. The vocal chain's blend is 0-1; a quarter is already colour.
  saturationMax: 0.25,

  // Mix bus must reach the mastering engine with room to work.
  mixBusPeakCeilingDbfs: -3.0,
};

class DecisionLog {
  constructor(stage) {
    this.stage = stage;
    this.decisions = [];
  }

  /**
   * Record a decision.
   *
   * @param {object} d
   * @param {string} d.id            stable identifier for the rule
   * @param {string} d.target        what is being processed ('vocal' | 'beat' | 'mixBus')
   * @param {string} d.parameter     the parameter, or null when abstaining
   * @param {string} d.evidence      the measurement, in words, with its value
   * @param {object} d.measurements  the raw values the rule read
   * @param {string} d.action        'apply' | 'no-change' | 'abstain'
   */
  record(d) {
    if (!d.id || !d.target || !d.evidence || !d.action) {
      throw new Error(`decision record is incomplete: ${JSON.stringify(d)}`);
    }
    if (!['apply', 'no-change', 'abstain'].includes(d.action)) {
      throw new Error(`unknown decision action: ${d.action}`);
    }
    this.decisions.push({ stage: this.stage, ...d });
    return d;
  }

  /** Apply a value, clamping it to a range and recording the clamp honestly. */
  applyClamped(d, value, min, max) {
    const clamped = Math.min(max, Math.max(min, value));
    const wasClamped = clamped !== value;
    this.record({
      ...d,
      action: 'apply',
      originalValue: d.originalValue,
      requestedValue: value,
      resultingValue: clamped,
      allowedRange: [min, max],
      clamped: wasClamped,
      ...(wasClamped
        ? { clampNote: `rule asked for ${value.toFixed(2)}; the conservative-mode limit is ${clamped.toFixed(2)}` }
        : {}),
    });
    return clamped;
  }

  get applied() {
    return this.decisions.filter((d) => d.action === 'apply');
  }
}

const num = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * Corner frequency of the vocal presence shelf.
 *
 * Named because it is not the frequency of the problem. The conflict is
 * measured in 2-5 kHz; VocalChain offers only a high shelf, so the correction
 * necessarily acts from this corner upward. Every presence decision records
 * that mismatch rather than describing the result as a 2-5 kHz correction.
 */
const PRESENCE_SHELF_HZ = 4000;

// ── vocal rules ─────────────────────────────────────────────────────────────

/**
 * Decide the vocal chain settings from the vocal analysis and the relationship.
 *
 * Starts from a chain that does NOTHING — every stage off, every gain zero —
 * and switches on only what a measurement justifies. The opposite order (start
 * from a preset, tweak it) is how "vocal chain with everything on" happens.
 */
function decideVocalChain(vocal, relationship, log) {
  const settings = {
    highpassHz: 20,          // effectively out of the way until justified
    deesserEnabled: false,
    comp1Enabled: false,
    comp2Enabled: false,
    saturationAmount: 0,
    presenceGainDb: 0,
    airGainDb: 0,
    parallelBlend: 0,
    outputGainDb: 0,
  };

  // ── high-pass: only if there is measurable energy below the voice ──
  const rumble = vocal.regionBalanceDb.rumble;
  if (!num(rumble)) {
    log.record({
      id: 'vocal.highpass', target: 'vocal', parameter: 'highpassHz', action: 'abstain',
      evidence: 'sub-80 Hz energy could not be measured', measurements: { rumbleDb: rumble },
    });
  } else if (rumble > -30) {
    // -30 dB relative to total is a lot of energy below the fundamental of any
    // sung note; it is rumble, proximity or handling noise.
    settings.highpassHz = log.applyClamped(
      {
        id: 'vocal.highpass', target: 'vocal', parameter: 'highpassHz', originalValue: 20,
        evidence: `vocal carries ${rumble.toFixed(1)} dB of its energy below 80 Hz (threshold -30 dB)`,
        measurements: { rumbleDb: rumble },
        rationale: 'energy below the vocal fundamental is noise that only consumes mix headroom',
      },
      rumble > -20 ? 100 : 80, 60, 120,
    );
  } else {
    log.record({
      id: 'vocal.highpass', target: 'vocal', parameter: 'highpassHz', action: 'no-change',
      evidence: `sub-80 Hz energy is ${rumble.toFixed(1)} dB, below the -30 dB threshold`,
      measurements: { rumbleDb: rumble },
      rationale: 'nothing to remove; filtering anyway would thin the voice for no reason',
    });
  }

  // ── de-esser: only on measured sibilance ──
  const sib = vocal.sibilance;
  if (!num(sib.peakRatioDb)) {
    log.record({
      id: 'vocal.deesser', target: 'vocal', parameter: 'deesserEnabled', action: 'abstain',
      evidence: `sibilance could not be measured (${sib.reason})`, measurements: { sibilance: sib },
    });
  } else if (sib.peakRatioDb > -6) {
    // Sibilant windows carrying within 6 dB of the intelligibility region's
    // energy is a harsh "s" on most material.
    settings.deesserEnabled = true;
    const excess = sib.peakRatioDb - -6;
    settings.deessRangeDb = log.applyClamped(
      {
        id: 'vocal.deesser', target: 'vocal', parameter: 'deessRangeDb', originalValue: 0,
        evidence: `loudest windows put sibilant energy ${sib.peakRatioDb.toFixed(1)} dB against the 2-5 kHz region (threshold -6 dB)`,
        measurements: { peakRatioDb: sib.peakRatioDb, meanRatioDb: sib.meanRatioDb, windows: sib.windows },
        rationale: 'reduction is scaled to the measured excess, not set to a preset value',
      },
      2 + excess, 2, LIMITS.deessRangeDbMax,
    );
    settings.deessRatio = 4;
    settings.deessThresholdDb = -28;
  } else {
    log.record({
      id: 'vocal.deesser', target: 'vocal', parameter: 'deesserEnabled', action: 'no-change',
      evidence: `sibilant peak ratio is ${sib.peakRatioDb.toFixed(1)} dB, below the -6 dB threshold`,
      measurements: { peakRatioDb: sib.peakRatioDb },
      rationale: 'de-essing an unsibilant vocal produces a lisp',
    });
  }

  // ── compression: only on a performance that is actually uneven ──
  const spread = vocal.dynamics.spreadDb;
  if (!num(spread)) {
    log.record({
      id: 'vocal.compression', target: 'vocal', parameter: 'comp1Enabled', action: 'abstain',
      evidence: `dynamic spread could not be measured (${vocal.dynamics.reason})`,
      measurements: { dynamics: vocal.dynamics },
    });
  } else if (spread > 8) {
    // The enable decision is recorded under the base id whichever way it goes,
    // so a reader can find "did Echo compress this vocal, and why" in one place
    // rather than inferring it from the presence of sub-decisions.
    log.record({
      id: 'vocal.compression', target: 'vocal', parameter: 'comp1Enabled', action: 'apply',
      evidence: `400 ms block loudness spans ${spread.toFixed(1)} dB (threshold 8 dB)`,
      measurements: { spreadDb: spread, stdDevDb: vocal.dynamics.stdDevDb, blocks: vocal.dynamics.blocks },
      originalValue: false, resultingValue: true, allowedRange: [false, true],
      rationale: 'an uneven performance disappears under the beat in its quiet phrases',
    });
    settings.comp1Enabled = true;
    settings.comp1AttackMs = 5;
    settings.comp1ReleaseMs = 80;
    // Ratio scales with how uneven the take is, capped by the envelope.
    settings.comp1Ratio = log.applyClamped(
      {
        id: 'vocal.compression.ratio', target: 'vocal', parameter: 'comp1Ratio', originalValue: 1,
        evidence: `400 ms block loudness spans ${spread.toFixed(1)} dB (threshold 8 dB)`,
        measurements: { spreadDb: spread, stdDevDb: vocal.dynamics.stdDevDb, blocks: vocal.dynamics.blocks },
        rationale: 'an uneven performance disappears under the beat in its quiet phrases',
      },
      1.5 + (spread - 8) / 6, 1.5, LIMITS.compRatioMax,
    );
    // Threshold sits below the loud phrases so only those are caught.
    settings.comp1ThresholdDb = log.applyClamped(
      {
        id: 'vocal.compression.threshold', target: 'vocal', parameter: 'comp1ThresholdDb',
        originalValue: 0,
        evidence: `peak is ${vocal.samplePeakDbfs.toFixed(1)} dBFS with a ${spread.toFixed(1)} dB spread`,
        measurements: { samplePeakDbfs: vocal.samplePeakDbfs, spreadDb: spread },
        rationale: 'threshold is placed relative to the measured peak, not at a fixed dBFS',
      },
      vocal.samplePeakDbfs - 10, -40, -6,
    );
    // A second, slower stage only when the take is very uneven.
    if (spread > 14) {
      settings.comp2Enabled = true;
      settings.comp2Ratio = 2;
      settings.comp2AttackMs = 30;
      settings.comp2ReleaseMs = 300;
      settings.comp2ThresholdDb = log.applyClamped(
        {
          id: 'vocal.compression.stage2', target: 'vocal', parameter: 'comp2ThresholdDb', originalValue: 0,
          evidence: `spread of ${spread.toFixed(1)} dB exceeds 14 dB; one stage would have to work audibly hard`,
          measurements: { spreadDb: spread },
          rationale: 'two gentle stages level a wide performance with less pumping than one hard stage',
        },
        vocal.samplePeakDbfs - 16, -45, -10,
      );
    }
  } else {
    log.record({
      id: 'vocal.compression', target: 'vocal', parameter: 'comp1Enabled', action: 'no-change',
      evidence: `400 ms block loudness spans only ${spread.toFixed(1)} dB (threshold 8 dB)`,
      measurements: { spreadDb: spread },
      rationale: 'the take is already even; compressing it would add nothing and cost transients',
    });
  }

  // ── presence: only where the BEAT is covering the vocal ──
  const pc = relationship.presenceCompetition;
  if (!num(pc.vocalMinusBeatDb)) {
    log.record({
      id: 'vocal.presence', target: 'vocal', parameter: 'presenceGainDb', action: 'abstain',
      evidence: `presence competition unavailable (${pc.reason})`, measurements: { presenceCompetition: pc },
    });
  } else if (pc.vocalMinusBeatDb < 0) {
    // The beat devotes more of itself to 2-5 kHz than the vocal does, so the
    // consonants are being covered. Lift the vocal there rather than turning
    // the whole vocal up, which would only make the conflict louder.
    settings.presenceGainDb = log.applyClamped(
      {
        id: 'vocal.presence', target: 'vocal', parameter: 'presenceGainDb', originalValue: 0,
        evidence: `beat holds ${(-pc.vocalMinusBeatDb).toFixed(1)} dB more of its energy in ${pc.region} than the vocal does`,
        measurements: { vocalShareDb: pc.vocalShareDb, beatShareDb: pc.beatShareDb, deltaDb: pc.vocalMinusBeatDb },

        // Structured, not buried in prose. The conflict was measured in
        // 2-5 kHz, but the only processor available is a high shelf, which
        // acts on everything above its corner. Saying "2-5 kHz correction"
        // when a shelf is what ran would misdescribe the deliverable.
        topology: {
          filterType: 'highShelf',
          cornerHz: PRESENCE_SHELF_HZ,
          targetedRangeHz: pc.region,
          actualAffectedRangeHz: `${PRESENCE_SHELF_HZ}-20000`,
          surgical: false,
          mismatch:
            'the measured conflict is band-limited but the applied correction is not; ' +
            'the shelf also lifts sibilance and air that the measurement did not implicate',
        },
        missingCapability: {
          needed: 'bell/peaking filter on the vocal, and dynamic EQ for band-limited correction',
          consequence:
            'a surgical 2-5 kHz correction is not currently possible on the vocal. The shelf is ' +
            'a partial substitute, not an equivalent, and the boost is halved and capped for ' +
            'that reason.',
        },
        rationale:
          'intelligibility is lost to competition in this region, not to the vocal being quiet, ' +
          'so lifting the vocal here beats turning the whole vocal up. Applied with a high shelf ' +
          'because no bell filter exists on this path — see topology and missingCapability.',
      },
      -pc.vocalMinusBeatDb / 2, 0, LIMITS.eqBoostDbMax,
    );
    settings.presenceHz = PRESENCE_SHELF_HZ;
  } else {
    log.record({
      id: 'vocal.presence', target: 'vocal', parameter: 'presenceGainDb', action: 'no-change',
      evidence: `vocal already holds ${pc.vocalMinusBeatDb.toFixed(1)} dB more of ${pc.region} than the beat`,
      measurements: { deltaDb: pc.vocalMinusBeatDb },
      rationale: 'adding presence to a vocal that already leads this region produces harshness',
    });
  }

  // ── saturation: deliberately not automatic ──
  log.record({
    id: 'vocal.saturation', target: 'vocal', parameter: 'saturationAmount', action: 'no-change',
    evidence: 'no measurement distinguishes a vocal that needs harmonic density from one that does not',
    measurements: {},
    rationale:
      'saturation is a taste decision, not a corrective one. Conservative mode does not apply it ' +
      'automatically, because there is no measurement that would justify the amount.',
  });

  return settings;
}

// ── beat rules ──────────────────────────────────────────────────────────────

/**
 * Decide corrective EQ on the beat, from masking against the vocal.
 *
 * This is the operation that makes the two sources coexist rather than merely
 * stacking. A cut on the beat in the band where it is burying the vocal buys
 * intelligibility without making anything louder.
 *
 * Returns EQ bands for ParametricEQ.
 */
function decideBeatEq(beat, relationship, log) {
  const bands = [];
  const masking = relationship.spectralMasking;

  // Recorded first, and unconditionally: the instrumental's low end is the
  // record's foundation, and leaving it alone is a decision Echo makes on every
  // mix, including the ones where it does nothing else to the beat. A lead
  // vocal has almost no content below 200 Hz, so it cannot be masked there;
  // cutting the beat low end would only cost the record its foundation.
  log.record({
    id: 'beat.lowEnd', target: 'beat', parameter: 'eq.<200Hz', action: 'no-change',
    evidence: `beat low-end dominance measured at ${num(beat.lowEndDominanceDb) ? beat.lowEndDominanceDb.toFixed(1) + ' dB' : 'UNAVAILABLE'}`,
    measurements: { lowEndDominanceDb: beat.lowEndDominanceDb },
    rationale:
      'a lead vocal has almost no content below 200 Hz, so it cannot be masked there. ' +
      'Masking analysis therefore starts at 200 Hz and the low end is never a candidate for cutting.',
  });

  if (!masking.worst) {
    log.record({
      id: 'beat.masking', target: 'beat', parameter: 'eq', action: 'abstain',
      evidence: masking.reason || 'no band contains enough vocal content to be considered contested',
      measurements: { bands: masking.bands },
    });
    return bands;
  }

  // Act only on bands where the beat meaningfully out-concentrates the vocal
  // AND the vocal has content to protect. Ranked worst-first, capped.
  const contested = masking.bands
    .filter((b) => b.vocalShareDb > masking.vocalContentThresholdDb && b.competitionDb > 3)
    .sort((a, b) => b.competitionDb - a.competitionDb)
    .slice(0, LIMITS.eqBandsMax);

  if (contested.length === 0) {
    log.record({
      id: 'beat.masking', target: 'beat', parameter: 'eq', action: 'no-change',
      evidence: `worst band ${masking.worst.band} competes by only ${masking.worst.competitionDb.toFixed(1)} dB (threshold 3 dB)`,
      measurements: { worst: masking.worst },
      rationale: 'the beat is not covering the vocal; carving it would damage the arrangement for nothing',
    });
    return bands;
  }

  for (const b of contested) {
    const centre = Math.sqrt(b.loHz * b.hiHz); // geometric centre of the band
    const cut = log.applyClamped(
      {
        id: `beat.masking.${b.band}`, target: 'beat', parameter: `eq.${b.band}.gainDb`, originalValue: 0,
        evidence: `in ${b.band} Hz the beat holds ${b.beatShareDb.toFixed(1)} dB of its energy against the vocal's ${b.vocalShareDb.toFixed(1)} dB`,
        measurements: { competitionDb: b.competitionDb, beatShareDb: b.beatShareDb, vocalShareDb: b.vocalShareDb },
        rationale: 'cutting the beat here clears room for the vocal without raising anything',
      },
      -(b.competitionDb - 3) / 3, -LIMITS.eqCutDbMax, 0,
    );
    if (cut < -0.1) {
      bands.push({ frequency: centre, gainDb: cut, q: 1.2, type: 'peak' });
    }
  }

  return bands;
}

// ── balance rules ───────────────────────────────────────────────────────────

/**
 * Decide the vocal and beat gains going into the mix bus.
 *
 * TARGET_VOCAL_LEAD is the one genre convention in this engine, and it is
 * declared rather than hidden: a lead vocal that sits level with its
 * instrumental is buried, and one 8 LU above it is a karaoke track. The value
 * is the middle of the range where a rap or pop lead normally sits, and it is
 * the first thing to revisit once real records have been through the gauntlet.
 */
const TARGET_VOCAL_LEAD_LU = 3.0;

function decideBalance(vocal, beat, relationship, log, { targetLeadLu = TARGET_VOCAL_LEAD_LU } = {}) {
  const rel = relationship.relativeLoudness;

  if (!num(rel.vocalMinusBeatLu)) {
    log.record({
      id: 'balance.vocalGain', target: 'mixBus', parameter: 'vocalGainDb', action: 'abstain',
      evidence: `relative loudness unavailable (${rel.reason})`,
      measurements: { relativeLoudness: rel },
      rationale: 'a balance decision without a loudness measurement would be a guess about the most audible parameter in the mix',
    });
    return { vocalGainDb: 0, beatGainDb: 0 };
  }

  const needed = targetLeadLu - rel.vocalMinusBeatLu;
  let vocalGainDb = 0;

  if (Math.abs(needed) < 0.5) {
    log.record({
      id: 'balance.vocalGain', target: 'mixBus', parameter: 'vocalGainDb', action: 'no-change',
      evidence: `vocal already sits ${rel.vocalMinusBeatLu.toFixed(1)} LU above the beat (target ${targetLeadLu} LU)`,
      measurements: { vocalMinusBeatLu: rel.vocalMinusBeatLu, targetLu: targetLeadLu },
      rationale: 'within half a decibel of target; moving it would be noise, not a decision',
    });
  } else {
    vocalGainDb = log.applyClamped(
      {
        id: 'balance.vocalGain', target: 'mixBus', parameter: 'vocalGainDb', originalValue: 0,
        evidence: `vocal sits ${rel.vocalMinusBeatLu.toFixed(1)} LU against the beat; target lead is ${targetLeadLu} LU`,
        measurements: {
          vocalLufs: rel.vocalLufs, beatLufs: rel.beatLufs,
          vocalMinusBeatLu: rel.vocalMinusBeatLu, targetLu: targetLeadLu,
        },
        rationale: 'the single most audible mix parameter, set from two independent loudness measurements',
      },
      needed, LIMITS.vocalGainDbMin, LIMITS.vocalGainDbMax,
    );
  }

  // When the vocal alone cannot reach the target (it is capped so a quiet take
  // is not pushed into its own noise floor), the instrumental yields the rest:
  // an engineer lowers the beat rather than leaving the vocal buried. The beat
  // cut is its own recorded decision and has its own limit.
  let beatGainDb = 0;
  const residual = needed - vocalGainDb;
  if (needed > 0 && residual > 0.5) {
    beatGainDb = log.applyClamped(
      {
        id: 'balance.beatShare', target: 'mixBus', parameter: 'beatGainDb', originalValue: 0,
        evidence: `the vocal gain limit (${LIMITS.vocalGainDbMax} dB) leaves ${residual.toFixed(1)} dB of the ${needed.toFixed(1)} dB balance move undone`,
        measurements: { neededDb: needed, vocalGainDb, residualDb: residual, targetLu: targetLeadLu },
        rationale: 'the instrumental yields the remainder so the vocal reaches its target without being pushed past the vocal gain limit',
      },
      -residual, LIMITS.beatGainDbMin, 0,
    );
  }

  // Headroom: measured on the actual sum at the chosen gains, not predicted.
  const headroom = require('./relationship').headroomAfterSum(
    vocal._planes, beat._planes, vocalGainDb, beatGainDb,
  );
  const overBy = headroom.sumPeakDbfs - LIMITS.mixBusPeakCeilingDbfs;

  if (overBy > 0) {
    // Pull BOTH down together so the balance just decided is preserved. Ducking
    // only the beat would silently undo the balance decision.
    const trim = log.applyClamped(
      {
        id: 'balance.headroom', target: 'mixBus', parameter: 'busTrimDb', originalValue: 0,
        evidence: `summed at the chosen balance the mix peaks at ${headroom.sumPeakDbfs.toFixed(2)} dBFS, above the ${LIMITS.mixBusPeakCeilingDbfs} dBFS bus ceiling`,
        measurements: { sumPeakDbfs: headroom.sumPeakDbfs, ceilingDbfs: LIMITS.mixBusPeakCeilingDbfs, wouldClip: headroom.wouldClip },
        rationale: 'the mastering engine needs headroom to work in; both sources move together so the balance is unchanged',
      },
      -overBy, LIMITS.beatGainDbMin, 0,
    );
    vocalGainDb += trim;
    beatGainDb += trim;
  } else {
    log.record({
      id: 'balance.headroom', target: 'mixBus', parameter: 'busTrimDb', action: 'no-change',
      evidence: `summed mix peaks at ${headroom.sumPeakDbfs.toFixed(2)} dBFS, inside the ${LIMITS.mixBusPeakCeilingDbfs} dBFS ceiling`,
      measurements: { sumPeakDbfs: headroom.sumPeakDbfs, ceilingDbfs: LIMITS.mixBusPeakCeilingDbfs },
      rationale: 'headroom is sufficient; trimming would only cost signal-to-noise',
    });
  }

  return { vocalGainDb, beatGainDb };
}

module.exports = {
  DecisionLog,
  decideVocalChain,
  decideBeatEq,
  decideBalance,
  LIMITS,
  TARGET_VOCAL_LEAD_LU,
};
