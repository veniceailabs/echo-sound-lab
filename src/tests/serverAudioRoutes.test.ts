import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import masteringHandler from '../../api/proxy/mastering/process.js';
import mixingHandler from '../../api/proxy/mixing/process.js';
import vocalHandler from '../../api/proxy/vocal-enhancement/process.js';
import { decodeAudioField, MAX_INLINE_AUDIO_BYTES } from '../../api/_lib/dsp-forward.js';

/**
 * Server audio routes on Vercel: mastering, mixing and vocal enhancement.
 *
 * Before this change mastering and mixing spawned python3 inside the function
 * and imported api/_lib/supabase.js, which does not exist, so every call crashed
 * while loading; vocal enhancement had no route at all. They now answer 503
 * configured:false when no audio server is set up, and otherwise forward to the
 * Python engine (backend/mastering_api.py) and only report success when audio
 * actually came back.
 */

const DSP_ENV_KEYS = ['PYTHON_BACKEND_URL', 'DSP_API_URL'];
const ENGINE = 'https://engine.example.test';

interface MockResponse {
  statusCode: number;
  headers: Record<string, string>;
  body: Buffer;
  setHeader: (name: string, value: string | number) => void;
  end: (chunk?: Buffer | string) => void;
}

function createResponse(): MockResponse {
  const res: MockResponse = {
    statusCode: 200,
    headers: {},
    body: Buffer.alloc(0),
    setHeader(name, value) {
      res.headers[name.toLowerCase()] = String(value);
    },
    end(chunk) {
      res.body = chunk === undefined ? Buffer.alloc(0) : Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    },
  };
  return res;
}

const json = (res: MockResponse) => JSON.parse(res.body.toString('utf-8'));

type Part = { name: string; data: string | Buffer; filename?: string; contentType?: string };

/** A multipart/form-data body the way a browser's FormData sends it. */
function multipart(parts: Part[]) {
  const boundary = '----eslTestBoundary7MA4YWxk';
  const chunks: Buffer[] = [];
  for (const part of parts) {
    let header = `--${boundary}\r\nContent-Disposition: form-data; name="${part.name}"`;
    if (part.filename !== undefined) header += `; filename="${part.filename}"`;
    header += '\r\n';
    if (part.contentType) header += `Content-Type: ${part.contentType}\r\n`;
    chunks.push(Buffer.from(`${header}\r\n`), Buffer.isBuffer(part.data) ? part.data : Buffer.from(part.data), Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { contentType: `multipart/form-data; boundary=${boundary}`, body: Buffer.concat(chunks) };
}

function request(options: { method?: string; headers?: Record<string, string>; body?: Buffer; ip?: string }) {
  return {
    method: options.method ?? 'POST',
    query: {},
    headers: { 'x-forwarded-for': options.ip ?? '203.0.113.7', ...(options.headers ?? {}) },
    body: options.body ?? Buffer.alloc(0),
  };
}

const uploadRequest = (parts: Part[], ip?: string) => {
  const { contentType, body } = multipart(parts);
  return request({ headers: { 'content-type': contentType }, body, ip });
};

const jsonRequest = (payload: unknown, ip?: string) =>
  request({ headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify(payload)), ip });

/** Every byte value, so a lossy text decode anywhere in the path would show. */
const BINARY_AUDIO = Buffer.from(Array.from({ length: 512 }, (_, index) => index % 256));
const RENDERED = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 1, 2, 250, 251, 252, 253, 254, 255])]);

const engineAnswer = (payload: unknown, status = 200) =>
  new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });

const mixSession = () => ({
  session: { id: 'mix_001', name: 'Night Drive', bpm: 92, channels: [{ id: 'vox', name: 'Lead Vox', fader: -6, pan: 0 }] },
  mix_state: { vox: { fader: -6 } },
  request_text: 'keep the vocal forward',
});

const handlers = [
  ['mastering', masteringHandler],
  ['mixing', mixingHandler],
  ['vocal enhancement', vocalHandler],
] as const;

const saved: Record<string, string | undefined> = {};
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  for (const key of DSP_ENV_KEYS) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
  (globalThis as any).__eslRateLimitStore = new Map();
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  for (const key of DSP_ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  vi.unstubAllGlobals();
});

