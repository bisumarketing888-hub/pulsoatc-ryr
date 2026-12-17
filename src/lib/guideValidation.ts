import type { CourierType, GuideItem, TrafficLightStatus } from '../types/guiabot.ts';

const VENEZUELAN_MOBILE_PREFIXES: Record<string, string> = {
  '412': 'Digitel',
  '422': 'Digitel',
  '414': 'Movistar',
  '424': 'Movistar',
  '416': 'Movilnet',
  '426': 'Movilnet',
};

export interface PhoneNormalizationResult {
  normalized: string;
  valid: boolean;
  operator?: string;
  error?: string;
}

function normalizeSinglePhoneCandidate(candidate: string): PhoneNormalizationResult {
  const input = (candidate ?? '').trim();
  if (!input) {
    return { normalized: '', valid: false, error: 'Teléfono vacío' };
  }

  let digits = input.replace(/\D/g, '');

  // Strip repeated international prefixes (0058 or 58, e.g. TEALCA's "+58580412...")
  while (digits.startsWith('0058') && digits.length >= 14) {
    digits = digits.slice(4);
  }
  while (digits.startsWith('58') && digits.length >= 12) {
    digits = digits.slice(2);
  }

  // Strip leading national zero (0414 -> 414), including malformed "+58 0412..." cases
  if (
    digits.startsWith('0') &&
    (digits.length === 11 ||
      (digits.length >= 10 && Boolean(VENEZUELAN_MOBILE_PREFIXES[digits.slice(1, 4)])))
  ) {
    digits = digits.slice(1);
  }

  if (digits.length !== 10) {
    return {
      normalized: input,
      valid: false,
      error: `Longitud inválida (${digits.length} dígitos; se esperan 10 dígitos móviles tras +58)`,
    };
  }

  const prefix = digits.slice(0, 3);
  const operator = VENEZUELAN_MOBILE_PREFIXES[prefix];
  if (!operator) {
    return {
      normalized: `+58${digits}`,
      valid: false,
      error: `Prefijo 0${prefix} no corresponde a telefonía móvil de Venezuela (0412/0422/0414/0424/0416/0426)`,
    };
  }

  return {
    normalized: `+58${digits}`,
    valid: true,
    operator,
  };
}

/**
 * Normalizes any Venezuelan mobile phone input (e.g. 0414-8821934, 412 555 0000,
 * +58 (424) 319-4820, 00584167742091, or Zoom's "04246688686/4246688686")
 * to canonical E.164 format (+584XXYYYYYYY).
 */
export function normalizeVenezuelanPhone(raw: string): PhoneNormalizationResult {
  const input = (raw ?? '').trim();
  if (!input) {
    return { normalized: '', valid: false, error: 'Teléfono vacío' };
  }

  // Handle Zoom thermal labels that list two phones separated by "/", ",", ";", or "|"
  if (/[\/,;|]/.test(input)) {
    const parts = input
      .split(/[\/,;|]+/)
      .map((p) => p.trim())
      .filter(Boolean);
    for (const part of parts) {
      const res = normalizeSinglePhoneCandidate(part);
      if (res.valid) {
        return res;
      }
    }
    if (parts.length > 0) {
      return normalizeSinglePhoneCandidate(parts[0]);
    }
  }

  return normalizeSinglePhoneCandidate(input);
}

/**
 * ZOOM thermal labels print the recipient's phone twice separated by "/"
 * (e.g. "04246688686/4246688686"). If both halves normalize to valid VE numbers
 * that are nearly identical (>=6 matching digits) yet differ by 1-4 digits,
 * that strongly signals an OCR misread on blurry print -> flag for Yellow review!
 */
export function hasZoomDualPhoneMismatch(raw: string): boolean {
  const input = (raw ?? '').trim();
  if (!/[\/,;|]/.test(input)) return false;

  const parts = input
    .split(/[\/,;|]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length < 2) return false;

  const first = normalizeSinglePhoneCandidate(parts[0]);
  const second = normalizeSinglePhoneCandidate(parts[1]);
  if (!first.valid || !second.valid) return false;
  if (first.normalized === second.normalized) return false;

  // Compare the 10 national digits after "+58"
  const d1 = first.normalized.slice(3);
  const d2 = second.normalized.slice(3);
  let samePos = 0;
  for (let i = 0; i < Math.min(d1.length, d2.length); i++) {
    if (d1[i] === d2[i]) samePos += 1;
  }
  return samePos >= 6;
}

