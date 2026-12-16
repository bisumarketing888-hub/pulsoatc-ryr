import React, { useCallback, useEffect, useState } from 'react';
import { Loader2, LogOut, QrCode, ShieldCheck, Smartphone, X } from 'lucide-react';
import { GuiasModuleView } from './components/GuiasModuleView';
import {
  getAuthHeaders,
  getStoredAuthToken,
  setStoredAuthToken,
} from './lib/authSession';
import type { WhatsAppState } from './types/guiabot';

export default function App() {
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [authenticated, setAuthenticated] = useState(false);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loggingIn, setLoggingIn] = useState(false);

  const [qrModalOpen, setQrModalOpen] = useState(false);
  const [waState, setWaState] = useState<WhatsAppState | null>(null);
  const [waBusy, setWaBusy] = useState(false);

  const checkSession = useCallback(async () => {
    try {
      const res = await fetch('/api/auth/session', {
        credentials: 'include',
        headers: getAuthHeaders(),
      });
      if (res.ok) {
        const data = (await res.json()) as { authenticated?: boolean };
        setAuthenticated(Boolean(data.authenticated));
      } else {
        setAuthenticated(false);
      }
    } catch {
      setAuthenticated(false);
    } finally {
      setCheckingAuth(false);
    }
  }, []);

  useEffect(() => {
    void checkSession();
  }, [checkSession]);

  const fetchWaState = useCallback(async () => {
    try {
      const res = await fetch('/api/guias/whatsapp/status', {
        credentials: 'include',
        headers: getAuthHeaders(),
      });
      if (res.ok) {
        const data = (await res.json()) as WhatsAppState;
        setWaState(data);
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (!authenticated || !qrModalOpen) return;
    void fetchWaState();
    const timer = window.setInterval(() => {
      void fetchWaState();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [authenticated, qrModalOpen, fetchWaState]);

  const handleConnectWa = async () => {
    setWaBusy(true);
    try {
      const res = await fetch('/api/guias/whatsapp/connect', {
        method: 'POST',
        credentials: 'include',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
      });
      if (res.ok) {
        const data = (await res.json()) as WhatsAppState;
        setWaState(data);
      }
    } finally {
      setWaBusy(false);
    }
  };

  const handleDisconnectWa = async (logout: boolean) => {
    setWaBusy(true);
    try {
      const res = await fetch('/api/guias/whatsapp/disconnect', {
        method: 'POST',
        credentials: 'include',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ logout }),
      });
      if (res.ok) {
        const data = (await res.json()) as WhatsAppState;
        setWaState(data);
      }
    } finally {
      setWaBusy(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError(null);
    setLoggingIn(true);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        token?: string;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setLoginError(data.error || 'Credenciales incorrectas.');
        return;
      }
      if (data.token) setStoredAuthToken(data.token);
      setAuthenticated(true);
    } catch {
      setLoginError('Error de conexión con el servidor.');
    } finally {
      setLoggingIn(false);
    }
  };

  const handleLogout = async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' });
    } catch {
      // ignore
    }
    setStoredAuthToken(null);
    setAuthenticated(false);
  };

  if (checkingAuth) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50">
        <div className="flex items-center gap-2.5 text-sm text-slate-600">
          <Loader2 className="w-4 h-4 animate-spin text-emerald-700" />
          Cargando PulsoATC · Despacho de Guías...
        </div>
      </div>
    );
  }

  if (!authenticated) {
    return (
      <div className="min-h-screen flex flex-col justify-between bg-slate-50 px-4 py-8">
        <div className="flex-1 flex items-center justify-center">
          <div className="w-full max-w-sm bg-white border border-slate-200 rounded-2xl shadow-sm p-6 space-y-5">
            <div className="flex items-center gap-3">
              <img
                src="/pulsoatc-logo.png"
                alt="PulsoATC"
                className="w-10 h-10 rounded-xl object-cover border border-slate-200"
              />
              <div>
                <h1 className="text-base font-bold text-slate-900">PulsoATC</h1>
                <p className="text-xs text-slate-500">Despacho de Guías · Zoom y MRW</p>
              </div>
            </div>

            <form onSubmit={handleLogin} className="space-y-3.5">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Usuario
                </label>
                <input
                  type="text"
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="admin"
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:bg-white focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Contraseña
                </label>
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:bg-white focus:outline-none"
                />
              </div>
              {loginError && (
                <p className="text-xs text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                  {loginError}
                </p>
              )}
              <button
                type="submit"
                disabled={loggingIn}
                className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-semibold py-2.5 transition-colors disabled:opacity-50 cursor-pointer"
              >
                <ShieldCheck className="w-4 h-4" />
                {loggingIn ? 'Verificando...' : 'Ingresar al Panel'}
              </button>
            </form>
          </div>
        </div>

        <footer className="py-4 text-center select-none pointer-events-none">
          <span className="text-[11px] font-medium tracking-[0.18em] uppercase text-slate-400/70">
            Powered by Bisuteria888
          </span>
        </footer>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col bg-slate-50">
      {/* Header limpio sin "Ir a la Bandeja" ni cambio de tema */}
      <header className="sticky top-0 z-30 bg-white border-b border-slate-200 px-4 sm:px-6 h-14 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-sm">
          <span className="text-slate-400 font-medium">PulsoATC</span>
          <span className="text-slate-300">/</span>
          <span className="font-bold text-slate-900">Despacho de Guías · Zoom y MRW</span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setQrModalOpen(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
          >
            <QrCode className="w-3.5 h-3.5 text-emerald-700" />
            WhatsApp QR
          </button>
          <button
            type="button"
            onClick={() => void handleLogout()}
            title="Cerrar sesión"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-500 hover:text-slate-800 hover:bg-slate-100 transition-colors cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            Salir
          </button>
        </div>
      </header>

      {/* Módulo completo de Despacho de Guías */}
      <main className="flex-1">
        <GuiasModuleView
          apiBasePath="/api/guias"
          getAuthHeader={() => {
            const tok = getStoredAuthToken();
            return tok ? `Bearer ${tok}` : null;
          }}
          embedded={true}
          isVisible={true}
          allowSettings={true}
          onNavigateToHostWhatsApp={() => setQrModalOpen(true)}
          onUnauthorized={() => {
            setStoredAuthToken(null);
            setAuthenticated(false);
          }}
        />
      </main>

      {/* Marca de agua sutil en el pie de página */}
      <footer className="py-5 text-center border-t border-slate-200/60 bg-slate-50/80 select-none">
        <span className="text-[11px] font-medium tracking-[0.2em] uppercase text-slate-400/65">
          Powered by Bisuteria888
        </span>
      </footer>

      {/* Modal integrado para vincular WhatsApp QR de la empresa */}
      {qrModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[1px] flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white rounded-2xl border border-slate-200 shadow-xl p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2">
                <Smartphone className="w-4 h-4 text-emerald-700" />
                <h2 className="text-sm font-bold text-slate-900">
                  Vincular WhatsApp (Baileys QR)
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setQrModalOpen(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-center">
              {waState?.status === 'connected' ? (
                <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 space-y-2">
                  <p className="text-sm font-bold text-emerald-900">
                    ✓ WhatsApp conectado
                  </p>
                  <p className="text-xs font-mono text-emerald-800">
                    {waState.connectedPhone || 'Sesión activa'}
                  </p>
                  <button
                    type="button"
                    disabled={waBusy}
                    onClick={() => void handleDisconnectWa(true)}
                    className="mt-2 px-3 py-1.5 rounded-lg text-xs font-semibold bg-white border border-red-200 text-red-700 hover:bg-red-50 cursor-pointer"
                  >
                    Desvincular número
                  </button>
                </div>
              ) : waState?.qrDataUrl ? (
                <div className="space-y-2.5">
                  <img
                    src={waState.qrDataUrl}
                    alt="Código QR WhatsApp"
                    className="mx-auto w-56 h-56 rounded-xl border border-slate-200 p-2 bg-white"
                  />
                  <p className="text-xs text-slate-600">
                    Abre <b>WhatsApp → Dispositivos vinculados → Vincular dispositivo</b> y escanea este código.
                  </p>
                </div>
              ) : (
                <div className="p-5 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
                  <p className="text-xs text-slate-600">
                    {waState?.status === 'connecting'
                      ? 'Generando código QR de WhatsApp...'
                      : waState?.lastError || 'Pulsa el botón para generar un código QR y conectar tu línea de WhatsApp.'}
                  </p>
                  <button
                    type="button"
                    disabled={waBusy}
                    onClick={() => void handleConnectWa()}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold bg-emerald-700 hover:bg-emerald-800 text-white transition-colors disabled:opacity-50 cursor-pointer"
                  >
                    {waBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <QrCode className="w-3.5 h-3.5" />}
                    Generar código QR
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
