import React, { useState, useEffect } from 'react';
import {
  X,
  ZoomIn,
  ZoomOut,
  RotateCw,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Sparkles,
  ImageOff,
} from 'lucide-react';
import type { CourierType, GuideItem } from '../types/guiabot';

interface ImagePreviewModalProps {
  guide: GuideItem | null;
  onClose: () => void;
  onUpdateField: (
    id: string,
    patch: Partial<
      Pick<
        GuideItem,
        | 'firstName'
        | 'lastName'
        | 'phoneNormalized'
        | 'phoneRaw'
        | 'courier'
        | 'trackingNumber'
        | 'destination'
        | 'manuallyVerified'
        | 'selectedForDispatch'
      >
    >
  ) => void;
  onReanalyze?: (id: string) => void;
  reanalyzing?: boolean;
}

export function ImagePreviewModal({
  guide,
  onClose,
  onUpdateField,
  onReanalyze,
  reanalyzing = false,
}: ImagePreviewModalProps) {
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setZoom(1);
    setRotation(0);
    setImgError(false);
  }, [guide?.id]);

  useEffect(() => {
    if (!guide) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [guide, onClose]);

  if (!guide) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Vista previa de guía ${guide.trackingNumber || guide.fileName}`}
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 lg:p-8"
      onClick={onClose}
    >
      <div
        className="w-full max-w-6xl max-h-[92vh] bg-white rounded-xl border border-slate-200 overflow-hidden flex flex-col lg:flex-row shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Left: Zoomable photo canvas */}
        <div className="flex-1 bg-slate-950 flex flex-col min-h-[340px] lg:min-h-[600px]">
          <div className="h-12 px-4 border-b border-slate-800 flex items-center justify-between gap-4 text-slate-200">
            <span className="text-xs font-mono truncate">{guide.fileName}</span>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))))}
                aria-label="Alejar foto"
                className="p-1.5 rounded-md hover:bg-slate-800 text-slate-200 cursor-pointer"
              >
                <ZoomOut className="w-4 h-4" />
              </button>
              <span className="px-2 text-xs font-mono tabular-nums text-amber-300">
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(3, Number((z + 0.25).toFixed(2))))}
                aria-label="Acercar foto"
                className="p-1.5 rounded-md hover:bg-slate-800 text-slate-200 cursor-pointer"
              >
                <ZoomIn className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setRotation((r) => (r + 90) % 360)}
                aria-label="Rotar foto 90 grados"
                className="p-1.5 rounded-md hover:bg-slate-800 text-slate-200 cursor-pointer ml-1"
              >
                <RotateCw className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-auto flex items-center justify-center p-6">
            {guide.imageUrl && !imgError ? (
              <img
                src={guide.imageUrl}
                alt={`Foto de guía ${guide.courier} ${guide.trackingNumber}`}
                referrerPolicy="no-referrer"
                onError={() => setImgError(true)}
                style={{
                  transform: `scale(${zoom}) rotate(${rotation}deg)`,
                  transformOrigin: 'center center',
                }}
                className="max-h-[70vh] max-w-full object-contain rounded transition-transform duration-150 select-none"
              />
            ) : (
              <div className="flex flex-col items-center justify-center text-slate-400 gap-2 p-8">
                <ImageOff className="w-10 h-10" />
                <span className="text-sm">Vista previa no disponible</span>
              </div>
            )}
          </div>
        </div>

        {/* Right: Quick inline editor alongside photo */}
        <div className="w-full lg:w-[390px] bg-white border-t lg:border-t-0 lg:border-l border-slate-200 flex flex-col max-h-[45vh] lg:max-h-[92vh]">
          <div className="h-12 px-5 border-b border-slate-200 flex items-center justify-between shrink-0">
            <h3 className="text-sm font-semibold text-slate-900">
              Inspección y edición rápida
            </h3>
            <button
              type="button"
              onClick={onClose}
              aria-label="Cerrar vista previa"
              className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="p-5 overflow-y-auto space-y-4 flex-1">
            {/* Traffic-light status banner */}
            <div
              className={`rounded-lg border p-3 text-sm ${
                guide.status === 'green'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                  : guide.status === 'yellow'
                  ? 'border-amber-200 bg-amber-50 text-amber-900'
                  : 'border-red-200 bg-red-50 text-red-900'
              }`}
            >
              <div className="flex items-center gap-2 font-semibold">
                {guide.status === 'green' && <CheckCircle2 className="w-4 h-4 shrink-0" />}
                {guide.status === 'yellow' && <AlertTriangle className="w-4 h-4 shrink-0" />}
                {guide.status === 'red' && <XCircle className="w-4 h-4 shrink-0" />}
                <span>
                  {guide.status === 'green'
                    ? 'Verde · Listo para enviar'
                    : guide.status === 'yellow'
                    ? 'Amarillo · Requiere revisión'
                    : 'Rojo · Envío bloqueado'}
                </span>
              </div>
              {guide.issues.length > 0 && (
                <ul className="mt-1.5 space-y-1 text-xs">
                  {guide.issues.map((issue, idx) => (
                    <li key={idx}>• {issue}</li>
                  ))}
                </ul>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="modal-first-name"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Nombre destinatario
                </label>
                <input
                  id="modal-first-name"
                  type="text"
                  value={guide.firstName}
                  onChange={(e) =>
                    onUpdateField(guide.id, { firstName: e.target.value })
                  }
                  className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
                />
              </div>
              <div>
                <label
                  htmlFor="modal-last-name"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Apellido
                </label>
                <input
                  id="modal-last-name"
                  type="text"
                  value={guide.lastName}
                  onChange={(e) =>
                    onUpdateField(guide.id, { lastName: e.target.value })
                  }
                  className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="modal-phone"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Teléfono WhatsApp (+58)
              </label>
              <input
                id="modal-phone"
                type="text"
                value={guide.phoneNormalized || guide.phoneRaw}
                onChange={(e) =>
                  onUpdateField(guide.id, {
                    phoneRaw: e.target.value,
                    phoneNormalized: e.target.value,
                  })
                }
                placeholder="+584141234567"
                className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-mono tabular-nums text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div>
                <label
                  htmlFor="modal-courier"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Courier
                </label>
                <select
                  id="modal-courier"
                  value={guide.courier}
                  onChange={(e) =>
                    onUpdateField(guide.id, {
                      courier: e.target.value as CourierType,
                    })
                  }
                  className="w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm text-slate-900 bg-white focus:border-emerald-600 focus:outline-none"
                >
                  <option value="ZOOM">Zoom</option>
                  <option value="MRW">MRW</option>
                  <option value="DOMESA">Domesa</option>
                  <option value="TEALCA">Tealca</option>
                  <option value="OTRO">Otro</option>
                </select>
              </div>
              <div className="col-span-2">
                <label
                  htmlFor="modal-tracking"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Nº de Guía (
                  {guide.courier === 'ZOOM'
                    ? '10 dígitos'
                    : guide.courier === 'DOMESA'
                    ? '10–14 dígitos'
                    : guide.courier === 'TEALCA'
                    ? '7–12 dígitos'
                    : '11–15 dígitos'}
                  )
                </label>
                <input
                  id="modal-tracking"
                  type="text"
                  value={guide.trackingNumber}
                  onChange={(e) =>
                    onUpdateField(guide.id, { trackingNumber: e.target.value })
                  }
                  className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-mono tabular-nums text-slate-900 focus:border-emerald-600 focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="modal-destination"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Destino / Agencia
              </label>
              <input
                id="modal-destination"
                type="text"
                value={guide.destination}
                onChange={(e) =>
                  onUpdateField(guide.id, { destination: e.target.value })
                }
                className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </div>

            <div className="pt-2 flex items-center justify-between text-xs text-slate-500 border-t border-slate-100">
              <span>Confianza Gemini Vision</span>
              <span className="font-mono font-medium text-slate-800 tabular-nums">
                {Math.round(guide.confidence * 100)}%
              </span>
            </div>

            {guide.status !== 'green' && (
              <label className="flex items-center gap-2.5 pt-1 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={guide.manuallyVerified}
                  onChange={(e) =>
                    onUpdateField(guide.id, {
                      manuallyVerified: e.target.checked,
                      selectedForDispatch: e.target.checked,
                    })
                  }
                  className="w-4 h-4 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                />
                <span className="text-sm text-slate-800 font-medium">
                  Confiar en estos datos editados a mano
                </span>
              </label>
            )}
          </div>

          <div className="p-4 border-t border-slate-200 flex items-center justify-between gap-2 shrink-0 bg-slate-50">
            {onReanalyze && (
              <button
                type="button"
                disabled={reanalyzing}
                onClick={() => onReanalyze(guide.id)}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-100 disabled:opacity-50 cursor-pointer whitespace-nowrap active:scale-[0.98] transition-all"
              >
                <Sparkles className="w-3.5 h-3.5 text-emerald-700" aria-hidden="true" />
                <span>{reanalyzing ? 'Analizando...' : 'Re-leer con Gemini'}</span>
              </button>
            )}
            <div className="ml-auto flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-200/70 rounded-lg cursor-pointer whitespace-nowrap transition-colors"
              >
                Cerrar
              </button>
              <button
                type="button"
                onClick={() => {
                  onUpdateField(guide.id, {
                    manuallyVerified: true,
                    selectedForDispatch: true,
                  });
                  onClose();
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg cursor-pointer whitespace-nowrap active:scale-[0.98] transition-all"
              >
                <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Listo · Aprobar</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
