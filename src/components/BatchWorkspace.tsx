import React, { useRef, useState } from 'react';
import {
  UploadCloud,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  ZoomIn,
  Trash2,
  Send,
  Sparkles,
  Loader2,
  StopCircle,
  Check,
  ImageOff,
  FolderOpen,
  Zap,
  Clock,
  Radio,
} from 'lucide-react';
import type {
  AppSettings,
  CourierType,
  DispatchJobProgress,
  GuideItem,
  WhatsAppState,
} from '../types/guiabot';

export interface AnalysisProgressState {
  active: boolean;
  total: number;
  completed: number;
  currentFile: string | null;
  phase?: 'pass1' | 'retry';
}

interface BatchWorkspaceProps {
  guides: GuideItem[];
  settings: AppSettings;
  waState: WhatsAppState | null;
  dispatchProgress: DispatchJobProgress;
  analyzingBatch: boolean;
  analysisProgress: AnalysisProgressState;
  autoSendOnGreen: boolean;
  reanalyzingId: string | null;
  errorBanner: string | null;
  onDismissError: () => void;
  onToggleAutoSend: (enabled: boolean) => void;
  onCancelAnalysis: () => void;
  onFilesSelected: (files: File[]) => void;
  onLoadSampleBatch: () => void;
  onUpdateGuide: (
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
  ) => void;
  onRemoveGuide: (id: string) => void;
  onClearBatch: () => void;
  onOpenPreview: (guide: GuideItem) => void;
  onReanalyzeOne: (id: string) => void;
  onRetryAllFailed?: () => void;
  retryingFailed?: boolean;
  onStartDispatch: () => void;
  onCancelDispatch: () => void;
  onResetDispatch: () => void;
  startingDispatch?: boolean;
  cancellingDispatch?: boolean;
  allowSettings?: boolean;
  onGoToWhatsApp: () => void;
}

function GuideThumb({
  guide,
  onClick,
}: {
  guide: GuideItem;
  onClick: () => void;
}) {
  const [broken, setBroken] = useState(false);

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`Ampliar foto de guía ${guide.trackingNumber || guide.fileName}`}
      className="group relative w-11 h-14 rounded-md overflow-hidden border border-slate-200 dark:border-obsidian-700 bg-slate-100 dark:bg-obsidian-850 shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-emerald-600 dark:focus-visible:outline-gold-400"
    >
      {guide.imageUrl && !broken ? (
        <img
          src={guide.imageUrl}
          alt={`Miniatura de guía ${guide.fileName}`}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setBroken(true)}
          className="w-full h-full object-cover"
        />
      ) : (
        <div className="w-full h-full flex items-center justify-center text-slate-400 dark:text-stone-500">
          <ImageOff className="w-4 h-4" />
        </div>
      )}
      <span className="absolute inset-0 bg-slate-900/0 group-hover:bg-slate-900/45 transition-colors flex items-center justify-center">
        <ZoomIn className="w-4 h-4 text-white opacity-0 group-hover:opacity-100 transition-opacity" />
      </span>
    </button>
  );
}

