import { GoogleGenAI } from '@google/genai';
import type {
  PrintOrder,
  PrintSettings,
  ToolExecutionLog,
  UploadedDocument,
} from '../src/types/printdrop.ts';
import {
  calculatePrintPrice,
  createOrder,
  getDeviceById,
  getDocument,
  getOrder,
  listDevices,
  normalizeSettings,
  PRICING_RATES,
} from './store.ts';

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

const PRINTDROP_TOOLS = [
  {
    type: 'function' as const,
    name: 'analyze_pdf',
    description:
      'Inspect the currently uploaded PDF document metadata (file name, page count, page size in mm, orientation, file size).',
    parameters: {
      type: 'object',
      properties: {
        document_id: {
          type: 'string',
          description: 'ID of the uploaded PDF document to inspect.',
        },
      },
      required: ['document_id'],
    },
  },
  {
    type: 'function' as const,
    name: 'set_print_options',
    description:
      'Update the draft print settings for the current document based on customer instructions (pages range, copies, color or black & white, paper size, double-sided duplex, orientation).',
    parameters: {
      type: 'object',
      properties: {
        pages: {
          type: 'string',
          description: 'Page range like "1-10", "1,3,5", or "all".',
        },
        copies: {
          type: 'integer',
          description: 'Number of copies (1 to 100).',
        },
        color: {
          type: 'string',
          description: '"bw" for black & white or "color" for color printing.',
        },
        paper_size: {
          type: 'string',
          description: '"A4", "Legal", or "Letter".',
        },
        duplex: {
          type: 'boolean',
          description: 'True for double-sided printing (15% discount).',
        },
        orientation: {
          type: 'string',
          description: '"portrait" or "landscape".',
        },
      },
    },
  },
  {
    type: 'function' as const,
    name: 'calculate_price',
    description:
      'Calculate the authoritative printing cost in Bangladeshi Taka (BDT) for the current document and settings.',
    parameters: {
      type: 'object',
      properties: {
        document_id: { type: 'string', description: 'Uploaded PDF document ID.' },
        pages: { type: 'string', description: 'Page range such as "1-10" or "all".' },
        copies: { type: 'integer', description: 'Number of copies.' },
        color: { type: 'string', description: '"bw" or "color".' },
        paper_size: { type: 'string', description: '"A4", "Legal", or "Letter".' },
        duplex: { type: 'boolean', description: 'True for double-sided.' },
      },
      required: ['document_id'],
    },
  },
  {
    type: 'function' as const,
    name: 'get_device_status',
    description:
      'Check if a paired Windows PrintDrop Agent device is online, its last heartbeat, and connected USB printers.',
    parameters: {
      type: 'object',
      properties: {
        device_id: {
          type: 'string',
          description: 'Optional Device ID (e.g. "SHOP001"). Omit to list all paired devices.',
        },
      },
    },
  },
  {
    type: 'function' as const,
    name: 'create_order',
    description:
      'Create a pending PrintDrop order in the backend queue AFTER the customer explicitly confirms their print settings (e.g. says yes, confirm, ঠিক আছে, হ্যাঁ, order করো). Never marks payment as completed.',
    parameters: {
      type: 'object',
      properties: {
        document_id: { type: 'string', description: 'Uploaded PDF document ID.' },
        device_id: { type: 'string', description: 'Paired shop Device ID.' },
        pages: { type: 'string', description: 'Confirmed page range.' },
        copies: { type: 'integer', description: 'Confirmed copy count.' },
        color: { type: 'string', description: '"bw" or "color".' },
        paper_size: { type: 'string', description: '"A4", "Legal", or "Letter".' },
        duplex: { type: 'boolean', description: 'Double-sided setting.' },
        orientation: { type: 'string', description: '"portrait" or "landscape".' },
      },
      required: ['document_id', 'device_id'],
    },
  },
  {
    type: 'function' as const,
    name: 'check_payment',
    description: 'Check the verified backend payment status for an existing PrintDrop order.',
    parameters: {
      type: 'object',
      properties: {
        order_id: { type: 'string', description: 'Order ID like "PD1024".' },
      },
      required: ['order_id'],
    },
  },
  {
    type: 'function' as const,
    name: 'check_print_status',
    description:
      'Check the real-time printing progress or error state reported by the Windows PrintDrop Agent for an order.',
    parameters: {
      type: 'object',
      properties: {
        order_id: { type: 'string', description: 'Order ID like "PD1024".' },
      },
      required: ['order_id'],
    },
  },
];

