import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { describeServerAudioNetworkError, readServerAudioResult } from '../services/serverAudioResult';
import { BatchProcessingService } from '../services/batchProcessingService';

/**
 * How the app reads the server audio routes. Before this change the mixing
 * console showed an alert with the HTTP status text ("Mixing failed: Service
 * Unavailable"), and batch processing marked a file done whenever the server
 * answered 200, even with no file in the answer.
 */

const answer = (payload: unknown, status = 200, statusText = '') =>
  new Response(typeof payload === 'string' ? payload : JSON.stringify(payload), { status, statusText });

describe('readServerAudioResult', () => {
  it('says server rendering is not set up when the route is browser-only', async () => {
    const result = await readServerAudioResult(
      answer({ error: 'Server mixing is not set up on this deployment', configured: false, mode: 'browser-only' }, 503),
      'mixing',
    );
    expect(result).toEqual({
      ok: false,
      browserOnly: true,
      message: 'Server mixing is not set up yet. Use the in-browser tools for now.',
    });
  });

  it('passes on the server\'s reason when a job fails', async () => {
    const result = await readServerAudioResult(
      answer({ error: 'The mastering server could not finish: Could not decode audio', configured: true }, 502),
      'mastering',
    );
    expect(result).toEqual({ ok: false, browserOnly: false, message: 'The mastering server could not finish: Could not decode audio' });
  });

  it('falls back to the status when the error answer is not JSON', async () => {
    const result = await readServerAudioResult(answer('<html>gateway</html>', 504, 'Gateway Timeout'), 'mixing');
    expect(result).toEqual({ ok: false, browserOnly: false, message: 'The server answered 504 Gateway Timeout.' });
  });

  it('treats a 200 with no playable file as a failure', async () => {
    for (const payload of [{ status: 'success' }, { downloadUrl: '' }, { downloadUrl: 'javascript:alert(1)' }, { downloadUrl: 'http://x.test/a.wav' }]) {
      const result = await readServerAudioResult(answer(payload), 'mixing');
      expect(result).toEqual({ ok: false, browserOnly: false, message: 'The mixing finished without a file to play or download.' });
    }
  });

  it('returns the file and its metadata when audio came back', async () => {
    const result = await readServerAudioResult(answer({ downloadUrl: 'data:audio/wav;base64,UklGRg==', metadata: { lufs: -14 } }), 'mastering');
    expect(result).toEqual({ ok: true, downloadUrl: 'data:audio/wav;base64,UklGRg==', metadata: { lufs: -14 } });
  });

  it('words a failed request in plain language', () => {
    expect(describeServerAudioNetworkError(new TypeError('Failed to fetch'), 'mixing')).toBe(
      'Could not reach the mixing server (Failed to fetch). Check your connection and try again.',
    );
  });
});

describe('batch processing with the server audio routes', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const runOne = async (processingType: 'mastering' | 'mixing' | 'enhancement') => {
    const service = new BatchProcessingService();
    const job = service.createJob('Album', [{ name: 'Track 1.wav', url: 'blob:track-1', duration: 180 }], processingType, { genre: 'pop', targetLoudness: -14 });
    await service.startJob(job.id);
    return { service, job: service.getJob(job.id)!, file: service.getJob(job.id)!.files[0] };
  };

  it('fails a file with the reason when server mastering is not set up, instead of marking it done', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(new Uint8Array([82, 73, 70, 70])))
      .mockResolvedValueOnce(answer({ error: 'Server mastering is not set up', configured: false }, 503));

    const { file } = await runOne('mastering');
    expect(file.status).toBe('failed');
    expect(file.error).toBe('Server mastering is not set up yet. Use the in-browser tools for now.');
    expect(file.outputUrl).toBeUndefined();
    expect(fetchMock.mock.calls[1][0]).toBe('/api/proxy/mastering/process');
  });

  it('completes a file only when audio came back, and sends the vocal chain to its own route', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(new Uint8Array([82, 73, 70, 70])))
      .mockResolvedValueOnce(answer({ downloadUrl: 'data:audio/wav;base64,UklGRg==', metadata: { sibilance_level: 40 } }));

    const { file } = await runOne('enhancement');
    expect(fetchMock.mock.calls[1][0]).toBe('/api/proxy/vocal-enhancement/process');
    const sent = fetchMock.mock.calls[1][1].body as FormData;
    expect(sent.get('audio')).toBeInstanceOf(Blob);
    expect(sent.get('targetLoudness')).toBe('-14');
    expect(file.status).toBe('completed');
    expect(file.outputUrl).toBe('data:audio/wav;base64,UklGRg==');
    expect(file.metadata).toEqual({ sibilance_level: 40 });
  });

  it('does not send a missing source file off for processing', async () => {
    fetchMock.mockResolvedValueOnce(new Response('Not found', { status: 404 }));
    const { file } = await runOne('mixing');
    expect(file.status).toBe('failed');
    expect(file.error).toBe('Could not read Track 1.wav: the file answered 404.');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('says the server could not be reached when the request itself fails', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3])))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const { file } = await runOne('mixing');
    expect(file.status).toBe('failed');
    expect(file.error).toBe('Could not reach the mixing server (Failed to fetch). Check your connection and try again.');
  });
});
