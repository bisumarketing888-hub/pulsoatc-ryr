import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ClipboardCheck,
  FileSpreadsheet,
  History,
  Settings as SettingsIcon,
  RefreshCw,
} from 'lucide-react';
import { api, configureGuiasApi } from '../lib/api';
import { buildSampleBatch } from '../lib/sampleBatch';
import {
  DEFAULT_MESSAGE_TEMPLATE,
  evaluateBatch,
  evaluateGuideItem,
  isPermanentNoWhatsAppError,
  normalizeVenezuelanPhone,
} from '../lib/guideValidation';
import { prepareGuideImage } from '../lib/imageOptimizer';
import { BatchWorkspace } from './BatchWorkspace';
import { PendingReviewPanel } from './PendingReviewPanel';
import { ImagePreviewModal } from './ImagePreviewModal';
import { HistoryPanel } from './HistoryPanel';
import { SettingsPanel } from './SettingsPanel';
import { ModuleVerifyRunButton } from './ModuleVerifyRunButton';
import type { BaileysConnectionStatus } from '../types/bot';
import type {
  AppSettings,
  DispatchHistoryRecord,
  DispatchJobProgress,
  GuideItem,
  HealthInfo,
  WhatsAppState,
} from '../types/guiabot';

export interface GuiasModuleViewProps {
  /** Base URL where PulsoATC mounts `createGuiasRouter(...)`, e.g. `"/api/guias"`. */
  apiBasePath?: string;
  /** Optional provider returning the active CRM `Authorization` header (e.g. `Bearer ...`). */
  getAuthHeader?: () => string | null;
  /** When true, omits standalone chrome so it inherits PulsoATC's sidebar and header. */
  embedded?: boolean;
  /** Whether the module is currently visible in the host CRM (keeps batch state alive while hidden, pauses polling). */
  isVisible?: boolean;
  /** Live Baileys WhatsApp connection status streamed from PulsoATC WebSocket (eliminates stale disconnected pill). */
  hostBaileysStatus?: BaileysConnectionStatus | null;
  /** Whether the user can access the Configuración tab and group/WhatsApp settings (false for Facturación operators). */
  allowSettings?: boolean;
  /** Optional callback invoked when the operator clicks "Vincular WhatsApp QR" inside PulsoATC. */
  onNavigateToHostWhatsApp?: () => void;
  /** Optional callback invoked if an API call returns HTTP 401. */
  onUnauthorized?: () => void;
}

type ModuleSubTab = 'batch' | 'pending' | 'history' | 'settings';

