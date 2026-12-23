import fs from 'node:fs/promises';
import path from 'node:path';
import {
  DEFAULT_MESSAGE_TEMPLATE,
  PREVIOUS_DEFAULT_MESSAGE_TEMPLATE,
  cleanTrackingNumber,
  normalizeVenezuelanPhone,
  stripValePersonaFromGuideMessage,
} from '../src/lib/guideValidation.ts';
import type {
  AppSettings,
  DispatchHistoryRecord,
  GuideItem,
} from '../src/types/guiabot.ts';
import type { GuiasStorageAdapter } from './guiasModule/adapters.ts';

const DATA_DIR = process.env.DATA_DIR?.trim()
  ? path.resolve(process.env.DATA_DIR.trim())
  : path.resolve(process.cwd(), 'data');
const LOCAL_STORE_PATH = path.resolve(DATA_DIR, 'guiabot-store.json');

export const DEFAULT_SETTINGS: AppSettings = {
  storeName: 'BISUTERIA R&R',
  blacklistPhones: [],
  messageTemplate: DEFAULT_MESSAGE_TEMPLATE,
  minDelaySec: 5,
  maxDelaySec: 9,
  whatsappEngine: 'baileys',
  evolutionApiUrl: process.env.EVOLUTION_API_URL || '',
  evolutionInstance: process.env.EVOLUTION_INSTANCE || 'guiabot-ryr',
  simulationMode: false,
  autoSendOnGreen: true,
  autoCaptureGroups: true,
  zoomGroupJid: '',
  zoomGroupName: '',
  mrwGroupJid: '',
  mrwGroupName: '',
  domesaGroupJid: '',
  domesaGroupName: '',
  tealcaGroupJid: '',
  tealcaGroupName: '',
};

interface LocalStoreData {
  settings: AppSettings;
  history: DispatchHistoryRecord[];
  kv: Record<string, string>;
}

function buildHistoryDedupKey(rec: Pick<DispatchHistoryRecord, 'id' | 'courier' | 'trackingNumber'>): string {
  const trk = cleanTrackingNumber(rec.trackingNumber || '');
  if (trk.length >= 4) {
    return `trk:${String(rec.courier || 'OTRO').toUpperCase()}:${trk}`;
  }
  return `id:${rec.id}`;
}

export function deduplicateHistoryRecords(
  records: DispatchHistoryRecord[]
): DispatchHistoryRecord[] {
  const byKey = new Map<string, DispatchHistoryRecord>();
  for (const rec of records) {
    if (!rec || !rec.id) continue;
    const key = buildHistoryDedupKey(rec);
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, rec);
      continue;
    }
    // Never let a failed attempt hide a confirmed sent attempt for the same tracking number
    if (existing.status === 'sent' && rec.status !== 'sent') {
      continue;
    }
    if (rec.status === 'sent' && existing.status !== 'sent') {
      byKey.set(key, rec);
      continue;
    }
    // Otherwise keep the most recent timestamp
    const existingTs = Date.parse(existing.dispatchedAt || '') || 0;
    const recTs = Date.parse(rec.dispatchedAt || '') || 0;
    if (recTs > existingTs) {
      byKey.set(key, rec);
    }
  }
  return Array.from(byKey.values());
}

function getSupabaseRestConfig(): { origin: string; apiKey: string; dedicated: boolean } | null {
  const dedicatedUrl = (process.env.GUIAS_SUPABASE_URL || '').trim();
  const dedicatedKey = (process.env.GUIAS_SUPABASE_KEY || '').trim();
  const useDedicated = Boolean(dedicatedUrl && dedicatedKey);

  const rawUrl = useDedicated
    ? dedicatedUrl
    : (process.env.BISUTERIA_API_URL || process.env.WEB_ORDERS_API_URL || '').trim();
  const rawKey = useDedicated
    ? dedicatedKey
    : (process.env.BISUTERIA_API_KEY || process.env.WEB_ORDERS_API_TOKEN || '').trim();

  if (!rawUrl || !rawKey) return null;
  try {
    const parsed = new URL(rawUrl);
    if (
      parsed.protocol !== 'https:' ||
      !parsed.hostname.toLowerCase().endsWith('.supabase.co')
    ) {
      return null;
    }
    const bareKey = rawKey.replace(/^Bearer\s+/i, '').trim();
    return bareKey ? { origin: parsed.origin, apiKey: bareKey, dedicated: useDedicated } : null;
  } catch {
    return null;
  }
}

