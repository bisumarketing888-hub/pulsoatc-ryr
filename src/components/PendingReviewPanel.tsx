import React, { useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ClipboardCheck,
  ImageOff,
  Loader2,
  Send,
  Sparkles,
  Trash2,
  XCircle,
  ZoomIn,
} from 'lucide-react';
import type { CourierType, GuideItem, WhatsAppState } from '../types/guiabot';

interface PendingReviewPanelProps {
  items: GuideItem[];
  waState: WhatsAppState | null;
  reanalyzingId: string | null;
  dispatchingId: string | null;
  startingBatchDispatch: boolean;
  onUpdateItem: (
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
  onOpenPreview: (guide: GuideItem) => void;
  onReanalyzeOne: (id: string) => void;
  onDispatchOne: (guide: GuideItem) => void;
  onDispatchAllApproved: () => void;
  onRemoveOne: (id: string) => void;
  onGoToWhatsApp: () => void;
}

function PendingThumb({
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
      aria-label={`Inspeccionar foto de guía pendiente ${guide.trackingNumber || guide.fileName}`}
      className="group relative w-12 h-16 rounded-lg overflow-hidden border border-slate-200 bg-slate-100 shrink-0 cursor-pointer"
    >
      {guide.imageUrl && !broken ? (
        <img
          src={guide.imageUrl}
          alt={guide.fileName}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setBroken(true)}
          className="w-full h-full object-cover"
        />
      ) : (
        <div className="w-full h-full flex items-center justify-center text-slate-400">
          <ImageOff className="w-4 h-4" />
        </div>
      )}
      <span className="absolute inset-0 bg-slate-900/0 group-hover:bg-slate-900/45 transition-colors flex items-center justify-center">
        <ZoomIn className="w-4 h-4 text-white opacity-0 group-hover:opacity-100 transition-opacity" />
      </span>
    </button>
  );
}

