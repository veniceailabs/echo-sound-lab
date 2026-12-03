// Simultaneous multitrack capture.
//
// The recorder captured N input channels into ONE interleaved file. A DAW needs
// per-track takes: a 4-input interface should be able to produce four mono
// takes, or two stereo takes, or any mix, from a single synchronised stream.
//
// The audio callback is unchanged — it still only copies interleaved frames into
// the lock-free ring. De-interleaving happens on the writer thread, which is
// where allocation and file I/O are safe.
//
// These tests drive `Recorder.splitInterleaved`, which is the same
// MultiTrackWriter the capture writer thread uses, against synthetic signals
// whose correct destination is known in advance. No audio is captured: opening
// an input stream would record the operator's room.

const fs = require('fs');
const os = require('os');
const path = require('path');
const native = require('../build/Release/echo-sound-lab.node');
const { readWav } = require('../lib/wav');

let passed = 0;
let failed = 0;

function check(name, cond, detail = '') {
  if (cond) {
    passed++;
    console.log(`  PASS  ${name}${detail ? ` -> ${detail}` : ''}`);
  } else {
    failed++;
    console.log(`  FAIL  ${name}${detail ? ` -> ${detail}` : ''}`);
  }
}

const SR = 48000;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'esl-multitrack-'));
const out = (name) => path.join(tmp, name);

/** Interleave planar channels into one stream buffer. */
function interleave(planes) {
  const ch = planes.length;
  const frames = planes[0].length;
  const buf = new Float32Array(frames * ch);
  for (let f = 0; f < frames; f++) {
    for (let c = 0; c < ch; c++) buf[f * ch + c] = planes[c][f];
  }
  return buf;
}

function sine(freq, frames, amp = 0.5) {
  const a = new Float32Array(frames);
  for (let i = 0; i < frames; i++) a[i] = amp * Math.sin((2 * Math.PI * freq * i) / SR);
  return a;
}

const maxDiff = (a, b) => {
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i]));
  return m;
};

// ── channel routing ─────────────────────────────────────────────────────────
console.log('\n--- each track receives exactly its own channels ---');
{
  const FRAMES = 4800;
  // Constant, distinct level per channel: any cross-talk, swap or off-by-one is
  // unmissable rather than subtle.
  const planes = [0.1, 0.2, 0.3, 0.4].map((v) => new Float32Array(FRAMES).fill(v));
  const stream = interleave(planes);

  const written = native.Recorder.splitInterleaved(stream, 4, SR, [
    { path: out('mono0.wav'), channels: [0] },
    { path: out('mono1.wav'), channels: [1] },
    { path: out('pair23.wav'), channels: [2, 3] },
  ]);

  check('all requested tracks are written', written.length === 3, `${written.length} files`);

  const m0 = readWav(out('mono0.wav'));
  const m1 = readWav(out('mono1.wav'));
  const pair = readWav(out('pair23.wav'));

  check('mono track 0 carries channel 0', Math.abs(m0.planes[0][100] - 0.1) < 1e-5,
    m0.planes[0][100].toFixed(4));
  check('mono track 1 carries channel 1', Math.abs(m1.planes[0][100] - 0.2) < 1e-5,
    m1.planes[0][100].toFixed(4));
  check('stereo track carries channels 2 and 3 in order',
    Math.abs(pair.planes[0][100] - 0.3) < 1e-5 && Math.abs(pair.planes[1][100] - 0.4) < 1e-5,
    `${pair.planes[0][100].toFixed(4)}, ${pair.planes[1][100].toFixed(4)}`);

  check('mono tracks are mono', m0.channels === 1 && m1.channels === 1);
  check('the stereo track is stereo', pair.channels === 2);
  check('no cross-talk between tracks', Math.abs(m0.planes[0][100] - m1.planes[0][100]) > 0.09);
}

console.log('\n--- takes are sample-accurate and frame-aligned ---');
{
  const FRAMES = 9600;
  const planes = [sine(440, FRAMES, 0.6), sine(880, FRAMES, 0.4), sine(220, FRAMES, 0.3)];
  const stream = interleave(planes);

  native.Recorder.splitInterleaved(stream, 3, SR, [
    { path: out('a.wav'), channels: [0] },
    { path: out('b.wav'), channels: [1] },
    { path: out('c.wav'), channels: [2] },
  ]);

  const files = ['a.wav', 'b.wav', 'c.wav'].map((f) => readWav(out(f)));

  for (let i = 0; i < 3; i++) {
    check(`track ${i} has every frame`, files[i].frames === FRAMES, `${files[i].frames}`);
    // 32-bit float destination: de-interleaving must not alter a sample.
    check(`track ${i} is bit-exact against its source channel`,
      maxDiff(planes[i], files[i].planes[0]) === 0);
  }

  // Simultaneity: all tracks come from one stream, so they must be the same
  // length. A DAW that drifts between tracks is unusable.
  check('all tracks are exactly the same length',
    files.every((f) => f.frames === files[0].frames));
  check('all tracks share the sample rate',
    files.every((f) => f.sampleRate === SR), `${files[0].sampleRate} Hz`);
}

