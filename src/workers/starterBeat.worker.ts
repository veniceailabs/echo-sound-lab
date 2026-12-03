/**
 * Makes a starter beat off the main thread. A full song takes a second or two of pure number crunching, which
 * would freeze the page if it ran there. The samples come back as transferred buffers, so nothing is copied.
 */

import { renderStarterBeat } from '../services/starterBeats';
import type { StarterBeatRenderRequest, StarterBeatRenderResponse } from '../services/starterBeatRenderer';

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<StarterBeatRenderRequest>) => void) | null;
  postMessage: (message: StarterBeatRenderResponse, transfer?: Transferable[]) => void;
};

scope.onmessage = (event) => {
  const { requestId, id, sampleRate } = event.data;
  try {
    const started = performance.now();
    const beat = renderStarterBeat(id, sampleRate);
    const [left, right] = beat.channels;
    scope.postMessage(
      { requestId, ok: true, left, right, barSeconds: beat.barSeconds, sections: beat.sections, ms: performance.now() - started },
      [left.buffer, right.buffer],
    );
  } catch (error) {
    scope.postMessage({ requestId, ok: false, error: error instanceof Error ? error.message : String(error) });
  }
};
