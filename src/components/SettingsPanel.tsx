import React, { useEffect, useState } from 'react';
import {
  Plus,
  Trash2,
  Save,
  CheckCircle2,
  Server,
  ShieldAlert,
  MessageSquareText,
  Radio,
  Users,
  Loader2,
  Clock,
} from 'lucide-react';
import { api } from '../lib/api';
import {
  normalizeVenezuelanPhone,
  renderMessageTemplate,
} from '../lib/guideValidation';
import type {
  AppSettings,
  HealthInfo,
  WhatsAppGroupSummary,
  WhatsAppState,
} from '../types/guiabot';

interface SettingsPanelProps {
  settings: AppSettings;
  health: HealthInfo | null;
  waState?: WhatsAppState | null;
  onSaveSettings: (next: AppSettings) => Promise<void>;
  hideIntegrationKit?: boolean;
}

const TEMPLATE_TOKENS = [
  '{nombre}',
  '{apellido}',
  '{courier}',
  '{guia}',
  '{destino}',
];

export function SettingsPanel({
  settings,
  health,
  waState,
  onSaveSettings,
  hideIntegrationKit = false,
}: SettingsPanelProps) {
  const FIXED_STORE_NAME = 'BISUTERIA R&R';
  const [blacklist, setBlacklist] = useState<string[]>(
    Array.isArray(settings.blacklistPhones) ? settings.blacklistPhones : []
  );
  const [newBlacklistPhone, setNewBlacklistPhone] = useState('');
  const [blacklistError, setBlacklistError] = useState<string | null>(null);
  const [template, setTemplate] = useState(settings.messageTemplate);
  const [minDelaySec, setMinDelaySec] = useState(settings.minDelaySec);
  const [maxDelaySec, setMaxDelaySec] = useState(settings.maxDelaySec);

  const [autoSendOnGreen, setAutoSendOnGreen] = useState(
    settings.autoSendOnGreen !== false
  );
  const [autoCaptureGroups, setAutoCaptureGroups] = useState(
    settings.autoCaptureGroups !== false
  );
  const [zoomGroupJid, setZoomGroupJid] = useState(settings.zoomGroupJid || '');
  const [zoomGroupName, setZoomGroupName] = useState(settings.zoomGroupName || '');
  const [mrwGroupJid, setMrwGroupJid] = useState(settings.mrwGroupJid || '');
  const [mrwGroupName, setMrwGroupName] = useState(settings.mrwGroupName || '');
  const [domesaGroupJid, setDomesaGroupJid] = useState(settings.domesaGroupJid || '');
  const [domesaGroupName, setDomesaGroupName] = useState(settings.domesaGroupName || '');
  const [tealcaGroupJid, setTealcaGroupJid] = useState(settings.tealcaGroupJid || '');
  const [tealcaGroupName, setTealcaGroupName] = useState(settings.tealcaGroupName || '');
  const [groups, setGroups] = useState<WhatsAppGroupSummary[]>([]);
  const [loadingGroups, setLoadingGroups] = useState(false);
  const [groupsError, setGroupsError] = useState<string | null>(null);
  const autoLoadedGroupsRef = React.useRef(false);

  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    setBlacklist(Array.isArray(settings.blacklistPhones) ? settings.blacklistPhones : []);
    setTemplate(settings.messageTemplate);
    setMinDelaySec(settings.minDelaySec);
    setMaxDelaySec(settings.maxDelaySec);
    setAutoSendOnGreen(settings.autoSendOnGreen !== false);
    setAutoCaptureGroups(settings.autoCaptureGroups !== false);
    setZoomGroupJid(settings.zoomGroupJid || '');
    setZoomGroupName(settings.zoomGroupName || '');
    setMrwGroupJid(settings.mrwGroupJid || '');
    setMrwGroupName(settings.mrwGroupName || '');
    setDomesaGroupJid(settings.domesaGroupJid || '');
    setDomesaGroupName(settings.domesaGroupName || '');
    setTealcaGroupJid(settings.tealcaGroupJid || '');
    setTealcaGroupName(settings.tealcaGroupName || '');
  }, [settings]);

  // Auto-load WhatsApp groups once when connected so ZOOM/MRW selectors are ready immediately
  useEffect(() => {
    if (waState?.status !== 'connected' || autoLoadedGroupsRef.current) return;
    autoLoadedGroupsRef.current = true;
    void (async () => {
      try {
        const res = await api.getWhatsAppGroups();
        if (res.ok && Array.isArray(res.groups)) {
          setGroups(res.groups);
        }
      } catch {
        // Silent auto-load
      }
    })();
  }, [waState?.status]);

  const handleLoadGroups = async () => {
    setLoadingGroups(true);
    setGroupsError(null);
    try {
      const res = await api.getWhatsAppGroups();
      if (res.ok) {
        setGroups(res.groups || []);
        if ((res.groups || []).length === 0) {
          setGroupsError('No se encontraron grupos en esta cuenta de WhatsApp.');
        }
      } else {
        setGroupsError(res.error || 'No se pudieron cargar los grupos.');
      }
    } catch (err) {
      setGroupsError(
        err instanceof Error
          ? err.message
          : 'Conecta WhatsApp Baileys primero en PulsoATC para listar los grupos.'
      );
    } finally {
      setLoadingGroups(false);
    }
  };

  const handleAddBlacklist = (e: React.FormEvent) => {
    e.preventDefault();
    setBlacklistError(null);
    const norm = normalizeVenezuelanPhone(newBlacklistPhone);
    if (!norm.valid) {
      setBlacklistError(norm.error || 'Ingresa un teléfono móvil venezolano válido.');
      return;
    }
    if (blacklist.includes(norm.normalized)) {
      setBlacklistError('Ese número ya está en la lista negra.');
      return;
    }
    setBlacklist((prev) => [...prev, norm.normalized]);
    setNewBlacklistPhone('');
  };

  const handleRemoveBlacklist = (phone: string) => {
    setBlacklist((prev) => prev.filter((p) => p !== phone));
  };

  const insertToken = (token: string) => {
    setTemplate((prev) => `${prev}${prev.endsWith(' ') ? '' : ' '}${token}`);
  };

  const handleSaveAll = async () => {
    setSaving(true);
    setSaveError(null);
    setSavedNotice(null);
    try {
      const safeMin = Math.max(3, Math.min(30, Number(minDelaySec) || 5));
      const safeMax = Math.max(safeMin, Math.min(45, Number(maxDelaySec) || 9));
      await onSaveSettings({
        ...settings,
        storeName: FIXED_STORE_NAME,
        blacklistPhones: blacklist,
        messageTemplate: template.trim(),
        minDelaySec: safeMin,
        maxDelaySec: safeMax,
        autoSendOnGreen,
        autoCaptureGroups,
        zoomGroupJid,
        zoomGroupName,
        mrwGroupJid,
        mrwGroupName,
        domesaGroupJid,
        domesaGroupName,
        tealcaGroupJid,
        tealcaGroupName,
      });
      setSavedNotice('Configuración guardada y aplicada al semáforo.');
      setTimeout(() => setSavedNotice(null), 4000);
    } catch (err) {
      setSaveError(
        err instanceof Error ? err.message : 'No se pudo guardar la configuración.'
      );
    } finally {
      setSaving(false);
    }
  };

  const livePreview = renderMessageTemplate(template, {
    firstName: 'María Fernanda',
    lastName: 'González',
    courier: 'ZOOM',
    trackingNumber: '1048293751',
    destination: 'Caracas Chacao, Miranda',
  });

  const isWaConnected = waState?.status === 'connected';

  return (
    <div className="space-y-6">
      {saveError && (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900"
        >
          {saveError}
        </div>
      )}

      {savedNotice && (
        <div
          role="status"
          className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900 flex items-center gap-2"
        >
          <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-700" />
          <span>{savedNotice}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Sender Blacklist & Store Profile */}
        <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <div className="flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 text-amber-700" />
            <h2 className="text-base font-semibold text-slate-900">
              Lista negra de remitente (tu tienda)
            </h2>
          </div>

          <p className="text-sm text-slate-600 leading-relaxed">
            Gemini Vision ignorará automáticamente estos números al leer las guías. Si
            una guía llegara a quedar con alguno de estos teléfonos, el semáforo la
            bloqueará en rojo.
          </p>

          <div>
            <label
              htmlFor="store-name"
              className="block text-xs font-medium text-slate-700 mb-1"
            >
              Nombre de la tienda
            </label>
            <input
              id="store-name"
              type="text"
              value={FIXED_STORE_NAME}
              readOnly
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-medium text-slate-700 cursor-not-allowed focus:outline-none"
            />
          </div>

          <form onSubmit={handleAddBlacklist} className="space-y-2">
            <label
              htmlFor="add-blacklist-phone"
              className="block text-xs font-medium text-slate-700 mb-1"
            >
              Agregar teléfono de tienda / depósito
            </label>
            <div className="flex gap-2">
              <input
                id="add-blacklist-phone"
                type="text"
                value={newBlacklistPhone}
                onChange={(e) => setNewBlacklistPhone(e.target.value)}
                placeholder="Ej. 0412-5550000"
                className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-mono tabular-nums text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none"
              />
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Agregar</span>
              </button>
            </div>
            {blacklistError && (
              <p className="text-xs text-red-700">{blacklistError}</p>
            )}
          </form>

          <div className="border-t border-slate-200 pt-4">
            <div className="text-xs font-medium text-slate-500 mb-2">
              Teléfonos bloqueados ({blacklist.length})
            </div>
            {blacklist.length === 0 ? (
              <p className="text-xs text-slate-500">
                No hay teléfonos en lista negra. Agrega el número de tu tienda para
                evitar auto-envíos.
              </p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {blacklist.map((phone) => (
                  <li
                    key={phone}
                    className="py-2 flex items-center justify-between gap-2 text-sm"
                  >
                    <span className="font-mono text-slate-800 tabular-nums">
                      {phone}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleRemoveBlacklist(phone)}
                      aria-label={`Quitar ${phone} de la lista negra`}
                      className="p-1 text-slate-400 hover:text-red-700 rounded cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        {/* Editable WhatsApp Message Template & Anti-Ban Delay */}
        <section className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <div className="flex items-center gap-2">
            <MessageSquareText className="w-4 h-4 text-blue-700" />
            <h2 className="text-base font-semibold text-slate-900">
              Plantilla de mensaje y cola anti-bloqueo
            </h2>
          </div>

          <p className="text-sm text-slate-600">
            Personaliza el mensaje que acompaña la foto de cada guía. Usa las variables
            dinámicas para insertar los datos extraídos por Gemini Vision.
          </p>

          <div>
            <div className="flex flex-wrap items-center gap-1.5 mb-2">
              {TEMPLATE_TOKENS.map((tok) => (
                <button
                  key={tok}
                  type="button"
                  onClick={() => insertToken(tok)}
                  className="px-2.5 py-1 text-xs font-mono text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors cursor-pointer"
                >
                  + {tok}
                </button>
              ))}
            </div>

            <label htmlFor="message-template" className="sr-only">
              Plantilla de mensaje
            </label>
            <textarea
              id="message-template"
              rows={4}
              value={template}
              onChange={(e) => setTemplate(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 leading-relaxed focus:border-blue-600 focus:outline-none"
            />
          </div>

          <div className="rounded-lg border border-amber-200/80 bg-amber-50/50 p-4">
            <div className="text-xs font-medium text-amber-900 mb-1.5">
              Vista previa del mensaje al cliente
            </div>
            <p className="text-sm text-slate-800 whitespace-pre-wrap leading-relaxed">
              {livePreview}
            </p>
          </div>

          <div className="pt-2 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="min-delay-sec"
                className="flex items-center gap-1.5 text-xs font-medium text-slate-700 mb-1"
              >
                <Clock className="w-3.5 h-3.5 text-slate-500" />
                Pausa mínima anti-bloqueo (seg)
              </label>
              <input
                id="min-delay-sec"
                type="number"
                min={3}
                max={30}
                value={minDelaySec}
                onChange={(e) => setMinDelaySec(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-mono tabular-nums text-slate-900 focus:border-blue-600 focus:outline-none"
              />
            </div>
            <div>
              <label
                htmlFor="max-delay-sec"
                className="flex items-center gap-1.5 text-xs font-medium text-slate-700 mb-1"
              >
                <Clock className="w-3.5 h-3.5 text-slate-500" />
                Pausa máxima anti-bloqueo (seg)
              </label>
              <input
                id="max-delay-sec"
                type="number"
                min={3}
                max={45}
                value={maxDelaySec}
                onChange={(e) => setMaxDelaySec(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-mono tabular-nums text-slate-900 focus:border-blue-600 focus:outline-none"
              />
            </div>
          </div>

          <div className="pt-2 flex justify-end">
            <button
              type="button"
              disabled={saving}
              onClick={handleSaveAll}
              className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-60 cursor-pointer whitespace-nowrap"
            >
              <Save className="w-4 h-4" />
              <span>{saving ? 'Guardando...' : 'Guardar configuración'}</span>
            </button>
          </div>
        </section>
      </div>

      {/* WhatsApp Dispatch Groups Auto-Capture (Zoom & MRW) */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div className="space-y-1 max-w-2xl">
            <div className="flex items-center gap-2">
              <Radio
                className={`w-4 h-4 ${
                  autoCaptureGroups &&
                  (zoomGroupJid || mrwGroupJid || domesaGroupJid || tealcaGroupJid)
                    ? 'text-emerald-700'
                    : 'text-slate-400'
                }`}
              />
              <h2 className="text-base font-semibold text-slate-900">
                Captura automática de grupos WhatsApp (ZOOM, MRW, DOMESA y TEALCA)
              </h2>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              Las fotos enviadas a estos grupos internos entran directo a la bandeja de{' '}
              <strong className="font-medium text-slate-800">Despacho de Guías</strong> y
              quedan aisladas para que el bot conversacional Vale nunca responda dentro de
              los grupos.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center gap-4 shrink-0">
            <div className="flex items-center gap-2.5">
              <span className="text-xs font-medium text-slate-700">
                {autoCaptureGroups ? 'Escucha activa' : 'Escucha pausada'}
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={autoCaptureGroups}
                aria-label="Activar escucha automática de grupos"
                onClick={() => setAutoCaptureGroups((v) => !v)}
                className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                  autoCaptureGroups ? 'bg-emerald-700' : 'bg-slate-300'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                    autoCaptureGroups ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>
          </div>
        </div>

        {/* 24/7 Server Auto-Send Toggle (persisted) */}
        <div className="rounded-lg border border-emerald-200/80 bg-emerald-50/40 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="text-xs font-semibold text-slate-900">
              Modo Rápido 24/7 en el servidor (Auto-enviar guías en Verde sin PC encendida)
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              Si una guía del grupo queda en <strong>Verde</strong> en la 1ª o 2ª revisión automática, se envía sola por WhatsApp y marca el pedido como Despachado 24/7. Si sigue en Amarillo o Rojo tras 2 revisiones, se guarda en <strong>Pendientes de Revisión</strong> para revisarla manualmente.
            </p>
          </div>
          <div className="flex items-center gap-2.5 shrink-0">
            <span className="text-xs font-semibold text-emerald-800">
              {autoSendOnGreen ? 'Activo 24/7' : 'Manual'}
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={autoSendOnGreen}
              aria-label="Activar auto-envío 24/7 de guías en verde desde el servidor"
              onClick={() => setAutoSendOnGreen((v) => !v)}
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                autoSendOnGreen ? 'bg-emerald-700' : 'bg-slate-300'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                  autoSendOnGreen ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          </div>
        </div>

        <div className="pt-4 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            disabled={loadingGroups}
            onClick={handleLoadGroups}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-slate-800 bg-slate-100 border border-slate-300 rounded-lg hover:bg-slate-200 disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            {loadingGroups ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Users className="w-3.5 h-3.5" />
            )}
            <span>Cargar mis grupos de WhatsApp</span>
          </button>

          <span className="text-xs text-slate-500">
            {isWaConnected
              ? 'Usando la sesión activa de Baileys de PulsoATC.'
              : 'Conecta WhatsApp primero en la pestaña "WhatsApp Pedidos" para listar tus grupos.'}
          </span>
        </div>

        {groupsError && (
          <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
            {groupsError}
          </p>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label
              htmlFor="zoom-group-select"
              className="block text-xs font-medium text-slate-700 mb-1.5"
            >
              Grupo de Guías ZOOM
            </label>
            <select
              id="zoom-group-select"
              value={zoomGroupJid}
              onChange={(e) => {
                const jid = e.target.value;
                setZoomGroupJid(jid);
                const found = groups.find((g) => g.jid === jid);
                setZoomGroupName(found ? found.name : jid ? zoomGroupName : '');
              }}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
            >
              <option value="">Sin grupo asignado</option>
              {zoomGroupJid && !groups.some((g) => g.jid === zoomGroupJid) && (
                <option value={zoomGroupJid}>
                  {zoomGroupName || zoomGroupJid}
                </option>
              )}
              {groups.map((g) => (
                <option key={g.jid} value={g.jid}>
                  {g.name}
                  {g.participantCount ? ` (${g.participantCount} miembros)` : ''}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="mrw-group-select"
              className="block text-xs font-medium text-slate-700 mb-1.5"
            >
              Grupo de Guías MRW
            </label>
            <select
              id="mrw-group-select"
              value={mrwGroupJid}
              onChange={(e) => {
                const jid = e.target.value;
                setMrwGroupJid(jid);
                const found = groups.find((g) => g.jid === jid);
                setMrwGroupName(found ? found.name : jid ? mrwGroupName : '');
              }}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
            >
              <option value="">Sin grupo asignado</option>
              {mrwGroupJid && !groups.some((g) => g.jid === mrwGroupJid) && (
                <option value={mrwGroupJid}>{mrwGroupName || mrwGroupJid}</option>
              )}
              {groups.map((g) => (
                <option key={g.jid} value={g.jid}>
                  {g.name}
                  {g.participantCount ? ` (${g.participantCount} miembros)` : ''}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="domesa-group-select"
              className="block text-xs font-medium text-slate-700 mb-1.5"
            >
              Grupo de Guías DOMESA
            </label>
            <select
              id="domesa-group-select"
              value={domesaGroupJid}
              onChange={(e) => {
                const jid = e.target.value;
                setDomesaGroupJid(jid);
                const found = groups.find((g) => g.jid === jid);
                setDomesaGroupName(found ? found.name : jid ? domesaGroupName : '');
              }}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
            >
              <option value="">Sin grupo asignado</option>
              {domesaGroupJid && !groups.some((g) => g.jid === domesaGroupJid) && (
                <option value={domesaGroupJid}>
                  {domesaGroupName || domesaGroupJid}
                </option>
              )}
              {groups.map((g) => (
                <option key={g.jid} value={g.jid}>
                  {g.name}
                  {g.participantCount ? ` (${g.participantCount} miembros)` : ''}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="tealca-group-select"
              className="block text-xs font-medium text-slate-700 mb-1.5"
            >
              Grupo de Guías TEALCA
            </label>
            <select
              id="tealca-group-select"
              value={tealcaGroupJid}
              onChange={(e) => {
                const jid = e.target.value;
                setTealcaGroupJid(jid);
                const found = groups.find((g) => g.jid === jid);
                setTealcaGroupName(found ? found.name : jid ? tealcaGroupName : '');
              }}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
            >
              <option value="">Sin grupo asignado</option>
              {tealcaGroupJid && !groups.some((g) => g.jid === tealcaGroupJid) && (
                <option value={tealcaGroupJid}>
                  {tealcaGroupName || tealcaGroupJid}
                </option>
              )}
              {groups.map((g) => (
                <option key={g.jid} value={g.jid}>
                  {g.name}
                  {g.participantCount ? ` (${g.participantCount} miembros)` : ''}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="pt-2 flex justify-end">
          <button
            type="button"
            disabled={saving}
            onClick={handleSaveAll}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-60 cursor-pointer whitespace-nowrap"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{saving ? 'Guardando...' : 'Guardar grupos y ajustes'}</span>
          </button>
        </div>
      </section>

      {/* Integration Status Summary */}
      <section className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex items-center gap-2">
          <Server className="w-4 h-4 text-slate-700" />
          <h2 className="text-base font-semibold text-slate-900">
            {hideIntegrationKit
              ? 'Estado del módulo integrado en PulsoATC'
              : 'Seguridad de acceso y despliegue'}
          </h2>
        </div>

        <div className="mt-4 grid grid-cols-1 md:grid-cols-3 gap-6 text-sm">
          <div>
            <div className="text-xs text-slate-500">Almacenamiento de Guías</div>
            <div className="mt-1 font-mono text-xs text-slate-900 break-all">
              Motor activo: {health?.dbBackend || 'local-json'}
            </div>
            <p className="mt-1.5 text-xs text-slate-600">
              Conectado a Supabase y protegido bajo la sesión administrativa de PulsoATC
              sin doble inicio de sesión.
            </p>
          </div>

          <div>
            <div className="text-xs text-slate-500">Sesión de WhatsApp compartida</div>
            <div className="mt-1 font-mono text-xs text-slate-900 break-all">
              {waState?.status === 'connected'
                ? `Conectado · ${waState.connectedPhone || 'Baileys único'}`
                : 'Desconectado (vincular en WhatsApp Pedidos)'}
            </div>
            <p className="mt-1.5 text-xs text-slate-600">
              RAM actual del servidor:{' '}
              <span className="font-mono tabular-nums text-slate-800">
                {health ? `${health.memoryMb} MB` : '—'}
              </span>
              . Un solo socket Baileys para Vale y Despacho de Guías.
            </p>
          </div>

          <div>
            <div className="text-xs text-slate-500">Cruce automático de Pedidos Web</div>
            <div className="mt-1 font-mono text-xs text-slate-900">
              Supabase · tabla orders → Despachado
            </div>
            <p className="mt-1.5 text-xs text-slate-600">
              Al confirmarse el envío por WhatsApp, el pedido vinculado se actualiza
              automáticamente con courier, número de guía y fecha de despacho.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