function getHistoryRetentionDays(): number {
  const raw = Number(process.env.GUIAS_HISTORY_RETENTION_DAYS ?? 90);
  if (!Number.isFinite(raw)) return 90;
  if (raw <= 0) return 0; // 0 disables auto-pruning
  return Math.max(7, Math.min(365, Math.round(raw)));
}

function buildSupabaseHeaders(
  apiKey: string,
  extra?: Record<string, string>,
  includeBearer = true
): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    apikey: apiKey,
    ...extra,
  };
  if (includeBearer) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  return headers;
}

class GuiasSupabaseStorage implements GuiasStorageAdapter {
  private backend: 'supabase' | 'local-json' = 'local-json';
  private supabaseCfg: { origin: string; apiKey: string; dedicated: boolean } | null = null;
  private supabaseReady = false;
  private useBearerHeader = true;
  private lastSupabaseError: string | null = null;
  private lastSupabaseProbeAt = 0;
  private lastPruneAt = 0;
  private localCache: LocalStoreData | null = null;
  private settingsRamCache: AppSettings | null = null;
  private lastSettingsSyncAt = 0;
  private historyRamCache: DispatchHistoryRecord[] | null = null;
  private historyHydratePromise: Promise<DispatchHistoryRecord[]> | null = null;
  private lastHistorySyncAt = 0;
  private writeChain: Promise<void> = Promise.resolve();
  private initPromise: Promise<void> = null as unknown as Promise<void>;

  public getLastSupabaseError(): string | null {
    return this.lastSupabaseError;
  }

  public async init(): Promise<void> {
    if (!this.initPromise) {
      this.initPromise = this.initializeInternal();
    }
    return this.initPromise;
  }

  private async initializeInternal(): Promise<void> {
    this.supabaseCfg = getSupabaseRestConfig();
    if (this.supabaseCfg) {
      const ok = await this.probeSupabaseTables();
      if (ok) {
        this.supabaseReady = true;
        this.backend = 'supabase';
        this.lastSupabaseError = null;
        console.log(
          `[GuiasStorage] Conectado a Supabase ${
            this.supabaseCfg.dedicated ? '(proyecto dedicado GUIAS_SUPABASE_URL)' : '(compartido)'
          } (guiabot_kv / guiabot_history, bearer=${this.useBearerHeader}).`
        );
        // Pre-warm RAM caches on startup so group matching & History respond in ~0ms
        void this.getSettings();
        void this.hydrateSupabaseHistoryCache();
        void this.pruneOldHistoryIfNeeded();
        return;
      }
      console.warn(
        `[GuiasStorage] No se pudo conectar a Supabase (${this.lastSupabaseError || 'error desconocido'}); usando almacenamiento local-json con reintento automático cada 15s.`
      );
    }

    this.backend = 'local-json';
    await this.loadLocal();
    void this.pruneOldHistoryIfNeeded();
  }

  private async pruneOldHistoryIfNeeded(): Promise<void> {
    const retentionDays = getHistoryRetentionDays();
    if (retentionDays <= 0) return;
    const now = Date.now();
    if (now - this.lastPruneAt < 24 * 60 * 60 * 1000) return;
    this.lastPruneAt = now;

    const cutoffMs = now - retentionDays * 24 * 60 * 60 * 1000;
    const cutoffIso = new Date(cutoffMs).toISOString();

    if (this.supabaseReady && this.supabaseCfg) {
      try {
        await fetch(
          `${this.supabaseCfg.origin}/rest/v1/guiabot_history?dispatched_at=lt.${encodeURIComponent(cutoffIso)}`,
          {
            method: 'DELETE',
            headers: buildSupabaseHeaders(this.supabaseCfg.apiKey, undefined, this.useBearerHeader),
          }
        );
      } catch {
        // Non-blocking retention cleanup
      }
    }

    const local = await this.loadLocal();
    const before = local.history.length;
    local.history = local.history.filter((rec) => {
      const ts = Date.parse(rec.dispatchedAt || '');
      return Number.isNaN(ts) || ts >= cutoffMs;
    });
    if (local.history.length !== before) {
      await this.flushLocal();
    }
  }

