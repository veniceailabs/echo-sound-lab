// What is each vocal stem FOR?
//
// The previous run summed lead, doubles, high-tone hooks and adlibs flat and
// called the result "the vocal". No engineer does that. A double sits under its
// lead; an adlib answers a phrase rather than competing with it; a printed
// effects return is not a performance at all. Until Echo can tell these apart,
// it is balancing an object it does not understand.
//
// WHAT THIS IS NOT
//
// It is not a classifier that always produces an answer. Most of the evidence
// available here is circumstantial, and the honest output for an ambiguous stem
// is AMBIGUOUS. A confidently wrong role is worse than no role: it causes a
// deliberate level move in the wrong direction.
//
// NAMING IS SUPPORTING EVIDENCE ONLY. "Hook echo_1.wav" is a strong hint and it
// is used as one, but never as sole proof -- a file called "adlibs" that
// behaves like a lead is a mislabelled export, and the audio wins.

const ROLE = {
  LEAD: 'LEAD',
  LEAD_DOUBLE: 'LEAD_DOUBLE',
  HARMONY: 'HARMONY',
  BACKGROUND: 'BACKGROUND',
  LEAD_SECTION: 'LEAD_SECTION',
  ADLIB: 'ADLIB',
  STACK: 'STACK',
  EFFECTS_PRINT: 'EFFECTS_PRINT',
  ALTERNATE_TAKE: 'ALTERNATE_TAKE',
  AMBIGUOUS: 'AMBIGUOUS',
  UNKNOWN: 'UNKNOWN',
};

const FRAME_MS = 20;

function mono(planes) {
  if (planes.length === 1) return planes[0];
  const n = planes[0].length;
  const o = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (const p of planes) s += p[i];
    o[i] = s / planes.length;
  }
  return o;
}

/** Short-term RMS envelope in dB, one value per 20 ms frame. */
function envelopeDb(x, sampleRate) {
  const hop = Math.max(1, Math.round((FRAME_MS / 1000) * sampleRate));
  const frames = Math.floor(x.length / hop);
  const env = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let s = 0;
    const start = f * hop;
    for (let i = start; i < start + hop; i++) s += x[i] * x[i];
    const rms = Math.sqrt(s / hop);
    env[f] = rms > 1e-9 ? 20 * Math.log10(rms) : -120;
  }
  return { env, hop };
}

/**
 * Which frames contain performance.
 *
 * Relative to the stem's own loud frames, not an absolute threshold: a quiet
 * background vocal is still "active" where it sings. 35 dB below its own 95th
 * percentile is well under any real vocal's dynamic range and comfortably above
 * bleed and noise floor.
 */
function activityMask(env) {
  const sorted = Array.from(env).filter((v) => v > -119).sort((a, b) => a - b);
  if (sorted.length === 0) return { mask: new Uint8Array(env.length), activeRatio: 0, referenceDb: -120 };
  const p95 = sorted[Math.floor(sorted.length * 0.95)];
  const threshold = p95 - 35;
  const raw = new Uint8Array(env.length);
  for (let i = 0; i < env.length; i++) if (env[i] > threshold) raw[i] = 1;

  // Bridge short gaps. Without this, the pauses between words split a sung
  // phrase into a dozen tiny runs, and run length -- the evidence that tells a
  // hook from an adlib -- becomes meaningless. Every real gate has a hold time
  // for exactly this reason. 300 ms is longer than the gap between syllables
  // and shorter than the gap between phrases.
  const HOLD_FRAMES = Math.round(300 / FRAME_MS);
  const mask = new Uint8Array(env.length);
  mask.set(raw);
  let lastActive = -1;
  for (let i = 0; i < raw.length; i++) {
    if (!raw[i]) continue;
    if (lastActive >= 0 && i - lastActive <= HOLD_FRAMES) {
      for (let k = lastActive + 1; k < i; k++) mask[k] = 1;
    }
    lastActive = i;
  }
  let active = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i]) active++;
  return { mask, activeRatio: active / env.length, referenceDb: p95, thresholdDb: threshold, holdMs: 300 };
}

/**
 * How long are the continuous stretches of performance?
 *
 * This is what separates a hook from an adlib, and the first version had no
 * way to tell them apart: both are "sparse and outside the verse". A hook sings
 * whole sections in multi-second runs at lead level; an adlib throws short
 * bursts between phrases. Without run length, every hook was being demoted to
 * an adlib and would have been mixed several dB too low.
 */
