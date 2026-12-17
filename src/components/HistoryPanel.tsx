import React, { useState } from 'react';
import {
  CheckCircle2,
  XCircle,
  RotateCcw,
  Download,
  Search,
  Loader2,
  Trash2,
} from 'lucide-react';
import { isPermanentNoWhatsAppError } from '../lib/guideValidation';
import type { DispatchHistoryRecord } from '../types/guiabot';

interface HistoryPanelProps {
  records: DispatchHistoryRecord[];
  loading: boolean;
  dateFilter: string;
  courierFilter: 'ALL' | 'ZOOM' | 'MRW' | 'DOMESA' | 'TEALCA';
  statusFilter: 'ALL' | 'sent' | 'failed';
  onChangeDate: (date: string) => void;
  onChangeCourier: (courier: 'ALL' | 'ZOOM' | 'MRW' | 'DOMESA' | 'TEALCA') => void;
  onChangeStatus: (status: 'ALL' | 'sent' | 'failed') => void;
  onRetryOne: (id: string) => Promise<void>;
  onRetryAllFailed: () => Promise<void>;
  onDeleteOne: (id: string) => Promise<void>;
}

export function HistoryPanel({
  records,
  loading,
  dateFilter,
  courierFilter,
  statusFilter,
  onChangeDate,
  onChangeCourier,
  onChangeStatus,
  onRetryOne,
  onRetryAllFailed,
  onDeleteOne,
}: HistoryPanelProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [retryingAll, setRetryingAll] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const query = searchQuery.trim().toLowerCase();
  const visibleRecords = query
    ? records.filter(
        (r) =>
          `${r.firstName} ${r.lastName}`.toLowerCase().includes(query) ||
          r.phoneNormalized.toLowerCase().includes(query) ||
          r.trackingNumber.toLowerCase().includes(query) ||
          r.destination.toLowerCase().includes(query)
      )
    : records;

  const sentCount = visibleRecords.filter((r) => r.status === 'sent').length;
  const failedCount = visibleRecords.filter((r) => r.status === 'failed').length;
  const retryableFailedCount = visibleRecords.filter(
    (r) =>
      r.status === 'failed' &&
      r.waVerified !== false &&
      !isPermanentNoWhatsAppError(r.errorMessage)
  ).length;
  const zoomCount = visibleRecords.filter((r) => r.courier === 'ZOOM').length;
  const mrwCount = visibleRecords.filter((r) => r.courier === 'MRW').length;
  const domesaCount = visibleRecords.filter((r) => r.courier === 'DOMESA').length;
  const tealcaCount = visibleRecords.filter((r) => r.courier === 'TEALCA').length;

  const handleRetryClick = async (id: string) => {
    setRetryingId(id);
    try {
      await onRetryOne(id);
    } finally {
      setRetryingId(null);
    }
  };

  const handleRetryAllClick = async () => {
    setRetryingAll(true);
    try {
      await onRetryAllFailed();
    } finally {
      setRetryingAll(false);
    }
  };

  const handleExportCsv = () => {
    const headers = [
      'FechaHora',
      'Nombre',
      'Apellido',
      'Telefono',
      'Courier',
      'Guia',
      'Destino',
      'Estado',
      'Error',
    ];
    const escape = (v: string) => `"${(v ?? '').replace(/"/g, '""')}"`;
    const rows = visibleRecords.map((r) =>
      [
        r.dispatchedAt,
        r.firstName,
        r.lastName,
        r.phoneNormalized,
        r.courier,
        r.trackingNumber,
        r.destination,
        r.status === 'sent' ? 'Enviado' : 'Fallido',
        r.errorMessage || '',
      ]
        .map(escape)
        .join(',')
    );
    const csv = [headers.join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `pulsoatc-historial-${dateFilter || 'todos'}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      {/* Daily KPI Summary Strip */}
      <section className="bg-white dark:bg-obsidian-900 border border-slate-200 dark:border-obsidian-800 rounded-xl p-5 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4 lg:divide-x lg:divide-slate-200 dark:lg:divide-obsidian-800">
        <div className="lg:pr-4">
          <div className="text-xs text-slate-500 dark:text-stone-400">Enviadas</div>
          <div className="mt-1 font-mono text-2xl font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">
            {sentCount}
          </div>
        </div>
        <div className="lg:px-4">
          <div className="text-xs text-slate-500 dark:text-stone-400">Fallidas</div>
          <div
            className={`mt-1 font-mono text-2xl font-semibold tabular-nums ${
              failedCount > 0
                ? 'text-red-700 dark:text-red-400'
                : 'text-slate-400 dark:text-stone-500'
            }`}
          >
            {failedCount}
          </div>
        </div>
        <div className="lg:px-4">
          <div className="text-xs text-slate-500 dark:text-stone-400">Zoom</div>
          <div className="mt-1 font-mono text-2xl font-semibold text-slate-900 dark:text-gold-300 tabular-nums">
            {zoomCount}
          </div>
        </div>
        <div className="lg:px-4">
          <div className="text-xs text-slate-500 dark:text-stone-400">MRW</div>
          <div className="mt-1 font-mono text-2xl font-semibold text-slate-900 dark:text-gold-300 tabular-nums">
            {mrwCount}
          </div>
        </div>
        <div className="lg:px-4">
          <div className="text-xs text-slate-500 dark:text-stone-400">Domesa</div>
          <div className="mt-1 font-mono text-2xl font-semibold text-slate-900 dark:text-gold-300 tabular-nums">
            {domesaCount}
          </div>
        </div>
        <div className="lg:pl-4">
          <div className="text-xs text-slate-500 dark:text-stone-400">Tealca</div>
          <div className="mt-1 font-mono text-2xl font-semibold text-slate-900 dark:text-gold-300 tabular-nums">
            {tealcaCount}
          </div>
        </div>
      </section>

      {/* Filters & History Table */}
      <section className="bg-white dark:bg-obsidian-900 border border-slate-200 dark:border-obsidian-800 rounded-xl overflow-hidden">
        <div className="p-5 border-b border-slate-200 dark:border-obsidian-800 space-y-4">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <div>
                <label htmlFor="history-date" className="sr-only">
                  Filtrar por fecha
                </label>
                <input
                  id="history-date"
                  type="date"
                  value={dateFilter}
                  onChange={(e) => onChangeDate(e.target.value)}
                  className="rounded-lg border border-slate-300 dark:border-obsidian-700 bg-white dark:bg-obsidian-850 px-3 py-1.5 text-xs font-mono text-slate-800 dark:text-stone-200 focus:border-amber-600 dark:focus:border-gold-400 focus:outline-none"
                />
              </div>

              {dateFilter && (
                <button
                  type="button"
                  onClick={() => onChangeDate('')}
                  className="text-xs text-slate-600 dark:text-gold-300 hover:text-slate-900 dark:hover:text-gold-200 underline cursor-pointer"
                >
                  Ver todas las fechas
                </button>
              )}

              <div
                role="tablist"
                aria-label="Filtrar por courier"
                className="inline-flex items-center gap-1 p-1 bg-slate-100 dark:bg-obsidian-850 rounded-lg"
              >
                {(['ALL', 'ZOOM', 'MRW', 'DOMESA', 'TEALCA'] as const).map((c) => (
                  <button
                    key={c}
                    type="button"
                    role="tab"
                    aria-selected={courierFilter === c}
                    onClick={() => onChangeCourier(c)}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                      courierFilter === c
                        ? 'bg-white dark:bg-obsidian-900 text-slate-900 dark:text-gold-300 shadow-xs'
                        : 'text-slate-600 dark:text-stone-400 hover:text-slate-900 dark:hover:text-stone-200'
                    }`}
                  >
                    {c === 'ALL' ? 'Todos' : c}
                  </button>
                ))}
              </div>

              <div
                role="tablist"
                aria-label="Filtrar por estado de envío"
                className="inline-flex items-center gap-1 p-1 bg-slate-100 dark:bg-obsidian-850 rounded-lg"
              >
                {(
                  [
                    { id: 'ALL', label: 'Todos' },
                    { id: 'sent', label: 'Enviados' },
                    { id: 'failed', label: 'Fallidos' },
                  ] as const
                ).map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    role="tab"
                    aria-selected={statusFilter === s.id}
                    onClick={() => onChangeStatus(s.id)}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                      statusFilter === s.id
                        ? 'bg-white dark:bg-obsidian-900 text-slate-900 dark:text-gold-300 shadow-xs'
                        : 'text-slate-600 dark:text-stone-400 hover:text-slate-900 dark:hover:text-stone-200'
                    }`}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {retryableFailedCount > 0 && (
                <button
                  type="button"
                  disabled={retryingAll}
                  onClick={handleRetryAllClick}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white dark:text-obsidian-950 bg-slate-900 dark:bg-gold-500 rounded-lg hover:bg-slate-800 dark:hover:bg-gold-400 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                >
                  {retryingAll ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <RotateCcw className="w-3.5 h-3.5" />
                  )}
                  <span>Reintentar fallidos ({retryableFailedCount})</span>
                </button>
              )}

              <button
                type="button"
                disabled={visibleRecords.length === 0}
                onClick={handleExportCsv}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 dark:text-stone-200 bg-white dark:bg-obsidian-850 border border-slate-300 dark:border-obsidian-700 rounded-lg hover:bg-slate-100 dark:hover:bg-obsidian-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Exportar CSV</span>
              </button>
            </div>
          </div>

          <div className="relative max-w-sm">
            <Search
              className="w-4 h-4 text-slate-400 dark:text-stone-500 absolute left-3 top-1/2 -translate-y-1/2"
              aria-hidden="true"
            />
            <input
              type="search"
              aria-label="Buscar en el historial por destinatario, teléfono o guía"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Buscar por nombre, +58, guía o destino..."
              className="w-full rounded-lg border border-slate-300 dark:border-obsidian-700 bg-white dark:bg-obsidian-850 pl-9 pr-3 py-2 text-xs text-slate-900 dark:text-stone-100 placeholder:text-slate-400 dark:placeholder:text-stone-500 focus:border-amber-600 dark:focus:border-gold-400 focus:outline-none"
            />
          </div>
        </div>

        {loading ? (
          <div className="p-8 space-y-3">
            {[1, 2, 3].map((k) => (
              <div
                key={k}
                className="h-10 rounded bg-slate-100 dark:bg-obsidian-850 animate-pulse"
              />
            ))}
          </div>
        ) : visibleRecords.length === 0 ? (
          <div className="px-6 py-14 text-center">
            <p className="font-display text-base font-semibold text-slate-900 dark:text-stone-100">
              No hay envíos registrados con estos filtros
            </p>
            <p className="mt-1 text-sm text-slate-500 dark:text-stone-400">
              Ajusta la fecha o el filtro de empresa, o despacha un nuevo lote desde la
              pestaña principal.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[860px]">
              <thead>
                <tr className="border-b border-slate-200 dark:border-obsidian-800 bg-slate-50 dark:bg-obsidian-850 text-xs font-medium text-slate-500 dark:text-stone-400">
                  <th className="py-3 pl-5 pr-3">Hora</th>
                  <th className="py-3 px-3">Estado</th>
                  <th className="py-3 px-3">Destinatario</th>
                  <th className="py-3 px-3">Teléfono</th>
                  <th className="py-3 px-3">Empresa · Guía</th>
                  <th className="py-3 px-3">Destino</th>
                  <th className="py-3 pl-3 pr-5 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-obsidian-800 text-sm">
                {visibleRecords.map((rec) => {
                  const isExpanded = expandedId === rec.id;
                  return (
                    <React.Fragment key={rec.id}>
                      <tr className="hover:bg-slate-50/80 dark:hover:bg-obsidian-850/70 transition-colors">
                        <td className="py-3 pl-5 pr-3 font-mono text-xs text-slate-600 dark:text-stone-300 tabular-nums whitespace-nowrap">
                          {new Date(rec.dispatchedAt).toLocaleTimeString('es-VE', {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                          <div className="text-[11px] text-slate-400 dark:text-stone-500">
                            {rec.dateKey}
                          </div>
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <div className="flex items-center gap-1.5 text-xs font-medium">
                            {rec.status === 'sent' ? (
                              <>
                                <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                                <span className="text-emerald-800 dark:text-emerald-400">
                                  Enviado
                                </span>
                              </>
                            ) : (
                              <>
                                <XCircle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" />
                                <span className="text-red-800 dark:text-red-400">
                                  Fallido
                                </span>
                              </>
                            )}
                          </div>
                          {rec.matchedOrderCode && (
                            <div className="mt-0.5 text-[11px] font-mono tabular-nums text-slate-500 dark:text-gold-300/90">
                              Pedido {rec.matchedOrderCode}
                              {rec.orderUpdated ? ' · Despachado' : ''}
                            </div>
                          )}
                          {rec.errorMessage && (
                            <p className="mt-0.5 text-[11px] text-red-700 dark:text-red-400 max-w-[200px] truncate">
                              {rec.errorMessage}
                            </p>
                          )}
                          {rec.simulated && !rec.errorMessage && (
                            <p className="mt-0.5 text-[11px] text-slate-400 dark:text-stone-500">
                              Simulado
                            </p>
                          )}
                        </td>
                        <td className="py-3 px-3 font-medium text-slate-900 dark:text-stone-100">
                          {rec.firstName} {rec.lastName}
                        </td>
                        <td className="py-3 px-3 font-mono text-xs text-slate-700 dark:text-stone-300 tabular-nums">
                          {rec.phoneNormalized}
                        </td>
                        <td className="py-3 px-3 text-xs">
                          <span className="font-semibold text-slate-800 dark:text-gold-300">
                            {rec.courier}
                          </span>
                          <span className="text-slate-400 dark:text-stone-600 mx-1.5">·</span>
                          <span className="font-mono text-slate-700 dark:text-stone-300 tabular-nums">
                            {rec.trackingNumber}
                          </span>
                        </td>
                        <td className="py-3 px-3 text-xs text-slate-600 dark:text-stone-400">
                          {rec.destination || '—'}
                        </td>
                        <td className="py-3 pl-3 pr-5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedId(isExpanded ? null : rec.id)
                              }
                              className="px-2.5 py-1 text-xs font-medium text-slate-600 dark:text-stone-300 hover:text-slate-900 dark:hover:text-stone-100 hover:bg-slate-100 dark:hover:bg-obsidian-800 rounded-md cursor-pointer"
                            >
                              {isExpanded ? 'Ocultar' : 'Mensaje'}
                            </button>
                            {rec.status === 'failed' &&
                              (rec.waVerified === false ||
                              isPermanentNoWhatsAppError(rec.errorMessage) ? (
                                <span
                                  title="Este número no tiene cuenta activa de WhatsApp; no entra en reintentos automáticos."
                                  className="inline-flex items-center px-2 py-1 text-[11px] font-semibold text-red-800 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 rounded-md"
                                >
                                  Sin WhatsApp activo
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  disabled={retryingId === rec.id}
                                  onClick={() => handleRetryClick(rec.id)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-amber-900 dark:text-gold-300 bg-amber-50 dark:bg-gold-500/15 border border-amber-200 dark:border-gold-500/35 rounded-md hover:bg-amber-100 dark:hover:bg-gold-500/25 disabled:opacity-50 cursor-pointer"
                                >
                                  {retryingId === rec.id ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  ) : (
                                    <RotateCcw className="w-3.5 h-3.5" />
                                  )}
                                  <span>Reintentar</span>
                                </button>
                              ))}
                            <button
                              type="button"
                              onClick={() => onDeleteOne(rec.id)}
                              aria-label={`Eliminar registro ${rec.trackingNumber}`}
                              className="p-1.5 text-slate-400 dark:text-stone-500 hover:text-red-700 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 rounded-md cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                      {isExpanded && (
                        <tr className="bg-slate-50/70 dark:bg-obsidian-850/60">
                          <td colSpan={7} className="px-5 py-3 text-xs text-slate-700 dark:text-stone-300">
                            <div className="font-medium text-slate-900 dark:text-gold-300 mb-1">
                              Mensaje enviado al cliente:
                            </div>
                            <p className="whitespace-pre-wrap leading-relaxed text-slate-700 dark:text-stone-300">
                              {rec.messageSent}
                            </p>
                            {rec.errorMessage && (
                              <p className="mt-2 text-red-700 dark:text-red-400">
                                Motivo del fallo: {rec.errorMessage}
                              </p>
                            )}
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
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
