/**
 * Shared plumbing for the server audio routes (mastering, mixing, vocal
 * enhancement) that hand work to the Python engine in backend/mastering_api.py.
 *
 * The engine only runs where PYTHON_BACKEND_URL (or DSP_API_URL) points at a
 * hosted copy of it. Without that, every route answers 503 configured:false so
 * the app can say "server rendering is not set up" instead of failing with a
 * crash or a missing module.
 *
 * Vercel caps a function's response body at 4.5 MB, and the finished audio is
 * sent back as base64 (a third larger), so audio over MAX_INLINE_AUDIO_BYTES is
 * refused with a clear 413 rather than a cut-off or failed response.
 */

import { getDspConfig } from './env.js';
import { checkRateLimit } from './rate-limit.js';
import { parseMultipartForm, sendJson } from './http.js';

export const MAX_INLINE_AUDIO_BYTES = 3 * 1024 * 1024;
export const UPSTREAM_TIMEOUT_MS = 110_000;

const AUDIO_DATA_URL = /^data:audio\/[a-z0-9.+-]+;base64,/i;

/** The caller's address, for rate limiting. Callers send no account token. */
export function clientKey(req) {
  const forwarded = req.headers?.['x-forwarded-for'];
  const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded || '').split(',')[0].trim();
  return first || String(req.headers?.['x-real-ip'] || req.socket?.remoteAddress || 'unknown');
}

/** 503 for a deployment with no audio server, worded for people. */
export function sendNotConfigured(res, label) {
  return sendJson(res, 503, {
    error: `Server ${label} is not set up on this deployment, so it runs in your browser only.`,
    configured: false,
    mode: 'browser-only',
  });
}

/**
 * Rate-limit one caller on one route. Returns true when the request may go on;
 * otherwise it has already answered 429.
 */
export function allowRequest(req, res, routeKey, limit = 10, windowMs = 60_000) {
  const rate = checkRateLimit({ key: `${routeKey}:${clientKey(req)}`, limit, windowMs });
  if (rate.ok) return true;
  res.setHeader('Retry-After', String(rate.retryAfterSeconds));
  sendJson(res, 429, {
    error: 'Too many requests. Try again in a minute.',
    retryAfterSeconds: rate.retryAfterSeconds,
  });
  return false;
}

/** Resolve the configured engine, or answer 503 and return null. */
export function requireDsp(res, label) {
  const { apiUrl, configured } = getDspConfig();
  if (!configured) {
    sendNotConfigured(res, label);
    return null;
  }
  return apiUrl;
}

/**
 * The engine sends audio as hex (audio_data.hex() in mastering_api.py). Accept
 * base64 and audio data URLs too, so a future engine can switch without
 * breaking the app. Returns null when nothing decodes to audio bytes.
 */
export function decodeAudioField(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;

  if (trimmed.length % 2 === 0 && /^[0-9a-f]+$/i.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }

  const base64 = AUDIO_DATA_URL.test(trimmed) ? trimmed.slice(trimmed.indexOf(',') + 1) : trimmed;
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(base64)) return null;
  const buffer = Buffer.from(base64, 'base64');
  return buffer.length ? buffer : null;
}

const toMegabytes = (bytes) => (bytes / (1024 * 1024)).toFixed(1);

/** Send finished audio back as a data URL the app can play or download. */
export function sendAudioResult(res, audio, extra = {}) {
  if (audio.length > MAX_INLINE_AUDIO_BYTES) {
    return sendJson(res, 413, {
      error: `The finished audio is ${toMegabytes(audio.length)} MB, which is too large to send back from here (the limit is ${toMegabytes(MAX_INLINE_AUDIO_BYTES)} MB). Render it in the browser, or connect the app straight to the audio server.`,
      configured: true,
      sizeBytes: audio.length,
    });
  }
  return sendJson(res, 200, {
    status: 'success',
    downloadUrl: `data:audio/wav;base64,${audio.toString('base64')}`,
    sizeBytes: audio.length,
    ...extra,
  });
}

