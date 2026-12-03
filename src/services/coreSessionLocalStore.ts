/**
 * On-device stand-in for the Core API's session store.
 *
 * The Core API (native/api + native/engine/session_manager.py) keeps manual
 * saves as JSON files and autosaves ("ghost saves") in a sqlite WAL. On the web
 * build there is usually no Core API, so this module keeps the same two kinds of
 * save in IndexedDB and answers with the same shapes and the same rules:
 *
 *  - save:     writes the manual save and the latest copy, and marks it saved.
 *  - autosave: writes only the latest copy, flagged ghost_save, and leaves the
 *              manual save alone.
 *  - load:     returns the manual save, or a 404-style error if there is none.
 *  - recover:  returns the latest copy only when it is newer than the last
 *              manual save or recovery acknowledgement.
 *  - ack:      marks the latest copy as handled, so it is not offered again.
 *
 * It uses its own database (echo-core-sessions) so it never upgrades or touches
 * the Album Studio database (echo-studio-sessions).
 */

import { BackendApiError } from './backendApi';

export interface LocalCoreSession {
  job_id: string;
  created_at: string;
  updated_at: string;
  payment_status: string;
  checkout_session_id: string | null;
  audio_paths: Record<string, unknown>;
  dsp_state: Record<string, unknown>;
  ghost_save?: boolean;
  ghost_updated_at_epoch?: number;
  manual_saved_at_epoch?: number;
  storage?: 'device';
}

export interface CoreSessionRecord {
  job_id: string;
  /** The manual save, as `load` returns it. */
  saved: LocalCoreSession | null;
  /** The latest copy, manual or autosave, as `recover` returns it. */
  latest: LocalCoreSession;
  /** Epoch seconds of the latest copy. Strictly increasing per job. */
  latest_at: number;
  /** Epoch seconds of the last manual save or acknowledgement. */
  manual_saved_at: number | null;
}

export interface CoreSessionRecordStore {
  read(jobId: string): Promise<CoreSessionRecord | null>;
  /** The record with the newest latest_at, for recover() with no job id. */
  newest(): Promise<CoreSessionRecord | null>;
  /** Read, change and write one record in a single step. */
  update(jobId: string, change: (current: CoreSessionRecord | null) => CoreSessionRecord | null): Promise<CoreSessionRecord | null>;
}

export interface LocalSessionPayload {
  job_id: string;
  audio_paths?: Record<string, unknown>;
  dsp_state?: Record<string, unknown>;
}

const DB_NAME = 'echo-core-sessions';
const DB_VERSION = 1;
const STORE_NAME = 'sessions';
const LATEST_INDEX = 'latest_at';

export const STORAGE_UNAVAILABLE_MESSAGE =
  'This browser is blocking on-device storage, so the session could not be saved here. Check that site data is allowed and you are not in a private window.';

/** Same rule as SessionManager._safe_job_id in native/engine/session_manager.py. */
export const toSafeJobId = (jobId: string): string => {
  const safe = Array.from(String(jobId ?? ''))
    .filter((ch) => /[A-Za-z0-9]/.test(ch) || ch === '-' || ch === '_' || ch === '.')
    .join('')
    .replace(/^\.+|\.+$/g, '');
  if (!safe) {
    throw new BackendApiError('job_id must contain at least one safe character', 422);
  }
  return safe;
};

const cloneJson = <T>(value: T): T => {
  if (value === undefined || value === null) return value;
  return JSON.parse(JSON.stringify(value)) as T;
};

// ── Stores ───────────────────────────────────────────────────────────────────

export const createMemoryCoreSessionStore = (): CoreSessionRecordStore => {
  const records = new Map<string, CoreSessionRecord>();
  return {
    async read(jobId) {
      const record = records.get(jobId);
      return record ? cloneJson(record) : null;
    },
    async newest() {
      let best: CoreSessionRecord | null = null;
      for (const record of records.values()) {
        if (!best || record.latest_at > best.latest_at) best = record;
      }
      return best ? cloneJson(best) : null;
    },
    async update(jobId, change) {
      const current = records.get(jobId);
      const next = change(current ? cloneJson(current) : null);
      if (next) records.set(jobId, cloneJson(next));
      return next ? cloneJson(next) : null;
    },
  };
};

const requestToPromise = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });

