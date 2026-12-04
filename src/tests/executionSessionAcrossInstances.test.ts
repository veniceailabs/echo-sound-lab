import { describe, expect, it, beforeEach } from 'vitest';
// @ts-expect-error plain JS server module
import { createExecutionSession, consumeExecutionNonce } from '../../api/_lib/security-session.js';

const FINGERPRINT = 'a'.repeat(64);

// Each Vercel instance has its own memory. Dropping the store stands in for the next request
// landing on a different instance.
const switchInstance = () => {
  delete (globalThis as Record<string, unknown>).__eslExecutionNonceStore;
};

describe('execution sessions on serverless instances', () => {
  beforeEach(() => switchInstance());

  it('accepts a nonce on an instance that never saw the session being made', () => {
    const session = createExecutionSession('actor-test', FINGERPRINT);
    switchInstance();
    expect(consumeExecutionNonce(session.sessionId, 'nonce-1', FINGERPRINT)).toEqual({ ok: true });
    switchInstance();
    expect(consumeExecutionNonce(session.sessionId, 'nonce-2', FINGERPRINT)).toEqual({ ok: true });
  });

  it('still refuses a nonce used twice on the same instance', () => {
    const session = createExecutionSession('actor-test', FINGERPRINT);
    expect(consumeExecutionNonce(session.sessionId, 'nonce-1', FINGERPRINT).ok).toBe(true);
    expect(consumeExecutionNonce(session.sessionId, 'nonce-1', FINGERPRINT)).toEqual({
      ok: false,
      reason: 'nonce_replay_detected',
    });
  });

  it('refuses a tampered, foreign or missing session', () => {
    const session = createExecutionSession('actor-test', FINGERPRINT);
    const [version, body, signature] = session.sessionId.split('.');
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    const stretched = Buffer.from(JSON.stringify({ ...claims, exp: claims.exp + 86_400_000 })).toString('base64url');

    expect(consumeExecutionNonce(`${version}.${stretched}.${signature}`, 'n', FINGERPRINT).reason).toBe(
      'session_not_found_or_expired',
    );
    expect(consumeExecutionNonce('not-a-session', 'n', FINGERPRINT).reason).toBe('session_not_found_or_expired');
    expect(consumeExecutionNonce(session.sessionId, 'n', 'b'.repeat(64)).reason).toBe('actor_mismatch');
    expect(consumeExecutionNonce('', 'n', FINGERPRINT).reason).toBe('missing_session_or_nonce');
  });

  it('refuses an expired session', () => {
    const realNow = Date.now;
    try {
      const session = createExecutionSession('actor-test', FINGERPRINT);
      Date.now = () => realNow() + 6 * 60 * 1000;
      expect(consumeExecutionNonce(session.sessionId, 'n', FINGERPRINT).reason).toBe('session_not_found_or_expired');
    } finally {
      Date.now = realNow;
    }
  });
});
