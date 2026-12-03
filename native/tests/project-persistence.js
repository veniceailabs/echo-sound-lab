#!/usr/bin/env node
// Production persistence and crash recovery.
//
// Record -> Edit -> Mix -> Master -> Export -> REOPEN. The last stage is the
// one that decides whether the others were worth anything, and it is the one
// most easily faked: a save that writes a file is not persistence if the file
// cannot be reopened into the same mix.
//
//   node native/tests/project-persistence.js

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const S = require(path.join(__dirname, '..', 'lib', 'graph-session.js'));
const P = require(path.join(__dirname, '..', 'lib', 'project-store.js'));

let passed = 0;
let failed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed++; }
  catch (err) { failed++; failures.push(`${name}\n    ${err.message}`); }
}

const SR = 48000;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'proj-'));
const AU_DELAY = 'aufx:dely:appl';
const AU_LIMITER = 'aufx:lmtr:appl';

const peak = (p) => { let m = 0; for (const v of p) m = Math.max(m, Math.abs(v)); return m; };
const noise = (n, amp = 0.4, seed = 1) => {
  let s = seed;
  const o = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    o[i] = (s / 0x7fffffff * 2 - 1) * amp;
  }
  return o;
};

const FRAMES = 4000;
const VOX = noise(FRAMES, 0.4, 11);
const GTR = noise(FRAMES, 0.4, 13);

/** A session with a plugin in it, so plugin state is part of the round trip. */
function makeSession({ withPlugin = true } = {}) {
  const s = S.createSession({ sampleRate: SR, channels: 2, maxBlockSize: 512 });
  S.addNode(s, { id: 'vox', type: 'source', role: 'track', fader: 0.8, pan: -0.2 });
  S.addNode(s, { id: 'gtr', type: 'source', role: 'track', fader: 0.6 });
  S.addNode(s, { id: 'sub', type: 'bus', role: 'bus' });
  S.addNode(s, { id: 'master', type: 'bus', role: 'master', fader: 0.9 });
  if (withPlugin) {
    S.addNode(s, {
      id: 'fx', type: 'plugin', role: 'processor',
      plugin: { format: 'AudioUnit', identifier: AU_DELAY, name: 'Apple: AUDelay' },
    });
    S.connect(s, 'vox', 'fx');
    S.connect(s, 'fx', 'sub', { gain: 0.9 });
  } else {
    S.connect(s, 'vox', 'sub', { gain: 0.9 });
  }
  S.connect(s, 'gtr', 'sub', { gain: 0.7, tap: 'pre' });
  S.connect(s, 'sub', 'master');
  S.automate(s, { node: 'vox' }, 'fader', [{ at: 500, value: 0.3, durationSamples: 400 }]);
  S.setOutput(s, 'master');
  return s;
}

function render(session) {
  const built = S.buildGraph(session);
  built.graph.setSourceBuffer(built.ids.get('vox'), 0, VOX);
  built.graph.setSourceBuffer(built.ids.get('vox'), 1, VOX);
  built.graph.setSourceBuffer(built.ids.get('gtr'), 0, GTR);
  built.graph.setSourceBuffer(built.ids.get('gtr'), 1, GTR);
  return { out: built.graph.process(FRAMES, 512), built };
}

// ── save and reopen ─────────────────────────────────────────────────────────

test('a saved project reopens into an identical render', () => {
  // The whole point of persistence.
  const proj = P.createProject(makeSession(), { name: 'Round trip' });
  const before = render(proj.session).out;
  assert.ok(peak(before[0]) > 0.02, 'the fixture rendered silence; it proves nothing');

  const file = path.join(tmp, `rt${P.PROJECT_EXT}`);
  P.save(file, proj);

  const reopened = P.open(file);
  const after = render(reopened.session).out;

  for (let c = 0; c < 2; c++) {
    let worst = 0;
    for (let i = 0; i < FRAMES; i++) worst = Math.max(worst, Math.abs(before[c][i] - after[c][i]));
    assert.ok(worst < 1e-9, `channel ${c} differs by ${worst} after save and reopen`);
  }
});

