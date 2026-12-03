#!/usr/bin/env node
// The mix decision layer: ingest, roles, hierarchy, conditions.
//
// Synthetic signals are used here to test LOGIC -- that a duplicate is detected,
// that an unreachable target is reported. They are never used as evidence about
// mix quality; that only comes from real material and a listening test.

const assert = require('assert');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { test } = require('node:test');

const { ingestSources, classifyPair, DUP } = require('../lib/ingest');
const { classifyVocalRoles, ROLE } = require('../lib/roles');
const { planVocalHierarchy, renderVocalGroup, MAX_ROLE_TRIM_DB } = require('../lib/hierarchy');
const {
  ConditionSet, DOMAIN, STATUS, OUTCOME, CAUSE,
  diagnoseBalanceShortfall, summariseDomains,
} = require('../lib/conditions');
const { writeWavFloat32 } = require('../../native/lib/wav.js');

const SR = 44100;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'esl-decision-test-'));

let passed = 0; let failed = 0; const failures = [];
function check(name, fn) {
  try { fn(); passed++; } catch (e) { failed++; failures.push(`${name}\n    ${e.message}`); }
}

// ── fixtures ────────────────────────────────────────────────────────────────

function tone(freq, seconds, amp = 0.5, phase = 0) {
  const n = Math.round(seconds * SR);
  const o = new Float32Array(n);
  for (let i = 0; i < n; i++) o[i] = amp * Math.sin(2 * Math.PI * freq * i / SR + phase);
  return o;
}
function noise(seconds, amp = 0.3, seed = 1) {
  const n = Math.round(seconds * SR);
  const o = new Float32Array(n);
  let s = seed;
  for (let i = 0; i < n; i++) { s = (s * 1103515245 + 12345) & 0x7fffffff; o[i] = (s / 0x7fffffff * 2 - 1) * amp; }
  return o;
}
/** A stem that performs during given [start,end] second windows. */
function performance(windows, seconds, amp = 0.4, seed = 7, freq = 220) {
  const n = Math.round(seconds * SR);
  const o = new Float32Array(n);
  let s = seed;
  for (const [a, b] of windows) {
    const i0 = Math.round(a * SR); const i1 = Math.round(b * SR);
    for (let i = i0; i < Math.min(i1, n); i++) {
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      const env = 0.6 + 0.4 * Math.sin(2 * Math.PI * 3 * i / SR);
      o[i] = amp * env * (0.7 * Math.sin(2 * Math.PI * freq * i / SR) + 0.3 * (s / 0x7fffffff * 2 - 1));
    }
  }
  return o;
}
function write(name, planes) {
  const f = path.join(tmp, name);
  writeWavFloat32(f, planes, SR);
  return f;
}

// ── ingest: duplicate detection ─────────────────────────────────────────────

check('identical audio in differently-named files is detected as an exact duplicate', () => {
  const a = noise(2, 0.3, 5);
  const f1 = write('a.wav', [a]);
  const f2 = write('b.wav', [Float32Array.from(a)]);
  const r = ingestSources([f1, f2]);
  assert.strictEqual(r.summary.retained, 1, 'a duplicate was summed');
  assert.strictEqual(r.excluded[0].relationship, DUP.EXACT);
});

check('a gain-shifted copy is detected rather than summed', () => {
  const a = noise(2, 0.3, 9);
  const b = Float32Array.from(a, (v) => v * 0.5);       // -6 dB
  const r = ingestSources([write('g1.wav', [a]), write('g2.wav', [b])]);
  assert.strictEqual(r.summary.retained, 1, 'summing these would double the part');
  assert.strictEqual(r.excluded[0].relationship, DUP.GAIN_SHIFTED);
});

check('a polarity-inverted copy is detected — summing it would cancel', () => {
  const a = noise(2, 0.3, 11);
  const b = Float32Array.from(a, (v) => -v);
  const r = ingestSources([write('p1.wav', [a]), write('p2.wav', [b])]);
  assert.strictEqual(r.excluded[0].relationship, DUP.POLARITY_INVERTED);
  assert.ok(/CANCEL/i.test(r.excluded[0].reason), 'the consequence is not stated');
});

