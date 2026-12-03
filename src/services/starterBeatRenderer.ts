/**
 * Gets a starter beat's samples without freezing the page: in a Web Worker where the browser has them, on the
 * main thread (after letting the page paint) where it does not. Each beat is made once per sample rate and
 * kept for the visit, so previewing and then using a beat costs one render.
 */

import {
  STARTER_BEATS, type RenderedStarterBeat, type StarterBeatId, type StarterBeatSection,
} from './starterBeatCatalog';

export interface StarterBeatRenderRequest { requestId: number; id: StarterBeatId; sampleRate: number }

export type StarterBeatRenderResponse =
  | { requestId: number; ok: true; left: Float32Array; right: Float32Array; barSeconds: number; sections: StarterBeatSection[]; ms: number }
  | { requestId: number; ok: false; error: string };

const cache = new Map<string, Promise<RenderedStarterBeat>>();
const pending = new Map<number, (response: StarterBeatRenderResponse) => void>();
let worker: Worker | null = null;
let workerBroken = false;
let nextRequestId = 1;

function getWorker(): Worker | null {
  if (workerBroken || typeof Worker === 'undefined') return null;
  if (worker) return worker;
  try {
    worker = new Worker(new URL('../workers/starterBeat.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (event: MessageEvent<StarterBeatRenderResponse>) => {
      const resolve = pending.get(event.data.requestId);
      pending.delete(event.data.requestId);
      resolve?.(event.data);
    };
    worker.onerror = (event) => {
      // The worker itself failed to load or crashed: answer everything waiting with an error, and make
      // later beats on the main thread instead.
      console.warn('[StarterBeats] worker failed, making beats on the main thread instead', event.message);
      workerBroken = true;
      worker?.terminate();
      worker = null;
      for (const [requestId, resolve] of pending) resolve({ requestId, ok: false, error: 'worker failed' });
      pending.clear();
    };
    return worker;
  } catch {
    workerBroken = true;
    return null;
  }
}

async function renderOnMainThread(id: StarterBeatId, sampleRate: number): Promise<RenderedStarterBeat> {
  await new Promise((resolve) => setTimeout(resolve, 30)); // let "Making your beat" paint first
  const { renderStarterBeat } = await import('./starterBeats');
  return renderStarterBeat(id, sampleRate);
}

async function renderInWorker(id: StarterBeatId, sampleRate: number): Promise<RenderedStarterBeat> {
  const w = getWorker();
  if (!w) return renderOnMainThread(id, sampleRate);
  const requestId = nextRequestId++;
  const response = await new Promise<StarterBeatRenderResponse>((resolve) => {
    pending.set(requestId, resolve);
    w.postMessage({ requestId, id, sampleRate } satisfies StarterBeatRenderRequest);
  });
  if ('error' in response) {
    if (workerBroken) return renderOnMainThread(id, sampleRate);
    throw new Error(response.error);
  }
  console.info(`[StarterBeats] made "${id}" at ${sampleRate} Hz in ${Math.round(response.ms)} ms`);
  const info = STARTER_BEATS.find((b) => b.id === id)!;
  return { info, sampleRate, channels: [response.left, response.right], barSeconds: response.barSeconds, sections: response.sections };
}

/** The beat's samples, made once per visit for each sample rate. A failed render is not kept, so a retry works. */
export function getStarterBeat(id: StarterBeatId, sampleRate: number): Promise<RenderedStarterBeat> {
  const key = `${id}@${sampleRate}`;
  let job = cache.get(key);
  if (!job) {
    job = renderInWorker(id, sampleRate);
    job.catch(() => cache.delete(key));
    cache.set(key, job);
  }
  return job;
}

/** The beat as an AudioBuffer for the given context, ready to play or to hand to the Studio. */
export async function getStarterBeatBuffer(id: StarterBeatId, ctx: BaseAudioContext): Promise<{ buffer: AudioBuffer; beat: RenderedStarterBeat }> {
  const beat = await getStarterBeat(id, ctx.sampleRate);
  const [left, right] = beat.channels;
  const buffer = ctx.createBuffer(2, left.length, ctx.sampleRate);
  buffer.copyToChannel(left, 0);
  buffer.copyToChannel(right, 1);
  return { buffer, beat };
}