describe('server audio routes with no audio server', () => {
  it.each(handlers)('%s answers 503 configured:false and calls nothing', async (label, handler) => {
    const res = createResponse();
    await handler(uploadRequest([{ name: 'audio', filename: 'a.wav', contentType: 'audio/wav', data: BINARY_AUDIO }]) as any, res as any);

    expect(res.statusCode).toBe(503);
    const body = json(res);
    expect(body.configured).toBe(false);
    expect(body.mode).toBe('browser-only');
    expect(body.error).toContain(`Server ${label} is not set up`);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(handlers)('%s refuses anything but POST', async (_label, handler) => {
    const res = createResponse();
    await handler(request({ method: 'GET' }) as any, res as any);
    expect(res.statusCode).toBe(405);
  });

  it.each(handlers)('%s answers a CORS preflight', async (_label, handler) => {
    const res = createResponse();
    await handler(request({ method: 'OPTIONS' }) as any, res as any);
    expect(res.statusCode).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe('*');
  });

  it('reads DSP_API_URL as well as PYTHON_BACKEND_URL', async () => {
    process.env.DSP_API_URL = `${ENGINE}/`;
    fetchMock.mockResolvedValue(engineAnswer({ audio_base64: RENDERED.toString('hex'), status: 'success' }));
    const res = createResponse();
    await masteringHandler(uploadRequest([{ name: 'audio', filename: 'a.wav', contentType: 'audio/wav', data: BINARY_AUDIO }]) as any, res as any);
    expect(res.statusCode).toBe(200);
    expect(fetchMock.mock.calls[0][0]).toBe(`${ENGINE}/master`);
  });
});

describe('mastering with an audio server', () => {
  beforeEach(() => {
    process.env.PYTHON_BACKEND_URL = ENGINE;
  });

  it('sends the upload to /master with the engine\'s field names and returns playable audio', async () => {
    fetchMock.mockResolvedValue(engineAnswer({ audio_base64: RENDERED.toString('hex'), metadata: { lufs: -14.1 }, status: 'success' }));
    const res = createResponse();
    await masteringHandler(
      uploadRequest([
        { name: 'audio', filename: 'take 3.wav', contentType: 'audio/wav', data: BINARY_AUDIO },
        { name: 'reference', filename: 'ref.wav', contentType: 'audio/wav', data: Buffer.from('REFERENCE') },
        { name: 'genre', data: 'hip-hop' },
        { name: 'style', data: 'warm' },
        { name: 'targetLoudness', data: '-12' },
      ]) as any,
      res as any,
    );

    expect(res.statusCode).toBe(200);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${ENGINE}/master`);
    expect(init.method).toBe('POST');
    const sent = init.body as FormData;
    const vocal = sent.get('vocal') as File;
    expect(vocal.name).toBe('take 3.wav');
    expect(Buffer.from(await vocal.arrayBuffer()).equals(BINARY_AUDIO)).toBe(true);
    expect(await (sent.get('reference') as File).text()).toBe('REFERENCE');
    expect(sent.get('genre')).toBe('hip-hop');
    expect(sent.get('style')).toBe('warm');
    expect(sent.get('target_loudness')).toBe('-12');
    expect(sent.has('audio')).toBe(false);

    const body = json(res);
    expect(body.status).toBe('success');
    expect(body.metadata).toEqual({ lufs: -14.1 });
    expect(body.sizeBytes).toBe(RENDERED.length);
    expect(body.downloadUrl.startsWith('data:audio/wav;base64,')).toBe(true);
    const returned = Buffer.from(body.downloadUrl.slice('data:audio/wav;base64,'.length), 'base64');
    expect(returned.equals(RENDERED)).toBe(true);
  });

  it('leaves out settings the app did not send, so the engine uses its defaults', async () => {
    fetchMock.mockResolvedValue(engineAnswer({ audio_base64: RENDERED.toString('hex') }));
    const res = createResponse();
    await masteringHandler(uploadRequest([{ name: 'vocal', filename: 'v.wav', contentType: 'audio/wav', data: BINARY_AUDIO }]) as any, res as any);

    expect(res.statusCode).toBe(200);
    const sent = fetchMock.mock.calls[0][1].body as FormData;
    expect([...sent.keys()]).toEqual(['vocal']);
  });

  it('rejects a loudness target that is not a sensible LUFS value, before calling the engine', async () => {
    for (const value of ['loud', '12', '-99']) {
      const res = createResponse();
      await masteringHandler(
        uploadRequest([
          { name: 'audio', filename: 'a.wav', contentType: 'audio/wav', data: BINARY_AUDIO },
          { name: 'target_loudness', data: value },
        ]) as any,
        res as any,
      );
      expect(res.statusCode).toBe(400);
      expect(json(res).error).toContain('target_loudness must be a number from -30 to 0');
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('asks for an audio file when none was uploaded', async () => {
    const res = createResponse();
    await masteringHandler(uploadRequest([{ name: 'genre', data: 'pop' }]) as any, res as any);
    expect(res.statusCode).toBe(400);
    expect(json(res).error).toContain('An audio file is required');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('asks for a form upload when sent JSON', async () => {
    const res = createResponse();
    await masteringHandler(jsonRequest({ vocal: 'base64...' }) as any, res as any);
    expect(res.statusCode).toBe(415);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('passes the engine\'s own reason on when mastering fails there', async () => {
    fetchMock.mockResolvedValue(engineAnswer({ error: 'Could not decode audio', status: 'failed' }, 500));
    const res = createResponse();
    await masteringHandler(uploadRequest([{ name: 'audio', filename: 'a.wav', contentType: 'audio/wav', data: BINARY_AUDIO }]) as any, res as any);
    expect(res.statusCode).toBe(502);
    expect(json(res)).toEqual({
      error: 'The mastering server could not finish: Could not decode audio',
      configured: true,
    });
  });

  it('keeps a 4xx from the engine, since that is about this upload', async () => {
    fetchMock.mockResolvedValue(engineAnswer({ detail: 'vocal: field required' }, 422));
    const res = createResponse();
    await masteringHandler(uploadRequest([{ name: 'audio', filename: 'a.wav', contentType: 'audio/wav', data: BINARY_AUDIO }]) as any, res as any);
    expect(res.statusCode).toBe(422);
    expect(json(res).error).toContain('vocal: field required');
  });

  it('says the server could not be reached when the network fails', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    const res = createResponse();
    await masteringHandler(uploadRequest([{ name: 'audio', filename: 'a.wav', contentType: 'audio/wav', data: BINARY_AUDIO }]) as any, res as any);
    expect(res.statusCode).toBe(502);
    expect(json(res).error).toBe('The mastering server could not be reached: fetch failed');
  });

  it('says the server took too long when it times out', async () => {
    fetchMock.mockRejectedValue(new DOMException('The operation timed out.', 'TimeoutError'));
    const res = createResponse();
    await masteringHandler(uploadRequest([{ name: 'audio', filename: 'a.wav', contentType: 'audio/wav', data: BINARY_AUDIO }]) as any, res as any);
    expect(res.statusCode).toBe(504);
    expect(json(res).error).toBe('The mastering server took too long to answer.');
    expect(fetchMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });

  it('never reports success when the engine sends back no audio', async () => {
    for (const payload of [{ status: 'success' }, { audio_base64: '' }, { audio_base64: 'not audio!' }]) {
      fetchMock.mockResolvedValueOnce(engineAnswer(payload));
      const res = createResponse();
      await masteringHandler(uploadRequest([{ name: 'audio', filename: 'a.wav', contentType: 'audio/wav', data: BINARY_AUDIO }]) as any, res as any);
      expect(res.statusCode).toBe(502);
      expect(json(res).error).toBe('The mastering server answered but sent back no audio.');
    }
  });

  it('refuses a non-JSON answer instead of guessing', async () => {
    fetchMock.mockResolvedValue(new Response('<html>Bad gateway</html>', { status: 200 }));
    const res = createResponse();
    await masteringHandler(uploadRequest([{ name: 'audio', filename: 'a.wav', contentType: 'audio/wav', data: BINARY_AUDIO }]) as any, res as any);
    expect(res.statusCode).toBe(502);
    expect(json(res).error).toContain('not JSON');
  });

  it('refuses audio too large to return through a Vercel function, with the size', async () => {
    const big = Buffer.alloc(MAX_INLINE_AUDIO_BYTES + 1, 7);
    fetchMock.mockResolvedValue(engineAnswer({ audio_base64: big.toString('hex') }));
    const res = createResponse();
    await masteringHandler(uploadRequest([{ name: 'audio', filename: 'a.wav', contentType: 'audio/wav', data: BINARY_AUDIO }]) as any, res as any);
    expect(res.statusCode).toBe(413);
    const body = json(res);
    expect(body.error).toContain('3.0 MB');
    expect(body.error).toContain('too large to send back from here');
    expect(body.downloadUrl).toBeUndefined();
    // The answer itself stays far under the 4.5 MB response cap.
    expect(res.body.length).toBeLessThan(10_000);
  });

  it('accepts audio right at the size limit, and its answer fits under Vercel\'s 4.5 MB cap', async () => {
    const atLimit = Buffer.alloc(MAX_INLINE_AUDIO_BYTES, 7);
    fetchMock.mockResolvedValue(engineAnswer({ audio_base64: atLimit.toString('hex') }));
    const res = createResponse();
    await masteringHandler(uploadRequest([{ name: 'audio', filename: 'a.wav', contentType: 'audio/wav', data: BINARY_AUDIO }]) as any, res as any);
    expect(res.statusCode).toBe(200);
    expect(res.body.length).toBeLessThan(4.5 * 1024 * 1024);
  });
});

describe('mixing with an audio server', () => {
  beforeEach(() => {
    process.env.PYTHON_BACKEND_URL = ENGINE;
  });

  it('reports the engine\'s placeholder /mix answer as an error, not a finished mix', async () => {
    // backend/mastering_api.py /mix today: a capabilities list and no audio.
    fetchMock.mockResolvedValue(engineAnswer({ status: 'success', message: 'Mixing engine ready', capabilities: ['multi-track mixing'] }));
    const payload = mixSession();
    const res = createResponse();
    await mixingHandler(jsonRequest(payload) as any, res as any);

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${ENGINE}/mix`);
    expect(init.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(JSON.parse(init.body)).toEqual(payload);

    expect(res.statusCode).toBe(502);
    expect(json(res).error).toBe('The mixing server answered but sent back no audio, so there is no mix to play yet.');
    expect(json(res).downloadUrl).toBeUndefined();
  });

  it('returns rendered audio as playable data when the engine sends it', async () => {
    fetchMock.mockResolvedValue(engineAnswer({ audio_base64: RENDERED.toString('hex'), metadata: { peak: -1 } }));
    const res = createResponse();
    await mixingHandler(jsonRequest(mixSession()) as any, res as any);
    expect(res.statusCode).toBe(200);
    const body = json(res);
    expect(Buffer.from(body.downloadUrl.split(',')[1], 'base64').equals(RENDERED)).toBe(true);
    expect(body.metadata).toEqual({ peak: -1 });
  });

  it('passes on an https download link from the engine, and nothing else', async () => {
    fetchMock.mockResolvedValueOnce(engineAnswer({ downloadUrl: 'https://cdn.example.test/mix.wav' }));
    let res = createResponse();
    await mixingHandler(jsonRequest(mixSession()) as any, res as any);
    expect(res.statusCode).toBe(200);
    expect(json(res).downloadUrl).toBe('https://cdn.example.test/mix.wav');

    for (const link of ['javascript:alert(1)', 'http://cdn.example.test/mix.wav', '/local/mix.wav']) {
      fetchMock.mockResolvedValueOnce(engineAnswer({ downloadUrl: link }));
      res = createResponse();
      await mixingHandler(jsonRequest(mixSession()) as any, res as any);
      expect(res.statusCode).toBe(502);
      expect(json(res).downloadUrl).toBeUndefined();
    }
  });

  it('asks for a session with channels before calling the engine', async () => {
    for (const payload of [{}, { session: {} }, { session: { channels: [] } }]) {
      const res = createResponse();
      await mixingHandler(jsonRequest(payload) as any, res as any);
      expect(res.statusCode).toBe(400);
    }
    const res = createResponse();
    await mixingHandler(request({ headers: { 'content-type': 'application/json' }, body: Buffer.from('{not json') }) as any, res as any);
    expect(res.statusCode).toBe(400);
    expect(json(res).error).toBe('Send the mix session as JSON.');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('vocal enhancement with an audio server', () => {
  beforeEach(() => {
    process.env.PYTHON_BACKEND_URL = ENGINE;
  });

  it('sends the vocal to /enhance-vocal with the engine\'s field names and returns its analysis', async () => {
    fetchMock.mockResolvedValue(engineAnswer({ audio_base64: RENDERED.toString('hex'), analysis: { sibilance_level: 0.4 } }));
    const res = createResponse();
    await vocalHandler(
      uploadRequest([
        { name: 'audio', filename: 'lead.wav', contentType: 'audio/wav', data: BINARY_AUDIO },
        { name: 'voiceType', data: 'rap' },
        { name: 'gender', data: 'female' },
        { name: 'intensity', data: 'subtle' },
      ]) as any,
      res as any,
    );

    expect(fetchMock.mock.calls[0][0]).toBe(`${ENGINE}/enhance-vocal`);
    const sent = fetchMock.mock.calls[0][1].body as FormData;
    expect((sent.get('vocal') as File).name).toBe('lead.wav');
    expect(sent.get('voice_type')).toBe('rap');
    expect(sent.get('gender')).toBe('female');
    expect(sent.get('intensity')).toBe('subtle');

    expect(res.statusCode).toBe(200);
    expect(json(res).metadata).toEqual({ sibilance_level: 0.4 });
  });
});

describe('rate limits on the audio server', () => {
  beforeEach(() => {
    process.env.PYTHON_BACKEND_URL = ENGINE;
    fetchMock.mockImplementation(async () => engineAnswer({ audio_base64: RENDERED.toString('hex') }));
  });

  it('allows ten jobs a minute from one address, then answers 429 with Retry-After', async () => {
    const send = async (ip: string) => {
      const res = createResponse();
      await masteringHandler(uploadRequest([{ name: 'audio', filename: 'a.wav', contentType: 'audio/wav', data: BINARY_AUDIO }], ip) as any, res as any);
      return res;
    };

    for (let index = 0; index < 10; index += 1) {
      expect((await send('198.51.100.1')).statusCode).toBe(200);
    }
    const limited = await send('198.51.100.1');
    expect(limited.statusCode).toBe(429);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    expect(fetchMock).toHaveBeenCalledTimes(10);

    // Someone else is not held back by it, and the routes keep separate counts.
    expect((await send('198.51.100.2')).statusCode).toBe(200);
    const mixRes = createResponse();
    await mixingHandler(jsonRequest(mixSession(), '198.51.100.1') as any, mixRes as any);
    expect(mixRes.statusCode).toBe(200);
  });

  it('does not count requests while no audio server is set up', async () => {
    delete process.env.PYTHON_BACKEND_URL;
    for (let index = 0; index < 15; index += 1) {
      const res = createResponse();
      await masteringHandler(request({}) as any, res as any);
      expect(res.statusCode).toBe(503);
    }
    expect((globalThis as any).__eslRateLimitStore.size).toBe(0);
  });
});

describe('decodeAudioField', () => {
  it('reads the engine\'s hex, plain base64 and audio data URLs', () => {
    expect(decodeAudioField(RENDERED.toString('hex'))!.equals(RENDERED)).toBe(true);
    expect(decodeAudioField(RENDERED.toString('base64'))!.equals(RENDERED)).toBe(true);
    expect(decodeAudioField(`data:audio/wav;base64,${RENDERED.toString('base64')}`)!.equals(RENDERED)).toBe(true);
  });

  it('returns null for anything that is not audio data', () => {
    for (const value of [undefined, null, 42, '', '   ', 'not audio!', 'data:text/html;base64,PGgxPg==', '<html>']) {
      expect(decodeAudioField(value)).toBeNull();
    }
  });
});
