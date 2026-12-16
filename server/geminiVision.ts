import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import type { CourierType } from '../src/types/guiabot.ts';
import {
  cleanTrackingNumber,
  hasZoomDualPhoneMismatch,
  isPhoneBlacklisted,
  normalizeVenezuelanPhone,
} from '../src/lib/guideValidation.ts';

const PRIMARY_MODEL = 'gemini-3.5-flash';
const SECONDARY_MODEL = 'gemini-4-hydrogen';
const TERTIARY_MODEL = 'gemini-3.5-flash-lite';
const QUATERNARY_MODEL = 'gemini-3.1-flash-lite';
const REQUEST_TIMEOUT_MS = 18_000;
const FALLBACK_TIMEOUT_MS = 20_000;
const MAX_TOTAL_ELAPSED_MS = 45_000;

let cachedClient: GoogleGenAI | null = null;

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY no está configurada en el servidor. Configúrala en Settings > Secrets o variables de entorno.'
    );
  }
  if (!cachedClient) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        timeout: REQUEST_TIMEOUT_MS,
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedClient;
}

export interface ExtractedGuideData {
  firstName: string;
  lastName: string;
  cedula?: string;
  phoneRaw: string;
  phoneNormalized: string;
  courier: CourierType;
  trackingNumber: string;
  destination: string;
  confidence: number;
  notes?: string;
  modelUsed?: string;
  durationMs?: number;
}

function isFatalAuthError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err || '')).toLowerCase();
  return (
    msg.includes('api_key_invalid') ||
    msg.includes('permission_denied') ||
    msg.includes('gemini_api_key') ||
    /\b(401|403)\b/.test(msg)
  );
}

export function isFallbackEligibleError(err: unknown): boolean {
  if (isFatalAuthError(err)) return false;
  const msg = (err instanceof Error ? err.message : String(err || '')).toLowerCase();
  return (
    msg.includes('503') ||
    msg.includes('500') ||
    msg.includes('502') ||
    msg.includes('504') ||
    msg.includes('internal') ||
    msg.includes('unavailable') ||
    msg.includes('high demand') ||
    msg.includes('overloaded') ||
    msg.includes('429') ||
    msg.includes('resource_exhausted') ||
    msg.includes('404') ||
    msg.includes('not_found') ||
    msg.includes('not found') ||
    msg.includes('timeout') ||
    msg.includes('timed out') ||
    msg.includes('aborted') ||
    msg.includes('fetch failed') ||
    msg.includes('econnreset') ||
    msg.includes('etimedout') ||
    msg.includes('socket') ||
    msg.includes('network') ||
    msg.includes('empty') ||
    msg.includes('vacía') ||
    msg.includes('json') ||
    msg.includes('syntaxerror') ||
    msg.includes('unexpected token') ||
    msg.includes('safety') ||
    msg.includes('recitation') ||
    msg.includes('sin datos legibles')
  );
}

export function parseVisionJsonSafely(rawText: string): Partial<ExtractedGuideData> {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) {
    throw new Error('Gemini Vision devolvió una respuesta vacía.');
  }

  // Strip optional ```json ... ``` fences if any model wraps structured output
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  const tryParse = (candidate: string): Partial<ExtractedGuideData> | null => {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Partial<ExtractedGuideData>;
      }
    } catch {
      // fall through
    }
    return null;
  };

  const direct = tryParse(unfenced);
  if (direct) return direct;

  // Recover the outermost JSON object if the model prefixed/suffixed extra text
  const firstBrace = unfenced.indexOf('{');
  const lastBrace = unfenced.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    const recovered = tryParse(unfenced.slice(firstBrace, lastBrace + 1));
    if (recovered) return recovered;
  }

  throw new Error('Gemini Vision devolvió JSON inválido.');
}

