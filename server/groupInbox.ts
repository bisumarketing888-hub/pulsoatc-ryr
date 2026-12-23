import fs from 'node:fs/promises';
import path from 'node:path';
import { analyzeShippingGuideImage } from './geminiVision.ts';
import { storage as defaultStorage } from './storage.ts';
import {
  cleanTrackingNumber,
  evaluateGuideItem,
  isPermanentNoWhatsAppError,
  normalizeVenezuelanPhone,
} from '../src/lib/guideValidation.ts';
import type { GuiasStorageAdapter } from './guiasModule/adapters.ts';
import type { CourierType, GuideItem } from '../src/types/guiabot.ts';

export interface IncomingGroupPhoto {
  groupJid: string;
  groupName: string;
  courierHint: CourierType;
  messageId: string;
  imageBuffer: Buffer;
  mimeType: string;
  receivedAt?: string;
}

export type AutoDispatchHandler = (
  guide: GuideItem
) => Promise<{ enqueued: boolean; error?: string }>;

const PROCESSED_MSG_IDS_KV_KEY = 'wa_processed_group_msg_ids';

function raceJobTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(label)), ms);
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

class GroupInboxService {
  private items: GuideItem[] = [];
  private seenMessageIds = new Set<string>();
  private completedMessageIds = new Set<string>();
  private saveCompletedIdsTimer: ReturnType<typeof setTimeout> | null = null;
  private queue: Array<{
    id: string;
    messageId: string;
    buffer: Buffer;
    mimeType: string;
    courierHint: CourierType;
  }> = [];
  private processing = false;
  private lastDrainActivityAt = 0;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private storageAdapter: GuiasStorageAdapter = defaultStorage;
  private autoDispatchHandler: AutoDispatchHandler | null = null;
  private revision = 1;
  private hydrated = false;

  constructor() {
    // 25s self-healing heartbeat: unlocks any stalled OCR job & flushes waiting Green guides
    this.heartbeatTimer = setInterval(() => {
      if (this.processing && this.lastDrainActivityAt > 0 && Date.now() - this.lastDrainActivityAt > 90_000) {
        console.warn('[GroupInbox Watchdog] OCR estancado detectado (>90s); liberando cola de lectura...');
        this.processing = false;
      }
      if (this.queue.length > 0 && !this.processing) {
        void this.drainQueue();
      }
      void this.flushPendingGreenAutoDispatches();
    }, 25_000);
    this.heartbeatTimer.unref?.();
  }

  public hasProcessedMessageId(messageId: string): boolean {
    if (!messageId) return false;
    return this.seenMessageIds.has(messageId) || this.completedMessageIds.has(messageId);
  }

  private markMessageCompleted(messageId: string): void {
    if (!messageId || messageId.startsWith('sim-')) return;
    this.completedMessageIds.add(messageId);
    while (this.completedMessageIds.size > 2500) {
      const oldest = this.completedMessageIds.values().next().value;
      if (oldest) this.completedMessageIds.delete(oldest);
      else break;
    }
    if (this.saveCompletedIdsTimer) return;
    this.saveCompletedIdsTimer = setTimeout(() => {
      this.saveCompletedIdsTimer = null;
      const arr = Array.from(this.completedMessageIds);
      void defaultStorage.setKV(PROCESSED_MSG_IDS_KV_KEY, JSON.stringify(arr)).catch(() => {});
    }, 1200);
  }

  private bumpRevision(): void {
    this.revision += 1;
  }

  public getRevision(): number {
    return this.revision;
  }

  public setStorageAdapter(adapter: GuiasStorageAdapter): void {
    this.storageAdapter = adapter;
  }

  public setAutoDispatchHandler(handler: AutoDispatchHandler | null): void {
    this.autoDispatchHandler = handler;
  }