export function PendingReviewPanel({
  items,
  waState,
  reanalyzingId,
  dispatchingId,
  startingBatchDispatch,
  onUpdateItem,
  onOpenPreview,
  onReanalyzeOne,
  onDispatchOne,
  onDispatchAllApproved,
  onRemoveOne,
  onGoToWhatsApp,
}: PendingReviewPanelProps) {
  const approvedItems = items.filter(
    (g) => g.status === 'green' && g.dispatchStatus !== 'queued' && g.dispatchStatus !== 'sent'
  );
  const yellowCount = items.filter((g) => g.status === 'yellow').length;
  const redCount = items.filter((g) => g.status === 'red').length;
  const isWaConnected = waState?.status === 'connected';

  return (
    <div className="space-y-5">
      {/* Header Banner */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <ClipboardCheck className="w-4 h-4 text-amber-700" />
            <h2 className="text-base font-semibold text-slate-900">
              Pendientes de Revisión Manual (después de 2 revisiones automáticas)
            </h2>
          </div>
          <p className="text-xs text-slate-600 max-w-2xl leading-relaxed">
            Aquí se guardan automáticamente las guías que llegaron por los grupos de
            WhatsApp (incluso de noche o con tu PC apagada) y que tras 2 pasadas de
            Gemini Vision quedaron en <strong className="text-amber-800">Amarillo</strong> o{' '}
            <strong className="text-red-800">Rojo</strong>. Corrígelas, presiona{' '}
            <strong>Listo</strong> y envíalas por WhatsApp cuando quieras.
          </p>
          <div className="pt-1 flex flex-wrap items-center gap-3 text-xs font-mono tabular-nums">
            <span className="text-slate-700">Total: {items.length}</span>
            <span className="text-amber-700">Amarillas: {yellowCount}</span>
            <span className="text-red-700">Rojas: {redCount}</span>
            <span className="text-emerald-700">Aprobadas listas: {approvedItems.length}</span>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {!isWaConnected ? (
            <button
              type="button"
              onClick={onGoToWhatsApp}
              className="px-4 py-2 text-xs font-semibold text-amber-900 bg-amber-100 border border-amber-300 rounded-lg hover:bg-amber-200 cursor-pointer whitespace-nowrap"
            >
              Vincular WhatsApp QR para enviar
            </button>
          ) : (
            <button
              type="button"
              disabled={approvedItems.length === 0 || startingBatchDispatch}
              onClick={onDispatchAllApproved}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg disabled:opacity-50 cursor-pointer whitespace-nowrap"
            >
              {startingBatchDispatch ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Send className="w-3.5 h-3.5" />
              )}
              <span>
                Enviar {approvedItems.length}{' '}
                {approvedItems.length === 1 ? 'guía aprobada' : 'guías aprobadas'}
              </span>
            </button>
          )}
        </div>
      </section>

      {/* Pending Items List */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {items.length === 0 ? (
          <div className="px-6 py-14 text-center space-y-2">
            <CheckCircle2 className="w-8 h-8 text-emerald-600 mx-auto" />
            <p className="text-base font-semibold text-slate-900">
              No tienes guías pendientes de revisión manual
            </p>
            <p className="text-sm text-slate-500 max-w-md mx-auto">
              Todas las guías capturadas en verde se enviaron automáticamente. Si alguna
              guía falla tras las 2 revisiones automáticas, aparecerá aquí guardada para
              que la revises con calma.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[940px]">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                  <th className="py-2.5 pl-4 pr-2 w-14">Foto</th>
                  <th className="py-2.5 px-2 w-44">Estado · Origen</th>
                  <th className="py-2.5 px-2">Destinatario</th>
                  <th className="py-2.5 px-2 w-32">WhatsApp (+58)</th>
                  <th className="py-2.5 px-2 w-24">Courier</th>
                  <th className="py-2.5 px-2 w-32">Nº Guía</th>
                  <th className="py-2.5 px-2 w-32">Destino</th>
                  <th className="py-2.5 pl-2 pr-4 w-44 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-sm">
                {items.map((guide) => {
                  const isGreen = guide.status === 'green';
                  const isYellow = guide.status === 'yellow';
                  const isRed = guide.status === 'red';
                  const isLocked =
                    guide.dispatchStatus === 'queued' || guide.dispatchStatus === 'sent';

                  return (
                    <tr
                      key={guide.id}
                      className={`hover:bg-slate-50/80 transition-colors ${
                        isRed ? 'bg-red-50/25' : isYellow ? 'bg-amber-50/25' : 'bg-emerald-50/20'
                      }`}
                    >
                      <td className="py-2.5 pl-4 pr-2 align-middle">
                        <PendingThumb
                          guide={guide}
                          onClick={() => onOpenPreview(guide)}
                        />
                      </td>

                      <td className="py-2.5 px-2 align-middle">
                        <div className="flex items-center gap-1.5 text-xs font-semibold whitespace-nowrap">
                          {isGreen && (
                            <>
                              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                              <span className="text-emerald-800">
                                {guide.dispatchStatus === 'queued'
                                  ? 'En envío WA'
                                  : 'Verde · Lista'}
                              </span>
                            </>
                          )}
                          {isYellow && (
                            <>
                              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                              <span className="text-amber-800">Amarillo · Revisar</span>
                            </>
                          )}
                          {isRed && (
                            <>
                              <XCircle className="w-4 h-4 text-red-600 shrink-0" />
                              <span className="text-red-800">Rojo · Bloqueada</span>
                            </>
                          )}
                        </div>

                        {guide.issues.length > 0 && (
                          <p
                            className={`mt-0.5 text-[11px] leading-snug max-w-[180px] ${
                              isRed ? 'text-red-700' : 'text-amber-700'
                            }`}
                          >
                            {guide.issues[0]}
                          </p>
                        )}

                        <div className="mt-1 text-[11px] text-slate-500 space-y-0.5">
                          {guide.sourceGroupName && (
                            <div className="truncate max-w-[180px]">
                              Vía {guide.sourceGroupName}
                              {guide.reviewAttempts ? ` · ${guide.reviewAttempts} rev.` : ''}
                            </div>
                          )}
                          {guide.capturedAt && (
                            <div className="font-mono tabular-nums text-[10px] text-slate-400">
                              {new Date(guide.capturedAt).toLocaleString('es-VE', {
                                day: '2-digit',
                                month: '2-digit',
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </div>
                          )}
                          {guide.matchedOrderCode && (
                            <div className="font-mono text-slate-600">
                              Pedido {guide.matchedOrderCode}
                            </div>
                          )}
                        </div>
                      </td>

                      <td className="py-2.5 px-2 align-middle">
                        <div className="grid grid-cols-2 gap-1.5 min-w-[144px]">
                          <input
                            type="text"
                            value={guide.firstName}
                            disabled={isLocked}
                            placeholder="Nombre"
                            onChange={(e) =>
                              onUpdateItem(guide.id, { firstName: e.target.value })
                            }
                            className="w-full min-w-0 rounded border border-slate-200 bg-white px-2 py-1 text-xs text-slate-900 focus:border-emerald-600 focus:outline-none disabled:opacity-60"
                          />
                          <input
                            type="text"
                            value={guide.lastName}
                            disabled={isLocked}
                            placeholder="Apellido"
                            onChange={(e) =>
                              onUpdateItem(guide.id, { lastName: e.target.value })
                            }
                            className="w-full min-w-0 rounded border border-slate-200 bg-white px-2 py-1 text-xs text-slate-900 focus:border-emerald-600 focus:outline-none disabled:opacity-60"
                          />
                        </div>
                      </td>

                      <td className="py-2.5 px-2 align-middle">
                        <input
                          type="text"
                          value={guide.phoneNormalized || guide.phoneRaw}
                          disabled={isLocked}
                          placeholder="+584141234567"
                          onChange={(e) =>
                            onUpdateItem(guide.id, {
                              phoneRaw: e.target.value,
                              phoneNormalized: e.target.value,
                            })
                          }
                          className="w-30 rounded border border-slate-200 bg-white px-2 py-1 text-xs font-mono tabular-nums text-slate-900 focus:border-emerald-600 focus:outline-none disabled:opacity-60"
                        />
                      </td>

                      <td className="py-2.5 px-2 align-middle">
                        <select
                          value={guide.courier}
                          disabled={isLocked}
                          onChange={(e) =>
                            onUpdateItem(guide.id, {
                              courier: e.target.value as CourierType,
                            })
                          }
                          className="w-20 rounded border border-slate-200 bg-white px-1.5 py-1 text-xs font-medium text-slate-900 focus:border-emerald-600 focus:outline-none disabled:opacity-60"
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
                          value={guide.trackingNumber}
                          disabled={isLocked}
                          placeholder="Nº de guía"
                          onChange={(e) =>
                            onUpdateItem(guide.id, { trackingNumber: e.target.value })
                          }
                          className="w-30 rounded border border-slate-200 bg-white px-2 py-1 text-xs font-mono tabular-nums text-slate-900 focus:border-emerald-600 focus:outline-none disabled:opacity-60"
                        />
                      </td>

                      <td className="py-2.5 px-2 align-middle">
                        <input
                          type="text"
                          value={guide.destination}
                          disabled={isLocked}
                          placeholder="Ciudad / Agencia"
                          onChange={(e) =>
                            onUpdateItem(guide.id, { destination: e.target.value })
                          }
                          className="w-28 rounded border border-slate-200 bg-white px-2 py-1 text-xs text-slate-900 focus:border-emerald-600 focus:outline-none disabled:opacity-60"
                        />
                      </td>

                      <td className="py-2.5 pl-2 pr-4 align-middle text-right">
                        <div className="inline-flex items-center gap-1">
                          {!isGreen && !isLocked && (
                            <button
                              type="button"
                              onClick={() =>
                                onUpdateItem(guide.id, {
                                  manuallyVerified: true,
                                  selectedForDispatch: true,
                                })
                              }
                              title="Aprobar datos corregidos (Listo)"
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 cursor-pointer whitespace-nowrap"
                            >
                              <Check className="w-3.5 h-3.5" />
                              <span>Listo</span>
                            </button>
                          )}

                          {isGreen && !isLocked && (
                            <button
                              type="button"
                              disabled={!isWaConnected || dispatchingId === guide.id}
                              onClick={() => onDispatchOne(guide)}
                              title={
                                isWaConnected
                                  ? 'Enviar guía ahora por WhatsApp'
                                  : 'Conecta WhatsApp primero'
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                            >
                              {dispatchingId === guide.id ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Send className="w-3.5 h-3.5" />
                              )}
                              <span>Enviar</span>
                            </button>
                          )}

                          <button
                            type="button"
                            disabled={isLocked || reanalyzingId === guide.id}
                            onClick={() => onReanalyzeOne(guide.id)}
                            title="Re-leer foto con Gemini Vision"
                            className="p-1.5 rounded-md text-slate-500 hover:text-emerald-700 hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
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
                            onClick={() => onRemoveOne(guide.id)}
                            title="Descartar guía pendiente"
                            className="p-1.5 rounded-md text-slate-500 hover:text-red-700 hover:bg-red-50 disabled:opacity-40 cursor-pointer"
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
