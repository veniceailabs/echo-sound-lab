import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BackendApiError } from '../services/backendApi';
import {
  acknowledgeCoreRecovery,
  autosaveCoreSession,
  getCoreSessionStorageMode,
  isCoreApiUnavailableError,
  loadCoreSession,
  recoverCoreSession,
  resetCoreSessionStorageMode,
  saveCoreSession,
  subscribeCoreSessionStorageMode,
} from '../services/coreApi';
import {
  STORAGE_UNAVAILABLE_MESSAGE,
  createIndexedDbCoreSessionStore,
  createMemoryCoreSessionStore,
  setCoreSessionLocalStore,
  toSafeJobId,
} from '../services/coreSessionLocalStore';

/**
 * Session saving on the web build.
 *
 * Album Studio's ghost autosave / crash recovery and the Multi-stem workspace's
 * comp edits only persist through the Core session API. Vercel has no Core API,
 * so these used to fail on every call and the work was lost on reload. The
 * session functions now fall back to an on-device store that follows the Core
 * API's own rules (native/engine/session_manager.py).
 */

const jsonResponse = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const notConfigured = () => jsonResponse(503, { error: 'Core API not configured', configured: false, mode: 'browser-only' });

describe('Core session calls on a deployment with no Core API', () => {
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    resetCoreSessionStorageMode();
    setCoreSessionLocalStore(createMemoryCoreSessionStore());
    fetchSpy = vi.fn(async () => notConfigured());
    vi.stubGlobal('fetch', fetchSpy);
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    setCoreSessionLocalStore(null);
    resetCoreSessionStorageMode();
  });

  it('saves on the device after the first 503 and stops calling the server', async () => {
    const saved = await saveCoreSession({ job_id: 'album', dsp_state: { bpm: 92 } });
    expect(saved.status).toBe('saved');
    expect(saved.session.dsp_state).toEqual({ bpm: 92 });
    expect(saved.session.storage).toBe('device');
    expect(getCoreSessionStorageMode()).toBe('device');
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    await autosaveCoreSession({ job_id: 'album', dsp_state: { bpm: 93 } });
    await recoverCoreSession('album');
    await loadCoreSession('album');
    await acknowledgeCoreRecovery('album');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('offers an autosave for recovery until it is acknowledged', async () => {
    expect(await recoverCoreSession('album')).toEqual({ status: 'empty', session: null });

    const autosaved = await autosaveCoreSession({ job_id: 'album', dsp_state: { tracks: [{ id: 't1' }] } });
    expect(autosaved).toMatchObject({ status: 'autosaved', session: { job_id: 'album', ghost_save: true } });

    const recovered = await recoverCoreSession('album');
    expect(recovered.status).toBe('available');
    expect(recovered.session?.dsp_state).toEqual({ tracks: [{ id: 't1' }] });
    expect(recovered.session).toMatchObject({ ghost_save: true, manual_saved_at_epoch: 0 });

    expect(await acknowledgeCoreRecovery('album')).toEqual({ status: 'acknowledged', job_id: 'album' });
    expect(await recoverCoreSession('album')).toEqual({ status: 'empty', session: null });

    await autosaveCoreSession({ job_id: 'album', dsp_state: { tracks: [] } });
    expect((await recoverCoreSession('album')).status).toBe('available');
  });

  it('treats a manual save as handled, and an autosave after it as new', async () => {
    await autosaveCoreSession({ job_id: 'album', dsp_state: { v: 1 } });
    await saveCoreSession({ job_id: 'album', dsp_state: { v: 2 } });
    expect((await recoverCoreSession('album')).status).toBe('empty');

    // Same millisecond as the save: must still count as newer.
    await autosaveCoreSession({ job_id: 'album', dsp_state: { v: 3 } });
    const recovered = await recoverCoreSession('album');
    expect(recovered.status).toBe('available');
    expect(recovered.session?.dsp_state).toEqual({ v: 3 });
  });

  it('loads the manual save, not the newer autosave', async () => {
    await saveCoreSession({ job_id: 'album', dsp_state: { v: 'manual' } });
    await autosaveCoreSession({ job_id: 'album', dsp_state: { v: 'ghost' } });

    const loaded = await loadCoreSession('album');
    expect(loaded.status).toBe('loaded');
    expect(loaded.session.dsp_state).toEqual({ v: 'manual' });
    expect((await recoverCoreSession('album')).session?.dsp_state).toEqual({ v: 'ghost' });
  });

  it('keeps created_at and payment details across saves, like the Core API', async () => {
    const first = await saveCoreSession({ job_id: 'album', dsp_state: { v: 1 } });
    const second = await saveCoreSession({ job_id: 'album', dsp_state: { v: 2 } });
    expect(second.session.updated_at >= first.session.updated_at!).toBe(true);
    expect((second.session as { created_at?: string }).created_at).toBe((first.session as { created_at?: string }).created_at);
    expect(second.session.payment_status).toBe('unpaid');
    expect(second.session.checkout_session_id).toBeNull();
  });

  it('answers a load for an unknown session with a 404 error', async () => {
    await expect(loadCoreSession('missing')).rejects.toMatchObject({ status: 404, name: 'BackendApiError' });
  });

  it('recovers the newest session when no job id is given', async () => {
    await autosaveCoreSession({ job_id: 'first', dsp_state: { n: 1 } });
    await autosaveCoreSession({ job_id: 'second', dsp_state: { n: 2 } });
    const recovered = await recoverCoreSession();
    expect(recovered.session?.job_id).toBe('second');
  });

  it('keeps the multi-stem comp state intact through a reload', async () => {
    const dspState = {
      source: 'MultiStemWorkspace',
      stemCount: 3,
      mix_state: { vocals: { volume_db: -2.5, pan: 0.1, mute: false, solo: false } },
      comp_lane_overrides: { seg_1: 'take_b' },
      comp_segment_adjustments: { seg_1: { startOffsetMs: 12, gainDb: -1.5 } },
      timeline_track_start_overrides: { stem_vox: 240 },
      timeline_track_trim_overrides: { stem_vox: { trimStartMs: 10, trimEndMs: 0 } },
      timeline_track_split_markers: { stem_vox: { splitPointsMs: [1000, 2500] } },
    };
    await autosaveCoreSession({ job_id: 'multi-stem', audio_paths: {}, dsp_state: dspState });

    // A reload starts a new tab state with the same device store.
    resetCoreSessionStorageMode();
    const recovered = await recoverCoreSession('multi-stem');
    expect(recovered.status).toBe('available');
    expect(recovered.session?.dsp_state).toEqual(dspState);
  });

  it('does not let callers change what was stored by editing a result', async () => {
    const dspState = { nested: { value: 1 } };
    const saved = await saveCoreSession({ job_id: 'album', dsp_state: dspState });
    dspState.nested.value = 2;
    (saved.session.dsp_state as { nested: { value: number } }).nested.value = 3;
    expect((await loadCoreSession('album')).session.dsp_state).toEqual({ nested: { value: 1 } });
  });

  it('tells listeners once when the tab switches to device storage', async () => {
    const listener = vi.fn();
    const unsubscribe = subscribeCoreSessionStorageMode(listener);
    await autosaveCoreSession({ job_id: 'album' });
    await autosaveCoreSession({ job_id: 'album' });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith('device');
    unsubscribe();
  });
});

