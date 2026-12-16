import type {
  AppSettings,
  DispatchHistoryRecord,
  OrderDispatchResult,
  OrderDispatchUpdate,
  OrderMatchResult,
  WebOrderMatchCandidate,
  WhatsAppGroupSummary,
  WhatsAppState,
} from '../../src/types/guiabot.ts';
import { matchGuidePhoneToOrders } from '../../src/lib/orderMatcher.ts';

/**
 * Storage contract so GuíaBot can share PulsoATC's existing Supabase/PostgreSQL
 * or local JSON database without creating duplicate connections.
 */
export interface GuiasStorageAdapter {
  init?: () => Promise<void>;
  getSettings: () => Promise<AppSettings>;
  saveSettings: (partial: Partial<AppSettings>) => Promise<AppSettings>;
  listHistory: (filters?: {
    dateKey?: string;
    courier?: string;
    status?: string;
  }) => Promise<DispatchHistoryRecord[]>;
  saveHistoryRecord: (record: DispatchHistoryRecord) => Promise<void>;
  getHistoryById: (id: string) => Promise<DispatchHistoryRecord | null>;
  deleteHistoryRecord: (id: string) => Promise<void>;
  getPendingReviewItems?: () => Promise<import('../../src/types/guiabot.ts').GuideItem[]>;
  savePendingReviewItems?: (
    items: import('../../src/types/guiabot.ts').GuideItem[]
  ) => Promise<void>;
  getBackendName?: () => 'supabase' | 'postgresql' | 'mongodb' | 'local-json';
}

/**
 * WhatsApp transport contract so GuíaBot can reuse PulsoATC's single Baileys
 * socket without opening a second conflicting WhatsApp Web session.
 */
export interface GuiasWhatsAppAdapter {
  getState: () => Promise<WhatsAppState>;
  connect?: () => Promise<WhatsAppState>;
  disconnect?: (logout?: boolean) => Promise<WhatsAppState>;
  checkNumberExists: (
    phoneE164: string
  ) => Promise<{ exists: boolean; jid?: string; simulated?: boolean; error?: string }>;
  sendGuideImage: (params: {
    phoneE164: string;
    caption: string;
    imageBuffer?: Buffer;
    mimeType?: string;
    recipientName?: string;
    courier?: string;
    trackingNumber?: string;
    destination?: string;
  }) => Promise<{ ok: boolean; simulated?: boolean; error?: string }>;
  listGroups?: () => Promise<{
    ok: boolean;
    groups: WhatsAppGroupSummary[];
    error?: string;
  }>;
}

/**
 * CRM Web Orders contract so GuíaBot can match recipient phones (+58 / 0422)
 * against PulsoATC's open web orders and automatically mark them as "Despachado"
 * (and "enviado" in Supabase) when the WhatsApp guide delivery succeeds.
 */
export interface GuiasOrderAdapter {
  mode: 'none' | 'crm';
  matchPhone: (phoneNormalized: string) => Promise<OrderMatchResult>;
  matchOrder?: (query: {
    phoneNormalized?: string;
    customerName?: string;
    cedula?: string;
  }) => Promise<OrderMatchResult>;
  markOrderDispatched: (
    update: OrderDispatchUpdate
  ) => Promise<OrderDispatchResult>;
}

/**
 * Default no-op order adapter when no CRM order bridge is attached.
 */
export const noopOrderAdapter: GuiasOrderAdapter = {
  mode: 'none',
  matchPhone: async () => ({
    matched: false,
    candidate: null,
    candidatesCount: 0,
    matchConfidence: 'none',
  }),
  matchOrder: async () => ({
    matched: false,
    candidate: null,
    candidatesCount: 0,
    matchConfidence: 'none',
  }),
  markOrderDispatched: async () => ({
    updated: false,
  }),
};

/**
 * Helper factory for PulsoATC to wrap its `server/webOrders.ts` order store in 5 lines.
 */
export function createCrmOrderAdapter(hooks: {
  getAllOrders: () => Promise<WebOrderMatchCandidate[]> | WebOrderMatchCandidate[];
  matchOrderLive?: (query: {
    phoneNormalized?: string;
    customerName?: string;
    cedula?: string;
  }) => Promise<OrderMatchResult>;
  updateOrderOnDispatch: (
    update: OrderDispatchUpdate
  ) => Promise<OrderDispatchResult> | OrderDispatchResult;
}): GuiasOrderAdapter {
  return {
    mode: 'crm',
    matchPhone: async (phoneNormalized: string) => {
      if (hooks.matchOrderLive) {
        const live = await hooks.matchOrderLive({ phoneNormalized });
        if (live.matched) return live;
      }
      const orders = await hooks.getAllOrders();
      return matchGuidePhoneToOrders(phoneNormalized, orders);
    },
    matchOrder: async (query) => {
      if (hooks.matchOrderLive) {
        const live = await hooks.matchOrderLive(query);
        if (live.matched) return live;
      }
      if (query.phoneNormalized) {
        const orders = await hooks.getAllOrders();
        return matchGuidePhoneToOrders(query.phoneNormalized, orders);
      }
      return {
        matched: false,
        candidate: null,
        candidatesCount: 0,
        matchConfidence: 'none',
      };
    },
    markOrderDispatched: async (update: OrderDispatchUpdate) => {
      return hooks.updateOrderOnDispatch(update);
    },
  };
}
