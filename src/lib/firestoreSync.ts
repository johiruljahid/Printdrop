import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import type {
  PairedDevice,
  PairingCode,
  PrintOrder,
  UploadedDocument,
} from '../types/printdrop';

function safeId(raw: string, maxLen: number): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9_-]/g, '');
  return cleaned.slice(0, maxLen) || 'item';
}

function clampStr(raw: string | undefined, maxLen: number, fallback = ''): string {
  const val = (raw ?? fallback).trim();
  return val.slice(0, maxLen) || fallback.slice(0, maxLen);
}

function clampNum(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.max(min, Math.min(max, val));
}

export interface CloudSnapshot {
  devices: PairedDevice[];
  pairingCodes: PairingCode[];
  orders: PrintOrder[];
}

export async function loadUserCloudSnapshot(uid: string): Promise<CloudSnapshot> {
  const devices: PairedDevice[] = [];
  const pairingCodes: PairingCode[] = [];
  const orders: PrintOrder[] = [];

  const devicesPath = `users/${uid}/devices`;
  try {
    const q = query(collection(db, devicesPath), where('ownerId', '==', uid), limit(50));
    const snap = await getDocs(q);
    for (const d of snap.docs) {
      const data = d.data();
      const lastSeen = String(data.lastSeen || '');
      const lastSeenMs = Date.parse(lastSeen);
      const summary = Array.isArray(data.printersSummary) ? data.printersSummary : [];
      devices.push({
        deviceId: String(data.deviceId || d.id),
        shopName: String(data.shopName || 'PrintDrop Shop'),
        locationLabel: typeof data.locationLabel === 'string' ? data.locationLabel : undefined,
        agentVersion: String(data.agentVersion || '1.0.0'),
        defaultPrinter: String(data.defaultPrinter || 'HP LaserJet'),
        printers: summary.map((name, idx) => ({
          name: String(name),
          isDefault: idx === 0,
          status: 'ready',
        })),
        online: Number.isFinite(lastSeenMs) && Date.now() - lastSeenMs < 20_000,
        lastSeen,
        pairedAt: String(data.pairedAt || lastSeen),
        isSimulated: Boolean(data.isSimulated),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, devicesPath);
  }

  const codesPath = `users/${uid}/pairingCodes`;
  try {
    const q = query(collection(db, codesPath), where('ownerId', '==', uid), limit(30));
    const snap = await getDocs(q);
    const now = Date.now();
    for (const d of snap.docs) {
      const data = d.data();
      const expiresAt = String(data.expiresAt || '');
      if (data.used || Date.parse(expiresAt) <= now) continue;
      pairingCodes.push({
        code: String(data.code || d.id),
        shopName: String(data.shopName || 'PrintDrop Shop'),
        deviceIdHint: String(data.deviceIdHint || ''),
        createdAt: expiresAt,
        expiresAt,
        used: Boolean(data.used),
        usedByDeviceId:
          typeof data.usedByDeviceId === 'string' ? data.usedByDeviceId : undefined,
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, codesPath);
  }

  const ordersPath = `users/${uid}/orders`;
  try {
    const q = query(collection(db, ordersPath), where('ownerId', '==', uid), limit(50));
    const snap = await getDocs(q);
    for (const d of snap.docs) {
      const data = d.data();
      const copies = Number(data.copies || 1);
      const docPages = Number(data.documentPages || 1);
      const totalBdt = Number(data.totalBdt || 1);
      orders.push({
        orderId: String(data.orderId || d.id),
        deviceId: String(data.deviceId || ''),
        documentId: String(data.documentId || ''),
        documentName: String(data.documentName || 'document.pdf'),
        documentPages: docPages,
        settings: {
          pages: String(data.pages || 'all'),
          copies,
          color: data.color === 'color' ? 'color' : 'bw',
          paperSize:
            data.paperSize === 'Legal' || data.paperSize === 'Letter' ? data.paperSize : 'A4',
          duplex: Boolean(data.duplex),
          orientation: data.orientation === 'landscape' ? 'landscape' : 'portrait',
        },
        pricing: {
          selectedPages: docPages,
          copies,
          totalImpressions: docPages * copies,
          sheetsUsed: Boolean(data.duplex) ? Math.ceil(docPages / 2) * copies : docPages * copies,
          ratePerPage: data.color === 'color' ? 10 : 2,
          subtotal: totalBdt,
          duplexDiscount: 0,
          totalBdt,
          currency: 'BDT',
          pageNumbers: [],
        },
        paymentStatus:
          data.paymentStatus === 'verified_live' || data.paymentStatus === 'verified_demo'
            ? data.paymentStatus
            : 'unpaid',
        paymentMethod:
          data.paymentMethod === 'nagad' || data.paymentMethod === 'card' || data.paymentMethod === 'bkash'
            ? data.paymentMethod
            : undefined,
        paymentRef: typeof data.paymentRef === 'string' ? data.paymentRef : undefined,
        status: String(data.status || 'awaiting_payment') as PrintOrder['status'],
        lockedSettings: Boolean(data.lockedSettings),
        acknowledged: Boolean(data.acknowledged),
        lastError: typeof data.lastError === 'string' ? data.lastError : undefined,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        timeline: [],
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, ordersPath);
  }

  return { devices, pairingCodes, orders };
}

export async function syncDeviceToCloud(uid: string, device: PairedDevice): Promise<void> {
  const id = safeId(device.deviceId, 40);
  const path = `users/${uid}/devices/${id}`;
  const ref = doc(db, 'users', uid, 'devices', id);
  const printersSummary = device.printers
    .slice(0, 12)
    .map((p) => clampStr(p.name, 120, 'Printer'));

  const payloadBase: Record<string, unknown> = {
    ownerId: uid,
    deviceId: id,
    shopName: clampStr(device.shopName, 80, 'PrintDrop Shop'),
    agentVersion: clampStr(device.agentVersion, 32, '1.0.0'),
    defaultPrinter: clampStr(device.defaultPrinter, 100, 'HP LaserJet'),
    printersSummary,
    lastSeen: clampStr(device.lastSeen, 40, new Date().toISOString()),
    pairedAt: clampStr(device.pairedAt, 40, new Date().toISOString()),
    isSimulated: Boolean(device.isSimulated),
    updatedAt: serverTimestamp(),
  };
  if (device.locationLabel) {
    payloadBase.locationLabel = clampStr(device.locationLabel, 80);
  }

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        ...payloadBase,
        createdAt: serverTimestamp(),
      });
    } else {
      const updatePayload: Record<string, unknown> = {
        shopName: payloadBase.shopName,
        agentVersion: payloadBase.agentVersion,
        defaultPrinter: payloadBase.defaultPrinter,
        printersSummary: payloadBase.printersSummary,
        lastSeen: payloadBase.lastSeen,
        isSimulated: payloadBase.isSimulated,
        updatedAt: serverTimestamp(),
      };
      if (device.locationLabel) {
        updatePayload.locationLabel = clampStr(device.locationLabel, 80);
      }
      await updateDoc(ref, updatePayload);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteDeviceFromCloud(uid: string, deviceId: string): Promise<void> {
  const id = safeId(deviceId, 40);
  const path = `users/${uid}/devices/${id}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'devices', id));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function syncPairingCodeToCloud(uid: string, pairingCode: PairingCode): Promise<void> {
  const id = safeId(pairingCode.code, 20);
  const path = `users/${uid}/pairingCodes/${id}`;
  const ref = doc(db, 'users', uid, 'pairingCodes', id);

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      const payload: Record<string, unknown> = {
        ownerId: uid,
        code: id,
        shopName: clampStr(pairingCode.shopName, 80, 'PrintDrop Shop'),
        deviceIdHint: clampStr(pairingCode.deviceIdHint, 24, ''),
        expiresAt: clampStr(pairingCode.expiresAt, 40, new Date().toISOString()),
        used: Boolean(pairingCode.used),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (pairingCode.usedByDeviceId) {
        payload.usedByDeviceId = safeId(pairingCode.usedByDeviceId, 40);
      }
      await setDoc(ref, payload);
    } else {
      const updatePayload: Record<string, unknown> = {
        used: Boolean(pairingCode.used),
        updatedAt: serverTimestamp(),
      };
      if (pairingCode.usedByDeviceId) {
        updatePayload.usedByDeviceId = safeId(pairingCode.usedByDeviceId, 40);
      }
      await updateDoc(ref, updatePayload);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function syncDocumentMetaToCloud(
  uid: string,
  document: UploadedDocument
): Promise<void> {
  const id = safeId(document.id, 64);
  const path = `users/${uid}/documents/${id}`;
  const ref = doc(db, 'users', uid, 'documents', id);

  try {
    const snap = await getDoc(ref);
    if (snap.exists()) return;
    const payload: Record<string, unknown> = {
      ownerId: uid,
      documentId: id,
      originalName: clampStr(document.originalName, 120, 'document.pdf'),
      sizeBytes: clampNum(document.sizeBytes, 1, 26214400),
      pageCount: clampNum(document.pageCount, 1, 5000),
      widthMm: clampNum(document.widthMm, 1, 2000),
      heightMm: clampNum(document.heightMm, 1, 2000),
      orientation: document.orientation === 'landscape' ? 'landscape' : 'portrait',
      uploadedAt: clampStr(document.uploadedAt, 40, new Date().toISOString()),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (document.sha256) {
      payload.sha256 = clampStr(document.sha256, 64);
    }
    await setDoc(ref, payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function syncOrderToCloud(uid: string, order: PrintOrder): Promise<void> {
  const id = safeId(order.orderId, 40);
  const path = `users/${uid}/orders/${id}`;
  const ref = doc(db, 'users', uid, 'orders', id);

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      const payload: Record<string, unknown> = {
        ownerId: uid,
        orderId: id,
        deviceId: safeId(order.deviceId, 40),
        documentId: safeId(order.documentId, 64),
        documentName: clampStr(order.documentName, 120, 'document.pdf'),
        documentPages: clampNum(order.documentPages, 1, 5000),
        pages: clampStr(order.settings.pages, 64, 'all'),
        copies: clampNum(order.settings.copies, 1, 100),
        color: order.settings.color === 'color' ? 'color' : 'bw',
        paperSize:
          order.settings.paperSize === 'Legal' || order.settings.paperSize === 'Letter'
            ? order.settings.paperSize
            : 'A4',
        duplex: Boolean(order.settings.duplex),
        orientation: order.settings.orientation === 'landscape' ? 'landscape' : 'portrait',
        totalBdt: clampNum(order.pricing.totalBdt, 1, 1000000),
        paymentStatus: order.paymentStatus,
        status: order.status,
        lockedSettings: Boolean(order.lockedSettings),
        acknowledged: Boolean(order.acknowledged),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (order.paymentMethod) payload.paymentMethod = order.paymentMethod;
      if (order.paymentRef) payload.paymentRef = clampStr(order.paymentRef, 40);
      if (order.lastError) payload.lastError = clampStr(order.lastError, 240);
      await setDoc(ref, payload);
      return;
    }

    const existing = snap.data();
    // Respect terminal state lock in Firestore rules
    if (existing.status === 'completed' || existing.status === 'cancelled') {
      return;
    }

    const updatePayload: Record<string, unknown> = {
      paymentStatus: order.paymentStatus,
      status: order.status,
      lockedSettings: Boolean(order.lockedSettings),
      acknowledged: Boolean(order.acknowledged),
      updatedAt: serverTimestamp(),
    };
    if (order.paymentMethod) updatePayload.paymentMethod = order.paymentMethod;
    if (order.paymentRef) updatePayload.paymentRef = clampStr(order.paymentRef, 40);
    if (order.lastError) updatePayload.lastError = clampStr(order.lastError, 240);
    await updateDoc(ref, updatePayload);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}