check('a time-shifted copy is detected — summing it would comb-filter', () => {
  const a = noise(3, 0.3, 13);
  const shift = 500;
  const b = new Float32Array(a.length);
  for (let i = shift; i < a.length; i++) b[i] = a[i - shift];
  const r = ingestSources([write('t1.wav', [a]), write('t2.wav', [b])]);
  assert.strictEqual(r.excluded.length, 1, 'a time-shifted duplicate was kept');
  assert.strictEqual(r.excluded[0].relationship, DUP.TIME_SHIFTED);
});

check('genuinely different performances are both retained', () => {
  const r = ingestSources([
    write('d1.wav', [noise(2, 0.3, 21)]),
    write('d2.wav', [noise(2, 0.3, 22)]),
  ]);
  assert.strictEqual(r.summary.retained, 2, 'independent material was discarded');
  assert.strictEqual(r.excluded.length, 0);
});

check('the longer export is kept when two are redundant', () => {
  const a = noise(3, 0.3, 31);
  const truncated = a.slice(0, Math.round(1.5 * SR));
  const r = ingestSources([write('short.wav', [truncated]), write('long.wav', [a])]);
  assert.strictEqual(r.keep[0].name, 'long.wav', 'a truncated re-export won over the full-length one');
});

check('duplicate verdicts carry their numeric evidence', () => {
  const a = noise(2, 0.3, 41);
  const v = classifyPair(
    { planes: [a], fingerprint: 'x' },
    { planes: [Float32Array.from(a, (x) => x * 0.5)], fingerprint: 'y' },
  );
  assert.ok(v.evidence.otherFileRelativeLevelDb !== null, 'no gain evidence recorded');
  assert.ok(Math.abs(v.evidence.otherFileRelativeLevelDb - (-6.02)) < 0.2,
    `a half-amplitude copy should read about -6 dB, got ${v.evidence.otherFileRelativeLevelDb}`);
});

// ── roles ───────────────────────────────────────────────────────────────────

function roleFixture() {
  const seconds = 30;
  // lead sings verses; hook sings the chorus sections; adlib throws short bursts
  const lead = performance([[0, 8], [16, 24]], seconds, 0.5, 3, 200);
  const hook = performance([[8, 16], [24, 30]], seconds, 0.45, 4, 210);
  const double = Float32Array.from(hook, (v) => v * 0.5);  // related to hook
  const adlib = performance([[8.5, 8.9], [17.2, 17.6], [25.1, 25.5]], seconds, 0.3, 5, 300);
  return [
    { name: 'lead.wav', file: 'lead.wav', channels: 1, planes: [lead] },
    { name: 'hook.wav', file: 'hook.wav', channels: 1, planes: [hook] },
    { name: 'adlib.wav', file: 'adlib.wav', channels: 1, planes: [adlib] },
  ];
}

check('the stem with the most coverage and longest phrases becomes the lead', () => {
  const r = classifyVocalRoles(roleFixture(), SR);
  assert.strictEqual(r.lead, 'lead.wav', `elected ${r.lead}`);
});

check('a stem singing other sections in long runs is a section lead, not an adlib', () => {
  const r = classifyVocalRoles(roleFixture(), SR);
  const hook = r.roles.find((x) => x.name === 'hook.wav');
  assert.strictEqual(hook.role, ROLE.LEAD_SECTION,
    `a hook classified as ${hook.role} would be mixed several dB too low`);
});

check('short sparse bursts between phrases are adlibs', () => {
  const r = classifyVocalRoles(roleFixture(), SR);
  const adlib = r.roles.find((x) => x.name === 'adlib.wav');
  assert.strictEqual(adlib.role, ROLE.ADLIB, `classified as ${adlib.role}`);
});

check('a weakly separated lead is reported as weakly separated', () => {
  const seconds = 20;
  const a = performance([[0, 10]], seconds, 0.5, 3, 200);
  const b = performance([[10, 20]], seconds, 0.5, 4, 202);
  const r = classifyVocalRoles([
    { name: 'a.wav', file: 'a', channels: 1, planes: [a] },
    { name: 'b.wav', file: 'b', channels: 1, planes: [b] },
  ], SR);
  assert.ok(r.leadConfidence <= 0.6,
    `two near-identical candidates produced ${r.leadConfidence} confidence`);
});

check('filename disagreement is recorded, never silently resolved', () => {
  const seconds = 30;
  const stems = roleFixture();
  stems[2].name = 'Lead Vocal FINAL.wav';    // named lead, behaves like an adlib
  const r = classifyVocalRoles(stems, SR);
  const x = r.roles.find((s) => s.name === 'Lead Vocal FINAL.wav');
  assert.ok(x.nameConflict || x.role === ROLE.AMBIGUOUS,
    'the audio and the filename disagreed and nothing said so');
});

