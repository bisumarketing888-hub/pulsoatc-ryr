import { Router, type RequestHandler } from 'express';
import multer from 'multer';
import net from 'node:net';
import { z } from 'zod';
import { analyzeShippingGuideImage } from '../geminiVision.ts';
import { DispatchQueueService, type DispatchBatchEntry } from '../dispatchQueue.ts';
import { groupInbox as defaultGroupInbox } from '../groupInbox.ts';
import {
  isPermanentNoWhatsAppError,
  normalizeVenezuelanPhone,
} from '../../src/lib/guideValidation.ts';
import {
  noopOrderAdapter,
  type GuiasOrderAdapter,
  type GuiasStorageAdapter,
  type GuiasWhatsAppAdapter,
} from './adapters.ts';
import type { OrderMatchResult } from '../../src/types/guiabot.ts';

export interface GuiasRouterOptions {
  /** Host CRM authentication middleware (e.g., PulsoATC's requireModulePermission('guias')). */
  authMiddleware: RequestHandler;
  /** Optional Master Admin guard for sensitive settings / WhatsApp connection controls. */
  masterAdminMiddleware?: RequestHandler;
  /** Storage adapter for settings and dispatch history. */
  storageAdapter: GuiasStorageAdapter;
  /** WhatsApp adapter wrapping PulsoATC's single Baileys socket. */
  whatsappAdapter: GuiasWhatsAppAdapter;
  /** Optional CRM Web Orders adapter for phone matching & auto-status update. */
  orderAdapter?: GuiasOrderAdapter;
  /** Optional custom GroupInbox instance. */
  groupInbox?: typeof defaultGroupInbox;
}

function validateEvolutionApiUrl(rawUrl: string): { valid: boolean; error?: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed) return { valid: true };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, error: 'La URL de Evolution API no tiene formato válido.' };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { valid: false, error: 'Evolution API debe usar HTTP o HTTPS.' };
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal' ||
    host === '::1'
  ) {
    return { valid: false, error: 'La URL de Evolution API no puede apuntar a direcciones locales.' };
  }
  if (net.isIP(host) === 4) {
    const [a, b] = host.split('.').map(Number);
    if (
      a === 10 ||
      a === 127 ||
      a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    ) {
      return { valid: false, error: 'La URL de Evolution API apunta a una IP privada bloqueada.' };
    }
  }
  return { valid: true };
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 12 * 1024 * 1024,
    files: 100,
  },
  fileFilter: (_req, file, cb) => {
    if (file.mimetype.startsWith('image/')) {
      cb(null, true);
    } else {
      cb(new Error('Solo se permiten imágenes JPG, PNG o WebP.'));
    }
  },
});

const settingsPatchSchema = z.object({
  storeName: z.string().min(1).max(120).optional(),
  blacklistPhones: z.array(z.string().max(40)).max(50).optional(),
  messageTemplate: z.string().min(5).max(1200).optional(),
  minDelaySec: z.number().min(3).max(30).optional(),
  maxDelaySec: z.number().min(3).max(45).optional(),
  whatsappEngine: z.enum(['baileys', 'evolution']).optional(),
  evolutionApiUrl: z.string().max(300).optional(),
  evolutionInstance: z.string().max(120).optional(),
  simulationMode: z.boolean().optional(),
  autoSendOnGreen: z.boolean().optional(),
  autoCaptureGroups: z.boolean().optional(),
  zoomGroupJid: z.string().max(120).optional(),
  zoomGroupName: z.string().max(160).optional(),
  mrwGroupJid: z.string().max(120).optional(),
  mrwGroupName: z.string().max(160).optional(),
  domesaGroupJid: z.string().max(120).optional(),
  domesaGroupName: z.string().max(160).optional(),
  tealcaGroupJid: z.string().max(120).optional(),
  tealcaGroupName: z.string().max(160).optional(),
});