/**
 * POST to the engine and read its JSON. Network failures, timeouts and error
 * answers become a plain { ok:false, status, error } instead of a throw.
 */
export async function callEngine(url, init, label) {
  let upstream;
  try {
    upstream = await fetch(url, { ...init, signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) });
  } catch (error) {
    const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
    return {
      ok: false,
      status: timedOut ? 504 : 502,
      error: timedOut
        ? `The ${label} server took too long to answer.`
        : `The ${label} server could not be reached: ${error?.message || 'network error'}`,
    };
  }

  const text = await upstream.text().catch(() => '');
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }

  if (!upstream.ok) {
    const reason = payload?.error || payload?.detail || payload?.message || upstream.statusText || 'request failed';
    return {
      ok: false,
      // A 4xx from the engine is about this request; anything else is the engine's fault.
      status: upstream.status >= 400 && upstream.status < 500 ? upstream.status : 502,
      error: `The ${label} server could not finish: ${typeof reason === 'string' ? reason : JSON.stringify(reason)}`,
    };
  }

  if (!payload || typeof payload !== 'object') {
    return { ok: false, status: 502, error: `The ${label} server sent back something that is not JSON.` };
  }
  return { ok: true, status: upstream.status, payload };
}

export function sendEngineFailure(res, result) {
  return sendJson(res, result.status, { error: result.error, configured: true });
}

/** First non-empty value among a form's field names. */
export function pickField(fields, names) {
  for (const name of names) {
    const value = fields?.[name];
    if (typeof value === 'string' && value.trim() !== '') return value.trim();
  }
  return undefined;
}

/**
 * One uploaded file in, one finished file out: the shape of mastering and vocal
 * enhancement. `spec` names the engine path, which upload fields hold the audio,
 * and how the app's field names map onto the engine's form fields.
 */
export async function handleAudioUploadJob(req, res, spec) {
  if (req.method !== 'POST') {
    return sendJson(res, 405, { error: 'Method not allowed' });
  }

  const apiUrl = requireDsp(res, spec.label);
  if (!apiUrl) return undefined;
  if (!allowRequest(req, res, spec.routeKey)) return undefined;

  const contentType = String(req.headers?.['content-type'] || '');
  if (!/^multipart\/form-data/i.test(contentType)) {
    return sendJson(res, 415, { error: 'Send the audio as a multipart form upload.' });
  }

  let form;
  try {
    form = await parseMultipartForm(req);
  } catch (error) {
    return sendJson(res, 400, { error: `The upload could not be read: ${error?.message || 'bad form data'}` });
  }

  const audio = form.files.find((file) => spec.fileFields.includes(file.fieldName) && file.buffer.length > 0);
  if (!audio) {
    return sendJson(res, 400, { error: `An audio file is required (form field "${spec.fileFields[0]}").` });
  }

  const body = new FormData();
  body.append('vocal', new Blob([audio.buffer], { type: audio.contentType }), audio.filename);

  const reference = form.files.find((file) => file.fieldName === 'reference' && file.buffer.length > 0);
  if (reference) {
    body.append('reference', new Blob([reference.buffer], { type: reference.contentType }), reference.filename);
  }

  for (const field of spec.fields) {
    const value = pickField(form.fields, field.from);
    if (value === undefined) continue;
    if (field.number) {
      const parsed = Number(value);
      if (!Number.isFinite(parsed) || parsed < field.number.min || parsed > field.number.max) {
        return sendJson(res, 400, {
          error: `${field.to} must be a number from ${field.number.min} to ${field.number.max}.`,
        });
      }
      body.append(field.to, String(parsed));
    } else {
      body.append(field.to, value);
    }
  }

  const result = await callEngine(`${apiUrl}${spec.enginePath}`, { method: 'POST', body }, spec.label);
  if (!result.ok) return sendEngineFailure(res, result);

  const output = decodeAudioField(result.payload.audio_base64);
  if (!output) {
    return sendJson(res, 502, {
      error: `The ${spec.label} server answered but sent back no audio.`,
      configured: true,
    });
  }
  return sendAudioResult(res, output, spec.extras ? spec.extras(result.payload) : {});
}