export function formatGeminiError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err || '');
  const lower = raw.toLowerCase();

  if (lower.includes('timeout') || lower.includes('timed out') || lower.includes('aborted')) {
    return 'Tardó más de 15s — saltada para reintento automático al final del lote.';
  }
  if (
    lower.includes('503') ||
    lower.includes('unavailable') ||
    lower.includes('high demand') ||
    lower.includes('overloaded')
  ) {
    return 'Servicio ocupado temporalmente — edita manualmente o pulsa ✨.';
  }
  if (lower.includes('429') || lower.includes('resource_exhausted')) {
    return 'Límite momentáneo de Gemini alcanzado — espera unos segundos o pulsa ✨.';
  }
  if (lower.includes('api_key_invalid') || lower.includes('permission_denied') || lower.includes('403')) {
    return 'Clave GEMINI_API_KEY inválida o sin permisos. Verifica tu variable en Render.';
  }
  if (lower.includes('404') || lower.includes('not_found') || lower.includes('not found')) {
    return 'Modelo de Gemini no disponible con esta API key — verifica tu clave en Google AI Studio.';
  }
  if (lower.includes('gemini_api_key')) {
    return raw;
  }
  return 'No se pudo leer automáticamente — edita los campos o pulsa ✨.';
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`Timeout after ${ms}ms`));
        }, ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function callVisionModel(
  ai: GoogleGenAI,
  model: string,
  base64Data: string,
  mimeType: string,
  systemInstruction: string,
  timeoutMs: number,
  isRetryPass: boolean
) {
  const thinkingLevel =
    !isRetryPass && model === QUATERNARY_MODEL
      ? ThinkingLevel.MINIMAL
      : ThinkingLevel.LOW;

  return withTimeout(
    ai.models.generateContent({
      model,
      contents: {
        parts: [
          {
            inlineData: {
              mimeType,
              data: base64Data,
            },
          },
          {
            text: 'Extrae SOLO los datos del DESTINATARIO de esta guía (MRW digital o foto ZOOM, incluso si la foto está rotada 90°, 180° o 270°) y responde únicamente en JSON.',
          },
        ],
      },
      config: {
        systemInstruction,
        thinkingConfig: { thinkingLevel },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            firstName: {
              type: Type.STRING,
              description: 'Nombre(s) del destinatario sin cédula.',
            },
            lastName: {
              type: Type.STRING,
              description: 'Apellido(s) del destinatario sin cédula.',
            },
            cedula: {
              type: Type.STRING,
              description:
                'Cédula o RIF del destinatario si aparece visible en la guía (ej. V-19585293 o 19585293). Vacío si no aparece.',
            },
            phoneRaw: {
              type: Type.STRING,
              description:
                'Teléfono móvil VE del destinatario (0412/0422/0414/0424/0416/0426), sin cero después de +58. En ZOOM, si aparecen dos separados por /, devuelve ambos tal cual con la / para validación cruzada.',
            },
            courier: {
              type: Type.STRING,
              description: 'ZOOM, MRW u OTRO',
            },
            trackingNumber: {
              type: Type.STRING,
              description: 'Solo dígitos (10 Zoom, 11-15 MRW).',
            },
            destination: {
              type: Type.STRING,
              description: 'Ciudad/estado o agencia breve.',
            },
            confidence: {
              type: Type.NUMBER,
              description: 'Confianza 0.0 a 1.0.',
            },
          },
          required: [
            'firstName',
            'lastName',
            'phoneRaw',
            'courier',
            'trackingNumber',
            'destination',
            'confidence',
          ],
        },
      },
    }),
    timeoutMs
  );
}

