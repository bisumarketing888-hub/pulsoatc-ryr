export type ControllableModuleId = 'guias';

export interface BaileysConnectionStatus {
  state: 'disconnected' | 'connecting' | 'pairing_ready' | 'connected' | 'error';
  connected: boolean;
  phoneNumber: string | null;
  displayName?: string | null;
  qrDataUrl?: string | null;
  connectedAt?: string | null;
  updatedAt?: string | null;
  lastError?: string | null;
}