export interface AgentChatRequest {
  message: string;
  history: Array<{ role: 'user' | 'assistant'; text: string }>;
  documentId?: string;
  deviceId?: string;
  currentSettings: PrintSettings;
  lastOrderId?: string;
  languageHint?: 'bn' | 'en' | 'auto';
}

export interface AgentChatResponse {
  reply: string;
  updatedSettings: PrintSettings;
  toolsExecuted: ToolExecutionLog[];
  createdOrder?: PrintOrder;
  referencedOrder?: PrintOrder;
  activeDocument?: UploadedDocument | null;
}

export async function runPrintDropAgent(req: AgentChatRequest): Promise<AgentChatResponse> {
  const ai = getGeminiClient();
  if (!ai) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }

  let draftSettings: PrintSettings = { ...req.currentSettings };
  const activeDoc = req.documentId ? getDocument(req.documentId) : null;
  const devices = listDevices();
  const activeDevice =
    (req.deviceId ? getDeviceById(req.deviceId) : null) ?? devices[0] ?? null;

  const toolsExecuted: ToolExecutionLog[] = [];
  let createdOrder: PrintOrder | undefined;
  let referencedOrder: PrintOrder | undefined;

  const systemInstruction = [
    'You are PrintDrop AI Assistant — the friendly, concise order manager for a self-service cloud printing kiosk.',
    'Language rule: Reply naturally in the same language the customer uses (Bangla, English, or Banglish). Keep replies short, structured, and easy to read on mobile or hear via Text-to-Speech.',
    'Core workflow & strict security boundaries:',
    '1. You are the Order Manager, NOT the Windows Desktop controller. Never claim you clicked anything on Windows, bypassed payment, or accessed private files on the shop PC.',
    '2. When a PDF is attached and the customer specifies print options (like "প্রথম ১০ পৃষ্ঠা দুই কপি Black & White" or "first 5 pages color"), ALWAYS call `set_print_options` AND `calculate_price` first, then summarize the settings (Pages, Copies, Color/B&W, Paper size, Duplex, Total printed pages, Price in ৳) and ask the customer to confirm.',
    '3. ONLY call `create_order` after the customer explicitly confirms (e.g., "হ্যাঁ", "ঠিক আছে", "yes", "confirm", "order করো", "go ahead"). If no paired device exists yet, politely tell them to connect their Windows PrintDrop Agent in the Connect Device tab first.',
    '4. You can NEVER mark a payment as paid or send an unpaid job directly to the printer. After `create_order`, tell the customer to complete the payment button shown below the chat so the backend can verify and unlock printing.',
    '5. Pricing rates (authoritative server rates): B&W A4 ৳' +
      PRICING_RATES.bwA4 +
      '/page, Color A4 ৳' +
      PRICING_RATES.colorA4 +
      '/page, Legal +৳' +
      PRICING_RATES.legalExtra +
      '/page, Duplex (double-sided) 15% discount.',
    'Current session context:',
    activeDoc
      ? `- Uploaded PDF: ${activeDoc.originalName} (id: ${activeDoc.id}, ${activeDoc.pageCount} pages, ${activeDoc.widthMm}x${activeDoc.heightMm}mm, ${activeDoc.orientation})`
      : '- Uploaded PDF: None yet (ask the customer to upload a PDF).',
    activeDevice
      ? `- Selected Shop Device: ${activeDevice.deviceId} (${activeDevice.shopName}), status: ${activeDevice.online ? 'ONLINE' : 'OFFLINE'}, default printer: ${activeDevice.defaultPrinter}`
      : '- Selected Shop Device: None paired yet.',
    `- Current draft print settings: pages=${draftSettings.pages}, copies=${draftSettings.copies}, color=${draftSettings.color}, paperSize=${draftSettings.paperSize}, duplex=${draftSettings.duplex}, orientation=${draftSettings.orientation}`,
    req.lastOrderId ? `- Most recent Order ID in session: ${req.lastOrderId}` : '',
    req.languageHint === 'bn'
      ? '- Preferred reply language: Bangla (natural polite tone).'
      : req.languageHint === 'en'
      ? '- Preferred reply language: English.'
      : '',
  ]
    .filter(Boolean)
    .join('\n');

  const historyContext = req.history
    .slice(-8)
    .map((m) => `${m.role === 'user' ? 'Customer' : 'Assistant'}: ${m.text}`)
    .join('\n');

  const promptInput = historyContext
    ? `Recent conversation:\n${historyContext}\n\nCustomer: ${req.message}`
    : req.message;

  const executeTool = (name: string, args: Record<string, unknown>): Record<string, unknown> => {
    const nowIso = new Date().toISOString();

    if (name === 'analyze_pdf') {
      const docId = String(args.document_id || req.documentId || '');
      const doc = docId ? getDocument(docId) : null;
      if (!doc) {
        toolsExecuted.push({
          name,
          args,
          resultSummary: 'No uploaded PDF found',
          timestamp: nowIso,
        });
        return { error: 'No uploaded PDF found. Please ask the customer to upload a PDF file.' };
      }
      toolsExecuted.push({
        name,
        args,
        resultSummary: `${doc.originalName} · ${doc.pageCount} pages`,
        timestamp: nowIso,
      });
      return {
        document_id: doc.id,
        file_name: doc.originalName,
        page_count: doc.pageCount,
        size_kb: Math.round(doc.sizeBytes / 1024),
        dimensions_mm: `${doc.widthMm}x${doc.heightMm}`,
        orientation: doc.orientation,
      };
    }

    if (name === 'set_print_options') {
      const maxPages = activeDoc?.pageCount ?? 100;
      const merged: Partial<PrintSettings> = {
        pages: typeof args.pages === 'string' ? args.pages : draftSettings.pages,
        copies: typeof args.copies === 'number' ? args.copies : draftSettings.copies,
        color:
          args.color === 'color' || args.color === 'bw'
            ? args.color
            : draftSettings.color,
        paperSize:
          args.paper_size === 'A4' || args.paper_size === 'Legal' || args.paper_size === 'Letter'
            ? args.paper_size
            : draftSettings.paperSize,
        duplex: typeof args.duplex === 'boolean' ? args.duplex : draftSettings.duplex,
        orientation:
          args.orientation === 'landscape' || args.orientation === 'portrait'
            ? args.orientation
            : draftSettings.orientation,
      };
      draftSettings = normalizeSettings(merged, maxPages);
      toolsExecuted.push({
        name,
        args,
        resultSummary: `${draftSettings.pages} · ${draftSettings.copies}x · ${draftSettings.color === 'color' ? 'Color' : 'B&W'} · ${draftSettings.paperSize}`,
        timestamp: nowIso,
      });
      return { status: 'updated', settings: draftSettings };
    }

    if (name === 'calculate_price') {
      const docId = String(args.document_id || req.documentId || '');
      const doc = docId ? getDocument(docId) : activeDoc;
      if (!doc) {
        toolsExecuted.push({
          name,
          args,
          resultSummary: 'Upload a PDF to calculate price',
          timestamp: nowIso,
        });
        return { error: 'No PDF uploaded yet.' };
      }
      const nextSettings = normalizeSettings(
        {
          pages: typeof args.pages === 'string' ? args.pages : draftSettings.pages,
          copies: typeof args.copies === 'number' ? args.copies : draftSettings.copies,
          color:
            args.color === 'color' || args.color === 'bw'
              ? args.color
              : draftSettings.color,
          paperSize:
            args.paper_size === 'A4' || args.paper_size === 'Legal' || args.paper_size === 'Letter'
              ? args.paper_size
              : draftSettings.paperSize,
          duplex: typeof args.duplex === 'boolean' ? args.duplex : draftSettings.duplex,
          orientation: draftSettings.orientation,
        },
        doc.pageCount
      );
      draftSettings = nextSettings;
      const pricing = calculatePrintPrice(doc.pageCount, nextSettings);
      toolsExecuted.push({
        name,
        args,
        resultSummary: `৳${pricing.totalBdt} (${pricing.totalImpressions} printed pages)`,
        timestamp: nowIso,
      });
      return { settings: nextSettings, pricing };
    }

    if (name === 'get_device_status') {
      const targetId = typeof args.device_id === 'string' ? args.device_id : '';
      if (targetId) {
        const device = getDeviceById(targetId);
        toolsExecuted.push({
          name,
          args,
          resultSummary: device ? `${device.deviceId} · ${device.online ? 'Online' : 'Offline'}` : 'Device not found',
          timestamp: nowIso,
        });
        return device ? { device } : { error: `Device ${targetId} not found.` };
      }
      const all = listDevices();
      toolsExecuted.push({
        name,
        args,
        resultSummary: `${all.length} device(s) paired`,
        timestamp: nowIso,
      });
      return { devices: all };
    }

    if (name === 'create_order') {
      const docId = String(args.document_id || req.documentId || '');
      const deviceId = String(args.device_id || activeDevice?.deviceId || '');
      if (!docId) {
        return { error: 'Please upload a PDF document before creating an order.' };
      }
      if (!deviceId) {
        return {
          error:
            'No Windows PrintDrop Agent device is paired yet. Please open Connect Device and pair your shop PC first.',
        };
      }
      const result = createOrder({
        deviceId,
        documentId: docId,
        settings: {
          pages: typeof args.pages === 'string' ? args.pages : draftSettings.pages,
          copies: typeof args.copies === 'number' ? args.copies : draftSettings.copies,
          color:
            args.color === 'color' || args.color === 'bw'
              ? args.color
              : draftSettings.color,
          paperSize:
            args.paper_size === 'A4' || args.paper_size === 'Legal' || args.paper_size === 'Letter'
              ? args.paper_size
              : draftSettings.paperSize,
          duplex: typeof args.duplex === 'boolean' ? args.duplex : draftSettings.duplex,
          orientation:
            args.orientation === 'landscape' || args.orientation === 'portrait'
              ? args.orientation
              : draftSettings.orientation,
        },
      });
      if ('error' in result) {
        toolsExecuted.push({
          name,
          args,
          resultSummary: result.error,
          timestamp: nowIso,
        });
        return { error: result.error };
      }
      createdOrder = result;
      referencedOrder = result;
      draftSettings = result.settings;
      toolsExecuted.push({
        name,
        args,
        resultSummary: `${result.orderId} created · ৳${result.pricing.totalBdt} awaiting payment`,
        timestamp: nowIso,
      });
      return {
        order_id: result.orderId,
        device_id: result.deviceId,
        status: result.status,
        payment_status: result.paymentStatus,
        total_bdt: result.pricing.totalBdt,
        settings: result.settings,
      };
    }

    if (name === 'check_payment' || name === 'check_print_status') {
      const orderId = String(args.order_id || req.lastOrderId || '');
      const order = orderId ? getOrder(orderId) : null;
      if (!order) {
        toolsExecuted.push({
          name,
          args,
          resultSummary: 'Order not found',
          timestamp: nowIso,
        });
        return { error: 'Order not found.' };
      }
      referencedOrder = order;
      toolsExecuted.push({
        name,
        args,
        resultSummary:
          name === 'check_payment'
            ? `${order.orderId} · Payment ${order.paymentStatus}`
            : `${order.orderId} · ${order.status}`,
        timestamp: nowIso,
      });
      return {
        order_id: order.orderId,
        device_id: order.deviceId,
        payment_status: order.paymentStatus,
        print_status: order.status,
        last_error: order.lastError,
        timeline: order.timeline.slice(-4),
      };
    }

    return { error: `Unknown tool: ${name}` };
  };

  // Multi-turn tool-calling loop (max 4 rounds)
  let currentInteraction = await ai.interactions.create({
    model: 'gemini-helium',
    input: promptInput,
    system_instruction: systemInstruction,
    tools: PRINTDROP_TOOLS,
    store: false,
  });

  const conversationSteps: Array<unknown> = [
    { type: 'user_input', content: [{ type: 'text', text: promptInput }] },
  ];

  for (let round = 0; round < 4; round++) {
    const steps = currentInteraction.steps ?? [];
    const functionCalls = steps.filter(
      (step): step is Extract<typeof step, { type: 'function_call' }> =>
        step.type === 'function_call'
    );

    if (functionCalls.length === 0) {
      break;
    }

    conversationSteps.push(...steps);
    const resultSteps = functionCalls.map((call) => {
      const output = executeTool(
        call.name,
        (call.arguments && typeof call.arguments === 'object'
          ? call.arguments
          : {}) as Record<string, unknown>
      );
      return {
        type: 'function_result' as const,
        call_id: call.id,
        name: call.name,
        result: JSON.stringify(output),
      };
    });
    conversationSteps.push(...resultSteps);

    currentInteraction = await ai.interactions.create({
      model: 'gemini-helium',
      input: conversationSteps as Parameters<typeof ai.interactions.create>[0]['input'],
      system_instruction: systemInstruction,
      tools: PRINTDROP_TOOLS,
      store: false,
    });
  }

  const reply =
    currentInteraction.output_text?.trim() ||
    'I updated your print details. Please review the order panel to confirm and continue.';

  return {
    reply,
    updatedSettings: draftSettings,
    toolsExecuted,
    createdOrder,
    referencedOrder,
    activeDocument: activeDoc,
  };
}