export function BatchWorkspace({
  guides,
  settings,
  waState,
  dispatchProgress,
  analyzingBatch,
  analysisProgress,
  autoSendOnGreen,
  reanalyzingId,
  errorBanner,
  onDismissError,
  onToggleAutoSend,
  onCancelAnalysis,
  onFilesSelected,
  onLoadSampleBatch,
  onUpdateGuide,
  onRemoveGuide,
  onClearBatch,
  onOpenPreview,
  onReanalyzeOne,
  onRetryAllFailed,
  retryingFailed = false,
  onStartDispatch,
  onCancelDispatch,
  onResetDispatch,
  startingDispatch = false,
  cancellingDispatch = false,
  allowSettings = true,
  onGoToWhatsApp,
}: BatchWorkspaceProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [statusFilter, setStatusFilter] = useState<'all' | 'green' | 'yellow' | 'red'>(
    'all'
  );

  const greenCount = guides.filter(
    (g) => g.analysisState === 'done' && g.status === 'green'
  ).length;
  const yellowCount = guides.filter(
    (g) =>
      g.analysisState === 'done' && g.status === 'yellow'
  ).length;
  const redCount = guides.filter(
    (g) =>
      (g.analysisState === 'done' || g.analysisState === 'error') &&
      g.status === 'red'
  ).length;
  const failedOcrCount = guides.filter((g) => g.analysisState === 'error').length;
  const readySelectedCount = guides.filter(
    (g) =>
      g.analysisState === 'done' &&
      g.status === 'green' &&
      g.selectedForDispatch &&
      g.dispatchStatus !== 'queued' &&
      g.dispatchStatus !== 'sent'
  ).length;

  const filteredGuides =
    statusFilter === 'all'
      ? guides
      : guides.filter((g) => g.status === statusFilter);

  const blacklistPhones = Array.isArray(settings?.blacklistPhones)
    ? settings.blacklistPhones
    : [];
  const dispatchLogs = Array.isArray(dispatchProgress?.logs)
    ? dispatchProgress.logs
    : [];

  const isRunning = dispatchProgress.state === 'running';
  const progressPct =
    dispatchProgress.total > 0
      ? Math.round((dispatchProgress.processed / dispatchProgress.total) * 100)
      : 0;
  const analysisPct =
    analysisProgress.total > 0
      ? Math.round((analysisProgress.completed / analysisProgress.total) * 100)
      : 0;

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragActive(false);
    const dropped = Array.from(e.dataTransfer.files).filter((f) =>
      f.type.startsWith('image/')
    );
    if (dropped.length > 0) {
      onFilesSelected(dropped.slice(0, 100));
    }
  };

  const handleFileInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selected = e.target.files ? Array.from(e.target.files) : [];
    if (selected.length > 0) {
      onFilesSelected(selected.slice(0, 100));
    }
    e.target.value = '';
  };

  const toggleAllGreen = (checked: boolean) => {
    for (const g of guides) {
      if (
        g.analysisState === 'done' &&
        g.status === 'green' &&
        g.selectedForDispatch !== checked
      ) {
        onUpdateGuide(g.id, { selectedForDispatch: checked });
      }
    }
  };

  return (
    <div className="space-y-6">
      {/* Error notification */}
      {errorBanner && (
        <div
          role="alert"
          className="rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/35 px-4 py-3 text-sm text-red-900 dark:text-red-200 flex items-center justify-between gap-4"
        >
          <span>{errorBanner}</span>
          <button
            type="button"
            onClick={onDismissError}
            className="text-xs font-semibold text-red-800 dark:text-red-300 hover:underline shrink-0 cursor-pointer"
          >
            Cerrar
          </button>
        </div>
      )}

      {/* Live Streaming OCR Progress Bar */}
      {analysisProgress.active && analysisProgress.total > 0 && (
        <section
          aria-label="Progreso de análisis rápido con Gemini Flash Lite"
          className="bg-white dark:bg-obsidian-900 border border-emerald-200 dark:border-gold-500/40 rounded-xl p-4"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <Loader2 className="w-4 h-4 text-emerald-700 dark:text-gold-400 animate-spin shrink-0" />
              <div className="min-w-0">
                <div className="text-sm font-semibold text-slate-900 dark:text-stone-100">
                  {analysisProgress.phase === 'retry'
                    ? 'Re-verificando automáticamente guías pendientes ('
                    : 'Analizando guías en paralelo sin estancarse ('}
                  <span className="font-mono tabular-nums">
                    {analysisProgress.completed}/{analysisProgress.total}
                  </span>
                  )
                </div>
                <div className="text-xs text-slate-500 dark:text-stone-400 truncate">
                  {analysisProgress.currentFile
                    ? `Leyendo: ${analysisProgress.currentFile}`
                    : 'Preparando siguiente guía...'}
                  {autoSendOnGreen
                    ? ' · Las que pasen a Verde se envían solas por WhatsApp'
                    : ''}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={onCancelAnalysis}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-stone-200 bg-slate-100 dark:bg-obsidian-850 border border-slate-200 dark:border-obsidian-700 rounded-lg hover:bg-slate-200 dark:hover:bg-obsidian-800 cursor-pointer whitespace-nowrap shrink-0"
            >
              <StopCircle className="w-3.5 h-3.5" />
              <span>Detener análisis</span>
            </button>
          </div>
          <div className="mt-3 w-full h-2 bg-slate-100 dark:bg-obsidian-850 rounded-full overflow-hidden">
            <div
              className="h-full bg-emerald-600 dark:bg-gold-500 transition-all duration-300"
              style={{ width: `${analysisPct}%` }}
            />
          </div>
        </section>
      )}

      {/* Live Anti-Ban Dispatch Progress Bar */}
      {(isRunning ||
        dispatchProgress.state === 'completed' ||
        dispatchProgress.state === 'cancelled' ||
        dispatchProgress.state === 'error') &&
        dispatchProgress.total > 0 && (
          <section
            aria-label="Progreso de despacho en lote"
            className="bg-white dark:bg-obsidian-900 border border-slate-200 dark:border-obsidian-800 rounded-xl p-5"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-base font-semibold text-slate-900 dark:text-stone-100">
                  {isRunning
                    ? 'Despachando lote por WhatsApp Business'
                    : dispatchProgress.state === 'completed'
                    ? 'Lote despachado'
                    : dispatchProgress.state === 'error'
                    ? 'Despacho interrumpido por error'
                    : 'Despacho detenido por el operador'}
                </h2>
                <p className="mt-0.5 text-sm text-slate-600 dark:text-stone-400">
                  {isRunning && dispatchProgress.nextSendInSeconds > 0 ? (
                    <span>
                      Pausa anti-bloqueo activa: próximo envío en{' '}
                      <strong className="font-mono tabular-nums text-slate-900 dark:text-gold-300">
                        {dispatchProgress.nextSendInSeconds}s
                      </strong>
                    </span>
                  ) : isRunning && dispatchProgress.currentRecipient ? (
                    <span>
                      Verificando y enviando a{' '}
                      <strong className="text-slate-900 dark:text-stone-100">
                        {dispatchProgress.currentRecipient}
                      </strong>{' '}
                      · Guía{' '}
                      <span className="font-mono tabular-nums">
                        {dispatchProgress.currentTracking}
                      </span>
                    </span>
                  ) : (
                    <span>
                      Procesadas{' '}
                      <strong className="font-mono tabular-nums text-slate-900 dark:text-stone-100">
                        {dispatchProgress.processed}/{dispatchProgress.total}
                      </strong>{' '}
                      · Enviadas:{' '}
                      <strong className="font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                        {dispatchProgress.sent}
                      </strong>{' '}
                      · Fallidas:{' '}
                      <strong
                        className={`font-mono tabular-nums ${
                          dispatchProgress.failed > 0
                            ? 'text-red-700 dark:text-red-400'
                            : 'text-slate-500 dark:text-stone-400'
                        }`}
                      >
                        {dispatchProgress.failed}
                      </strong>
                    </span>
                  )}
                </p>
              </div>

              {isRunning ? (
                <button
                  type="button"
                  disabled={cancellingDispatch}
                  onClick={onCancelDispatch}
                  className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 rounded-lg hover:bg-red-100 dark:hover:bg-red-950/70 disabled:opacity-60 cursor-pointer whitespace-nowrap shrink-0"
                >
                  {cancellingDispatch ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <StopCircle className="w-4 h-4" />
                  )}
                  <span>{cancellingDispatch ? 'Deteniendo...' : 'Detener envío'}</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onResetDispatch}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-600 dark:text-stone-300 bg-slate-100 dark:bg-obsidian-850 border border-slate-200 dark:border-obsidian-700 rounded-lg hover:bg-slate-200 dark:hover:bg-obsidian-800 cursor-pointer whitespace-nowrap shrink-0"
                >
                  <span>Ocultar</span>
                </button>
              )}
            </div>

            <div className="mt-4">
              <div className="flex items-center justify-between text-xs text-slate-600 dark:text-stone-400 mb-1.5">
                <span>Avance del lote</span>
                <span className="font-mono font-medium tabular-nums">
                  {progressPct}% ({dispatchProgress.processed}/{dispatchProgress.total})
                </span>
              </div>
              <div className="w-full h-2.5 bg-slate-100 dark:bg-obsidian-850 rounded-full overflow-hidden">
                <div
                  className={`h-full transition-all duration-300 ${
                    dispatchProgress.state === 'cancelled'
                      ? 'bg-amber-500'
                      : 'bg-emerald-600 dark:bg-gold-500'
                  }`}
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            </div>

            {dispatchLogs.length > 0 && (
              <div className="mt-4 pt-3 border-t border-slate-100 dark:border-obsidian-800 max-h-28 overflow-y-auto space-y-1 text-xs">
                {dispatchLogs.slice(0, 6).map((log, i) => (
                  <div
                    key={`${log.at}-${i}`}
                    className="flex items-center justify-between gap-3 text-slate-600 dark:text-stone-400"
                  >
                    <span className="truncate">
                      <span
                        className={
                          log.outcome === 'sent'
                            ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                            : 'text-red-700 dark:text-red-400 font-medium'
                        }
                      >
                        {log.outcome === 'sent' ? 'Enviado' : 'Falló'}
                      </span>{' '}
                      · {log.recipient} ({log.trackingNumber}) — {log.detail}
                    </span>
                    <span className="font-mono text-slate-400 dark:text-stone-500 tabular-nums shrink-0">
                      {new Date(log.at).toLocaleTimeString('es-VE', {
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                      })}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

      {/* Upload Dropzone + Summary Strip */}
      <section className="bg-white dark:bg-obsidian-900 border border-slate-200 dark:border-obsidian-800 rounded-xl p-5">
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={handleDrop}
          className={`rounded-xl border-2 border-dashed transition-colors ${
            guides.length > 0 ? 'px-5 py-4' : 'px-6 py-8 text-center'
          } ${
            dragActive
              ? 'border-emerald-600 dark:border-gold-400 bg-emerald-50/60 dark:bg-gold-950/35'
              : 'border-slate-300 dark:border-obsidian-700 bg-slate-50/70 dark:bg-obsidian-850/70 hover:border-slate-400 dark:hover:border-gold-500/50'
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            multiple
            onChange={handleFileInput}
            className="hidden"
            aria-label="Seleccionar fotos de guías Zoom, MRW, Domesa y Tealca"
          />

          {guides.length === 0 ? (
            <>
              <div className="mx-auto w-11 h-11 rounded-lg bg-white dark:bg-obsidian-900 border border-slate-200 dark:border-obsidian-700 flex items-center justify-center text-emerald-700 dark:text-gold-400">
                {analyzingBatch ? (
                  <Loader2 className="w-5 h-5 animate-spin" />
                ) : (
                  <UploadCloud className="w-5 h-5" />
                )}
              </div>

              <h2 className="mt-3 font-display text-base font-semibold text-slate-900 dark:text-stone-100">
                {analyzingBatch
                  ? 'Analizando guías con Gemini Vision...'
                  : 'Arrastra hasta 100 fotos de guías Zoom, MRW, Domesa y Tealca'}
              </h2>
              <p className="mt-1 text-sm text-slate-600 dark:text-stone-400 max-w-xl mx-auto">
                Gemini Vision extrae solo los datos del destinatario, normaliza teléfonos a{' '}
                <span className="font-mono text-slate-800 dark:text-gold-300">+58</span> e ignora automáticamente{' '}
                <span className="font-mono text-slate-800 dark:text-gold-300 tabular-nums">
                  {blacklistPhones.length}
                </span>{' '}
                {blacklistPhones.length === 1
                  ? 'número de remitente en lista negra'
                  : 'números de remitente en lista negra'}
                .
              </p>

              <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
                <button
                  type="button"
                  disabled={analyzingBatch}
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-emerald-700 hover:bg-emerald-800 dark:bg-gold-500 dark:text-obsidian-950 dark:hover:bg-gold-400 rounded-lg disabled:opacity-60 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <FolderOpen className="w-4 h-4" />
                  <span>Seleccionar fotos (máx. 100)</span>
                </button>

                <button
                  type="button"
                  disabled={analyzingBatch}
                  onClick={onLoadSampleBatch}
                  className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-slate-700 dark:text-stone-200 bg-white dark:bg-obsidian-900 border border-slate-300 dark:border-obsidian-700 rounded-lg hover:bg-slate-100 dark:hover:bg-obsidian-800 disabled:opacity-60 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Sparkles className="w-4 h-4 text-emerald-700 dark:text-gold-400" />
                  <span>Cargar 4 guías de ejemplo</span>
                </button>
              </div>
            </>
          ) : (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-9 h-9 rounded-lg bg-white dark:bg-obsidian-900 border border-slate-200 dark:border-obsidian-700 flex items-center justify-center text-emerald-700 dark:text-gold-400 shrink-0">
                  {analyzingBatch ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <UploadCloud className="w-4 h-4" />
                  )}
                </div>
                <div className="min-w-0">
                  <div className="font-display text-sm font-semibold text-slate-900 dark:text-stone-100">
                    {analyzingBatch
                      ? 'Analizando fotos nuevas con Gemini Vision...'
                      : 'Arrastra más fotos de guías aquí para sumarlas al lote'}
                  </div>
                  <div className="text-xs text-slate-500 dark:text-stone-400">
                    Capacidad usada:{' '}
                    <span className="font-mono text-slate-700 dark:text-gold-300 tabular-nums">
                      {guides.length}/100
                    </span>{' '}
                    · Lista negra activa:{' '}
                    <span className="font-mono text-slate-700 dark:text-gold-300 tabular-nums">
                      {blacklistPhones.length}
                    </span>
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={analyzingBatch || guides.length >= 100}
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 dark:bg-gold-500 dark:text-obsidian-950 dark:hover:bg-gold-400 rounded-lg disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  <span>Agregar fotos</span>
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Active WhatsApp Group Auto-Capture Banner */}
        {settings.autoCaptureGroups &&
          (settings.zoomGroupJid ||
            settings.mrwGroupJid ||
            settings.domesaGroupJid ||
            settings.tealcaGroupJid) && (
            <div className="mt-4 pt-3.5 border-t border-slate-200 dark:border-obsidian-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs">
              <div className="flex items-center gap-2 text-slate-700 dark:text-stone-300 min-w-0">
                <Radio className="w-4 h-4 text-emerald-700 dark:text-gold-400 shrink-0" />
                <span className="truncate">
                  <strong className="font-semibold text-emerald-800 dark:text-gold-300">
                    Escuchando grupos en vivo:
                  </strong>{' '}
                  {[
                    settings.zoomGroupName,
                    settings.mrwGroupName,
                    settings.domesaGroupName,
                    settings.tealcaGroupName,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </div>
              {allowSettings && (
                <button
                  type="button"
                  onClick={onGoToWhatsApp}
                  className="text-xs font-medium text-emerald-800 dark:text-gold-400 hover:underline shrink-0 cursor-pointer self-start sm:self-auto"
                >
                  Configurar grupos
                </button>
              )}
            </div>
          )}

        {/* Streaming Pipeline Toggle: Analyze 1 -> Send 1 */}
        <div className="mt-4 pt-4 border-t border-slate-200 dark:border-obsidian-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <Zap
              className={`w-4 h-4 mt-0.5 shrink-0 ${
                autoSendOnGreen
                  ? 'text-emerald-700 dark:text-gold-400'
                  : 'text-slate-400 dark:text-stone-500'
              }`}
            />
            <div className="min-w-0">
              <div className="text-xs font-semibold text-slate-900 dark:text-stone-100">
                Modo Rápido: Analizar 1 → Enviar 1 automáticamente
              </div>
              <p className="text-xs text-slate-500 dark:text-stone-400">
                {autoSendOnGreen
                  ? 'Cada foto que salga Verde se envía por WhatsApp al instante con pausa anti-bloqueo. Las pendientes se re-verifican automáticamente al final del lote y se envían al pasar a Verde.'
                  : 'Lectura ágil sin estancarse (máx. 15s por foto): si alguna falla, sigue con las demás y al final del lote reintenta automáticamente las pendientes.'}
              </p>
            </div>
          </div>

          {allowSettings ? (
            <button
              type="button"
              role="switch"
              aria-checked={autoSendOnGreen}
              aria-label="Activar modo analizar una y enviar una automáticamente"
              onClick={() => onToggleAutoSend(!autoSendOnGreen)}
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                autoSendOnGreen
                  ? 'bg-emerald-700 dark:bg-gold-500'
                  : 'bg-slate-300 dark:bg-obsidian-700'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-white dark:bg-obsidian-950 transition-transform ${
                  autoSendOnGreen ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          ) : (
            <span
              className={`inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-semibold shrink-0 border ${
                autoSendOnGreen
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800'
                  : 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-obsidian-850 dark:text-stone-400 dark:border-obsidian-700'
              }`}
            >
              {autoSendOnGreen ? 'Automático activo' : 'Envío manual'}
            </span>
          )}
        </div>

        {/* Clean 4-column Traffic-Light Metrics Strip (no nested cards, hairline dividers) */}
        <div className="mt-4 pt-4 border-t border-slate-200 dark:border-obsidian-800 grid grid-cols-2 sm:grid-cols-4 gap-4 sm:divide-x sm:divide-slate-200 dark:sm:divide-obsidian-800">
          <div className="sm:pr-4">
            <div className="text-xs text-slate-500 dark:text-stone-400">Total en lote</div>
            <div className="mt-0.5 font-mono text-2xl font-semibold text-slate-900 dark:text-stone-100 tabular-nums">
              {guides.length}
            </div>
          </div>
          <div className="sm:px-4">
            <div className="text-xs text-emerald-700 dark:text-emerald-400 font-medium">
              Verde · Listas
            </div>
            <div className="mt-0.5 font-mono text-2xl font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">
              {greenCount}
            </div>
          </div>
          <div className="sm:px-4">
            <div className="text-xs text-amber-700 dark:text-gold-300 font-medium">
              Amarillo · Revisar
            </div>
            <div className="mt-0.5 font-mono text-2xl font-semibold text-amber-700 dark:text-gold-300 tabular-nums">
              {yellowCount}
            </div>
          </div>
          <div className="sm:pl-4">
            <div className="text-xs text-red-700 dark:text-red-400 font-medium">
              Rojo · Bloqueadas
            </div>
            <div className="mt-0.5 font-mono text-2xl font-semibold text-red-700 dark:text-red-400 tabular-nums">
              {redCount}
            </div>
          </div>
        </div>
      </section>

      {/* Review Table Section */}
      <section className="bg-white dark:bg-obsidian-900 border border-slate-200 dark:border-obsidian-800 rounded-xl overflow-hidden">
        {/* Table Toolbar */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-obsidian-800 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="font-display text-base font-semibold text-slate-900 dark:text-stone-100">
              Tabla de revisión con semáforo
            </h2>
            <div
              role="tablist"
              aria-label="Filtrar guías por semáforo"
              className="inline-flex items-center gap-1 p-1 bg-slate-100 dark:bg-obsidian-850 rounded-lg"
            >
              {(
                [
                  { id: 'all', label: `Todas (${guides.length})` },
                  { id: 'green', label: `Listas (${greenCount})` },
                  { id: 'yellow', label: `Revisar (${yellowCount})` },
                  { id: 'red', label: `Bloqueadas (${redCount})` },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={statusFilter === tab.id}
                  onClick={() => setStatusFilter(tab.id)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                    statusFilter === tab.id
                      ? 'bg-white dark:bg-obsidian-950 text-slate-900 dark:text-gold-300 shadow-xs'
                      : 'text-slate-600 dark:text-stone-400 hover:text-slate-900 dark:hover:text-stone-200'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {failedOcrCount > 0 && onRetryAllFailed && (
              <button
                type="button"
                disabled={retryingFailed || analyzingBatch || Boolean(reanalyzingId)}
                onClick={onRetryAllFailed}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-amber-800 dark:text-gold-200 bg-amber-50 dark:bg-gold-950/50 border border-amber-200 dark:border-gold-500/40 hover:bg-amber-100 dark:hover:bg-gold-950 rounded-lg disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
              >
                {retryingFailed ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5" />
                )}
                <span>
                  {retryingFailed
                    ? 'Releyendo fallidas...'
                    : `Reintentar ${failedOcrCount} ${failedOcrCount === 1 ? 'fallida' : 'fallidas'}`}
                </span>
              </button>
            )}

            {guides.length > 0 && (
              <button
                type="button"
                disabled={isRunning}
                onClick={onClearBatch}
                className="px-3 py-2 text-xs font-medium text-slate-600 dark:text-stone-400 hover:text-slate-900 dark:hover:text-stone-100 hover:bg-slate-100 dark:hover:bg-obsidian-850 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
              >
                Limpiar lote
              </button>
            )}

            {waState && waState.status !== 'connected' ? (
              allowSettings ? (
                <button
                  type="button"
                  onClick={onGoToWhatsApp}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-amber-900 dark:text-gold-200 bg-amber-100 dark:bg-gold-950/60 border border-amber-300 dark:border-gold-500/50 rounded-lg hover:bg-amber-200 dark:hover:bg-gold-950 active:scale-[0.98] transition-all cursor-pointer whitespace-nowrap"
                >
                  <span>Vincular WhatsApp QR para enviar</span>
                </button>
              ) : (
                <span className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-amber-900 dark:text-gold-200 bg-amber-50 dark:bg-gold-950/40 border border-amber-300 dark:border-gold-500/40 rounded-lg whitespace-nowrap">
                  WhatsApp desconectado · Avisar al administrador
                </span>
              )
            ) : (
              <button
                type="button"
                disabled={startingDispatch || readySelectedCount === 0}
                onClick={onStartDispatch}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 dark:bg-gold-500 dark:text-obsidian-950 dark:hover:bg-gold-400 rounded-lg disabled:opacity-50 disabled:cursor-not-allowed active:scale-[0.98] transition-all cursor-pointer whitespace-nowrap"
              >
                {startingDispatch ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Send className="w-3.5 h-3.5" />
                )}
                <span>
                  {startingDispatch
                    ? 'Iniciando envío...'
                    : isRunning
                    ? `Sumar ${readySelectedCount} a la cola`
                    : `Enviar ${readySelectedCount} ${
                        readySelectedCount === 1 ? 'guía aprobada' : 'guías aprobadas'
                      }`}
                </span>
              </button>
            )}
          </div>
        </div>

        {/* Empty State */}
        {guides.length === 0 ? (
          <div className="px-6 py-14 text-center">
            <p className="font-display text-base font-semibold text-slate-900 dark:text-stone-100">
              Aún no hay guías cargadas en este lote
            </p>
            <p className="mt-1 text-sm text-slate-500 dark:text-stone-400 max-w-md mx-auto">
              Sube las fotos de tus guías Zoom, MRW, Domesa y Tealca del cierre de las 6 PM o carga las
              4 guías de ejemplo para probar la validación de semáforo y el envío.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[920px]">
              <thead>
                <tr className="border-b border-slate-200 dark:border-obsidian-800 bg-slate-50 dark:bg-obsidian-850 text-xs font-medium text-slate-500 dark:text-stone-400">
                  <th className="py-2.5 pl-4 pr-1.5 w-9">
                    <input
                      type="checkbox"
                      aria-label="Seleccionar todas las guías verdes"
                      checked={greenCount > 0 && readySelectedCount === greenCount}
                      disabled={greenCount === 0}
                      onChange={(e) => toggleAllGreen(e.target.checked)}
                      className="w-4 h-4 rounded border-slate-300 dark:border-obsidian-700 text-emerald-700 dark:text-gold-500 focus:ring-emerald-600 dark:focus:ring-gold-400 cursor-pointer"
                    />
                  </th>
                  <th className="py-2.5 px-1.5 w-12">Foto</th>
                  <th className="py-2.5 px-2 w-40">Semáforo</th>
                  <th className="py-2.5 px-2">Destinatario</th>
                  <th className="py-2.5 px-2 w-32">WhatsApp (+58)</th>
                  <th className="py-2.5 px-2 w-22">Courier</th>
                  <th className="py-2.5 px-2 w-32">Nº Guía</th>
                  <th className="py-2.5 px-2 w-32">Destino</th>
                  <th className="py-2.5 pl-1.5 pr-4 w-32 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-obsidian-800 text-sm">
                {filteredGuides.map((guide) => {
                  const isPending = guide.analysisState === 'pending';
                  const isAnalyzing = guide.analysisState === 'analyzing';
                  const isBusyRow = isPending || isAnalyzing;
                  const isRed = !isBusyRow && guide.status === 'red';
                  const isYellow = !isBusyRow && guide.status === 'yellow';
                  const isGreen = !isBusyRow && guide.status === 'green';
                  const isRowLocked =
                    guide.dispatchStatus === 'queued' ||
                    guide.dispatchStatus === 'sent';

                  return (
                    <tr
                      key={guide.id}
                      className={`hover:bg-slate-50/80 dark:hover:bg-obsidian-850/70 transition-colors ${
                        isRed
                          ? 'bg-red-50/25 dark:bg-red-950/20'
                          : isYellow
                          ? 'bg-amber-50/25 dark:bg-amber-950/20'
                          : isAnalyzing
                          ? 'bg-emerald-50/20 dark:bg-gold-950/25'
                          : ''
                      }`}
                    >
                      <td className="py-2.5 pl-4 pr-1.5 align-middle">
                        <input
                          type="checkbox"
                          aria-label={`Seleccionar guía ${guide.trackingNumber || guide.fileName}`}
                          checked={guide.selectedForDispatch}
                          disabled={!isGreen || isRowLocked}
                          onChange={(e) =>
                            onUpdateGuide(guide.id, {
                              selectedForDispatch: e.target.checked,
                            })
                          }
                          className="w-4 h-4 rounded border-slate-300 dark:border-obsidian-700 text-emerald-700 dark:text-gold-500 focus:ring-emerald-600 dark:focus:ring-gold-400 disabled:opacity-40 cursor-pointer"
                        />
                      </td>

                      <td className="py-2.5 px-1.5 align-middle">
                        <GuideThumb
                          guide={guide}
                          onClick={() => onOpenPreview(guide)}
                        />
                      </td>

                      <td className="py-2.5 px-2 align-middle">
                        {isAnalyzing ? (
                          <div className="flex items-center gap-1.5 font-medium text-xs text-emerald-800 dark:text-gold-300 whitespace-nowrap">
                            <Loader2 className="w-4 h-4 text-emerald-600 dark:text-gold-400 animate-spin shrink-0" />
                            <span>Analizando...</span>
                          </div>
                        ) : isPending ? (
                          <div className="flex items-center gap-1.5 font-medium text-xs text-slate-500 dark:text-stone-400 whitespace-nowrap">
                            <Clock className="w-4 h-4 text-slate-400 dark:text-stone-500 shrink-0" />
                            <span>En cola</span>
                          </div>
                        ) : (
                          <>
                            <div className="flex items-center gap-1.5 font-medium text-xs whitespace-nowrap">
                              {isGreen && (
                                <>
                                  <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                                  <span className="text-emerald-800 dark:text-emerald-400">
                                    {guide.dispatchStatus === 'sent'
                                      ? 'Enviada por WA'
                                      : guide.dispatchStatus === 'queued'
                                      ? 'En envío WA'
                                      : 'Verde · Listo'}
                                  </span>
                                </>
                              )}
                              {isYellow && (
                                <>
                                  <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-gold-400 shrink-0" />
                                  <span className="text-amber-800 dark:text-gold-300">
                                    Amarillo · Revisar
                                  </span>
                                </>
                              )}
                              {isRed && (
                                <>
                                  <XCircle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" />
                                  <span className="text-red-800 dark:text-red-400">
                                    Rojo · Bloqueado
                                  </span>
                                </>
                              )}
                            </div>
                            {guide.issues.length > 0 ? (
                              <p
                                className={`mt-0.5 text-[11px] leading-snug max-w-[168px] ${
                                  isRed
                                    ? 'text-red-700 dark:text-red-300'
                                    : 'text-amber-700 dark:text-gold-300/90'
                                }`}
                              >
                                {guide.issues[0]}
                              </p>
                            ) : (
                              <p className="mt-0.5 text-[11px] text-slate-500 dark:text-stone-400 font-mono tabular-nums whitespace-nowrap">
                                OCR {Math.round(guide.confidence * 100)}%
                                {guide.ocrDurationMs
                                  ? ` · ${(guide.ocrDurationMs / 1000).toFixed(1)}s`
                                  : ''}
                                {guide.manuallyVerified ? ' · OK' : ''}
                              </p>
                            )}
                          </>
                        )}
                        {guide.sourceGroupName && (
                          <p className="mt-0.5 text-[11px] text-emerald-800/80 dark:text-gold-400/90 truncate max-w-[168px]">
                            Vía {guide.sourceGroupName}
                          </p>
                        )}
                        {guide.matchedOrderCode && (
                          <p
                            className={`mt-0.5 text-[11px] truncate max-w-[168px] font-mono tabular-nums ${
                              guide.dispatchStatus === 'sent'
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-slate-600 dark:text-gold-300/90'
                            }`}
                            title={`Pedido web ${guide.matchedOrderCode}${
                              guide.matchedOrderStatus ? ` (${guide.matchedOrderStatus})` : ''
                            }`}
                          >
                            Pedido {guide.matchedOrderCode} ·{' '}
                            {guide.dispatchStatus === 'sent'
                              ? 'Despachado'
                              : guide.matchedOrderStatus || 'Vinculado'}
                          </p>
                        )}
                      </td>

                      <td className="py-2.5 px-2 align-middle">
                        <div className="grid grid-cols-2 gap-1.5 min-w-[144px]">
                          <input
                            type="text"
                            aria-label={`Nombre destinatario ${guide.fileName}`}
                            value={guide.firstName}
                            disabled={isRowLocked}
                            placeholder="Nombre"
                            onChange={(e) =>
                              onUpdateGuide(guide.id, { firstName: e.target.value })
                            }
                            className="w-full min-w-0 rounded border border-slate-200 dark:border-obsidian-700 bg-white dark:bg-obsidian-850 px-2 py-1 text-xs text-slate-900 dark:text-stone-100 placeholder:text-slate-400 dark:placeholder:text-stone-500 focus:border-emerald-600 dark:focus:border-gold-400 focus:outline-none disabled:opacity-60"
                          />
                          <input
                            type="text"
                            aria-label={`Apellido destinatario ${guide.fileName}`}
                            value={guide.lastName}
                            disabled={isRowLocked}
                            placeholder="Apellido"
                            onChange={(e) =>
                              onUpdateGuide(guide.id, { lastName: e.target.value })
                            }
                            className="w-full min-w-0 rounded border border-slate-200 dark:border-obsidian-700 bg-white dark:bg-obsidian-850 px-2 py-1 text-xs text-slate-900 dark:text-stone-100 placeholder:text-slate-400 dark:placeholder:text-stone-500 focus:border-emerald-600 dark:focus:border-gold-400 focus:outline-none disabled:opacity-60"
                          />
                        </div>
                      </td>

                      <td className="py-2.5 px-2 align-middle">
                        <input
                          type="text"
                          aria-label={`Teléfono destinatario ${guide.fileName}`}
                          value={guide.phoneNormalized || guide.phoneRaw}
                          disabled={isRowLocked}
                          placeholder="+584141234567"
                          onChange={(e) =>
                            onUpdateGuide(guide.id, {
                              phoneRaw: e.target.value,
                              phoneNormalized: e.target.value,
                            })
                          }
                          className={`w-30 rounded border px-2 py-1 text-xs font-mono tabular-nums focus:outline-none disabled:opacity-60 ${
                            isRed &&
                            guide.issues.some((m) =>
                              m.toLowerCase().includes('teléfono')
                            )
                              ? 'border-red-400 dark:border-red-500/70 bg-red-50 dark:bg-red-950/40 text-red-900 dark:text-red-200 focus:border-red-600'
                              : 'border-slate-200 dark:border-obsidian-700 bg-white dark:bg-obsidian-850 text-slate-900 dark:text-stone-100 focus:border-emerald-600 dark:focus:border-gold-400'
                          }`}
                        />
                      </td>

                      <td className="py-2.5 px-2 align-middle">
                        <select
                          aria-label={`Empresa courier ${guide.fileName}`}
                          value={guide.courier}
                          disabled={isRowLocked}
                          onChange={(e) =>
                            onUpdateGuide(guide.id, {
                              courier: e.target.value as CourierType,
                            })
                          }
                          className="w-20 rounded border border-slate-200 dark:border-obsidian-700 bg-white dark:bg-obsidian-850 px-1.5 py-1 text-xs font-medium text-slate-900 dark:text-stone-100 focus:border-emerald-600 dark:focus:border-gold-400 focus:outline-none disabled:opacity-60"
                        >
                          <option value="ZOOM">ZOOM</option>
                          <option value="MRW">MRW</option>
                          <option value="DOMESA">DOMESA</option>
                          <option value="TEALCA">TEALCA</option>
                          <option value="OTRO">OTRO</option>
                        </select>
                      </td>

                      <td className="py-2.5 px-2 align-middle">
                        <input
                          type="text"
                          aria-label={`Número de guía ${guide.fileName}`}
                          value={guide.trackingNumber}
                          disabled={isRowLocked}
                          placeholder="10 dígitos Zoom"
                          onChange={(e) =>
                            onUpdateGuide(guide.id, {
                              trackingNumber: e.target.value,
                            })
                          }
                          className="w-30 rounded border border-slate-200 dark:border-obsidian-700 bg-white dark:bg-obsidian-850 px-2 py-1 text-xs font-mono tabular-nums text-slate-900 dark:text-stone-100 placeholder:text-slate-400 dark:placeholder:text-stone-500 focus:border-emerald-600 dark:focus:border-gold-400 focus:outline-none disabled:opacity-60"
                        />
                      </td>

                      <td className="py-2.5 px-2 align-middle">
                        <input
                          type="text"
                          aria-label={`Destino ${guide.fileName}`}
                          value={guide.destination}
                          disabled={isRowLocked}
                          placeholder="Ciudad / Agencia"
                          onChange={(e) =>
                            onUpdateGuide(guide.id, { destination: e.target.value })
                          }
                          className="w-28 rounded border border-slate-200 dark:border-obsidian-700 bg-white dark:bg-obsidian-850 px-2 py-1 text-xs text-slate-900 dark:text-stone-100 placeholder:text-slate-400 dark:placeholder:text-stone-500 focus:border-emerald-600 dark:focus:border-gold-400 focus:outline-none disabled:opacity-60"
                        />
                      </td>

                      <td className="py-2.5 pl-1.5 pr-4 align-middle text-right">
                        <div className="inline-flex items-center gap-1">
                          {(isYellow || isRed) && !isRowLocked && (
                            <button
                              type="button"
                              disabled={isBusyRow}
                              onClick={() =>
                                onUpdateGuide(guide.id, {
                                  manuallyVerified: true,
                                  selectedForDispatch: true,
                                })
                              }
                              title="Confiar en estos datos y aprobar (Listo)"
                              aria-label={`Marcar como listo guía ${guide.trackingNumber || guide.fileName}`}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-semibold text-emerald-700 dark:text-gold-300 bg-emerald-50 dark:bg-gold-950/60 border border-emerald-200 dark:border-gold-500/40 hover:bg-emerald-100 dark:hover:bg-gold-950 active:scale-[0.97] transition-all cursor-pointer whitespace-nowrap"
                            >
                              <Check className="w-3.5 h-3.5" />
                              <span>Listo</span>
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={isBusyRow || isRowLocked || reanalyzingId === guide.id}
                            onClick={() => onReanalyzeOne(guide.id)}
                            title="Re-analizar foto con Gemini Vision"
                            aria-label={`Re-analizar foto ${guide.fileName} con Gemini Vision`}
                            className="p-1.5 rounded-md text-slate-500 dark:text-stone-400 hover:text-emerald-700 dark:hover:text-gold-400 hover:bg-slate-100 dark:hover:bg-obsidian-850 disabled:opacity-40 cursor-pointer transition-colors"
                          >
                            {reanalyzingId === guide.id ? (
                              <Loader2 className="w-4 h-4 animate-spin" />
                            ) : (
                              <Sparkles className="w-4 h-4" />
                            )}
                          </button>
                          <button
                            type="button"
                            disabled={guide.dispatchStatus === 'queued'}
                            onClick={() => onRemoveGuide(guide.id)}
                            title="Eliminar del lote"
                            aria-label={`Eliminar guía ${guide.trackingNumber || guide.fileName}`}
                            className="p-1.5 rounded-md text-slate-500 dark:text-stone-400 hover:text-red-700 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 disabled:opacity-40 cursor-pointer transition-colors"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