export function cleanTrackingNumber(raw: string): string {
  return (raw ?? '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
}

export interface TrackingValidationResult {
  cleaned: string;
  valid: boolean;
  error?: string;
}

/**
 * Validates Venezuelan courier tracking codes:
 * - ZOOM: strictly 10 digits
 * - MRW: 11 to 15 digits
 */
export function validateTrackingNumber(
  courier: CourierType,
  rawTracking: string
): TrackingValidationResult {
  const cleaned = cleanTrackingNumber(rawTracking);
  if (!cleaned) {
    return { cleaned: '', valid: false, error: 'Número de guía vacío' };
  }

  if (courier === 'ZOOM') {
    if (!/^\d{10}$/.test(cleaned)) {
      return {
        cleaned,
        valid: false,
        error: `Guía Zoom debe tener exactamente 10 dígitos (actual: ${cleaned.length})`,
      };
    }
    return { cleaned, valid: true };
  }

  if (courier === 'MRW') {
    if (!/^\d{11,15}$/.test(cleaned)) {
      return {
        cleaned,
        valid: false,
        error: `Guía MRW debe tener entre 11 y 15 dígitos (actual: ${cleaned.length})`,
      };
    }
    return { cleaned, valid: true };
  }

  if (courier === 'DOMESA') {
    if (!/^\d{10,14}$/.test(cleaned)) {
      return {
        cleaned,
        valid: false,
        error: `Guía Domesa debe tener entre 10 y 14 dígitos (actual: ${cleaned.length})`,
      };
    }
    return { cleaned, valid: true };
  }

  if (courier === 'TEALCA') {
    if (!/^\d{7,12}$/.test(cleaned)) {
      return {
        cleaned,
        valid: false,
        error: `Guía Tealca debe tener entre 7 y 12 dígitos (actual: ${cleaned.length})`,
      };
    }
    return { cleaned, valid: true };
  }

  if (cleaned.length < 6) {
    return {
      cleaned,
      valid: false,
      error: 'Número de guía demasiado corto',
    };
  }

  return { cleaned, valid: true };
}

/**
 * Compares a phone against the configurable sender blacklist regardless of formatting.
 */
export function isPhoneBlacklisted(phone: string, blacklist: string[]): boolean {
  const target = normalizeVenezuelanPhone(phone);
  const targetDigits = target.valid
    ? target.normalized
    : (phone ?? '').replace(/\D/g, '');
  if (!targetDigits) return false;

  for (const entry of blacklist) {
    const normEntry = normalizeVenezuelanPhone(entry);
    const entryKey = normEntry.valid
      ? normEntry.normalized
      : (entry ?? '').replace(/\D/g, '');
    if (entryKey && entryKey === targetDigits) {
      return true;
    }
  }
  return false;
}

export interface EvaluationContext {
  blacklist: string[];
  batchItems: Array<Pick<GuideItem, 'id' | 'trackingNumber' | 'phoneNormalized'>>;
  alreadySentTrackingNumbers: Set<string>;
}

export interface EvaluationResult {
  status: TrafficLightStatus;
  issues: string[];
  phoneNormalized: string;
  trackingCleaned: string;
  canDispatch: boolean;
}

/**
 * Detects permanent WhatsApp rejection when a phone number is not registered on WhatsApp.
 * Retrying the exact same phone number will never succeed until the operator edits the phone.
 */
export function isPermanentNoWhatsAppError(message?: string | null): boolean {
  const raw = String(message || '').trim();
  if (!raw) return false;
  return /no\s+tiene\s+cuenta\s+activa\s+de\s+whatsapp|no\s+est[aá]\s+registrad[oa]\s+en\s+whatsapp/i.test(
    raw
  );
}

/**
 * Computes the Traffic-Light status (Verde / Amarillo / Rojo) for a single guide row.
 */
export function evaluateGuideItem(
  item: Pick<
    GuideItem,
    | 'id'
    | 'firstName'
    | 'lastName'
    | 'phoneRaw'
    | 'phoneNormalized'
    | 'courier'
    | 'trackingNumber'
    | 'destination'
    | 'confidence'
    | 'manuallyVerified'
    | 'analysisState'
    | 'analysisError'
    | 'dispatchStatus'
  > & {
    issues?: string[];
  },
  ctx: EvaluationContext
): EvaluationResult {
  const redIssues: string[] = [];
  const yellowIssues: string[] = [];

  if (item.analysisState === 'pending' || item.analysisState === 'analyzing') {
    return {
      status: 'yellow',
      issues: [],
      phoneNormalized: item.phoneNormalized || '',
      trackingCleaned: cleanTrackingNumber(item.trackingNumber || ''),
      canDispatch: false,
    };
  }

  if (item.dispatchStatus === 'queued' || item.dispatchStatus === 'sent') {
    const phoneRes = normalizeVenezuelanPhone(item.phoneNormalized || item.phoneRaw);
    return {
      status: 'green',
      issues: [],
      phoneNormalized: phoneRes.normalized,
      trackingCleaned: cleanTrackingNumber(item.trackingNumber || ''),
      canDispatch: false,
    };
  }

  if (item.analysisState === 'error' && !item.manuallyVerified) {
    redIssues.push(item.analysisError || 'Error al analizar la imagen');
  }

  // Keep permanent "no active WhatsApp account" failures strictly blocked in RED until phone is changed
  const existingPermanentWaError =
    (item.issues || []).find((iss) => isPermanentNoWhatsAppError(iss)) ||
    (isPermanentNoWhatsAppError(item.analysisError) ? item.analysisError : undefined);
  if (existingPermanentWaError) {
    redIssues.push(existingPermanentWaError);
  } else if (item.dispatchStatus === 'failed' && !item.manuallyVerified) {
    const lastFailureMsg =
      (item.issues || []).find((iss) => Boolean(iss && iss.trim())) ||
      'Envío previo fallido por WhatsApp';
    redIssues.push(lastFailureMsg);
  }

  const phoneInput = item.phoneNormalized || item.phoneRaw;
  const phoneRes = normalizeVenezuelanPhone(phoneInput);
  const normalizedPhone = phoneRes.normalized;

  if (!phoneRes.valid) {
    redIssues.push(phoneRes.error || 'Teléfono inválido');
  } else if (isPhoneBlacklisted(normalizedPhone, ctx.blacklist)) {
    redIssues.push('Teléfono coincide con la lista negra (remitente/tienda)');
  }

  const trackingRes = validateTrackingNumber(item.courier, item.trackingNumber);
  if (!trackingRes.valid) {
    // When operator manually verified the row, accept any non-empty tracking code (>= 4 chars)
    if (!(item.manuallyVerified && trackingRes.cleaned.length >= 4)) {
      redIssues.push(trackingRes.error || 'Número de guía inválido');
    }
  }

  if (!item.firstName.trim()) {
    redIssues.push('Falta el nombre del destinatario');
  }

  // Check duplicate tracking in batch / history (operator can override via manual verification)
  if (trackingRes.cleaned && !item.manuallyVerified) {
    const dupInBatch = ctx.batchItems.some(
      (other) =>
        other.id !== item.id &&
        cleanTrackingNumber(other.trackingNumber) === trackingRes.cleaned
    );
    if (dupInBatch) {
      redIssues.push('Guía duplicada dentro de este mismo lote');
    }

    if (ctx.alreadySentTrackingNumbers.has(trackingRes.cleaned)) {
      redIssues.push('Esta guía ya fue enviada anteriormente en el historial');
    }
  }

  // Warnings (Yellow) — cleared automatically when manuallyVerified is true
  if (phoneRes.valid && !isPhoneBlacklisted(normalizedPhone, ctx.blacklist)) {
    const dupPhoneInBatch = ctx.batchItems.some(
      (other) =>
        other.id !== item.id &&
        normalizeVenezuelanPhone(other.phoneNormalized).normalized === normalizedPhone
    );
    if (dupPhoneInBatch && !item.manuallyVerified) {
      yellowIssues.push('Mismo teléfono repetido en el lote (verifica si son 2 paquetes)');
    }
  }

  if (item.confidence <= 0.5 && !item.manuallyVerified) {
    redIssues.push(
      `Confianza de lectura OCR baja (${Math.round(item.confidence * 100)}%)`
    );
  } else if (item.confidence < 0.85 && !item.manuallyVerified) {
    yellowIssues.push(
      `Confianza de lectura OCR baja (${Math.round(item.confidence * 100)}%)`
    );
  }

  if (!item.destination.trim() && !item.manuallyVerified) {
    yellowIssues.push('Destino no detectado');
  }

  if (item.courier === 'OTRO' && !item.manuallyVerified) {
    yellowIssues.push('Empresa de envío no identificada como Zoom o MRW');
  }

  if (redIssues.length > 0) {
    return {
      status: 'red',
      issues: [...redIssues, ...yellowIssues],
      phoneNormalized: normalizedPhone,
      trackingCleaned: trackingRes.cleaned,
      canDispatch: false,
    };
  }

  if (yellowIssues.length > 0) {
    return {
      status: 'yellow',
      issues: yellowIssues,
      phoneNormalized: normalizedPhone,
      trackingCleaned: trackingRes.cleaned,
      canDispatch: false,
    };
  }

  return {
    status: 'green',
    issues: [],
    phoneNormalized: normalizedPhone,
    trackingCleaned: trackingRes.cleaned,
    canDispatch: true,
  };
}

/**
 * Re-evaluates every guide item in a batch (ensuring cross-row duplicate detection is consistent).
 */
export function evaluateBatch(
  items: GuideItem[],
  blacklist: string[],
  alreadySentTrackingNumbers: Set<string>
): GuideItem[] {
  const summaryList = items.map((it) => ({
    id: it.id,
    trackingNumber: it.trackingNumber,
    phoneNormalized: it.phoneNormalized || it.phoneRaw,
  }));

  return items.map((item) => {
    const res = evaluateGuideItem(item, {
      blacklist,
      batchItems: summaryList,
      alreadySentTrackingNumbers,
    });
    return {
      ...item,
      phoneNormalized: res.phoneNormalized,
      trackingNumber: res.trackingCleaned || item.trackingNumber,
      status: res.status,
      issues: res.issues,
      selectedForDispatch: res.canDispatch ? item.selectedForDispatch : false,
    };
  });
}

export const PREVIOUS_DEFAULT_MESSAGE_TEMPLATE =
  '¡Hola {nombre}! Tu pedido ya fue despachado por *{courier}* con destino a *{destino}*. Adjunto te enviamos la foto de tu guía Nº *{guia}*. ¡Gracias por tu compra!';

export const DEFAULT_MESSAGE_TEMPLATE =
  '¡Hola {nombre}! Tu pedido ya fue despachado por *{courier}* con destino a *{destino}*. Adjunto te enviamos la foto de tu guía Nº *{guia}*. ¡Gracias por tu compra!\n\nLe recordamos que tendrá *3 días de gracia* una vez que reciba la mercancía para poder hacer cualquier reclamo.';

export function stripValePersonaFromGuideMessage(text: string): string {
  return String(text || '')
    .replace(/\b[Ss]oy\s+Vale\s+de\s+Bisuter[ií]a\s*888[^.!?\n]*[.!?\s]*/g, '')
    .replace(/\bte\s+saluda\s+Vale(?:\s+de\s+Bisuter[ií]a\s*888)?[^.!?\n]*[.!?\s]*/gi, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/ *\n */g, '\n')
    .trim();
}

export function renderMessageTemplate(
  template: string,
  guide: {
    firstName: string;
    lastName: string;
    courier: string;
    trackingNumber: string;
    destination: string;
  }
): string {
  const firstName = guide.firstName.trim() || 'cliente';
  const lastName = guide.lastName.trim();
  const fullName = [firstName, lastName].filter(Boolean).join(' ');
  const courierLabel = guide.courier === 'OTRO' ? 'Courier' : guide.courier;
  const destination = guide.destination.trim() || 'tu ciudad';

  const rendered = template
    .replace(/\{nombre_completo\}/gi, fullName)
    .replace(/\{nombre\}/gi, firstName)
    .replace(/\{apellido\}/gi, lastName)
    .replace(/\{courier\}/gi, courierLabel)
    .replace(/\{guia\}/gi, guide.trackingNumber.trim())
    .replace(/\{destino\}/gi, destination);

  return stripValePersonaFromGuideMessage(rendered);
}

/**
 * Computes randomized anti-ban delay in milliseconds clamped safely between 3s and 30s.
 */
export function calculateAntiBanDelayMs(
  minSeconds: number,
  maxSeconds: number,
  rng: () => number = Math.random
): number {
  const safeMin = Math.max(3, Math.min(30, Math.round(minSeconds)));
  const safeMax = Math.max(safeMin, Math.min(30, Math.round(maxSeconds)));
  const span = safeMax - safeMin;
  const chosenSec = safeMin + rng() * span;
  return Math.round(chosenSec * 1000);
}
