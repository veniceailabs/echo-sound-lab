// Blind comparison: randomised labelling and the scoring sheet.
//
// The evaluator must not know which file is the raw source, which is Echo, and
// which is a human reference. Knowing biases the answer, and the pay question in
// particular is worthless if the evaluator knows they are grading their own
// software.
//
// The mapping is written to a SEPARATE file from the scoring sheet so the sheet
// can be opened, and the audio auditioned, without revealing the assignment.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const LABELS = ['A', 'B', 'C', 'D', 'E'];

/**
 * The scoring dimensions. A consistent scale across all of them, plus free
 * text, plus the question that actually decides whether this is a business.
 */
const SCORE_FIELDS = [
  { key: 'overallPreference', prompt: 'Overall preference' },
  { key: 'vocalClarity', prompt: 'Vocal clarity' },
  { key: 'vocalInstrumentBalance', prompt: 'Vocal / instrument balance' },
  { key: 'lowEndControl', prompt: 'Low-end control' },
  { key: 'harshness', prompt: 'Freedom from harshness' },
  { key: 'dynamics', prompt: 'Dynamics' },
  { key: 'punchTransients', prompt: 'Punch / transients' },
  { key: 'stereoImage', prompt: 'Stereo image' },
  { key: 'depth', prompt: 'Depth' },
  { key: 'musicality', prompt: 'Musicality' },
  { key: 'translation', prompt: 'Translation confidence (phone, car, earbuds)' },
];

const SCALE = {
  min: 1,
  max: 5,
  description: '1 = poor, 3 = acceptable, 5 = excellent. Leave null if not assessed.',
};

/**
 * The mandatory question. Deliberately binary and about money, because a
 * five-point aesthetic score is easy to be generous with and "would you pay"
 * is not.
 */
const PAY_QUESTION = {
  key: 'wouldPay',
  prompt: 'Would you pay for this result as a finished record?',
  type: 'yes/no/unsure',
  required: true,
};

/**
 * Assign randomised labels to a set of comparison files.
 *
 * @param {Array<{role: string, comparisonFile: string}>} entries
 *        role is 'RAW' | 'ECHO' | 'REFERENCE' — never shown to the evaluator.
 * @param {string} seed Optional, for reproducible ordering in tests.
 */
function assignBlindLabels(entries, seed = null) {
  const order = entries.map((e, i) => ({ e, i }));

  // Deterministic when seeded, cryptographically random otherwise. A seeded
  // shuffle is for tests only; a real evaluation must not be predictable.
  if (seed !== null) {
    let h = 0;
    for (const ch of String(seed)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    const rnd = () => {
      h = (h * 1103515245 + 12345) >>> 0;
      return h / 0xffffffff;
    };
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
  } else {
    for (let i = order.length - 1; i > 0; i--) {
      const j = crypto.randomInt(0, i + 1);
      [order[i], order[j]] = [order[j], order[i]];
    }
  }

  return order.map((o, idx) => ({
    label: LABELS[idx],
    role: o.e.role,
    comparisonFile: o.e.comparisonFile,
  }));
}

/**
 * Write the evaluator's sheet (no roles) and the key (roles) separately.
 */
function writeBlindSet(assignment, outDir, testId) {
  const sheetPath = path.join(outDir, `${testId}_SCORESHEET.json`);
  const keyPath = path.join(outDir, `${testId}_KEY.json`);

  // The level-matched files are named after their role, so auditioning them
  // directly would defeat the blinding. Copy each to a neutral, label-named
  // file and point the evaluator only at those.
  const blinded = assignment.map((a) => {
    const dest = path.join(outDir, `${testId}_${a.label}.wav`);
    fs.copyFileSync(a.comparisonFile, dest);
    return { ...a, blindFile: dest };
  });

  const sheet = {
    testId,
    instructions: [
      'Audition each labelled file. Do not inspect filenames beyond the label.',
      'All files are level-matched, so do not choose one because it sounds louder.',
      'Score every dimension you feel able to judge; leave others null.',
      'Answer the pay question for every file. It is required.',
    ],
    scale: SCALE,
    scoreFields: SCORE_FIELDS.map((f) => f.key),
    entries: blinded.map((a) => ({
      label: a.label,
      file: path.basename(a.blindFile),
      scores: Object.fromEntries(SCORE_FIELDS.map((f) => [f.key, null])),
      [PAY_QUESTION.key]: null,
      notes: '',
    })),
    completedBy: null,
    completedAt: null,
  };

  const key = {
    testId,
    warning: 'Do not open before scoring. Contains the label-to-role mapping.',
    mapping: blinded.map((a) => ({
      label: a.label,
      role: a.role,
      blindFile: a.blindFile,
      comparisonFile: a.comparisonFile,
    })),
  };

  fs.writeFileSync(sheetPath, JSON.stringify(sheet, null, 2));
  fs.writeFileSync(keyPath, JSON.stringify(key, null, 2));
  return { sheetPath, keyPath };
}

/**
 * Join a completed sheet to its key.
 *
 * Refuses to unblind a sheet that has not been filled in, so results cannot be
 * accidentally read back before anyone has actually listened.
 */
function unblind(sheetPath, keyPath) {
  const sheet = JSON.parse(fs.readFileSync(sheetPath, 'utf8'));
  const key = JSON.parse(fs.readFileSync(keyPath, 'utf8'));

  const answered = sheet.entries.filter((e) => e[PAY_QUESTION.key] !== null);
  if (answered.length === 0) {
    return { complete: false, reason: 'no entries scored yet; nothing to unblind' };
  }
  const missingPay = sheet.entries.filter((e) => e[PAY_QUESTION.key] === null);

  const byLabel = new Map(key.mapping.map((m) => [m.label, m]));
  return {
    complete: missingPay.length === 0,
    incompleteLabels: missingPay.map((e) => e.label),
    testId: sheet.testId,
    completedBy: sheet.completedBy,
    completedAt: sheet.completedAt,
    results: sheet.entries.map((e) => ({
      label: e.label,
      role: byLabel.get(e.label) ? byLabel.get(e.label).role : 'UNKNOWN',
      scores: e.scores,
      wouldPay: e[PAY_QUESTION.key],
      notes: e.notes,
    })),
  };
}

module.exports = {
  assignBlindLabels,
  writeBlindSet,
  unblind,
  SCORE_FIELDS,
  SCALE,
  PAY_QUESTION,
  LABELS,
};
