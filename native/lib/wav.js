// Minimal WAV reader/writer shared by the CLIs.
// Reads 16/24/32-bit PCM and 32-bit float; writes 16 or 24-bit PCM.
const fs = require('fs');

function readWav(file) {
  const buf = fs.readFileSync(file);
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('not a RIFF/WAVE file');
  }
  let off = 12, fmt = null, dataOff = -1, dataLen = 0;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const sz = buf.readUInt32LE(off + 4);
    if (id === 'fmt ') {
      fmt = { format: buf.readUInt16LE(off + 8), channels: buf.readUInt16LE(off + 10),
              sampleRate: buf.readUInt32LE(off + 12), bits: buf.readUInt16LE(off + 22) };
    } else if (id === 'data') { dataOff = off + 8; dataLen = sz; }
    off += 8 + sz + (sz % 2);
  }
  if (!fmt || dataOff < 0) throw new Error('missing fmt/data chunk');

  const bytes = fmt.bits / 8;
  const frames = Math.floor(dataLen / (bytes * fmt.channels));
  const planes = Array.from({ length: fmt.channels }, () => new Float32Array(frames));

  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < fmt.channels; c++) {
      const p = dataOff + (i * fmt.channels + c) * bytes;
      let v = 0;
      if (fmt.format === 3 && fmt.bits === 32) v = buf.readFloatLE(p);
      else if (fmt.bits === 16) v = buf.readInt16LE(p) / 32768;
      else if (fmt.bits === 24) { const x = buf.readUIntLE(p, 3); v = ((x & 0x800000) ? x - 0x1000000 : x) / 8388608; }
      else if (fmt.bits === 32) v = buf.readInt32LE(p) / 2147483648;
      else throw new Error(`unsupported bit depth ${fmt.bits}`);
      planes[c][i] = v;
    }
  }
  return { planes, sampleRate: fmt.sampleRate, channels: fmt.channels, bits: fmt.bits, frames };
}

// 16-bit output gets TPDF dither + first-order noise shaping. Truncating to
// 16 bits without dither produces correlated quantisation distortion that is
// audible on fades and quiet passages.
function writeWav(file, planes, sampleRate, bits = 24) {
  if (bits !== 16 && bits !== 24 && bits !== 32) {
    throw new Error(`bits must be 16, 24 or 32, received ${bits}`);
  }
  if (!Array.isArray(planes) || planes.length === 0) {
    throw new Error('writeWav: at least one channel is required');
  }
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    throw new Error(`writeWav: sampleRate must be a positive number, received ${sampleRate}`);
  }

  // Channels must be the same length. `frames` is taken from planes[0], so a
  // shorter channel used to be read past its end: the missing samples came back
  // as undefined and were written as silence, quietly truncating one side of a
  // recording.
  for (let c = 1; c < planes.length; c++) {
    if (planes[c].length !== planes[0].length) {
      throw new Error(
        `writeWav: channel ${c} has ${planes[c].length} frames but channel 0 has ` +
        `${planes[0].length}; refusing to pad a short channel with silence`,
      );
    }
  }

  // Non-finite samples must never reach the file. Previously NaN was written as
  // 0 (a silent dropout) and +/-Infinity clamped to full scale (an audible
  // click), both masking whatever produced them upstream.
  for (let c = 0; c < planes.length; c++) {
    const plane = planes[c];
    for (let i = 0; i < plane.length; i++) {
      if (!Number.isFinite(plane[i])) {
        throw new Error(
          `writeWav: non-finite sample (${plane[i]}) at channel ${c}, frame ${i}`,
        );
      }
    }
  }

  if (bits === 32) return writeWavFloat32(file, planes, sampleRate);

  const channels = planes.length, frames = planes[0].length, bytes = bits / 8;
  const dataLen = frames * channels * bytes;
  const buf = Buffer.alloc(44 + dataLen);

  buf.write('RIFF', 0, 'ascii'); buf.writeUInt32LE(36 + dataLen, 4); buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii'); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(channels, 22); buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * channels * bytes, 28);
  buf.writeUInt16LE(channels * bytes, 32); buf.writeUInt16LE(bits, 34);
  buf.write('data', 36, 'ascii'); buf.writeUInt32LE(dataLen, 40);

  const full = bits === 16 ? 32767 : 8388607;
  const lsb = 1 / full;
  const err = new Float64Array(channels);

  let p = 44;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < channels; c++) {
      let s = planes[c][i];
      if (bits === 16) {
        s += err[c] * 0.5;                                   // noise shaping
        const d = (Math.random() - Math.random()) * lsb;      // TPDF dither
        const wanted = s + d;
        const q = Math.round(wanted * full) / full;
        err[c] = wanted - q;
        s = q;
      }
      s = Math.max(-1, Math.min(1, s));
      buf.writeIntLE(Math.round(s * full), p, bytes);
      p += bytes;
    }
  }
  fs.writeFileSync(file, buf);
}

/**
 * 32-bit IEEE float WAV (format tag 3).
 *
 * The reader already accepted this format but the writer refused it, so a
 * float32 file could be read and never produced. Float32 is the correct
 * intermediate format for a recording and mixing workflow: it carries the full
 * dynamic range of the engine with no quantisation and no dither, so material
 * can pass through the file layer without becoming the audible limitation.
 *
 * Samples are written unclamped. Values beyond +/-1 are representable in float
 * and clamping here would destroy headroom that a later gain stage can recover;
 * the limiter and the fixed-point export paths are where a ceiling belongs.
 */
function writeWavFloat32(file, planes, sampleRate) {
  const channels = planes.length;
  const frames = planes[0].length;
  const bytes = 4;
  const dataLen = frames * channels * bytes;
  const buf = Buffer.alloc(44 + dataLen);

  buf.write('RIFF', 0, 'ascii'); buf.writeUInt32LE(36 + dataLen, 4); buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii'); buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(3, 20); // WAVE_FORMAT_IEEE_FLOAT
  buf.writeUInt16LE(channels, 22); buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * channels * bytes, 28);
  buf.writeUInt16LE(channels * bytes, 32); buf.writeUInt16LE(32, 34);
  buf.write('data', 36, 'ascii'); buf.writeUInt32LE(dataLen, 40);

  let p = 44;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < channels; c++) {
      buf.writeFloatLE(planes[c][i], p);
      p += bytes;
    }
  }
  fs.writeFileSync(file, buf);
}

module.exports = { readWav, writeWav, writeWavFloat32 };
