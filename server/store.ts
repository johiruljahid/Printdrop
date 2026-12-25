import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  OrderStatus,
  PairedDevice,
  PairingCode,
  PaperSize,
  PriceBreakdown,
  PricingRates,
  PrinterInfo,
  PrintOrder,
  PrintSettings,
  UploadedDocument,
} from '../src/types/printdrop.ts';
import { hasCloudKv, IS_SERVERLESS, kvGet, kvSet } from './kv.ts';

const PREFERRED_DATA_DIR = IS_SERVERLESS
  ? path.join(os.tmpdir(), 'printdrop-data')
  : path.resolve(process.cwd(), 'data');

export const DATA_DIR = (() => {
  try {
    fs.mkdirSync(PREFERRED_DATA_DIR, { recursive: true });
    return PREFERRED_DATA_DIR;
  } catch {
    const fallback = path.join(os.tmpdir(), 'printdrop-data');
    try {
      fs.mkdirSync(fallback, { recursive: true });
    } catch {
      // keep fallback path; writes remain guarded
    }
    return fallback;
  }
})();

export const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const STORE_PATH = path.join(DATA_DIR, 'store.json');
const CLOUD_STORE_KEY = 'printdrop:store:v1';
const MAX_KV_PDF_BYTES = 4 * 1024 * 1024; // 4 MB limit for Redis REST PDF persistence

export const PRICING_RATES: PricingRates = {
  bwA4: 2, // BDT per page
  colorA4: 10, // BDT per page
  legalExtra: 1, // BDT extra per page on Legal paper
  duplexDiscountRate: 0.15, // 15% discount on double-sided printing
  currency: 'BDT',
};

export interface StoredDevice extends Omit<PairedDevice, 'online'> {
  tokenHash: string;
}

export interface StoredDocument extends UploadedDocument {
  storedFilename: string;
}

interface StoreShape {
  devices: StoredDevice[];
  pairingCodes: PairingCode[];
  documents: StoredDocument[];
  orders: PrintOrder[];
  orderCounter: number;
}

const DEFAULT_STORE: StoreShape = {
  devices: [],
  pairingCodes: [],
  documents: [],
  orders: [],
  orderCounter: 1024,
};

function ensureDirs(): void {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    if (!fs.existsSync(UPLOADS_DIR)) {
      fs.mkdirSync(UPLOADS_DIR, { recursive: true });
    }
  } catch {
    // Read-only filesystem fallback: keep working from memory/KV
  }
}

function normalizeStoreShape(parsed: Partial<StoreShape> | null | undefined): StoreShape {
  return {
    devices: Array.isArray(parsed?.devices) ? parsed.devices : [],
    pairingCodes: Array.isArray(parsed?.pairingCodes) ? parsed.pairingCodes : [],
    documents: Array.isArray(parsed?.documents) ? parsed.documents : [],
    orders: Array.isArray(parsed?.orders) ? parsed.orders : [],
    orderCounter: typeof parsed?.orderCounter === 'number' ? parsed.orderCounter : 1024,
  };
}

let memoryStore: StoreShape | null = null;
let storeDirty = false;

export async function hydrateStoreFromCloud(): Promise<void> {
  if (!hasCloudKv()) return;
  try {
    const raw = await kvGet(CLOUD_STORE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<StoreShape>;
      memoryStore = normalizeStoreShape(parsed);
      storeDirty = false;
      return;
    }
  } catch (err) {
    console.error('Failed to hydrate PrintDrop store from cloud KV:', err);
  }
  if (!memoryStore) {
    memoryStore = loadStore();
  }
}

export async function flushStoreToCloud(): Promise<void> {
  if (!hasCloudKv() || !storeDirty || !memoryStore) return;
  try {
    await kvSet(CLOUD_STORE_KEY, JSON.stringify(memoryStore));
    storeDirty = false;
  } catch (err) {
    console.error('Failed to persist PrintDrop store to cloud KV:', err);
  }
}

function safeDocIdForKv(docId: string): string | null {
  return /^doc_[a-zA-Z0-9_-]{4,40}$/.test(docId) ? `printdrop:pdf:${docId}` : null;
}

