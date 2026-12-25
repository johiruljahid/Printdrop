import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CreditCard,
  FileText,
  History,
  Loader2,
  Mic,
  MicOff,
  Minus,
  Paperclip,
  Play,
  Plus,
  Printer,
  Send,
  Sparkles,
  Upload,
  Volume2,
  VolumeX,
  Wrench,
  X,
} from 'lucide-react';
import type {
  ChatMessage,
  OrderStatus,
  PairedDevice,
  PriceBreakdown,
  PrintOrder,
  PrintSettings,
  UploadedDocument,
} from '../types/printdrop';

interface ChatRoomViewProps {
  messages: ChatMessage[];
  uploadedDoc: UploadedDocument | null;
  settings: PrintSettings;
  pricing: PriceBreakdown | null;
  devices: PairedDevice[];
  orders: PrintOrder[];
  selectedDeviceId: string;
  activeOrder: PrintOrder | null;
  isSending: boolean;
  isUploading: boolean;
  isListening: boolean;
  voiceLang: 'bn-BD' | 'en-US';
  autoSpeak: boolean;
  errorMessage: string | null;
  onDismissError: () => void;
  onSelectDevice: (deviceId: string) => void;
  onUploadPdf: (file: File) => void;
  onRemovePdf: () => void;
  onUpdateSettings: (next: Partial<PrintSettings>) => void;
  onSendMessage: (text: string, source?: 'text' | 'voice') => void;
  onToggleVoice: () => void;
  onToggleVoiceLang: () => void;
  onToggleAutoSpeak: () => void;
  onCreateOrderDirect: () => void;
  onPayOrderDemo: (orderId: string, method: 'bkash' | 'nagad' | 'card') => Promise<void>;
  onCancelOrder: (orderId: string) => Promise<void>;
  onSimulatePoll: (deviceId: string) => void;
  onOpenConnectDevice: () => void;
}

const QUICK_CHIPS = [
  { label: '1 Copy B&W', text: 'All pages 1 copy Black & White A4' },
  { label: '২ কপি সাদা-কালো', text: 'সব পৃষ্ঠা ২ কপি Black & White করো' },
  { label: 'Color A4', text: 'Print all pages 1 copy Color A4' },
  { label: 'Save 15% Duplex', text: 'ডাবল সাইডেড করে দাম কত হবে?' },
  { label: 'First 5 Pages', text: 'প্রথম ৫ পৃষ্ঠা ১ কপি Black & White করো' },
  { label: 'Printer Status', text: 'Check printer status' },
];

const STATUS_BADGE: Record<OrderStatus, { label: string; tone: string }> = {
  awaiting_payment: { label: 'Pay to Print', tone: 'text-amber-700' },
  authorized: { label: 'Queued for PC', tone: 'text-indigo-700' },
  sent_to_agent: { label: 'Sent to Agent', tone: 'text-cyan-700' },
  downloading: { label: 'Downloading PDF', tone: 'text-cyan-700' },
  printing: { label: 'Printing now', tone: 'text-amber-700' },
  completed: { label: 'Printed', tone: 'text-emerald-700' },
  paper_jam: { label: 'Paper jam', tone: 'text-rose-700' },
  out_of_paper: { label: 'Out of paper', tone: 'text-rose-700' },
  offline: { label: 'Printer offline', tone: 'text-rose-700' },
  error: { label: 'Error', tone: 'text-rose-700' },
  cancelled: { label: 'Cancelled', tone: 'text-slate-500' },
};

function getOrderStep(status: OrderStatus): number {
  if (status === 'awaiting_payment') return 1;
  if (status === 'authorized') return 2;
  if (status === 'sent_to_agent' || status === 'downloading' || status === 'printing') return 3;
  if (status === 'completed') return 4;
  return 1;
}