  private async probeSupabaseTables(): Promise<boolean> {
    const cfg = this.supabaseCfg;
    if (!cfg) return false;
    this.lastSupabaseProbeAt = Date.now();

    const isOpaqueKey =
      cfg.apiKey.startsWith('sb_secret_') || cfg.apiKey.startsWith('sb_publishable_');
    // Try preferred header mode first, then fallback to the alternate mode automatically
    const modesToTry = isOpaqueKey ? [false, true] : [true, false];

    for (const includeBearer of modesToTry) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      try {
        const [kvRes, histRes] = await Promise.all([
          fetch(`${cfg.origin}/rest/v1/guiabot_kv?select=key&limit=1`, {
            headers: buildSupabaseHeaders(cfg.apiKey, undefined, includeBearer),
            signal: controller.signal,
          }),
          fetch(`${cfg.origin}/rest/v1/guiabot_history?select=id&limit=1`, {
            headers: buildSupabaseHeaders(cfg.apiKey, undefined, includeBearer),
            signal: controller.signal,
          }),
        ]);
        if (kvRes.ok && histRes.ok) {
          this.useBearerHeader = includeBearer;
          this.lastSupabaseError = null;
          return true;
        }
        const kvErr = kvRes.ok ? '' : await kvRes.text().catch(() => '');
        const histErr = histRes.ok ? '' : await histRes.text().catch(() => '');
        this.lastSupabaseError = `kv=${kvRes.status} hist=${histRes.status} (bearer=${includeBearer}) ${(kvErr || histErr).slice(0, 160)}`;
      } catch (err) {
        this.lastSupabaseError =
          err instanceof Error ? err.message : 'Error de red conectando a Supabase';
      } finally {
        clearTimeout(timer);
      }
    }
    return false;
  }

  private async ensureSupabaseIfAvailable(): Promise<boolean> {
    await this.init();
    if (this.supabaseReady && this.supabaseCfg) return true;
    // Re-probe every 15 seconds if Supabase wasn't ready on boot
    if (
      this.supabaseCfg &&
      Date.now() - this.lastSupabaseProbeAt > 15_000
    ) {
      const ok = await this.probeSupabaseTables();
      if (ok) {
        this.supabaseReady = true;
        this.backend = 'supabase';
        this.lastSupabaseError = null;
        void this.hydrateSupabaseHistoryCache();
        console.log('[GuiasStorage] Tablas de Supabase detectadas; sincronización Supabase activada.');
        return true;
      }
    }
    return false;
  }

  public getBackendName(): 'supabase' | 'local-json' {
    return this.backend;
  }

  private async loadLocal(): Promise<LocalStoreData> {
    if (this.localCache) return this.localCache;
    await fs.mkdir(DATA_DIR, { recursive: true });
    try {
      const raw = await fs.readFile(LOCAL_STORE_PATH, 'utf8');
      const parsed = JSON.parse(raw) as Partial<LocalStoreData>;
      this.localCache = {
        settings: { ...DEFAULT_SETTINGS, ...(parsed.settings ?? {}) },
        history: Array.isArray(parsed.history) ? parsed.history : [],
        kv: parsed.kv && typeof parsed.kv === 'object' ? parsed.kv : {},
      };
    } catch {
      this.localCache = {
        settings: { ...DEFAULT_SETTINGS },
        history: [],
        kv: {},
      };
      await this.flushLocal();
    }
    return this.localCache;
  }

  private async flushLocal(): Promise<void> {
    if (!this.localCache) return;
    const snapshot = JSON.stringify(this.localCache, null, 2);
    this.writeChain = this.writeChain
      .then(async () => {
        await fs.mkdir(DATA_DIR, { recursive: true });
        const tmp = `${LOCAL_STORE_PATH}.${process.pid}.${Date.now()}.tmp`;
        await fs.writeFile(tmp, snapshot, 'utf8');
        try {
          await fs.rename(tmp, LOCAL_STORE_PATH);
        } catch {
          // Windows fallback if destination is briefly locked
          await fs.copyFile(tmp, LOCAL_STORE_PATH);
          await fs.unlink(tmp).catch(() => {});
        }
      })
      .catch((err) => {
        console.error('[GuiasStorage] Error guardando respaldo local:', err);
      });
    return this.writeChain;
  }

  public async getKV(key: string): Promise<string | null> {
    if (await this.ensureSupabaseIfAvailable()) {
      const cfg = this.supabaseCfg!;
      try {
        const res = await fetch(
          `${cfg.origin}/rest/v1/guiabot_kv?key=eq.${encodeURIComponent(key)}&select=value&limit=1`,
          {
            headers: buildSupabaseHeaders(cfg.apiKey, undefined, this.useBearerHeader),
            signal: AbortSignal.timeout(10_000),
          }
        );
        if (res.ok) {
          const rows = (await res.json()) as Array<{ value?: string }>;
          const val = rows[0]?.value ?? null;
          if (val !== null) {
            const local = await this.loadLocal();
            local.kv[key] = val;
          }
          return val;
        }
      } catch (err) {
        console.warn('[GuiasStorage] Supabase getKV fallback a local:', err);
      }
    }
    const local = await this.loadLocal();
    return local.kv[key] ?? null;
  }

  public async setKV(key: string, value: string): Promise<void> {
    if (await this.ensureSupabaseIfAvailable()) {
      const cfg = this.supabaseCfg!;
      try {
        const res = await fetch(`${cfg.origin}/rest/v1/guiabot_kv?on_conflict=key`, {
          method: 'POST',
          headers: buildSupabaseHeaders(
            cfg.apiKey,
            {
              Prefer: 'resolution=merge-duplicates,return=minimal',
            },
            this.useBearerHeader
          ),
          body: JSON.stringify({
            key,
            value,
            updated_at: new Date().toISOString(),
          }),
          signal: AbortSignal.timeout(10_000),
        });
        if (res.ok) {
          const local = await this.loadLocal();
          local.kv[key] = value;
          await this.flushLocal();
          return;
        }
      } catch (err) {
        console.warn('[GuiasStorage] Supabase setKV fallback a local:', err);
      }
    }
    const local = await this.loadLocal();
    local.kv[key] = value;
    await this.flushLocal();
  }

  public async deleteKV(key: string): Promise<void> {
    if (await this.ensureSupabaseIfAvailable()) {
      const cfg = this.supabaseCfg!;
      try {
        await fetch(
          `${cfg.origin}/rest/v1/guiabot_kv?key=eq.${encodeURIComponent(key)}`,
          {
            method: 'DELETE',
            headers: buildSupabaseHeaders(cfg.apiKey, undefined, this.useBearerHeader),
            signal: AbortSignal.timeout(10_000),
          }
        );
      } catch {
        // continue local cleanup
      }
    }
    const local = await this.loadLocal();
    delete local.kv[key];
    await this.flushLocal();
  }

  private parseSettingsFromRaw(raw: string | null): AppSettings | null {
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as Partial<AppSettings>;
      const merged = { ...DEFAULT_SETTINGS, ...parsed };
      if (
        typeof merged.messageTemplate === 'string' &&
        merged.messageTemplate.trim() === PREVIOUS_DEFAULT_MESSAGE_TEMPLATE.trim()
      ) {
        merged.messageTemplate = DEFAULT_MESSAGE_TEMPLATE;
      } else if (typeof merged.messageTemplate === 'string' && /\bvale\b/i.test(merged.messageTemplate)) {
        merged.messageTemplate =
          stripValePersonaFromGuideMessage(merged.messageTemplate) || DEFAULT_MESSAGE_TEMPLATE;
      }
      return { ...merged, storeName: DEFAULT_SETTINGS.storeName };
    } catch {
      return null;
    }
  }

  private async refreshSettingsCacheInBackground(): Promise<AppSettings> {
    const raw = await this.getKV('app_settings');
    const parsed = this.parseSettingsFromRaw(raw);
    if (parsed) {
      this.settingsRamCache = parsed;
      this.lastSettingsSyncAt = Date.now();
      return parsed;
    }
    if (this.settingsRamCache) {
      return this.settingsRamCache;
    }
    const local = await this.loadLocal();
    const fallback = {
      ...DEFAULT_SETTINGS,
      ...local.settings,
      storeName: DEFAULT_SETTINGS.storeName,
    };
    this.settingsRamCache = fallback;
    this.lastSettingsSyncAt = Date.now();
    return fallback;
  }

  public async getSettings(): Promise<AppSettings> {
    if (this.settingsRamCache) {
      if (Date.now() - this.lastSettingsSyncAt > 60_000) {
        this.lastSettingsSyncAt = Date.now();
        void this.refreshSettingsCacheInBackground();
      }
      return { ...this.settingsRamCache };
    }
    const loaded = await this.refreshSettingsCacheInBackground();
    return { ...loaded };
  }

  public async saveSettings(partial: Partial<AppSettings>): Promise<AppSettings> {
    const current = await this.getSettings();
    const cleanedBlacklist = (partial.blacklistPhones ?? current.blacklistPhones)
      .map((p) => {
        const norm = normalizeVenezuelanPhone(p);
        return norm.valid ? norm.normalized : p.trim();
      })
      .filter(Boolean);

    const uniqueBlacklist = Array.from(new Set(cleanedBlacklist));
    const minDelay = Math.max(
      3,
      Math.min(30, Math.round(partial.minDelaySec ?? current.minDelaySec))
    );
    const maxDelay = Math.max(
      minDelay,
      Math.min(45, Math.round(partial.maxDelaySec ?? current.maxDelaySec))
    );

    const next: AppSettings = {
      ...current,
      ...partial,
      storeName: DEFAULT_SETTINGS.storeName,
      blacklistPhones: uniqueBlacklist,
      minDelaySec: minDelay,
      maxDelaySec: maxDelay,
      messageTemplate:
        (partial.messageTemplate ?? current.messageTemplate).trim() ||
        DEFAULT_MESSAGE_TEMPLATE,
    };

    this.settingsRamCache = next;
    this.lastSettingsSyncAt = Date.now();

    await this.setKV('app_settings', JSON.stringify(next));
    const local = await this.loadLocal();
    local.settings = next;
    await this.flushLocal();
    return next;
  }

  private updateRamHistoryCache(record: DispatchHistoryRecord): void {
    if (!this.historyRamCache) return;
    const dedupKey = buildHistoryDedupKey(record);
    const existingSent = this.historyRamCache.find(
      (r) => buildHistoryDedupKey(r) === dedupKey && r.status === 'sent'
    );
    if (existingSent && record.status !== 'sent' && existingSent.id !== record.id) {
      return;
    }
    const next = this.historyRamCache.filter(
      (r) => r.id !== record.id && buildHistoryDedupKey(r) !== dedupKey
    );
    next.unshift(record);
    this.historyRamCache = next.slice(0, 1500);
  }

  private async hydrateSupabaseHistoryCache(force = false): Promise<DispatchHistoryRecord[]> {
    if (this.historyRamCache && !force) {
      return this.historyRamCache;
    }
    if (this.historyHydratePromise) {
      return this.historyHydratePromise;
    }
    const cfg = this.supabaseCfg;
    if (!cfg) return this.historyRamCache ?? [];

    this.historyHydratePromise = (async () => {
      try {
        const params = new URLSearchParams();
        params.set('select', 'payload');
        params.set('order', 'dispatched_at.desc');
        params.set('limit', '1000');
        const res = await fetch(`${cfg.origin}/rest/v1/guiabot_history?${params.toString()}`, {
          headers: buildSupabaseHeaders(cfg.apiKey, undefined, this.useBearerHeader),
          signal: AbortSignal.timeout(12_000),
        });
        if (res.ok) {
          const rows = (await res.json()) as Array<{ payload?: DispatchHistoryRecord }>;
          const parsed = rows
            .map((r) => {
              const p = r.payload;
              if (!p || !p.id) return null;
              // Strip any oversized base64 data URLs if present so JSON responses stay tiny and instant
              if (p.imageUrl && p.imageUrl.startsWith('data:')) {
                return { ...p, imageUrl: undefined };
              }
              return p;
            })
            .filter((p): p is DispatchHistoryRecord => Boolean(p));
          const deduped = deduplicateHistoryRecords(parsed);
          this.historyRamCache = deduped;
          this.lastHistorySyncAt = Date.now();
          return deduped;
        }
      } catch (err) {
        console.warn('[GuiasStorage] Error hidratando caché de historial desde Supabase:', err);
      } finally {
        this.historyHydratePromise = null;
      }
      return this.historyRamCache ?? [];
    })();

    return this.historyHydratePromise;
  }

  public async saveHistoryRecord(record: DispatchHistoryRecord): Promise<void> {
    // Ensure base64 images are never embedded inside history JSON payloads (keeps Supabase & HTTP responses ultra-fast)
    const cleanRecord: DispatchHistoryRecord =
      record.imageUrl && record.imageUrl.startsWith('data:')
        ? { ...record, imageUrl: undefined }
        : record;
    const cleanedTrk = cleanTrackingNumber(cleanRecord.trackingNumber || '');
    const dedupKey = buildHistoryDedupKey(cleanRecord);

    // Update RAM cache immediately so UI & duplicate-blocker see it in 0ms
    this.updateRamHistoryCache(cleanRecord);

    if (await this.ensureSupabaseIfAvailable()) {
      const cfg = this.supabaseCfg!;
      try {
        const res = await fetch(`${cfg.origin}/rest/v1/guiabot_history?on_conflict=id`, {
          method: 'POST',
          headers: buildSupabaseHeaders(
            cfg.apiKey,
            {
              Prefer: 'resolution=merge-duplicates,return=minimal',
            },
            this.useBearerHeader
          ),
          body: JSON.stringify({
            id: cleanRecord.id,
            dispatched_at: cleanRecord.dispatchedAt,
            date_key: cleanRecord.dateKey,
            courier: cleanRecord.courier,
            status: cleanRecord.status,
            tracking_number: cleanRecord.trackingNumber,
            payload: cleanRecord,
          }),
          signal: AbortSignal.timeout(12_000),
        });
        if (!res.ok) {
          console.warn(
            `[GuiasStorage] Supabase saveHistoryRecord HTTP ${res.status}; respaldando en local-json.`
          );
        } else if (cleanedTrk.length >= 4 && cleanRecord.trackingNumber) {
          // Clean up older duplicate failed rows for this exact courier + tracking_number so history never piles up across days
          const dupParams = new URLSearchParams();
          dupParams.set('id', `neq.${cleanRecord.id}`);
          dupParams.set('courier', `eq.${cleanRecord.courier}`);
          dupParams.set('tracking_number', `eq.${cleanRecord.trackingNumber}`);
          if (cleanRecord.status !== 'sent') {
            dupParams.set('status', 'eq.failed');
          }
          void fetch(`${cfg.origin}/rest/v1/guiabot_history?${dupParams.toString()}`, {
            method: 'DELETE',
            headers: buildSupabaseHeaders(cfg.apiKey, undefined, this.useBearerHeader),
            signal: AbortSignal.timeout(10_000),
          }).catch(() => {});
        }
      } catch (err) {
        console.warn('[GuiasStorage] Supabase saveHistoryRecord error; respaldando en local-json:', err);
      }
    }

    const local = await this.loadLocal();
    // Consolidate any previous row with the same id or same courier+trackingNumber
    const existingSent = local.history.find(
      (r) => buildHistoryDedupKey(r) === dedupKey && r.status === 'sent'
    );
    if (existingSent && cleanRecord.status !== 'sent' && existingSent.id !== cleanRecord.id) {
      await this.flushLocal();
      return;
    }
    local.history = local.history.filter(
      (r) => r.id !== cleanRecord.id && buildHistoryDedupKey(r) !== dedupKey
    );
    local.history.unshift(cleanRecord);
    local.history = local.history.slice(0, 1500);
    await this.flushLocal();
  }

  public async listHistory(filters?: {
    dateKey?: string;
    courier?: string;
    status?: string;
  }): Promise<DispatchHistoryRecord[]> {
    const applyFilters = (source: DispatchHistoryRecord[]) =>
      source.filter((rec) => {
        if (filters?.dateKey && rec.dateKey !== filters.dateKey) return false;
        if (
          filters?.courier &&
          filters.courier !== 'ALL' &&
          rec.courier !== filters.courier
        ) {
          return false;
        }
        if (
          filters?.status &&
          filters.status !== 'ALL' &&
          rec.status !== filters.status
        ) {
          return false;
        }
        return true;
      });

    if (await this.ensureSupabaseIfAvailable()) {
      // Serve in ~0ms from pre-warmed RAM cache; trigger non-blocking background sync every 60s
      if (this.historyRamCache) {
        if (Date.now() - this.lastHistorySyncAt > 60_000) {
          void this.hydrateSupabaseHistoryCache(true);
        }
        return applyFilters(this.historyRamCache);
      }
      const hydrated = await this.hydrateSupabaseHistoryCache(true);
      if (this.historyRamCache) {
        return applyFilters(hydrated);
      }
    }

    const local = await this.loadLocal();
    return deduplicateHistoryRecords(applyFilters(local.history));
  }

  public async getHistoryById(id: string): Promise<DispatchHistoryRecord | null> {
    if (this.historyRamCache) {
      const cached = this.historyRamCache.find((r) => r.id === id);
      if (cached) return cached;
    }
    if (await this.ensureSupabaseIfAvailable()) {
      const cfg = this.supabaseCfg!;
      try {
        const res = await fetch(
          `${cfg.origin}/rest/v1/guiabot_history?id=eq.${encodeURIComponent(id)}&select=payload&limit=1`,
          { headers: buildSupabaseHeaders(cfg.apiKey, undefined, this.useBearerHeader) }
        );
        if (res.ok) {
          const rows = (await res.json()) as Array<{ payload?: DispatchHistoryRecord }>;
          return rows[0]?.payload ?? null;
        }
      } catch {
        // fallback to local
      }
    }
    const local = await this.loadLocal();
    return local.history.find((r) => r.id === id) ?? null;
  }

  public async deleteHistoryRecord(id: string): Promise<void> {
    if (this.historyRamCache) {
      this.historyRamCache = this.historyRamCache.filter((r) => r.id !== id);
    }
    if (await this.ensureSupabaseIfAvailable()) {
      const cfg = this.supabaseCfg!;
      try {
        await fetch(
          `${cfg.origin}/rest/v1/guiabot_history?id=eq.${encodeURIComponent(id)}`,
          {
            method: 'DELETE',
            headers: buildSupabaseHeaders(cfg.apiKey, undefined, this.useBearerHeader),
          }
        );
      } catch {
        // continue local cleanup
      }
    }
    const local = await this.loadLocal();
    local.history = local.history.filter((r) => r.id !== id);
    await this.flushLocal();
  }

  public async getPendingReviewItems(): Promise<GuideItem[]> {
    const raw = await this.getKV('pending_review_guides');
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as GuideItem[]) : [];
    } catch {
      return [];
    }
  }

  public async savePendingReviewItems(items: GuideItem[]): Promise<void> {
    // Keep at most 30 compact pending manual review items (omit redundant ocrImageUrl) so Supabase guiabot_kv stays fast
    const bounded = items.slice(0, 30).map((item) => {
      const { ocrImageUrl: _omit, ...compact } = item;
      return compact;
    });
    await this.setKV('pending_review_guides', JSON.stringify(bounded));
  }
}

export const storage = new GuiasSupabaseStorage();