const EMPTY_PROGRESS: DispatchJobProgress = {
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

const INITIAL_SETTINGS: AppSettings = {
  storeName: 'BISUTERIA R&R',
  blacklistPhones: [],
  messageTemplate: DEFAULT_MESSAGE_TEMPLATE,
  minDelaySec: 5,
  maxDelaySec: 9,
  whatsappEngine: 'baileys',
  evolutionApiUrl: '',
  evolutionInstance: 'guiabot-ryr',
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

const HISTORY_BROWSER_CACHE_KEY = 'pulsoatc_guias_history_cache_v1';

function loadCachedHistorySnapshot(): DispatchHistoryRecord[] {
  try {
    const raw = localStorage.getItem(HISTORY_BROWSER_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as DispatchHistoryRecord[]) : [];
  } catch {
    return [];
  }
}

function saveCachedHistorySnapshot(records: DispatchHistoryRecord[]): void {
  try {
    // Store lightweight snapshot (up to 400 recent records without image URLs) for 0ms paint on reload
    const compact = records.slice(0, 400).map(({ imageUrl: _omit, ...rest }) => rest);
    localStorage.setItem(HISTORY_BROWSER_CACHE_KEY, JSON.stringify(compact));
  } catch {
    // ignore storage quota errors
  }
}

function todayIsoDate(): string {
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

function mapHostBaileysToWhatsAppState(
  host: BaileysConnectionStatus | null | undefined,
  prev?: WhatsAppState | null
): WhatsAppState | null {
  if (!host) return prev ?? null;
  const status: WhatsAppState['status'] = host.connected
    ? 'connected'
    : host.state === 'pairing_ready'
    ? 'connecting'
    : host.state;
  const formattedPhone = host.phoneNumber
    ? host.phoneNumber.startsWith('+')
      ? host.phoneNumber
      : `+${host.phoneNumber}`
    : prev?.connectedPhone ?? null;
  return {
    engine: 'baileys',
    status,
    simulationMode: false,
    qrDataUrl: host.qrDataUrl || null,
    connectedPhone: status === 'connected' ? formattedPhone : null,
    connectedName: status === 'connected' ? host.displayName || prev?.connectedName || null : null,
    lastError: host.lastError || null,
    persistenceBackend: prev?.persistenceBackend ?? 'supabase',
    evolutionConfigured: false,
    updatedAt: host.updatedAt || new Date().toISOString(),
  };
}

export function GuiasModuleView({
  apiBasePath = '/api/guias',
  getAuthHeader,
  embedded = true,
  isVisible = true,
  hostBaileysStatus = null,
  allowSettings = true,
  onNavigateToHostWhatsApp,
  onUnauthorized,
}: GuiasModuleViewProps) {
  configureGuiasApi({ basePath: apiBasePath, getAuthHeader });

  const [activeTab, setActiveTab] = useState<ModuleSubTab>('batch');
  const [settings, setSettings] = useState<AppSettings>(INITIAL_SETTINGS);
  const [waState, setWaState] = useState<WhatsAppState | null>(() =>
    mapHostBaileysToWhatsAppState(hostBaileysStatus)
  );
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [guides, setGuides] = useState<GuideItem[]>([]);
  const [previewGuideId, setPreviewGuideId] = useState<string | null>(null);

  const [analyzingBatch, setAnalyzingBatch] = useState(false);
  const [retryingFailed, setRetryingFailed] = useState(false);
  const [analysisProgress, setAnalysisProgress] = useState<{
    active: boolean;
    total: number;
    completed: number;
    currentFile: string | null;
    phase?: 'pass1' | 'retry';
  }>({
    active: false,
    total: 0,
    completed: 0,
    currentFile: null,
    phase: 'pass1',
  });
  const [autoSendOnGreen, setAutoSendOnGreen] = useState(true);
  const [reanalyzingId, setReanalyzingId] = useState<string | null>(null);
  const [dispatchingPendingId, setDispatchingPendingId] = useState<string | null>(null);
  const [batchError, setBatchError] = useState<string | null>(null);

  const [dispatchProgress, setDispatchProgress] =
    useState<DispatchJobProgress>(EMPTY_PROGRESS);
  const [startingDispatch, setStartingDispatch] = useState(false);
  const [cancellingDispatch, setCancellingDispatch] = useState(false);

  const [rawHistoryRecords, setRawHistoryRecords] = useState<
    DispatchHistoryRecord[]
  >(() => loadCachedHistorySnapshot());
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyDateFilter, setHistoryDateFilter] =
    useState<string>(todayIsoDate());
  const [historyCourierFilter, setHistoryCourierFilter] = useState<
    'ALL' | 'ZOOM' | 'MRW' | 'DOMESA' | 'TEALCA'
  >('ALL');
  const [historyStatusFilter, setHistoryStatusFilter] = useState<
    'ALL' | 'sent' | 'failed'
  >('ALL');

  const editedGuideIdsRef = useRef<Set<string>>(new Set());
  const groupInboxRevisionRef = useRef<number>(0);
  const startingDispatchRef = useRef(false);
  const analysisAbortRef = useRef(false);
  const autoSendRef = useRef(true);
  const guidesRef = useRef<GuideItem[]>([]);
  const waStateRef = useRef<WhatsAppState | null>(
    mapHostBaileysToWhatsAppState(hostBaileysStatus)
  );
  const hostBaileysRef = useRef<BaileysConnectionStatus | null>(hostBaileysStatus);
  const settingsRef = useRef<AppSettings>(INITIAL_SETTINGS);
  const alreadySentSetRef = useRef<Set<string>>(new Set());
  const onUnauthorizedRef = useRef(onUnauthorized);
  const rawHistoryCountRef = useRef(0);

  useEffect(() => {
    onUnauthorizedRef.current = onUnauthorized;
  }, [onUnauthorized]);

  useEffect(() => {
    rawHistoryCountRef.current = rawHistoryRecords.length;
  }, [rawHistoryRecords.length]);

  useEffect(() => {
    autoSendRef.current = autoSendOnGreen;
  }, [autoSendOnGreen]);

  useEffect(() => {
    guidesRef.current = guides;
  }, [guides]);

  useEffect(() => {
    waStateRef.current = waState;
  }, [waState]);

  // Refresh role-specific WhatsApp status from /api/guias/whatsapp/state whenever Slot 1 changes
  // (so if Guías Zoom/MRW is assigned to Línea 2 or Línea 3, Slot 1 never overwrites its live state!)
  useEffect(() => {
    hostBaileysRef.current = hostBaileysStatus;
    if (!hostBaileysStatus) return;
    void api
      .getWhatsAppStatus()
      .then((next) => {
        waStateRef.current = next;
        setWaState(next);
      })
      .catch(() => {
        setWaState((prev) => {
          const next = mapHostBaileysToWhatsAppState(hostBaileysStatus, prev);
          waStateRef.current = next;
          return next;
        });
      });
  }, [hostBaileysStatus]);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  const pendingReviewItems = useMemo(
    () =>
      guides.filter(
        (g) => Boolean(g.needsManualReview) && g.dispatchStatus !== 'sent'
      ),
    [guides]
  );

  const batchWorkspaceGuides = useMemo(
    () => guides.filter((g) => !g.needsManualReview),
    [guides]
  );

  const historyRecords = useMemo(() => {
    return rawHistoryRecords.filter((r) => {
      if (historyDateFilter && r.dateKey !== historyDateFilter) return false;
      if (historyCourierFilter !== 'ALL' && r.courier !== historyCourierFilter) {
        return false;
      }
      if (historyStatusFilter !== 'ALL' && r.status !== historyStatusFilter) {
        return false;
      }
      return true;
    });
  }, [
    rawHistoryRecords,
    historyDateFilter,
    historyCourierFilter,
    historyStatusFilter,
  ]);

  const alreadySentSet = useMemo(() => {
    const set = new Set<string>();
    for (const r of rawHistoryRecords) {
      if (r.status === 'sent' && r.trackingNumber) {
        set.add(r.trackingNumber);
      }
    }
    return set;
  }, [rawHistoryRecords]);

  useEffect(() => {
    alreadySentSetRef.current = alreadySentSet;
  }, [alreadySentSet]);

  const refreshHistory = useCallback(async (silent = false) => {
    const shouldShowSpinner = !silent && rawHistoryCountRef.current === 0;
    if (shouldShowSpinner) {
      setHistoryLoading(true);
    }
    try {
      const res = await api.getHistory();
      const nextRecords = Array.isArray(res?.records) ? res.records : [];
      setRawHistoryRecords(nextRecords);
      saveCachedHistorySnapshot(nextRecords);
    } catch (err) {
      if ((err as { status?: number })?.status === 401) {
        onUnauthorizedRef.current?.();
      }
    } finally {
      if (shouldShowSpinner) {
        setHistoryLoading(false);
      }
    }
  }, []);

  // Immediately refresh history in background whenever History tab is opened or date filter changes (zero reload flicker)
  useEffect(() => {
    if (activeTab === 'history') {
      void refreshHistory(true);
    }
  }, [activeTab, historyDateFilter, refreshHistory]);

  const syncOrderMatchesForGuides = useCallback(async (targetGuides: GuideItem[]) => {
    const items = targetGuides
      .map((g) => {
        const phone = (g.phoneNormalized || g.phoneRaw || '').trim();
        const customerName = `${g.firstName || ''} ${g.lastName || ''}`.trim();
        const cedula = (g.cedula || '').trim();
        if (phone.length < 10 && customerName.length < 3 && cedula.length < 6) {
          return null;
        }
        return {
          key: g.id,
          phone: phone || undefined,
          customerName: customerName || undefined,
          cedula: cedula || undefined,
        };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x));

    if (items.length === 0) return;

    const phones = Array.from(
      new Set(items.map((it) => it.phone || '').filter((p) => p.length >= 10))
    );

    try {
      const res = await api.matchOrdersBatch(phones, items);
      if (res.adapterMode === 'none') return;
      setGuides((prev) => {
        let anyChanged = false;
        const next = prev.map((g) => {
          const phoneKey = (g.phoneNormalized || g.phoneRaw || '').trim();
          const match = res.matches[g.id] ?? (phoneKey ? res.matches[phoneKey] : undefined);
          if (!match) return g;

          if (match.matched && match.candidate) {
            if (
              g.matchedOrderId === match.candidate.orderId &&
              g.matchedOrderStatus === match.candidate.status
            ) {
              return g;
            }
            anyChanged = true;
            return {
              ...g,
              matchedOrderId: match.candidate.orderId,
              matchedOrderCode: match.candidate.orderNumber,
              matchedOrderStatus: match.candidate.status,
              matchedOrderTotal: match.candidate.totalLabel,
              matchedOrderCount: match.candidatesCount,
              orderSyncStatus:
                g.dispatchStatus === 'sent'
                  ? ('updated' as const)
                  : ('matched' as const),
            };
          }

          if (g.matchedOrderId && g.dispatchStatus !== 'sent') {
            anyChanged = true;
            return {
              ...g,
              matchedOrderId: undefined,
              matchedOrderCode: undefined,
              matchedOrderStatus: undefined,
              matchedOrderTotal: undefined,
              matchedOrderCount: 0,
              orderSyncStatus: 'unmatched' as const,
            };
          }
          return g;
        });
        if (!anyChanged) return prev;
        guidesRef.current = next;
        return next;
      });
    } catch {
      // Non-blocking order cross-reference
    }
  }, []);

  const syncGroupInbox = useCallback(
    async (force = false) => {
      try {
        const res = await api.getGroupInbox(
          force ? 0 : groupInboxRevisionRef.current
        );
        if (typeof res.revision === 'number') {
          groupInboxRevisionRef.current = res.revision;
        }
        if (res.unchanged) return;
        const incomingItems = Array.isArray(res.items) ? res.items : [];

        const prev = guidesRef.current;
        const incomingById = new Map(incomingItems.map((g) => [g.id, g]));
        const existingById = new Map(prev.map((g) => [g.id, g]));

        // Keep local manually uploaded items + merge server group/pending items cleanly
        const nextList: GuideItem[] = prev.filter(
          (g) => !g.id.startsWith('grp-') || incomingById.has(g.id)
        );
        let changed = nextList.length !== prev.length;

        for (const incoming of incomingItems) {
          const existing = existingById.get(incoming.id);
          if (!existing) {
            nextList.unshift(incoming);
            changed = true;
          } else if (
            existing.dispatchStatus !== 'sent' &&
            (incoming.dispatchStatus === 'failed' ||
              (!editedGuideIdsRef.current.has(incoming.id) &&
                existing.dispatchStatus !== 'queued'))
          ) {
            const wouldRegress =
              existing.analysisState === 'done' &&
              Boolean(existing.trackingNumber || existing.phoneNormalized) &&
              incoming.analysisState !== 'done';

            const progressed =
              !wouldRegress &&
              (existing.analysisState !== incoming.analysisState ||
                existing.trackingNumber !== incoming.trackingNumber ||
                existing.phoneNormalized !== incoming.phoneNormalized ||
                existing.firstName !== incoming.firstName ||
                existing.confidence !== incoming.confidence ||
                existing.analysisError !== incoming.analysisError ||
                existing.needsManualReview !== incoming.needsManualReview ||
                existing.dispatchStatus !== incoming.dispatchStatus);

            if (progressed) {
              const idx = nextList.findIndex((g) => g.id === incoming.id);
              if (idx !== -1) {
                nextList[idx] = {
                  ...incoming,
                  dispatchStatus: incoming.dispatchStatus ?? existing.dispatchStatus ?? 'idle',
                };
                changed = true;
              }
            }
          }
        }

        if (!changed) return;

        const capped = nextList.slice(0, 100);
        const evaluated = evaluateBatch(
          capped,
          settingsRef.current.blacklistPhones,
          alreadySentSetRef.current
        );

        guidesRef.current = evaluated;
        setGuides(evaluated);
        void syncOrderMatchesForGuides(evaluated);
        void refreshHistory(true);
      } catch {
        // ignore transient polling error
      }
    },
    [syncOrderMatchesForGuides, refreshHistory]
  );

  const loadModuleData = useCallback(async () => {
    try {
      setBatchError(null);
      const [loadedSettings, loadedWa, loadedDispatch, loadedHealth] =
        await Promise.all([
          api.getSettings(),
          api.getWhatsAppStatus(),
          api.getDispatchStatus(),
          api.getHealth().catch(() => null),
          refreshHistory(false),
          syncGroupInbox(true),
        ]);
      const normalizedSettings: AppSettings = {
        ...INITIAL_SETTINGS,
        ...(loadedSettings && typeof loadedSettings === 'object' ? loadedSettings : {}),
        blacklistPhones: Array.isArray(loadedSettings?.blacklistPhones)
          ? loadedSettings.blacklistPhones
          : [],
        autoSendOnGreen: loadedSettings?.autoSendOnGreen !== false,
        autoCaptureGroups: loadedSettings?.autoCaptureGroups !== false,
      };
      setSettings(normalizedSettings);
      setAutoSendOnGreen(normalizedSettings.autoSendOnGreen !== false);
      if (loadedWa && typeof loadedWa === 'object' && 'status' in loadedWa) {
        setWaState((prev) => {
          const liveHost = hostBaileysRef.current;
          // Never regress from live WebSocket connected state to a stale HTTP snapshot
          if (liveHost?.connected && loadedWa.status !== 'connected') {
            const merged = mapHostBaileysToWhatsAppState(liveHost, loadedWa);
            waStateRef.current = merged;
            return merged;
          }
          const next = {
            ...loadedWa,
            persistenceBackend: loadedWa.persistenceBackend || prev?.persistenceBackend,
          };
          waStateRef.current = next;
          return next;
        });
      }
      setDispatchProgress({
        ...EMPTY_PROGRESS,
        ...(loadedDispatch && typeof loadedDispatch === 'object' ? loadedDispatch : {}),
        logs: Array.isArray(loadedDispatch?.logs) ? loadedDispatch.logs : [],
      });
      if (loadedHealth && typeof loadedHealth === 'object' && 'ok' in loadedHealth) {
        setHealth(loadedHealth);
      }
    } catch (err) {
      if ((err as { status?: number })?.status === 401) {
        onUnauthorizedRef.current?.();
        return;
      }
      setBatchError(
        err instanceof Error
          ? err.message
          : 'No se pudo cargar el módulo de guías.'
      );
    }
  }, [refreshHistory, syncGroupInbox]);

  useEffect(() => {
    void loadModuleData();
  }, [loadModuleData]);

  // Lightweight visibility-aware polling for WhatsApp Group Inbox, Pending Review & WhatsApp recovery
  useEffect(() => {
    if (!isVisible) return;
    void syncGroupInbox(false);
    if (waStateRef.current?.status !== 'connected') {
      void api
        .getWhatsAppStatus()
        .then((fresh) => {
          if (fresh && typeof fresh === 'object' && 'status' in fresh) {
            setWaState((prev) => {
              if (hostBaileysRef.current?.connected && fresh.status !== 'connected') {
                return mapHostBaileysToWhatsAppState(hostBaileysRef.current, fresh);
              }
              waStateRef.current = fresh;
              return fresh;
            });
          }
        })
        .catch(() => {});
    }
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void syncGroupInbox(false);
        if (waStateRef.current?.status !== 'connected') {
          void api
            .getWhatsAppStatus()
            .then((fresh) => {
              if (fresh && typeof fresh === 'object' && 'status' in fresh) {
                setWaState((prev) => {
                  if (hostBaileysRef.current?.connected && fresh.status !== 'connected') {
                    return mapHostBaileysToWhatsAppState(hostBaileysRef.current, fresh);
                  }
                  waStateRef.current = fresh;
                  return fresh;
                });
              }
            })
            .catch(() => {});
        }
      }
    }, 5000);
    return () => window.clearInterval(timer);
  }, [syncGroupInbox, isVisible]);

  useEffect(() => {
    setGuides((prev) =>
      prev.length > 0
        ? evaluateBatch(prev, settings.blacklistPhones, alreadySentSet)
        : prev
    );
  }, [settings.blacklistPhones, alreadySentSet]);

  useEffect(() => {
    if (dispatchProgress.state !== 'running') return;
    const timer = window.setInterval(async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const prog = await api.getDispatchStatus();
        setDispatchProgress({
          ...EMPTY_PROGRESS,
          ...prog,
          logs: Array.isArray(prog?.logs) ? prog.logs : [],
        });
        if (Array.isArray(prog?.logs) && prog.logs.length > 0) {
          const sentTrackings = new Set(
            prog.logs
              .filter(
                (l) =>
                  l.outcome === 'sent' &&
                  l.trackingNumber &&
                  l.trackingNumber !== '-'
              )
              .map((l) => l.trackingNumber)
          );
          const failedByTracking = new Map<string, string>();
          for (const logItem of prog.logs) {
            if (
              logItem.outcome === 'failed' &&
              logItem.trackingNumber &&
              logItem.trackingNumber !== '-'
            ) {
              failedByTracking.set(
                logItem.trackingNumber,
                logItem.detail || 'Error al enviar por WhatsApp.'
              );
            }
          }

          if (sentTrackings.size > 0 || failedByTracking.size > 0) {
            setGuides((prev) => {
              const updated = prev.map((g) => {
                if (
                  g.trackingNumber &&
                  sentTrackings.has(g.trackingNumber) &&
                  g.dispatchStatus !== 'sent'
                ) {
                  return {
                    ...g,
                    dispatchStatus: 'sent' as const,
                    needsManualReview: false,
                    selectedForDispatch: false,
                    orderSyncStatus: g.matchedOrderId
                      ? ('updated' as const)
                      : g.orderSyncStatus,
                  };
                }
                const failReason = g.trackingNumber
                  ? failedByTracking.get(g.trackingNumber)
                  : undefined;
                if (failReason && g.dispatchStatus !== 'sent') {
                  const mergedIssues = g.issues.includes(failReason)
                    ? g.issues
                    : [failReason, ...g.issues].slice(0, 4);
                  return {
                    ...g,
                    dispatchStatus: 'failed' as const,
                    needsManualReview: true,
                    selectedForDispatch: false,
                    manuallyVerified: false,
                    issues: mergedIssues,
                  };
                }
                return g;
              });
              const evaluated = evaluateBatch(
                updated,
                settingsRef.current.blacklistPhones,
                alreadySentSetRef.current
              );
              guidesRef.current = evaluated;
              return evaluated;
            });
          }
        }
        if (prog.state !== 'running') {
          await Promise.all([refreshHistory(), syncGroupInbox(true)]);
        }
      } catch {
        // transient polling failure
      }
    }, 1500);
    return () => window.clearInterval(timer);
  }, [dispatchProgress.state, refreshHistory, syncGroupInbox]);

  const handleToggleAutoSend = async (enabled: boolean) => {
    setAutoSendOnGreen(enabled);
    setSettings((prev) => ({ ...prev, autoSendOnGreen: enabled }));
    try {
      const saved = await api.saveSettings({ autoSendOnGreen: enabled });
      setSettings((prev) => ({
        ...prev,
        ...saved,
        blacklistPhones: Array.isArray(saved?.blacklistPhones)
          ? saved.blacklistPhones
          : prev.blacklistPhones,
      }));
    } catch {
      // Keep optimistic toggle; next save syncs
    }
  };

  const handleFilesSelected = async (files: File[]) => {
    setBatchError(null);
    const remainingCapacity = Math.max(0, 100 - guidesRef.current.length);
    const slice = files.slice(0, remainingCapacity);
    if (slice.length === 0) {
      setBatchError('El lote alcanzó el máximo de 100 fotos.');
      return;
    }

    analysisAbortRef.current = false;
    setAnalyzingBatch(true);
    setAnalysisProgress({
      active: true,
      total: slice.length,
      completed: 0,
      currentFile: 'Optimizando imágenes...',
      phase: 'pass1',
    });

    try {
      const preparedList = await Promise.all(
        slice.map(async (file, idx) => {
          const prepared = await prepareGuideImage(file);
          const id = `guide-${Date.now()}-${idx}-${Math.random()
            .toString(36)
            .slice(2, 6)}`;
          const placeholder: GuideItem = {
            id,
            fileName: file.name,
            imageUrl: prepared.dispatchDataUrl,
            ocrImageUrl: prepared.ocrDataUrl,
            mimeType: prepared.mimeType,
            firstName: '',
            lastName: '',
            phoneRaw: '',
            phoneNormalized: '',
            courier: 'OTRO',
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
          };
          return placeholder;
        })
      );

      setGuides((prev) => {
        const merged = [...prev, ...preparedList];
        guidesRef.current = merged;
        return merged;
      });

      const analyzeItemOnce = async (
        item: GuideItem,
        retryPass: boolean
      ): Promise<{ ok: boolean; error?: string }> => {
        if (editedGuideIdsRef.current.has(item.id)) return { ok: true };
        setAnalysisProgress((prev) => ({ ...prev, currentFile: item.fileName }));
        setGuides((prev) => {
          const next = prev.map((g) =>
            g.id === item.id ? { ...g, analysisState: 'analyzing' as const } : g
          );
          guidesRef.current = next;
          return next;
        });

        try {
          const res = await api.analyzeSingleImage(
            item.ocrImageUrl || item.imageUrl,
            item.mimeType,
            retryPass
          );
          if (editedGuideIdsRef.current.has(item.id)) return { ok: true };

          if (res.ok && res.data) {
            const d = res.data;
            const updatedRow: GuideItem = {
              ...item,
              firstName: d.firstName,
              lastName: d.lastName,
              cedula: d.cedula,
              phoneRaw: d.phoneRaw,
              phoneNormalized: d.phoneNormalized,
              courier: d.courier,
              trackingNumber: d.trackingNumber,
              destination: d.destination,
              confidence: d.confidence,
              manuallyVerified: false,
              selectedForDispatch: true,
              analysisState: 'done',
              analysisError: undefined,
              ocrDurationMs: d.durationMs,
              modelUsed: d.modelUsed,
              reviewAttempts: retryPass ? 2 : 1,
            };

            const snapshotBatch = guidesRef.current.map((g) =>
              g.id === item.id ? updatedRow : g
            );
            const evalRes = evaluateGuideItem(updatedRow, {
              blacklist: settingsRef.current.blacklistPhones,
              batchItems: snapshotBatch.map((it) => ({
                id: it.id,
                trackingNumber: it.trackingNumber,
                phoneNormalized: it.phoneNormalized || it.phoneRaw,
              })),
              alreadySentTrackingNumbers: alreadySentSetRef.current,
            });

            let queuedForAutoSend = false;
            const isWhatsAppConnectedNow =
              waStateRef.current?.status === 'connected' ||
              Boolean(hostBaileysRef.current?.connected);
            if (
              autoSendRef.current &&
              !analysisAbortRef.current &&
              evalRes.status === 'green' &&
              evalRes.canDispatch &&
              isWhatsAppConnectedNow
            ) {
              try {
                const enqueueRes = await api.enqueueOneDispatch({
                  id: updatedRow.id,
                  firstName: updatedRow.firstName,
                  lastName: updatedRow.lastName,
                  cedula: updatedRow.cedula,
                  phoneNormalized: evalRes.phoneNormalized,
                  courier: updatedRow.courier,
                  trackingNumber:
                    evalRes.trackingCleaned || updatedRow.trackingNumber,
                  destination: updatedRow.destination,
                  imageUrl: updatedRow.imageUrl,
                  mimeType: updatedRow.mimeType,
                  matchedOrderId: updatedRow.matchedOrderId,
                  matchedOrderCode: updatedRow.matchedOrderCode,
                });
                if (enqueueRes.enqueued) {
                  queuedForAutoSend = true;
                  setDispatchProgress(enqueueRes.progress);
                }
              } catch {
                // fallback to manual green
              }
            }

            setGuides((prev) => {
              const next = prev.map((g) =>
                g.id === item.id
                  ? {
                      ...updatedRow,
                      dispatchStatus: queuedForAutoSend
                        ? ('queued' as const)
                        : g.dispatchStatus === 'sent'
                        ? ('sent' as const)
                        : ('idle' as const),
                      selectedForDispatch: !queuedForAutoSend,
                    }
                  : g
              );
              const evaluated = evaluateBatch(
                next,
                settingsRef.current.blacklistPhones,
                alreadySentSetRef.current
              );
              guidesRef.current = evaluated;
              return evaluated;
            });
            return { ok: true };
          }
          throw new Error(res.error || 'No se pudo leer esta guía.');
        } catch (err) {
          const msg =
            err instanceof Error ? err.message : 'Error leyendo guía con Gemini.';
          if (!editedGuideIdsRef.current.has(item.id)) {
            setGuides((prev) => {
              const next = prev.map((g) =>
                g.id === item.id
                  ? {
                      ...g,
                      analysisState: 'error' as const,
                      analysisError: msg,
                      selectedForDispatch: false,
                      reviewAttempts: retryPass ? 2 : 1,
                    }
                  : g
              );
              const evaluated = evaluateBatch(
                next,
                settingsRef.current.blacklistPhones,
                alreadySentSetRef.current
              );
              guidesRef.current = evaluated;
              return evaluated;
            });
          }
          return { ok: false, error: msg };
        } finally {
          setAnalysisProgress((prev) => ({
            ...prev,
            completed: prev.completed + 1,
          }));
        }
      };

      const runConcurrentQueue = async (
        itemsToProcess: GuideItem[],
        retryPass: boolean
      ) => {
        const queue = [...itemsToProcess];
        const workers = Array.from({ length: Math.min(2, queue.length) }, async () => {
          while (queue.length > 0 && !analysisAbortRef.current) {
            const current = queue.shift();
            if (!current) break;
            await analyzeItemOnce(current, retryPass);
          }
        });
        await Promise.all(workers);
      };

      await runConcurrentQueue(preparedList, false);

      if (!analysisAbortRef.current) {
        const currentById = new Map(guidesRef.current.map((g) => [g.id, g]));
        const needsRetry = preparedList.filter((item) => {
          if (editedGuideIdsRef.current.has(item.id)) return false;
          const cur = currentById.get(item.id);
          return (
            cur &&
            (cur.analysisState === 'error' ||
              cur.status !== 'green' ||
              (!cur.trackingNumber && !cur.phoneNormalized))
          );
        });

        if (needsRetry.length > 0) {
          setAnalysisProgress({
            active: true,
            total: needsRetry.length,
            completed: 0,
            currentFile: `Re-verificando ${needsRetry.length} guías pendientes...`,
            phase: 'retry',
          });
          await runConcurrentQueue(needsRetry, true);
        }
      }

      if (!analysisAbortRef.current) {
        await syncOrderMatchesForGuides(guidesRef.current);
      }
    } catch (err) {
      setBatchError(
        err instanceof Error ? err.message : 'Error analizando el lote.'
      );
    } finally {
      setAnalyzingBatch(false);
      setAnalysisProgress((prev) => ({
        ...prev,
        active: false,
        currentFile: null,
      }));
    }
  };

  const handleLoadSampleBatch = () => {
    setBatchError(null);
    const sample = buildSampleBatch();
    const evaluated = evaluateBatch(
      sample,
      settings.blacklistPhones,
      alreadySentSet
    );
    setGuides((prev) => {
      const pendingOnly = prev.filter((g) => g.needsManualReview);
      const merged = [...pendingOnly, ...evaluated];
      guidesRef.current = merged;
      return merged;
    });
    void syncOrderMatchesForGuides(evaluated);
  };

  const handleUpdateGuide = (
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
      >
    >
  ) => {
    editedGuideIdsRef.current.add(id);
    const phoneChanged =
      patch.phoneRaw !== undefined || patch.phoneNormalized !== undefined;

    if (id.startsWith('grp-')) {
      void api.updatePendingReviewItem(id, patch).catch(() => {});
    }

    setGuides((prev) => {
      const updated = prev.map((g) => {
        if (g.id !== id) return g;
        const prevPhone = normalizeVenezuelanPhone(g.phoneNormalized || g.phoneRaw).normalized;
        const nextRow: GuideItem = { ...g, ...patch };
        if (phoneChanged) {
          const nextPhone = normalizeVenezuelanPhone(
            nextRow.phoneNormalized || nextRow.phoneRaw
          ).normalized;
          if (nextPhone !== prevPhone) {
            nextRow.dispatchStatus = 'idle';
            nextRow.issues = (g.issues || []).filter((iss) => !isPermanentNoWhatsAppError(iss));
          }
        }
        if (patch.manuallyVerified === true && g.analysisState === 'error') {
          nextRow.analysisState = 'done';
          nextRow.analysisError = undefined;
        }
        return nextRow;
      });
      const evaluated = evaluateBatch(
        updated,
        settings.blacklistPhones,
        alreadySentSet
      );
      guidesRef.current = evaluated;
      if (phoneChanged) {
        const changedItem = evaluated.find((it) => it.id === id);
        if (changedItem) void syncOrderMatchesForGuides([changedItem]);
      }
      return evaluated;
    });
  };

  const handleRemoveGuide = (id: string) => {
    editedGuideIdsRef.current.delete(id);
    if (id.startsWith('grp-')) {
      void api.deletePendingReviewItem(id).catch(() => {});
    }
    setGuides((prev) => {
      const filtered = prev.filter((g) => g.id !== id);
      const evaluated = evaluateBatch(
        filtered,
        settings.blacklistPhones,
        alreadySentSet
      );
      guidesRef.current = evaluated;
      return evaluated;
    });
    if (previewGuideId === id) setPreviewGuideId(null);
  };

  const handleClearBatch = () => {
    void api.clearGroupInbox().catch(() => {});
    setGuides((prev) => {
      // Keep persisted manual review items safe when clearing the active batch table
      const remaining = prev.filter((g) => g.needsManualReview);
      guidesRef.current = remaining;
      return remaining;
    });
    setPreviewGuideId(null);
    setBatchError(null);
  };

  const handleReanalyzeOne = async (id: string) => {
    const target = guides.find((g) => g.id === id);
    if (!target) return;
    setReanalyzingId(id);
    setBatchError(null);
    try {
      let imageDataUrl = target.imageUrl;
      if (!imageDataUrl.startsWith('data:')) {
        const resp = await fetch(imageDataUrl);
        const blob = await resp.blob();
        imageDataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(new Error('No se pudo leer la imagen.'));
          reader.readAsDataURL(blob);
        });
      }
      const res = await api.analyzeSingleImage(
        imageDataUrl,
        target.mimeType || 'image/jpeg',
        true
      );
      if (res.ok && res.data) {
        const d = res.data;
        if (id.startsWith('grp-')) {
          void api
            .updatePendingReviewItem(id, {
              firstName: d.firstName,
              lastName: d.lastName,
              phoneRaw: d.phoneRaw,
              phoneNormalized: d.phoneNormalized,
              courier: d.courier,
              trackingNumber: d.trackingNumber,
              destination: d.destination,
            })
            .catch(() => {});
        }
        setGuides((prev) => {
          const updated = prev.map((g) =>
            g.id === id
              ? {
                  ...g,
                  firstName: d.firstName,
                  lastName: d.lastName,
                  cedula: d.cedula,
                  phoneRaw: d.phoneRaw,
                  phoneNormalized: d.phoneNormalized,
                  courier: d.courier,
                  trackingNumber: d.trackingNumber,
                  destination: d.destination,
                  confidence: d.confidence,
                  ocrDurationMs: d.durationMs,
                  modelUsed: d.modelUsed,
                  manuallyVerified: false,
                  selectedForDispatch: true,
                  analysisState: 'done' as const,
                  analysisError: undefined,
                }
              : g
          );
          const evaluated = evaluateBatch(
            updated,
            settings.blacklistPhones,
            alreadySentSet
          );
          guidesRef.current = evaluated;
          const refreshed = evaluated.find((it) => it.id === id);
          if (refreshed) void syncOrderMatchesForGuides([refreshed]);
          return evaluated;
        });
      }
    } catch (err) {
      setBatchError(
        err instanceof Error ? err.message : 'Error re-analizando guía.'
      );
    } finally {
      setReanalyzingId(null);
    }
  };

  const handleRetryAllFailed = async () => {
    if (retryingFailed || analyzingBatch) return;
    const failedTargets = batchWorkspaceGuides.filter(
      (g) => g.analysisState === 'error'
    );
    if (failedTargets.length === 0) return;

    setRetryingFailed(true);
    setBatchError(null);
    try {
      for (const target of failedTargets) {
        await handleReanalyzeOne(target.id);
      }
    } finally {
      setRetryingFailed(false);
    }
  };

  const dispatchEntries = async (selected: GuideItem[]) => {
    if (startingDispatchRef.current) return;
    setBatchError(null);
    if (selected.length === 0) {
      setBatchError('Selecciona al menos una guía en verde para enviar.');
      return;
    }

    startingDispatchRef.current = true;
    setStartingDispatch(true);
    try {
      const res = await api.startDispatch(
        selected.map((g) => ({
          id: g.id,
          firstName: g.firstName,
          lastName: g.lastName,
          cedula: g.cedula,
          phoneNormalized: g.phoneNormalized,
          courier: g.courier,
          trackingNumber: g.trackingNumber,
          destination: g.destination,
          imageUrl: g.imageUrl,
          mimeType: g.mimeType,
          matchedOrderId: g.matchedOrderId,
          matchedOrderCode: g.matchedOrderCode,
        }))
      );
      setDispatchProgress(res.progress);
      if (res.started) {
        const sentIds = new Set(selected.map((g) => g.id));
        setGuides((prev) => {
          const updated = prev.map((g) =>
            sentIds.has(g.id)
              ? {
                  ...g,
                  dispatchStatus: 'queued' as const,
                  selectedForDispatch: false,
                }
              : g
          );
          guidesRef.current = updated;
          return updated;
        });
      } else if (res.error) {
        setBatchError(res.error);
      }
    } catch (err) {
      setBatchError(
        err instanceof Error ? err.message : 'No se pudo iniciar el envío.'
      );
    } finally {
      startingDispatchRef.current = false;
      setStartingDispatch(false);
    }
  };

  const handleStartDispatch = async () => {
    const selected = batchWorkspaceGuides.filter(
      (g) =>
        g.analysisState === 'done' &&
        g.status === 'green' &&
        g.selectedForDispatch &&
        g.dispatchStatus !== 'queued' &&
        g.dispatchStatus !== 'sent'
    );
    await dispatchEntries(selected);
  };

  const handleDispatchOnePending = async (guide: GuideItem) => {
    setDispatchingPendingId(guide.id);
    try {
      await dispatchEntries([guide]);
    } finally {
      setDispatchingPendingId(null);
    }
  };

  const handleDispatchAllPendingApproved = async () => {
    const approved = pendingReviewItems.filter(
      (g) => g.status === 'green' && g.dispatchStatus !== 'queued' && g.dispatchStatus !== 'sent'
    );
    await dispatchEntries(approved);
  };

  const handleCancelDispatch = async () => {
    if (cancellingDispatch) return;
    setCancellingDispatch(true);
    try {
      const prog = await api.cancelDispatch();
      setDispatchProgress(prog);
      setGuides((prev) => {
        const updated = prev.map((g) =>
          g.dispatchStatus === 'queued'
            ? { ...g, dispatchStatus: 'idle' as const, selectedForDispatch: true }
            : g
        );
        guidesRef.current = updated;
        return updated;
      });
    } finally {
      setCancellingDispatch(false);
    }
  };

  const activeGuideForModal = useMemo(
    () => guides.find((g) => g.id === previewGuideId) ?? null,
    [guides, previewGuideId]
  );

  return (
    <div className="space-y-6 max-w-6xl mx-auto">
      {/* Compact embedded sub-navigation bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-obsidian-800 pb-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: 'batch', label: 'Despacho en Lote', icon: FileSpreadsheet, badge: 0 },
              {
                id: 'pending',
                label: 'Pendientes de Revisión',
                icon: ClipboardCheck,
                badge: pendingReviewItems.length,
              },
              { id: 'history', label: 'Historial de Guías', icon: History, badge: 0 },
              ...(allowSettings
                ? ([{ id: 'settings', label: 'Configuración', icon: SettingsIcon, badge: 0 }] as const)
                : []),
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-blue-700 text-white dark:bg-gold-500 dark:text-obsidian-950 shadow-xs'
                    : 'text-slate-600 dark:text-stone-300 hover:bg-slate-100 dark:hover:bg-obsidian-850 hover:text-slate-900 dark:hover:text-stone-100'
                }`}
              >
                <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{tab.label}</span>
                {tab.badge > 0 && (
                  <span
                    className={`ml-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-bold font-mono tabular-nums ${
                      active
                        ? 'bg-white/20 text-white dark:bg-obsidian-950/20 dark:text-obsidian-950'
                        : 'bg-amber-100 text-amber-800 border border-amber-300 dark:bg-gold-950/60 dark:text-gold-300 dark:border-gold-500/40'
                    }`}
                  >
                    {tab.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {allowSettings && (
            <ModuleVerifyRunButton
              moduleId="guias"
              onVerified={() => void loadModuleData()}
              onUnauthorized={onUnauthorized}
            />
          )}

          <span
            className={`inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-full border ${
              waState?.status === 'connected'
                ? 'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800'
                : 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-gold-950/50 dark:text-gold-300 dark:border-gold-500/40'
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                waState?.status === 'connected' ? 'bg-emerald-600 dark:bg-emerald-400' : 'bg-amber-500 dark:bg-gold-400'
              }`}
            />
            {waState?.status === 'connected'
              ? `WhatsApp ${waState.connectedPhone || 'activo'}`
              : 'WhatsApp desconectado'}
          </span>

          <button
            type="button"
            onClick={() => void loadModuleData()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:text-stone-300 bg-white dark:bg-obsidian-900 border border-slate-200 dark:border-obsidian-700 rounded-lg hover:bg-slate-50 dark:hover:bg-obsidian-850 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Actualizar</span>
          </button>
        </div>
      </div>

      {activeTab === 'batch' && (
        <BatchWorkspace
          guides={batchWorkspaceGuides}
          settings={settings}
          waState={waState}
          dispatchProgress={dispatchProgress}
          analyzingBatch={analyzingBatch}
          analysisProgress={analysisProgress}
          autoSendOnGreen={autoSendOnGreen}
          reanalyzingId={reanalyzingId}
          retryingFailed={retryingFailed}
          onRetryAllFailed={() => void handleRetryAllFailed()}
          errorBanner={batchError}
          onDismissError={() => setBatchError(null)}
          onToggleAutoSend={(enabled) => void handleToggleAutoSend(enabled)}
          onCancelAnalysis={() => {
            analysisAbortRef.current = true;
            setAnalysisProgress((p) => ({ ...p, active: false, currentFile: null }));
            setAnalyzingBatch(false);
          }}
          onFilesSelected={handleFilesSelected}
          onLoadSampleBatch={handleLoadSampleBatch}
          onUpdateGuide={handleUpdateGuide}
          onRemoveGuide={handleRemoveGuide}
          onClearBatch={handleClearBatch}
          onOpenPreview={(g) => setPreviewGuideId(g.id)}
          onReanalyzeOne={handleReanalyzeOne}
          onStartDispatch={handleStartDispatch}
          onCancelDispatch={handleCancelDispatch}
          onResetDispatch={async () => {
            const prog = await api.resetDispatch().catch(() => EMPTY_PROGRESS);
            setDispatchProgress(prog);
          }}
          startingDispatch={startingDispatch}
          cancellingDispatch={cancellingDispatch}
          allowSettings={allowSettings}
          onGoToWhatsApp={() => {
            if (!allowSettings) return;
            if (onNavigateToHostWhatsApp) {
              onNavigateToHostWhatsApp();
            } else {
              setActiveTab('settings');
            }
          }}
        />
      )}

      {activeTab === 'pending' && (
        <PendingReviewPanel
          items={pendingReviewItems}
          waState={waState}
          reanalyzingId={reanalyzingId}
          dispatchingId={dispatchingPendingId}
          startingBatchDispatch={startingDispatch}
          onUpdateItem={handleUpdateGuide}
          onOpenPreview={(g) => setPreviewGuideId(g.id)}
          onReanalyzeOne={handleReanalyzeOne}
          onDispatchOne={(g) => void handleDispatchOnePending(g)}
          onDispatchAllApproved={() => void handleDispatchAllPendingApproved()}
          onRemoveOne={handleRemoveGuide}
          onGoToWhatsApp={() => {
            if (!allowSettings) return;
            if (onNavigateToHostWhatsApp) {
              onNavigateToHostWhatsApp();
            } else {
              setActiveTab('settings');
            }
          }}
        />
      )}

      {activeTab === 'history' && (
        <HistoryPanel
          records={historyRecords}
          loading={historyLoading}
          dateFilter={historyDateFilter}
          courierFilter={historyCourierFilter}
          statusFilter={historyStatusFilter}
          onChangeDate={setHistoryDateFilter}
          onChangeCourier={setHistoryCourierFilter}
          onChangeStatus={setHistoryStatusFilter}
          onRetryOne={async (id) => {
            await api.retryHistoryItem(id).catch(() => {});
            await refreshHistory();
          }}
          onRetryAllFailed={async () => {
            await api.retryAllFailedHistory(historyDateFilter || undefined);
            await refreshHistory();
          }}
          onDeleteOne={async (id) => {
            await api.deleteHistoryItem(id);
            await refreshHistory();
          }}
        />
      )}

      {allowSettings && activeTab === 'settings' && (
        <SettingsPanel
          settings={settings}
          health={health}
          waState={waState}
          hideIntegrationKit={embedded}
          onSaveSettings={async (next) => {
            const saved = await api.saveSettings(next);
            const normalized: AppSettings = {
              ...INITIAL_SETTINGS,
              ...(saved && typeof saved === 'object' ? saved : {}),
              blacklistPhones: Array.isArray(saved?.blacklistPhones)
                ? saved.blacklistPhones
                : [],
              autoSendOnGreen: saved?.autoSendOnGreen !== false,
              autoCaptureGroups: saved?.autoCaptureGroups !== false,
            };
            setSettings(normalized);
            setAutoSendOnGreen(normalized.autoSendOnGreen !== false);
          }}
        />
      )}

      <ImagePreviewModal
        guide={activeGuideForModal}
        onClose={() => setPreviewGuideId(null)}
        onUpdateField={handleUpdateGuide}
        onReanalyze={handleReanalyzeOne}
        reanalyzing={
          Boolean(activeGuideForModal) &&
          reanalyzingId === activeGuideForModal?.id
        }
      />
    </div>
  );
}