export async function saveDocumentBytes(
  docId: string,
  storedFilename: string,
  bytes: Buffer
): Promise<{ storedInCloud: boolean }> {
  ensureDirs();
  const targetPath = resolveSafeUploadPath(storedFilename);
  if (targetPath) {
    try {
      fs.writeFileSync(targetPath, bytes);
    } catch {
      // ignore disk write failure when cloud KV handles persistence
    }
  }
  let storedInCloud = false;
  const kvKey = safeDocIdForKv(docId);
  if (hasCloudKv() && kvKey && bytes.length <= MAX_KV_PDF_BYTES) {
    try {
      await kvSet(kvKey, bytes.toString('base64'), 60 * 60 * 24 * 7); // 7 days TTL
      storedInCloud = true;
    } catch (err) {
      console.error('Failed to store PDF in cloud KV:', err);
    }
  }
  return { storedInCloud };
}

export async function loadDocumentBytes(doc: StoredDocument): Promise<Buffer | null> {
  const safePath = resolveSafeUploadPath(doc.storedFilename);
  if (safePath && fs.existsSync(safePath)) {
    try {
      return fs.readFileSync(safePath);
    } catch {
      // fall through to cloud KV
    }
  }
  const kvKey = safeDocIdForKv(doc.id);
  if (hasCloudKv() && kvKey) {
    try {
      const b64 = await kvGet(kvKey);
      if (b64) {
        const buf = Buffer.from(b64, 'base64');
        // Cache into /tmp for subsequent downloads on same warm instance
        if (safePath) {
          try {
            ensureDirs();
            fs.writeFileSync(safePath, buf);
          } catch {
            // ignore /tmp cache error
          }
        }
        return buf;
      }
    } catch (err) {
      console.error('Failed to load PDF from cloud KV:', err);
    }
  }
  return null;
}

function loadStore(): StoreShape {
  if (memoryStore) return memoryStore;
  ensureDirs();
  if (fs.existsSync(STORE_PATH)) {
    try {
      const raw = fs.readFileSync(STORE_PATH, 'utf8');
      const parsed = JSON.parse(raw) as Partial<StoreShape>;
      memoryStore = normalizeStoreShape(parsed);
      return memoryStore;
    } catch {
      memoryStore = structuredClone(DEFAULT_STORE);
      return memoryStore;
    }
  }
  memoryStore = structuredClone(DEFAULT_STORE);
  saveStore(memoryStore);
  return memoryStore;
}