export function ChatRoomView({
  messages,
  uploadedDoc,
  settings,
  pricing,
  devices,
  orders,
  selectedDeviceId,
  activeOrder,
  isSending,
  isUploading,
  isListening,
  voiceLang,
  autoSpeak,
  errorMessage,
  onDismissError,
  onSelectDevice,
  onUploadPdf,
  onRemovePdf,
  onUpdateSettings,
  onSendMessage,
  onToggleVoice,
  onToggleVoiceLang,
  onToggleAutoSpeak,
  onCreateOrderDirect,
  onPayOrderDemo,
  onCancelOrder,
  onSimulatePoll,
  onOpenConnectDevice,
}: ChatRoomViewProps) {
  const [inputText, setInputText] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const [showDocControls, setShowDocControls] = useState(true);
  const [showOrdersDrawer, setShowOrdersDrawer] = useState(false);
  const [payingMethod, setPayingMethod] = useState<'bkash' | 'nagad' | 'card' | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, activeOrder?.status, isSending]);

  const activeDevice = devices.find((d) => d.deviceId === selectedDeviceId) ?? devices[0] ?? null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = inputText.trim();
    if (!trimmed || isSending) return;
    setInputText('');
    onSendMessage(trimmed, 'text');
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) onUploadPdf(file);
    e.target.value = '';
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) onUploadPdf(file);
  };

  const triggerPay = async (orderId: string, method: 'bkash' | 'nagad' | 'card') => {
    setPayingMethod(method);
    try {
      await onPayOrderDemo(orderId, method);
    } finally {
      setPayingMethod(null);
    }
  };

  const orderStep = activeOrder ? getOrderStep(activeOrder.status) : 0;

  return (
    <div
      className="relative z-10 mx-auto flex h-[calc(100vh-3.75rem)] w-full max-w-4xl flex-col px-2.5 pt-2.5 pb-2.5 sm:px-5 sm:pt-4 sm:pb-4"
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragging(true);
      }}
      onDragLeave={() => setIsDragging(false)}
      onDrop={handleDrop}
    >
      {/* Hidden shared file input */}
      <input
        ref={fileInputRef}
        type="file"
        accept="application/pdf,.pdf"
        onChange={handleFileChange}
        className="hidden"
      />

      {/* Main translucent 3D Chatroom shell */}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-indigo-200/70 bg-white/92 shadow-xl shadow-indigo-950/10 sm:rounded-3xl">
        {/* Drop overlay */}
        {isDragging && (
          <div className="absolute inset-0 z-30 flex flex-col items-center justify-center bg-indigo-600/92 p-6 text-center text-white">
            <Upload className="mb-3 h-10 w-10" />
            <p className="font-display text-lg font-bold">Drop your PDF here</p>
            <p className="mt-1 text-sm text-indigo-100">We will analyze pages and calculate price instantly</p>
          </div>
        )}

        {/* Chatroom top header bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-indigo-100 bg-gradient-to-r from-indigo-600 via-violet-600 to-cyan-600 px-4 py-3 text-white sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/20">
              <Sparkles className="h-4.5 w-4.5 text-white" />
            </div>
            <div className="min-w-0">
              <div className="font-display text-sm font-bold leading-tight truncate">
                PrintDrop 3D Chatroom
              </div>
              <div className="flex items-center gap-1.5 text-[11px] text-indigo-100">
                <span className="truncate">
                  {activeDevice
                    ? `${activeDevice.shopName} (${activeDevice.deviceId}) · ${
                        activeDevice.online ? 'Online' : 'Offline'
                      }`
                    : 'No printer connected yet'}
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            {devices.length > 0 && (
              <select
                aria-label="Select printer"
                value={selectedDeviceId}
                onChange={(e) => onSelectDevice(e.target.value)}
                className="max-w-[140px] truncate rounded-lg border border-white/25 bg-white/15 px-2.5 py-1.5 text-[11px] font-medium text-white focus:bg-white/25 focus:outline-none sm:max-w-[170px]"
              >
                {devices.map((d) => (
                  <option key={d.deviceId} value={d.deviceId} className="text-slate-900">
                    {d.deviceId} · {d.online ? 'Online' : 'Offline'}
                  </option>
                ))}
              </select>
            )}

            <button
              type="button"
              onClick={() => setShowOrdersDrawer((prev) => !prev)}
              className="inline-flex min-h-[34px] items-center gap-1.5 whitespace-nowrap rounded-lg border border-white/25 bg-white/15 px-2.5 text-[11px] font-semibold text-white transition-colors hover:bg-white/25"
            >
              <History className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Orders</span>
              {orders.length > 0 && (
                <span className="font-mono tabular-nums">({orders.length})</span>
              )}
            </button>
          </div>
        </div>

        {/* Optional compact slide-down Orders drawer */}
        {showOrdersDrawer && (
          <div className="max-h-56 overflow-y-auto border-b border-indigo-100 bg-indigo-50/80 px-4 py-3 studio-scroll">
            <div className="mb-2 flex items-center justify-between">
              <span className="font-display text-xs font-bold text-slate-900">Recent Print Orders</span>
              <button
                type="button"
                onClick={() => setShowOrdersDrawer(false)}
                className="rounded-md p-1 text-slate-500 hover:bg-white hover:text-slate-900"
                aria-label="Close orders"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            {orders.length === 0 ? (
              <p className="text-xs text-slate-600">No orders yet. Attach a PDF below to get started.</p>
            ) : (
              <div className="space-y-2">
                {orders.slice(0, 6).map((ord) => (
                  <div
                    key={ord.orderId}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-indigo-100 bg-white px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono font-semibold text-slate-900">{ord.orderId}</span>
                        <span aria-hidden="true" className="text-slate-300">·</span>
                        <span className="truncate font-medium text-slate-700">{ord.documentName}</span>
                      </div>
                      <div className="text-[11px] text-slate-500 tabular-nums">
                        {ord.settings.pages} · {ord.settings.copies}x ·{' '}
                        {ord.settings.color === 'color' ? 'Color' : 'B&W'} · ৳{ord.pricing.totalBdt}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className={`font-semibold ${STATUS_BADGE[ord.status].tone}`}>
                        {STATUS_BADGE[ord.status].label}
                      </span>
                      {['awaiting_payment', 'authorized'].includes(ord.status) && (
                        <button
                          type="button"
                          onClick={() => void onCancelOrder(ord.orderId)}
                          className="text-[11px] font-medium text-rose-600 hover:underline"
                        >
                          Cancel
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Error strip */}
        {errorMessage && (
          <div className="flex items-center justify-between gap-2 border-b border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-800">
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{errorMessage}</span>
            </div>
            <button
              type="button"
              onClick={onDismissError}
              className="shrink-0 font-semibold underline hover:no-underline"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Scrollable chat feed */}
        <div className="studio-scroll flex-1 space-y-4 overflow-y-auto px-3.5 py-4 sm:px-5">
          {/* Friendly welcome banner when no PDF attached yet */}
          {!uploadedDoc && (
            <div className="flex flex-col items-center justify-between gap-3 rounded-2xl border border-indigo-200/80 bg-gradient-to-br from-indigo-50 via-white to-cyan-50 p-4 text-center sm:flex-row sm:text-left">
              <div className="flex items-center gap-3">
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-600 to-cyan-500 text-white shadow-sm">
                  <FileText className="h-5 w-5" />
                </div>
                <div>
                  <div className="font-display text-sm font-bold text-slate-900">
                    Attach your PDF &amp; Print in Seconds
                  </div>
                  <p className="text-xs text-slate-600">
                    Upload below or drag &amp; drop here. Speak or type in বাংলা or English.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={isUploading}
                className="inline-flex min-h-[40px] shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-gradient-to-r from-indigo-600 to-cyan-600 px-4 py-2 text-xs font-semibold text-white shadow-sm transition-opacity hover:opacity-95 disabled:opacity-60"
              >
                {isUploading ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Upload className="h-4 w-4" />
                )}
                <span>Attach PDF</span>
              </button>
            </div>
          )}

          {/* Messages */}
          {messages.map((msg) => (
            <div
              key={msg.id}
              className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
            >
              <div className="mb-1 flex items-center gap-1.5 px-1 text-[11px] text-slate-500">
                <span>
                  {msg.role === 'user'
                    ? msg.source === 'voice'
                      ? 'You (Voice)'
                      : 'You'
                    : 'PrintDrop AI'}
                </span>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">
                  {new Date(msg.timestamp).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
              </div>

              <div
                className={`max-w-[90%] rounded-2xl px-4 py-3 text-sm leading-relaxed shadow-xs sm:max-w-[82%] ${
                  msg.role === 'user'
                    ? 'bg-gradient-to-br from-indigo-600 to-violet-600 text-white'
                    : 'border border-slate-200/80 bg-white text-slate-900'
                }`}
              >
                <p className="whitespace-pre-wrap">{msg.text}</p>
              </div>

              {msg.tools && msg.tools.length > 0 && (
                <div className="mt-1.5 space-y-0.5 px-1">
                  {msg.tools.map((t, idx) => (
                    <div
                      key={`${msg.id}-t-${idx}`}
                      className="flex items-center gap-1.5 text-[11px] text-slate-500"
                    >
                      <Wrench className="h-3 w-3 shrink-0 text-indigo-500" />
                      <span className="font-mono font-medium text-indigo-700">{t.name}</span>
                      <span aria-hidden="true">·</span>
                      <span className="truncate">{t.resultSummary}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}

          {isSending && (
            <div className="flex items-center gap-2 px-1 text-xs font-medium text-indigo-600">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span>AI Assistant is thinking...</span>
            </div>
          )}

          {/* Embedded Active Order Checkout & Live Progress */}
          {activeOrder && (
            <div className="rounded-2xl border border-indigo-200 bg-gradient-to-br from-white via-indigo-50/40 to-cyan-50/40 p-4 shadow-sm">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span className="font-mono text-sm font-bold text-slate-900">
                      {activeOrder.orderId}
                    </span>
                    <span aria-hidden="true" className="text-slate-300">·</span>
                    <span className={`text-xs font-semibold ${STATUS_BADGE[activeOrder.status].tone}`}>
                      {STATUS_BADGE[activeOrder.status].label}
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs text-slate-600">
                    {activeOrder.documentName} · Pages {activeOrder.settings.pages} ·{' '}
                    {activeOrder.settings.copies}x ·{' '}
                    {activeOrder.settings.color === 'color' ? 'Color' : 'B&W'} ·{' '}
                    {activeOrder.settings.paperSize}
                    {activeOrder.settings.duplex ? ' · Double-sided' : ''}
                  </p>
                </div>
                <div className="font-mono text-lg font-bold text-indigo-700 tabular-nums">
                  ৳{activeOrder.pricing.totalBdt}
                </div>
              </div>

              {/* Visual 4-step progress strip */}
              <div className="mt-3 grid grid-cols-4 gap-1.5 text-[10px] font-medium">
                {['Ordered', 'Paid', 'Printing', 'Done'].map((stepLabel, idx) => {
                  const done = orderStep >= idx + 1;
                  return (
                    <div key={stepLabel} className="space-y-1">
                      <div
                        className={`h-1.5 rounded-full transition-colors ${
                          done ? 'bg-gradient-to-r from-indigo-600 to-emerald-500' : 'bg-slate-200'
                        }`}
                      />
                      <div className={done ? 'text-slate-900' : 'text-slate-400'}>{stepLabel}</div>
                    </div>
                  );
                })}
              </div>

              {activeOrder.status === 'awaiting_payment' && (
                <div className="mt-3 border-t border-indigo-100 pt-3">
                  <p className="mb-2 text-[11px] text-slate-600">
                    Complete demo payment to lock settings and send directly to {activeOrder.deviceId}:
                  </p>
                  <div className="grid grid-cols-3 gap-2">
                    <button
                      type="button"
                      onClick={() => void triggerPay(activeOrder.orderId, 'bkash')}
                      disabled={payingMethod !== null}
                      className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl bg-[#e2136e] px-2 text-xs font-bold text-white shadow-xs transition-opacity hover:opacity-90 disabled:opacity-50"
                    >
                      <CreditCard className="h-3.5 w-3.5" />
                      <span>{payingMethod === 'bkash' ? '...' : 'bKash'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void triggerPay(activeOrder.orderId, 'nagad')}
                      disabled={payingMethod !== null}
                      className="inline-flex min-h-[42px] items-center justify-center rounded-xl bg-[#ea580c] px-2 text-xs font-bold text-white shadow-xs transition-opacity hover:opacity-90 disabled:opacity-50"
                    >
                      {payingMethod === 'nagad' ? '...' : 'Nagad'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void triggerPay(activeOrder.orderId, 'card')}
                      disabled={payingMethod !== null}
                      className="inline-flex min-h-[42px] items-center justify-center rounded-xl bg-slate-900 px-2 text-xs font-bold text-white shadow-xs transition-opacity hover:bg-slate-800 disabled:opacity-50"
                    >
                      {payingMethod === 'card' ? '...' : 'Card'}
                    </button>
                  </div>
                </div>
              )}

              {activeOrder.status === 'authorized' && (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-indigo-100 pt-3 text-xs">
                  <div className="flex items-center gap-1.5 font-medium text-indigo-700">
                    <Printer className="h-4 w-4" />
                    <span>Ready for {activeOrder.deviceId} to pick up</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <a
                      href={`/api/documents/${encodeURIComponent(activeOrder.documentId)}/download`}
                      download={activeOrder.documentName}
                      className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      <span>Download PDF</span>
                    </a>
                    <button
                      type="button"
                      onClick={() => onSimulatePoll(activeOrder.deviceId)}
                      className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-indigo-600 px-3 text-[11px] font-semibold text-white hover:bg-indigo-700"
                    >
                      <Play className="h-3 w-3" />
                      <span>Test Print Poll</span>
                    </button>
                  </div>
                </div>
              )}

              {activeOrder.status === 'completed' && (
                <div className="mt-3 flex items-center gap-1.5 border-t border-emerald-100 pt-3 text-xs font-semibold text-emerald-700">
                  <CheckCircle2 className="h-4 w-4" />
                  <span>Print completed on {activeOrder.deviceId}! Collect your document.</span>
                </div>
              )}

              {activeOrder.lastError && (
                <div className="mt-3 flex items-center gap-1.5 border-t border-rose-200 pt-3 text-xs font-medium text-rose-700">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>{activeOrder.lastError}</span>
                </div>
              )}
            </div>
          )}

          <div ref={scrollEndRef} />
        </div>

        {/* Attached Document Interactive Quick-Controls Strip (right above bottom composer!) */}
        {uploadedDoc && (
          <div className="border-t border-indigo-100 bg-gradient-to-r from-indigo-50/90 via-white to-cyan-50/90 px-3.5 py-2.5 sm:px-5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2.5">
                {/* Visual Mini Page Preview */}
                <div
                  className={`flex h-9 w-7 shrink-0 flex-col justify-between rounded border p-1 shadow-2xs ${
                    settings.color === 'color'
                      ? 'border-indigo-300 bg-gradient-to-b from-indigo-100 to-cyan-50'
                      : 'border-slate-300 bg-white'
                  }`}
                >
                  <div
                    className={`h-1 w-full rounded-xs ${
                      settings.color === 'color' ? 'bg-indigo-500' : 'bg-slate-600'
                    }`}
                  />
                  <div className="space-y-0.5">
                    <div className="h-0.5 w-full bg-slate-300" />
                    <div className="h-0.5 w-3/4 bg-slate-300" />
                  </div>
                </div>

                <div className="min-w-0">
                  <div className="truncate text-xs font-semibold text-slate-900">
                    {uploadedDoc.originalName}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-1.5 text-[11px] text-slate-600 tabular-nums">
                    <span>{uploadedDoc.pageCount} pages</span>
                    <span aria-hidden="true">·</span>
                    <span>{Math.max(1, Math.round(uploadedDoc.sizeBytes / 1024))} KB</span>
                    {pricing && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono font-bold text-indigo-700">
                          ৳{pricing.totalBdt}
                        </span>
                      </>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={() => setShowDocControls((prev) => !prev)}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-600 hover:bg-indigo-100/70"
                  aria-label="Toggle print options"
                >
                  {showDocControls ? (
                    <ChevronDown className="h-4 w-4" />
                  ) : (
                    <ChevronUp className="h-4 w-4" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={onRemovePdf}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-rose-50 hover:text-rose-600"
                  aria-label="Remove attached PDF"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {showDocControls && (
              <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-indigo-100/80 pt-2.5">
                {/* Copies Stepper */}
                <div className="inline-flex items-center rounded-lg border border-slate-200 bg-white">
                  <button
                    type="button"
                    onClick={() => onUpdateSettings({ copies: Math.max(1, settings.copies - 1) })}
                    className="inline-flex h-8 w-8 items-center justify-center text-slate-700 hover:bg-slate-100 rounded-l-lg"
                    aria-label="Decrease copies"
                  >
                    <Minus className="h-3.5 w-3.5" />
                  </button>
                  <span className="min-w-[3.2rem] text-center font-mono text-xs font-semibold text-slate-900 tabular-nums">
                    {settings.copies}x
                  </span>
                  <button
                    type="button"
                    onClick={() => onUpdateSettings({ copies: Math.min(50, settings.copies + 1) })}
                    className="inline-flex h-8 w-8 items-center justify-center text-slate-700 hover:bg-slate-100 rounded-r-lg"
                    aria-label="Increase copies"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                </div>

                {/* Color vs B&W segmented toggle */}
                <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-[11px] font-semibold">
                  <button
                    type="button"
                    onClick={() => onUpdateSettings({ color: 'bw' })}
                    className={`rounded-md px-2.5 py-1 transition-colors ${
                      settings.color === 'bw'
                        ? 'bg-slate-900 text-white'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    B&amp;W
                  </button>
                  <button
                    type="button"
                    onClick={() => onUpdateSettings({ color: 'color' })}
                    className={`rounded-md px-2.5 py-1 transition-colors ${
                      settings.color === 'color'
                        ? 'bg-gradient-to-r from-indigo-600 to-cyan-600 text-white'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Color
                  </button>
                </div>

                {/* Double-sided toggle */}
                <button
                  type="button"
                  onClick={() => onUpdateSettings({ duplex: !settings.duplex })}
                  className={`inline-flex h-8 items-center rounded-lg border px-2.5 text-[11px] font-semibold transition-colors ${
                    settings.duplex
                      ? 'border-emerald-300 bg-emerald-50 text-emerald-700'
                      : 'border-slate-200 bg-white text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {settings.duplex ? '2-Side (-15%)' : '1-Side'}
                </button>

                {/* Page range inline */}
                <input
                  type="text"
                  value={settings.pages}
                  onChange={(e) => onUpdateSettings({ pages: e.target.value })}
                  aria-label="Page range"
                  placeholder="1-5"
                  className="h-8 w-20 rounded-lg border border-slate-200 bg-white px-2 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
                />

                {/* Direct Confirm & Print button */}
                <button
                  type="button"
                  onClick={activeDevice ? onCreateOrderDirect : onOpenConnectDevice}
                  className="ml-auto inline-flex h-8 items-center justify-center whitespace-nowrap rounded-lg bg-gradient-to-r from-emerald-600 to-teal-600 px-3.5 text-xs font-bold text-white shadow-xs transition-opacity hover:opacity-95"
                >
                  {activeDevice ? 'Confirm & Print' : 'Connect PC First'}
                </button>
              </div>
            )}
          </div>
        )}

        {/* Quick one-tap suggestion chips */}
        <div className="border-t border-slate-100 bg-white/95 px-3.5 pt-2 pb-1 sm:px-5">
          <div className="flex gap-1.5 overflow-x-auto pb-1">
            {QUICK_CHIPS.map((chip) => (
              <button
                key={chip.label}
                type="button"
                onClick={() => onSendMessage(chip.text, 'text')}
                disabled={isSending}
                className="shrink-0 whitespace-nowrap rounded-lg border border-indigo-100 bg-indigo-50/70 px-2.5 py-1 text-[11px] font-medium text-indigo-800 transition-colors hover:border-indigo-300 hover:bg-indigo-100 disabled:opacity-50"
              >
                {chip.label}
              </button>
            ))}
          </div>
        </div>

        {/* Bottom Composer WITH Document Attach + Voice + Send! */}
        <form
          onSubmit={handleSubmit}
          className="border-t border-slate-100 bg-white px-3 py-2.5 sm:px-5 sm:py-3"
        >
          <div className="mb-2 flex items-center justify-between text-[11px] text-slate-500">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onToggleVoiceLang}
                className="font-semibold text-indigo-700 hover:underline"
              >
                {voiceLang === 'bn-BD' ? 'বাংলা (BN)' : 'English (EN)'}
              </button>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                onClick={onToggleAutoSpeak}
                className="inline-flex items-center gap-1 font-medium text-slate-600 hover:text-indigo-700"
              >
                {autoSpeak ? (
                  <Volume2 className="h-3.5 w-3.5 text-emerald-600" />
                ) : (
                  <VolumeX className="h-3.5 w-3.5" />
                )}
                <span>{autoSpeak ? 'AI Voice On' : 'AI Voice Off'}</span>
              </button>
            </div>
            {isListening ? (
              <span className="font-semibold text-cyan-600">Listening now...</span>
            ) : (
              <span className="hidden sm:inline">Tap paperclip to attach PDF</span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {/* Document Attach Button RIGHT in the bottom bar */}
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={isUploading}
              className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-indigo-200 bg-indigo-50 text-indigo-700 transition-colors hover:bg-indigo-100 disabled:opacity-50"
              aria-label="Attach PDF document"
              title="Attach PDF document"
            >
              {isUploading ? (
                <Loader2 className="h-5 w-5 animate-spin" />
              ) : (
                <Paperclip className="h-5 w-5" />
              )}
            </button>

            {/* Voice Mic Button */}
            <button
              type="button"
              onClick={onToggleVoice}
              className={`inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border transition-colors ${
                isListening
                  ? 'border-cyan-500 bg-cyan-600 text-white'
                  : 'border-cyan-200 bg-cyan-50 text-cyan-700 hover:bg-cyan-100'
              }`}
              aria-label={isListening ? 'Stop voice input' : 'Start voice input'}
              title="Speak in Bangla or English"
            >
              {isListening ? <MicOff className="h-5 w-5" /> : <Mic className="h-5 w-5" />}
            </button>

            {/* Text Input */}
            <input
              type="text"
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              placeholder={
                voiceLang === 'bn-BD'
                  ? 'লিখুন বা বলুন: "প্রথম ৫ পৃষ্ঠা ২ কপি প্রিন্ট করো"'
                  : 'Type or speak: "Print first 5 pages, 2 copies"'
              }
              className="h-11 min-w-0 flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:bg-white focus:outline-none"
            />

            {/* Send Button */}
            <button
              type="submit"
              disabled={!inputText.trim() || isSending}
              className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-600 to-violet-600 text-white shadow-sm transition-opacity hover:opacity-95 disabled:opacity-45"
              aria-label="Send message"
            >
              <Send className="h-4.5 w-4.5" />
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