  public async initFromStorage(): Promise<void> {
    if (this.hydrated) return;
    this.hydrated = true;
    try {
      await this.storageAdapter.init?.();
      try {
        const rawIds = await defaultStorage.getKV(PROCESSED_MSG_IDS_KV_KEY);
        if (rawIds) {
          const parsedIds = JSON.parse(rawIds);
          if (Array.isArray(parsedIds)) {
            for (const id of parsedIds.slice(-2500)) {
              if (typeof id === 'string' && id) {
                this.completedMessageIds.add(id);
                this.seenMessageIds.add(id);
              }
            }
          }
        }
      } catch {
        // non-fatal
      }
      const saved = (await this.storageAdapter.getPendingReviewItems?.()) || [];
      if (saved.length > 0) {
        const existingIds = new Set(this.items.map((i) => i.id));
        for (const item of saved) {
          if (item && item.id && !existingIds.has(item.id)) {
            this.items.push({
              ...item,
              needsManualReview: true,
              dispatchStatus: item.dispatchStatus === 'sent' ? 'sent' : 'idle',
            });
          }
        }
        this.bumpRevision();
        console.log(`[GroupInbox] Restauradas ${saved.length} guías pendientes de revisión manual.`);
      }
    } catch (err) {
      this.hydrated = false;
      console.warn('[GroupInbox] No se pudieron restaurar pendientes de revisión:', err);
    }
  }

  /**
   * Automatically flushes any Green group-captured guides that arrived while WhatsApp
   * was briefly reconnecting so 24/7 autonomous dispatch never drops a guide.
   */
  public async flushPendingGreenAutoDispatches(): Promise<number> {
    if (!this.autoDispatchHandler) return 0;
    try {
      const settings = await this.storageAdapter.getSettings();
      if (settings.autoSendOnGreen === false) return 0;
      const readyItems = this.items.filter(
        (i) =>
          i.analysisState === 'done' &&
          i.status === 'green' &&
          !i.needsManualReview &&
          i.dispatchStatus !== 'queued' &&
          i.dispatchStatus !== 'sent'
      );
      if (readyItems.length === 0) return 0;

      let enqueuedCount = 0;
      for (const item of readyItems) {
        try {
          const res = await this.autoDispatchHandler({ ...item });
          if (res.enqueued) {
            item.dispatchStatus = 'queued';
            item.selectedForDispatch = false;
            enqueuedCount += 1;
          }
        } catch {
          // stop trying if connection dropped again
        }
      }
      if (enqueuedCount > 0) {
        this.bumpRevision();
        console.log(
          `[GroupInbox 24/7] Reanudado auto-envío de ${enqueuedCount} guía(s) verde(s) tras reconexión de WhatsApp.`
        );
      }
      return enqueuedCount;
    } catch (err) {
      console.warn('[GroupInbox 24/7] Error reanudando guías pendientes tras reconexión:', err);
      return 0;
    }
  }

  private async persistPendingReview(): Promise<void> {
    if (!this.storageAdapter.savePendingReviewItems) return;
    try {
      const pending = this.items.filter(
        (i) => i.needsManualReview && i.dispatchStatus !== 'sent'
      );
      await this.storageAdapter.savePendingReviewItems(pending);
    } catch (err) {
      console.warn('[GroupInbox] Error guardando pendientes de revisión:', err);
    }
  }

  public listItems(): GuideItem[] {
    return this.items.map((item) => ({ ...item }));
  }

  public listPendingReviewItems(): GuideItem[] {
    return this.items
      .filter((i) => i.needsManualReview && i.dispatchStatus !== 'sent')
      .map((item) => ({ ...item }));
  }

  public getPendingReviewCount(): number {
    let count = 0;
    for (const i of this.items) {
      if (i.needsManualReview && i.dispatchStatus !== 'sent') count += 1;
    }
    return count;
  }

  public updateItem(
    id: string,
    patch: Partial<
      Pick<
        GuideItem,
        | 'firstName'
        | 'lastName'
        | 'phoneRaw'
        | 'phoneNormalized'
        | 'courier'
        | 'trackingNumber'
        | 'destination'
        | 'manuallyVerified'
        | 'selectedForDispatch'
        | 'status'
        | 'issues'
        | 'needsManualReview'
        | 'dispatchStatus'
      >
    >
  ): GuideItem | null {
    const target = this.items.find((i) => i.id === id);
    if (!target) return null;
    const prevPhone = normalizeVenezuelanPhone(target.phoneNormalized || target.phoneRaw).normalized;
    Object.assign(target, patch);
    if (patch.phoneRaw !== undefined || patch.phoneNormalized !== undefined) {
      const nextPhone = normalizeVenezuelanPhone(
        target.phoneNormalized || target.phoneRaw
      ).normalized;
      if (nextPhone !== prevPhone) {
        target.dispatchStatus = 'idle';
        target.issues = (target.issues || []).filter((iss) => !isPermanentNoWhatsAppError(iss));
      }
    }
    if (patch.manuallyVerified === true && target.analysisState === 'error') {
      target.analysisState = 'done';
      target.analysisError = undefined;
    }
    this.bumpRevision();
    void this.persistPendingReview();
    return { ...target };
  }

