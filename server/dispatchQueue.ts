import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  calculateAntiBanDelayMs,
  cleanTrackingNumber,
  renderMessageTemplate,
} from '../src/lib/guideValidation.ts';
import type {
  AppSettings,
  CourierType,
  DispatchHistoryRecord,
  DispatchJobProgress,
  WhatsAppState,
} from '../src/types/guiabot.ts';
import {
  noopOrderAdapter,
  type GuiasOrderAdapter,
} from './guiasModule/adapters.ts';

export interface DispatchBatchEntry {
  id: string;
  firstName: string;
  lastName: string;
  cedula?: string;
  phoneNormalized: string;
  courier: CourierType;
  trackingNumber: string;
  destination: string;
  imageUrl?: string;
  mimeType?: string;
  matchedOrderId?: string;
  matchedOrderCode?: string;
}

export interface DispatchQueueDeps {
  storage: {
    getSettings: () => Promise<AppSettings>;
    saveHistoryRecord: (record: DispatchHistoryRecord) => Promise<void>;
    getHistoryById: (id: string) => Promise<DispatchHistoryRecord | null>;
    listHistory?: (filters?: {
      dateKey?: string;
      courier?: string;
      status?: string;
    }) => Promise<DispatchHistoryRecord[]>;
  };
  whatsappManager: {
    getState: () => Promise<WhatsAppState>;
    checkNumberExists: (
      phoneE164: string
    ) => Promise<{ exists: boolean; jid?: string; simulated?: boolean; error?: string }>;
    sendGuideImage: (params: {
      phoneE164: string;
      caption: string;
      imageBuffer?: Buffer;
      mimeType?: string;
      recipientName?: string;
      courier?: string;
      trackingNumber?: string;
      destination?: string;
    }) => Promise<{ ok: boolean; simulated?: boolean; error?: string }>;
  };
  orderAdapter?: GuiasOrderAdapter;
  onItemDispatched?: (
    entry: DispatchBatchEntry,
    record: DispatchHistoryRecord
  ) => void;
}

function todayDateKey(): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Caracas',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
}

async function resolveImageBuffer(
  imageUrl?: string
): Promise<{ buffer?: Buffer; mimeType: string }> {
  if (!imageUrl) {
    return { buffer: undefined, mimeType: 'image/jpeg' };
  }

  if (imageUrl.startsWith('data:')) {
    const match = imageUrl.match(/^data:([^;]+);base64,(.+)$/);
    if (match) {
      return {
        mimeType: match[1] || 'image/jpeg',
        buffer: Buffer.from(match[2], 'base64'),
      };
    }
  }

  if (imageUrl.startsWith('/src/assets/') || imageUrl.startsWith('/assets/')) {
    const safeRelative = imageUrl.replace(/^\/+/, '');
    const candidates = [
      path.resolve(process.cwd(), safeRelative),
      path.resolve(process.cwd(), 'dist', safeRelative),
    ];
    for (const fullPath of candidates) {
      if (fullPath.startsWith(process.cwd())) {
        try {
          const buf = await fs.readFile(fullPath);
          const mimeType = fullPath.endsWith('.png')
            ? 'image/png'
            : fullPath.endsWith('.webp')
            ? 'image/webp'
            : 'image/jpeg';
          return { buffer: buf, mimeType };
        } catch {
          // try next candidate
        }
      }
    }
  }

  return { buffer: undefined, mimeType: 'image/jpeg' };
}

function makeIdleProgress(): DispatchJobProgress {
  return {
    jobId: null,
    state: 'idle',
    total: 0,
    processed: 0,
    sent: 0,
    failed: 0,
    currentRecipient: null,
    currentTracking: null,
    nextSendInSeconds: 0,
    startedAt: null,
    finishedAt: null,
    logs: [],
  };
}

function raceTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

export class DispatchQueueService {
  private readonly deps: DispatchQueueDeps;
  private readonly orderAdapter: GuiasOrderAdapter;
  private progress: DispatchJobProgress = makeIdleProgress();
  private cancelRequested = false;
  private runToken = 0;
  private sleepAbort: (() => void) | null = null;
  private pendingQueue: DispatchBatchEntry[] = [];
  private knownEntryIds = new Set<string>();
  private activeTrackingKeys = new Set<string>();
  private activeWorker: Promise<void> | null = null;
  private lastWorkerActivityAt = 0;
  private watchdogTimer: ReturnType<typeof setInterval> | null = null;