check('roles declare what was not measured', () => {
  const r = classifyVocalRoles(roleFixture(), SR);
  assert.ok(r.notMeasured.pitchRelationship, 'missing capabilities are not declared');
});

// ── hierarchy ───────────────────────────────────────────────────────────────

check('the lead is the reference and is never moved', () => {
  const roles = classifyVocalRoles(roleFixture(), SR);
  const h = planVocalHierarchy(roles);
  const lead = h.plan.find((p) => p.role === ROLE.LEAD);
  assert.strictEqual(lead.gainDb, 0);
  assert.strictEqual(lead.outcome, 'REFERENCE');
});

check('a low-confidence role is left at unity rather than moved on a guess', () => {
  const roles = {
    lead: 'lead.wav', leadConfidence: 0.85, leadMargin: 9,
    roles: [
      { name: 'lead.wav', role: ROLE.LEAD, confidence: 0.85, relativeToLead: 0, evidence: {} },
      { name: 'maybe.wav', role: ROLE.HARMONY, confidence: 0.3, relativeToLead: 0, evidence: {} },
    ],
  };
  const h = planVocalHierarchy(roles);
  const p = h.plan.find((x) => x.name === 'maybe.wav');
  assert.strictEqual(p.gainDb, 0, 'a 0.3-confidence role caused a deliberate fader move');
  assert.strictEqual(p.outcome, 'NO_CHANGE_LOW_CONFIDENCE');
});

check('a stem already sitting where its role wants it is not moved', () => {
  const roles = {
    lead: 'lead.wav', leadConfidence: 0.85, leadMargin: 9,
    roles: [
      { name: 'lead.wav', role: ROLE.LEAD, confidence: 0.85, relativeToLead: 0, evidence: {} },
      { name: 'dbl.wav', role: ROLE.LEAD_DOUBLE, confidence: 0.85, relativeToLead: -6, evidence: {} },
    ],
  };
  const h = planVocalHierarchy(roles);
  const p = h.plan.find((x) => x.name === 'dbl.wav');
  assert.ok(Math.abs(p.gainDb) < 0.5,
    `a double already at -6 dB was moved by ${p.gainDb} dB; intent is not applied blindly`);
});

check('role trim is bounded and the clamp is reported', () => {
  const roles = {
    lead: 'lead.wav', leadConfidence: 0.85, leadMargin: 9,
    roles: [
      { name: 'lead.wav', role: ROLE.LEAD, confidence: 0.85, relativeToLead: 0, evidence: {} },
      { name: 'far.wav', role: ROLE.LEAD_DOUBLE, confidence: 0.85, relativeToLead: -40, evidence: {} },
    ],
  };
  const h = planVocalHierarchy(roles);
  const p = h.plan.find((x) => x.name === 'far.wav');
  assert.ok(Math.abs(p.gainDb) <= MAX_ROLE_TRIM_DB + 0.01, `moved ${p.gainDb} dB`);
  assert.ok(h.notes.some((n) => n.code === 'ROLE_TRIM_CLAMPED'), 'the clamp was silent');
});

check('an alternate take is never summed automatically', () => {
  const roles = {
    lead: 'lead.wav', leadConfidence: 0.85, leadMargin: 9,
    roles: [
      { name: 'lead.wav', role: ROLE.LEAD, confidence: 0.85, relativeToLead: 0, evidence: {} },
      { name: 'take2.wav', role: ROLE.ALTERNATE_TAKE, confidence: 0.9, relativeToLead: 0, evidence: {} },
    ],
  };
  const h = planVocalHierarchy(roles);
  const p = h.plan.find((x) => x.name === 'take2.wav');
  assert.strictEqual(p.outcome, 'NO_CHANGE_ROLE_UNDEFINED');
  assert.ok(h.notes.some((n) => n.code === 'ROLE_WITHOUT_INTENT'));
});

check('the rendered group reflects the planned gains', () => {
  const a = tone(220, 1, 0.5);
  const b = tone(440, 1, 0.5);
  const sources = [
    { name: 'a.wav', planes: [a] },
    { name: 'b.wav', planes: [b] },
  ];
  const plan = [{ name: 'a.wav', gainDb: 0 }, { name: 'b.wav', gainDb: -20 }];
  const out = renderVocalGroup(sources, plan);
  // b at -20 dB contributes a tenth of its amplitude
  let maxB = 0;
  for (let i = 0; i < out[0].length; i++) maxB = Math.max(maxB, Math.abs(out[0][i]));
  assert.ok(maxB < 0.62, `the -20 dB stem was summed at full level (peak ${maxB})`);
});

