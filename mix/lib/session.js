// A two-source mixing session: one vocal, one instrumental.
//
// WHAT MAKES THIS REAL RATHER THAN A FAKE
//
// The vocal and the beat are loaded into separate buffers, analysed separately,
// processed by separate DSP instances, and only then summed. At no point is a
// pre-summed stereo file analysed or processed and the result called a mix. If
// the two were summed first, Echo would have no way to lower a beat that is
// covering a vocal, which is the entire operation this milestone exists to
// perform.
//
// STAGE ORDER, AND WHY
//
//   load -> validate -> analyse (independently) -> analyse relationship
//        -> decide -> process vocal -> process beat -> sum to mix bus
//        -> master the bus -> render with latency compensation
//
// Mastering happens strictly after summing. Mastering the vocal, or mastering
// before the sum exists, would be applying programme-level loudness and
// limiting decisions to something that is not the programme.

const path = require('path');
const nativePath = path.join(__dirname, '..', '..', 'native');
const { MasteringEngine, VocalChain, ParametricEQ } = require(
  path.join(nativePath, 'build', 'Release', 'echo-sound-lab.node'),
);
const { readWav, writeWav } = require(path.join(nativePath, 'lib', 'wav.js'));
const { renderCompensated } = require(path.join(nativePath, 'lib', 'render.js'));

const { analyseVocal, analyseBeat } = require('./analysis');
const { analyseRelationship } = require('./relationship');
const { DecisionLog, decideVocalChain, decideBeatEq, decideBalance, LIMITS } = require('./decisions');

/**
 * Load a source and validate it against the session's sample rate.
 *
 * Resampling is NOT performed. There is no resampler in this codebase, and
 * writing one badly would degrade every mix silently. A mismatch is reported as
 * a requirement on the input, which is honest and is also what a professional
 * delivery spec would say.
 */
function loadSource(file, expectedSampleRate = null) {
  const wav = readWav(file);
  if (expectedSampleRate !== null && wav.sampleRate !== expectedSampleRate) {
    throw new Error(
      `sample rate mismatch: ${path.basename(file)} is ${wav.sampleRate} Hz but the session is ` +
      `${expectedSampleRate} Hz. Echo does not resample — supply both files at the same rate.`,
    );
  }
  if (wav.channels > 2) {
    throw new Error(`${path.basename(file)} has ${wav.channels} channels; mono or stereo only`);
  }
  return wav;
}

function applyGain(planes, gainDb) {
  if (gainDb === 0) return planes.map((p) => p);
  const g = Math.pow(10, gainDb / 20);
  return planes.map((p) => {
    const o = new Float32Array(p.length);
    for (let i = 0; i < p.length; i++) o[i] = p[i] * g;
    return o;
  });
}

/** Run a source through its own ParametricEQ instance, one per channel. */
function applyEq(planes, sampleRate, bands) {
  if (!bands.length) return planes.map((p) => p);
  return planes.map((plane) => {
    // A separate instance per channel: filter state must never be shared, or
    // the right channel starts with the left channel's history.
    const eq = new ParametricEQ(sampleRate);
    bands.forEach((b, i) => eq.setBand(i, b));
    return eq.process(plane);
  });
}

/** Run a vocal through its own VocalChain instance, one per channel. */
function applyVocalChain(planes, sampleRate, settings) {
  return planes.map((plane) => {
    const chain = new VocalChain(sampleRate);
    chain.setSettings(settings);
    return chain.process(plane);
  });
}

/**
 * Sum two sources to a stereo mix bus.
 *
 * A mono source is placed at the centre by feeding it to both channels at equal
 * level. The mix runs for the longer of the two sources; neither is trimmed,
 * because trimming would silently discard audio the customer supplied.
 */
function sumToMixBus(vocalPlanes, beatPlanes) {
  const frames = Math.max(vocalPlanes[0].length, beatPlanes[0].length);
  const out = [new Float32Array(frames), new Float32Array(frames)];

  for (let c = 0; c < 2; c++) {
    const v = vocalPlanes[Math.min(c, vocalPlanes.length - 1)];
    const b = beatPlanes[Math.min(c, beatPlanes.length - 1)];
    const o = out[c];
    for (let i = 0; i < frames; i++) {
      o[i] = (i < v.length ? v[i] : 0) + (i < b.length ? b[i] : 0);
    }
  }
  return out;
}

