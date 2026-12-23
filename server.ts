import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type Request, type Response, type NextFunction } from 'express';
import { storage } from './server/storage.ts';
import { groupInbox } from './server/groupInbox.ts';
import { createGuiasRouter, noopOrderAdapter } from './server/guiasModule/index.ts';
import { StandaloneWhatsAppManager } from './server/whatsappStandalone.ts';

const PORT = Number(process.env.PORT || 3000);
const ADMIN_USER = (process.env.ADMIN_USER || 'admin').trim();
const ADMIN_PASSWORD = (process.env.ADMIN_PASSWORD || 'admin123').trim();
const DISABLE_AUTH = process.env.DISABLE_AUTH === 'true';
const SESSION_SECRET =
  process.env.SESSION_SECRET?.trim() ||
  crypto.createHash('sha256').update(`${ADMIN_USER}:${ADMIN_PASSWORD}:pulsoatc-guias-v1`).digest('hex');

const COOKIE_NAME = 'pulso_guias_session';

function signSessionToken(username: string): string {
  const payload = Buffer.from(
    JSON.stringify({ u: username, exp: Math.floor(Date.now() / 1000) + 7 * 24 * 3600 })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifySessionToken(token: string | undefined): { u: string } | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  if (sig.length !== expected.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      u?: string;
      exp?: number;
    };
    if (!parsed.u || !parsed.exp || parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return { u: parsed.u };
  } catch {
    return null;
  }
}

function extractToken(req: Request): string | undefined {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  const cookieHeader = req.headers.cookie || '';
  for (const part of cookieHeader.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === COOKIE_NAME) return decodeURIComponent(rest.join('='));
  }
  return undefined;
}