  constructor(deps: DispatchQueueDeps) {
    this.deps = deps;
    this.orderAdapter = deps.orderAdapter ?? noopOrderAdapter;

    // Self-healing queue watchdog: if a worker ever stalls >95s on a dead socket promise, automatically unlock & resume pendingQueue
    this.watchdogTimer = setInterval(() => {
      if (this.progress.state !== 'running') return;
      if (this.lastWorkerActivityAt > 0 && Date.now() - this.lastWorkerActivityAt > 95_000) {
        console.warn(
          `[DispatchQueue Watchdog] Worker estancado detectado (>95s). Desbloqueando cola (${this.pendingQueue.length} pendiente(s))...`
        );
        this.recoverStalledWorker();
      }
    }, 30_000);
    this.watchdogTimer.unref?.();
  }

  private isWorkerHealthy(): boolean {
    if (this.progress.state !== 'running' || !this.activeWorker) return false;
    if (this.lastWorkerActivityAt > 0 && Date.now() - this.lastWorkerActivityAt > 95_000) {
      return false;
    }
    return true;
  }

  private recoverStalledWorker(): void {
    this.runToken += 1;
    const myToken = this.runToken;
    this.cancelRequested = false;
    this.lastWorkerActivityAt = Date.now();
    if (this.pendingQueue.length === 0) {
      this.activeTrackingKeys.clear();
      this.activeWorker = null;
      this.progress.state = 'completed';
      this.progress.currentRecipient = null;
      this.progress.currentTracking = null;
      this.progress.nextSendInSeconds = 0;
      this.progress.finishedAt = new Date().toISOString();
      return;
    }
    const worker = this.runQueueWorker(myToken);
    this.activeWorker = worker;
    worker.finally(() => {
      if (this.activeWorker === worker) {
        this.activeWorker = null;
      }
    });
  }

  private getTrackingKey(entry: Pick<DispatchBatchEntry, 'trackingNumber'>): string {
    const cleaned = cleanTrackingNumber(entry.trackingNumber || '');
    return cleaned.length >= 6 ? cleaned : '';
  }

  private async loadSentTrackingSet(): Promise<Set<string>> {
    const sentSet = new Set<string>();
    if (!this.deps.storage.listHistory) return sentSet;
    try {
      const sentRecords = await this.deps.storage.listHistory({ status: 'sent' });
      for (const r of sentRecords) {
        const key = cleanTrackingNumber(r.trackingNumber || '');
        if (key.length >= 6) sentSet.add(key);
      }
    } catch {
      // non-fatal
    }
    return sentSet;
  }

  public getProgress(): DispatchJobProgress {
    return {
      ...this.progress,
      logs: [...this.progress.logs],
    };
  }

  public cancel(): DispatchJobProgress {
    this.runToken += 1;
    this.cancelRequested = true;
    this.pendingQueue = [];
    this.knownEntryIds.clear();
    this.activeTrackingKeys.clear();
    if (this.sleepAbort) {
      const wake = this.sleepAbort;
      this.sleepAbort = null;
      wake();
    }
    if (this.progress.state === 'running') {
      this.progress.state = 'cancelled';
      this.progress.nextSendInSeconds = 0;
      this.progress.currentRecipient = null;
      this.progress.currentTracking = null;
      this.progress.finishedAt = new Date().toISOString();
    }
    return this.getProgress();
  }

  public reset(): DispatchJobProgress {
    this.runToken += 1;
    this.cancelRequested = true;
    this.pendingQueue = [];
    this.knownEntryIds.clear();
    this.activeTrackingKeys.clear();
    if (this.sleepAbort) {
      const wake = this.sleepAbort;
      this.sleepAbort = null;
      wake();
    }
    this.progress = makeIdleProgress();
    return this.getProgress();
  }

