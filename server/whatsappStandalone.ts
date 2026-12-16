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

  public onGroupPhoto(matcher: GroupMatcher, callback: GroupPhotoCallback): void {
    this.groupMatcher = matcher;
    this.groupPhotoCallback = callback;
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

      sock.ev.on('messages.upsert', async ({ messages, type }) => {
        if (type !== 'notify' && type !== 'append') return;
        for (const msg of messages) {
          try {
            const remoteJid = msg.key.remoteJid || '';
            if (!remoteJid.endsWith('@g.us')) continue;
            if (!this.groupPhotoCallback) continue;

            const msgId = msg.key.id || `g_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
            if (this.processedIds.has(msgId)) continue;

            const imageMsg =
              msg.message?.imageMessage ||
              msg.message?.ephemeralMessage?.message?.imageMessage ||
              msg.message?.viewOnceMessage?.message?.imageMessage ||
              msg.message?.viewOnceMessageV2?.message?.imageMessage;

            if (!imageMsg) continue;

            if (this.groupMatcher) {
              const ok = await this.groupMatcher(remoteJid);
              if (!ok) continue;
            }

            this.processedIds.add(msgId);
            if (this.processedIds.size > 400) {
              const oldest = this.processedIds.values().next().value;
              if (oldest) this.processedIds.delete(oldest);
            }

            const downloaded = await downloadMediaMessage(
              msg,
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
              senderName: (msg.pushName || 'Equipo').trim(),
              caption: (imageMsg.caption || '').trim(),
              imageBuffer: downloaded,
              mimeType: imageMsg.mimetype || 'image/jpeg',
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