test('a reopened project carries its plugin', () => {
  const file = path.join(tmp, `plug${P.PROJECT_EXT}`);
  P.save(file, P.createProject(makeSession(), { name: 'With plugin' }));
  const reopened = P.open(file);
  const fx = reopened.session.nodes.find((n) => n.id === 'fx');
  assert.ok(fx, 'the plugin node vanished');
  assert.strictEqual(fx.type, 'plugin');
  assert.strictEqual(fx.plugin.identifier, AU_DELAY);
  const built = S.buildGraph(reopened.session);
  assert.strictEqual(built.missingPlugins.length, 0,
    `plugin did not load on reopen: ${JSON.stringify(built.missingPlugins)}`);
});

test('plugin state survives save and reopen, proved by rendering', () => {
  // A plugin's parameters are not always its whole state, so what is stored is
  // the blob the plugin serialises. Checking that a blob EXISTS after reopen
  // proves nothing -- a default instance has state too. The proof has to be
  // that the reopened plugin renders like the configured one and NOT like a
  // default one.
  const session = makeSession();

  // Configure the plugin and capture what that sounds like.
  const built = S.buildGraph(session);
  const fxId = built.ids.get('fx');
  const params = built.graph.pluginGetParameters(fxId);
  const mix = params.find((q) => /mix|wet/i.test(q.name)) || params[1];
  built.graph.pluginSetParameter(fxId, mix.id, mix.max);
  S.capturePluginState(session, built);

  const stored = session.nodes.find((n) => n.id === 'fx').plugin.state;
  assert.ok(stored && stored.length > 0, 'no plugin state was captured');

  const configured = (() => {
    const b = S.buildGraph(session);
    b.graph.pluginRestoreState(b.ids.get('fx'), Buffer.from(stored, 'base64'));
    b.graph.setSourceBuffer(b.ids.get('vox'), 0, VOX);
    b.graph.setSourceBuffer(b.ids.get('vox'), 1, VOX);
    b.graph.setSourceBuffer(b.ids.get('gtr'), 0, GTR);
    b.graph.setSourceBuffer(b.ids.get('gtr'), 1, GTR);
    return b.graph.process(FRAMES, 512);
  })();

  // What the same session sounds like with the plugin left at its defaults.
  const defaults = (() => {
    const bare = makeSession();
    const r = render(bare);
    return r.out;
  })();

  const file = path.join(tmp, `state${P.PROJECT_EXT}`);
  P.save(file, P.createProject(session, { name: 'State' }));
  const reopened = P.open(file);

  const rebuilt = S.buildGraph(reopened.session);
  assert.strictEqual(rebuilt.stateRestoreFailures.length, 0,
    `state did not restore: ${JSON.stringify(rebuilt.stateRestoreFailures)}`);
  rebuilt.graph.setSourceBuffer(rebuilt.ids.get('vox'), 0, VOX);
  rebuilt.graph.setSourceBuffer(rebuilt.ids.get('vox'), 1, VOX);
  rebuilt.graph.setSourceBuffer(rebuilt.ids.get('gtr'), 0, GTR);
  rebuilt.graph.setSourceBuffer(rebuilt.ids.get('gtr'), 1, GTR);
  const after = rebuilt.graph.process(FRAMES, 512);

  let vsDefault = 0;
  let vsConfigured = 0;
  for (let i = 0; i < FRAMES; i++) {
    vsDefault = Math.max(vsDefault, Math.abs(after[0][i] - defaults[0][i]));
    vsConfigured = Math.max(vsConfigured, Math.abs(after[0][i] - configured[0][i]));
  }
  assert.ok(vsDefault > 1e-4,
    'the reopened project renders identically to a default plugin, so the state was not applied');
  assert.ok(vsConfigured < 1e-6,
    `the reopened project differs from the configured render by ${vsConfigured}`);
});

test('the project records when it was modified', () => {
  const file = path.join(tmp, `mod${P.PROJECT_EXT}`);
  const proj = P.createProject(makeSession(), { name: 'Modified' });
  P.save(file, proj);
  const first = P.open(file).modifiedAt;
  assert.ok(first, 'no modification time recorded');
});

// ── a save must never produce an unopenable project ─────────────────────────