function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (DISABLE_AUTH) {
    next();
    return;
  }
  const session = verifySessionToken(extractToken(req));
  if (!session) {
    res.status(401).json({ error: 'Sesión requerida. Inicia sesión para continuar.' });
    return;
  }
  next();
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '25mb' }));
  app.use(express.urlencoded({ extended: true, limit: '25mb' }));

  await storage.init();
  groupInbox.setStorageAdapter(storage);
  await groupInbox.initFromStorage();

  const whatsapp = new StandaloneWhatsAppManager();
  whatsapp.setProcessedMessageChecker((msgId) => groupInbox.hasProcessedMessageId(msgId));

  const getConfiguredGroupJids = async (): Promise<string[]> => {
    const settings = await storage.getSettings();
    if (!settings.autoCaptureGroups) return [];
    return [
      settings.zoomGroupJid,
      settings.mrwGroupJid,
      settings.domesaGroupJid,
      settings.tealcaGroupJid,
    ]
      .map((j) => String(j || '').trim())
      .filter((j) => j.endsWith('@g.us'));
  };

  const runActiveGroupCatchup = async (reason: string) => {
    try {
      const flushed = await groupInbox.flushPendingGreenAutoDispatches();
      const targets = await getConfiguredGroupJids();
      if (targets.length === 0) {
        return { requested: false, groupsRequested: 0, flushed, detail: 'Sin grupos configurados.' };
      }
      const res = await whatsapp.syncGroupsBacklog(targets, reason);
      return { ...res, flushed };
    } catch (err) {
      console.warn('[PulsoATC Catch-Up] Error sincronizando grupos:', err);
      return { requested: false, groupsRequested: 0, flushed: 0, detail: 'Error en sincronización.' };
    }
  };

  // Auto-reconnect saved WhatsApp session on startup (restored from Supabase guiabot_kv or local fallback)
  if (await whatsapp.hasSavedSession()) {
    void whatsapp.connect();
  }

  // Graceful shutdown on Render rolling deploys: flush Supabase auth keys & close socket cleanly to prevent 440 session fights
  const handleGracefulShutdown = async (signal: string) => {
    console.log(`[PulsoATC] Recibido ${signal}; cerrando socket WhatsApp de forma segura...`);
    try {
      await whatsapp.shutdown();
    } catch {
      // ignore
    }
    process.exit(0);
  };
  process.once('SIGTERM', () => {
    void handleGracefulShutdown('SIGTERM');
  });
  process.once('SIGINT', () => {
    void handleGracefulShutdown('SIGINT');
  });

  // On every WhatsApp connection open: flush waiting green guides + actively scan all 4 groups for missed guides
  whatsapp.onConnected(() => {
    void groupInbox.flushPendingGreenAutoDispatches();
    setTimeout(() => {
      void runActiveGroupCatchup('auto-inicio');
    }, 4_000);
    setTimeout(() => {
      void runActiveGroupCatchup('force');
    }, 40_000);
  });

  // Every 10 minutes while connected: active catch-up sweep across all configured groups
  whatsapp.onPeriodicSweep(async () => {
    await runActiveGroupCatchup('barrido-activo-10m');
  });

  // 24/7 Group Photo Listener for ZOOM, MRW, DOMESA & TEALCA groups (including self-sent messages from same number)
  whatsapp.onGroupPhoto(
    async (groupJid) => {
      const targets = await getConfiguredGroupJids();
      return targets.includes(String(groupJid || '').trim());
    },
    async (photo) => {
      const settings = await storage.getSettings();
      const jid = String(photo.groupJid || '').trim();
      const courierHint =
        jid === String(settings.zoomGroupJid || '').trim()
          ? 'ZOOM'
          : jid === String(settings.mrwGroupJid || '').trim()
          ? 'MRW'
          : jid === String(settings.domesaGroupJid || '').trim()
          ? 'DOMESA'
          : jid === String(settings.tealcaGroupJid || '').trim()
          ? 'TEALCA'
          : 'OTRO';

      groupInbox.enqueueIncomingPhoto({
        messageId: photo.messageId,
        groupJid: jid,
        groupName: photo.groupName,
        courierHint,
        imageBuffer: photo.imageBuffer,
        mimeType: photo.mimeType,
        receivedAt: photo.receivedAt,
      });
    }
  );

  // Public health check for Render
  app.get('/api/health', async (_req, res) => {
    const waState = await whatsapp.getState();
    res.json({
      ok: true,
      service: 'PulsoATC Despacho de Guías (Standalone)',
      whatsappStatus: waState.status,
      whatsappLastError: waState.lastError,
      hasGeminiKey: Boolean(process.env.GEMINI_API_KEY?.trim()),
      storage: storage.getBackendName(),
      supabaseError: storage.getLastSupabaseError(),
    });
  });

  // Simple standalone Auth endpoints
  app.get('/api/auth/session', (req, res) => {
    if (DISABLE_AUTH) {
      res.json({ authenticated: true, username: ADMIN_USER });
      return;
    }
    const session = verifySessionToken(extractToken(req));
    res.json({ authenticated: Boolean(session), username: session?.u || null });
  });

  app.post('/api/auth/login', (req, res) => {
    const { username, password } = (req.body || {}) as { username?: string; password?: string };
    const uOk = String(username || '').trim().toLowerCase() === ADMIN_USER.toLowerCase();
    const pOk = String(password || '') === ADMIN_PASSWORD;
    if (!uOk || !pOk) {
      res.status(401).json({ error: 'Usuario o contraseña incorrectos.' });
      return;
    }
    const token = signSessionToken(ADMIN_USER);
    const isProd = process.env.NODE_ENV === 'production';
    res.setHeader(
      'Set-Cookie',
      `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${7 * 24 * 3600}${isProd ? '; Secure' : ''}`
    );
    res.json({ ok: true, token, username: ADMIN_USER });
  });

  app.post('/api/auth/logout', (_req, res) => {
    res.setHeader('Set-Cookie', `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
    res.json({ ok: true });
  });

  // Direct manual backlog sync endpoint
  app.post('/api/guias/group-inbox/sync-backlog', requireAuth, async (_req, res) => {
    const syncRes = await runActiveGroupCatchup('force');
    res.json({ ok: true, ...syncRes });
  });

  // Verify & Run button endpoint (also actively scans all 4 groups for any missed guides!)
  app.post('/api/modules/guias/verify-and-run', requireAuth, async (_req, res) => {
    const settings = await storage.getSettings();
    let waState = await whatsapp.getState();
    const actionsTaken: string[] = [];

    if (waState.status !== 'connected' && (await whatsapp.hasSavedSession())) {
      waState = await whatsapp.connect();
      actionsTaken.push('Se intentó reconectar la sesión guardada de WhatsApp desde Supabase.');
    }

    if (waState.status === 'connected') {
      const syncRes = await runActiveGroupCatchup('force');
      if (syncRes.flushed > 0) {
        actionsTaken.push(`Se reanudó el envío automático de ${syncRes.flushed} guía(s) verde(s) en espera.`);
      }
      if (syncRes.requested && syncRes.groupsRequested > 0) {
        actionsTaken.push(
          `Escaneo activo solicitado en ${syncRes.groupsRequested} grupo(s) para detectar y enviar guías pendientes.`
        );
      }
    }

    const hasGemini = Boolean(process.env.GEMINI_API_KEY?.trim());
    const configuredGroups = [
      settings.zoomGroupName || (settings.zoomGroupJid ? 'ZOOM' : ''),
      settings.mrwGroupName || (settings.mrwGroupJid ? 'MRW' : ''),
      settings.domesaGroupName || (settings.domesaGroupJid ? 'DOMESA' : ''),
      settings.tealcaGroupName || (settings.tealcaGroupJid ? 'TEALCA' : ''),
    ].filter(Boolean);
    const hasGroups = configuredGroups.length > 0;

    const checks = [
      {
        id: 'gemini',
        label: 'Motor Gemini Vision OCR',
        status: hasGemini ? 'ok' : 'error',
        detail: hasGemini
          ? 'GEMINI_API_KEY configurada correctamente.'
          : 'Falta GEMINI_API_KEY en las variables de entorno de Render.',
      },
      {
        id: 'whatsapp',
        label: 'Conexión WhatsApp (Baileys)',
        status: waState.status === 'connected' ? 'ok' : 'warn',
        detail:
          waState.status === 'connected'
            ? `Conectado como ${waState.connectedPhone || 'WhatsApp activo'}.`
            : 'WhatsApp desconectado. Ve a Configuración para escanear el código QR.',
      },
      {
        id: 'groups',
        label: 'Grupos monitoreados (ZOOM / MRW / DOMESA / TEALCA)',
        status: hasGroups ? 'ok' : 'warn',
        detail: hasGroups
          ? `Escuchando y sincronizando historial en: ${configuredGroups.join(' · ')}`
          : 'Sin grupos asignados aún (puedes configurarlos en Configuración o usar Despacho en Lote).',
      },
    ];

    const ready = checks.every((c) => c.status !== 'error');
    res.json({
      ok: true,
      moduleId: 'guias',
      ready,
      status: checks.some((c) => c.status === 'error')
        ? 'error'
        : checks.some((c) => c.status === 'warn')
        ? 'warn'
        : 'ok',
      summary: ready
        ? 'Sistema verificado: escaneando grupos de punta a punta para enviar guías pendientes.'
        : 'Falta configurar GEMINI_API_KEY en Render.',
      actionsTaken,
      checks,
      checkedAt: new Date().toISOString(),
    });
  });

  // Mount full Despacho de Guías router
  const guiasRouter = createGuiasRouter({
    authMiddleware: requireAuth,
    masterAdminMiddleware: requireAuth,
    storageAdapter: storage,
    whatsappAdapter: whatsapp,
    orderAdapter: noopOrderAdapter,
    groupInbox,
  });
  app.use('/api/guias', guiasRouter);

  // Serve compiled frontend in production
  const distDir = path.resolve(process.cwd(), 'dist');
  if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[PulsoATC Despacho de Guías] Servidor listo en puerto ${PORT}`);
  });
}

void startServer();