/**
 * Mix and master a vocal against an instrumental.
 *
 * @param {object} opts
 * @param {string} opts.vocalFile
 * @param {string} opts.beatFile
 * @param {number} [opts.targetLufs]   mastering target
 * @param {number} [opts.ceilingDbtp]  limiter ceiling
 * @param {number} [opts.reverbSendDb] / opts.delaySendDb  wet return vs dry vocal, max -6 dB; omitted = off
 * @param {number} [opts.duckDepthDb]  max beat reduction under the vocal, 0..4 dB; 0 = off
 * @param {number} [opts.targetLeadLu] vocal lead over the beat, LU; learned taste, default is the declared convention
 * @returns {{mix: Float32Array[], master: Float32Array[], report: object}}
 */
function mixAndMaster({ vocalFile, beatFile, targetLufs = -14, ceilingDbtp = -1.0, bitDepth = 24, targetLeadLu, duckDepthDb = 0, reverbSendDb, delaySendDb }) {
  // ── 1. load, independently ──
  const vocalWav = loadSource(vocalFile);
  const beatWav = loadSource(beatFile, vocalWav.sampleRate);
  const sampleRate = vocalWav.sampleRate;

  // ── 2. analyse, independently and from separate buffers ──
  const vocal = analyseVocal(vocalWav.planes, sampleRate, vocalFile);
  const beat = analyseBeat(beatWav.planes, sampleRate, beatFile);
  vocal._planes = vocalWav.planes;
  beat._planes = beatWav.planes;

  // ── 3. analyse the relationship between them ──
  const relationship = analyseRelationship(vocal, beat, vocalWav.planes, beatWav.planes);

  // ── 4. decide, from those measurements ──
  const mixLog = new DecisionLog('mix');
  const vocalSettings = decideVocalChain(vocal, relationship, mixLog);
  const beatBands = decideBeatEq(beat, relationship, mixLog);
  const balance = decideBalance(vocal, beat, relationship, mixLog, targetLeadLu === undefined ? {} : { targetLeadLu });

  // ── 5. process each source with its own DSP ──
  const vocalProcessed = applyGain(
    applyVocalChain(vocalWav.planes, sampleRate, vocalSettings),
    balance.vocalGainDb,
  );
  const beatProcessed = applyGain(
    applyEq(beatWav.planes, sampleRate, beatBands),
    balance.beatGainDb,
  );

  // ── 5b. optional: the beat yields a little while the vocal sings ──
  const duck = require('./duck').duckBeat(beatProcessed, vocalProcessed, sampleRate, duckDepthDb);

  // ── 6. sum to the mix bus ──
  // space is added after ducking is keyed, so the duck follows the dry vocal
  const space = require('./space').addSpace(vocalProcessed, sampleRate, { reverbSendDb, delaySendDb });
  const mix = sumToMixBus(space.planes, duck.planes);

  let mixPeak = 0;
  for (const p of mix) for (let i = 0; i < p.length; i++) mixPeak = Math.max(mixPeak, Math.abs(p[i]));
  const mixPeakDbfs = mixPeak > 0 ? 20 * Math.log10(mixPeak) : -Infinity;

  // ── 7. master the mix bus, never the individual sources ──
  const masterLog = new DecisionLog('master');
  const engine = new MasteringEngine(sampleRate);
  engine.setLUFSTarget(targetLufs);
  engine.setLimiterThreshold(ceilingDbtp);

  masterLog.record({
    id: 'master.loudnessTarget', target: 'master', parameter: 'lufsTarget', action: 'apply',
    evidence: `mix bus peaks at ${mixPeakDbfs.toFixed(2)} dBFS before mastering`,
    measurements: { mixPeakDbfs },
    originalValue: null, resultingValue: targetLufs,
    rationale: 'streaming-normalisation target; the mastering engine solves the programme gain to reach it',
  });
  masterLog.record({
    id: 'master.ceiling', target: 'master', parameter: 'limiterThresholdDbfs', action: 'apply',
    evidence: 'ceiling for the limiter stage',
    measurements: {},
    originalValue: null, resultingValue: ceilingDbtp,
    rationale:
      'TruePeakLimiter holds the RECONSTRUCTED peak to this threshold: BS.1770-4 4x detection ' +
      'with a 16x/32-tap refinement, and lookahead gain that cannot overshoot by construction. ' +
      'The verification pass below still measures the rendered file independently rather than ' +
      'trusting that, because the delivery contract is judged by an external meter.',
  });

  // Tone is part of the MASTER stage (the mix bus above stays untouched): nudge the balance toward DRA's own
  // reference, because stems summed raw run boxy in the mids and dark on top.
  // Applied to a copy: the delivered mix bus (returned as `mix`) must stay exactly what the report says.
  const toned = mix.map((plane) => Float32Array.from(plane));
  const toneResult = require('./tone').matchTone(toned, sampleRate);
  masterLog.record({
    id: 'master.tone', target: 'master', parameter: 'toneBalanceDb', action: 'apply',
    evidence: `balance vs overall (low/mid/presence/high): ${['lowDb','midDb','presDb','highDb'].map((k) => toneResult.before[k].toFixed(1)).join(' / ')} dB`,
    measurements: { ...toneResult.before },
    originalValue: null,
    resultingValue: { ...toneResult.after, eqLowDb: toneResult.eqLow, eqMidDb: toneResult.eqMid, eqPresenceDb: toneResult.eqPres, eqHighDb: toneResult.eqHigh, airExciter: toneResult.excite },
    rationale: 'closed-loop, capped correction toward the tonal balance of DRA\'s own rough bounce (his reference), with a harmonic air exciter because EQ cannot add top end the stems do not contain',
  });


  let rendered = renderCompensated(engine, toned, toned[0].length);

  // The mastering stage reshapes tone after the EQ above, so correct against the MASTERED output: measure it,
  // correct what is still off in the pre-master signal, re-render. Bounded to a few passes.
  {
    const tone = require('./tone');
    const toneState = { eqLow: toneResult.eqLow, eqMid: toneResult.eqMid, eqPres: toneResult.eqPres, eqHigh: toneResult.eqHigh, excite: toneResult.excite };
    toneResult.outputPasses = 0;
    for (let pass = 0; pass < 3; pass++) {
      const measured = tone.profile(rendered.planes, sampleRate);
      const gap = Math.max(Math.abs(tone.DEFAULT_TARGET.midDb - measured.midDb), Math.abs(tone.DEFAULT_TARGET.highDb - measured.highDb),
        Math.abs(tone.DEFAULT_TARGET.lowDb - measured.lowDb), Math.abs(tone.DEFAULT_TARGET.presDb - measured.presDb));
      toneResult.afterMaster = measured;
      if (gap < 1.2) break;
      const adj = tone.correctFromProfile(toned, sampleRate, measured, { state: toneState });
      if (!adj.changed) break;
      rendered = renderCompensated(engine, toned, toned[0].length);
      toneResult.outputPasses = pass + 1;
    }
    toneResult.afterMaster = tone.profile(rendered.planes, sampleRate);
    toneResult.eqLow = toneState.eqLow; toneResult.eqMid = toneState.eqMid; toneResult.eqPres = toneState.eqPres; toneResult.eqHigh = toneState.eqHigh; toneResult.excite = toneState.excite;
  }
  masterLog.record({
    id: 'master.toneOutput', target: 'master', parameter: 'masteredToneBalance', action: 'no-change',
    evidence: `mastered output balance (low/mid/presence/high): ${['lowDb','midDb','presDb','highDb'].map((k) => toneResult.afterMaster[k].toFixed(1)).join(' / ')} dB after ${toneResult.outputPasses} correction pass(es)`,
    measurements: { ...toneResult.afterMaster },
    originalValue: null, resultingValue: { eqLowDb: toneResult.eqLow, eqMidDb: toneResult.eqMid, eqPresenceDb: toneResult.eqPres, eqHighDb: toneResult.eqHigh, airExciter: toneResult.excite },
    rationale: 'the mastering stage reshapes tone, so the balance is measured on the mastered output and corrected until it is near the reference',
  });
  let metrics = engine.getMetrics();

  // ── 7b. converge the delivered true peak against an INDEPENDENT meter ──
  //
  // TruePeakLimiter is now a real true-peak limiter — BS.1770-4 4x detection
  // plus a longer 8x refinement — and holds its own detector to the ceiling
  // exactly. Measured against sinusoids whose true peak is analytically known,
  // the detector is accurate to within 0.01 dB on clean material.
  //
  // A residual gap can still appear at an abrupt file boundary, where a step
  // rings and the meter's longer reconstruction sees more of that ringing than
  // the detector does. Lengthening the detector closed almost none of it, so it
  // is a boundary-condition difference rather than a detector-length problem.
  // The delivery contract is judged by the independent meter, so the master
  // must satisfy the judge rather than merely be theoretically correct.
  //
  // The gap is therefore closed by MEASUREMENT, not by a constant: lower the
  // limiter threshold by exactly what the judge reported over, re-render, and
  // measure again. Bounded, because an unbounded loop on a pathological signal
  // would grind; if it does not converge that is reported as a failure rather
  // than accepted.
  const MAX_TRUE_PEAK_PASSES = 4;
  let truePeak = measureRenderedTruePeak(rendered.planes, sampleRate, bitDepth);
  let threshold = ceilingDbtp;
  const passes = [];

  if (!truePeak.available) {
    masterLog.record({
      id: 'master.truePeakCorrection', target: 'master', parameter: 'limiterThresholdDbfs',
      action: 'abstain',
      evidence: `true peak could not be verified independently (${truePeak.reason})`,
      measurements: { echoInternalDbtp: metrics.true_peak_dbfs },
      rationale:
        "Echo's own true-peak metric is not used as a substitute. The delivered true peak is " +
        'unverified, which the validation records as a failure rather than a pass.',
    });
  } else if (truePeak.dbtp <= ceilingDbtp) {
    masterLog.record({
      id: 'master.truePeakCorrection', target: 'master', parameter: 'limiterThresholdDbfs',
      action: 'no-change',
      evidence: `independent meter reads ${truePeak.dbtp.toFixed(2)} dBTP on the ${bitDepth}-bit deliverable, inside the ${ceilingDbtp} dB ceiling`,
      measurements: { measuredDbtp: truePeak.dbtp, requestedCeilingDb: ceilingDbtp },
      rationale: 'the limiter already satisfies the judge; no correction needed',
    });
  } else {
    for (let pass = 0; pass < MAX_TRUE_PEAK_PASSES && truePeak.available && truePeak.dbtp > ceilingDbtp; pass++) {
      const overBy = truePeak.dbtp - ceilingDbtp;
      threshold = Math.max(ceilingDbtp - 6, threshold - overBy);
      passes.push({ pass: pass + 1, measuredDbtp: truePeak.dbtp, overBy, newThresholdDb: threshold });

      engine.reset();
      engine.setLimiterThreshold(threshold);
      rendered = renderCompensated(engine, toned, toned[0].length);
      metrics = engine.getMetrics();
      truePeak = measureRenderedTruePeak(rendered.planes, sampleRate, bitDepth);
    }

    masterLog.record({
      id: 'master.truePeakCorrection', target: 'master', parameter: 'limiterThresholdDbfs',
      action: 'apply',
      evidence:
        `independent meter read ${passes[0].measuredDbtp.toFixed(2)} dBTP on the first render, ` +
        `${passes[0].overBy.toFixed(2)} dB above the ${ceilingDbtp} dB ceiling; converged in ` +
        `${passes.length} pass(es) to ${truePeak.available ? truePeak.dbtp.toFixed(2) : 'UNAVAILABLE'} dBTP`,
      measurements: { passes, echoInternalDbtp: metrics.true_peak_dbfs, bitDepth },
      originalValue: ceilingDbtp, resultingValue: threshold,
      allowedRange: [ceilingDbtp - 6, ceilingDbtp],
      rationale:
        'each pass lowers the threshold by exactly the overshoot the judge reported and re-renders. ' +
        'The amount is measured per programme, never a fixed constant. The limiter itself holds its ' +
        'own true-peak detector to the ceiling exactly; a residual gap indicates boundary ringing ' +
        'the two reconstructions weigh differently, and the judge wins.',
    });
  }

  const verifiedTruePeak = truePeak;

  // ── 8. report ──
  const report = buildReport({
    vocalFile, beatFile, sampleRate, vocal, beat, relationship,
    vocalSettings, beatBands, balance, mixPeakDbfs,
    mixLog, masterLog, metrics, latencySamples: rendered.latency,
    space: space.applied,
    duck: { requestedDepthDb: duckDepthDb, maxReductionDb: duck.maxReductionDb, activeFraction: duck.activeFraction },
    master: rendered.planes, verifiedTruePeak, requestedCeilingDb: ceilingDbtp, bitDepth,
  });

  return { mix, master: rendered.planes, report, sampleRate };
}

