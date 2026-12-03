/**
 * Finishes a song off the main thread. Shaping the tone of a three-minute song is several seconds of number
 * crunching, which would freeze the page (and the before/after player) if it ran there. The finisher stays
 * loaded between requests, so a second finish of the same song skips the work it already did.
 */

import { SongFinisher } from '../services/finishSong';
import type { FinishWorkerRequest, FinishWorkerResponse } from '../services/finishSongClient';

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<FinishWorkerRequest>) => void) | null;
  postMessage: (message: FinishWorkerResponse, transfer?: Transferable[]) => void;
};

let finisher: SongFinisher | null = null;

scope.onmessage = (event) => {
  const msg = event.data;
  if (msg.type === 'load') {
    finisher = new SongFinisher({ sampleRate: msg.sampleRate, beat: msg.beat, vocal: msg.vocal, bpm: msg.bpm });
    return;
  }
  const { requestId, choices, wantPlain } = msg;
  try {
    if (!finisher) throw new Error('Nothing to finish yet.');
    const started = performance.now();
    const { channels, report } = finisher.finish(choices, (step) => scope.postMessage({ type: 'step', requestId, step }));
    const plain = wantPlain ? finisher.plain().map((c) => Float32Array.from(c)) : null;
    const transfer = [...channels, ...(plain ?? [])].map((c) => c.buffer as ArrayBuffer);
    scope.postMessage({ type: 'done', requestId, channels, plain, report, ms: performance.now() - started }, transfer);
  } catch (error) {
    scope.postMessage({ type: 'failed', requestId, error: error instanceof Error ? error.message : String(error) });
  }
};
