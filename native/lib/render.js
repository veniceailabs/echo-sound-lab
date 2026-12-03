// Latency-compensated offline rendering.
//
// Shared by every delivery path so there is one implementation of alignment
// rather than a copy per caller. The compensation is derived from the engine's
// reported latency; no sample count is hardcoded here or anywhere else.
//
// THE PROBLEM THIS SOLVES
//
// The chain is causal and the limiter looks ahead, so output lags input by the
// engine's declared latency. Rendering naively produced a file that was late by
// that much AND the same length as its source, which silently truncated the
// final milliseconds. Measured before this existed: 242 samples of lag at
// 48 kHz with 5 ms of the ending lost.
//
// HOW IT WORKS
//
//   1. Ask the engine how much latency it has.
//   2. Feed that many samples of silence past the end of the source, so the
//      last real samples are pushed all the way through the delay line instead
//      of being left inside it.
//   3. Discard exactly that many samples from the front of the result, which is
//      the priming region containing no source audio.
//   4. Keep the source's frame count, so the render is the same length as what
//      the user handed in.
//
// WHAT IS NOT COMPENSATED, DELIBERATELY
//
// The EQ and the multiband crossovers are minimum-phase: they have
// frequency-dependent group delay and ring, but no bulk delay. A single-sample
// impulse emerges starting on the declared-latency sample and then smears over
// the following samples, so its PEAK sits a couple of samples later than its
// onset. That is the filter's impulse response, not latency, and it cannot be
// corrected by a fixed offset because it differs per frequency. Only causal bulk
// delay is compensable.

/**
 * Render planar audio through an engine with its latency compensated.
 *
 * @param {object} engine        A MasteringEngine, already configured.
 * @param {Float32Array[]} planes Source audio, one array per channel.
 * @param {number} frames        Frames to return. Defaults to the source length.
 * @returns {{planes: Float32Array[], latency: number}}
 */
function renderCompensated(engine, planes, frames = planes[0].length) {
  if (!Array.isArray(planes) || planes.length === 0) {
    throw new Error('renderCompensated: at least one channel is required');
  }
  for (let c = 1; c < planes.length; c++) {
    if (planes[c].length !== planes[0].length) {
      throw new Error(
        `renderCompensated: channel ${c} has ${planes[c].length} frames but ` +
        `channel 0 has ${planes[0].length}`,
      );
    }
  }

  // Derived, never assumed.
  const latency = engine.getLatencySamples();

  // Silence past the end flushes the delay line, so audio in the final
  // milliseconds reaches the output instead of being stranded inside it.
  const padded = planes.map((plane) => {
    const p = new Float32Array(plane.length + latency);
    p.set(plane, 0);
    return p;
  });

  let out;
  if (planes.length === 2) {
    // Stereo goes through the linked path: channel-summed loudness, one shared
    // makeup gain, stereo-linked dynamics.
    out = engine.processStereo(padded[0], padded[1]);
  } else if (planes.length === 1) {
    out = [engine.process(padded[0], 1)];
  } else {
    throw new Error(`renderCompensated: unsupported channel count ${planes.length}`);
  }

  if (latency > 0) {
    // Drop the priming region; keep the source's duration.
    out = out.map((plane) => plane.subarray(latency, latency + frames));
  } else {
    out = out.map((plane) => plane.subarray(0, frames));
  }

  return { planes: out, latency };
}

module.exports = { renderCompensated };