  public async startBatch(entries: DispatchBatchEntry[]): Promise<{
    started: boolean;
    appended?: number;
    error?: string;
    progress: DispatchJobProgress;
  }> {
    if (entries.length === 0) {
      return {
        started: false,
        error: 'No hay guías seleccionadas en verde para despachar.',
        progress: this.getProgress(),
      };
    }

    const waState = await this.deps.whatsappManager.getState();
    if (waState.status !== 'connected') {
      return {
        started: false,
        error:
          'WhatsApp Business no está conectado. Vincula tu WhatsApp QR primero desde PulsoATC.',
        progress: this.getProgress(),
      };
    }

    const sentSet = await this.loadSentTrackingSet();
    const seenInThisBatch = new Set<string>();
    const filteredEntries = entries.filter((entry) => {
      const tKey = this.getTrackingKey(entry);
      if (!tKey) return true;
      if (sentSet.has(tKey) || this.activeTrackingKeys.has(tKey) || seenInThisBatch.has(tKey)) {
        console.log(`[DispatchQueue] Guía duplicada omitida del lote: ${entry.courier} ${entry.trackingNumber}`);
        return false;
      }
      seenInThisBatch.add(tKey);
      return true;
    });

    if (filteredEntries.length === 0) {
      return {
        started: false,
        error: 'Todas las guías seleccionadas ya fueron enviadas anteriormente (duplicadas bloqueadas).',
        progress: this.getProgress(),
      };
    }

    if (this.isWorkerHealthy()) {
      let addedCount = 0;
      for (const entry of filteredEntries) {
        if (!this.knownEntryIds.has(entry.id)) {
          const tKey = this.getTrackingKey(entry);
          this.knownEntryIds.add(entry.id);
          if (tKey) this.activeTrackingKeys.add(tKey);
          this.pendingQueue.push(entry);
          this.progress.total += 1;
          addedCount += 1;
        }
      }
      return {
        started: true,
        appended: addedCount,
        progress: this.getProgress(),
      };
    }

    // Preserve any leftover items if recovering from a stalled worker
    const preserved = [...this.pendingQueue];
    const combined = [...preserved];
    for (const e of filteredEntries) {
      if (!combined.some((c) => c.id === e.id)) {
        combined.push(e);
      }
    }

    this.runToken += 1;
    const myToken = this.runToken;
    this.cancelRequested = false;
    this.lastWorkerActivityAt = Date.now();
    this.knownEntryIds = new Set(combined.map((e) => e.id));
    this.activeTrackingKeys = new Set(
      combined.map((e) => this.getTrackingKey(e)).filter(Boolean)
    );
    this.pendingQueue = combined;

    this.progress = {
      jobId: crypto.randomUUID(),
      state: 'running',
      total: combined.length,
      processed: 0,
      sent: 0,
      failed: 0,
      currentRecipient: null,
      currentTracking: null,
      nextSendInSeconds: 0,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      logs: [],
    };

    const worker = this.runQueueWorker(myToken);
    this.activeWorker = worker;
    worker.finally(() => {
      if (this.activeWorker === worker) {
        this.activeWorker = null;
      }
    });

    return {
      started: true,
      appended: filteredEntries.length,
      progress: this.getProgress(),
    };
  }

  public async enqueueOne(entry: DispatchBatchEntry): Promise<{
    enqueued: boolean;
    error?: string;
    progress: DispatchJobProgress;
  }> {
    const waState = await this.deps.whatsappManager.getState();
    if (waState.status !== 'connected') {
      return {
        enqueued: false,
        error: 'WhatsApp no está conectado para envío automático.',
        progress: this.getProgress(),
      };
    }

    const tKey = this.getTrackingKey(entry);
    if (tKey) {
      if (this.activeTrackingKeys.has(tKey) && this.isWorkerHealthy()) {
        return {
          enqueued: false,
          error: 'Guía duplicada bloqueada (ya está en cola de envío).',
          progress: this.getProgress(),
        };
      }
      const sentSet = await this.loadSentTrackingSet();
      if (sentSet.has(tKey)) {
        return {
          enqueued: false,
          error: 'Guía duplicada bloqueada (ya fue enviada anteriormente).',
          progress: this.getProgress(),
        };
      }
    }

    if (this.isWorkerHealthy()) {
      if (this.knownEntryIds.has(entry.id)) {
        return { enqueued: true, progress: this.getProgress() };
      }
      this.knownEntryIds.add(entry.id);
      if (tKey) this.activeTrackingKeys.add(tKey);
      this.pendingQueue.push(entry);
      this.progress.total += 1;
      return { enqueued: true, progress: this.getProgress() };
    }

    // If a previous worker stalled, keep any un-dispatched items and restart cleanly
    const combined = [...this.pendingQueue];
    if (!combined.some((c) => c.id === entry.id)) {
      combined.push(entry);
    }

    this.runToken += 1;
    const myToken = this.runToken;
    this.cancelRequested = false;
    this.lastWorkerActivityAt = Date.now();
    this.knownEntryIds = new Set(combined.map((e) => e.id));
    this.activeTrackingKeys = new Set(
      combined.map((e) => this.getTrackingKey(e)).filter(Boolean)
    );
    this.pendingQueue = combined;
    this.progress = {
      jobId: crypto.randomUUID(),
      state: 'running',
      total: combined.length,
      processed: 0,
      sent: 0,
      failed: 0,
      currentRecipient: null,
      currentTracking: null,
      nextSendInSeconds: 0,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      logs: [],
    };

    const worker = this.runQueueWorker(myToken);
    this.activeWorker = worker;
    worker.finally(() => {
      if (this.activeWorker === worker) {
        this.activeWorker = null;
      }
    });

    return { enqueued: true, progress: this.getProgress() };
  }

