/**
 * Records a vocal take on the same audio clock as the beat, so it can be lined up to the sample.
 *
 * The mic is read inside the Studio's own AudioContext by a tiny AudioWorklet that stamps every batch of samples
 * with its audio-clock frame. Where AudioWorklet is missing, a ScriptProcessor does the same job less exactly
 * (the take is still lined up, just by an estimate). Nothing the mic hears is sent to the speakers.
 */

const WORKLET_URL = '/worklets/esl-take-capture-processor.js';
const WORKLET_NAME = 'esl-take-capture';
const FALLBACK_BUFFER = 2048;
/** A take longer than this is cut, so a forgotten Record button cannot fill the memory. */
const MAX_TAKE_SECONDS = 20 * 60;

export interface CaptureChunk { frame: number; samples: Float32Array }

export interface CapturedTake {
  samples: Float32Array;
  /** Audio-clock frame of samples[0]. */
  firstFrame: number;
  sampleRate: number;
  /** Loudest sample in the take (0..1). */
  peak: number;
  /** 'worklet' is exact to the sample; 'fallback' is an estimate. */
  clock: 'worklet' | 'fallback';
}

export interface LiveTake {
  /** Audio-clock frame of the first captured sample. */
  firstFrame: number;
  clock: 'worklet' | 'fallback';
  /** The loudest recent sample (0..1), for a level meter. */
  level(): number;
  /** Stop listening and get the take. Safe to call more than once. */
  stop(): Promise<CapturedTake>;
}

/** Lay batches end to end by their audio-clock frames. A gap (a skipped block) is filled with silence, so time never slips. */
export function assembleChunks(chunks: CaptureChunk[], sampleRate: number): { samples: Float32Array; firstFrame: number } {
  if (chunks.length === 0) return { samples: new Float32Array(0), firstFrame: 0 };
  const sorted = [...chunks].sort((a, b) => a.frame - b.frame);
  const firstFrame = sorted[0].frame;
  const last = sorted[sorted.length - 1];
  const total = Math.min(last.frame + last.samples.length - firstFrame, Math.round(MAX_TAKE_SECONDS * sampleRate));
  const samples = new Float32Array(Math.max(0, total));
  for (const chunk of sorted) {
    const at = chunk.frame - firstFrame;
    if (at >= samples.length) break;
    samples.set(chunk.samples.subarray(0, Math.min(chunk.samples.length, samples.length - at)), at);
  }
  return { samples, firstFrame };
}

export class MicError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MicError';
  }
}

/** Plain words for why the mic would not open. */
export function micErrorMessage(error: unknown): string {
  if (error instanceof MicError) return error.message;
  const name = (error as { name?: string } | null)?.name ?? '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return 'Echo Sound Lab needs your microphone to record. Allow the microphone for this site in your browser, then press Record again.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') return 'We could not find a microphone. Plug one in, or check your sound settings, then press Record again.';
  if (name === 'NotReadableError' || name === 'TrackStartError') return 'Another app is using your microphone. Close it, then press Record again.';
  return 'The microphone did not start. Please press Record again.';
}

/** Open the mic for a vocal: one channel, with the browser's voice-call processing off so the take sounds natural. */
export async function openMicrophone(): Promise<MediaStream> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new MicError('This browser cannot record. Please try Chrome, Edge, Firefox or Safari.');
  }
  const audio: MediaTrackConstraints = {
    channelCount: { ideal: 1 },
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
  };
  try {
    return await navigator.mediaDevices.getUserMedia({ audio });
  } catch (error) {
    if ((error as { name?: string })?.name === 'OverconstrainedError') return navigator.mediaDevices.getUserMedia({ audio: true });
    throw error;
  }
}

/** The mic's own delay, where the browser reports it. */
export function inputLatencyOf(stream: MediaStream): number | null {
  const settings = stream.getAudioTracks()[0]?.getSettings() as (MediaTrackSettings & { latency?: number }) | undefined;
  const latency = settings?.latency;
  return typeof latency === 'number' && latency >= 0 && latency < 0.5 ? latency : null;
}

/** Our best estimate of the round trip (speakers out, mic back in) when it cannot be measured. */
export function estimatedRoundTrip(ctx: AudioContext, stream: MediaStream): number {
  const out = (ctx.baseLatency || 0) + (ctx.outputLatency || 0);
  const input = inputLatencyOf(stream) ?? 0.01;
  return Math.min(0.5, out + input);
}

