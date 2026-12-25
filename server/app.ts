import crypto from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { PDFDocument } from 'pdf-lib';
import {
  computeSha256Hex,
  formatPagesForAgent,
  getPublicKeyRawBase64,
  hydrateEd25519KeyFromCloud,
  signJobForAgent,
} from './ed25519.ts';
import { runPrintDropAgent } from './geminiAgent.ts';
import {
  acknowledgeJobFromAgent,
  calculatePrintPrice,
  cancelOrder,
  claimAuthorizedJobsForDevice,
  createOrder,
  createPairingCode,
  deleteDevice,
  flushStoreToCloud,
  getDeviceById,
  getDocument,
  getOrder,
  getStoredDeviceByToken,
  getStoredDocument,
  hasCloudKv,
  hydrateStoreFromCloud,
  IS_SERVERLESS,
  listActivePairingCodes,
  listAuthorizedUnackedJobsForDevice,
  listDevices,
  listOrders,
  loadDocumentBytes,
  normalizeAgentReportedStatus,
  normalizeSettings,
  PRICING_RATES,
  registerAgentWithCode,
  saveDocument,
  saveDocumentBytes,
  updateDeviceHeartbeat,
  updateJobStatusFromAgent,
  verifyOrderPaymentDemo,
} from './store.ts';
import type { OrderStatus, PrintSettings } from '../src/types/printdrop.ts';

dotenv.config();

const MAX_UPLOAD_BYTES = IS_SERVERLESS ? 4 * 1024 * 1024 : 25 * 1024 * 1024;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_UPLOAD_BYTES,
    files: 1,
  },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const validMime = file.mimetype === 'application/pdf' || file.mimetype === 'application/octet-stream';
    if (ext !== '.pdf' && !validMime) {
      cb(new Error('Only PDF documents (.pdf) are allowed.'));
      return;
    }
    cb(null, true);
  },
});

interface AuthenticatedAgentRequest extends Request {
  agentDeviceId?: string;
}

function extractAgentToken(req: Request): string {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
    return authHeader.slice(7).trim();
  }
  const headerToken = req.headers['x-device-token'];
  if (typeof headerToken === 'string' && headerToken.trim()) {
    return headerToken.trim();
  }
  return '';
}

function requireAgentAuth(req: AuthenticatedAgentRequest, res: Response, next: NextFunction): void {
  const rawToken = extractAgentToken(req);
  if (!rawToken) {
    res.status(401).json({ error: 'Missing device token. Send Authorization: Bearer <agentToken>.' });
    return;
  }
  const device = getStoredDeviceByToken(rawToken);
  if (!device) {
    res.status(401).json({ error: 'Invalid or revoked device token.' });
    return;
  }
  req.agentDeviceId = device.deviceId;
  next();
}

