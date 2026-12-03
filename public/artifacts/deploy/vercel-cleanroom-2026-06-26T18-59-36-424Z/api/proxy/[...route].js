import { GoogleGenAI } from '@google/genai';
import { getGeminiConfig } from '../_lib/env.js';
import { AuthError, requireAuthContext } from '../_lib/auth.js';
import { checkRateLimit } from '../_lib/rate-limit.js';
import { handleOptions, readJsonBody, sendJson } from '../_lib/http.js';

const DEFAULT_REMOTE_BASE = 'https://going-digital.vercel.app/api/admin/nexus';
const CORE_API_BASE =
  (process.env.CORE_API_URL || process.env.NEXT_PUBLIC_CORE_API_URL || process.env.VITE_CORE_API_URL || '').trim();
const ENGINE_CHAT_URL =
  (process.env.NEXUS_ENGINE_CHAT_URL || process.env.NEXUS_ENGINE_URL || '').trim();
const ENGINE_SETTINGS_URL =
  (process.env.NEXUS_ENGINE_SETTINGS_URL || '').trim();
const ENGINE_HEALTH_URL =
  (process.env.NEXUS_ENGINE_HEALTH_URL || '').trim();
const ENGINE_BEARER_TOKEN =
  (process.env.NEXUS_ENGINE_BEARER_TOKEN || '').trim();
const TIMEOUT_MS = Number(process.env.NEXUS_ENGINE_TIMEOUT_MS || 20000);

const resolveRoute = (route, fallbackBase = DEFAULT_REMOTE_BASE) => {
  const parts = String(route || '').split('/').filter(Boolean);
  const scope = parts[0] || '';
  const action = parts[1] || '';

  if (scope === 'chat') {
    return ENGINE_CHAT_URL || `${fallbackBase}/chat`;
  }

  if (scope === 'settings') {
    return ENGINE_SETTINGS_URL || `${fallbackBase}/settings`;
  }

  if (scope === 'core') {
    if (!CORE_API_BASE) {
      const localPath = `/${parts.slice(1).join('/')}`.replace(/^\/api\/v1\//, '/api/');
      return localPath;
    }
    const corePath = parts.slice(1).join('/');
    return `${CORE_API_BASE.replace(/\/+$/, '')}/${corePath}`;
  }

  if (scope !== 'nexus') {
    return null;
  }

  if (action === 'chat') {
    return ENGINE_CHAT_URL || `${fallbackBase}/chat`;
  }

  if (action === 'settings') {
    return ENGINE_SETTINGS_URL || `${fallbackBase}/settings`;
  }

  if (action === 'health') {
    return ENGINE_HEALTH_URL || ENGINE_SETTINGS_URL || `${fallbackBase}/settings`;
  }

  return null;
};

const forwardHeaders = (req) => {
  const headers = {};
  const contentType = req.headers['content-type'];
  if (contentType) {
    headers['content-type'] = contentType;
  }
  const authorization = req.headers.authorization;
  if (authorization) {
    headers.authorization = authorization;
  } else if (ENGINE_BEARER_TOKEN) {
    headers.authorization = `Bearer ${ENGINE_BEARER_TOKEN}`;
  }
  return headers;
};

const fetchWithTimeout = async (url, init = {}, timeoutMs = TIMEOUT_MS) => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }
};

const extractRoute = (req) => {
  const queryRoute = Array.isArray(req.query?.route) ? req.query.route.join('/') : req.query?.route;
  if (typeof queryRoute === 'string' && queryRoute.trim()) {
    return queryRoute.trim();
  }

  const rawUrl = typeof req.url === 'string' ? req.url : '';
  const pathOnly = rawUrl.split('?')[0] || '';
  const prefix = '/api/proxy/';
  const routeFromPath = pathOnly.startsWith(prefix) ? pathOnly.slice(prefix.length) : '';
  return routeFromPath.trim();
};

const normalizeGeminiText = (result) => {
  if (!result) return '';
  if (typeof result.text === 'string') return result.text.trim();
  if (typeof result.outputText === 'string') return result.outputText.trim();
  if (typeof result.response?.text === 'string') return result.response.text.trim();
  if (typeof result.response?.outputText === 'string') return result.response.outputText.trim();
  return '';
};

const withAuthAndRate = (req, res, configFactory, callback) => {
  const auth = requireAuthContext(req);
  const rate = checkRateLimit(configFactory(auth));
  if (!rate.ok) {
    res.setHeader('Retry-After', String(rate.retryAfterSeconds));
    return sendJson(res, 429, {
      error: 'Rate limit exceeded',
      retryAfterSeconds: rate.retryAfterSeconds,
    });
  }
  return callback(auth);
};

const handleGemini = async (req, res) => {
  if (req.method !== 'POST') {
    return sendJson(res, 405, { error: 'Method not allowed' });
  }

  return withAuthAndRate(req, res, (auth) => ({
    key: `gemini:generate:${auth.actorFingerprint}`,
    limit: 90,
    windowMs: 60_000,
  }), async () => {
    const body = await readJsonBody(req);
    const { apiKey, defaultModel } = getGeminiConfig();
    const ai = new GoogleGenAI({ apiKey });
    const model = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : defaultModel;
    const config = body.config && typeof body.config === 'object' ? body.config : {};

    if (Array.isArray(body.history) && typeof body.message === 'string') {
      const chat = ai.chats.create({ model, config, history: body.history });
      const result = await chat.sendMessage({ message: body.message });
      return sendJson(res, 200, { text: normalizeGeminiText(result) });
    }

    if (!body.contents) {
      return sendJson(res, 400, { error: 'contents is required' });
    }

    const result = await ai.models.generateContent({
      model,
      contents: body.contents,
      config,
    });

    return sendJson(res, 200, { text: normalizeGeminiText(result) });
  });
};

export default async function handler(req, res) {
  if (handleOptions(req, res)) return;
  const route = extractRoute(req);

  try {
    if (route === 'gemini') {
      return await handleGemini(req, res);
    }
  } catch (error) {
    if (error instanceof AuthError) {
      return sendJson(res, error.statusCode, { error: error.message });
    }
    return sendJson(res, 500, {
      error: error instanceof Error ? error.message : 'Unhandled proxy error',
    });
  }

  const targetUrl = resolveRoute(route);

  if (!targetUrl) {
    return sendJson(res, 404, { ok: false, error: 'Unknown proxy route.' });
  }

  try {
    const response = await fetchWithTimeout(targetUrl, {
      method: req.method,
      headers: forwardHeaders(req),
      body: req.method === 'GET' || req.method === 'HEAD' ? undefined : JSON.stringify(req.body ?? {}),
    });

    const contentType = response.headers.get('content-type') || 'application/json';
    res.status(response.status);
    res.setHeader('Content-Type', contentType);

    if (contentType.includes('application/json')) {
      const data = await response.json().catch(() => null);
      return res.json(data ?? {});
    }

    const text = await response.text();
    return res.send(text);
  } catch (error) {
    return res.status(503).json({
      ok: false,
      error: 'Nexus proxy unavailable.',
      details: error instanceof Error ? error.message : String(error),
    });
  }
}