const loaded = new WeakMap<BaseAudioContext, Promise<boolean>>();
function loadWorklet(ctx: AudioContext): Promise<boolean> {
  if (!ctx.audioWorklet || typeof AudioWorkletNode === 'undefined') return Promise.resolve(false);
  let job = loaded.get(ctx);
  if (!job) {
    job = ctx.audioWorklet.addModule(WORKLET_URL).then(
      () => true,
      (error) => {
        console.warn('[Take] capture worklet did not load, using the fallback', error);
        return false;
      },
    );
    loaded.set(ctx, job);
  }
  return job;
}

/** Start listening to the mic on the Studio's clock. Resolves once the first samples have arrived. */
export async function startTake(ctx: AudioContext, stream: MediaStream): Promise<LiveTake> {
  const source = ctx.createMediaStreamSource(stream);
  const silent = ctx.createGain();
  silent.gain.value = 0; // keeps the capture node pulled by the graph without sending the mic to the speakers
  silent.connect(ctx.destination);
  const chunks: CaptureChunk[] = [];
  let recentPeak = 0;
  let recentAt = 0;
  let firstArrived: (frame: number) => void = () => {};
  const first = new Promise<number>((resolve) => { firstArrived = resolve; });
  const onChunk = (frame: number, samples: Float32Array, peak: number) => {
    if (chunks.length === 0) firstArrived(frame);
    chunks.push({ frame, samples });
    recentPeak = Math.max(peak, recentPeak * 0.6);
    recentAt = performance.now();
  };

  let clock: 'worklet' | 'fallback' = 'worklet';
  let finish: () => Promise<void>;
  if (await loadWorklet(ctx)) {
    const node = new AudioWorkletNode(ctx, WORKLET_NAME, {
      numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: 'explicit', channelInterpretation: 'speakers',
    });
    let done: () => void = () => {};
    const stopped = new Promise<void>((resolve) => { done = resolve; });
    node.port.onmessage = (event: MessageEvent<{ type: string; frame: number; samples: Float32Array; peak: number }>) => {
      if (event.data.type === 'chunk') onChunk(event.data.frame, event.data.samples, event.data.peak);
      else if (event.data.type === 'done') done();
    };
    source.connect(node);
    node.connect(silent);
    finish = async () => {
      node.port.postMessage({ type: 'stop' });
      await Promise.race([stopped, new Promise((r) => setTimeout(r, 800))]);
      node.port.onmessage = null;
      try { source.disconnect(); node.disconnect(); } catch { /* already disconnected */ }
    };
  } else {
    clock = 'fallback';
    const processor = ctx.createScriptProcessor(FALLBACK_BUFFER, 1, 1);
    let nextFrame = -1;
    processor.onaudioprocess = (event) => {
      const data = Float32Array.from(event.inputBuffer.getChannelData(0));
      if (nextFrame < 0) {
        // the input block was heard about two buffers before the time it is due to be played back
        const due = event.playbackTime > 0 ? event.playbackTime : ctx.currentTime;
        nextFrame = Math.max(0, Math.round(due * ctx.sampleRate) - (event.playbackTime > 0 ? 2 : 1) * FALLBACK_BUFFER);
      }
      let peak = 0;
      for (let i = 0; i < data.length; i++) peak = Math.max(peak, Math.abs(data[i]));
      onChunk(nextFrame, data, peak);
      nextFrame += data.length;
    };
    source.connect(processor);
    processor.connect(silent);
    finish = async () => {
      processor.onaudioprocess = null;
      try { source.disconnect(); processor.disconnect(); } catch { /* already disconnected */ }
    };
  }

  const firstFrame = await Promise.race([
    first,
    new Promise<number>((_, reject) => setTimeout(() => reject(new MicError('The microphone did not start. Please press Record again.')), 4000)),
  ]).catch(async (error) => {
    await finish();
    try { silent.disconnect(); } catch { /* ignore */ }
    throw error;
  });

  let result: Promise<CapturedTake> | null = null;
  return {
    firstFrame,
    clock,
    level: () => (performance.now() - recentAt > 250 ? 0 : recentPeak),
    stop: () => {
      if (!result) {
        result = (async () => {
          await finish();
          try { silent.disconnect(); } catch { /* ignore */ }
          const { samples, firstFrame: start } = assembleChunks(chunks, ctx.sampleRate);
          let peak = 0;
          for (let i = 0; i < samples.length; i++) { const a = Math.abs(samples[i]); if (a > peak) peak = a; }
          return { samples, firstFrame: start, sampleRate: ctx.sampleRate, peak, clock };
        })();
      }
      return result;
    },
  };
}