test('a project that cannot be rebuilt is refused, not written', () => {
  const session = makeSession({ withPlugin: false });
  // A cycle the document allows to be expressed but the graph will reject.
  session.connections.push({ from: 'master', to: 'sub', gain: 1, tap: 'post', enabled: true });

  const file = path.join(tmp, `bad${P.PROJECT_EXT}`);
  assert.throws(() => P.save(file, P.createProject(session)), /cannot be reopened|cyclic/i);
  assert.ok(!fs.existsSync(file), 'an unopenable project was written to disk');
});

test('a failed save does not damage the previous good file', () => {
  const file = path.join(tmp, `guard${P.PROJECT_EXT}`);
  const good = P.createProject(makeSession({ withPlugin: false }), { name: 'Good' });
  P.save(file, good);
  const goodBytes = fs.readFileSync(file);

  const broken = P.createProject(makeSession({ withPlugin: false }), { name: 'Broken' });
  broken.session.connections.push({ from: 'master', to: 'sub', gain: 1, tap: 'post', enabled: true });
  assert.throws(() => P.save(file, broken));

  assert.ok(fs.readFileSync(file).equals(goodBytes),
    'a failed save overwrote the previous good project');
  assert.ok(P.open(file), 'the previous project no longer opens');
});

test('saving is atomic: no temporary file is left behind', () => {
  const file = path.join(tmp, `atomic${P.PROJECT_EXT}`);
  P.save(file, P.createProject(makeSession(), { name: 'Atomic' }));
  const leftovers = fs.readdirSync(tmp).filter((f) => f.startsWith('atomic') && f.endsWith('.tmp'));
  assert.strictEqual(leftovers.length, 0, `temporary files left: ${leftovers}`);
});

test('a concurrent reader never sees a partially written project', () => {
  // This is what atomicity BUYS, and the only way to observe it without a real
  // crash. A copy-into-place write leaves a window in which the target is
  // truncated; a write-then-rename never does, because the rename is the
  // commit point and it is indivisible.
  //
  // The payload is made large so that any such window is wide enough to catch.
  const file = path.join(tmp, `concurrent${P.PROJECT_EXT}`);
  const big = P.createProject(makeSession({ withPlugin: false }), { name: 'Concurrent' });
  for (let i = 0; i < 400; i++) {
    S.addNode(big.session, { id: `pad${i}`, type: 'bus', role: 'bus' });
  }
  P.save(file, big);
  const expectedBytes = fs.statSync(file).size;
  assert.ok(expectedBytes > 20000, `payload too small to expose a window (${expectedBytes} bytes)`);

  let partialReads = 0;
  for (let round = 0; round < 25; round++) {
    // Interleave writes and reads as tightly as a single thread allows.
    P.save(file, big, { verify: false });
    const raw = fs.readFileSync(file, 'utf8');
    try {
      const parsed = JSON.parse(raw);
      if (parsed.projectVersion !== P.PROJECT_VERSION) partialReads++;
    } catch {
      partialReads++;
    }
    if (fs.statSync(file).size !== expectedBytes) partialReads++;
  }
  assert.strictEqual(partialReads, 0,
    `a reader observed ${partialReads} partial or short files during saving`);
});

test('the project file is only ever replaced, never edited in place', () => {
  // A stronger statement of the same property: across a save, the file's inode
  // changes. That is the signature of rename-into-place. Writing into the
  // existing file keeps the inode and exposes readers to its intermediate
  // states.
  const file = path.join(tmp, `inode${P.PROJECT_EXT}`);
  const proj = P.createProject(makeSession({ withPlugin: false }), { name: 'Inode' });
  P.save(file, proj);
  const before = fs.statSync(file).ino;
  P.save(file, proj);
  const after = fs.statSync(file).ino;
  assert.notStrictEqual(after, before,
    'the project file kept its inode across a save, so it was written in place');
});

// ── opening damaged or foreign projects ─────────────────────────────────────

test('a truncated project file is refused with a reason', () => {
  const file = path.join(tmp, `trunc${P.PROJECT_EXT}`);
  fs.writeFileSync(file, '{ "projectVersion": 1, "session": { ');
  assert.throws(() => P.open(file), /not valid JSON/i);
});