describe('Which server answers switch to device storage', () => {
  beforeEach(() => {
    resetCoreSessionStorageMode();
    setCoreSessionLocalStore(createMemoryCoreSessionStore());
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    setCoreSessionLocalStore(null);
    resetCoreSessionStorageMode();
  });

  it.each([
    ['503 not configured', () => notConfigured()],
    ['502 unreachable', () => jsonResponse(502, { error: 'Core API unreachable' })],
    ['504 timed out', () => jsonResponse(504, { error: 'Core API timed out' })],
    ['older deployments: 404 Route not found', () => jsonResponse(404, { error: 'Route not found', route: ['core'] })],
    ['a dev server answering with index.html', () => new Response('<!doctype html><html></html>', { status: 200, headers: { 'content-type': 'text/html' } })],
  ])('%s', async (_label, respond) => {
    vi.stubGlobal('fetch', vi.fn(async () => respond()));
    const result = await autosaveCoreSession({ job_id: 'album', dsp_state: { ok: true } });
    expect(result.session.storage).toBe('device');
    expect(getCoreSessionStorageMode()).toBe('device');
  });

  it('a network failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }));
    const result = await recoverCoreSession('album');
    expect(result.status).toBe('empty');
    expect(getCoreSessionStorageMode()).toBe('device');
  });

  it('uses the Core API when it answers, and remembers that', async () => {
    const coreSession = { job_id: 'album', audio_paths: {}, dsp_state: { from: 'core' } };
    const fetchSpy = vi.fn(async () => jsonResponse(200, { status: 'saved', session: coreSession }));
    vi.stubGlobal('fetch', fetchSpy);

    const result = await saveCoreSession({ job_id: 'album', dsp_state: { from: 'core' } });
    expect(result).toEqual({ status: 'saved', session: coreSession });
    expect(getCoreSessionStorageMode()).toBe('core');

    const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/proxy/core/api/v1/session/save');
    expect(JSON.parse(String(init.body))).toEqual({ audio_paths: {}, dsp_state: { from: 'core' }, job_id: 'album' });
  });

  it('passes a real "session not found" from the Core API through, without switching', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(404, { detail: 'Session not found for job_id: x' })));
    await expect(loadCoreSession('x')).rejects.toMatchObject({ status: 404 });
    expect(getCoreSessionStorageMode()).toBe('unknown');
  });

  it('passes a Core API 500 through, without hiding it in device storage', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(500, { detail: 'Session save failed: disk full' })));
    await expect(saveCoreSession({ job_id: 'album' })).rejects.toMatchObject({ status: 500 });
    expect(getCoreSessionStorageMode()).toBe('unknown');
  });

  it('classifies errors the same way outside the session calls', () => {
    expect(isCoreApiUnavailableError(new BackendApiError('x', 503))).toBe(true);
    expect(isCoreApiUnavailableError(new BackendApiError('x', 404, { detail: 'Session not found' }))).toBe(false);
    expect(isCoreApiUnavailableError(new BackendApiError('x', 401))).toBe(false);
    expect(isCoreApiUnavailableError(new Error('other'))).toBe(false);
  });
});

