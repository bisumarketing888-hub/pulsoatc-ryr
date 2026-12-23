import fs from 'node:fs';
import path from 'node:path';
import {
  BufferJSON,
  initAuthCreds,
  proto,
  type AuthenticationCreds,
  type AuthenticationState,
  type SignalDataTypeMap,
} from '@whiskeysockets/baileys';

export interface AuthKVStore {
  getKV: (key: string) => Promise<string | null>;
  setKV: (key: string, value: string) => Promise<void>;
  deleteKV: (key: string) => Promise<void>;
  getBackendName?: () => 'supabase' | 'local-json';
}

const CREDS_KV_KEY = 'wa_auth_creds';
const KEYS_KV_KEY = 'wa_auth_keys';

export async function hasSavedSupabaseAuth(
  kv: AuthKVStore,
  legacyAuthDir: string
): Promise<boolean> {
  try {
    const rawCreds = await kv.getKV(CREDS_KV_KEY);
    if (rawCreds && rawCreds.trim().length > 20) {
      return true;
    }
  } catch {
    // fall through to local check
  }
  try {
    return fs.existsSync(path.join(legacyAuthDir, 'creds.json'));
  } catch {
    return false;
  }
}

export async function clearSupabaseAuth(
  kv: AuthKVStore,
  legacyAuthDir: string
): Promise<void> {
  await Promise.allSettled([kv.deleteKV(CREDS_KV_KEY), kv.deleteKV(KEYS_KV_KEY)]);
  try {
    fs.rmSync(legacyAuthDir, { recursive: true, force: true });
  } catch {
    // ignore local cleanup error
  }
}

/**
 * Baileys AuthenticationState backed by Supabase `guiabot_kv` (with automatic
 * local-json fallback provided by storage.ts).
 *
 * - Keeps all Signal keys in RAM for 0ms reads during high-speed messaging.
 * - Coalesces rapid `keys.set()` bursts into a single debounced upsert (400ms)
 *   on a serialized write queue so Supabase is never hammered or raced.
 * - Immediately migrates any existing local `wa-auth/creds.json` into Supabase
 *   on first boot.
 */
