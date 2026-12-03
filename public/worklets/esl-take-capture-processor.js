/**
 * Echo Sound Lab take capture (AudioWorklet).
 *
 * Hands the mic's samples to the page in batches, each stamped with the exact audio-clock frame it started on.
 * Because the beat plays on the same clock, a take can be lined up with the beat to the sample.
 * It listens only: nothing it hears is sent to the speakers.
 */

class EslTakeCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.size = 2048;
    this.buffer = new Float32Array(this.size);
    this.fill = 0;
    this.startFrame = -1;
    this.peak = 0;
    this.running = true;
    this.port.onmessage = (event) => {
      if (event.data && event.data.type === 'stop') {
        this.flush();
        this.running = false;
        this.port.postMessage({ type: 'done' });
      }
    };
  }

  flush() {
    if (this.fill > 0) {
      const samples = this.buffer.slice(0, this.fill);
      this.port.postMessage({ type: 'chunk', frame: this.startFrame, samples, peak: this.peak }, [samples.buffer]);
    }
    this.fill = 0;
    this.startFrame = -1;
    this.peak = 0;
  }

  process(inputs) {
    if (!this.running) return false;
    const channels = inputs[0];
    if (!channels || channels.length === 0) return true;
    const data = channels[0];
    // every batch is continuous on the audio clock; if a block was skipped, start a new batch
    if (this.startFrame >= 0 && currentFrame !== this.startFrame + this.fill) this.flush();
    if (this.startFrame < 0) this.startFrame = currentFrame;
    let i = 0;
    while (i < data.length) {
      const n = Math.min(data.length - i, this.size - this.fill);
      for (let j = 0; j < n; j++) {
        const v = data[i + j];
        this.buffer[this.fill + j] = v;
        const a = v < 0 ? -v : v;
        if (a > this.peak) this.peak = a;
      }
      this.fill += n;
      i += n;
      if (this.fill >= this.size) {
        this.flush();
        if (i < data.length) this.startFrame = currentFrame + i;
      }
    }
    return true;
  }
}

registerProcessor('esl-take-capture', EslTakeCaptureProcessor);