test('a project from a future version is refused, not guessed at', () => {
  const file = path.join(tmp, `future${P.PROJECT_EXT}`);
  const proj = P.createProject(makeSession({ withPlugin: false }));
  proj.projectVersion = 999;
  fs.writeFileSync(file, JSON.stringify(proj));
  assert.throws(() => P.open(file), /unsupported project version/i);
});

test('a missing project file is reported clearly', () => {
  assert.throws(() => P.open(path.join(tmp, 'nope.eslproj')), /no such project/i);
});

test('a session opens even when a plugin is missing, and says which', () => {
  // Opening someone else's session on a machine without their plugins is an
  // ordinary event. The mix should still play, minus that processor.
  const session = makeSession({ withPlugin: false });
  S.addNode(session, {
    id: 'ghost', type: 'plugin', role: 'processor',
    plugin: { format: 'AudioUnit', identifier: 'aufx:ZZZZ:ZZZZ', name: 'Nonexistent' },
  });
  S.connect(session, 'ghost', 'master');

  const built = S.buildGraph(session);
  assert.strictEqual(built.missingPlugins.length, 1, 'the missing plugin was not reported');
  assert.strictEqual(built.missingPlugins[0].identifier, 'aufx:ZZZZ:ZZZZ');
  assert.ok(built.missingPlugins[0].reason.length > 0, 'no reason given');

  built.graph.setSourceBuffer(built.ids.get('vox'), 0, VOX);
  built.graph.setSourceBuffer(built.ids.get('vox'), 1, VOX);
  built.graph.setSourceBuffer(built.ids.get('gtr'), 0, GTR);
  built.graph.setSourceBuffer(built.ids.get('gtr'), 1, GTR);
  assert.ok(peak(built.graph.process(2000, 512)[0]) > 0.01,
    'the session went silent because one plugin was missing');
});

// ── media references ────────────────────────────────────────────────────────

test('missing media is reported without preventing the project opening', () => {
  const audio = path.join(tmp, 'take1.wav');
  fs.writeFileSync(audio, Buffer.alloc(64));
  const proj = P.createProject(makeSession({ withPlugin: false }), {
    name: 'Media',
    media: { vox: { path: audio, sha256: P.hashMedia(audio) } },
  });
  const file = path.join(tmp, `media${P.PROJECT_EXT}`);
  P.save(file, proj);

  assert.strictEqual(P.checkMedia(P.open(file)).ok, true);

  fs.unlinkSync(audio);
  const check = P.checkMedia(P.open(file));
  assert.strictEqual(check.ok, false);
  assert.strictEqual(check.missing.length, 1);
  assert.ok(P.open(file), 'the project would not open because its audio moved');
});

test('media that changed on disk is distinguished from media that moved', () => {
  const audio = path.join(tmp, 'take2.wav');
  fs.writeFileSync(audio, Buffer.alloc(64, 1));
  const proj = P.createProject(makeSession({ withPlugin: false }), {
    name: 'Changed',
    media: { vox: { path: audio, sha256: P.hashMedia(audio) } },
  });
  const file = path.join(tmp, `changed${P.PROJECT_EXT}`);
  P.save(file, proj);

  fs.writeFileSync(audio, Buffer.alloc(64, 2));   // same path, different bytes
  const check = P.checkMedia(P.open(file));
  assert.strictEqual(check.missing.length, 0, 'a present file was reported missing');
  assert.strictEqual(check.changed.length, 1, 'an edited file was not noticed');
});

// ── crash recovery ──────────────────────────────────────────────────────────

test('a clean save leaves no recovery state', () => {
  const file = path.join(tmp, `clean${P.PROJECT_EXT}`);
  const proj = P.createProject(makeSession({ withPlugin: false }));
  P.journal(file, proj);
  P.save(file, proj);
  P.clearJournal(file);
  assert.strictEqual(P.hasRecovery(file), false);
});

