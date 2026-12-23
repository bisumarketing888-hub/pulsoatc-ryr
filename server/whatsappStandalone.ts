import path from 'node:path';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadHistory,
  downloadMediaMessage,
  extractMessageContent,
  fetchLatestBaileysVersion,
  proto,
  type WAMessage,
  type WAMessageKey,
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
  receivedAt?: string;
}

interface GroupMessageAnchor {
  newestKey: WAMessageKey;
  newestTsMs: number;
  oldestKey: WAMessageKey;
  oldestTsMs: number;
}

type GroupPhotoCallback = (photo: IncomingGroupPhoto) => Promise<void> | void;
type GroupMatcher = (groupJid: string) => Promise<boolean> | boolean;

const DATA_DIR = process.env.DATA_DIR?.trim()
  ? path.resolve(process.env.DATA_DIR.trim())
  : path.resolve(process.cwd(), 'data');
const AUTH_DIR = path.join(DATA_DIR, 'wa-auth');
const GROUP_ANCHORS_KV_KEY = 'wa_group_anchors_v1';

// Exact recovery floor: 2026-12-22 10:25 AM Venezuela time (14:25 UTC), rolling forward to max 72h lookback
const MIN_STALL_RECOVERY_EPOCH_SEC = Math.floor(Date.parse('2026-12-22T14:25:00Z') / 1000);

function getCatchupFloorSec(): number {
  const rolling72h = Math.floor(Date.now() / 1000) - 72 * 3600;
  return Math.max(MIN_STALL_RECOVERY_EPOCH_SEC, rolling72h);
}

function parseMessageTimestampSec(rawTs: unknown): number {
  if (typeof rawTs === 'number' && Number.isFinite(rawTs)) {
    return rawTs > 10_000_000_000 ? Math.floor(rawTs / 1000) : Math.floor(rawTs);
  }
  if (typeof rawTs === 'object' && rawTs !== null) {
    if ('toNumber' in rawTs && typeof (rawTs as { toNumber: () => number }).toNumber === 'function') {
      const n = (rawTs as { toNumber: () => number }).toNumber();
      return n > 10_000_000_000 ? Math.floor(n / 1000) : Math.floor(n);
    }
    if ('low' in rawTs) {
      const n = Number((rawTs as { low: number }).low);
      if (Number.isFinite(n)) {
        return n > 10_000_000_000 ? Math.floor(n / 1000) : Math.floor(n);
      }
    }
  }
  const parsed = Number(rawTs);
  if (Number.isFinite(parsed) && parsed > 0) {
    return parsed > 10_000_000_000 ? Math.floor(parsed / 1000) : Math.floor(parsed);
  }
  return 0;
}

function raceTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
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

function toDigits(phone: string): string {
  const digits = String(phone || '').replace(/\D+/g, '');
  if (digits.startsWith('04') && digits.length === 11) {
    return `58${digits.slice(1)}`;
  }
  return digits;
}