function runStats(mask, frameMs) {
  const runs = [];
  let cur = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i]) cur++;
    else if (cur > 0) { runs.push(cur); cur = 0; }
  }
  if (cur > 0) runs.push(cur);
  if (runs.length === 0) return { meanRunSec: 0, longestRunSec: 0, runs: 0 };
  const mean = runs.reduce((a, b) => a + b, 0) / runs.length;
  return {
    meanRunSec: (mean * frameMs) / 1000,
    longestRunSec: (Math.max(...runs) * frameMs) / 1000,
    runs: runs.length,
  };
}

/** Fraction of a's active frames that are also active in b. */
function overlapRatio(maskA, maskB) {
  const n = Math.min(maskA.length, maskB.length);
  let a = 0; let both = 0;
  for (let i = 0; i < n; i++) {
    if (maskA[i]) { a++; if (maskB[i]) both++; }
  }
  return a > 0 ? both / a : 0;
}

/** Coarse spectrum via Goertzel on log-spaced bands — no FFT dependency. */
function bandEnergies(x, sampleRate) {
  const bands = [120, 250, 500, 1000, 2000, 4000, 8000, 12000];
  const out = new Array(bands.length).fill(0);
  const N = Math.min(x.length, sampleRate * 20);
  const step = Math.max(1, Math.floor(N / (sampleRate * 4)));
  for (let bi = 0; bi < bands.length; bi++) {
    const w = (2 * Math.PI * bands[bi]) / sampleRate;
    const c = 2 * Math.cos(w);
    let s0 = 0; let s1 = 0; let s2 = 0;
    for (let i = 0; i < N; i += step) {
      s0 = x[i] + c * s1 - s2; s2 = s1; s1 = s0;
    }
    out[bi] = Math.max(1e-12, s1 * s1 + s2 * s2 - c * s1 * s2);
  }
  const total = out.reduce((a, b) => a + b, 0);
  return out.map((v) => v / total);
}

/**
 * Cosine similarity of log-spectra, in [0, 1].
 *
 * The first version returned an unbounded mean log-ratio whose real values on
 * this material ran 2.4-3.0, against a threshold of 0.35 -- so the "similar
 * spectrum" branch could never fire and every supporting vocal was labelled
 * HARMONY. A bounded measure is checkable against real numbers instead of
 * guessed ones.
 */
function spectralSimilarity(a, b) {
  const la = a.map((v) => Math.log(Math.max(v, 1e-9)));
  const lb = b.map((v) => Math.log(Math.max(v, 1e-9)));
  const ma = la.reduce((x, y) => x + y, 0) / la.length;
  const mb = lb.reduce((x, y) => x + y, 0) / lb.length;
  let num = 0; let da = 0; let db = 0;
  for (let i = 0; i < la.length; i++) {
    const x = la[i] - ma; const y = lb[i] - mb;
    num += x * y; da += x * x; db += y * y;
  }
  const d = Math.sqrt(da * db);
  return d > 1e-12 ? (num / d + 1) / 2 : 0.5;
}

/**
 * How wet is this stem?
 *
 * A printed reverb/delay tail keeps energy after the performance stops. So:
 * look at frames just after an active-to-inactive transition. A dry vocal drops
 * fast; a wet one decays. This is an indicator, not a reverb estimator, and it
 * is reported as such.
 */
function wetnessIndicator(env, mask) {
  let tails = 0;
  let sumDecay = 0;
  for (let i = 1; i < mask.length - 8; i++) {
    if (!(mask[i] && !mask[i + 1])) continue;
    // The window must stay silent. If the singer comes back in within 120 ms
    // this is not a tail at all, and measuring it produced NEGATIVE "decay" --
    // energy rising after a phrase -- which the first version then read as
    // wetness. A dry stem was being called a printed effect because the vocal
    // was busy, which is exactly backwards.
    let stillQuiet = true;
    for (let k = i + 1; k <= i + 6; k++) if (mask[k]) { stillQuiet = false; break; }
    if (!stillQuiet) continue;
    const atEnd = env[i];
    const after = env[i + 6];               // 120 ms later
    if (atEnd > -100 && after > -119) {
      sumDecay += atEnd - after;
      tails++;
    }
  }
  if (tails < 4) return { dropDb: null, tails, confidence: 0 };
  const dropDb = sumDecay / tails;
  return { dropDb, tails, confidence: Math.min(1, tails / 20) };
}

function correlation(a, b) {
  const n = Math.min(a.length, b.length);
  let sab = 0; let saa = 0; let sbb = 0;
  for (let i = 0; i < n; i++) { sab += a[i] * b[i]; saa += a[i] * a[i]; sbb += b[i] * b[i]; }
  const d = Math.sqrt(saa * sbb);
  return d > 1e-20 ? sab / d : 0;
}

