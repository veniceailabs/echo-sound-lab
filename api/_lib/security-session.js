import crypto from 'node:crypto';
import { optionalEnv } from './env.js';

const SESSION_TTL_MS = 5 * 60 * 1000;
const MAX_TRACKED_SESSIONS = 5000;
const TOKEN_VERSION = 'es1';

// Vercel runs these routes on several short-lived instances that do not share memory, so a session
// kept in one instance's memory was unknown to the next one and every later step was refused as a
// "replay". The session id is now a signed token (id, expiry, caller fingerprint) that any instance
// can check. A reused nonce is still refused by the instance that saw it, and the browser keeps its
// own list of used nonces as well.
let instanceFallbackKey = null;

function getSessionKey() {
  const explicit = optionalEnv(['ESL_EXECUTION_SESSION_KEY'], '');
  if (explicit) return explicit;

  const base = optionalEnv(['GEMINI_API_KEY', 'ESL_MANIFEST_SIGNING_KEY'], '');
  if (base) {
    // One-way derivation: the base secret never leaves the server and cannot be recovered from a token.
    return crypto.createHmac('sha256', base).update('esl-execution-session-v1').digest('base64url');
  }

  // Local development without secrets: one process, so a per-process key is enough.
  if (!instanceFallbackKey) {
    instanceFallbackKey = crypto.randomBytes(32).toString('base64url');
  }
  return instanceFallbackKey;
}

function sign(body) {
  return crypto.createHmac('sha256', getSessionKey()).update(`${TOKEN_VERSION}.${body}`).digest('base64url');
}

function readToken(sessionId) {
  if (typeof sessionId !== 'string') return null;
  const parts = sessionId.split('.');
  if (parts.length !== 3 || parts[0] !== TOKEN_VERSION) return null;

  const [, body, signature] = parts;
  const expected = sign(body);
  const given = Buffer.from(signature);
  const wanted = Buffer.from(expected);
  if (given.length !== wanted.length || !crypto.timingSafeEqual(given, wanted)) return null;

  try {
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!claims || typeof claims.sid !== 'string' || typeof claims.exp !== 'number') return null;
    return claims;
  } catch {
    return null;
  }
}

function getNonceStore() {
  if (!globalThis.__eslExecutionNonceStore) {
    globalThis.__eslExecutionNonceStore = new Map();
  }
  return globalThis.__eslExecutionNonceStore;
}

function pruneExpired(store, now = Date.now()) {
  for (const [sid, entry] of store.entries()) {
    if (entry.expiresAt <= now) {
      store.delete(sid);
    }
  }
}

export function createExecutionSession(actorId = 'anonymous', actorFingerprint = '') {
  const now = Date.now();
  const expiresAt = now + SESSION_TTL_MS;
  const claims = {
    sid: crypto.randomUUID(),
    exp: expiresAt,
    fp: actorFingerprint || '',
    act: String(actorId || 'anonymous').slice(0, 64),
  };
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const sessionId = `${TOKEN_VERSION}.${body}.${sign(body)}`;
  const sessionSecret = crypto.randomBytes(32).toString('base64url');

  return {
    sessionId,
    sessionSecret,
    expiresAt,
    signatureVersion: 'hmac-sha256-v1',
  };
}

export function consumeExecutionNonce(sessionId, nonce, actorFingerprint = '') {
  if (!sessionId || !nonce) {
    return { ok: false, reason: 'missing_session_or_nonce' };
  }

  const claims = readToken(sessionId);
  const now = Date.now();
  if (!claims || claims.exp <= now) {
    return { ok: false, reason: 'session_not_found_or_expired' };
  }

  if (claims.fp && actorFingerprint && claims.fp !== actorFingerprint) {
    return { ok: false, reason: 'actor_mismatch' };
  }

  const store = getNonceStore();
  pruneExpired(store, now);
  let entry = store.get(claims.sid);
  if (!entry) {
    if (store.size >= MAX_TRACKED_SESSIONS) {
      const oldest = [...store.entries()].sort((a, b) => a[1].expiresAt - b[1].expiresAt)[0];
      if (oldest) store.delete(oldest[0]);
    }
    entry = { expiresAt: claims.exp, nonces: new Set() };
    store.set(claims.sid, entry);
  }

  if (entry.nonces.has(nonce)) {
    return { ok: false, reason: 'nonce_replay_detected' };
  }

  entry.nonces.add(nonce);
  return { ok: true };
}
