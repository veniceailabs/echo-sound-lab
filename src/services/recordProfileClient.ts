/**
 * Measures a record or a finished song for "Compare with a record you love" without freezing the page: in a Web
 * Worker where the browser has one, on the main thread where it does not. A whole record takes a few seconds.
 */

import { profileOf, type RecordProfile } from './recordCompare';

export interface RecordProfileRequest { channels: Float32Array[]; sampleRate: number }
export type RecordProfileResponse = { type: 'done'; profile: RecordProfile } | { type: 'failed'; error: string };

let workerBroken = false;

/** Copies the audio it is given, so the buffer can keep playing while it is measured. */
export function measureForCompare(buffer: AudioBuffer): Promise<RecordProfile> {
  const copy = () => Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, c) => Float32Array.from(buffer.getChannelData(c)));
  const sampleRate = buffer.sampleRate;
  const onMainThread = async () => {
    await new Promise((r) => setTimeout(r, 30)); // let the screen say "Listening" first
    return profileOf(copy(), sampleRate);
  };
  if (workerBroken || typeof Worker === 'undefined') return onMainThread();
  let worker: Worker;
  try {
    worker = new Worker(new URL('../workers/recordProfile.worker.ts', import.meta.url), { type: 'module' });
  } catch {
    workerBroken = true;
    return onMainThread();
  }
  return new Promise<RecordProfile>((resolve, reject) => {
    worker.onmessage = (event: MessageEvent<RecordProfileResponse>) => {
      worker.terminate();
      if (event.data.type === 'done') resolve(event.data.profile);
      else reject(new Error(event.data.error));
    };
    worker.onerror = (event) => {
      console.warn('[Compare] the background worker failed; measuring on the main thread', event.message);
      workerBroken = true;
      worker.terminate();
      onMainThread().then(resolve, reject);
    };
    const channels = copy(); // handed to the worker; a fallback makes its own copy
    const request: RecordProfileRequest = { channels, sampleRate };
    worker.postMessage(request, channels.map((c) => c.buffer as ArrayBuffer));
  });
}