// ── conditions ──────────────────────────────────────────────────────────────

check('an unreachable balance produces a structured condition, not a silent pass', () => {
  const c = new ConditionSet();
  c.emit({
    code: 'BALANCE_TARGET_UNREACHABLE', domain: DOMAIN.MIX_BALANCE, severity: 'ERROR',
    requested: '+23 dB', achieved: '+12 dB', remainingErrorDb: 11,
    limitingConstraint: 'vocalGainDbMax', affected: 'vocal group', confidence: 0.95,
    automaticContinuationSafe: false,
  });
  const cond = c.all()[0];
  for (const f of ['requested', 'achieved', 'remainingErrorDb', 'limitingConstraint',
    'affected', 'confidence', 'probableCauses', 'recommendedAction', 'automaticContinuationSafe']) {
    assert.ok(f in cond, `the condition omits ${f}`);
  }
});

check('technical delivery and mix balance are separate truths', () => {
  const s = summariseDomains({
    [DOMAIN.TECHNICAL_DELIVERY]: { status: STATUS.PASS },
    [DOMAIN.MIX_BALANCE]: { status: STATUS.UNRESOLVED },
  });
  assert.strictEqual(s.deliverable, true);
  assert.strictEqual(s.mixResolved, false);
  assert.ok(s.failingDomains.includes(DOMAIN.MIX_BALANCE),
    'an unresolved mix did not appear as failing');
});

check('a loud limited instrumental is diagnosed as a mastered two-track', () => {
  const causes = diagnoseBalanceShortfall({
    remainingDb: 11,
    vocal: { loudness: { integratedLufs: -30 }, dynamics: { spreadDb: 13 } },
    beat: { loudness: { integratedLufs: -9.9 }, crestFactorDb: 10.4, samplePeakDbfs: -0.0 },
    relationship: {}, roleModel: null, ingest: null,
  });
  assert.strictEqual(causes[0].cause, CAUSE.PREMASTERED_BACKING_TRACK,
    `top cause was ${causes[0].cause}`);
  assert.ok(causes[0].evidence.includes('crest'), 'the diagnosis cites no measurement');
});

check('the diagnosis is driven by measurements, not by filenames', () => {
  // Same numbers, a filename that says the opposite. The verdict must not move.
  const causes = diagnoseBalanceShortfall({
    remainingDb: 11,
    vocal: { loudness: { integratedLufs: -30 }, dynamics: { spreadDb: 13 },
      file: 'mastered_two_track.wav' },
    beat: { loudness: { integratedLufs: -24 }, crestFactorDb: 20, samplePeakDbfs: -12,
      file: 'raw_stems_lots_of_headroom.wav' },
    relationship: {}, roleModel: null, ingest: null,
  });
  assert.notStrictEqual(causes[0].cause, CAUSE.PREMASTERED_BACKING_TRACK,
    'a quiet high-crest instrumental was called mastered because of its name');
});

check('a shortfall with no measured explanation is UNKNOWN, not invented', () => {
  const causes = diagnoseBalanceShortfall({
    remainingDb: 9,
    vocal: { loudness: { integratedLufs: -18 }, dynamics: { spreadDb: 4 } },
    beat: { loudness: { integratedLufs: -20 }, crestFactorDb: 18, samplePeakDbfs: -6 },
    relationship: {}, roleModel: null, ingest: null,
  });
  assert.strictEqual(causes[0].cause, CAUSE.UNKNOWN);
});

check('there is deliberately no single overall verdict', () => {
  const s = summariseDomains({ [DOMAIN.TECHNICAL_DELIVERY]: { status: STATUS.PASS } });
  assert.ok(!('overall' in s) && !('pass' in s), 'domains were collapsed into one status');
  assert.ok(/separate truths/i.test(s.note));
});

test('mix decision layer', () => {
  console.log(`\nmix decision layer: ${passed} passed, ${failed} failed`);
  if (failures.length) console.log('\n' + failures.join('\n'));
  fs.rmSync(tmp, { recursive: true, force: true });
  assert.strictEqual(failed, 0);
});
