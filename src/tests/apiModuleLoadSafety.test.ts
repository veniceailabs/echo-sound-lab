import { describe, it, expect } from 'vitest';
import { readdirSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

/**
 * API serverless-function load safety.
 *
 * `api/_lib/stripe.js` ran `new Stripe(process.env.STRIPE_SECRET_KEY || '')` at
 * module scope. Stripe throws from its constructor on an empty key, so with the
 * variable unset the module threw *while loading*. `api/proxy/[...route].js`
 * imports it, so the entire proxy function failed to initialise and every route
 * returned FUNCTION_INVOCATION_FAILED — including `/api/proxy/dsp/health` and
 * `/api/proxy/core/api/v1/session/recover`, which never touch Stripe.
 *
 * The rule enforced here: importing an API module must never throw, whatever the
 * environment. Missing configuration is a per-route runtime error, never a total
 * outage.
 *
 * Each import runs in a real Node subprocess with the credential variables
 * stripped. That is deliberate — these modules are executed by Node on Vercel,
 * not by Vite, so a subprocess reproduces a cold function start faithfully and
 * avoids the test runner's transform pipeline masking or altering the failure.
 */

const API_ROOT = resolve(__dirname, '../../api');
const LIB_DIR = resolve(API_ROOT, '_lib');

const CREDENTIAL_VARS = [
  'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'STRIPE_PRICE_ARTIST',
  'STRIPE_PRICE_ENGINEER', 'STRIPE_PRICE_STUDIO', 'GEMINI_API_KEY', 'API_KEY',
  'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'DISTROKID_CLIENT_ID',
  'DISTROKID_CLIENT_SECRET', 'DSP_SERVICE_URL', 'CORE_SERVICE_URL',
  'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN',
];

interface LoadResult {
  ok: boolean;
  error?: string;
}

/** Import `absPath` in a bare Node process with no credentials configured. */
function importInCleanProcess(absPath: string): LoadResult {
  const env = { ...process.env };
  for (const key of CREDENTIAL_VARS) delete env[key];

  const script = `
    import(${JSON.stringify(pathToFileURL(absPath).href)})
      .then(() => { console.log("__LOAD_OK__"); })
      .catch((e) => { console.log("__LOAD_FAIL__" + (e && e.message ? e.message : String(e))); });
  `;

  try {
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      env,
      cwd: resolve(__dirname, '../..'),
      encoding: 'utf8',
      timeout: 60_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (out.includes('__LOAD_OK__')) return { ok: true };
    const marker = out.indexOf('__LOAD_FAIL__');
    return { ok: false, error: marker >= 0 ? out.slice(marker + '__LOAD_FAIL__'.length).trim() : out.trim() };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

const libFiles = existsSync(LIB_DIR) ? readdirSync(LIB_DIR).filter((f) => f.endsWith('.js')) : [];

describe('API modules load without credentials', () => {
  it('finds the api/_lib modules to check', () => {
    expect(libFiles.length).toBeGreaterThan(0);
  });

  it.each(libFiles)('api/_lib/%s imports cleanly with no env configured', (file) => {
    const result = importInCleanProcess(resolve(LIB_DIR, file));
    expect(
      result.ok,
      `api/_lib/${file} threw while loading: ${result.error}\n` +
        'Any function importing it returns FUNCTION_INVOCATION_FAILED for every ' +
        'route, not just the ones needing this dependency. Construct clients lazily.',
    ).toBe(true);
  }, 70_000);

  it('the proxy function entrypoint imports cleanly with no env configured', () => {
    const entry = resolve(API_ROOT, 'proxy/[...route].js');
    expect(existsSync(entry), 'proxy entrypoint not found').toBe(true);

    const result = importInCleanProcess(entry);
    expect(
      result.ok,
      `The proxy entrypoint threw while loading: ${result.error}\n` +
        'This is the exact failure that made /api/proxy/dsp/health and ' +
        '/api/proxy/core/api/v1/session/recover return 500.',
    ).toBe(true);
  }, 70_000);

  it('reports Stripe as unconfigured rather than pretending to work', () => {
    const env = { ...process.env };
    for (const key of CREDENTIAL_VARS) delete env[key];

    const script = `
      import(${JSON.stringify(pathToFileURL(resolve(LIB_DIR, 'stripe.js')).href)})
        .then(async (m) => {
          const cfg = m.getStripeConfig();
          let checkoutThrew = false;
          try { await m.createCheckoutSession("artist", { userEmail: "a@b.c", userId: "u1" }); }
          catch { checkoutThrew = true; }
          console.log("__RESULT__" + JSON.stringify({ configured: cfg.configured, hint: cfg.hint, checkoutThrew }));
        })
        .catch((e) => { console.log("__RESULT__" + JSON.stringify({ loadError: String(e && e.message) })); });
    `;

    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      env, cwd: resolve(__dirname, '../..'), encoding: 'utf8', timeout: 60_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const parsed = JSON.parse(out.slice(out.indexOf('__RESULT__') + '__RESULT__'.length).trim());

    expect(parsed.loadError, 'module must load even when unconfigured').toBeUndefined();
    expect(parsed.configured).toBe(false);
    expect(parsed.hint).toBeTruthy();
    // Billing degrades loudly at the point of use, not silently at import.
    expect(parsed.checkoutThrew, 'an unconfigured checkout must fail explicitly').toBe(true);
  }, 70_000);
});