  private async runQueueWorker(token: number): Promise<void> {
    const isStale = () => this.cancelRequested || this.runToken !== token;

    try {
      this.lastWorkerActivityAt = Date.now();
      const settings = await this.deps.storage.getSettings();

      while (this.pendingQueue.length > 0) {
        if (isStale()) break;

        this.lastWorkerActivityAt = Date.now();
        const entry = this.pendingQueue.shift()!;
        const tKey = this.getTrackingKey(entry);
        const fullName = `${entry.firstName} ${entry.lastName}`.trim();
        this.progress.currentRecipient = fullName || entry.phoneNormalized;
        this.progress.currentTracking = entry.trackingNumber;
        this.progress.nextSendInSeconds = 0;

        let result: DispatchHistoryRecord;
        try {
          // Hard 80s ceiling per guide so a hung socket promise can NEVER deadlock the queue
          result = await raceTimeout(
            this.dispatchSingle(entry, settings, 0),
            80_000,
            'Tiempo de espera agotado (80s) enviando guía por WhatsApp.'
          );
        } catch (err) {
          const errMsg =
            err instanceof Error ? err.message : 'Error inesperado enviando guía.';
          result = {
            id: crypto.randomUUID(),
            dispatchedAt: new Date().toISOString(),
            dateKey: todayDateKey(),
            firstName: entry.firstName,
            lastName: entry.lastName,
            phoneNormalized: entry.phoneNormalized,
            courier: entry.courier,
            trackingNumber: entry.trackingNumber,
            destination: entry.destination,
            messageSent: '',
            status: 'failed',
            errorMessage: errMsg,
            waVerified: true,
            retryCount: 0,
            simulated: false,
          };
          await this.deps.storage.saveHistoryRecord(result).catch(() => {});
        } finally {
          if (tKey) this.activeTrackingKeys.delete(tKey);
          this.lastWorkerActivityAt = Date.now();
        }
        try {
          this.deps.onItemDispatched?.(entry, result);
        } catch {
          // Non-blocking callback
        }
        if (isStale()) break;

        this.progress.processed += 1;
        if (result.status === 'sent') {
          this.progress.sent += 1;
        } else {
          this.progress.failed += 1;
        }

        const orderDetail =
          result.status === 'sent' && result.matchedOrderCode
            ? result.orderUpdated
              ? ` · Pedido ${result.matchedOrderCode} → Despachado`
              : ` · Pedido ${result.matchedOrderCode} (sin actualizar estado)`
            : '';

        this.progress.logs.unshift({
          at: new Date().toISOString(),
          trackingNumber: entry.trackingNumber,
          recipient: fullName || entry.phoneNormalized,
          outcome: result.status,
          detail:
            result.status === 'sent'
              ? `${
                  result.simulated
                    ? 'Enviado (simulación)'
                    : 'Enviado por WhatsApp'
                }${orderDetail}`
              : result.errorMessage || 'Error de envío',
        });
        this.progress.logs = this.progress.logs.slice(0, 120);

        if (this.pendingQueue.length > 0 && !isStale()) {
          const delayMs = calculateAntiBanDelayMs(
            settings.minDelaySec,
            settings.maxDelaySec
          );
          await this.sleepWithCountdown(delayMs, token);
        }
      }

      if (!isStale()) {
        this.progress.state = 'completed';
        this.progress.currentRecipient = null;
        this.progress.currentTracking = null;
        this.progress.nextSendInSeconds = 0;
        this.progress.finishedAt = new Date().toISOString();
      }
    } catch (err) {
      if (!isStale()) {
        this.progress.state = 'error';
        this.progress.finishedAt = new Date().toISOString();
        this.progress.logs.unshift({
          at: new Date().toISOString(),
          trackingNumber: '-',
          recipient: 'Sistema',
          outcome: 'failed',
          detail: err instanceof Error ? err.message : 'Error inesperado en la cola.',
        });
      }
    }
  }

