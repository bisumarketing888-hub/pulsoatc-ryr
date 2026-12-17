import type {
  AppSettings,
  CourierType,
  DispatchHistoryRecord,
  DispatchJobProgress,
  GuideItem,
  HealthInfo,
  OrderMatchResult,
  WhatsAppGroupSummary,
  WhatsAppState,
} from '../types/guiabot';

export interface GuiasApiConfig {
  basePath?: string;
  getAuthHeader?: () => string | null;
}

const TOKEN_STORAGE_KEY = 'guiabot_session_token';
let customBasePath = '/api/guias';
let customAuthHeaderProvider: (() => string | null) | null = null;

/**
 * Configures the API client for embedded mode inside PulsoATC (`/api/guias`)
 * reusing the host CRM session cookie and Bearer token.
 */
export function configureGuiasApi(config: GuiasApiConfig): void {
  if (typeof config.basePath === 'string' && config.basePath.trim()) {
    customBasePath = config.basePath.trim().replace(/\/+$/, '');
  }
  if (config.getAuthHeader !== undefined) {
    customAuthHeaderProvider = config.getAuthHeader;
  }
}

export function getAuthToken(): string | null {
  try {
    return sessionStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setAuthToken(token: string | null): void {
  try {
    if (token) {
      sessionStorage.setItem(TOKEN_STORAGE_KEY, token);
    } else {
      sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // ignore storage restriction
  }
}

function resolveApiUrl(path: string): string {
  if (path === '/health') {
    return `${customBasePath}/health`;
  }
  if (path.startsWith('/api')) {
    return `${customBasePath}${path.slice(4)}`;
  }
  return path;
}

async function apiFetch<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const headers = new Headers(options.headers || {});
  headers.set('X-Requested-With', 'PulsoATC');

  const authHeader = customAuthHeaderProvider
    ? customAuthHeaderProvider()
    : getAuthToken()
    ? `Bearer ${getAuthToken()}`
    : null;
  if (authHeader && !headers.has('Authorization')) {
    headers.set('Authorization', authHeader);
  }
  if (
    options.body &&
    !(options.body instanceof FormData) &&
    !headers.has('Content-Type')
  ) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(resolveApiUrl(path), {
    ...options,
    credentials: 'include',
    cache: 'no-store',
    headers,
  });

  const text = await res.text();
  let data: unknown = {};
  let parsedAsJson = false;
  if (text) {
    try {
      data = JSON.parse(text);
      parsedAsJson = true;
    } catch {
      data = { error: text };
    }
  }

  if (!res.ok) {
    const message =
      (data as { error?: string })?.error ||
      `Error HTTP ${res.status} al comunicarse con el servidor.`;
    const err = new Error(message) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }

  if (text && !parsedAsJson) {
    throw new Error(
      'El servidor devolvió HTML en lugar de JSON para /api/guias. Reinicia el servidor backend (npm run dev) para activar las rutas de Despacho de Guías.'
    );
  }

  return data as T;
}

export interface AnalyzeBatchResultItem {
  index: number;
  fileName: string;
  ok: boolean;
  data?: {
    firstName: string;
    lastName: string;
    cedula?: string;
    phoneRaw: string;
    phoneNormalized: string;
    courier: CourierType;
    trackingNumber: string;
    destination: string;
    confidence: number;
    rawNotes?: string;
    notes?: string;
    durationMs?: number;
    modelUsed?: string;
  };
  error?: string;
}

export const api = {
  getHealth: () => apiFetch<HealthInfo>('/health'),

  getSettings: () => apiFetch<AppSettings>('/api/settings'),

  saveSettings: (patch: Partial<AppSettings>) =>
    apiFetch<AppSettings>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  getWhatsAppStatus: () => apiFetch<WhatsAppState>('/api/whatsapp/status'),

  connectWhatsApp: () =>
    apiFetch<WhatsAppState>('/api/whatsapp/connect', { method: 'POST' }),

  disconnectWhatsApp: (logout = false) =>
    apiFetch<WhatsAppState>('/api/whatsapp/disconnect', {
      method: 'POST',
      body: JSON.stringify({ logout }),
    }),

  checkWhatsAppNumber: (phone: string) =>
    apiFetch<{
      exists: boolean;
      phoneNormalized: string;
      operator?: string;
      simulated?: boolean;
      error?: string;
    }>('/api/whatsapp/check-number', {
      method: 'POST',
      body: JSON.stringify({ phone }),
    }),

  getWhatsAppGroups: () =>
    apiFetch<{
      ok: boolean;
      groups: WhatsAppGroupSummary[];
      error?: string;
    }>('/api/whatsapp/groups'),

  getGroupInbox: (sinceRevision?: number) => {
    const qs = sinceRevision && sinceRevision > 0 ? `?sinceRevision=${sinceRevision}` : '';
    return apiFetch<{
      unchanged?: boolean;
      revision?: number;
      pendingReviewCount?: number;
      items?: GuideItem[];
    }>(`/api/group-inbox${qs}`);
  },

  deleteGroupInboxItem: (id: string) =>
    apiFetch<{ ok: boolean; revision?: number }>(`/api/group-inbox/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  clearGroupInbox: () =>
    apiFetch<{ ok: boolean; revision?: number }>('/api/group-inbox', {
      method: 'DELETE',
    }),

  getPendingReview: (sinceRevision?: number) => {
    const qs = sinceRevision && sinceRevision > 0 ? `?sinceRevision=${sinceRevision}` : '';
    return apiFetch<{
      unchanged?: boolean;
      revision?: number;
      count?: number;
      items?: GuideItem[];
    }>(`/api/pending-review${qs}`);
  },

  updatePendingReviewItem: (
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
  ) =>
    apiFetch<{ ok: boolean; item: GuideItem; revision?: number }>(
      `/api/pending-review/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }
    ),

  deletePendingReviewItem: (id: string) =>
    apiFetch<{ ok: boolean; revision?: number }>(`/api/pending-review/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  clearPendingReview: () =>
    apiFetch<{ ok: boolean; revision?: number }>('/api/pending-review', {
      method: 'DELETE',
    }),

  simulateGroupInbox: (courier: 'ZOOM' | 'MRW' | 'DOMESA' | 'TEALCA') =>
    apiFetch<{ ok: boolean; item?: GuideItem; error?: string }>(
      '/api/group-inbox/simulate',
      {
        method: 'POST',
        body: JSON.stringify({ courier }),
      }
    ),

  matchOrdersBatch: (
    phones: string[],
    items?: Array<{
      key: string;
      phone?: string;
      customerName?: string;
      cedula?: string;
    }>
  ) =>
    apiFetch<{
      adapterMode: 'none' | 'crm';
      matches: Record<string, OrderMatchResult>;
    }>('/api/orders/match-batch', {
      method: 'POST',
      body: JSON.stringify(items && items.length > 0 ? { phones, items } : { phones }),
    }),

  analyzeBatch: (files: File[]) => {
    const form = new FormData();
    for (const f of files) {
      form.append('files', f, f.name);
    }
    return apiFetch<{ results: AnalyzeBatchResultItem[] }>(
      '/api/guides/analyze-batch',
      {
        method: 'POST',
        body: form,
      }
    );
  },

  analyzeSingleImage: (
    imageUrl: string,
    mimeType: string,
    retryPass = false
  ) =>
    apiFetch<{ ok: boolean; data?: AnalyzeBatchResultItem['data']; error?: string }>(
      '/api/guides/analyze-one',
      {
        method: 'POST',
        body: JSON.stringify({ imageUrl, mimeType, retryPass }),
      }
    ),

  startDispatch: (
    entries: Array<{
      id: string;
      firstName: string;
      lastName: string;
      cedula?: string;
      phoneNormalized: string;
      courier: CourierType;
      trackingNumber: string;
      destination: string;
      imageUrl?: string;
      mimeType?: string;
      matchedOrderId?: string;
      matchedOrderCode?: string;
    }>
  ) =>
    apiFetch<{
      started: boolean;
      appended?: number;
      error?: string;
      progress: DispatchJobProgress;
    }>('/api/dispatch/start', {
      method: 'POST',
      body: JSON.stringify({ entries }),
    }),

  enqueueOneDispatch: (entry: {
    id: string;
    firstName: string;
    lastName: string;
    cedula?: string;
    phoneNormalized: string;
    courier: CourierType;
    trackingNumber: string;
    destination: string;
    imageUrl?: string;
    mimeType?: string;
    matchedOrderId?: string;
    matchedOrderCode?: string;
  }) =>
    apiFetch<{
      enqueued: boolean;
      error?: string;
      progress: DispatchJobProgress;
    }>('/api/dispatch/enqueue-one', {
      method: 'POST',
      body: JSON.stringify(entry),
    }),

  getDispatchStatus: () =>
    apiFetch<DispatchJobProgress>('/api/dispatch/status'),

  cancelDispatch: () =>
    apiFetch<DispatchJobProgress>('/api/dispatch/cancel', { method: 'POST' }),

  resetDispatch: () =>
    apiFetch<DispatchJobProgress>('/api/dispatch/reset', { method: 'POST' }),

  getHistory: (filters?: {
    date?: string;
    courier?: string;
    status?: string;
  }) => {
    const params = new URLSearchParams();
    if (filters?.date) params.set('date', filters.date);
    if (filters?.courier && filters.courier !== 'ALL') {
      params.set('courier', filters.courier);
    }
    if (filters?.status && filters.status !== 'ALL') {
      params.set('status', filters.status);
    }
    const qs = params.toString();
    return apiFetch<{ records: DispatchHistoryRecord[] }>(
      `/api/history${qs ? `?${qs}` : ''}`
    );
  },

  retryHistoryItem: (id: string) =>
    apiFetch<{ record: DispatchHistoryRecord }>(`/api/history/${id}/retry`, {
      method: 'POST',
    }),

  retryAllFailedHistory: (dateKey?: string) =>
    apiFetch<{ retried: number; records: DispatchHistoryRecord[] }>(
      '/api/history/retry-failed',
      {
        method: 'POST',
        body: JSON.stringify({ dateKey }),
      }
    ),

  deleteHistoryItem: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/history/${id}`, { method: 'DELETE' }),
};
