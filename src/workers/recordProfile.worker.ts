/**
 * Measures a record (or a finished song) off the main thread, so the page stays smooth while a whole record is
 * read. One request per worker; the client starts a fresh one each time.
 */

import { profileOf } from '../services/recordCompare';
import type { RecordProfileRequest, RecordProfileResponse } from '../services/recordProfileClient';

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<RecordProfileRequest>) => void) | null;
  postMessage: (message: RecordProfileResponse) => void;
};

scope.onmessage = (event) => {
  const { channels, sampleRate } = event.data;
  try {
    scope.postMessage({ type: 'done', profile: profileOf(channels, sampleRate) });
  } catch (error) {
    scope.postMessage({ type: 'failed', error: error instanceof Error ? error.message : String(error) });
  }
};