console.log('\n--- one channel can feed several tracks ---');
{
  const FRAMES = 2400;
  const stream = interleave([sine(1000, FRAMES, 0.5), sine(500, FRAMES, 0.5)]);

  native.Recorder.splitInterleaved(stream, 2, SR, [
    { path: out('dup1.wav'), channels: [0] },
    { path: out('dup2.wav'), channels: [0] },
    { path: out('swapped.wav'), channels: [1, 0] },
  ]);

  const d1 = readWav(out('dup1.wav'));
  const d2 = readWav(out('dup2.wav'));
  const sw = readWav(out('swapped.wav'));

  check('a channel routed to two tracks gives identical files',
    maxDiff(d1.planes[0], d2.planes[0]) === 0);
  check('channel order within a track is honoured, not sorted',
    maxDiff(sw.planes[0], d1.planes[0]) > 0.01 && maxDiff(sw.planes[1], d1.planes[0]) === 0);
}

console.log('\n--- 8 simultaneous tracks ---');
{
  // A realistic tracking session: eight inputs, eight takes, one stream.
  const FRAMES = 4800;
  const CH = 8;
  const planes = Array.from({ length: CH }, (_, c) => sine(220 * (c + 1), FRAMES, 0.3));
  const stream = interleave(planes);

  const specs = planes.map((_, c) => ({ path: out(`ch${c}.wav`), channels: [c] }));
  const written = native.Recorder.splitInterleaved(stream, CH, SR, specs);

  check('eight tracks written from one stream', written.length === CH);

  let allExact = true;
  let allSameLength = true;
  for (let c = 0; c < CH; c++) {
    const w = readWav(out(`ch${c}.wav`));
    if (maxDiff(planes[c], w.planes[0]) !== 0) allExact = false;
    if (w.frames !== FRAMES) allSameLength = false;
  }
  check('every track is bit-exact against its source channel', allExact);
  check('every track has the full frame count', allSameLength, `${FRAMES} frames each`);
}

console.log('\n--- invalid configurations are rejected, not half-written ---');
{
  const stream = interleave([sine(440, 480), sine(880, 480)]);

  const rejects = (label, fn) => {
    let threw = false;
    try { fn(); } catch { threw = true; }
    check(label, threw);
  };

  rejects('a channel index beyond the stream is rejected', () =>
    native.Recorder.splitInterleaved(stream, 2, SR, [
      { path: out('bad.wav'), channels: [5] },
    ]));

  rejects('a negative channel index is rejected', () =>
    native.Recorder.splitInterleaved(stream, 2, SR, [
      { path: out('bad2.wav'), channels: [-1] },
    ]));

  rejects('a track with no channels is rejected', () =>
    native.Recorder.splitInterleaved(stream, 2, SR, [
      { path: out('bad3.wav'), channels: [] },
    ]));

  rejects('a zero sample rate is rejected', () =>
    native.Recorder.splitInterleaved(stream, 2, 0, [
      { path: out('bad4.wav'), channels: [0] },
    ]));

  rejects('a partial final frame is rejected', () =>
    native.Recorder.splitInterleaved(new Float32Array(5), 2, SR, [
      { path: out('bad5.wav'), channels: [0] },
    ]));

  // A rejected configuration must not leave a file behind that looks like a take.
  check('no file is left behind by a rejected configuration',
    !fs.existsSync(out('bad.wav')) && !fs.existsSync(out('bad2.wav')));
}

console.log('\n--- start() accepts both single-file and multitrack forms ---');
{
  // Contract check without opening a stream: the options are validated before
  // any device is touched, so a bad configuration fails fast.
  const rec = new native.Recorder();
  let threw = false;
  try {
    rec.start({});
  } catch (e) {
    threw = /path or options\.tracks/.test(e.message);
  }
  check('start() requires either a path or a tracks array', threw);
}

fs.rmSync(tmp, { recursive: true, force: true });

console.log(`\n  ${passed} passed, ${failed} failed\n`);
console.log('  NOTE: no audio was captured. This exercises the production');
console.log('  de-interleaving path with synthetic signals; simultaneous');
console.log('  HARDWARE multitrack capture is not certified by this suite.\n');

if (failed > 0) process.exit(1);