describe('Session ids', () => {
  it('follow the Core API safe-id rule', () => {
    expect(toSafeJobId('album-studio_v1.2')).toBe('album-studio_v1.2');
    expect(toSafeJobId('../../etc/passwd')).toBe('etcpasswd');
    expect(toSafeJobId('.hidden.')).toBe('hidden');
    expect(() => toSafeJobId('../')).toThrow(/safe character/);
  });
});

// ── IndexedDB wiring ─────────────────────────────────────────────────────────
//
// A small in-memory IndexedDB that fires events asynchronously the way browsers
// do. It checks that the store opens and upgrades the database, reads and writes
// inside one readwrite transaction, finds the newest record through the index,
// and turns storage failures into clear errors.

type Handler = ((this: unknown) => void) | null;

class FakeRequest<T = unknown> {
  result!: T;
  error: { name: string; message: string } | null = null;
  onsuccess: Handler = null;
  onerror: Handler = null;
  onupgradeneeded: Handler = null;
  onblocked: Handler = null;
}

interface FakeOptions {
  failOpen?: boolean;
  quotaOnPut?: boolean;
}

function createFakeIndexedDb(options: FakeOptions = {}) {
  const databases = new Map<string, { version: number; stores: Map<string, { keyPath: string; rows: Map<string, unknown>; indexes: Set<string> }> }>();
  const stats = { opens: 0, readwriteTransactions: 0, puts: 0 };

  const makeDb = (name: string) => {
    const entry = databases.get(name)!;
    return {
      objectStoreNames: { contains: (store: string) => entry.stores.has(store) },
      createObjectStore(store: string, { keyPath }: { keyPath: string }) {
        const created = { keyPath, rows: new Map<string, unknown>(), indexes: new Set<string>() };
        entry.stores.set(store, created);
        return { createIndex: (index: string) => created.indexes.add(index) };
      },
      onversionchange: null as Handler,
      close() {},
      transaction(storeName: string, mode: 'readonly' | 'readwrite') {
        const store = entry.stores.get(storeName);
        if (!store) throw new Error(`NotFoundError: ${storeName}`);
        if (mode === 'readwrite') stats.readwriteTransactions += 1;
        let pending = 0;
        let finished = false;
        const staged = new Map(store.rows);
        const tx = {
          error: null as { name: string; message: string } | null,
          oncomplete: null as Handler,
          onerror: null as Handler,
          onabort: null as Handler,
          abort() {
            if (finished) return;
            finished = true;
            setTimeout(() => tx.onabort?.call(tx), 0);
          },
          objectStore() {
            const run = <T>(work: () => T) => {
              const request = new FakeRequest<T>();
              pending += 1;
              setTimeout(() => {
                if (finished) return;
                request.result = work();
                request.onsuccess?.call(request);
                pending -= 1;
                settle();
              }, 0);
              return request;
            };
            return {
              get: (key: string) => run(() => staged.get(key)),
              put: (value: Record<string, unknown>) => {
                stats.puts += 1;
                if (mode !== 'readwrite') throw new Error('ReadOnlyError');
                if (options.quotaOnPut) {
                  tx.error = { name: 'QuotaExceededError', message: 'quota' };
                  tx.abort();
                  return new FakeRequest();
                }
                return run(() => {
                  staged.set(String(value[store.keyPath]), JSON.parse(JSON.stringify(value)));
                  return value[store.keyPath];
                });
              },
              index: (indexName: string) => ({
                openCursor: (_range: unknown, direction: string) => run(() => {
                  if (!store.indexes.has(indexName)) throw new Error('missing index');
                  const rows = [...staged.values()] as Array<Record<string, number>>;
                  rows.sort((a, b) => (direction === 'prev' ? b[indexName] - a[indexName] : a[indexName] - b[indexName]));
                  return rows.length ? { value: rows[0] } : null;
                }),
              }),
            };
          },
        };
        const settle = () => {
          setTimeout(() => {
            if (finished || pending > 0) return;
            finished = true;
            if (mode === 'readwrite') store.rows = staged;
            tx.oncomplete?.call(tx);
          }, 0);
        };
        settle();
        return tx;
      },
    };
  };

  const factory = {
    open(name: string, version: number) {
      stats.opens += 1;
      const request = new FakeRequest();
      setTimeout(() => {
        if (options.failOpen) {
          request.error = { name: 'InvalidStateError', message: 'blocked by browser settings' };
          request.onerror?.call(request);
          return;
        }
        const existing = databases.get(name);
        if (!existing || existing.version < version) {
          databases.set(name, { version, stores: existing?.stores ?? new Map() });
          request.result = makeDb(name);
          request.onupgradeneeded?.call(request);
        }
        request.result = makeDb(name);
        request.onsuccess?.call(request);
      }, 0);
      return request;
    },
  };

  return { factory: factory as unknown as IDBFactory, stats, databases };
}

