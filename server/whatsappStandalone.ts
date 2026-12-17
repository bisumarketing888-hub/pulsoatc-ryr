import fs from 'node:fs';
import path from 'node:path';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
  type WASocket,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import QRCode from 'qrcode';
import type { GuiasWhatsAppAdapter } from './guiasModule/adapters.ts';
import type { WhatsAppGroupSummary, WhatsAppState } from '../src/types/guiabot.ts';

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
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private processedIds = new Set<string>();
  private groupMatcher: GroupMatcher | null = null;
  private groupPhotoCallback: GroupPhotoCallback | null = null;
  private connectedCallback: (() => void) | null = null;

  public onGroupPhoto(matcher: GroupMatcher, callback: GroupPhotoCallback): void {
    this.groupMatcher = matcher;
    this.groupPhotoCallback = callback;
  }

  public onConnected(callback: () => void): void {
    this.connectedCallback = callback;
  }

  public hasSavedSession(): boolean {
    try {
      return fs.existsSync(path.join(AUTH_DIR, 'creds.json'));
    } catch {
      return false;
    }
  }

  public async getState(): Promise<WhatsAppState> {
    return { ...this.status };
  }

  public async connect(): Promise<WhatsAppState> {
    if (this.status.status === 'connected' && this.sock) {
      return this.getState();
    }
    if (this.connecting) {
      return this.getState();
    }
    this.connecting = true;
    this.status = {
      ...this.status,
      status: 'connecting',
      lastError: null,
    };

    try {
      fs.mkdirSync(AUTH_DIR, { recursive: true });
      const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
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
      });

      this.sock = sock;
      sock.ev.on('creds.update', saveCreds);

      sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
          try {
            const qrDataUrl = await QRCode.toDataURL(qr, { width: 280, margin: 1 });
            this.status = {
              ...this.status,
              status: 'qr_ready',
              qrDataUrl,
              lastError: null,
              updatedAt: new Date().toISOString(),
            };
          } catch {
            this.status = {
              ...this.status,
              status: 'qr_ready',
              qrDataUrl: null,
              updatedAt: new Date().toISOString(),
            };
          }
        }

        if (connection === 'open') {
          this.connecting = false;
          const rawId = sock.user?.id || '';
          const phoneDigits = rawId.split(':')[0]?.split('@')[0] || '';
          this.status = {
            ...this.status,
            engine: 'baileys',
            status: 'connected',
            qrDataUrl: null,
            connectedPhone: phoneDigits ? `+${phoneDigits}` : null,
            connectedName: sock.user?.name || null,
            lastError: null,
            updatedAt: new Date().toISOString(),
          };
          console.log(`[WhatsApp] Conectado como ${this.status.connectedPhone || 'WhatsApp'}`);
          try {
            this.connectedCallback?.();
          } catch {
            // ignore callback errors
          }
        } else if (connection === 'close') {
          this.connecting = false;
          this.sock = null;
          const errCode = (lastDisconnect?.error as { output?: { statusCode?: number } })?.output
            ?.statusCode;
          const loggedOut = errCode === DisconnectReason.loggedOut;

          if (loggedOut) {
            try {
              fs.rmSync(AUTH_DIR, { recursive: true, force: true });
            } catch {
              // ignore cleanup error
            }
            this.status = {
              ...this.status,
              engine: 'baileys',
              status: 'disconnected',
              qrDataUrl: null,
              connectedPhone: null,
              connectedName: null,
              lastError: 'Sesión cerrada desde el teléfono. Escanea el QR nuevamente.',
              updatedAt: new Date().toISOString(),
            };
          } else {
            this.status = {
              ...this.status,
              status: 'disconnected',
              qrDataUrl: null,
              lastError: `Desconectado (código ${errCode || 'red'}). Reintentando...`,
              updatedAt: new Date().toISOString(),
            };
            if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
            this.reconnectTimer = setTimeout(() => {
              void this.connect();
            }, 4000);
          }
        }
      });

      // Helper to recursively unwrap WhatsApp message wrappers (critical for same-number linked devices via deviceSentMessage)
      const unwrapMessageContent = (rawContent: Record<string, unknown> | null | undefined) => {
        let cur = rawContent as Record<string, any> | null | undefined;
        let resolvedDestJid: string | undefined;
        for (let depth = 0; depth < 6 && cur; depth++) {
          if (cur.deviceSentMessage?.message) {
            if (typeof cur.deviceSentMessage.destinationJid === 'string') {
              resolvedDestJid = cur.deviceSentMessage.destinationJid;
            }
            cur = cur.deviceSentMessage.message;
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
          break;
        }
        return { content: cur, resolvedDestJid };
      };

      sock.ev.on('messages.upsert', async ({ messages, type }) => {
        // Process both 'notify' (incoming) and 'append' (same-number messages from other linked devices)
        if (type !== 'notify' && type !== 'append') return;
        for (const msg of messages) {
          try {
            if (!this.groupPhotoCallback) continue;

            // Ignore ancient history chunks if Baileys replays old messages on reconnect (> 15 min old on 'append')
            if (type === 'append' && msg.messageTimestamp) {
              const tsSec =
                typeof msg.messageTimestamp === 'number'
                  ? msg.messageTimestamp
                  : Number(msg.messageTimestamp);
              if (Number.isFinite(tsSec) && tsSec > 0) {
                const ageSec = Math.floor(Date.now() / 1000) - tsSec;
                if (ageSec > 15 * 60) continue;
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
              if (!ok) continue;
            }

            this.processedIds.add(msgId);
            if (this.processedIds.size > 600) {
              const oldest = this.processedIds.values().next().value;
              if (oldest) this.processedIds.delete(oldest);
            }

            // Pass normalized message with unwrapped content so downloadMediaMessage works reliably even on deviceSentMessage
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
            if (!Buffer.isBuffer(downloaded) || downloaded.length === 0) continue;

            let groupName = remoteJid;
            try {
              const meta = await sock.groupMetadata(remoteJid);
              if (meta?.subject) groupName = meta.subject;
            } catch {
              // fallback
            }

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
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    try {
      if (logout && this.sock) {
        await this.sock.logout();
      } else {
        this.sock?.end(undefined);
      }
    } catch {
      // ignore
    }
    if (logout) {
      try {
        fs.rmSync(AUTH_DIR, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
    this.sock = null;
    this.connecting = false;
    this.status = {
      ...this.status,
      engine: 'baileys',
      status: 'disconnected',
      qrDataUrl: null,
      connectedPhone: null,
      connectedName: null,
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
