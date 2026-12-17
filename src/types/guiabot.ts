export type CourierType = 'ZOOM' | 'MRW' | 'DOMESA' | 'TEALCA' | 'OTRO';

export type TrafficLightStatus = 'green' | 'yellow' | 'red';

export type WhatsAppEngine = 'baileys' | 'evolution';

export type WhatsAppConnectionStatus =
  | 'disconnected'
  | 'connecting'
  | 'qr_ready'
  | 'connected'
  | 'error';

export interface WebOrderMatchCandidate {
  orderId: string;
  orderNumber: string;
  customerName: string;
  phone: string;
  status: string;
  createdAt: string;
  totalLabel?: string;
}

export interface OrderMatchResult {
  matched: boolean;
  candidate: WebOrderMatchCandidate | null;
  candidatesCount: number;
  matchConfidence: 'exact' | 'ambiguous' | 'none';
  reason?: string;
}

export interface OrderDispatchUpdate {
  orderId: string;
  orderNumber?: string;
  courier: CourierType;
  trackingNumber: string;
  destination: string;
  recipientPhone: string;
  dispatchedAt: string;
}

export interface OrderDispatchResult {
  updated: boolean;
  newStatus?: string;
  error?: string;
}

export interface GuideItem {
  id: string;
  fileName: string;
  imageUrl: string; // data URL or local asset URL (for preview & WhatsApp)
  ocrImageUrl?: string; // downscaled compact JPEG for fast Gemini Vision OCR
  mimeType: string;
  firstName: string;
  lastName: string;
  cedula?: string;
  phoneRaw: string;
  phoneNormalized: string;
  courier: CourierType;
  trackingNumber: string;
  destination: string;
  confidence: number; // 0 to 1
  manuallyVerified: boolean;
  selectedForDispatch: boolean;
  status: TrafficLightStatus;
  issues: string[];
  waCheckStatus?: 'unchecked' | 'checking' | 'exists' | 'not_found' | 'error';
  analysisState: 'pending' | 'analyzing' | 'done' | 'error';
  analysisError?: string;
  ocrDurationMs?: number;
  modelUsed?: string;
  dispatchStatus?: 'idle' | 'queued' | 'sent' | 'failed';
  sourceGroupName?: string;
  reviewAttempts?: number;
  needsManualReview?: boolean;
  capturedAt?: string;
  matchedOrderId?: string;
  matchedOrderCode?: string;
  matchedOrderStatus?: string;
  matchedOrderTotal?: string;
  matchedOrderCount?: number;
  orderSyncStatus?: 'unmatched' | 'matched' | 'updated' | 'error';
  orderSyncError?: string;
}

export interface WhatsAppGroupSummary {
  jid: string;
  name: string;
  participantCount: number;
}

export interface AppSettings {
  storeName: string;
  blacklistPhones: string[];
  messageTemplate: string;
  minDelaySec: number;
  maxDelaySec: number;
  whatsappEngine: WhatsAppEngine;
  evolutionApiUrl: string;
  evolutionInstance: string;
  simulationMode: boolean;
  autoSendOnGreen?: boolean;
  autoCaptureGroups?: boolean;
  zoomGroupJid?: string;
  zoomGroupName?: string;
  mrwGroupJid?: string;
  mrwGroupName?: string;
  domesaGroupJid?: string;
  domesaGroupName?: string;
  tealcaGroupJid?: string;
  tealcaGroupName?: string;
}

export interface DispatchHistoryRecord {
  id: string;
  dispatchedAt: string; // ISO string
  dateKey: string; // YYYY-MM-DD
  firstName: string;
  lastName: string;
  phoneNormalized: string;
  courier: CourierType;
  trackingNumber: string;
  destination: string;
  messageSent: string;
  imageUrl?: string;
  status: 'sent' | 'failed';
  errorMessage?: string;
  waVerified: boolean;
  retryCount: number;
  simulated: boolean;
  matchedOrderId?: string;
  matchedOrderCode?: string;
  orderUpdated?: boolean;
  orderUpdateError?: string;
}

export interface WhatsAppState {
  engine: WhatsAppEngine;
  status: WhatsAppConnectionStatus;
  simulationMode: boolean;
  qrDataUrl: string | null;
  connectedPhone: string | null;
  connectedName: string | null;
  lastError: string | null;
  persistenceBackend: 'supabase' | 'postgresql' | 'mongodb' | 'local-json';
  evolutionConfigured: boolean;
  updatedAt: string;
}

export interface DispatchJobProgress {
  jobId: string | null;
  state: 'idle' | 'running' | 'completed' | 'cancelled' | 'error';
  total: number;
  processed: number;
  sent: number;
  failed: number;
  currentRecipient: string | null;
  currentTracking: string | null;
  nextSendInSeconds: number;
  startedAt: string | null;
  finishedAt: string | null;
  logs: Array<{
    at: string;
    trackingNumber: string;
    recipient: string;
    outcome: 'sent' | 'failed' | 'skipped' | 'checking';
    detail: string;
  }>;
}

export interface HealthInfo {
  ok: boolean;
  service: string;
  uptimeSec: number;
  memoryMb: number;
  dbBackend: 'supabase' | 'postgresql' | 'mongodb' | 'local-json';
  whatsappStatus: WhatsAppConnectionStatus;
  timestamp: string;
}