/**
 * True peak of a rendered buffer, from ffmpeg's ebur128 rather than Echo's own
 * meter.
 *
 * Echo's internal true-peak figure was measured against ffmpeg at roughly
 * +0.45 dB, and the limiter enforces sample peak rather than true peak, so
 * self-reporting here would certify a ceiling the file does not meet.
 *
 * THE INVARIANT THIS EXISTS TO SATISFY
 *
 *   "The number on the report was measured from the file we actually
 *    delivered."
 *
 * Not "our second meter disagreed with our first one". Whether the two meters
 * agree is a diagnostic, never a pass condition — once Echo's internal meter is
 * fixed they should agree, and that must not be a failure.
 *
 * DELIVERY REPRESENTATION, NOT AN UPSTREAM BUFFER
 *
 * The measurement runs on a file written at the SAME bit depth the customer
 * receives. Measuring a 24-bit temporary while shipping a dithered 16-bit file
 * would certify a rendition nobody is given: dither and requantisation move the
 * peak. The bit depth used is returned so the report can state it.
 */
const TRUE_PEAK_SOURCE_INDEPENDENT = 'independent_final_render';
const TRUE_PEAK_SOURCE_UNAVAILABLE = 'unavailable';

function measureRenderedTruePeak(planes, sampleRate, bitDepth) {
  const os = require('os');
  const fs = require('fs');
  const measure = require(path.join(__dirname, '..', '..', 'gauntlet', 'lib', 'measure.js'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-tp-'));
  const tmp = path.join(dir, 'deliverable.wav');
  try {
    writeWav(tmp, planes, sampleRate, bitDepth);
    const l = measure.loudness(tmp);
    if (!l.available || typeof l.truePeakDbfs !== 'number') {
      return {
        available: false,
        source: TRUE_PEAK_SOURCE_UNAVAILABLE,
        reason: l.reason || 'meter returned no true-peak value',
        measuredAtBitDepth: bitDepth,
      };
    }
    return {
      available: true,
      source: TRUE_PEAK_SOURCE_INDEPENDENT,
      dbtp: l.truePeakDbfs,
      integratedLufs: l.integratedLufs,
      measuredAtBitDepth: bitDepth,
    };
  } catch (err) {
    // An unwritable or malformed render is a validation failure, not a reason
    // to fall back to Echo's own number.
    return {
      available: false,
      source: TRUE_PEAK_SOURCE_UNAVAILABLE,
      reason: `could not write or read the deliverable for measurement: ${err.message}`,
      measuredAtBitDepth: bitDepth,
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Pass/fail verdict on the delivered true peak.
 *
 * Three outcomes, and only one of them is a pass:
 *   PASS   independently measured from the deliverable, and inside the ceiling
 *   FAIL   independently measured, and over the ceiling
 *   FAIL   could not be measured independently
 *
 * The third is deliberately a FAIL rather than a third state. "We could not
 * check" must never be readable as "it was fine", and Echo's own metric is not
 * an acceptable substitute.
 */
function truePeakVerdict(verified, ceilingDb) {
  if (!verified.available) {
    return {
      pass: false,
      reason: `true peak could not be verified independently: ${verified.reason}`,
      source: verified.source,
    };
  }
  const withinCeiling = verified.dbtp <= ceilingDb + 0.05;
  return {
    pass: withinCeiling,
    reason: withinCeiling
      ? `independently measured at ${verified.dbtp.toFixed(2)} dBTP on the ${verified.measuredAtBitDepth}-bit deliverable, inside the ${ceilingDb} dB ceiling`
      : `independently measured at ${verified.dbtp.toFixed(2)} dBTP on the ${verified.measuredAtBitDepth}-bit deliverable, ABOVE the ${ceilingDb} dB ceiling`,
    source: verified.source,
  };
}

/** Strip the internal buffers before a measurement block goes into the report. */
function publicMeasurements(m) {
  const out = {};
  for (const [k, v] of Object.entries(m)) {
    if (k.startsWith('_')) continue;
    out[k] = v;
  }
  return out;
}

function buildReport(ctx) {
  const measure = require(path.join(__dirname, '..', '..', 'gauntlet', 'lib', 'measure.js'));

  let masterPeak = 0;
  for (const p of ctx.master) for (let i = 0; i < p.length; i++) masterPeak = Math.max(masterPeak, Math.abs(p[i]));

  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    inputs: {
      vocal: ctx.vocalFile,
      beat: ctx.beatFile,
      sampleRate: ctx.sampleRate,
      note: 'independent sources; no source separation was performed and none is required',
    },

    vocalAnalysis: publicMeasurements(ctx.vocal),
    beatAnalysis: publicMeasurements(ctx.beat),
    relationshipAnalysis: ctx.relationship,

    mixDecisions: ctx.mixLog.decisions,
    masterDecisions: ctx.masterLog.decisions,

    // The parameters actually handed to the DSP. Kept alongside the decisions
    // so the two can be checked against each other — a report that disagreed
    // with the DSP state would be worse than no report.
    appliedProcessing: {
      vocalChainSettings: ctx.vocalSettings,
      beatEqBands: ctx.beatBands,
      vocalGainDb: ctx.balance.vocalGainDb,
      beatGainDb: ctx.balance.beatGainDb,
      beatDuck: ctx.duck,
      vocalSpace: ctx.space,
      masteringLatencySamples: ctx.latencySamples,
    },

    technicalValidation: {
      mixBusPeakDbfs: ctx.mixPeakDbfs,
      mixBusWithinCeiling: ctx.mixPeakDbfs <= LIMITS.mixBusPeakCeilingDbfs,
      masterSamplePeakDbfs: masterPeak > 0 ? 20 * Math.log10(masterPeak) : -Infinity,
      masterIntegratedLufs: ctx.metrics.integrated_lufs,
      masterLoudnessRangeLu: ctx.metrics.loudness_range,

      // Authoritative figure, from the independent meter. Echo's own number is
      // recorded beside it precisely so the disagreement stays visible.
      masterTruePeakDbtp: ctx.verifiedTruePeak.available ? ctx.verifiedTruePeak.dbtp : 'UNAVAILABLE',
      requestedCeilingDb: ctx.requestedCeilingDb,

      // PROVENANCE. The contract is that the reported figure was measured from
      // the file the customer actually receives — not that it disagrees with
      // anything. When Echo's internal meter is eventually fixed the two will
      // agree, and that must remain a pass.
      truePeakMeasurementSource: ctx.verifiedTruePeak.source,
      truePeakMeasuredAtBitDepth: ctx.verifiedTruePeak.measuredAtBitDepth,
      truePeakUnavailableReason: ctx.verifiedTruePeak.available ? null : ctx.verifiedTruePeak.reason,

      truePeakWithinCeiling: ctx.verifiedTruePeak.available
        ? ctx.verifiedTruePeak.dbtp <= ctx.requestedCeilingDb + 0.05
        : 'UNVERIFIED',

      // Diagnostic only. Never a pass/fail input, in either direction.
      echoInternalTruePeakDbfs: ctx.metrics.true_peak_dbfs,
      echoInternalTruePeakNote:
        'diagnostic only. Agreement or disagreement with the independent measurement is not a ' +
        'pass condition; the independent measurement is authoritative either way.',
      limiterNote:
        'DSP::TruePeakLimiter is a true-peak limiter: BS.1770-4 4x detection with an 8x/32-tap ' +
        'refinement, lookahead gain that cannot overshoot by construction, and linked stereo. It ' +
        'previously detected SAMPLE peak only and shipped masters up to 2.5 dB over the ceiling. ' +
        'MasteringEngine.getMetrics().true_peak_dbfs is a separate, older metering path and is ' +
        'still only a diagnostic here; the delivered figure above comes from the independent meter.',
      nonFiniteInputCount: ctx.metrics.non_finite_input_count,
      clipping: measure.clippingRuns(ctx.master),
      latencyCompensated: true,
      conservativeModeLimits: LIMITS,

      // Explicit verdict, so "we could not measure it" can never read as "it
      // passed". An unverifiable deliverable fails validation.
      truePeakValidation: truePeakVerdict(ctx.verifiedTruePeak, ctx.requestedCeilingDb),
    },

    qualityClaim: {
      commerciallyCertified: false,
      note:
        'This report describes what was measured and what was done. It says nothing about whether ' +
        'the result sounds good. Quality requires a level-matched blind listening test on real ' +
        'music via the gauntlet; no such evidence exists.',
    },
  };
}

module.exports = {
  mixAndMaster,
  measureRenderedTruePeak,
  truePeakVerdict,
  TRUE_PEAK_SOURCE_INDEPENDENT,
  TRUE_PEAK_SOURCE_UNAVAILABLE,
  loadSource,
  sumToMixBus,
  applyGain,
  applyEq,
  applyVocalChain,
  writeWav,
};