export async function analyzeShippingGuideImage(
  base64Data: string,
  mimeType: string,
  blacklistPhones: string[],
  options?: { retryPass?: boolean }
): Promise<ExtractedGuideData> {
  const ai = getGeminiClient();
  const startedAt = Date.now();
  const isRetryPass = Boolean(options?.retryPass);

  const blacklistText =
    blacklistPhones.length > 0 ? blacklistPhones.join(', ') : 'Ninguno';

  // Ultra-compact prompt tuned for digital MRW PDFs/screenshots and photographed ZOOM thermal labels (including rotated photos)
  const systemInstruction = `OCR preciso para guías Venezuela (MRW digital y foto ZOOM). La foto puede estar rotada 90°, 180° o 270° o ligeramente inclinada: oriéntala mentalmente antes de leer. Lee SOLO la zona del DESTINATARIO; ignora QR, barras, precios y remitente.
- MRW (guía digital): trackingNumber = 11-15 dígitos bajo "TRACKING". Ignora "REMITENTE:". En "DEST:" toma nombre/apellido (sin cédula V-/E-/J-), "TLF:" a la derecha y ciudad/estado breve en "DIR:" o "DESTINO:".
- ZOOM (etiqueta física): trackingNumber = 10 dígitos al lado de "ZOOM". Ignora "Remitente:" y "Origen:". En "Destinatario:" toma nombre/apellido UNA vez (suele repetirse con guion). En "Destino:" busca "(Telf. ...)" — si imprime el número dos veces con "/" (ej. 04246688686/4246688686), transcribe ambos tal cual con la "/" para verificación cruzada.
- SEGURIDAD CRÍTICA: NUNCA adivines dígitos borrosos del teléfono. Si algún dígito del teléfono es pequeño, borroso o dudoso (ej. 6/8/9/3/5), asigna confidence <= 0.72 para que pase a revisión manual.
- LISTA NEGRA (remitente, NUNCA usar): ${blacklistText}. Si solo aparece ese número, phoneRaw="" y confidence=0.2.
- Móviles VE válidos: 0412, 0422, 0414, 0424, 0416, 0426 (11 dígitos con 0 inicial, o 10 dígitos tras +58; NUNCA pongas +580...). trackingNumber solo dígitos.`;

  // Resilient 4-model failover chain starting with full flagship gemini-3.5-flash (2.0s, superior OCR on rotated/thermal labels)
  // across independent Gemini serving pools so any 503/500/timeout/JSON glitch automatically fails over cleanly.
  const modelChain = isRetryPass
    ? [PRIMARY_MODEL, SECONDARY_MODEL, TERTIARY_MODEL, QUATERNARY_MODEL]
    : [PRIMARY_MODEL, SECONDARY_MODEL, TERTIARY_MODEL, QUATERNARY_MODEL];

  let parsed: Partial<ExtractedGuideData> | null = null;
  let modelUsed = modelChain[0];
  let lastError: unknown = null;

  for (let i = 0; i < modelChain.length; i++) {
    const candidateModel = modelChain[i];
    const isLastAttempt = i === modelChain.length - 1;
    modelUsed = candidateModel;
    try {
      const response = await callVisionModel(
        ai,
        candidateModel,
        base64Data,
        mimeType,
        systemInstruction,
        i === 0 && !isRetryPass ? REQUEST_TIMEOUT_MS : FALLBACK_TIMEOUT_MS,
        isRetryPass
      );
      const candidateParsed = parseVisionJsonSafely(response.text ?? '');
      const hasAnySignal = Boolean(
        String(candidateParsed.trackingNumber || '').replace(/\D/g, '') ||
          String(candidateParsed.phoneRaw || '').replace(/\D/g, '') ||
          String(candidateParsed.firstName || '').trim() ||
          String(candidateParsed.lastName || '').trim()
      );
      if (!hasAnySignal && !isLastAttempt) {
        throw new Error(`Modelo ${candidateModel} devolvió JSON sin datos legibles.`);
      }
      parsed = candidateParsed;
      break;
    } catch (err) {
      lastError = err;
      const errMsg = err instanceof Error ? err.message : String(err || '');
      console.warn(
        `[GeminiVision] ${candidateModel} falló (intento ${i + 1}/${modelChain.length}, retryPass=${isRetryPass}): ${errMsg.slice(0, 180)}`
      );
      if (isFatalAuthError(err) || isLastAttempt) {
        break;
      }
      const isTimeout = /timeout|timed out|aborted/i.test(errMsg);
      const canFailover = isFallbackEligibleError(err) || isTimeout;
      if (!canFailover) {
        break;
      }
      // Stop if total elapsed time already exceeds budget so batches never stall forever
      if (Date.now() - startedAt > MAX_TOTAL_ELAPSED_MS) {
        break;
      }
      // Brief backoff before switching to the next independent model pool
      await new Promise((r) => setTimeout(r, isTimeout ? 350 : 650));
    }
  }

  if (!parsed) {
    throw new Error(formatGeminiError(lastError));
  }
  const rawCourier = String(parsed.courier || 'OTRO').toUpperCase();
  let courier: CourierType = rawCourier.includes('ZOOM')
    ? 'ZOOM'
    : rawCourier.includes('MRW')
    ? 'MRW'
    : 'OTRO';

  const cleanedTracking = cleanTrackingNumber(String(parsed.trackingNumber || ''));
  // Auto-infer courier if digits clearly match Zoom (10 digits) or MRW (14-15 digits)
  if (courier === 'OTRO') {
    if (/^\d{10}$/.test(cleanedTracking)) courier = 'ZOOM';
    else if (/^\d{13,15}$/.test(cleanedTracking)) courier = 'MRW';
  }

  const phoneRaw = String(parsed.phoneRaw || '').trim();
  const norm = normalizeVenezuelanPhone(phoneRaw);

  const finalPhoneNormalized = norm.valid ? norm.normalized : phoneRaw;
  let confidence =
    typeof parsed.confidence === 'number' && !Number.isNaN(parsed.confidence)
      ? Math.max(0, Math.min(1, parsed.confidence))
      : 0.9;

  let notes = parsed.notes ? String(parsed.notes).trim() : undefined;

  // Hard safeguard: if ZOOM's dual-printed phone halves disagree by 1-4 digits, force Yellow manual review
  if (hasZoomDualPhoneMismatch(phoneRaw)) {
    confidence = Math.min(confidence, 0.72);
    notes = 'Los dos teléfonos impresos en la etiqueta ZOOM no coinciden — revisar dígitos antes de enviar.';
  }

  // Hard safeguard: if Gemini still returned a blacklisted phone, keep it flagged so traffic light marks RED
  if (isPhoneBlacklisted(finalPhoneNormalized, blacklistPhones)) {
    confidence = Math.min(confidence, 0.3);
  }

  // Extract Venezuelan ID (e.g. V-19585293) if returned or embedded near recipient name
  const embeddedIdMatch = `${String(parsed.cedula || '')} ${String(parsed.firstName || '')} ${String(parsed.lastName || '')}`.match(
    /\b([VEJG]-?\d{6,10}|\d{7,9})\b/i
  );
  const rawCedula = String(parsed.cedula || embeddedIdMatch?.[1] || '')
    .replace(/[^VEJG0-9-]/gi, '')
    .trim();
  const cedula = rawCedula.replace(/\D/g, '').length >= 6 ? rawCedula : undefined;

  // Strip stray Venezuelan ID fragments (e.g. V-19585293) if any slipped into lastName
  const cleanNamePart = (val: string) =>
    val
      .replace(/\b[VEJG]-?\d{6,10}\b/gi, '')
      .replace(/\s+/g, ' ')
      .trim();

  return {
    firstName: cleanNamePart(String(parsed.firstName || '')),
    lastName: cleanNamePart(String(parsed.lastName || '')),
    cedula,
    phoneRaw,
    phoneNormalized: finalPhoneNormalized,
    courier,
    trackingNumber: cleanedTracking,
    destination: String(parsed.destination || '').trim(),
    confidence,
    notes,
    modelUsed,
    durationMs: Date.now() - startedAt,
  };
}