// Recursively unwrap ALL WhatsApp message wrappers (including deviceSentMessage for same-number linked devices & associatedChildMessage for multi-photo albums)
function unwrapMessageContent(rawContent: Record<string, unknown> | null | undefined) {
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
  private connectingStartedAt = 0;
  private shuttingDown = false;
  private manualDisconnect = false;
  private reconnectAttempts = 0;
  private consecutiveIoTimeouts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private watchdogTimer: ReturnType<typeof setInterval> | null = null;
  private flushAuth: (() => Promise<void>) | null = null;
  private processedIds = new Set<string>();
  private groupSubjectCache = new Map<string, string>();
  private groupAnchors = new Map<string, GroupMessageAnchor>();
  private anchorsLoaded = false;
  private saveAnchorsTimer: ReturnType<typeof setTimeout> | null = null;
  private deepSyncedGroupsThisBoot = new Set<string>();
  private lastBacklogSyncAt = 0;
  private lastPeriodicSweepAt = 0;
  private groupMatcher: GroupMatcher | null = null;
  private groupPhotoCallback: GroupPhotoCallback | null = null;
  private connectedCallback: (() => void) | null = null;
  private periodicSweepCallback: (() => Promise<void> | void) | null = null;
  private processedMessageChecker: ((messageId: string) => boolean) | null = null;

  constructor() {
    // 35s watchdog: heals stuck connects, recycles dead/zombie WebSockets, and runs periodic 10-min group catch-up sweeps
    this.watchdogTimer = setInterval(() => {
      if (this.shuttingDown || this.manualDisconnect) return;

      // 1. Unstick a connect() attempt that hung >75s without opening or producing a QR
      if (this.connecting && this.connectingStartedAt > 0 && Date.now() - this.connectingStartedAt > 75_000) {
        console.warn('[WhatsApp Watchdog] Conexión en progreso atascada (>75s); reiniciando socket...');
        this.forceRecycleSocket('timeout en handshake (>75s)');
        return;
      }

      // 2. Detect zombie socket where status says 'connected' but underlying WebSocket closed silently
      if (this.status.status === 'connected' && this.sock) {
        const rawWs = (this.sock as unknown as { ws?: { isOpen?: boolean; readyState?: number } }).ws;
        const wsDead =
          rawWs &&
          (rawWs.isOpen === false || (typeof rawWs.readyState === 'number' && rawWs.readyState >= 2));
        if (wsDead) {
          console.warn('[WhatsApp Watchdog] WebSocket subyacente cerrado detectado; reconectando de inmediato...');
          this.forceRecycleSocket('WebSocket cerrado');
          return;
        }

        // Periodic 10-minute active backlog sweep across all configured groups
        if (Date.now() - this.lastPeriodicSweepAt > 10 * 60_000) {
          this.lastPeriodicSweepAt = Date.now();
          try {
            void this.periodicSweepCallback?.();
          } catch {
            // ignore
          }
        }
        return;
      }

      if (this.connecting || this.reconnectTimer) return;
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
    }, 35_000);
    this.watchdogTimer.unref?.();
  }

  public onGroupPhoto(matcher: GroupMatcher, callback: GroupPhotoCallback): void {
    this.groupMatcher = matcher;
    this.groupPhotoCallback = callback;
  }

  public onConnected(callback: () => void): void {
    this.connectedCallback = callback;
  }

  public onPeriodicSweep(callback: () => Promise<void> | void): void {
    this.periodicSweepCallback = callback;
  }

  public setProcessedMessageChecker(checker: (messageId: string) => boolean): void {
    this.processedMessageChecker = checker;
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

  private async ensureGroupAnchorsLoaded(): Promise<void> {
    if (this.anchorsLoaded) return;
    this.anchorsLoaded = true;
    try {
      const raw = await storage.getKV(GROUP_ANCHORS_KV_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Record<string, GroupMessageAnchor>;
      if (parsed && typeof parsed === 'object') {
        for (const [jid, anchor] of Object.entries(parsed)) {
          if (jid.endsWith('@g.us') && anchor?.newestKey?.id) {
            this.groupAnchors.set(jid, anchor);
          }
        }
      }
    } catch {
      // non-fatal
    }
  }

  private recordGroupAnchor(groupJid: string, key: WAMessageKey, tsSec: number): void {
    if (!groupJid.endsWith('@g.us') || !key?.id) return;
    const tsMs = (tsSec > 0 ? tsSec : Math.floor(Date.now() / 1000)) * 1000;
    const cleanKey: WAMessageKey = {
      remoteJid: groupJid,
      fromMe: Boolean(key.fromMe),
      id: key.id,
      participant: key.participant || undefined,
    };

    const existing = this.groupAnchors.get(groupJid);
    if (!existing) {
      this.groupAnchors.set(groupJid, {
        newestKey: cleanKey,
        newestTsMs: tsMs,
        oldestKey: cleanKey,
        oldestTsMs: tsMs,
      });
    } else {
      let changed = false;
      if (tsMs >= existing.newestTsMs) {
        existing.newestKey = cleanKey;
        existing.newestTsMs = tsMs;
        changed = true;
      }
      if (tsMs <= existing.oldestTsMs && tsSec >= getCatchupFloorSec()) {
        existing.oldestKey = cleanKey;
        existing.oldestTsMs = tsMs;
        changed = true;
      }
      if (!changed) return;
    }

    if (this.saveAnchorsTimer) return;
    this.saveAnchorsTimer = setTimeout(() => {
      this.saveAnchorsTimer = null;
      const obj: Record<string, GroupMessageAnchor> = {};
      for (const [jid, a] of this.groupAnchors.entries()) {
        obj[jid] = a;
      }
      void storage.setKV(GROUP_ANCHORS_KV_KEY, JSON.stringify(obj)).catch(() => {});
    }, 2000);
  }

  private forceRecycleSocket(reason: string): void {
    if (this.shuttingDown || this.manualDisconnect) return;
    const stale = this.sock;
    this.sock = null;
    this.connecting = false;
    this.connectingStartedAt = 0;
    this.consecutiveIoTimeouts = 0;
    try {
      stale?.end(undefined);
    } catch {
      // ignore
    }
    this.status = {
      ...this.status,
      status: 'disconnected',
      qrDataUrl: null,
      persistenceBackend: storage.getBackendName(),
      lastError: `Reciclando conexión (${reason})...`,
      updatedAt: new Date().toISOString(),
    };
    this.scheduleReconnect(2_000, reason);
  }

  private registerIoSuccess(): void {
    this.consecutiveIoTimeouts = 0;
  }

  private registerIoTimeout(op: string): void {
    this.consecutiveIoTimeouts += 1;
    console.warn(`[WhatsApp] Timeout en operación ${op} (${this.consecutiveIoTimeouts}/2).`);
    if (this.consecutiveIoTimeouts >= 2) {
      this.forceRecycleSocket(`2 timeouts seguidos en ${op}`);
    }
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

  private async resolveGroupName(sock: WASocket, remoteJid: string): Promise<string> {
    const cached = this.groupSubjectCache.get(remoteJid);
    if (cached) return cached;
    try {
      const meta = await raceTimeout(
        sock.groupMetadata(remoteJid),
        6_000,
        'Timeout groupMetadata'
      );
      if (meta?.subject) {
        this.groupSubjectCache.set(remoteJid, meta.subject);
        return meta.subject;
      }
    } catch {
      // fallback
    }
    return remoteJid;
  }

  /**
   * Actively requests recent message history from the primary phone across all configured
   * courier groups (ZOOM, MRW, DOMESA, TEALCA) so any photos missed during a stall, restart,
   * or downtime since 2026-12-22 10:25 AM VET are automatically recovered and dispatched.
   */
  public async syncGroupsBacklog(
    targetGroupJids: string[],
    reason = 'manual'
  ): Promise<{ requested: boolean; groupsRequested: number; detail: string }> {
    const cleanJids = Array.from(
      new Set(targetGroupJids.map((j) => String(j || '').trim()).filter((j) => j.endsWith('@g.us')))
    );
    if (!this.sock || this.status.status !== 'connected') {
      return {
        requested: false,
        groupsRequested: 0,
        detail: 'WhatsApp aún no está conectado para sincronizar historial de grupos.',
      };
    }

    const now = Date.now();
    if (now - this.lastBacklogSyncAt < 15_000 && reason !== 'force') {
      return {
        requested: true,
        groupsRequested: cleanJids.length,
        detail: 'Sincronización de historial de grupos ya solicitada recientemente.',
      };
    }
    this.lastBacklogSyncAt = now;

    await this.ensureGroupAnchorsLoaded();
    const sock = this.sock;
    const pdoSend = (sock as unknown as {
      sendPeerDataOperationMessage?: (pdo: Record<string, unknown>) => Promise<string>;
    }).sendPeerDataOperationMessage;

    console.log(
      `[WhatsApp Catch-Up] Escaneando historial reciente en ${cleanJids.length} grupo(s) (${reason})...`
    );

    // 1. Global recent conversations sync (fetches last 80 msgs across 50 active chats/groups without needing a message ID cursor)
    if (typeof pdoSend === 'function') {
      try {
        await raceTimeout(
          pdoSend({
            peerDataOperationRequestType:
              proto.Message.PeerDataOperationRequestType.RECENT_CONVERSATIONS_ON_DEMAND_REQUEST,
            recentConversationsOnDemandRequest: {
              conversationCount: 50,
              messagesPerConversation: 80,
            },
          }),
          12_000,
          'Timeout RECENT_CONVERSATIONS_ON_DEMAND'
        );
      } catch (err) {
        console.warn('[WhatsApp Catch-Up] Aviso en RECENT_CONVERSATIONS_ON_DEMAND:', err);
      }
    }

    // 2. Targeted per-group ON_DEMAND history sync for every configured group (ZOOM, MRW, DOMESA, TEALCA)
    let requestedCount = 0;
    for (const groupJid of cleanJids) {
      if (this.sock !== sock) break;
      try {
        const anchor = this.groupAnchors.get(groupJid);

        // 2a. Reverse history request from current timestamp (works even without prior anchor)
        if (typeof pdoSend === 'function') {
          await raceTimeout(
            pdoSend({
              peerDataOperationRequestType:
                proto.Message.PeerDataOperationRequestType.HISTORY_SYNC_ON_DEMAND,
              historySyncOnDemandRequest: {
                chatJid: groupJid,
                oldestMsgId: anchor?.newestKey?.id || '',
                oldestMsgFromMe: Boolean(anchor?.newestKey?.fromMe),
                oldestMsgTimestampMs: now + 60_000,
                onDemandMsgCount: 80,
                mode:
                  proto.Message.PeerDataOperationRequestMessage.HistorySyncOnDemandRequest.Mode
                    .INITIAL_REVERSE_HISTORY,
              },
            }),
            10_000,
            `Timeout INITIAL_REVERSE_HISTORY ${groupJid}`
          ).catch(() => {});
        }

        // 2b. Standard anchor-based fetchMessageHistory when a real group message key is known
        if (anchor?.newestKey?.id && typeof sock.fetchMessageHistory === 'function') {
          await raceTimeout(
            sock.fetchMessageHistory(80, anchor.newestKey, anchor.newestTsMs + 5_000),
            10_000,
            `Timeout fetchMessageHistory newest ${groupJid}`
          ).catch(() => {});

          if (
            anchor.oldestKey?.id &&
            anchor.oldestKey.id !== anchor.newestKey.id &&
            anchor.oldestTsMs > getCatchupFloorSec() * 1000
          ) {
            await raceTimeout(
              sock.fetchMessageHistory(80, anchor.oldestKey, anchor.oldestTsMs),
              10_000,
              `Timeout fetchMessageHistory oldest ${groupJid}`
            ).catch(() => {});
          }
        }

        requestedCount += 1;
      } catch (err) {
        console.warn(`[WhatsApp Catch-Up] Error solicitando historial del grupo ${groupJid}:`, err);
      }
    }

    return {
      requested: true,
      groupsRequested: requestedCount,
      detail: `Solicitado escaneo completo de historial en ${requestedCount} grupo(s) monitoreado(s).`,
    };
  }

  private async processIncomingMessagesBatch(
    messages: WAMessage[],
    source: 'notify' | 'append' | 'history',
    sock: WASocket
  ): Promise<void> {
    if (!this.groupPhotoCallback || !Array.isArray(messages) || messages.length === 0) return;

    await this.ensureGroupAnchorsLoaded();
    const floorSec = getCatchupFloorSec();

    // Sort chronologically (oldest -> newest) so backlog catch-up dispatches guides in exact order
    const ordered = [...messages].sort((a, b) => {
      const ta = parseMessageTimestampSec(a?.messageTimestamp);
      const tb = parseMessageTimestampSec(b?.messageTimestamp);
      return ta - tb;
    });

    for (const msg of ordered) {
      if (this.sock !== sock) return;
      try {
        if (!msg?.key) continue;

        // Decode RECENT_CONVERSATIONS_ON_DEMAND (syncType 9) history notifications if delivered via protocolMessage
        const histNotif = msg.message?.protocolMessage?.historySyncNotification;
        if (
          histNotif &&
          histNotif.syncType ===
            proto.HistorySync.HistorySyncType.RECENT_CONVERSATIONS_ON_DEMAND
        ) {
          try {
            const syncData = await raceTimeout(
              downloadHistory(histNotif, {}),
              25_000,
              'Timeout descargando RECENT_CONVERSATIONS_ON_DEMAND'
            );
            const extractedMsgs: WAMessage[] = [];
            for (const conv of syncData.conversations || []) {
              if (!conv.id?.endsWith('@g.us')) continue;
              for (const histItem of conv.messages || []) {
                if (histItem.message) {
                  extractedMsgs.push(histItem.message as WAMessage);
                }
              }
            }
            if (extractedMsgs.length > 0) {
              console.log(
                `[WhatsApp Catch-Up] Recibidos ${extractedMsgs.length} mensaje(s) históricos de grupos desde el teléfono.`
              );
              await this.processIncomingMessagesBatch(extractedMsgs, 'history', sock);
            }
          } catch (err) {
            console.warn('[WhatsApp Catch-Up] Error decodificando RECENT_CONVERSATIONS_ON_DEMAND:', err);
          }
          continue;
        }

        const { content, resolvedDestJid } = unwrapMessageContent(
          msg.message as Record<string, unknown> | undefined
        );
        const remoteJid =
          (msg.key.remoteJid?.endsWith('@g.us') ? msg.key.remoteJid : undefined) ||
          (resolvedDestJid?.endsWith('@g.us') ? resolvedDestJid : undefined) ||
          '';
        if (!remoteJid.endsWith('@g.us')) continue;

        const tsSec = parseMessageTimestampSec(msg.messageTimestamp);
        // Record every real group message key as an anchor for future ON_DEMAND history sync
        if (msg.key.id) {
          this.recordGroupAnchor(remoteJid, msg.key, tsSec);
        }

        // If this is the first live message we see in a monitored group on this boot, pull its preceding 80 messages too!
        if (
          source !== 'history' &&
          msg.key.id &&
          !this.deepSyncedGroupsThisBoot.has(remoteJid) &&
          this.groupMatcher
        ) {
          const isMonitored = await this.groupMatcher(remoteJid);
          if (isMonitored && typeof sock.fetchMessageHistory === 'function') {
            this.deepSyncedGroupsThisBoot.add(remoteJid);
            const anchorTsMs = (tsSec > 0 ? tsSec : Math.floor(Date.now() / 1000)) * 1000;
            void sock
              .fetchMessageHistory(80, { ...msg.key, remoteJid }, anchorTsMs + 2_000)
              .catch(() => {});
          }
        }

        // Enforce recovery floor on append/history messages so ancient (>72h / pre-Dec 22 10:25 AM VET) photos are ignored
        if (source !== 'notify' && tsSec > 0 && tsSec < floorSec) {
          continue;
        }

        const msgId = msg.key.id || `g_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        if (this.processedIds.has(msgId) || this.processedMessageChecker?.(msgId)) {
          continue;
        }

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
            if (source !== 'history') {
              console.log(
                `[WhatsApp Grupo] Foto ignorada (grupo no asignado): jid=${remoteJid} fromMe=${Boolean(msg.key.fromMe)} source=${source}`
              );
            }
            continue;
          }
        }

        this.processedIds.add(msgId);
        if (this.processedIds.size > 3000) {
          const oldest = this.processedIds.values().next().value;
          if (oldest) this.processedIds.delete(oldest);
        }

        // Normalize unwrapped message so downloadMediaMessage works reliably on deviceSentMessage, albums & history sync
        const normalizedMsg =
          content && content !== msg.message
            ? ({ ...msg, key: { ...msg.key, remoteJid }, message: content } as WAMessage)
            : ({ ...msg, key: { ...msg.key, remoteJid } } as WAMessage);

        let downloaded: Buffer | null = null;
        try {
          const buf = await raceTimeout(
            downloadMediaMessage(
              normalizedMsg,
              'buffer',
              {},
              { logger: this.logger, reuploadRequest: sock.updateMediaMessage }
            ),
            25_000,
            `Timeout descargando imagen msgId=${msgId}`
          );
          if (Buffer.isBuffer(buf) && buf.length > 0) {
            downloaded = buf;
          }
        } catch (dlErr) {
          console.warn(
            `[WhatsApp Grupo] Error/timeout descargando imagen msgId=${msgId} (${source}):`,
            dlErr instanceof Error ? dlErr.message : dlErr
          );
          // Allow retry on a subsequent catch-up sweep if download timed out
          this.processedIds.delete(msgId);
          continue;
        }

        if (!downloaded) {
          this.processedIds.delete(msgId);
          continue;
        }

        const groupName = await this.resolveGroupName(sock, remoteJid);
        const receivedAtIso =
          tsSec > 0 ? new Date(tsSec * 1000).toISOString() : new Date().toISOString();

        console.log(
          `[WhatsApp Grupo] Foto capturada (${source}): grupo="${groupName}" (${remoteJid}) msgId=${msgId} fromMe=${Boolean(msg.key.fromMe)} bytes=${downloaded.length}`
        );

        await this.groupPhotoCallback({
          messageId: msgId,
          groupJid: remoteJid,
          groupName,
          senderName: (msg.pushName || (msg.key.fromMe ? 'Mismo número (Equipo)' : 'Equipo')).trim(),
          caption: (mediaPayload.caption || '').trim(),
          imageBuffer: downloaded,
          mimeType: mediaPayload.mimetype || 'image/jpeg',
          receivedAt: receivedAtIso,
        });
      } catch (err) {
        console.warn('[WhatsApp] Error procesando foto de grupo:', err);
      }
    }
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
    this.connectingStartedAt = Date.now();
    this.status = {
      ...this.status,
      status: 'connecting',
      persistenceBackend: storage.getBackendName(),
      lastError: null,
      updatedAt: new Date().toISOString(),
    };

    try {
      await storage.init();
      await this.ensureGroupAnchorsLoaded();
      const { state, saveCreds, flush } = await useSupabaseAuthState(storage, AUTH_DIR);
      this.flushAuth = flush;

      let version: [number, number, number] | undefined;
      try {
        const latest = await raceTimeout(
          fetchLatestBaileysVersion(),
          8_000,
          'Timeout fetchLatestBaileysVersion'
        );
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
        autoImportGroupHistory: true,
        shouldSyncHistoryMessage: ({ syncType }) =>
          syncType !== proto.HistorySync.HistorySyncType.FULL,
        markOnlineOnConnect: false,
        keepAliveIntervalMs: 25_000,
        connectTimeoutMs: 60_000,
        defaultQueryTimeoutMs: 30_000,
        retryRequestDelayMs: 500,
      });

      this.sock = sock;
      this.deepSyncedGroupsThisBoot.clear();

      sock.ev.on('creds.update', () => {
        void saveCreds();
      });

      sock.ev.on('connection.update', async (update) => {
        if (this.sock !== sock) return;
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
          this.connecting = false;
          this.connectingStartedAt = 0;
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
          this.connectingStartedAt = 0;
          this.reconnectAttempts = 0;
          this.consecutiveIoTimeouts = 0;
          this.lastPeriodicSweepAt = Date.now();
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
          this.connectingStartedAt = 0;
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
              delayMs = 1_000;
            } else if (errCode === DisconnectReason.connectionReplaced) {
              delayMs = 12_000;
            } else {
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

      // Live & offline-synced messages ('notify' + 'append')
      sock.ev.on('messages.upsert', async ({ messages, type }) => {
        if (this.sock !== sock) return;
        if (type !== 'notify' && type !== 'append') return;
        await this.processIncomingMessagesBatch(
          messages,
          type === 'notify' ? 'notify' : 'append',
          sock
        );
      });

      // History Sync messages (RECENT, ON_DEMAND via fetchMessageHistory, INITIAL_BOOTSTRAP, and group history bundles)
      sock.ev.on('messaging-history.set', async ({ messages }) => {
        if (this.sock !== sock) return;
        if (!Array.isArray(messages) || messages.length === 0) return;
        console.log(
          `[WhatsApp Catch-Up] Recibido lote messaging-history.set con ${messages.length} mensaje(s); filtrando guías de grupos monitoreados...`
        );
        await this.processIncomingMessagesBatch(messages, 'history', sock);
      });
    } catch (err) {
      this.connecting = false;
      this.connectingStartedAt = 0;
      this.status = {
        ...this.status,
        status: 'error',
        lastError: err instanceof Error ? err.message : 'Error conectando WhatsApp.',
      };
      this.scheduleReconnect(5_000, 'error iniciando socket');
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
    this.connectingStartedAt = 0;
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
      const results = await raceTimeout(
        this.sock.onWhatsApp(`${digits}@s.whatsapp.net`),
        15_000,
        'Timeout consultando onWhatsApp (15s)'
      );
      this.registerIoSuccess();
      const match = Array.isArray(results) ? results[0] : null;
      return {
        exists: Boolean(match?.exists),
        jid: match?.jid || `${digits}@s.whatsapp.net`,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error verificando número en WhatsApp.';
      if (/timeout/i.test(msg)) {
        this.registerIoTimeout('onWhatsApp');
      }
      return {
        exists: false,
        error: msg,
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
        await raceTimeout(
          this.sock.sendMessage(jid, {
            image: params.imageBuffer,
            caption: params.caption,
            mimetype: params.mimeType || 'image/jpeg',
          }),
          32_000,
          'Timeout enviando imagen por WhatsApp (32s)'
        );
      } else {
        await raceTimeout(
          this.sock.sendMessage(jid, { text: params.caption }),
          20_000,
          'Timeout enviando texto por WhatsApp (20s)'
        );
      }
      this.registerIoSuccess();
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error enviando mensaje por WhatsApp.';
      if (/timeout/i.test(msg)) {
        this.registerIoTimeout('sendMessage');
      }
      return {
        ok: false,
        error: msg,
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
      const raw = await raceTimeout(
        this.sock.groupFetchAllParticipating(),
        15_000,
        'Timeout listando grupos de WhatsApp (15s)'
      );
      this.registerIoSuccess();
      const groups: WhatsAppGroupSummary[] = Object.values(raw || {})
        .map((g) => {
          if (g.id && g.subject) {
            this.groupSubjectCache.set(g.id, g.subject);
          }
          return {
            jid: g.id,
            name: g.subject || g.id,
            participantCount: Array.isArray(g.participants) ? g.participants.length : 0,
          };
        })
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