  public markDispatched(id: string, status: 'sent' | 'failed', error?: string): void {
    const target = this.items.find((i) => i.id === id);
    if (!target) return;
    target.dispatchStatus = status;
    if (status === 'sent') {
      target.needsManualReview = false;
      target.selectedForDispatch = false;
      // Keep recent sent group items light in RAM (remove after short window or keep metadata only)
      this.items = this.items.filter((i) => i.id !== id);
    } else if (status === 'failed') {
      target.needsManualReview = true;
      target.status = 'red';
      target.selectedForDispatch = false;
      if (error && !target.issues.includes(error)) {
        target.issues = [error, ...target.issues].slice(0, 3);
      }
    }
    this.bumpRevision();
    void this.persistPendingReview();
  }

  public removeItem(id: string): void {
    const prevLen = this.items.length;
    this.items = this.items.filter((i) => i.id !== id);
    if (this.items.length !== prevLen) {
      this.bumpRevision();
      void this.persistPendingReview();
    }
  }

  public clearAll(onlyNonPending = false): void {
    if (onlyNonPending) {
      this.items = this.items.filter((i) => i.needsManualReview && i.dispatchStatus !== 'sent');
    } else {
      this.items = [];
      this.queue = [];
    }
    this.bumpRevision();
    void this.persistPendingReview();
  }

  public clearPendingReview(): void {
    this.items = this.items.filter((i) => !i.needsManualReview);
    this.bumpRevision();
    void this.persistPendingReview();
  }

  /**
   * Alias matching the PulsoATC integration guide (`groupInbox.ingestIncomingPhoto(...)`).
   */
  public ingestIncomingPhoto(photo: IncomingGroupPhoto): GuideItem | null {
    return this.enqueueIncomingPhoto(photo);
  }

  public enqueueIncomingPhoto(photo: IncomingGroupPhoto): GuideItem | null {
    if (this.hasProcessedMessageId(photo.messageId)) {
      return null;
    }
    this.seenMessageIds.add(photo.messageId);
    if (this.seenMessageIds.size > 4000) {
      const oldest = this.seenMessageIds.values().next().value;
      if (oldest) this.seenMessageIds.delete(oldest);
    }

    const id = `grp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const mime = photo.mimeType || 'image/jpeg';
    const dataUrl = `data:${mime};base64,${photo.imageBuffer.toString('base64')}`;

    const placeholder: GuideItem = {
      id,
      fileName: `${photo.courierHint}_${photo.groupName.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 24)}.jpg`,
      imageUrl: dataUrl,
      mimeType: mime,
      firstName: '',
      lastName: '',
      phoneRaw: '',
      phoneNormalized: '',
      courier: photo.courierHint,
      trackingNumber: '',
      destination: '',
      confidence: 0,
      manuallyVerified: false,
      selectedForDispatch: false,
      status: 'yellow',
      issues: [],
      waCheckStatus: 'unchecked',
      analysisState: 'pending',
      dispatchStatus: 'idle',
      sourceGroupName: photo.groupName,
      reviewAttempts: 0,
      needsManualReview: false,
      capturedAt: photo.receivedAt || new Date().toISOString(),
    };

    this.items.unshift(placeholder);
    if (this.items.length > 250) {
      this.items = this.items.slice(0, 250);
    }
    this.bumpRevision();

    this.queue.push({
      id,
      messageId: photo.messageId,
      buffer: photo.imageBuffer,
      mimeType: mime,
      courierHint: photo.courierHint,
    });

    void this.drainQueue();
    return placeholder;
  }

  public async simulateGroupPhotoArrival(
    courier: 'ZOOM' | 'MRW' | 'DOMESA' | 'TEALCA',
    groupName: string
  ): Promise<GuideItem | null> {
    const sampleFile =
      courier === 'ZOOM' || courier === 'TEALCA'
        ? 'guia_zoom_caracas_1796143530638.jpg'
        : 'guia_mrw_valencia_1796143530598.jpg';
    const fullPath = path.resolve(process.cwd(), 'src', 'assets', 'images', sampleFile);
    const buffer = await fs.readFile(fullPath);
    const msgId = `sim-${courier}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