const dispatchEntrySchema = z.object({
  id: z.string().min(1).max(120),
  firstName: z.string().min(1).max(120),
  lastName: z.string().max(120).default(''),
  cedula: z.string().max(32).optional(),
  phoneNormalized: z.string().min(10).max(24),
  courier: z.enum(['ZOOM', 'MRW', 'DOMESA', 'TEALCA', 'OTRO']),
  trackingNumber: z.string().min(6).max(32),
  destination: z.string().max(180).default(''),
  imageUrl: z.string().max(15_000_000).optional(),
  mimeType: z.string().max(64).optional(),
  matchedOrderId: z.string().max(120).optional(),
  matchedOrderCode: z.string().max(64).optional(),
});

const dispatchStartSchema = z.object({
  entries: z.array(dispatchEntrySchema).min(1).max(100),
});

const orderMatchBatchSchema = z.object({
  phones: z.array(z.string().max(40)).max(120).optional().default([]),
  items: z
    .array(
      z.object({
        key: z.string().min(1).max(120),
        phone: z.string().max(40).optional(),
        customerName: z.string().max(160).optional(),
        cedula: z.string().max(32).optional(),
      })
    )
    .max(120)
    .optional(),
});

/**
 * Portable Express Router for the Despacho de Guías module.
 * Mount in PulsoATC under `/api/guias`:
 *
 *   app.use('/api/guias', createGuiasRouter({
 *     authMiddleware: requireAdminAuth,
 *     storageAdapter: guiasStorage,
 *     whatsappAdapter: pulsoWhatsAppAdapter,
 *     orderAdapter: pulsoOrderAdapter,
 *   }));
 */