function saveStore(store: StoreShape): void {
  memoryStore = store;
  storeDirty = true;
  ensureDirs();
  try {
    const tmpPath = `${STORE_PATH}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(store, null, 2), 'utf8');
    fs.renameSync(tmpPath, STORE_PATH);
  } catch {
    // On read-only serverless filesystems, memory + cloud KV handle persistence
  }
}

export { hasCloudKv, IS_SERVERLESS };

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function verifyToken(rawToken: string, expectedHash: string): boolean {
  const actualHash = hashToken(rawToken);
  const a = Buffer.from(actualHash, 'hex');
  const b = Buffer.from(expectedHash, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function generateAgentToken(): string {
  return `pda_${crypto.randomBytes(24).toString('base64url')}`;
}

export function generatePairingCodeString(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let body = '';
  const bytes = crypto.randomBytes(4);
  for (let i = 0; i < 4; i++) {
    body += chars[bytes[i] % chars.length];
  }
  return `PD-${body}`;
}

export function parsePageRange(pagesSpec: string, maxPages: number): number[] {
  const trimmed = (pagesSpec || 'all').trim().toLowerCase();
  if (!trimmed || trimmed === 'all' || trimmed === '*') {
    return Array.from({ length: maxPages }, (_, idx) => idx + 1);
  }
  const set = new Set<number>();
  const parts = trimmed.split(/[\s,]+/).filter(Boolean);
  for (const part of parts) {
    const rangeMatch = /^(\d+)-(\d+)$/.exec(part);
    if (rangeMatch) {
      let start = Number.parseInt(rangeMatch[1], 10);
      let end = Number.parseInt(rangeMatch[2], 10);
      if (start > end) [start, end] = [end, start];
      start = Math.max(1, Math.min(maxPages, start));
      end = Math.max(1, Math.min(maxPages, end));
      for (let p = start; p <= end; p++) set.add(p);
    } else if (/^\d+$/.test(part)) {
      const p = Number.parseInt(part, 10);
      if (p >= 1 && p <= maxPages) set.add(p);
    }
  }
  if (set.size === 0) {
    return Array.from({ length: maxPages }, (_, idx) => idx + 1);
  }
  return Array.from(set).sort((a, b) => a - b);
}

export function normalizeSettings(
  input: Partial<PrintSettings>,
  maxPages: number
): PrintSettings {
  const copiesRaw = Number(input.copies ?? 1);
  const copies = Number.isFinite(copiesRaw)
    ? Math.max(1, Math.min(100, Math.round(copiesRaw)))
    : 1;
  const color = input.color === 'color' ? 'color' : 'bw';
  const paperSize: PaperSize =
    input.paperSize === 'Legal' || input.paperSize === 'Letter' ? input.paperSize : 'A4';
  const orientation = input.orientation === 'landscape' ? 'landscape' : 'portrait';
  const duplex = Boolean(input.duplex);
  const rawPages = typeof input.pages === 'string' && input.pages.trim() ? input.pages.trim() : 'all';
  const parsed = parsePageRange(rawPages, Math.max(1, maxPages));
  const pages =
    parsed.length === maxPages && rawPages.toLowerCase() === 'all'
      ? `1-${maxPages}`
      : parsed.length === 1
      ? `${parsed[0]}`
      : rawPages.toLowerCase() === 'all'
      ? `1-${maxPages}`
      : rawPages;
  return { pages, copies, color, paperSize, duplex, orientation };
}

export function calculatePrintPrice(
  totalDocPages: number,
  settings: PrintSettings
): PriceBreakdown {
  const safeMax = Math.max(1, totalDocPages);
  const pageNumbers = parsePageRange(settings.pages, safeMax);
  const selectedPages = pageNumbers.length;
  const copies = Math.max(1, Math.min(100, Math.round(settings.copies || 1)));
  const totalImpressions = selectedPages * copies;
  const sheetsUsed = settings.duplex ? Math.ceil(selectedPages / 2) * copies : totalImpressions;

  let ratePerPage = settings.color === 'color' ? PRICING_RATES.colorA4 : PRICING_RATES.bwA4;
  if (settings.paperSize === 'Legal') {
    ratePerPage += PRICING_RATES.legalExtra;
  }

  const subtotal = totalImpressions * ratePerPage;
  const duplexDiscount = settings.duplex
    ? Math.floor(subtotal * PRICING_RATES.duplexDiscountRate)
    : 0;
  const totalBdt = Math.max(1, subtotal - duplexDiscount);

  return {
    selectedPages,
    copies,
    totalImpressions,
    sheetsUsed,
    ratePerPage,
    subtotal,
    duplexDiscount,
    totalBdt,
    currency: 'BDT',
    pageNumbers,
  };
}

function toPublicDevice(d: StoredDevice): PairedDevice {
  const lastSeenMs = Date.parse(d.lastSeen);
  const online = Number.isFinite(lastSeenMs) && Date.now() - lastSeenMs < 20_000;
  return {
    deviceId: d.deviceId,
    shopName: d.shopName,
    locationLabel: d.locationLabel,
    agentVersion: d.agentVersion,
    printers: d.printers,
    defaultPrinter: d.defaultPrinter,
    online,
    lastSeen: d.lastSeen,
    pairedAt: d.pairedAt,
    isSimulated: d.isSimulated,
  };
}

export function listDevices(): PairedDevice[] {
  const store = loadStore();
  return store.devices.map(toPublicDevice);
}

export function getDeviceById(deviceId: string): PairedDevice | null {
  const store = loadStore();
  const found = store.devices.find((d) => d.deviceId.toUpperCase() === deviceId.toUpperCase());
  return found ? toPublicDevice(found) : null;
}

export function getStoredDeviceByToken(rawToken: string): StoredDevice | null {
  if (!rawToken) return null;
  const store = loadStore();
  return store.devices.find((d) => verifyToken(rawToken, d.tokenHash)) ?? null;
}

export function createPairingCode(shopName: string, deviceIdHint?: string): PairingCode {
  const store = loadStore();
  let code = generatePairingCodeString();
  while (store.pairingCodes.some((c) => c.code === code && !c.used)) {
    code = generatePairingCodeString();
  }
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 15 * 60 * 1000);
  const entry: PairingCode = {
    code,
    shopName: shopName.trim().slice(0, 80) || 'PrintDrop Shop',
    deviceIdHint: (deviceIdHint || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 24),
    createdAt: now.toISOString(),
    expiresAt: expiresAt.toISOString(),
    used: false,
  };
  store.pairingCodes = [entry, ...store.pairingCodes.slice(0, 24)];
  saveStore(store);
  return entry;
}

export function listActivePairingCodes(): PairingCode[] {
  const store = loadStore();
  const now = Date.now();
  return store.pairingCodes.filter((c) => !c.used && Date.parse(c.expiresAt) > now);
}

function normalizeCodeForCompare(code: string): string {
  return code.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function registerAgentWithCode(params: {
  pairingCode: string;
  deviceId?: string;
  shopName?: string;
  locationLabel?: string;
  agentVersion?: string;
  printers?: PrinterInfo[];
  defaultPrinter?: string;
  isSimulated?: boolean;
}): { device: PairedDevice; agentToken: string } | { error: string; status: number } {
  const store = loadStore();
  const normalizedInput = normalizeCodeForCompare(params.pairingCode);
  const codeEntry = store.pairingCodes.find(
    (c) => normalizeCodeForCompare(c.code) === normalizedInput
  );

  if (!codeEntry) {
    return {
      error: `Invalid pairing code "${params.pairingCode.trim()}". Generate a fresh code in Connect Device.`,
      status: 400,
    };
  }
  if (codeEntry.used) {
    return { error: 'This pairing code has already been used. Generate a new code.', status: 409 };
  }
  if (Date.parse(codeEntry.expiresAt) < Date.now()) {
    return { error: 'This pairing code has expired. Generate a new code.', status: 410 };
  }

  const rawDeviceId =
    (params.deviceId || codeEntry.deviceIdHint || `SHOP${String(store.devices.length + 1).padStart(3, '0')}`)
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_-]/g, '')
      .slice(0, 24);
  const deviceId = rawDeviceId || `SHOP${String(store.devices.length + 1).padStart(3, '0')}`;

  const agentToken = generateAgentToken();
  const printers: PrinterInfo[] =
    Array.isArray(params.printers) && params.printers.length > 0
      ? params.printers.slice(0, 12).map((p, idx) => ({
          name: String(p.name || `Printer ${idx + 1}`).slice(0, 100),
          isDefault: Boolean(p.isDefault ?? idx === 0),
          status:
            p.status === 'printing' ||
            p.status === 'offline' ||
            p.status === 'paper_jam' ||
            p.status === 'out_of_paper' ||
            p.status === 'error'
              ? p.status
              : 'ready',
        }))
      : [{ name: 'HP LaserJet Pro MFP', isDefault: true, status: 'ready' }];

  const defaultPrinter =
    (params.defaultPrinter || printers.find((p) => p.isDefault)?.name || printers[0].name).slice(0, 100);

  const nowIso = new Date().toISOString();
  const existingIdx = store.devices.findIndex((d) => d.deviceId === deviceId);
  const record: StoredDevice = {
    deviceId,
    shopName: (params.shopName || codeEntry.shopName || 'PrintDrop Shop').trim().slice(0, 80),
    locationLabel: (params.locationLabel || '').trim().slice(0, 80) || undefined,
    agentVersion: String(params.agentVersion || '1.0.0').slice(0, 32),
    printers,
    defaultPrinter,
    lastSeen: nowIso,
    pairedAt: nowIso,
    tokenHash: hashToken(agentToken),
    isSimulated: Boolean(params.isSimulated),
  };

  if (existingIdx >= 0) {
    store.devices[existingIdx] = record;
  } else {
    store.devices.unshift(record);
  }

  codeEntry.used = true;
  codeEntry.usedByDeviceId = deviceId;
  saveStore(store);

  return { device: toPublicDevice(record), agentToken };
}

export function updateDeviceHeartbeat(
  deviceId: string,
  payload: {
    printers?: PrinterInfo[];
    defaultPrinter?: string;
    agentVersion?: string;
    shopName?: string;
  }
): PairedDevice | null {
  const store = loadStore();
  const device = store.devices.find((d) => d.deviceId === deviceId);
  if (!device) return null;

  device.lastSeen = new Date().toISOString();
  if (payload.agentVersion) {
    device.agentVersion = String(payload.agentVersion).slice(0, 32);
  }
  if (payload.shopName) {
    device.shopName = String(payload.shopName).trim().slice(0, 80);
  }
  if (Array.isArray(payload.printers) && payload.printers.length > 0) {
    device.printers = payload.printers.slice(0, 12).map((p, idx) => ({
      name: String(p.name || `Printer ${idx + 1}`).slice(0, 100),
      isDefault: Boolean(p.isDefault ?? idx === 0),
      status:
        p.status === 'printing' ||
        p.status === 'offline' ||
        p.status === 'paper_jam' ||
        p.status === 'out_of_paper' ||
        p.status === 'error'
          ? p.status
          : 'ready',
    }));
  }
  if (payload.defaultPrinter) {
    device.defaultPrinter = String(payload.defaultPrinter).slice(0, 100);
  }
  saveStore(store);
  return toPublicDevice(device);
}

export function deleteDevice(deviceId: string): boolean {
  const store = loadStore();
  const initialLen = store.devices.length;
  store.devices = store.devices.filter((d) => d.deviceId.toUpperCase() !== deviceId.toUpperCase());
  if (store.devices.length !== initialLen) {
    saveStore(store);
    return true;
  }
  return false;
}

export function saveDocument(doc: StoredDocument): UploadedDocument {
  const store = loadStore();
  store.documents.unshift(doc);
  if (store.documents.length > 100) {
    store.documents = store.documents.slice(0, 100);
  }
  saveStore(store);
  const { storedFilename: _omit, ...publicDoc } = doc;
  return publicDoc;
}

export function getStoredDocument(docId: string): StoredDocument | null {
  const store = loadStore();
  return store.documents.find((d) => d.id === docId) ?? null;
}

export function getDocument(docId: string): UploadedDocument | null {
  const doc = getStoredDocument(docId);
  if (!doc) return null;
  const { storedFilename: _omit, ...publicDoc } = doc;
  return publicDoc;
}

export function listOrders(): PrintOrder[] {
  const store = loadStore();
  return store.orders;
}

export function getOrder(orderId: string): PrintOrder | null {
  const store = loadStore();
  return store.orders.find((o) => o.orderId.toUpperCase() === orderId.toUpperCase()) ?? null;
}

export function createOrder(params: {
  deviceId: string;
  documentId: string;
  settings: Partial<PrintSettings>;
}): PrintOrder | { error: string; status: number } {
  const store = loadStore();
  const doc = store.documents.find((d) => d.id === params.documentId);
  if (!doc) {
    return { error: 'Document not found. Please upload a PDF first.', status: 404 };
  }
  const normalizedDeviceId = params.deviceId.trim().toUpperCase();
  const device = store.devices.find((d) => d.deviceId.toUpperCase() === normalizedDeviceId);
  if (!device) {
    return {
      error: `Device "${normalizedDeviceId}" is not paired yet. Pair a Windows Print Agent in Connect Device.`,
      status: 400,
    };
  }

  const settings = normalizeSettings(params.settings, doc.pageCount);
  const pricing = calculatePrintPrice(doc.pageCount, settings);
  const orderNumber = store.orderCounter++;
  const orderId = `PD${orderNumber}`;
  const nowIso = new Date().toISOString();

  const order: PrintOrder = {
    orderId,
    deviceId: device.deviceId,
    documentId: doc.id,
    documentName: doc.originalName,
    documentPages: doc.pageCount,
    settings,
    pricing,
    paymentStatus: 'unpaid',
    status: 'awaiting_payment',
    lockedSettings: false,
    acknowledged: false,
    createdAt: nowIso,
    updatedAt: nowIso,
    timeline: [
      {
        status: 'awaiting_payment',
        label: 'Order created',
        message: `${pricing.totalImpressions} printed pages queued for ${device.shopName} (${device.deviceId}). Waiting for payment verification.`,
        timestamp: nowIso,
      },
    ],
  };

  store.orders.unshift(order);
  saveStore(store);
  return order;
}

export function verifyOrderPaymentDemo(
  orderId: string,
  method: 'bkash' | 'nagad' | 'card'
): PrintOrder | { error: string; status: number } {
  const store = loadStore();
  const order = store.orders.find((o) => o.orderId.toUpperCase() === orderId.toUpperCase());
  if (!order) {
    return { error: 'Order not found.', status: 404 };
  }
  if (order.status === 'cancelled') {
    return { error: 'Cancelled orders cannot be paid.', status: 400 };
  }
  if (order.paymentStatus !== 'unpaid') {
    return order;
  }
  const nowIso = new Date().toISOString();
  order.paymentStatus = 'verified_demo';
  order.paymentMethod = method;
  order.paymentRef = `${method.toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  order.status = 'authorized';
  order.lockedSettings = true;
  order.updatedAt = nowIso;
  order.timeline.push({
    status: 'authorized',
    label: 'Payment verified (Demo)',
    message: `Paid ৳${order.pricing.totalBdt} via ${method.toUpperCase()} sandbox (${order.paymentRef}). Print settings locked and queued for ${order.deviceId}.`,
    timestamp: nowIso,
  });
  saveStore(store);
  return order;
}

export function cancelOrder(orderId: string): PrintOrder | { error: string; status: number } {
  const store = loadStore();
  const order = store.orders.find((o) => o.orderId.toUpperCase() === orderId.toUpperCase());
  if (!order) {
    return { error: 'Order not found.', status: 404 };
  }
  if (order.status === 'printing' || order.status === 'completed') {
    return { error: 'Cannot cancel a job that is already printing or completed.', status: 409 };
  }
  const nowIso = new Date().toISOString();
  order.status = 'cancelled';
  order.updatedAt = nowIso;
  order.timeline.push({
    status: 'cancelled',
    label: 'Order cancelled',
    message: 'Cancelled by customer.',
    timestamp: nowIso,
  });
  saveStore(store);
  return order;
}

/**
 * Atomically claim authorized jobs for a Windows Print Agent during HTTPS poll.
 * Guarantees duplicate-print prevention (status moves to `sent_to_agent` immediately).
 */
export function claimAuthorizedJobsForDevice(deviceId: string): PrintOrder[] {
  const store = loadStore();
  const nowIso = new Date().toISOString();
  const claimed: PrintOrder[] = [];

  for (const order of store.orders) {
    if (
      order.deviceId.toUpperCase() === deviceId.toUpperCase() &&
      order.status === 'authorized' &&
      order.paymentStatus !== 'unpaid'
    ) {
      order.status = 'sent_to_agent';
      order.updatedAt = nowIso;
      order.timeline.push({
        status: 'sent_to_agent',
        label: 'Claimed by Windows Agent',
        message: `Dispatched to ${deviceId} over HTTPS poll.`,
        timestamp: nowIso,
      });
      claimed.push(order);
    }
  }

  if (claimed.length > 0) {
    saveStore(store);
  }
  return claimed;
}

/**
 * List paid, authorized jobs that have NOT been acknowledged yet by the agent.
 * Matches PrintDrop Windows Agent contract: keep returning until POST /acknowledge.
 */
export function listAuthorizedUnackedJobsForDevice(deviceId: string): PrintOrder[] {
  const store = loadStore();
  return store.orders.filter(
    (order) =>
      order.deviceId.toUpperCase() === deviceId.toUpperCase() &&
      order.status === 'authorized' &&
      order.paymentStatus !== 'unpaid' &&
      !order.acknowledged
  );
}

/**
 * Idempotently acknowledge receipt of an authorized job from the Windows Agent.
 * Once acknowledged, GET /api/agent/jobs stops returning it so it can never reprint.
 */
export function acknowledgeJobFromAgent(
  orderId: string,
  deviceId: string
): PrintOrder | { error: string; status: number } {
  const store = loadStore();
  const order = store.orders.find((o) => o.orderId.toUpperCase() === orderId.toUpperCase());
  if (!order) {
    return { error: 'Job not found.', status: 404 };
  }
  if (order.deviceId.toUpperCase() !== deviceId.toUpperCase()) {
    return { error: 'This job belongs to a different device.', status: 403 };
  }
  if (order.paymentStatus === 'unpaid') {
    return { error: 'Unpaid orders cannot be acknowledged.', status: 403 };
  }
  if (!order.acknowledged) {
    const nowIso = new Date().toISOString();
    order.acknowledged = true;
    if (order.status === 'authorized') {
      order.status = 'sent_to_agent';
    }
    order.updatedAt = nowIso;
    order.timeline.push({
      status: 'sent_to_agent',
      label: 'Acknowledged by Windows Agent',
      message: `${deviceId} verified Ed25519 signature, PDF SHA-256, and printer capabilities.`,
      timestamp: nowIso,
    });
    saveStore(store);
  }
  return order;
}

const STATUS_LABELS: Record<OrderStatus, string> = {
  awaiting_payment: 'Awaiting payment',
  authorized: 'Authorized for printing',
  sent_to_agent: 'Sent to Windows Agent',
  downloading: 'PDF downloaded by agent',
  printing: 'Printing on printer',
  completed: 'Sent to printer (check paper)',
  paper_jam: 'Paper jam detected',
  out_of_paper: 'Out of paper',
  offline: 'Printer offline',
  error: 'Print error',
  cancelled: 'Order cancelled',
};

export function normalizeAgentReportedStatus(raw: string): {
  status: OrderStatus;
  defaultMessage?: string;
} | null {
  const upper = raw.trim().toUpperCase();
  if (upper === 'PRINT_SUBMITTED') {
    return {
      status: 'completed',
      defaultMessage: 'Submitted to Windows Print Spooler. Please check the printer tray.',
    };
  }
  if (upper === 'FAILED') {
    return { status: 'error', defaultMessage: 'Agent reported print job failure.' };
  }
  if (upper === 'UNKNOWN') {
    return {
      status: 'error',
      defaultMessage: 'Stopped while printing. Check the paper tray before retrying.',
    };
  }
  const lower = raw.trim().toLowerCase() as OrderStatus;
  if (
    lower === 'downloading' ||
    lower === 'printing' ||
    lower === 'completed' ||
    lower === 'paper_jam' ||
    lower === 'out_of_paper' ||
    lower === 'offline' ||
    lower === 'error'
  ) {
    return { status: lower };
  }
  return null;
}

export function updateJobStatusFromAgent(
  orderId: string,
  deviceId: string,
  nextStatus: OrderStatus,
  message?: string
): PrintOrder | { error: string; status: number } {
  const allowedAgentStatuses: OrderStatus[] = [
    'downloading',
    'printing',
    'completed',
    'paper_jam',
    'out_of_paper',
    'offline',
    'error',
  ];
  if (!allowedAgentStatuses.includes(nextStatus)) {
    return { error: `Invalid agent status "${nextStatus}".`, status: 400 };
  }

  const store = loadStore();
  const order = store.orders.find((o) => o.orderId.toUpperCase() === orderId.toUpperCase());
  if (!order) {
    return { error: 'Order not found.', status: 404 };
  }
  if (order.deviceId.toUpperCase() !== deviceId.toUpperCase()) {
    return { error: 'This job belongs to a different device.', status: 403 };
  }
  if (order.paymentStatus === 'unpaid') {
    return { error: 'Unpaid orders cannot be processed by an agent.', status: 403 };
  }

  const nowIso = new Date().toISOString();
  order.acknowledged = true;
  order.status = nextStatus;
  order.updatedAt = nowIso;
  if (
    nextStatus === 'paper_jam' ||
    nextStatus === 'out_of_paper' ||
    nextStatus === 'offline' ||
    nextStatus === 'error'
  ) {
    order.lastError = message || STATUS_LABELS[nextStatus];
  } else {
    order.lastError = undefined;
  }

  order.timeline.push({
    status: nextStatus,
    label: STATUS_LABELS[nextStatus],
    message: message ? String(message).slice(0, 240) : undefined,
    timestamp: nowIso,
  });

  saveStore(store);
  return order;
}

export function resolveSafeUploadPath(storedFilename: string): string | null {
  const basename = path.basename(storedFilename);
  if (basename !== storedFilename || !/^[a-zA-Z0-9_-]+\.pdf$/i.test(basename)) {
    return null;
  }
  const resolved = path.resolve(UPLOADS_DIR, basename);
  if (!resolved.startsWith(UPLOADS_DIR + path.sep)) {
    return null;
  }
  return resolved;
}