  public async retryHistoryRecord(
    historyId: string
  ): Promise<DispatchHistoryRecord | null> {
    const existing = await this.deps.storage.getHistoryById(historyId);
    if (!existing) return null;

    const settings = await this.deps.storage.getSettings();
    const entry: DispatchBatchEntry = {
      id: existing.id,
      firstName: existing.firstName,
      lastName: existing.lastName,
      phoneNormalized: existing.phoneNormalized,
      courier: existing.courier,
      trackingNumber: existing.trackingNumber,
      destination: existing.destination,
      imageUrl: existing.imageUrl,
      matchedOrderId: existing.matchedOrderId,
      matchedOrderCode: existing.matchedOrderCode,
    };

    return this.dispatchSingle(entry, settings, existing.retryCount + 1, existing.id);
  }

  private async dispatchSingle(
    entry: DispatchBatchEntry,
    settings: AppSettings,
    retryCount: number,
    existingId?: string
  ): Promise<DispatchHistoryRecord> {
    const messageSent = renderMessageTemplate(settings.messageTemplate, {
      firstName: entry.firstName,
      lastName: entry.lastName,
      courier: entry.courier,
      trackingNumber: entry.trackingNumber,
      destination: entry.destination,
    });

    const recordId = existingId || crypto.randomUUID();

    // Final hard anti-duplicate guard right before touching WhatsApp (bypassed only on manual retry of a failed record)
    if (!existingId) {
      const tKey = this.getTrackingKey(entry);
      if (tKey) {
        const sentSet = await this.loadSentTrackingSet();
        if (sentSet.has(tKey)) {
          return {
            id: recordId,
            dispatchedAt: new Date().toISOString(),
            dateKey: todayDateKey(),
            firstName: entry.firstName,
            lastName: entry.lastName,
            phoneNormalized: entry.phoneNormalized,
            courier: entry.courier,
            trackingNumber: entry.trackingNumber,
            destination: entry.destination,
            messageSent,
            status: 'failed',
            errorMessage: 'Guía duplicada bloqueada: ya fue enviada anteriormente.',
            waVerified: true,
            retryCount,
            simulated: false,
          };
        }
      }
    }

    let check = await raceTimeout(
      this.deps.whatsappManager.checkNumberExists(entry.phoneNormalized),
      18_000,
      'Timeout verificando número en WhatsApp (18s).'
    ).catch((err) => ({
      exists: false,
      simulated: false,
      error: err instanceof Error ? err.message : 'Timeout verificando número en WhatsApp.',
    }));

    // If check failed due to transient socket/timeout error (check.error is set), wait 3s and retry once
    if (!check.exists && check.error) {
      await new Promise((r) => setTimeout(r, 3_000));
      check = await raceTimeout(
        this.deps.whatsappManager.checkNumberExists(entry.phoneNormalized),
        18_000,
        'Timeout verificando número en WhatsApp (reintento).'
      ).catch((err) => ({
        exists: false,
        simulated: false,
        error: err instanceof Error ? err.message : 'Timeout verificando número en WhatsApp.',
      }));
    }

    // Only reject as permanent no-WhatsApp when WhatsApp explicitly confirmed `!check.exists && !check.error`
    if (!check.exists && !check.error) {
      const failedRec: DispatchHistoryRecord = {
        id: recordId,
        dispatchedAt: new Date().toISOString(),
        dateKey: todayDateKey(),
        firstName: entry.firstName,
        lastName: entry.lastName,
        phoneNormalized: entry.phoneNormalized,
        courier: entry.courier,
        trackingNumber: entry.trackingNumber,
        destination: entry.destination,
        messageSent,
        imageUrl: entry.imageUrl?.startsWith('/src/') ? entry.imageUrl : undefined,
        status: 'failed',
        errorMessage: 'El número no está registrado en WhatsApp.',
        waVerified: false,
        retryCount,
        simulated: Boolean(check.simulated),
      };
      await this.deps.storage.saveHistoryRecord(failedRec);
      return failedRec;
    }

    const { buffer, mimeType } = await resolveImageBuffer(entry.imageUrl);
    let sendRes = await raceTimeout(
      this.deps.whatsappManager.sendGuideImage({
        phoneE164: entry.phoneNormalized,
        caption: messageSent,
        imageBuffer: buffer,
        mimeType: entry.mimeType || mimeType,
        recipientName: `${entry.firstName || ''} ${entry.lastName || ''}`.trim() || undefined,
        courier: entry.courier,
        trackingNumber: entry.trackingNumber,
        destination: entry.destination,
      }),
      35_000,
      'Timeout enviando imagen de guía por WhatsApp (35s).'
    ).catch((err) => ({
      ok: false,
      simulated: false,
      error: err instanceof Error ? err.message : 'Timeout enviando imagen por WhatsApp.',
    }));

    // Automatic single retry after 4s on transient socket/network send failure
    if (!sendRes.ok) {
      await new Promise((r) => setTimeout(r, 4_000));
      sendRes = await raceTimeout(
        this.deps.whatsappManager.sendGuideImage({
          phoneE164: entry.phoneNormalized,
          caption: messageSent,
          imageBuffer: buffer,
          mimeType: entry.mimeType || mimeType,
          recipientName: `${entry.firstName || ''} ${entry.lastName || ''}`.trim() || undefined,
          courier: entry.courier,
          trackingNumber: entry.trackingNumber,
          destination: entry.destination,
        }),
        35_000,
        'Timeout enviando imagen de guía por WhatsApp (reintento).'
      ).catch((err) => ({
        ok: false,
        simulated: false,
        error: err instanceof Error ? err.message : 'Timeout enviando imagen por WhatsApp.',
      }));
    }

    const dispatchedAt = new Date().toISOString();
    let matchedOrderId = entry.matchedOrderId;
    let matchedOrderCode = entry.matchedOrderCode;
    let orderUpdated = false;
    let orderUpdateError: string | undefined;

    if (sendRes.ok && this.orderAdapter.mode !== 'none') {
      try {
        if (!matchedOrderId) {
          const fullName = `${entry.firstName || ''} ${entry.lastName || ''}`.trim();
          const match = this.orderAdapter.matchOrder
            ? await this.orderAdapter.matchOrder({
                phoneNormalized: entry.phoneNormalized,
                customerName: fullName,
                cedula: entry.cedula,
              })
            : await this.orderAdapter.matchPhone(entry.phoneNormalized);
          if (match.matched && match.candidate) {
            matchedOrderId = match.candidate.orderId;
            matchedOrderCode = match.candidate.orderNumber;
          }
        }

        if (matchedOrderId) {
          const updateRes = await this.orderAdapter.markOrderDispatched({
            orderId: matchedOrderId,
            orderNumber: matchedOrderCode,
            courier: entry.courier,
            trackingNumber: entry.trackingNumber,
            destination: entry.destination,
            recipientPhone: entry.phoneNormalized,
            dispatchedAt,
          });
          orderUpdated = updateRes.updated;
          if (!updateRes.updated && updateRes.error) {
            orderUpdateError = updateRes.error;
          }
        }
      } catch (err) {
        orderUpdateError =
          err instanceof Error
            ? err.message
            : 'No se pudo actualizar el pedido web en el CRM.';
      }
    }

    const record: DispatchHistoryRecord = {
      id: recordId,
      dispatchedAt,
      dateKey: todayDateKey(),
      firstName: entry.firstName,
      lastName: entry.lastName,
      phoneNormalized: entry.phoneNormalized,
      courier: entry.courier,
      trackingNumber: entry.trackingNumber,
      destination: entry.destination,
      messageSent,
      imageUrl: entry.imageUrl?.startsWith('/src/') ? entry.imageUrl : undefined,
      status: sendRes.ok ? 'sent' : 'failed',
      errorMessage: sendRes.ok ? undefined : sendRes.error,
      waVerified: true,
      retryCount,
      simulated: Boolean(sendRes.simulated),
      matchedOrderId,
      matchedOrderCode,
      orderUpdated,
      orderUpdateError,
    };

    await this.deps.storage.saveHistoryRecord(record);
    return record;
  }

  private async sleepWithCountdown(
    totalMs: number,
    token: number
  ): Promise<void> {
    const endAt = Date.now() + totalMs;
    while (Date.now() < endAt && !this.cancelRequested && this.runToken === token) {
      this.lastWorkerActivityAt = Date.now();
      const remainingSec = Math.max(0, Math.ceil((endAt - Date.now()) / 1000));
      this.progress.nextSendInSeconds = remainingSec;
      const step = Math.min(250, Math.max(25, endAt - Date.now()));
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          this.sleepAbort = null;
          resolve();
        }, step);
        this.sleepAbort = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    }
    if (this.runToken === token) {
      this.progress.nextSendInSeconds = 0;
    }
  }
}