export function createGuiasRouter(options: GuiasRouterOptions): Router {
  const {
    authMiddleware,
    masterAdminMiddleware = authMiddleware,
    storageAdapter,
    whatsappAdapter,
    orderAdapter = noopOrderAdapter,
    groupInbox = defaultGroupInbox,
  } = options;

  groupInbox.setStorageAdapter(storageAdapter);

  const dispatchQueue = new DispatchQueueService({
    storage: storageAdapter,
    whatsappManager: whatsappAdapter,
    orderAdapter,
    onItemDispatched: (entry, record) => {
      groupInbox.markDispatched(
        entry.id,
        record.status,
        record.errorMessage
      );
    },
  });

  // Connect 24/7 autonomous server auto-dispatch from WhatsApp groups (ZOOM/MRW)
  groupInbox.setAutoDispatchHandler(async (guide) => {
    let matchedOrderId = guide.matchedOrderId;
    let matchedOrderCode = guide.matchedOrderCode;
    if (!matchedOrderId && orderAdapter.mode !== 'none') {
      try {
        const fullName = `${guide.firstName || ''} ${guide.lastName || ''}`.trim();
        const match = orderAdapter.matchOrder
          ? await orderAdapter.matchOrder({
              phoneNormalized: guide.phoneNormalized,
              customerName: fullName,
              cedula: guide.cedula,
            })
          : guide.phoneNormalized
          ? await orderAdapter.matchPhone(guide.phoneNormalized)
          : { matched: false, candidate: null, candidatesCount: 0, matchConfidence: 'none' as const };
        if (match.matched && match.candidate) {
          matchedOrderId = match.candidate.orderId;
          matchedOrderCode = match.candidate.orderNumber;
        }
      } catch {
        // Non-blocking: still deliver guide by WhatsApp
      }
    }
    const res = await dispatchQueue.enqueueOne({
      id: guide.id,
      firstName: guide.firstName,
      lastName: guide.lastName,
      cedula: guide.cedula,
      phoneNormalized: guide.phoneNormalized,
      courier: guide.courier,
      trackingNumber: guide.trackingNumber,
      destination: guide.destination,
      imageUrl: guide.imageUrl,
      mimeType: guide.mimeType,
      matchedOrderId,
      matchedOrderCode,
    });
    return { enqueued: res.enqueued, error: res.error };
  });

  void groupInbox.initFromStorage();

  const router = Router();
  router.use(authMiddleware);

  // Module health summary (used inside SettingsPanel)
  router.get('/health', async (_req, res) => {
    try {
      const waState = await whatsappAdapter.getState();
      const mem = process.memoryUsage();
      res.json({
        ok: true,
        service: 'PulsoATC · Despacho de Guías (GuíaBot)',
        uptimeSec: Math.round(process.uptime()),
        memoryMb: Math.round(mem.rss / (1024 * 1024)),
        dbBackend: storageAdapter.getBackendName?.() || 'local-json',
        whatsappStatus: waState.status,
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Error consultando salud del módulo.',
      });
    }
  });

  // Settings
  router.get('/settings', async (_req, res) => {
    const settings = await storageAdapter.getSettings();
    res.json(settings);
  });

  router.put('/settings', masterAdminMiddleware, async (req, res) => {
    const parsed = settingsPatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Configuración inválida.',
        details: parsed.error.flatten(),
      });
      return;
    }
    if (parsed.data.evolutionApiUrl) {
      const urlCheck = validateEvolutionApiUrl(parsed.data.evolutionApiUrl);
      if (!urlCheck.valid) {
        res.status(400).json({ error: urlCheck.error });
        return;
      }
    }
    const updated = await storageAdapter.saveSettings(parsed.data);
    res.json(updated);
  });

  // WhatsApp Status & Verification (delegated to host single Baileys session)
  router.get('/whatsapp/status', async (_req, res) => {
    const state = await whatsappAdapter.getState();
    res.json(state);
  });

  router.post('/whatsapp/connect', masterAdminMiddleware, async (_req, res) => {
    if (!whatsappAdapter.connect) {
      const state = await whatsappAdapter.getState();
      res.json(state);
      return;
    }
    const state = await whatsappAdapter.connect();
    res.json(state);
  });

  router.post('/whatsapp/disconnect', masterAdminMiddleware, async (req, res) => {
    if (!whatsappAdapter.disconnect) {
      const state = await whatsappAdapter.getState();
      res.json(state);
      return;
    }
    const logout = Boolean(req.body?.logout);
    const state = await whatsappAdapter.disconnect(logout);
    res.json(state);
  });

  router.post('/whatsapp/check-number', async (req, res) => {
    const raw = typeof req.body?.phone === 'string' ? req.body.phone : '';
    const norm = normalizeVenezuelanPhone(raw);
    if (!norm.valid) {
      res.status(400).json({
        exists: false,
        phoneNormalized: norm.normalized,
        error: norm.error,
      });
      return;
    }
    const check = await whatsappAdapter.checkNumberExists(norm.normalized);
    res.json({
      ...check,
      phoneNormalized: norm.normalized,
      operator: norm.operator,
    });
  });

  router.get('/whatsapp/groups', async (_req, res) => {
    if (!whatsappAdapter.listGroups) {
      res.json({ ok: true, groups: [] });
      return;
    }
    const result = await whatsappAdapter.listGroups();
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    res.json(result);
  });

  // Group Inbox Auto-Capture (Zoom & MRW WhatsApp Groups) — supports lightweight ?sinceRevision=N
  router.get('/group-inbox', (req, res) => {
    const sinceRev = Number(req.query.sinceRevision || 0);
    const rev = groupInbox.getRevision();
    if (sinceRev > 0 && sinceRev === rev) {
      res.json({
        unchanged: true,
        revision: rev,
        pendingReviewCount: groupInbox.getPendingReviewCount(),
      });
      return;
    }
    res.json({
      unchanged: false,
      revision: rev,
      pendingReviewCount: groupInbox.getPendingReviewCount(),
      items: groupInbox.listItems(),
    });
  });

  router.delete('/group-inbox/:id', (req, res) => {
    groupInbox.removeItem(req.params.id);
    res.json({ ok: true, revision: groupInbox.getRevision() });
  });

  router.delete('/group-inbox', (_req, res) => {
    groupInbox.clearAll(true);
    res.json({ ok: true, revision: groupInbox.getRevision() });
  });

  // Persistent Manual Review Queue (Yellow/Red guides after 2 automatic passes)
  router.get('/pending-review', (req, res) => {
    const sinceRev = Number(req.query.sinceRevision || 0);
    const rev = groupInbox.getRevision();
    if (sinceRev > 0 && sinceRev === rev) {
      res.json({
        unchanged: true,
        revision: rev,
        count: groupInbox.getPendingReviewCount(),
      });
      return;
    }
    const items = groupInbox.listPendingReviewItems();
    res.json({
      unchanged: false,
      revision: rev,
      count: items.length,
      items,
    });
  });

  router.patch('/pending-review/:id', (req, res) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const updated = groupInbox.updateItem(req.params.id, {
      firstName: typeof body.firstName === 'string' ? body.firstName : undefined,
      lastName: typeof body.lastName === 'string' ? body.lastName : undefined,
      phoneRaw: typeof body.phoneRaw === 'string' ? body.phoneRaw : undefined,
      phoneNormalized:
        typeof body.phoneNormalized === 'string' ? body.phoneNormalized : undefined,
      courier:
        body.courier === 'ZOOM' ||
        body.courier === 'MRW' ||
        body.courier === 'DOMESA' ||
        body.courier === 'TEALCA' ||
        body.courier === 'OTRO'
          ? body.courier
          : undefined,
      trackingNumber:
        typeof body.trackingNumber === 'string' ? body.trackingNumber : undefined,
      destination:
        typeof body.destination === 'string' ? body.destination : undefined,
      manuallyVerified:
        typeof body.manuallyVerified === 'boolean' ? body.manuallyVerified : undefined,
      selectedForDispatch:
        typeof body.selectedForDispatch === 'boolean'
          ? body.selectedForDispatch
          : undefined,
    });
    if (!updated) {
      res.status(404).json({ error: 'Guía pendiente no encontrada.' });
      return;
    }
    res.json({ ok: true, item: updated, revision: groupInbox.getRevision() });
  });

  router.delete('/pending-review/:id', (req, res) => {
    groupInbox.removeItem(req.params.id);
    res.json({ ok: true, revision: groupInbox.getRevision() });
  });

  router.delete('/pending-review', (_req, res) => {
    groupInbox.clearPendingReview();
    res.json({ ok: true, revision: groupInbox.getRevision() });
  });

  router.post('/group-inbox/simulate', masterAdminMiddleware, async (req, res) => {
    const rawCourier = String(req.body?.courier || 'ZOOM').toUpperCase();
    const courier: 'ZOOM' | 'MRW' | 'DOMESA' | 'TEALCA' =
      rawCourier === 'MRW'
        ? 'MRW'
        : rawCourier === 'DOMESA'
        ? 'DOMESA'
        : rawCourier === 'TEALCA'
        ? 'TEALCA'
        : 'ZOOM';
    const settings = await storageAdapter.getSettings();
    const groupName =
      courier === 'ZOOM'
        ? settings.zoomGroupName || 'GUIAS ZOOM'
        : courier === 'MRW'
        ? settings.mrwGroupName || 'GUIAS MRW'
        : courier === 'DOMESA'
        ? settings.domesaGroupName || 'GUIAS DOMESA'
        : settings.tealcaGroupName || 'GUIAS TEALCA';
    try {
      const item = await groupInbox.simulateGroupPhotoArrival(courier, groupName);
      res.json({ ok: true, item });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : 'No se pudo simular la llegada de guía en el grupo.',
      });
    }
  });

  // CRM Web Orders Matching Bridge (supports phone, cédula & full name multi-signal matching)
  router.post('/orders/match-batch', async (req, res) => {
    const parsed = orderMatchBatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Lista de teléfonos inválida.' });
      return;
    }

    const matches: Record<string, OrderMatchResult> = {};
    const items = parsed.data.items && parsed.data.items.length > 0 ? parsed.data.items : null;
    const uniquePhones = Array.from(
      new Set((parsed.data.phones || []).map((p) => p.trim()).filter(Boolean))
    );

    if (orderAdapter.mode === 'none') {
      const keys = items ? items.map((it) => it.key) : uniquePhones;
      for (const k of keys) {
        matches[k] = {
          matched: false,
          candidate: null,
          candidatesCount: 0,
          matchConfidence: 'none',
        };
      }
      res.json({ adapterMode: 'none', matches });
      return;
    }

    if (items) {
      await Promise.all(
        items.map(async (item) => {
          try {
            matches[item.key] = orderAdapter.matchOrder
              ? await orderAdapter.matchOrder({
                  phoneNormalized: item.phone?.trim() || undefined,
                  customerName: item.customerName?.trim() || undefined,
                  cedula: item.cedula?.trim() || undefined,
                })
              : item.phone?.trim()
              ? await orderAdapter.matchPhone(item.phone.trim())
              : {
                  matched: false,
                  candidate: null,
                  candidatesCount: 0,
                  matchConfidence: 'none',
                };
          } catch (err) {
            matches[item.key] = {
              matched: false,
              candidate: null,
              candidatesCount: 0,
              matchConfidence: 'none',
              reason:
                err instanceof Error ? err.message : 'Error consultando pedidos web',
            };
          }
        })
      );
      res.json({ adapterMode: orderAdapter.mode, matches });
      return;
    }

    await Promise.all(
      uniquePhones.map(async (phone) => {
        try {
          matches[phone] = await orderAdapter.matchPhone(phone);
        } catch (err) {
          matches[phone] = {
            matched: false,
            candidate: null,
            candidatesCount: 0,
            matchConfidence: 'none',
            reason:
              err instanceof Error ? err.message : 'Error consultando pedidos web',
          };
        }
      })
    );

    res.json({ adapterMode: orderAdapter.mode, matches });
  });

  // OCR: Gemini Vision Single-Guide & Batch Extraction
  router.post('/guides/analyze-batch', upload.array('files', 100), async (req, res) => {
    const files = (req.files as Express.Multer.File[]) || [];
    if (files.length === 0) {
      res.status(400).json({ error: 'Debes subir al menos una foto de guía.' });
      return;
    }

    const settings = await storageAdapter.getSettings();
    const results: Array<{
      index: number;
      fileName: string;
      ok: boolean;
      data?: Awaited<ReturnType<typeof analyzeShippingGuideImage>>;
      error?: string;
    }> = new Array(files.length);

    let cursor = 0;
    const concurrency = Math.min(3, files.length);
    const workers = Array.from({ length: concurrency }, async () => {
      while (cursor < files.length) {
        const currentIdx = cursor++;
        const file = files[currentIdx];
        try {
          const extracted = await analyzeShippingGuideImage(
            file.buffer.toString('base64'),
            file.mimetype,
            settings.blacklistPhones
          );
          results[currentIdx] = {
            index: currentIdx,
            fileName: file.originalname,
            ok: true,
            data: extracted,
          };
        } catch (err) {
          results[currentIdx] = {
            index: currentIdx,
            fileName: file.originalname,
            ok: false,
            error:
              err instanceof Error
                ? err.message
                : 'No se pudo analizar esta imagen.',
          };
        }
      }
    });

    await Promise.all(workers);
    res.json({ results });
  });

  router.post('/guides/analyze-one', async (req, res) => {
    const imageUrl = typeof req.body?.imageUrl === 'string' ? req.body.imageUrl : '';
    const mimeType =
      typeof req.body?.mimeType === 'string' ? req.body.mimeType : 'image/jpeg';
    const retryPass = Boolean(req.body?.retryPass);

    if (!imageUrl.startsWith('data:')) {
      res.status(400).json({ error: 'Imagen inválida para re-análisis.' });
      return;
    }
    const match = imageUrl.match(/^data:([^;]+);base64,(.+)$/);
    if (!match) {
      res.status(400).json({ error: 'Formato Base64 inválido.' });
      return;
    }

    try {
      const settings = await storageAdapter.getSettings();
      const extracted = await analyzeShippingGuideImage(
        match[2],
        match[1] || mimeType,
        settings.blacklistPhones,
        { retryPass }
      );
      res.json({ ok: true, data: extracted });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : 'Error re-analizando guía con Gemini Vision.',
      });
    }
  });

  // Anti-Ban Dispatch Queue
  router.post('/dispatch/start', async (req, res) => {
    const parsed = dispatchStartSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Los datos del lote a despachar están incompletos.',
        details: parsed.error.flatten(),
      });
      return;
    }
    const entries: DispatchBatchEntry[] = parsed.data.entries.map((e) => ({
      id: e.id,
      firstName: e.firstName,
      lastName: e.lastName,
      cedula: e.cedula,
      phoneNormalized: e.phoneNormalized,
      courier: e.courier,
      trackingNumber: e.trackingNumber,
      destination: e.destination,
      imageUrl: e.imageUrl,
      mimeType: e.mimeType,
      matchedOrderId: e.matchedOrderId,
      matchedOrderCode: e.matchedOrderCode,
    }));
    const result = await dispatchQueue.startBatch(entries);
    if (!result.started) {
      res.status(409).json(result);
      return;
    }
    res.json(result);
  });

  router.post('/dispatch/enqueue-one', async (req, res) => {
    const parsed = dispatchEntrySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Datos incompletos para encolar guía.',
        details: parsed.error.flatten(),
      });
      return;
    }
    const e = parsed.data;
    const result = await dispatchQueue.enqueueOne({
      id: e.id,
      firstName: e.firstName,
      lastName: e.lastName,
      cedula: e.cedula,
      phoneNormalized: e.phoneNormalized,
      courier: e.courier,
      trackingNumber: e.trackingNumber,
      destination: e.destination,
      imageUrl: e.imageUrl,
      mimeType: e.mimeType,
      matchedOrderId: e.matchedOrderId,
      matchedOrderCode: e.matchedOrderCode,
    });
    if (!result.enqueued) {
      res.status(409).json(result);
      return;
    }
    res.json(result);
  });

  router.get('/dispatch/status', (_req, res) => {
    res.json(dispatchQueue.getProgress());
  });

  router.post('/dispatch/cancel', (_req, res) => {
    res.json(dispatchQueue.cancel());
  });

  router.post('/dispatch/reset', (_req, res) => {
    res.json(dispatchQueue.reset());
  });

  // Dispatch History & Retry
  router.get('/history', async (req, res) => {
    const dateKey =
      typeof req.query.date === 'string' && req.query.date.trim()
        ? req.query.date.trim()
        : undefined;
    const courier =
      typeof req.query.courier === 'string' ? req.query.courier : undefined;
    const status =
      typeof req.query.status === 'string' ? req.query.status : undefined;

    const records = await storageAdapter.listHistory({ dateKey, courier, status });
    res.json({ records });
  });

  router.post('/history/:id/retry', async (req, res) => {
    const updated = await dispatchQueue.retryHistoryRecord(req.params.id);
    if (!updated) {
      res.status(404).json({ error: 'Registro no encontrado en historial.' });
      return;
    }
    res.json({ record: updated });
  });

  router.post('/history/retry-failed', async (req, res) => {
    const dateKey =
      typeof req.body?.dateKey === 'string' && req.body.dateKey.trim()
        ? req.body.dateKey.trim()
        : undefined;
    const failed = await storageAdapter.listHistory({ dateKey, status: 'failed' });
    if (failed.length === 0) {
      res.json({ retried: 0, skippedNoWhatsApp: 0, records: [] });
      return;
    }

    // Skip numbers verified as having NO active WhatsApp account (retrying them loops forever)
    const retryable = failed.filter(
      (rec) => rec.waVerified !== false && !isPermanentNoWhatsAppError(rec.errorMessage)
    );
    const skippedNoWhatsApp = failed.length - retryable.length;

    const updated = [];
    for (const rec of retryable.slice(0, 30)) {
      const r = await dispatchQueue.retryHistoryRecord(rec.id);
      if (r) updated.push(r);
    }
    res.json({ retried: updated.length, skippedNoWhatsApp, records: updated });
  });

  router.delete('/history/:id', async (req, res) => {
    await storageAdapter.deleteHistoryRecord(req.params.id);
    res.json({ ok: true });
  });

  return router;
}
