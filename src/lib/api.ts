import type {
  BootstrapResponse,
  PairedDevice,
  PairingCode,
  PriceBreakdown,
  PrintOrder,
  PrintSettings,
  ToolExecutionLog,
  UploadedDocument,
} from '../types/printdrop';

async function jsonRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      ...(init?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...(init?.headers ?? {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(typeof data.error === 'string' ? data.error : `Request failed (${res.status})`);
  }
  return data as T;
}

export function fetchBootstrap(): Promise<BootstrapResponse> {
  return jsonRequest<BootstrapResponse>('/api/bootstrap');
}

export function uploadPdfDocument(file: File): Promise<{ document: UploadedDocument }> {
  const form = new FormData();
  form.append('file', file);
  return jsonRequest<{ document: UploadedDocument }>('/api/documents/upload', {
    method: 'POST',
    body: form,
  });
}

export function calculatePriceApi(payload: {
  documentId?: string;
  pageCount?: number;
  settings: PrintSettings;
}): Promise<{ settings: PrintSettings; pricing: PriceBreakdown }> {
  return jsonRequest('/api/price/calculate', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function sendAiChatMessage(payload: {
  message: string;
  history: Array<{ role: 'user' | 'assistant'; text: string }>;
  documentId?: string;
  deviceId?: string;
  currentSettings: PrintSettings;
  lastOrderId?: string;
  languageHint?: 'bn' | 'en' | 'auto';
}): Promise<{
  reply: string;
  updatedSettings: PrintSettings;
  toolsExecuted: ToolExecutionLog[];
  createdOrder?: PrintOrder;
  referencedOrder?: PrintOrder;
  activeDocument?: UploadedDocument | null;
}> {
  return jsonRequest('/api/ai/chat', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function createOrderApi(payload: {
  deviceId: string;
  documentId: string;
  settings: PrintSettings;
}): Promise<{ order: PrintOrder }> {
  return jsonRequest('/api/orders', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function payOrderDemoApi(
  orderId: string,
  method: 'bkash' | 'nagad' | 'card'
): Promise<{ order: PrintOrder }> {
  return jsonRequest(`/api/orders/${encodeURIComponent(orderId)}/pay`, {
    method: 'POST',
    body: JSON.stringify({ method }),
  });
}

export function cancelOrderApi(orderId: string): Promise<{ order: PrintOrder }> {
  return jsonRequest(`/api/orders/${encodeURIComponent(orderId)}/cancel`, {
    method: 'POST',
  });
}

export function generatePairingCodeApi(payload: {
  shopName: string;
  deviceIdHint?: string;
}): Promise<{ pairingCode: PairingCode }> {
  return jsonRequest('/api/devices/pairing-code', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function manualPairDeviceApi(payload: {
  shopName: string;
  deviceId: string;
  printerName?: string;
}): Promise<{
  ok: boolean;
  device: PairedDevice;
  device_id: string;
  token: string;
  public_key: string;
}> {
  return jsonRequest('/api/devices/manual-pair', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function deleteDeviceApi(deviceId: string): Promise<{ ok: boolean }> {
  return jsonRequest(`/api/devices/${encodeURIComponent(deviceId)}`, {
    method: 'DELETE',
  });
}

export function createTestAgentApi(): Promise<{ device: PairedDevice }> {
  return jsonRequest('/api/devices/create-test-agent', {
    method: 'POST',
  });
}

export function simulatePollApi(
  deviceId: string,
  simulateError?: 'paper_jam' | 'out_of_paper' | 'offline'
): Promise<{ ok: boolean; claimedCount: number; message?: string }> {
  return jsonRequest(`/api/devices/${encodeURIComponent(deviceId)}/simulate-poll`, {
    method: 'POST',
    body: JSON.stringify({ simulateError }),
  });
}

export function simulateHeartbeatApi(deviceId: string): Promise<{ ok: boolean; device: PairedDevice }> {
  return jsonRequest(`/api/devices/${encodeURIComponent(deviceId)}/simulate-heartbeat`, {
    method: 'POST',
  });
}

export function fetchOrdersApi(): Promise<{ orders: PrintOrder[] }> {
  return jsonRequest('/api/orders');
}

export function fetchDevicesApi(): Promise<{
  devices: PairedDevice[];
  activePairingCodes: PairingCode[];
}> {
  return jsonRequest('/api/devices');
}
