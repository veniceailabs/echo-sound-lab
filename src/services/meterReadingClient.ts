/**
 * Measures the meter readout (LUFS, true peak, LU range) without freezing the page: in a Web Worker where the
 * browser has one, on the main thread where it does not. True peak on a whole song takes a few seconds.
 */

import { meterReadingOf, type MeterReading } from './meterReading';

export interface MeterReadingRequest { channels: Float32Array[]; sampleRate: number }
export type MeterReadingResponse = { type: 'done'; reading: MeterReading } | { type: 'failed'; error: string };

let workerBroken = false;

/** Copies the audio it is given, so the buffer can keep playing while it is measured. */
export function measureMeterReading(buffer: AudioBuffer): Promise<MeterReading> {
  const copy = () => Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, c) => Float32Array.from(buffer.getChannelData(c)));
  const sampleRate = buffer.sampleRate;
  const onMainThread = async () => {
    await new Promise((r) => setTimeout(r, 30));
    return meterReadingOf(copy(), sampleRate);
  };
  if (workerBroken || typeof Worker === 'undefined') return onMainThread();
  let worker: Worker;
  try {
    worker = new Worker(new URL('../workers/meterReading.worker.ts', import.meta.url), { type: 'module' });
  } catch {
    workerBroken = true;
    return onMainThread();
  }
  return new Promise<MeterReading>((resolve, reject) => {
    worker.onmessage = (event: MessageEvent<MeterReadingResponse>) => {
      worker.terminate();
      if (event.data.type === 'done') resolve(event.data.reading);
      else reject(new Error(event.data.error));
    };
    worker.onerror = (event) => {
      console.warn('[Meter] the background worker failed; measuring on the main thread', event.message);
      workerBroken = true;
      worker.terminate();
      onMainThread().then(resolve, reject);
    };
    const channels = copy();
    const request: MeterReadingRequest = { channels, sampleRate };
    worker.postMessage(request, channels.map((c) => c.buffer as ArrayBuffer));
  });
}
