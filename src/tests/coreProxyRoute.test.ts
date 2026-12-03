import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import handler from '../../api/proxy/[...route].js';
import { getCoreApiConfig, getSystemHealthSnapshot } from '../../api/_lib/env.js';

/**
 * /api/proxy/core/* on Vercel.
 *
 * Before this route existed every Core call (session save, autosave, load,
 * recover, ack) fell through to the catch-all's 404 "Route not found", so the
 * browser could not tell "no Core API on this deployment" from "this session
 * does not exist". The route now answers 503 configured:false when
 * CORE_API_URL is unset, and forwards to the Core API when it is set.
 */

const CORE_ENV_KEYS = ['CORE_API_URL', 'NEXT_PUBLIC_CORE_API_URL', 'VITE_CORE_API_URL'];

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

function createRequest(options: {
  route: string;
  method?: string;
  query?: Record<string, string | string[]>;
  headers?: Record<string, string>;
  body?: unknown;
}) {
  const rawBody = options.body === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(options.body));
  return {
    method: options.method ?? 'GET',
    query: { route: options.route, ...(options.query ?? {}) },
    headers: options.headers ?? {},
    body: rawBody,
  };
}

const json = (res: MockResponse) => JSON.parse(res.body.toString('utf-8'));

describe('Core API proxy route', () => {
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of CORE_ENV_KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of CORE_ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    vi.unstubAllGlobals();
  });

  it('answers 503 browser-only for every session call when CORE_API_URL is unset', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const calls = [
      { route: 'core/api/v1/session/save', method: 'POST', body: { job_id: 'a' } },
      { route: 'core/api/v1/session/autosave', method: 'PATCH', body: { job_id: 'a' } },
      { route: 'core/api/v1/session/load/a', method: 'GET' },
      { route: 'core/api/v1/session/recover', method: 'GET', query: { job_id: 'a' } },
      { route: 'core/api/v1/session/recover/ack', method: 'POST', body: { job_id: 'a' } },
    ];

    for (const call of calls) {
      const res = createResponse();
      await handler(createRequest(call), res);
      expect(res.statusCode, call.route).toBe(503);
      expect(json(res)).toMatchObject({ configured: false, mode: 'browser-only', error: 'Core API not configured' });
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('still answers 404 for routes that are not Core routes', async () => {
    const res = createResponse();
    await handler(createRequest({ route: 'not-a-route' }), res);
    expect(res.statusCode).toBe(404);
  });

  it('forwards method, path, query, headers and body to the Core API when configured', async () => {
    process.env.CORE_API_URL = 'https://core.example.test/';
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ status: 'autosaved', session: { job_id: 'album' } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }));
    vi.stubGlobal('fetch', fetchSpy);

    const res = createResponse();
    await handler(createRequest({
      route: 'core/api/v1/session/autosave',
      method: 'PATCH',
      query: { job_id: 'album studio' },
      headers: { 'content-type': 'application/json', authorization: 'Bearer abc', cookie: 'secret=1' },
      body: { job_id: 'album', dsp_state: { bpm: 120 } },
    }), res);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit & { headers: Record<string, string> }];
    expect(url).toBe('https://core.example.test/api/v1/session/autosave?job_id=album+studio');
    expect(init.method).toBe('PATCH');
    expect(init.headers).toEqual({ 'content-type': 'application/json', authorization: 'Bearer abc' });
    expect(init.headers).not.toHaveProperty('cookie');
    expect(JSON.parse(Buffer.from(init.body as Buffer).toString('utf-8'))).toEqual({ job_id: 'album', dsp_state: { bpm: 120 } });

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/json');
    expect(json(res)).toEqual({ status: 'autosaved', session: { job_id: 'album' } });
  });

  it('sends no body on GET and re-encodes path segments', async () => {
    process.env.CORE_API_URL = 'https://core.example.test';
    const fetchSpy = vi.fn(async () => new Response('{"status":"loaded"}', { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);

    const res = createResponse();
    await handler(createRequest({ route: 'core/api/v1/session/load/my job?x', method: 'GET' }), res);

    const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://core.example.test/api/v1/session/load/my%20job%3Fx');
    expect(init.body).toBeUndefined();
  });

  it('passes the Core API status through, so a missing session stays a 404', async () => {
    process.env.CORE_API_URL = 'https://core.example.test';
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ detail: 'Session not found for job_id: x' }), {
      status: 404,
      headers: { 'content-type': 'application/json' },
    })));

    const res = createResponse();
    await handler(createRequest({ route: 'core/api/v1/session/load/x' }), res);
    expect(res.statusCode).toBe(404);
    expect(json(res)).toEqual({ detail: 'Session not found for job_id: x' });
  });

  it('answers 502 when the Core API cannot be reached', async () => {
    process.env.CORE_API_URL = 'https://core.example.test';
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new TypeError('fetch failed');
    }));

    const res = createResponse();
    await handler(createRequest({ route: 'core/api/v1/session/recover' }), res);
    expect(res.statusCode).toBe(502);
    expect(json(res)).toMatchObject({ error: 'Core API unreachable', configured: true });
  });

  it('refuses dot segments instead of forwarding them', async () => {
    process.env.CORE_API_URL = 'https://core.example.test';
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    for (const route of ['core/api/../admin/queue', 'core/./api', 'core']) {
      const res = createResponse();
      await handler(createRequest({ route }), res);
      expect(res.statusCode, route).toBe(400);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('reads the same environment names as the premaster checkpoint', () => {
    expect(getCoreApiConfig()).toEqual({ apiUrl: '', configured: false });
    process.env.VITE_CORE_API_URL = 'https://vite.example.test/';
    expect(getCoreApiConfig()).toEqual({ apiUrl: 'https://vite.example.test', configured: true });
    process.env.CORE_API_URL = 'https://core.example.test';
    expect(getCoreApiConfig().apiUrl).toBe('https://core.example.test');
  });

  it('reports where sessions are stored in the system health snapshot', () => {
    expect(getSystemHealthSnapshot().sessionStorage).toEqual({ mode: 'browser-only' });
    process.env.CORE_API_URL = 'https://core.example.test';
    expect(getSystemHealthSnapshot().sessionStorage).toEqual({ mode: 'core' });
  });
});