export async function useSupabaseAuthState(
  kv: AuthKVStore,
  legacyAuthDir: string
): Promise<{
  state: AuthenticationState;
  saveCreds: () => Promise<void>;
  flush: () => Promise<void>;
}> {
  let creds: AuthenticationCreds | null = null;
  let keysStore: Record<string, unknown> = {};

  // 1. Load creds from Supabase KV (or local-json fallback inside storage)
  try {
    const rawCreds = await kv.getKV(CREDS_KV_KEY);
    if (rawCreds) {
      const parsed = JSON.parse(rawCreds, BufferJSON.reviver) as AuthenticationCreds;
      if (parsed && typeof parsed === 'object' && parsed.noiseKey) {
        creds = parsed;
      }
    }
  } catch (err) {
    console.warn('[WhatsApp Auth] Error leyendo wa_auth_creds desde storage:', err);
  }

  // 2. Load Signal keys from Supabase KV
  try {
    const rawKeys = await kv.getKV(KEYS_KV_KEY);
    if (rawKeys) {
      const parsed = JSON.parse(rawKeys, BufferJSON.reviver) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        keysStore = parsed;
      }
    }
  } catch (err) {
    console.warn('[WhatsApp Auth] Error leyendo wa_auth_keys desde storage:', err);
  }

  // 3. One-time migration from legacy local disk `wa-auth/creds.json` if Supabase was empty
  if (!creds) {
    const legacyCredsPath = path.join(legacyAuthDir, 'creds.json');
    if (fs.existsSync(legacyCredsPath)) {
      try {
        const raw = fs.readFileSync(legacyCredsPath, 'utf8');
        const parsed = JSON.parse(raw, BufferJSON.reviver) as AuthenticationCreds;
        if (parsed && typeof parsed === 'object' && parsed.noiseKey) {
          creds = parsed;
          console.log('[WhatsApp Auth] Migrando sesión previa de disco local hacia Supabase...');
        }
      } catch {
        // ignore corrupt legacy file
      }
    }
  }

  if (!creds) {
    creds = initAuthCreds();
  }

  let writeChain: Promise<void> = Promise.resolve();
  let keysDirty = false;
  let keysFlushTimer: ReturnType<typeof setTimeout> | null = null;

  const enqueueWrite = (fn: () => Promise<void>): Promise<void> => {
    const run = writeChain.then(fn, fn);
    writeChain = run.catch(() => {});
    return run;
  };

  const persistCredsNow = (): Promise<void> =>
    enqueueWrite(async () => {
      try {
        const serialized = JSON.stringify(creds, BufferJSON.replacer);
        await kv.setKV(CREDS_KV_KEY, serialized);
      } catch (err) {
        console.warn('[WhatsApp Auth] Error guardando wa_auth_creds:', err);
      }
    });

  const persistKeysNow = (): Promise<void> =>
    enqueueWrite(async () => {
      if (!keysDirty) return;
      keysDirty = false;
      try {
        const serialized = JSON.stringify(keysStore, BufferJSON.replacer);
        await kv.setKV(KEYS_KV_KEY, serialized);
      } catch (err) {
        keysDirty = true;
        console.warn('[WhatsApp Auth] Error guardando wa_auth_keys:', err);
      }
    });

  const scheduleKeysFlush = () => {
    keysDirty = true;
    if (keysFlushTimer) return;
    keysFlushTimer = setTimeout(() => {
      keysFlushTimer = null;
      void persistKeysNow();
    }, 400);
  };

  const flush = async (): Promise<void> => {
    if (keysFlushTimer) {
      clearTimeout(keysFlushTimer);
      keysFlushTimer = null;
    }
    await persistKeysNow();
    await writeChain;
  };

  const state: AuthenticationState = {
    creds,
    keys: {
      get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
        const result: { [id: string]: SignalDataTypeMap[T] } = {};
        for (const id of ids) {
          let value = keysStore[`${type}:${id}`];
          if (type === 'app-state-sync-key' && value) {
            value = proto.Message.AppStateSyncKeyData.fromObject(
              value as Record<string, unknown>
            );
          }
          if (value !== undefined && value !== null) {
            result[id] = value as SignalDataTypeMap[T];
          }
        }
        return result;
      },
      set: async (data) => {
        for (const category of Object.keys(data) as Array<keyof SignalDataTypeMap>) {
          const categoryData = data[category];
          if (!categoryData) continue;
          for (const id of Object.keys(categoryData)) {
            const value = categoryData[id];
            const storeKey = `${category}:${id}`;
            if (value === null || value === undefined) {
              delete keysStore[storeKey];
            } else {
              keysStore[storeKey] = value;
            }
          }
        }
        scheduleKeysFlush();
      },
      clear: async () => {
        keysStore = {};
        scheduleKeysFlush();
      },
      list: async function* <T extends keyof SignalDataTypeMap>(type: T) {
        const prefix = `${String(type)}:`;
        for (const [storeKey, rawVal] of Object.entries(keysStore)) {
          if (!storeKey.startsWith(prefix) || rawVal === null || rawVal === undefined) {
            continue;
          }
          const id = storeKey.slice(prefix.length);
          let val: unknown = rawVal;
          if (type === 'app-state-sync-key' && val) {
            val = proto.Message.AppStateSyncKeyData.fromObject(
              val as Record<string, unknown>
            );
          }
          yield [id, val as SignalDataTypeMap[T]];
        }
      },
      listIds: async function* <T extends keyof SignalDataTypeMap>(type: T) {
        const prefix = `${String(type)}:`;
        for (const [storeKey, rawVal] of Object.entries(keysStore)) {
          if (storeKey.startsWith(prefix) && rawVal !== null && rawVal !== undefined) {
            yield storeKey.slice(prefix.length);
          }
        }
      },
    },
  };

  const backendLabel = kv.getBackendName ? kv.getBackendName() : 'storage';
  console.log(`[WhatsApp Auth] Sesión Baileys inicializada en modo persistente (${backendLabel}).`);

  return {
    state,
    saveCreds: persistCredsNow,
    flush,
  };
}