export const createIndexedDbCoreSessionStore = (factory: IDBFactory = indexedDB): CoreSessionRecordStore => {
  let dbPromise: Promise<IDBDatabase> | null = null;

  const openDb = (): Promise<IDBDatabase> => {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      let request: IDBOpenDBRequest;
      try {
        request = factory.open(DB_NAME, DB_VERSION);
      } catch (error) {
        reject(error);
        return;
      }
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'job_id' });
          store.createIndex(LATEST_INDEX, LATEST_INDEX, { unique: false });
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        // Let a future version upgrade in another tab proceed.
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      request.onerror = () => reject(request.error ?? new Error('IndexedDB open failed'));
      request.onblocked = () => reject(new Error('IndexedDB open was blocked by another tab'));
    }).catch((error) => {
      dbPromise = null;
      throw new BackendApiError(STORAGE_UNAVAILABLE_MESSAGE, 507, { cause: String(error?.message ?? error) });
    });
    return dbPromise;
  };

  return {
    async read(jobId) {
      const db = await openDb();
      const tx = db.transaction(STORE_NAME, 'readonly');
      const record = await requestToPromise(tx.objectStore(STORE_NAME).get(jobId));
      return (record as CoreSessionRecord | undefined) ?? null;
    },
    async newest() {
      const db = await openDb();
      const tx = db.transaction(STORE_NAME, 'readonly');
      const cursor = await requestToPromise(tx.objectStore(STORE_NAME).index(LATEST_INDEX).openCursor(null, 'prev'));
      return cursor ? (cursor.value as CoreSessionRecord) : null;
    },
    async update(jobId, change) {
      const db = await openDb();
      return new Promise<CoreSessionRecord | null>((resolve, reject) => {
        let next: CoreSessionRecord | null = null;
        let settled = false;
        const fail = (error: unknown) => {
          if (settled) return;
          settled = true;
          reject(error instanceof Error ? error : new Error(String(error)));
        };

        let tx: IDBTransaction;
        try {
          tx = db.transaction(STORE_NAME, 'readwrite');
        } catch (error) {
          fail(error);
          return;
        }
        const store = tx.objectStore(STORE_NAME);
        const getRequest = store.get(jobId);
        getRequest.onsuccess = () => {
          try {
            next = change((getRequest.result as CoreSessionRecord | undefined) ?? null);
            if (next) store.put(next);
          } catch (error) {
            try { tx.abort(); } catch { /* already finished */ }
            fail(error);
          }
        };
        tx.oncomplete = () => {
          if (settled) return;
          settled = true;
          resolve(next);
        };
        tx.onerror = () => fail(tx.error ?? new Error('IndexedDB write failed'));
        tx.onabort = () => {
          const error = tx.error;
          if (error && error.name === 'QuotaExceededError') {
            fail(new BackendApiError('This device is out of storage space, so the session could not be saved.', 507));
            return;
          }
          fail(error ?? new Error('IndexedDB write was aborted'));
        };
      });
    },
  };
};

let activeStore: CoreSessionRecordStore | null = null;

const getStore = (): CoreSessionRecordStore => {
  if (!activeStore) {
    activeStore = typeof indexedDB !== 'undefined'
      ? createIndexedDbCoreSessionStore(indexedDB)
      : createMemoryCoreSessionStore();
  }
  return activeStore;
};

/** Swap the store, for tests. Pass null to go back to the default. */
export const setCoreSessionLocalStore = (store: CoreSessionRecordStore | null): void => {
  activeStore = store;
};

// ── Session operations, mirroring native/engine/session_manager.py ──────────

let lastClockSeconds = 0;
/** Epoch seconds that never repeat or go backwards within this tab. */
const nextEpochSeconds = (floor = 0): number => {
  const now = Date.now() / 1000;
  const value = Math.max(now, lastClockSeconds + 0.001, floor + 0.001);
  lastClockSeconds = value;
  return value;
};

const buildSession = (
  jobId: string,
  payload: LocalSessionPayload,
  previousSave: LocalCoreSession | null,
  updatedAtEpoch: number,
): LocalCoreSession => {
  const updatedAt = new Date(updatedAtEpoch * 1000).toISOString();
  return {
    job_id: jobId,
    created_at: previousSave?.created_at ?? updatedAt,
    updated_at: updatedAt,
    payment_status: previousSave?.payment_status ?? 'unpaid',
    checkout_session_id: previousSave?.checkout_session_id ?? null,
    audio_paths: cloneJson(payload.audio_paths ?? {}),
    dsp_state: cloneJson(payload.dsp_state ?? {}),
    storage: 'device',
  };
};

export const saveLocalCoreSession = async (payload: LocalSessionPayload) => {
  const jobId = toSafeJobId(payload.job_id);
  const record = await getStore().update(jobId, (current) => {
    const at = nextEpochSeconds(current?.latest_at ?? 0);
    const session = buildSession(payload.job_id, payload, current?.saved ?? null, at);
    return { job_id: jobId, saved: session, latest: session, latest_at: at, manual_saved_at: at };
  });
  return { status: 'saved', session: cloneJson(record!.saved!) };
};

export const autosaveLocalCoreSession = async (payload: LocalSessionPayload) => {
  const jobId = toSafeJobId(payload.job_id);
  const record = await getStore().update(jobId, (current) => {
    const at = nextEpochSeconds(current?.latest_at ?? 0);
    const session: LocalCoreSession = {
      ...buildSession(payload.job_id, payload, current?.saved ?? null, at),
      ghost_save: true,
    };
    return {
      job_id: jobId,
      saved: current?.saved ?? null,
      latest: session,
      latest_at: at,
      manual_saved_at: current?.manual_saved_at ?? null,
    };
  });
  return { status: 'autosaved', session: cloneJson(record!.latest) };
};

export const loadLocalCoreSession = async (jobId: string) => {
  const record = await getStore().read(toSafeJobId(jobId));
  if (!record?.saved) {
    throw new BackendApiError(`Session not found for job_id: ${jobId}`, 404, {
      detail: `Session not found for job_id: ${jobId}`,
      storage: 'device',
    });
  }
  return { status: 'loaded', session: cloneJson(record.saved) };
};

export const recoverLocalCoreSession = async (jobId?: string) => {
  const record = jobId ? await getStore().read(toSafeJobId(jobId)) : await getStore().newest();
  if (!record) return { status: 'empty', session: null };
  if (record.manual_saved_at !== null && record.latest_at <= record.manual_saved_at) {
    return { status: 'empty', session: null };
  }
  return {
    status: 'available',
    session: {
      ...cloneJson(record.latest),
      job_id: record.job_id,
      ghost_updated_at_epoch: record.latest_at,
      manual_saved_at_epoch: record.manual_saved_at ?? 0,
    },
  };
};

export const acknowledgeLocalCoreRecovery = async (jobId: string) => {
  const safeJobId = toSafeJobId(jobId);
  // Like the Core API's UPDATE, acknowledging an unknown job is a no-op.
  await getStore().update(safeJobId, (current) => (current ? { ...current, manual_saved_at: current.latest_at } : null));
  return { status: 'acknowledged', job_id: jobId };
};
