export type PrintColorMode = 'bw' | 'color';
export type PaperSize = 'A4' | 'Legal' | 'Letter';
export type PrintOrientation = 'portrait' | 'landscape';

export type OrderStatus =
  | 'awaiting_payment'
  | 'authorized'
  | 'sent_to_agent'
  | 'downloading'
  | 'printing'
  | 'completed'
  | 'paper_jam'
  | 'out_of_paper'
  | 'offline'
  | 'error'
  | 'cancelled';

export interface PrintSettings {
  pages: string; // e.g. "all" or "1-10" or "1,3,5-8"
  copies: number;
  color: PrintColorMode;
  paperSize: PaperSize;
  duplex: boolean;
  orientation: PrintOrientation;
}

export interface PriceBreakdown {
  selectedPages: number;
  copies: number;
  totalImpressions: number;
  sheetsUsed: number;
  ratePerPage: number;
  subtotal: number;
  duplexDiscount: number;
  totalBdt: number;
  currency: 'BDT';
  pageNumbers: number[];
}

export interface UploadedDocument {
  id: string;
  originalName: string;
  sizeBytes: number;
  pageCount: number;
  widthMm: number;
  heightMm: number;
  orientation: PrintOrientation;
  uploadedAt: string;
  sha256?: string;
}

export interface OrderTimelineEvent {
  status: OrderStatus;
  label: string;
  message?: string;
  timestamp: string;
}

export interface PrintOrder {
  orderId: string;
  deviceId: string;
  documentId: string;
  documentName: string;
  documentPages: number;
  settings: PrintSettings;
  pricing: PriceBreakdown;
  paymentStatus: 'unpaid' | 'verified_demo' | 'verified_live';
  paymentMethod?: 'bkash' | 'nagad' | 'card';
  paymentRef?: string;
  status: OrderStatus;
  lastError?: string;
  lockedSettings: boolean;
  acknowledged?: boolean;
  createdAt: string;
  updatedAt: string;
  timeline: OrderTimelineEvent[];
}

export interface PrinterInfo {
  name: string;
  isDefault: boolean;
  status: 'ready' | 'printing' | 'offline' | 'paper_jam' | 'out_of_paper' | 'error';
}

export interface PairedDevice {
  deviceId: string;
  shopName: string;
  locationLabel?: string;
  agentVersion: string;
  printers: PrinterInfo[];
  defaultPrinter: string;
  online: boolean;
  lastSeen: string;
  pairedAt: string;
  isSimulated?: boolean;
}

export interface PairingCode {
  code: string;
  shopName: string;
  deviceIdHint: string;
  createdAt: string;
  expiresAt: string;
  used: boolean;
  usedByDeviceId?: string;
}

export interface ToolExecutionLog {
  name: string;
  args: Record<string, unknown>;
  resultSummary: string;
  timestamp: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  timestamp: string;
  tools?: ToolExecutionLog[];
  suggestedOrderId?: string;
  source?: 'text' | 'voice';
}

export interface PricingRates {
  bwA4: number;
  colorA4: number;
  legalExtra: number;
  duplexDiscountRate: number;
  currency: 'BDT';
}

export interface BootstrapResponse {
  devices: PairedDevice[];
  orders: PrintOrder[];
  pricingRates: PricingRates;
  activePairingCodes: PairingCode[];
  serverOriginHint?: string;
  geminiConfigured: boolean;
}

export type AiCoreState = 'idle' | 'listening' | 'thinking' | 'speaking' | 'error';
export type StudioView = 'studio' | 'devices' | 'orders' | 'architecture';
