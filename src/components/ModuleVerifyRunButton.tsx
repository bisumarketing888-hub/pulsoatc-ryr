import React, { useState } from 'react';
import { AlertTriangle, CheckCircle2, Loader2, Play, X, XCircle } from 'lucide-react';
import type { ControllableModuleId } from '../types/bot';
import { getAuthHeaders } from '../lib/authSession';

interface VerifyCheckItem {
  id: string;
  label: string;
  status: 'ok' | 'warn' | 'error';
  detail: string;
}

interface VerifyRunResponse {
  ok: boolean;
  moduleId?: string;
  ready?: boolean;
  status?: 'ok' | 'warn' | 'error';
  summary?: string;
  actionsTaken?: string[];
  checks?: VerifyCheckItem[];
  checkedAt?: string;
  error?: string;
}

export interface ModuleVerifyRunButtonProps {
  moduleId: ControllableModuleId;
  label?: string;
  onVerified?: () => void;
  onNotify?: (message: string) => void;
  onUnauthorized?: () => void;
}

export const ModuleVerifyRunButton: React.FC<ModuleVerifyRunButtonProps> = ({
  moduleId,
  label = 'Verificar y Ejecutar',
  onVerified,
  onNotify,
  onUnauthorized,
}) => {
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<VerifyRunResponse | null>(null);
  const [open, setOpen] = useState(false);

  const handleRun = async () => {
    if (running) return;
    setRunning(true);
    try {
      const res = await fetch(`/api/modules/${encodeURIComponent(moduleId)}/verify-and-run`, {
        method: 'POST',
        credentials: 'include',
        headers: getAuthHeaders({
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'X-Requested-With': 'PulsoATC',
        }),
      });
      if (res.status === 401) {
        onUnauthorized?.();
        return;
      }
      const data = (await res.json().catch(() => ({}))) as VerifyRunResponse;
      if (!res.ok || !data.ok) {
        const errMsg = data.error || `No se pudo verificar el módulo (HTTP ${res.status}).`;
        setResult({ ok: false, status: 'error', summary: errMsg, checks: [] });
        setOpen(true);
        onNotify?.(errMsg);
        return;
      }
      setResult(data);
      setOpen(true);
      onVerified?.();
      if (data.summary) {
        onNotify?.(data.summary);
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Error de conexión verificando el módulo.';
      setResult({ ok: false, status: 'error', summary: errMsg, checks: [] });
      setOpen(true);
      onNotify?.(errMsg);
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="relative inline-block">
      <button
        type="button"
        disabled={running}
        onClick={() => void handleRun()}
        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold shadow-xs transition-colors cursor-pointer disabled:opacity-60 whitespace-nowrap"
        title="Verifica conexión WhatsApp, grupos/permisos y arranca el funcionamiento automático en vivo"
      >
        {running ? (
          <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
        ) : (
          <Play className="w-3.5 h-3.5 fill-white shrink-0" />
        )}
        <span>{running ? 'Verificando...' : label}</span>
      </button>

      {open && result && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => setOpen(false)}
        >
          <div
            className="bg-white border border-slate-200 rounded-xl shadow-xl w-full max-w-lg overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                {result.status === 'ok' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                ) : result.status === 'warn' ? (
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                ) : (
                  <XCircle className="w-4 h-4 text-red-600 shrink-0" />
                )}
                <h3 className="text-sm font-bold text-slate-900">
                  Diagnóstico y ejecución en vivo
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-700 rounded cursor-pointer"
                aria-label="Cerrar"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-3.5 max-h-[75vh] overflow-y-auto">
              <div
                className={`text-xs font-semibold rounded-lg px-3 py-2 border ${
                  result.status === 'ok'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : result.status === 'warn'
                    ? 'bg-amber-50 border-amber-200 text-amber-900'
                    : 'bg-red-50 border-red-200 text-red-900'
                }`}
              >
                {result.summary}
              </div>

              {result.actionsTaken && result.actionsTaken.length > 0 && (
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-1">
                  <p className="text-[11px] font-bold text-slate-700 uppercase tracking-wide">
                    Acciones ejecutadas automáticamente
                  </p>
                  {result.actionsTaken.map((act, idx) => (
                    <p key={idx} className="text-xs text-slate-700">
                      • {act}
                    </p>
                  ))}
                </div>
              )}

              {result.checks && result.checks.length > 0 && (
                <div className="space-y-2">
                  {result.checks.map((chk) => (
                    <div
                      key={chk.id}
                      className="flex items-start gap-2.5 p-2.5 rounded-lg border border-slate-200 bg-white"
                    >
                      {chk.status === 'ok' ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                      ) : chk.status === 'warn' ? (
                        <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
                      ) : (
                        <XCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                      )}
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-slate-900">{chk.label}</p>
                        <p className="text-[11px] text-slate-600 mt-0.5 leading-snug">
                          {chk.detail}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={running}
                onClick={() => void handleRun()}
                className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 cursor-pointer"
              >
                Re-verificar
              </button>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-slate-900 hover:bg-slate-800 text-white cursor-pointer"
              >
                Listo
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
