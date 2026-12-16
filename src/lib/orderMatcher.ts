import { normalizeVenezuelanPhone } from './guideValidation.ts';
import type { OrderMatchResult, WebOrderMatchCandidate } from '../types/guiabot.ts';

const CLOSED_ORDER_STATUS_PATTERNS = [
  'despachad',
  'enviad',
  'entregad',
  'cancelad',
  'anulad',
  'reembolsad',
  'devuelt',
  'dispatched',
  'shipped',
  'delivered',
  'cancelled',
  'canceled',
  'refunded',
  'completed',
];

/**
 * Normalizes any Venezuelan phone representation (e.g., "+58 422-3050288",
 * "04148821934", "+5804129003969", "04246688686/4246688686") into its
 * canonical 10-digit national mobile core (e.g., "4223050288").
 */
export function extractVenezuelanPhoneCore10(raw: string): string | null {
  if (!raw || !raw.trim()) return null;
  const norm = normalizeVenezuelanPhone(raw);
  if (norm.valid && norm.normalized.startsWith('+58') && norm.normalized.length === 13) {
    return norm.normalized.slice(3);
  }
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 13 && digits.startsWith('580')) {
    return digits.slice(3);
  }
  if (digits.length === 12 && digits.startsWith('58')) {
    return digits.slice(2);
  }
  if (digits.length === 11 && digits.startsWith('0')) {
    return digits.slice(1);
  }
  if (digits.length === 10 && digits.startsWith('4')) {
    return digits;
  }
  return null;
}

/**
 * Returns true when a CRM web order is still open / waiting for shipping dispatch.
 * Already dispatched, delivered, cancelled, or refunded orders are excluded from
 * automatic matching so historical orders are never overwritten.
 */
export function isOrderEligibleForDispatchMatch(status: string): boolean {
  const normalized = (status || '').trim().toLowerCase();
  if (!normalized) return true;
  return !CLOSED_ORDER_STATUS_PATTERNS.some((pattern) =>
    normalized.includes(pattern)
  );
}

/**
 * Matches a shipping guide's recipient phone against open CRM web orders.
 * - Normalizes both sides to canonical 10-digit Venezuelan mobile cores.
 * - Ignores closed/already-dispatched orders.
 * - Picks the most recent open order when a customer has multiple active orders.
 */
export function matchGuidePhoneToOrders(
  guidePhone: string,
  orders: WebOrderMatchCandidate[]
): OrderMatchResult {
  const targetCore = extractVenezuelanPhoneCore10(guidePhone);
  if (!targetCore) {
    return {
      matched: false,
      candidate: null,
      candidatesCount: 0,
      matchConfidence: 'none',
      reason: 'Teléfono no normalizable para cruce de pedido',
    };
  }

  const matchingOpen = orders
    .filter((order) => {
      if (!isOrderEligibleForDispatchMatch(order.status)) return false;
      const orderCore = extractVenezuelanPhoneCore10(order.phone);
      return orderCore === targetCore;
    })
    .sort((a, b) => {
      const timeA = Date.parse(a.createdAt || '') || 0;
      const timeB = Date.parse(b.createdAt || '') || 0;
      return timeB - timeA;
    });

  if (matchingOpen.length === 0) {
    return {
      matched: false,
      candidate: null,
      candidatesCount: 0,
      matchConfidence: 'none',
    };
  }

  return {
    matched: true,
    candidate: matchingOpen[0],
    candidatesCount: matchingOpen.length,
    matchConfidence: matchingOpen.length === 1 ? 'exact' : 'ambiguous',
    reason:
      matchingOpen.length > 1
        ? `${matchingOpen.length} pedidos abiertos con este teléfono (se tomó el más reciente)`
        : undefined,
  };
}