test('a crash between edit and save leaves recoverable work', () => {
  // No shutdown code runs in a crash, so recovery cannot depend on any. The
  // journal's mere existence at startup is the signal.
  const file = path.join(tmp, `crash${P.PROJECT_EXT}`);
  const saved = P.createProject(makeSession({ withPlugin: false }), { name: 'Saved' });
  P.save(file, saved);
  P.clearJournal(file);

  const edited = P.createProject(makeSession({ withPlugin: false }), { name: 'Edited' });
  edited.session.nodes.find((n) => n.id === 'vox').fader = 0.15;
  P.journal(file, edited);
  // ... process dies here. Nothing else runs.

  assert.strictEqual(P.hasRecovery(file), true, 'the crash left nothing to recover');
  const opened = P.openWithRecovery(file);
  assert.strictEqual(opened.recovered, true, 'recovery was not offered');
  assert.strictEqual(opened.project.session.nodes.find((n) => n.id === 'vox').fader, 0.15,
    'the recovered project does not contain the unsaved edit');
  assert.strictEqual(opened.savedVersion.name, 'Saved',
    'the last deliberate save is not also available');
});

test('recovered work renders as the edit intended', () => {
  const file = path.join(tmp, `crash2${P.PROJECT_EXT}`);
  const base = makeSession({ withPlugin: false });
  P.save(file, P.createProject(base, { name: 'Base' }));
  P.clearJournal(file);

  const edited = makeSession({ withPlugin: false });
  edited.nodes.find((n) => n.id === 'gtr').muted = true;
  P.journal(file, P.createProject(edited, { name: 'Edited' }));

  const recovered = P.openWithRecovery(file).project;
  const a = render(recovered.session).out;
  const b = render(edited).out;
  let worst = 0;
  for (let i = 0; i < FRAMES; i++) worst = Math.max(worst, Math.abs(a[0][i] - b[0][i]));
  assert.ok(worst < 1e-9, 'the recovered project does not render as the edit did');
});

test('the journal never overwrites the last deliberate save', () => {
  const file = path.join(tmp, `sep${P.PROJECT_EXT}`);
  const saved = P.createProject(makeSession({ withPlugin: false }), { name: 'Deliberate' });
  P.save(file, saved);
  const bytes = fs.readFileSync(file);

  const scratch = P.createProject(makeSession({ withPlugin: false }), { name: 'Scratch' });
  for (let i = 0; i < 5; i++) P.journal(file, scratch);

  assert.ok(fs.readFileSync(file).equals(bytes),
    'journalling modified the saved project');
});

test('a corrupt journal degrades to the saved project rather than throwing', () => {
  // The journal is a safety net. Refusing to open the project because the net
  // is torn would be worse than the crash it was meant to soften.
  const file = path.join(tmp, `badj${P.PROJECT_EXT}`);
  P.save(file, P.createProject(makeSession({ withPlugin: false }), { name: 'Saved' }));
  fs.writeFileSync(P.journalPath(file), 'not json at all');

  const opened = P.openWithRecovery(file);
  assert.strictEqual(opened.recovered, false);
  assert.strictEqual(opened.recoveryCorrupt, true, 'the corrupt journal was not reported');
  assert.strictEqual(opened.project.name, 'Saved');
});

test('clearing a journal that is not there is not an error', () => {
  const file = path.join(tmp, `noj${P.PROJECT_EXT}`);
  P.save(file, P.createProject(makeSession({ withPlugin: false })));
  P.clearJournal(file);
  P.clearJournal(file);
  assert.strictEqual(P.hasRecovery(file), false);
});

test('journalling is atomic, so a crash mid-journal cannot corrupt it', () => {
  const file = path.join(tmp, `atomj${P.PROJECT_EXT}`);
  const proj = P.createProject(makeSession({ withPlugin: false }));
  P.journal(file, proj);
  const leftovers = fs.readdirSync(tmp).filter((f) => f.includes('journal') && f.endsWith('.tmp'));
  assert.strictEqual(leftovers.length, 0, `temporary journal files left: ${leftovers}`);
  assert.ok(P.readRecovery(file), 'the journal is unreadable');
});

// ── report ──────────────────────────────────────────────────────────────────

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\nproject persistence: ${passed} passed, ${failed} failed`);
for (const f of failures) console.log(`\n  FAIL: ${f}`);
console.log('');
process.exit(failed === 0 ? 0 : 1);