export function createExpressApp(): Express {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '2mb' }));

  // Normalize accidental double slashes or trailing slashes on /api routes
  app.use((req, _res, next) => {
    if (req.url.startsWith('//')) {
      req.url = req.url.replace(/^\/+/, '/');
    }
    if (req.path.startsWith('/api/') && req.path.length > 5 && req.path.endsWith('/')) {
      const queryIndex = req.url.indexOf('?');
      const query = queryIndex >= 0 ? req.url.slice(queryIndex) : '';
      req.url = req.path.slice(0, -1) + query;
    }
    next();
  });

  // Allow desktop Windows PrintDrop Agent requests cleanly across origins
  app.use('/api/agent', (req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, X-Device-Token'
    );
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  // Sync store & Ed25519 keys from cloud KV (Upstash/Vercel KV) when configured
  app.use('/api', async (_req, _res, next) => {
    try {
      await Promise.all([hydrateStoreFromCloud(), hydrateEd25519KeyFromCloud()]);
      next();
    } catch (err) {
      next(err);
    }
  });

  // Health checks
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'PrintDrop Cloud API',
      runtime: IS_SERVERLESS ? 'vercel-serverless' : 'node-server',
      persistentStore: hasCloudKv(),
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/agent/ping', (_req, res) => {
    res.json({
      ok: true,
      agentApiReady: true,
      runtime: IS_SERVERLESS ? 'vercel-serverless' : 'node-server',
      persistentStore: hasCloudKv(),
      timestamp: new Date().toISOString(),
    });
  });

  // Bootstrap initial workspace data
  app.get('/api/bootstrap', (_req, res) => {
    res.json({
      devices: listDevices(),
      orders: listOrders(),
      pricingRates: PRICING_RATES,
      activePairingCodes: listActivePairingCodes(),
      serverOriginHint:
        process.env.APP_URL ||
        (process.env.VERCEL_PROJECT_PRODUCTION_URL
          ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
          : process.env.VERCEL_URL
          ? `https://${process.env.VERCEL_URL}`
          : undefined),
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
      runtime: IS_SERVERLESS ? 'vercel-serverless' : 'node-server',
      persistentStore: hasCloudKv(),
    });
  });

  // Pricing calculation endpoint (server-authoritative)
  app.post('/api/price/calculate', (req, res) => {
    const { documentId, pageCount, settings } = req.body ?? {};
    let maxPages = 1;
    if (typeof documentId === 'string' && documentId) {
      const doc = getDocument(documentId);
      if (!doc) {
        res.status(404).json({ error: 'Document not found.' });
        return;
      }
      maxPages = doc.pageCount;
    } else if (typeof pageCount === 'number' && Number.isFinite(pageCount) && pageCount >= 1) {
      maxPages = Math.min(1000, Math.round(pageCount));
    }
    const normalized = normalizeSettings((settings ?? {}) as Partial<PrintSettings>, maxPages);
    const pricing = calculatePrintPrice(maxPages, normalized);
    res.json({ settings: normalized, pricing });
  });

  // Real PDF Upload & Analysis using pdf-lib
  app.post('/api/documents/upload', (req, res) => {
    upload.single('file')(req, res, async (err: unknown) => {
      if (err) {
        const message = err instanceof Error ? err.message : 'File upload failed.';
        const friendly =
          IS_SERVERLESS && /file too large/i.test(message)
            ? 'PDF must be 4 MB or smaller on Vercel serverless deployment.'
            : message;
        res.status(400).json({ error: friendly });
        return;
      }
      const file = req.file;
      if (!file || !file.buffer || file.buffer.length < 8) {
        res.status(400).json({ error: 'Please select a valid PDF file.' });
        return;
      }

      // Verify PDF magic header (%PDF-)
      const header = file.buffer.subarray(0, 5).toString('ascii');
      if (header !== '%PDF-') {
        res.status(400).json({ error: 'Uploaded file is not a valid PDF document.' });
        return;
      }

      try {
        const pdfDoc = await PDFDocument.load(file.buffer, { ignoreEncryption: false });
        const pageCount = pdfDoc.getPageCount();
        if (pageCount < 1) {
          res.status(400).json({ error: 'This PDF appears to have zero pages.' });
          return;
        }
        const firstPage = pdfDoc.getPage(0);
        const { width, height } = firstPage.getSize();
        const widthMm = Math.round((width * 25.4) / 72);
        const heightMm = Math.round((height * 25.4) / 72);
        const orientation = widthMm > heightMm ? 'landscape' : 'portrait';

        const docId = `doc_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
        const storedFilename = `${docId}.pdf`;
        await saveDocumentBytes(docId, storedFilename, file.buffer);

        const safeOriginalName = path
          .basename(file.originalname || 'document.pdf')
          .replace(/[\r\n<>:"/\\|?*]+/g, '_')
          .slice(0, 120);

        const sha256 = computeSha256Hex(file.buffer);
        const saved = saveDocument({
          id: docId,
          originalName: safeOriginalName.toLowerCase().endsWith('.pdf')
            ? safeOriginalName
            : `${safeOriginalName}.pdf`,
          sizeBytes: file.buffer.length,
          pageCount,
          widthMm,
          heightMm,
          orientation,
          uploadedAt: new Date().toISOString(),
          sha256,
          storedFilename,
        });
        await flushStoreToCloud();

        res.status(201).json({ document: saved });
      } catch {
        res.status(400).json({
          error: 'Could not read PDF. It may be password-protected or corrupted.',
        });
      }
    });
  });

  app.get('/api/documents/:id', (req, res) => {
    const doc = getDocument(req.params.id);
    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    res.json({ document: doc });
  });

  // Safe browser download / direct print fallback for uploaded PDFs
  app.get('/api/documents/:id/download', async (req, res) => {
    const doc = getStoredDocument(req.params.id);
    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    const bytes = await loadDocumentBytes(doc);
    if (!bytes) {
      res.status(404).json({ error: 'Stored PDF file missing.' });
      return;
    }
    res.status(200);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `inline; filename="${doc.originalName.replace(/[^a-zA-Z0-9._-]/g, '_')}"`
    );
    res.send(bytes);
  });

  // Real Gemini AI Chat endpoint with tool calling
  app.post('/api/ai/chat', async (req, res) => {
    const { message, history, documentId, deviceId, currentSettings, lastOrderId, languageHint } =
      req.body ?? {};
    if (typeof message !== 'string' || !message.trim()) {
      res.status(400).json({ error: 'Please enter a message.' });
      return;
    }
    try {
      const result = await runPrintDropAgent({
        message: message.trim().slice(0, 2000),
        history: Array.isArray(history)
          ? history
              .filter(
                (item): item is { role: 'user' | 'assistant'; text: string } =>
                  Boolean(item) &&
                  (item.role === 'user' || item.role === 'assistant') &&
                  typeof item.text === 'string'
              )
              .slice(-12)
          : [],
        documentId: typeof documentId === 'string' ? documentId : undefined,
        deviceId: typeof deviceId === 'string' ? deviceId : undefined,
        currentSettings: (currentSettings ?? {
          pages: 'all',
          copies: 1,
          color: 'bw',
          paperSize: 'A4',
          duplex: false,
          orientation: 'portrait',
        }) as PrintSettings,
        lastOrderId: typeof lastOrderId === 'string' ? lastOrderId : undefined,
        languageHint:
          languageHint === 'bn' || languageHint === 'en' || languageHint === 'auto'
            ? languageHint
            : 'auto',
      });
      await flushStoreToCloud();
      res.json(result);
    } catch (error) {
      const messageText = error instanceof Error ? error.message : 'AI assistant error.';
      const status =
        /API_KEY_INVALID|PERMISSION_DENIED|not configured/i.test(messageText) ? 503 : 500;
      res.status(status).json({ error: messageText });
    }
  });

  // Orders management
  app.get('/api/orders', (_req, res) => {
    res.json({ orders: listOrders() });
  });

  app.get('/api/orders/:orderId', (req, res) => {
    const order = getOrder(req.params.orderId);
    if (!order) {
      res.status(404).json({ error: 'Order not found.' });
      return;
    }
    res.json({ order });
  });

  app.post('/api/orders', async (req, res) => {
    const { deviceId, documentId, settings } = req.body ?? {};
    if (typeof deviceId !== 'string' || !deviceId.trim()) {
      res.status(400).json({ error: 'Please select a paired Windows Print Agent device.' });
      return;
    }
    if (typeof documentId !== 'string' || !documentId.trim()) {
      res.status(400).json({ error: 'Please upload a PDF document first.' });
      return;
    }
    const created = createOrder({
      deviceId,
      documentId,
      settings: (settings ?? {}) as Partial<PrintSettings>,
    });
    if ('error' in created) {
      res.status(created.status).json({ error: created.error });
      return;
    }
    await flushStoreToCloud();
    res.status(201).json({ order: created });
  });

  // Payment verification (Demo Sandbox — strictly server-side locked)
  app.post('/api/orders/:orderId/pay', async (req, res) => {
    const methodRaw = req.body?.method;
    const method =
      methodRaw === 'nagad' || methodRaw === 'card' ? methodRaw : 'bkash';
    const updated = verifyOrderPaymentDemo(req.params.orderId, method);
    if ('error' in updated) {
      res.status(updated.status).json({ error: updated.error });
      return;
    }
    await flushStoreToCloud();
    res.json({ order: updated });
  });

  app.post('/api/orders/:orderId/cancel', async (req, res) => {
    const updated = cancelOrder(req.params.orderId);
    if ('error' in updated) {
      res.status(updated.status).json({ error: updated.error });
      return;
    }
    await flushStoreToCloud();
    res.json({ order: updated });
  });

  // Device pairing & management (customer/shop owner UI)
  app.get('/api/devices', (_req, res) => {
    res.json({
      devices: listDevices(),
      activePairingCodes: listActivePairingCodes(),
    });
  });

  app.post('/api/devices/pairing-code', async (req, res) => {
    const { shopName, deviceIdHint } = req.body ?? {};
    const entry = createPairingCode(
      typeof shopName === 'string' ? shopName : 'PrintDrop Shop',
      typeof deviceIdHint === 'string' ? deviceIdHint : undefined
    );
    await flushStoreToCloud();
    res.status(201).json({ pairingCode: entry });
  });

  // Alternative direct/manual pairing matched to PrintDrop Windows Agent v1.0.0
  app.post('/api/devices/manual-pair', async (req, res) => {
    const { shopName, deviceId, printerName } = req.body ?? {};
    const cleanShop = typeof shopName === 'string' && shopName.trim() ? shopName.trim() : 'My PrintDrop Shop';
    const cleanId =
      typeof deviceId === 'string' && deviceId.trim()
        ? deviceId.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 24)
        : 'SHOP001';
    const cleanPrinter =
      typeof printerName === 'string' && printerName.trim()
        ? printerName.trim().slice(0, 100)
        : 'HP LaserJet Pro';

    const code = createPairingCode(cleanShop, cleanId);
    const result = registerAgentWithCode({
      pairingCode: code.code,
      deviceId: cleanId,
      shopName: cleanShop,
      agentVersion: '1.0.0',
      defaultPrinter: cleanPrinter,
      printers: [{ name: cleanPrinter, isDefault: true, status: 'ready' }],
    });
    if ('error' in result) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    await flushStoreToCloud();
    res.status(200).json({
      ok: true,
      device: result.device,
      device_id: result.device.deviceId,
      token: result.agentToken,
      public_key: getPublicKeyRawBase64(),
    });
  });

  app.delete('/api/devices/:deviceId', async (req, res) => {
    const removed = deleteDevice(req.params.deviceId);
    if (!removed) {
      res.status(404).json({ error: 'Device not found.' });
      return;
    }
    await flushStoreToCloud();
    res.json({ ok: true });
  });

  // ---------------------------------------------------------------------------
  // Windows PrintDrop Agent HTTPS Polling API
  // ---------------------------------------------------------------------------

  // 1. Pair Windows Print Agent with one-time Pairing Code
  app.get('/api/agent/register', (_req, res) => {
    res.status(405).json({
      error: 'Use HTTP POST with JSON body { pairingCode, deviceId, shopName } to register.',
    });
  });

  app.post('/api/agent/register', async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const pairingCode = String(body.pairingCode ?? body.pairing_code ?? body.code ?? '').trim();
    const deviceId = body.deviceId ?? body.device_id;
    const shopName = body.shopName ?? body.shop_name;
    const locationLabel = body.locationLabel ?? body.location_label;
    const agentVersion = body.agentVersion ?? body.agent_version;
    const printers = body.printers;
    const defaultPrinter = body.defaultPrinter ?? body.default_printer;

    if (!pairingCode) {
      res.status(400).json({ error: 'pairingCode is required.' });
      return;
    }
    const result = registerAgentWithCode({
      pairingCode,
      deviceId: typeof deviceId === 'string' ? deviceId : undefined,
      shopName: typeof shopName === 'string' ? shopName : undefined,
      locationLabel: typeof locationLabel === 'string' ? locationLabel : undefined,
      agentVersion: typeof agentVersion === 'string' ? agentVersion : undefined,
      printers: Array.isArray(printers) ? printers : undefined,
      defaultPrinter: typeof defaultPrinter === 'string' ? defaultPrinter : undefined,
    });
    if ('error' in result) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    await flushStoreToCloud();
    const publicKey = getPublicKeyRawBase64();
    // agent.py strictly requires HTTP 200 and { device_id, token, public_key }
    res.status(200).json({
      ok: true,
      device_id: result.device.deviceId,
      token: result.agentToken,
      public_key: publicKey,
      device: result.device,
      agentToken: result.agentToken,
      deviceId: result.device.deviceId,
      pollIntervalMs: 10000,
    });
  });

  // 2. Heartbeat & live USB printer status update
  app.post('/api/agent/heartbeat', requireAgentAuth, async (req: AuthenticatedAgentRequest, res) => {
    const deviceId = req.agentDeviceId!;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const printerName = typeof body.printer === 'string' ? body.printer : undefined;
    const printerStatusRaw = String(body.printer_status ?? '').toLowerCase();
    const readyFlag = Boolean(body.ready);
    const derivedPrinterStatus: 'ready' | 'offline' | 'paper_jam' | 'out_of_paper' | 'error' =
      readyFlag
        ? 'ready'
        : printerStatusRaw.includes('jam')
        ? 'paper_jam'
        : printerStatusRaw.includes('paper')
        ? 'out_of_paper'
        : printerStatusRaw.includes('offline') || printerStatusRaw.includes('not found')
        ? 'offline'
        : 'error';

    const incomingPrinters = Array.isArray(body.printers)
      ? body.printers
      : printerName
      ? [{ name: printerName, isDefault: true, status: derivedPrinterStatus }]
      : undefined;

    const defaultPrinter =
      (typeof body.defaultPrinter === 'string' ? body.defaultPrinter : undefined) ??
      (typeof body.default_printer === 'string' ? body.default_printer : undefined) ??
      printerName;
    const agentVersion =
      (typeof body.version === 'string' ? body.version : undefined) ??
      (typeof body.agentVersion === 'string' ? body.agentVersion : undefined) ??
      (typeof body.agent_version === 'string' ? body.agent_version : undefined);
    const shopName =
      (typeof body.shopName === 'string' ? body.shopName : undefined) ??
      (typeof body.shop_name === 'string' ? body.shop_name : undefined);

    const updated = updateDeviceHeartbeat(deviceId, {
      printers: incomingPrinters,
      defaultPrinter,
      agentVersion,
      shopName,
    });
    if (!updated) {
      res.status(404).json({ error: 'Device not found.' });
      return;
    }
    await flushStoreToCloud();
    res.status(200).json({ ok: true, device: updated, serverTime: new Date().toISOString() });
  });

  // 3a. Exact PrintDrop Windows Agent job queue endpoint: GET /api/agent/jobs
  app.get('/api/agent/jobs', requireAgentAuth, async (req: AuthenticatedAgentRequest, res) => {
    const deviceId = req.agentDeviceId!;
    updateDeviceHeartbeat(deviceId, {});
    const pendingOrders = listAuthorizedUnackedJobsForDevice(deviceId);
    const signedJobs: Array<{ payload: string; signature: string }> = [];

    for (const order of pendingOrders) {
      const doc = getStoredDocument(order.documentId);
      if (!doc) continue;

      let sha256 = doc.sha256;
      if (!sha256 || !/^[a-f0-9]{64}$/.test(sha256)) {
        const bytes = await loadDocumentBytes(doc);
        if (!bytes) continue;
        sha256 = computeSha256Hex(bytes);
      }

      const payload = {
        job_id: order.orderId,
        device_id: order.deviceId,
        expires: Math.floor(Date.now() / 1000) + 900,
        sha256,
        copies: Math.max(1, Math.min(50, Math.round(order.settings.copies || 1))),
        color: order.settings.color === 'color',
        duplex: Boolean(order.settings.duplex),
        paper: 'A4' as const,
        pages: formatPagesForAgent(order.settings.pages, order.documentPages),
      };
      signedJobs.push(signJobForAgent(payload));
    }

    await flushStoreToCloud();
    res.status(200).json({ jobs: signedJobs });
  });

  // 3b. Legacy alias GET /api/agent/poll
  app.get('/api/agent/poll', requireAgentAuth, async (req: AuthenticatedAgentRequest, res) => {
    const deviceId = req.agentDeviceId!;
    updateDeviceHeartbeat(deviceId, {});
    const jobs = claimAuthorizedJobsForDevice(deviceId);
    await flushStoreToCloud();
    res.status(200).json({
      deviceId,
      serverTime: new Date().toISOString(),
      pollIntervalMs: 10000,
      jobs: jobs.map((job) => ({
        orderId: job.orderId,
        deviceId: job.deviceId,
        documentId: job.documentId,
        documentName: job.documentName,
        documentPages: job.documentPages,
        settings: job.settings,
        downloadUrl: `/api/agent/jobs/${encodeURIComponent(job.orderId)}/download`,
        statusUrl: `/api/agent/jobs/${encodeURIComponent(job.orderId)}/status`,
      })),
    });
  });

  // 4. Download authorized PDF for printing (exact bytes, no redirect)
  app.get(
    '/api/agent/jobs/:orderId/download',
    requireAgentAuth,
    async (req: AuthenticatedAgentRequest, res) => {
      const deviceId = req.agentDeviceId!;
      const order = getOrder(req.params.orderId);
      if (!order) {
        res.status(404).json({ error: 'Job not found.' });
        return;
      }
      if (order.deviceId.toUpperCase() !== deviceId.toUpperCase()) {
        res.status(403).json({ error: 'This job belongs to a different device.' });
        return;
      }
      if (order.paymentStatus === 'unpaid') {
        res.status(403).json({ error: 'Job is not authorized for download.' });
        return;
      }
      const doc = getStoredDocument(order.documentId);
      if (!doc) {
        res.status(404).json({ error: 'Associated PDF document not found.' });
        return;
      }
      const bytes = await loadDocumentBytes(doc);
      if (!bytes) {
        res.status(404).json({ error: 'Stored PDF file missing.' });
        return;
      }
      res.status(200);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${doc.originalName.replace(/[^a-zA-Z0-9._-]/g, '_')}"`
      );
      res.send(bytes);
    }
  );

  // 5. Idempotent Acknowledge endpoint called by agent.py BEFORE printing
  app.post(
    '/api/agent/jobs/:orderId/acknowledge',
    requireAgentAuth,
    async (req: AuthenticatedAgentRequest, res) => {
      const deviceId = req.agentDeviceId!;
      const updated = acknowledgeJobFromAgent(req.params.orderId, deviceId);
      if ('error' in updated) {
        res.status(updated.status).json({ error: updated.error });
        return;
      }
      await flushStoreToCloud();
      res.status(200).json({ ok: true });
    }
  );

  // 6. Update print execution status from Windows Agent
  app.post(
    '/api/agent/jobs/:orderId/status',
    requireAgentAuth,
    async (req: AuthenticatedAgentRequest, res) => {
      const deviceId = req.agentDeviceId!;
      const body = (req.body ?? {}) as Record<string, unknown>;
      const rawStatus = String(body.status ?? '');
      const mapped = normalizeAgentReportedStatus(rawStatus);
      if (!mapped) {
        res.status(400).json({ error: `Invalid agent status "${rawStatus}".` });
        return;
      }
      const incomingMsg =
        typeof body.error === 'string' && body.error.trim()
          ? body.error.trim()
          : typeof body.message === 'string' && body.message.trim()
          ? body.message.trim()
          : mapped.defaultMessage;

      const updated = updateJobStatusFromAgent(
        req.params.orderId,
        deviceId,
        mapped.status,
        incomingMsg
      );
      if ('error' in updated) {
        res.status(updated.status).json({ error: updated.error });
        return;
      }
      await flushStoreToCloud();
      res.status(200).json({ ok: true, order: updated });
    }
  );

  // ---------------------------------------------------------------------------
  // Test helpers (explicitly labeled in UI for verifying before physical PC test)
  // ---------------------------------------------------------------------------
  app.post('/api/devices/create-test-agent', async (_req, res) => {
    const code = createPairingCode('Demo Shop Printer', 'SHOP001');
    const reg = registerAgentWithCode({
      pairingCode: code.code,
      deviceId: 'SHOP001',
      shopName: 'Demo Shop Printer',
      locationLabel: 'Local Verification Agent',
      agentVersion: '1.0.0-test',
      defaultPrinter: 'HP LaserJet Pro MFP M428',
      printers: [
        { name: 'HP LaserJet Pro MFP M428', isDefault: true, status: 'ready' },
        { name: 'Epson EcoTank L3250 (Color)', isDefault: false, status: 'ready' },
      ],
      isSimulated: true,
    });
    if ('error' in reg) {
      res.status(reg.status).json({ error: reg.error });
      return;
    }
    await flushStoreToCloud();
    res.status(201).json({ device: reg.device });
  });

  app.post('/api/devices/:deviceId/simulate-poll', async (req, res) => {
    const device = getDeviceById(req.params.deviceId);
    if (!device) {
      res.status(404).json({ error: 'Device not found.' });
      return;
    }
    updateDeviceHeartbeat(device.deviceId, {});
    const claimed = claimAuthorizedJobsForDevice(device.deviceId);
    await flushStoreToCloud();
    if (claimed.length === 0) {
      res.json({ ok: true, claimedCount: 0, message: 'No authorized jobs waiting for this device.' });
      return;
    }

    const simError = req.body?.simulateError as OrderStatus | undefined;
    for (const job of claimed) {
      if (IS_SERVERLESS) {
        // Serverless responses cannot rely on detached background timers; advance cleanly now.
        const finalStatus =
          simError === 'paper_jam' || simError === 'out_of_paper' || simError === 'offline'
            ? simError
            : 'completed';
        updateJobStatusFromAgent(
          job.orderId,
          device.deviceId,
          finalStatus,
          finalStatus === 'completed'
            ? `Test print finished on ${device.defaultPrinter}.`
            : `Simulated ${finalStatus.replace(/_/g, ' ')} on ${device.defaultPrinter}.`
        );
        await flushStoreToCloud();
      } else {
        setTimeout(() => {
          updateJobStatusFromAgent(
            job.orderId,
            device.deviceId,
            'downloading',
            'Test agent downloaded PDF and verified page count.'
          );
        }, 900);

        setTimeout(() => {
          updateJobStatusFromAgent(
            job.orderId,
            device.deviceId,
            'printing',
            `Sent to ${device.defaultPrinter} (${job.settings.copies} copy, ${job.settings.color === 'color' ? 'Color' : 'B&W'}).`
          );
        }, 2200);

        setTimeout(() => {
          if (simError === 'paper_jam' || simError === 'out_of_paper' || simError === 'offline') {
            updateJobStatusFromAgent(
              job.orderId,
              device.deviceId,
              simError,
              `Simulated ${simError.replace(/_/g, ' ')} on ${device.defaultPrinter}.`
            );
          } else {
            updateJobStatusFromAgent(
              job.orderId,
              device.deviceId,
              'completed',
              `Test print finished on ${device.defaultPrinter}.`
            );
          }
        }, 5200);
      }
    }

    res.json({
      ok: true,
      claimedCount: claimed.length,
      claimedOrderIds: claimed.map((c) => c.orderId),
    });
  });

  app.post('/api/devices/:deviceId/simulate-heartbeat', async (req, res) => {
    const updated = updateDeviceHeartbeat(req.params.deviceId, {});
    if (!updated) {
      res.status(404).json({ error: 'Device not found.' });
      return;
    }
    await flushStoreToCloud();
    res.json({ ok: true, device: updated });
  });

  // Always return JSON for unknown /api routes (never SPA HTML or redirects)
  app.use('/api', (req, res) => {
    res.status(404).json({ error: `API endpoint not found: ${req.method} ${req.originalUrl}` });
  });

  // Always return JSON for uncaught /api errors
  app.use('/api', (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error('PrintDrop API error:', err);
    const message = err instanceof Error ? err.message : 'Internal server error.';
    res.status(500).json({ error: message });
  });

  return app;
}
