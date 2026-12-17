import path from 'node:path';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  extractMessageContent,
  fetchLatestBaileysVersion,
  type WASocket,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import QRCode from 'qrcode';
import type { GuiasWhatsAppAdapter } from './guiasModule/adapters.ts';
import type { WhatsAppGroupSummary, WhatsAppState } from '../src/types/guiabot.ts';
import { storage } from './storage.ts';
import {
  clearSupabaseAuth,
  hasSavedSupabaseAuth,
  useSupabaseAuthState,
} from './supabaseAuthState.ts';

export interface IncomingGroupPhoto {
  messageId: string;
  groupJid: string;
  groupName: string;
  senderName: string;
  caption: string;
  imageBuffer: Buffer;
  mimeType: string;
}

type GroupPhotoCallback = (photo: IncomingGroupPhoto) => Promise<void> | void;
type GroupMatcher = (groupJid: string) => Promise<boolean> | boolean;

const DATA_DIR = process.env.DATA_DIR?.trim()
  ? path.resolve(process.env.DATA_DIR.trim())
  : path.resolve(process.cwd(), 'data');
const AUTH_DIR = path.join(DATA_DIR, 'wa-auth');

function toDigits(phone: string): string {
  const digits = String(phone || '').replace(/\D+/g, '');
  if (digits.startsWith('04') && digits.length === 11) {
    return `58${digits.slice(1)}`;
  }
  return digits;
}

export class StandaloneWhatsAppManager implements GuiasWhatsAppAdapter {
  private sock: WASocket | null = null;
  private logger = pino({ level: 'silent' });
  private status: WhatsAppState = {
    engine: 'baileys',
    status: 'disconnected',
    simulationMode: false,
    qrDataUrl: null,
    connectedPhone: null,
    connectedName: null,
    lastError: null,
    persistenceBackend: 'local-json',
    evolutionConfigured: false,
    updatedAt: new Date().toISOString(),
  };
  private connecting = false;
  private shuttingDown = false;
  private manualDisconnect = false;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private watchdogTimer: ReturnType<typeof setInterval> | null = null;
  private flushAuth: (() => Promise<void>) | null = null;
  private processedIds = new Set<string>();
  private groupMatcher: GroupMatcher | null = null;
  private groupPhotoCallback: GroupPhotoCallback | null = null;
  private connectedCallback: (() => void) | null = null;

  constructor() {
    // 45s watchdog: if the socket ever dropped without a pending timer while a saved session exists, auto-reconnect
    this.watchdogTimer = setInterval(() => {
      if (this.shuttingDown || this.manualDisconnect) return;
      if (this.status.status === 'connected' || this.connecting || this.reconnectTimer) return;
      void this.hasSavedSession().then((hasSession) => {
        if (
          hasSession &&
          !this.shuttingDown &&
          !this.manualDisconnect &&
          !this.connecting &&
          !this.reconnectTimer &&
          this.status.status !== 'connected'
        ) {
          console.log('[WhatsApp Watchdog] Sesión guardada detectada en desconexión; reconectando automáticamente...');
          void this.connect();
        }
      });
    }, 45_000);
    this.watchdogTimer.unref?.();
  }

  public onGroupPhoto(matcher: GroupMatcher, callback: GroupPhotoCallback): void {
    this.groupMatcher = matcher;
    this.groupPhotoCallback = callback;
  }

  public onConnected(callback: () => void): void {
    this.connectedCallback = callback;
  }

  public async hasSavedSession(): Promise<boolean> {
    return hasSavedSupabaseAuth(storage, AUTH_DIR);
  }

  public async getState(): Promise<WhatsAppState> {
    return {
      ...this.status,
      persistenceBackend: storage.getBackendName(),
    };
  }

