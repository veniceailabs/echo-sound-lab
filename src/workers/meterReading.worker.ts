/** Measures the meter readout off the main thread. One request per worker; the client starts a fresh one each time. */

import { meterReadingOf } from '../services/meterReading';
import type { MeterReadingRequest, MeterReadingResponse } from '../services/meterReadingClient';

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<MeterReadingRequest>) => void) | null;
  postMessage: (message: MeterReadingResponse) => void;
};

scope.onmessage = (event) => {
  const { channels, sampleRate } = event.data;
  try {
    scope.postMessage({ type: 'done', reading: meterReadingOf(channels, sampleRate) });
  } catch (error) {
    scope.postMessage({ type: 'failed', error: error instanceof Error ? error.message : String(error) });
  }
};