function nameHint(name) {
  const n = name.toLowerCase();
  if (/\b(echo|verb|reverb|delay|dub|wet|print|return|fx)\b/.test(n)) return ROLE.EFFECTS_PRINT;
  if (/adlib|ad-lib|ad lib|throw|whisper/.test(n)) return ROLE.ADLIB;
  if (/double|dbl/.test(n)) return ROLE.LEAD_DOUBLE;
  if (/harm|harmony/.test(n)) return ROLE.HARMONY;
  if (/\bbg\b|background|bgv/.test(n)) return ROLE.BACKGROUND;
  if (/stack/.test(n)) return ROLE.STACK;
  if (/take\s*\d|alt|comp\d/.test(n)) return ROLE.ALTERNATE_TAKE;
  if (/lead|\bld\b|verse|hook|sing|main|intro|outro/.test(n)) return ROLE.LEAD;
  return null;
}

function round(v, dp = 2) {
  if (v === null || !Number.isFinite(v)) return null;
  const m = Math.pow(10, dp);
  return Math.round(v * m) / m;
}

/**
 * Measure every stem, then reason about roles relative to the chosen lead.
 *
 * Order matters: the lead is identified first, because every other role is
 * defined by its relationship to the lead rather than in isolation.
 */
function classifyVocalRoles(sources, sampleRate) {
  const feats = sources.map((s) => {
    const m = mono(s.planes);
    const { env, hop } = envelopeDb(m, sampleRate);
    const act = activityMask(env);
    const spec = bandEnergies(m, sampleRate);
    const wet = wetnessIndicator(env, act.mask);
    const runs = runStats(act.mask, FRAME_MS);
    let peak = 0;
    let sumSq = 0;
    let activeSumSq = 0;
    let activeCount = 0;
    for (let i = 0; i < m.length; i++) {
      const a = Math.abs(m[i]);
      if (a > peak) peak = a;
      sumSq += m[i] * m[i];
      const f = Math.floor(i / hop);
      if (act.mask[f]) { activeSumSq += m[i] * m[i]; activeCount++; }
    }
    const rmsDb = sumSq > 0 ? 10 * Math.log10(sumSq / m.length) : -120;
    const activeRmsDb = activeCount > 0 ? 10 * Math.log10(activeSumSq / activeCount) : -120;
    return {
      name: s.name, file: s.file, channels: s.channels, planes: s.planes,
      env, mask: act.mask, activeRatio: act.activeRatio,
      spectrum: spec, wetness: wet, runs,
      peakDbfs: peak > 0 ? 20 * Math.log10(peak) : -120,
      rmsDbfs: rmsDb, activeRmsDbfs: activeRmsDb,
      nameHint: nameHint(s.name),
    };
  });

  // ── the lead ──────────────────────────────────────────────────────────────
  // The stem that carries the song: present for most of it, loud when present,
  // and dry. Coverage is weighted hardest because a lead that is absent for
  // most of the record is not a lead whatever its level.
  let lead = null;
  let leadScore = -Infinity;
  for (const f of feats) {
    const coverage = f.activeRatio;
    const level = f.activeRmsDbfs;
    const dryBonus = f.wetness.dropDb !== null && f.wetness.dropDb > 12 ? 2 : 0;  // decays fast = dry
    const nameBonus = f.nameHint === ROLE.LEAD ? 2 : (f.nameHint === ROLE.EFFECTS_PRINT ? -6 : 0);
    // Phrase length matters as much as coverage. An adlib stem can be active
    // across the whole record in short throws and still not be the lead --
    // which is exactly what happened on Sunshine, where coverage alone elected
    // the adlibs. A lead sustains long phrases.
    const phraseBonus = Math.min(6, f.runs.meanRunSec);
    const score = coverage * 14 + (level + 40) * 0.4 + phraseBonus * 1.5 + dryBonus + nameBonus;
    f._leadScore = round(score);
    if (score > leadScore) { leadScore = score; lead = f; }
  }

  // Is the lead actually distinguishable, or did two stems tie? A tie means the
  // choice is arbitrary, and an arbitrary lead poisons every role beneath it.
  const scores = feats.map((f) => f._leadScore).sort((a, b) => b - a);
  const leadMargin = scores.length > 1 ? scores[0] - scores[1] : Infinity;

  // ── section leads ─────────────────────────────────────────────────────────
  // A hook is lead material for a section the verse is absent from. Electing
  // these BEFORE classifying the rest matters: a hook double is a double of the
  // hook, and comparing it to the verse instead can only ever produce
  // AMBIGUOUS -- which is what the first version did.
  const sectionLeads = [];
  for (const f of feats) {
    if (f === lead) continue;
    const overlap = overlapRatio(f.mask, lead.mask);
    const level = f.activeRmsDbfs - lead.activeRmsDbfs;
    if (f.runs.meanRunSec >= 1.5 && overlap < 0.5 && level > -8) sectionLeads.push(f);
  }
  const leadFamily = [lead, ...sectionLeads];

  /** The lead-family stem this one is most plausibly supporting. */
  function referenceFor(f) {
    let best = lead;
    let bestOverlap = -1;
    for (const cand of leadFamily) {
      if (cand === f) continue;
      const o = overlapRatio(f.mask, cand.mask);
      if (o > bestOverlap) { bestOverlap = o; best = cand; }
    }
    return { ref: best, overlap: bestOverlap };
  }

  const results = feats.map((f) => {
    const evidence = {
      activeRatio: round(f.activeRatio, 3),
      activeRmsDbfs: round(f.activeRmsDbfs),
      peakDbfs: round(f.peakDbfs),
      wetnessDropDb: round(f.wetness.dropDb),
      wetnessTails: f.wetness.tails,
      meanRunSec: round(f.runs.meanRunSec, 2),
      longestRunSec: round(f.runs.longestRunSec, 2),
      activeRuns: f.runs.runs,
      nameHint: f.nameHint,
      leadScore: f._leadScore,
    };

    if (f === lead) {
      const conf = leadMargin > 3 ? 0.85 : 0.55;
      return {
        name: f.name, role: ROLE.LEAD, confidence: conf,
        evidence: { ...evidence, leadMargin: round(leadMargin) },
        reason: leadMargin > 3
          ? `highest coverage (${round(f.activeRatio * 100, 1)}% of the song) at ${round(f.activeRmsDbfs)} dBFS when active`
          : `nominally the lead, but only ${round(leadMargin)} points clear of the next stem — the choice is weakly supported`,
        relativeToLead: null,
      };
    }

    if (sectionLeads.includes(f)) {
      const overlapL = overlapRatio(f.mask, lead.mask);
      const levelL = f.activeRmsDbfs - lead.activeRmsDbfs;
      return {
        name: f.name, role: ROLE.LEAD_SECTION, confidence: 0.65,
        evidence: {
          ...evidence,
          overlapWithLead: round(overlapL, 3),
          levelVsLeadDb: round(levelL),
        },
        reason: `sings in long runs (mean ${round(f.runs.meanRunSec, 2)} s, longest ${round(f.runs.longestRunSec, 2)} s) where the lead is absent (${round(overlapL * 100)}% overlap), at ${round(levelL)} dB relative to the lead — lead material for another section, such as a hook`,
        supports: lead.name,
        relativeToLead: round(levelL),
      };
    }

    const { ref, overlap: refOverlap } = referenceFor(f);
    const corr = correlation(f.env, ref.env);
    const overlapWithLead = refOverlap;
    const specSim = spectralSimilarity(f.spectrum, ref.spectrum);
    const levelVsLead = f.activeRmsDbfs - ref.activeRmsDbfs;
    Object.assign(evidence, {
      comparedAgainst: ref.name,
      envelopeCorrelationWithReference: round(corr, 3),
      overlapWithReference: round(overlapWithLead, 3),
      spectralSimilarityToReference: round(specSim, 3),
      levelVsReferenceDb: round(levelVsLead),
    });

    let role = ROLE.AMBIGUOUS;
    let confidence = 0.3;
    let reason = 'evidence does not clearly separate this from neighbouring roles';

    // Wet means energy LINGERS: a small positive decay over a silent window.
    // A large decay is dry. A non-positive figure means the measurement found
    // no usable tail and must not be read as evidence of anything.
    const veryWet = f.wetness.dropDb !== null
      && f.wetness.dropDb > 0 && f.wetness.dropDb < 6
      && f.wetness.confidence > 0.3;

    if (veryWet && (f.nameHint === ROLE.EFFECTS_PRINT || f.wetness.dropDb < 4)) {
      role = ROLE.EFFECTS_PRINT;
      confidence = f.nameHint === ROLE.EFFECTS_PRINT ? 0.8 : 0.6;
      reason = `energy decays only ${round(f.wetness.dropDb)} dB in the 120 ms after phrases end (${f.wetness.tails} tails) — a printed effect tail, not a dry performance`;
    } else if (f.runs.meanRunSec >= 1.5 && overlapWithLead < 0.5 && levelVsLead > -8) {
      // Sings whole sections the lead is absent for, in long runs, at lead-like
      // level. That is a hook or a second section lead -- NOT an adlib. Mixing
      // it as an adlib would bury the chorus.
      role = ROLE.LEAD_SECTION;
      confidence = 0.65;
      reason = `sings in long runs (mean ${round(f.runs.meanRunSec, 2)} s, longest ${round(f.runs.longestRunSec, 2)} s) where the lead is absent (${round(overlapWithLead * 100)}% overlap), at ${round(levelVsLead)} dB relative to the lead — lead material for another section, such as a hook`;
    } else if (f.activeRatio < 0.25 && f.runs.meanRunSec < 1.5) {
      role = ROLE.ADLIB;
      confidence = f.nameHint === ROLE.ADLIB ? 0.8 : 0.6;
      reason = `short bursts (mean run ${round(f.runs.meanRunSec, 2)} s) covering ${round(f.activeRatio * 100, 1)}% of the song, mostly outside the lead's phrases (${round(overlapWithLead * 100)}% overlap) — answers the lead rather than competing`;
    } else if (corr > 0.75 && overlapWithLead > 0.7 && specSim >= 0.9) {
      role = ROLE.LEAD_DOUBLE;
      confidence = 0.7;
      reason = `tracks ${ref.name} closely (envelope correlation ${round(corr, 3)}, ${round(overlapWithLead * 100)}% overlap, spectral similarity ${round(specSim, 3)}) — a double of that part`;
    } else if (corr > 0.5 && overlapWithLead > 0.6 && specSim < 0.9) {
      role = ROLE.HARMONY;
      confidence = 0.55;
      reason = `sings with ${ref.name} (${round(overlapWithLead * 100)}% overlap) but with a different spectral shape (similarity ${round(specSim, 3)}) — harmony rather than double`;
    } else if (overlapWithLead > 0.6 && levelVsLead < -6) {
      role = f.nameHint === ROLE.STACK ? ROLE.STACK : ROLE.BACKGROUND;
      confidence = 0.5;
      reason = `overlaps ${ref.name} but sits ${round(levelVsLead)} dB below it — a supporting layer`;
    } else if (corr > 0.9 && Math.abs(levelVsLead) < 3) {
      role = ROLE.ALTERNATE_TAKE;
      confidence = 0.45;
      reason = `behaves like the lead at a similar level (correlation ${round(corr, 3)}) — possibly an alternate take of the same part`;
    }

    // Naming disagreement is recorded, never silently resolved.
    // LEAD and LEAD_SECTION are the same family; a file called "Hook" landing
    // as LEAD_SECTION is agreement, not conflict.
    const sameFamily = (a, b) => (a === ROLE.LEAD && b === ROLE.LEAD_SECTION)
      || (a === ROLE.LEAD_SECTION && b === ROLE.LEAD);
    let nameConflict = null;
    if (f.nameHint && f.nameHint !== role && !sameFamily(f.nameHint, role)) {
      nameConflict = `filename suggests ${f.nameHint}, audio suggests ${role}`;
      confidence = Math.max(0.25, confidence - 0.15);
    }

    if (confidence < 0.4) {
      return {
        name: f.name, role: ROLE.AMBIGUOUS, confidence: round(confidence, 2), evidence,
        reason: `${reason}${nameConflict ? '; ' + nameConflict : ''}`,
        proposedRole: role,
        supports: ref.name,
        relativeToLead: round(levelVsLead),
      };
    }

    return {
      name: f.name, role, confidence: round(confidence, 2), evidence, reason,
      nameConflict, relativeToLead: round(levelVsLead),
    };
  });

  return {
    lead: lead ? lead.name : null,
    leadConfidence: leadMargin > 3 ? 0.85 : 0.55,
    leadMargin: round(leadMargin),
    roles: results,
    features: feats.map((f) => ({ name: f.name, activeRatio: round(f.activeRatio, 3), activeRmsDbfs: round(f.activeRmsDbfs) })),
    notMeasured: {
      pitchRelationship: 'no pitch tracker exists; harmony intervals are inferred from spectral shape, not from detected pitch',
      stereoPosition: 'stems arrive mono or as separate L/R files; no pan position is recoverable',
      lyricContent: 'no speech recognition; phrase identity is inferred from envelope timing only',
    },
  };
}

module.exports = { classifyVocalRoles, ROLE };