describe('IndexedDB device store', () => {
  beforeEach(() => {
    resetCoreSessionStorageMode();
    vi.stubGlobal('fetch', vi.fn(async () => notConfigured()));
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    setCoreSessionLocalStore(null);
    resetCoreSessionStorageMode();
  });

  it('creates its own database and keeps sessions across store instances', async () => {
    const fake = createFakeIndexedDb();
    setCoreSessionLocalStore(createIndexedDbCoreSessionStore(fake.factory));

    await saveCoreSession({ job_id: 'album', dsp_state: { v: 'manual' } });
    await autosaveCoreSession({ job_id: 'album', dsp_state: { v: 'ghost' } });

    expect([...fake.databases.keys()]).toEqual(['echo-core-sessions']);
    expect(fake.stats.opens).toBe(1);
    expect(fake.stats.readwriteTransactions).toBe(2);

    // A reload: new store object over the same browser database.
    resetCoreSessionStorageMode();
    setCoreSessionLocalStore(createIndexedDbCoreSessionStore(fake.factory));
    expect((await loadCoreSession('album')).session.dsp_state).toEqual({ v: 'manual' });
    const recovered = await recoverCoreSession('album');
    expect(recovered.status).toBe('available');
    expect(recovered.session?.dsp_state).toEqual({ v: 'ghost' });
  });

  it('finds the newest session through the index', async () => {
    const fake = createFakeIndexedDb();
    setCoreSessionLocalStore(createIndexedDbCoreSessionStore(fake.factory));
    await autosaveCoreSession({ job_id: 'older', dsp_state: { n: 1 } });
    await autosaveCoreSession({ job_id: 'newer', dsp_state: { n: 2 } });
    expect((await recoverCoreSession()).session?.job_id).toBe('newer');
  });

  it('does not create a record when acknowledging an unknown session', async () => {
    const fake = createFakeIndexedDb();
    setCoreSessionLocalStore(createIndexedDbCoreSessionStore(fake.factory));
    await acknowledgeCoreRecovery('nothing-here');
    expect(fake.stats.puts).toBe(0);
  });

  it('says clearly when the browser blocks storage', async () => {
    const fake = createFakeIndexedDb({ failOpen: true });
    setCoreSessionLocalStore(createIndexedDbCoreSessionStore(fake.factory));
    await expect(autosaveCoreSession({ job_id: 'album' })).rejects.toMatchObject({
      status: 507,
      message: STORAGE_UNAVAILABLE_MESSAGE,
    });
  });

  it('says clearly when the device is out of space', async () => {
    const fake = createFakeIndexedDb({ quotaOnPut: true });
    setCoreSessionLocalStore(createIndexedDbCoreSessionStore(fake.factory));
    await expect(saveCoreSession({ job_id: 'album' })).rejects.toMatchObject({
      status: 507,
      message: expect.stringMatching(/out of storage space/),
    });
  });
});