  private scheduleReconnect(delayMs: number, reason: string): void {
    if (this.shuttingDown || this.manualDisconnect) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    console.log(`[WhatsApp] Reconexión automática en ${Math.round(delayMs / 1000)}s (${reason})...`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.shuttingDown && !this.manualDisconnect) {
        void this.connect();
      }
    }, delayMs);
  }

  public async shutdown(): Promise<void> {
    this.shuttingDown = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    try {
      await this.flushAuth?.();
    } catch {
      // ignore flush error during shutdown
    }
    try {
      this.sock?.end(undefined);
    } catch {
      // ignore socket close error
    }
    this.sock = null;
    this.connecting = false;
  }

  public async connect(): Promise<WhatsAppState> {
    if (this.shuttingDown) {
      return this.getState();
    }
    this.manualDisconnect = false;
    if (this.status.status === 'connected' && this.sock) {
      return this.getState();
    }
    if (this.connecting) {
      return this.getState();
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.connecting = true;
    this.status = {
      ...this.status,
      status: 'connecting',
      persistenceBackend: storage.getBackendName(),
      lastError: null,
      updatedAt: new Date().toISOString(),
    };

    try {
      await storage.init();
      const { state, saveCreds, flush } = await useSupabaseAuthState(storage, AUTH_DIR);
      this.flushAuth = flush;

      let version: [number, number, number] | undefined;
      try {
        const latest = await fetchLatestBaileysVersion();
        version = latest.version;
      } catch {
        // fallback to bundled version
      }

      const sock = makeWASocket({
        auth: state,
        version,
        logger: this.logger,
        browser: Browsers.ubuntu('PulsoATC-Guias'),
        syncFullHistory: false,
        markOnlineOnConnect: false,
        keepAliveIntervalMs: 25_000,
        connectTimeoutMs: 60_000,
        retryRequestDelayMs: 500,
      });

      this.sock = sock;
      sock.ev.on('creds.update', () => {
        void saveCreds();
      });

      sock.ev.on('connection.update', async (update) => {
        // Ignore stale events from a superseded socket instance
        if (this.sock !== sock) return;
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
          this.connecting = false;
          try {
            const qrDataUrl = await QRCode.toDataURL(qr, { width: 280, margin: 1 });
            this.status = {
              ...this.status,
              status: 'qr_ready',
              qrDataUrl,
              persistenceBackend: storage.getBackendName(),
              lastError: null,
              updatedAt: new Date().toISOString(),
            };
          } catch {
            this.status = {
              ...this.status,
              status: 'qr_ready',
              qrDataUrl: null,
              persistenceBackend: storage.getBackendName(),
              updatedAt: new Date().toISOString(),
            };
          }
        }

        if (connection === 'open') {
          this.connecting = false;
          this.reconnectAttempts = 0;
          const rawId = sock.user?.id || '';
          const phoneDigits = rawId.split(':')[0]?.split('@')[0] || '';
          this.status = {
            ...this.status,
            engine: 'baileys',
            status: 'connected',
            qrDataUrl: null,
            connectedPhone: phoneDigits ? `+${phoneDigits}` : null,
            connectedName: sock.user?.name || null,
            persistenceBackend: storage.getBackendName(),
            lastError: null,
            updatedAt: new Date().toISOString(),
          };
          console.log(
            `[WhatsApp] Conectado como ${this.status.connectedPhone || 'WhatsApp'} (persistencia: ${storage.getBackendName()})`
          );
          void saveCreds();
          try {
            this.connectedCallback?.();
          } catch {
            // ignore callback errors
          }
        } else if (connection === 'close') {
          this.connecting = false;
          this.sock = null;
          if (this.shuttingDown || this.manualDisconnect) {
            return;
          }

          const errCode = (lastDisconnect?.error as { output?: { statusCode?: number } })?.output
            ?.statusCode;
          const loggedOut = errCode === DisconnectReason.loggedOut;

          if (loggedOut) {
            await clearSupabaseAuth(storage, AUTH_DIR);
            this.reconnectAttempts = 0;
            this.status = {
              ...this.status,
              engine: 'baileys',
              status: 'disconnected',
              qrDataUrl: null,
              connectedPhone: null,
              connectedName: null,
              persistenceBackend: storage.getBackendName(),
              lastError: 'Sesión cerrada desde el teléfono (401). Escanea el QR nuevamente.',
              updatedAt: new Date().toISOString(),
            };
          } else {
            this.reconnectAttempts += 1;
            let delayMs: number;
            if (errCode === DisconnectReason.restartRequired) {
              // 515: normal post-QR handshake restart -> reconnect right away
              delayMs = 1_000;
            } else if (errCode === DisconnectReason.connectionReplaced) {
              // 440: brief overlap during Render rolling deploy -> wait cleanly so instances don't fight
              delayMs = 12_000;
            } else {
              // Bounded exponential backoff: 2s -> 4s -> 8s -> max 15s
              delayMs = Math.min(15_000, 2_000 * Math.pow(2, Math.min(3, this.reconnectAttempts - 1)));
            }

            this.status = {
              ...this.status,
              status: 'disconnected',
              qrDataUrl: null,
              persistenceBackend: storage.getBackendName(),
              lastError: `Reconexión automática en curso (código ${errCode || 'red'})...`,
              updatedAt: new Date().toISOString(),
            };
            this.scheduleReconnect(delayMs, `código ${errCode || 'red'}`);
          }
        }
      });

      // Helper to recursively unwrap ALL WhatsApp message wrappers (including deviceSentMessage for same-number linked devices & associatedChildMessage for multi-photo albums)
      const unwrapMessageContent = (rawContent: Record<string, unknown> | null | undefined) => {
        let cur = rawContent as Record<string, any> | null | undefined;
        let resolvedDestJid: string | undefined;
        for (let depth = 0; depth < 8 && cur; depth++) {
          if (cur.deviceSentMessage?.message) {
            if (typeof cur.deviceSentMessage.destinationJid === 'string') {
              resolvedDestJid = cur.deviceSentMessage.destinationJid;
            }
            cur = cur.deviceSentMessage.message;
            continue;
          }
          if (cur.associatedChildMessage?.message) {
            cur = cur.associatedChildMessage.message;
            continue;
          }
          if (cur.ephemeralMessage?.message) {
            cur = cur.ephemeralMessage.message;
            continue;
          }
          if (cur.viewOnceMessage?.message) {
            cur = cur.viewOnceMessage.message;
            continue;
          }
          if (cur.viewOnceMessageV2?.message) {
            cur = cur.viewOnceMessageV2.message;
            continue;
          }
          if (cur.viewOnceMessageV2Extension?.message) {
            cur = cur.viewOnceMessageV2Extension.message;
            continue;
          }
          if (cur.documentWithCaptionMessage?.message) {
            cur = cur.documentWithCaptionMessage.message;
            continue;
          }
          if (cur.editedMessage?.message) {
            cur = cur.editedMessage.message;
            continue;
          }
          if (cur.groupStatusMessage?.message) {
            cur = cur.groupStatusMessage.message;
            continue;
          }
          if (cur.groupStatusMessageV2?.message) {
            cur = cur.groupStatusMessageV2.message;
            continue;
          }
          const extracted = extractMessageContent(cur as any) as Record<string, any> | undefined;
          if (extracted && extracted !== cur) {
            cur = extracted;
            continue;
          }
          break;
        }
        return { content: cur, resolvedDestJid };
      };

      sock.ev.on('messages.upsert', async ({ messages, type }) => {
        if (this.sock !== sock) return;
        // Process both 'notify' (incoming) and 'append' (same-number messages from phone/WhatsApp Web/other linked devices)
        if (type !== 'notify' && type !== 'append') return;
        for (const msg of messages) {
          try {
            if (!this.groupPhotoCallback) continue;

            // Safely parse timestamp (handles both number and protobufjs Long objects)
            if (type === 'append' && msg.messageTimestamp) {
              const rawTs = msg.messageTimestamp as unknown;
              const tsSec =
                typeof rawTs === 'number'
                  ? rawTs
                  : typeof rawTs === 'object' && rawTs !== null && 'low' in rawTs
                  ? Number((rawTs as { low: number }).low)
                  : Number(rawTs);
              if (Number.isFinite(tsSec) && tsSec > 0) {
                const ageSec = Math.floor(Date.now() / 1000) - tsSec;
                // Only ignore ancient history replays (> 30 min old) on reconnect; never drop fresh messages
                if (ageSec > 30 * 60) continue;
              }
            }

            const { content, resolvedDestJid } = unwrapMessageContent(
              msg.message as Record<string, unknown> | undefined
            );
            const remoteJid =
              (msg.key.remoteJid?.endsWith('@g.us') ? msg.key.remoteJid : undefined) ||
              (resolvedDestJid?.endsWith('@g.us') ? resolvedDestJid : undefined) ||
              '';
            if (!remoteJid.endsWith('@g.us')) continue;

            const msgId = msg.key.id || `g_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
            if (this.processedIds.has(msgId)) continue;

            // Support standard imageMessage AND image files sent as documentMessage (HD / WhatsApp Web / Desktop)
            const imageMsg = content?.imageMessage;
            const docMsg =
              !imageMsg &&
              content?.documentMessage &&
              typeof content.documentMessage.mimetype === 'string' &&
              content.documentMessage.mimetype.toLowerCase().startsWith('image/')
                ? content.documentMessage
                : null;

            const mediaPayload = imageMsg || docMsg;
            if (!mediaPayload) continue;

            if (this.groupMatcher) {
              const ok = await this.groupMatcher(remoteJid);
              if (!ok) {
                console.log(
                  `[WhatsApp Grupo] Foto ignorada (grupo no configurado o autoCaptureGroups apagado): jid=${remoteJid} fromMe=${Boolean(msg.key.fromMe)} type=${type}`
                );
                continue;
              }
            }

            this.processedIds.add(msgId);
            if (this.processedIds.size > 600) {
              const oldest = this.processedIds.values().next().value;
              if (oldest) this.processedIds.delete(oldest);
            }

            // Pass normalized message with unwrapped content so downloadMediaMessage works reliably on deviceSentMessage & albums
            const normalizedMsg =
              content && content !== msg.message
                ? { ...msg, message: content }
                : msg;

            const downloaded = await downloadMediaMessage(
              normalizedMsg,
              'buffer',
              {},
              { logger: this.logger, reuploadRequest: sock.updateMediaMessage }
            );
            if (!Buffer.isBuffer(downloaded) || downloaded.length === 0) {
              console.warn(`[WhatsApp Grupo] No se pudo descargar imagen msgId=${msgId} jid=${remoteJid}`);
              continue;
            }

            let groupName = remoteJid;
            try {
              const meta = await sock.groupMetadata(remoteJid);
              if (meta?.subject) groupName = meta.subject;
            } catch {
              // fallback
            }

            console.log(
              `[WhatsApp Grupo] Foto capturada: grupo="${groupName}" (${remoteJid}) fromMe=${Boolean(msg.key.fromMe)} type=${type} bytes=${downloaded.length}`
            );

            await this.groupPhotoCallback({
              messageId: msgId,
              groupJid: remoteJid,
              groupName,
              senderName: (msg.pushName || (msg.key.fromMe ? 'Mismo número (Equipo)' : 'Equipo')).trim(),
              caption: (mediaPayload.caption || '').trim(),
              imageBuffer: downloaded,
              mimeType: mediaPayload.mimetype || 'image/jpeg',
            });
          } catch (err) {
            console.warn('[WhatsApp] Error procesando foto de grupo:', err);
          }
        }
      });
    } catch (err) {
      this.connecting = false;
      this.status = {
        ...this.status,
        status: 'error',
        lastError: err instanceof Error ? err.message : 'Error conectando WhatsApp.',
      };
    }

    return this.getState();
  }

  public async disconnect(logout = false): Promise<WhatsAppState> {
    this.manualDisconnect = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    try {
      if (!logout) {
        await this.flushAuth?.();
      }
      if (logout && this.sock) {
        await this.sock.logout();
      } else {
        this.sock?.end(undefined);
      }
    } catch {
      // ignore
    }
    if (logout) {
      await clearSupabaseAuth(storage, AUTH_DIR);
    }
    this.sock = null;
    this.connecting = false;
    this.reconnectAttempts = 0;
    this.status = {
      ...this.status,
      engine: 'baileys',
      status: 'disconnected',
      qrDataUrl: null,
      connectedPhone: null,
      connectedName: null,
      persistenceBackend: storage.getBackendName(),
      lastError: null,
      updatedAt: new Date().toISOString(),
    };
    return this.getState();
  }

  public async checkNumberExists(
    phoneE164: string
  ): Promise<{ exists: boolean; jid?: string; simulated?: boolean; error?: string }> {
    if (!this.sock || this.status.status !== 'connected') {
      return { exists: false, error: 'WhatsApp no está conectado.' };
    }
    const digits = toDigits(phoneE164);
    if (!digits || digits.length < 10) {
      return { exists: false, error: 'Número telefónico inválido.' };
    }
    try {
      const results = await this.sock.onWhatsApp(`${digits}@s.whatsapp.net`);
      const match = Array.isArray(results) ? results[0] : null;
      return {
        exists: Boolean(match?.exists),
        jid: match?.jid || `${digits}@s.whatsapp.net`,
      };
    } catch (err) {
      return {
        exists: false,
        error: err instanceof Error ? err.message : 'Error verificando número en WhatsApp.',
      };
    }
  }

  public async sendGuideImage(params: {
    phoneE164: string;
    caption: string;
    imageBuffer?: Buffer;
    mimeType?: string;
  }): Promise<{ ok: boolean; simulated?: boolean; error?: string }> {
    if (!this.sock || this.status.status !== 'connected') {
      return { ok: false, error: 'WhatsApp no está conectado.' };
    }
    const digits = toDigits(params.phoneE164);
    if (!digits || digits.length < 10) {
      return { ok: false, error: 'Número de destino inválido.' };
    }
    const jid = `${digits}@s.whatsapp.net`;
    try {
      if (params.imageBuffer && params.imageBuffer.length > 0) {
        await this.sock.sendMessage(jid, {
          image: params.imageBuffer,
          caption: params.caption,
          mimetype: params.mimeType || 'image/jpeg',
        });
      } else {
        await this.sock.sendMessage(jid, { text: params.caption });
      }
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Error enviando mensaje por WhatsApp.',
      };
    }
  }

  public async listGroups(): Promise<{
    ok: boolean;
    groups: WhatsAppGroupSummary[];
    error?: string;
  }> {
    if (!this.sock || this.status.status !== 'connected') {
      return { ok: false, groups: [], error: 'Conecta WhatsApp primero para ver tus grupos.' };
    }
    try {
      const raw = await this.sock.groupFetchAllParticipating();
      const groups: WhatsAppGroupSummary[] = Object.values(raw || {})
        .map((g) => ({
          jid: g.id,
          name: g.subject || g.id,
          participantCount: Array.isArray(g.participants) ? g.participants.length : 0,
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
      return { ok: true, groups };
    } catch (err) {
      return {
        ok: false,
        groups: [],
        error: err instanceof Error ? err.message : 'Error listando grupos de WhatsApp.',
      };
    }
  }
}
