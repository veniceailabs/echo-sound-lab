/**
 * Runs the song finisher (services/finishSong.ts) without freezing the page: in a Web Worker where the browser
 * has one, on the main thread where it does not. One client per version of the song; it keeps the finisher,
 * and with it the slow tone work, for as long as the song is unchanged.
 */

import { SongFinisher, type FinishChoices, type FinishInput, type FinishReport, type FinishStep } from './finishSong';

export type FinishWorkerRequest =
  | { type: 'load'; sampleRate: number; beat: Float32Array[] | null; vocal: Float32Array[]; bpm?: number }
  | { type: 'finish'; requestId: number; choices: FinishChoices; wantPlain: boolean };

export type FinishWorkerResponse =
  | { type: 'step'; requestId: number; step: FinishStep }
  | { type: 'done'; requestId: number; channels: Float32Array[]; plain: Float32Array[] | null; report: FinishReport; ms: number }
  | { type: 'failed'; requestId: number; error: string };

export interface FinishResult {
  channels: Float32Array[];
  /** The plain mix, the first time only (it does not change while the song does not). */
  plain: Float32Array[] | null;
  report: FinishReport;
}

export interface FinishClient {
  finish(choices: FinishChoices, onStep: (step: FinishStep) => void): Promise<FinishResult>;
  dispose(): void;
}

const transferList = (...sets: (Float32Array[] | null)[]) => sets.flatMap((s) => (s ? s.map((c) => c.buffer as ArrayBuffer) : []));
const copyOf = (channels: Float32Array[]) => channels.map((c) => Float32Array.from(c));

function mainThreadClient(input: FinishInput): FinishClient {
  const finisher = new SongFinisher(input);
  let plainSent = false;
  return {
    async finish(choices, onStep) {
      onStep('balance');
      await new Promise((r) => setTimeout(r, 30)); // let "Finishing" paint before the heavy work
      const { channels, report } = finisher.finish(choices, onStep);
      const plain = plainSent ? null : copyOf(finisher.plain());
      plainSent = true;
      return { channels, plain, report };
    },
    dispose() { /* nothing held outside the finisher */ },
  };
}

let workerBroken = false;

/**
 * `input` is handed over: its arrays may be moved to the worker, so do not use them afterwards. If the worker
 * fails, the waiting finish is refused with a "try again" message and later clients finish on the main thread.
 */
export function createFinishClient(input: FinishInput): FinishClient {
  if (workerBroken || typeof Worker === 'undefined') return mainThreadClient(input);
  let worker: Worker;
  try {
    worker = new Worker(new URL('../workers/finishSong.worker.ts', import.meta.url), { type: 'module' });
  } catch {
    workerBroken = true;
    return mainThreadClient(input);
  }
  let nextId = 1;
  let plainSent = false;
  let dead = false;
  const pending = new Map<number, { resolve: (r: FinishResult) => void; reject: (e: Error) => void; onStep: (s: FinishStep) => void }>();
  const rejectAll = (message: string) => {
    for (const [, job] of pending) job.reject(new Error(message));
    pending.clear();
  };

  worker.onmessage = (event: MessageEvent<FinishWorkerResponse>) => {
    const msg = event.data;
    const job = pending.get(msg.requestId);
    if (!job) return;
    if (msg.type === 'step') { job.onStep(msg.step); return; }
    pending.delete(msg.requestId);
    if (msg.type === 'failed') { job.reject(new Error(msg.error)); return; }
    console.info(`[Finish] finished in ${Math.round(msg.ms)} ms (${msg.report.kind}, vocal polish ${msg.report.vocal.applied ? 'on' : 'off'}, balance ${msg.report.balance.applied ? 'on' : 'off'}, tone ${msg.report.tone.applied ? 'on' : 'off'})`);
    job.resolve({ channels: msg.channels, plain: msg.plain, report: msg.report });
  };
  worker.onerror = (event) => {
    console.warn('[Finish] the background worker failed; later finishes run on the main thread', event.message);
    workerBroken = true;
    dead = true;
    worker.terminate();
    rejectAll('Something went wrong while finishing your song. Please press Finish again.');
  };

  const load: FinishWorkerRequest = { type: 'load', sampleRate: input.sampleRate, beat: input.beat, vocal: input.vocal, bpm: input.bpm };
  worker.postMessage(load, transferList(input.beat, input.vocal));

  return {
    finish(choices, onStep) {
      if (dead) return Promise.reject(new Error('Something went wrong while finishing your song. Please press Finish again.'));
      const requestId = nextId++;
      const wantPlain = !plainSent;
      plainSent = true;
      return new Promise<FinishResult>((resolve, reject) => {
        pending.set(requestId, { resolve, reject, onStep });
        const request: FinishWorkerRequest = { type: 'finish', requestId, choices, wantPlain };
        worker.postMessage(request);
      });
    },
    dispose() {
      dead = true;
      worker.terminate();
      rejectAll('cancelled');
    },
  };
}