    return this.enqueueIncomingPhoto({
      groupJid:
        courier === 'ZOOM'
          ? '120363000001@g.us'
          : courier === 'MRW'
          ? '120363000002@g.us'
          : courier === 'DOMESA'
          ? '120363000003@g.us'
          : '120363000004@g.us',
      groupName,
      courierHint: courier,
      messageId: msgId,
      imageBuffer: buffer,
      mimeType: 'image/jpeg',
    });
  }

  private async drainQueue(): Promise<void> {
    if (this.processing) return;
    this.processing = true;
    this.lastDrainActivityAt = Date.now();

    try {
      while (this.queue.length > 0) {
        this.lastDrainActivityAt = Date.now();
        const job = this.queue.shift();
        if (!job) break;

        const target = this.items.find((i) => i.id === job.id);
        if (!target) {
          this.markMessageCompleted(job.messageId);
          continue;
        }

        target.analysisState = 'analyzing';
        this.bumpRevision();

        try {
          await raceJobTimeout(
            this.processOneQueuedJob(job),
            75_000,
            'Tiempo agotado (75s) analizando foto del grupo.'
          );
          this.markMessageCompleted(job.messageId);
        } catch (err) {
          const current = this.items.find((i) => i.id === job.id);
          if (current) {
            const msg =
              err instanceof Error
                ? err.message
                : 'No se pudo leer la foto del grupo.';
            current.analysisState = 'error';
            current.analysisError = msg;
            current.status = 'red';
            current.issues = [msg];
            current.reviewAttempts = 2;
            current.needsManualReview = true;
            current.selectedForDispatch = false;
            this.bumpRevision();
            await this.persistPendingReview();
          }
          this.markMessageCompleted(job.messageId);
        } finally {
          this.lastDrainActivityAt = Date.now();
        }
      }
    } finally {
      this.processing = false;
    }
  }

  private async processOneQueuedJob(job: {
    id: string;
    messageId: string;
    buffer: Buffer;
    mimeType: string;
    courierHint: CourierType;
  }): Promise<void> {
    const [settings, sentHistory] = await Promise.all([
      this.storageAdapter.getSettings(),
      this.storageAdapter.listHistory({ status: 'sent' }).catch(() => []),
    ]);
    const alreadySentSet = new Set(
      sentHistory
        .map((r) => cleanTrackingNumber(r.trackingNumber || ''))
        .filter((t) => t.length >= 6)
    );

    // Compare only against active non-sent items (exclude old failed/pending-review items from causing false phone-duplicate warnings on fresh green guides)
    const evaluateCurrent = (item: GuideItem) =>
      evaluateGuideItem(item, {
        blacklist: settings.blacklistPhones,
        batchItems: this.items
          .filter((it) => it.dispatchStatus !== 'sent' && !it.needsManualReview)
          .map((it) => ({
            id: it.id,
            trackingNumber: it.trackingNumber,
            phoneNormalized: it.phoneNormalized || it.phoneRaw,
          })),
        alreadySentTrackingNumbers: alreadySentSet,
      });

    const base64 = job.buffer.toString('base64');
    let lastErr: Error | null = null;
    let finalEval: ReturnType<typeof evaluateGuideItem> | null = null;
    let attemptsDone = 0;

    for (const retryPass of [false, true]) {
      this.lastDrainActivityAt = Date.now();
      attemptsDone += 1;
      const current = this.items.find((i) => i.id === job.id);
      if (!current) break;

      try {
        const extracted = await analyzeShippingGuideImage(
          base64,
          job.mimeType,
          settings.blacklistPhones,
          { retryPass }
        );

        current.firstName = extracted.firstName;
        current.lastName = extracted.lastName;
        current.cedula = extracted.cedula;
        current.phoneRaw = extracted.phoneRaw;
        current.phoneNormalized = extracted.phoneNormalized;
        current.courier =
          extracted.courier !== 'OTRO' ? extracted.courier : job.courierHint;
        current.trackingNumber = extracted.trackingNumber;
        current.destination = extracted.destination;
        current.confidence = extracted.confidence;
        current.ocrDurationMs = extracted.durationMs;
        current.modelUsed = extracted.modelUsed;
        current.analysisState = 'done';
        current.analysisError = undefined;
        current.reviewAttempts = attemptsDone;

        const evalRes = evaluateCurrent(current);
        current.phoneNormalized = evalRes.phoneNormalized || current.phoneNormalized;
        current.trackingNumber = evalRes.trackingCleaned || current.trackingNumber;
        current.status = evalRes.status;
        current.issues = evalRes.issues;
        finalEval = evalRes;
        lastErr = null;

        if (evalRes.status === 'green' && evalRes.canDispatch) {
          break;
        }

        const isDefinitiveDuplicate = evalRes.issues.some((iss) => {
          const lower = iss.toLowerCase();
          return (
            lower.includes('ya fue enviada anteriormente') ||
            lower.includes('ya enviada anteriormente') ||
            lower.includes('guía duplicada')
          );
        });
        if (isDefinitiveDuplicate) {
          break;
        }
      } catch (err) {
        lastErr = err instanceof Error ? err : new Error(String(err));
        current.reviewAttempts = attemptsDone;
      }

      if (!retryPass) {
        await new Promise((r) => setTimeout(r, lastErr ? 2200 : 900));
      }
    }

    const current = this.items.find((i) => i.id === job.id);
    if (!current) return;

    if (finalEval && finalEval.status === 'green' && finalEval.canDispatch) {
      current.needsManualReview = false;
      current.selectedForDispatch = true;

      const autoSendEnabled = settings.autoSendOnGreen !== false;
      if (autoSendEnabled && this.autoDispatchHandler) {
        try {
          const dispatchRes = await this.autoDispatchHandler({ ...current });
          if (dispatchRes.enqueued) {
            current.dispatchStatus = 'queued';
            current.selectedForDispatch = false;
            console.log(
              `[GroupInbox 24/7] Guía ${current.courier} ${current.trackingNumber} en Verde -> auto-encolada para envío por WhatsApp.`
            );
          } else if (dispatchRes.error?.toLowerCase().includes('duplicada')) {
            this.items = this.items.filter((i) => i.id !== current.id);
            console.log(
              `[GroupInbox 24/7] Guía duplicada ${current.courier} ${current.trackingNumber} bloqueada (no se reenvía).`
            );
          } else {
            console.warn(
              `[GroupInbox 24/7] Guía ${current.trackingNumber} en Verde en espera de reconexión: ${dispatchRes.error || 'WhatsApp desconectado'}`
            );
          }
        } catch (err) {
          console.warn('[GroupInbox 24/7] Error en auto-despacho:', err);
        }
      }
    } else {
      if (lastErr && current.analysisState !== 'done') {
        current.analysisState = 'error';
        current.analysisError = lastErr.message;
        current.status = 'red';
        current.issues = [lastErr.message];
      }
      const isAlreadySentDuplicate = (current.issues || []).some((iss) => {
        const lower = iss.toLowerCase();
        return (
          lower.includes('ya fue enviada anteriormente') ||
          lower.includes('ya enviada anteriormente')
        );
      });
      if (isAlreadySentDuplicate) {
        this.items = this.items.filter((i) => i.id !== current.id);
        console.log(
          `[GroupInbox 24/7] Guía ${current.trackingNumber} ya fue enviada anteriormente -> descartada para evitar doble envío.`
        );
      } else {
        current.reviewAttempts = Math.max(2, attemptsDone);
        current.needsManualReview = true;
        current.selectedForDispatch = false;
        console.log(
          `[GroupInbox 24/7] Guía ${current.trackingNumber || current.fileName} quedó en ${current.status.toUpperCase()} tras ${current.reviewAttempts} revisiones -> guardada en Pendientes de Revisión Manual.`
        );
      }
    }

    this.bumpRevision();
    await this.persistPendingReview();
  }
}

export const groupInbox = new GroupInboxService();
