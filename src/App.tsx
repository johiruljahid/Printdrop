import { useCallback, useEffect, useRef, useState } from 'react';
import { Cloud, LogIn, LogOut, MessageSquare, Radio } from 'lucide-react';
import { Chatroom3DScene } from './components/Chatroom3DScene';
import { ChatRoomView } from './components/ChatRoomView';
import { ConnectDeviceView } from './components/ConnectDeviceView';
import { useFirebase } from './components/FirebaseProvider';
import {
  deleteDeviceFromCloud,
  loadUserCloudSnapshot,
  syncDeviceToCloud,
  syncDocumentMetaToCloud,
  syncOrderToCloud,
  syncPairingCodeToCloud,
} from './lib/firestoreSync';
import {
  calculatePriceApi,
  cancelOrderApi,
  createOrderApi,
  createTestAgentApi,
  deleteDeviceApi,
  fetchBootstrap,
  fetchDevicesApi,
  fetchOrdersApi,
  generatePairingCodeApi,
  payOrderDemoApi,
  sendAiChatMessage,
  simulateHeartbeatApi,
  simulatePollApi,
  uploadPdfDocument,
} from './lib/api';
import { speakText, startVoiceRecognition, stopSpeaking } from './lib/speech';
import type {
  AiCoreState,
  ChatMessage,
  PairedDevice,
  PairingCode,
  PriceBreakdown,
  PrintOrder,
  PrintSettings,
  UploadedDocument,
} from './types/printdrop';

type MainTab = 'chat' | 'devices';

const INITIAL_SETTINGS: PrintSettings = {
  pages: 'all',
  copies: 1,
  color: 'bw',
  paperSize: 'A4',
  duplex: false,
  orientation: 'portrait',
};

const INITIAL_MESSAGE: ChatMessage = {
  id: 'welcome-1',
  role: 'assistant',
  text: 'হ্যালো! PrintDrop 3D Chatroom-এ স্বাগতম। নিচের Paperclip বাটনে চাপ দিয়ে আপনার PDF Attach করুন এবং লিখে বা বলে জানান কীভাবে প্রিন্ট করতে চান।\n\nWelcome! Tap the paperclip icon below to attach your PDF and tell me in Bangla or English how you want it printed.',
  timestamp: new Date().toISOString(),
};

export default function App() {
  const { user, authReady, isCloudReady, isSigningIn, authError, signInWithGoogle, signOutUser } =
    useFirebase();
  const [tab, setTab] = useState<MainTab>('chat');

  const [devices, setDevices] = useState<PairedDevice[]>([]);
  const [activePairingCodes, setActivePairingCodes] = useState<PairingCode[]>([]);
  const [orders, setOrders] = useState<PrintOrder[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [serverOrigin, setServerOrigin] = useState<string>(
    typeof window !== 'undefined' ? window.location.origin : ''
  );

  const [uploadedDoc, setUploadedDoc] = useState<UploadedDocument | null>(null);
  const [settings, setSettings] = useState<PrintSettings>(INITIAL_SETTINGS);
  const [pricing, setPricing] = useState<PriceBreakdown | null>(null);
  const [activeOrderId, setActiveOrderId] = useState<string | null>(null);

  const [messages, setMessages] = useState<ChatMessage[]>([INITIAL_MESSAGE]);
  const [isSending, setIsSending] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [aiState, setAiState] = useState<AiCoreState>('idle');
  const [voiceLang, setVoiceLang] = useState<'bn-BD' | 'en-US'>('bn-BD');
  const [isListening, setIsListening] = useState(false);
  const [autoSpeak, setAutoSpeak] = useState(false);

  const stopListeningRef = useRef<(() => void) | null>(null);

  // Initial bootstrap + QR ?device= auto-selection
  useEffect(() => {
    let mounted = true;
    const params = new URLSearchParams(window.location.search);
    const qrDevice = params.get('device')?.trim().toUpperCase();

    fetchBootstrap()
      .then((data) => {
        if (!mounted) return;
        setDevices(data.devices);
        setActivePairingCodes(data.activePairingCodes);
        setOrders(data.orders);
        if (data.serverOriginHint) {
          setServerOrigin(data.serverOriginHint.replace(/\/$/, ''));
        }
        if (qrDevice && data.devices.some((d) => d.deviceId.toUpperCase() === qrDevice)) {
          setSelectedDeviceId(qrDevice);
        } else if (data.devices.length > 0) {
          setSelectedDeviceId(data.devices[0].deviceId);
        }
      })
      .catch((err) => {
        if (!mounted) return;
        setErrorMessage(err instanceof Error ? err.message : 'Unable to reach PrintDrop backend.');
      });

    return () => {
      mounted = false;
    };
  }, []);

  // Restore saved devices, active pairing codes, and orders from Firebase Firestore when signed in
  useEffect(() => {
    if (!authReady || !isCloudReady || !user?.uid) return;
    let active = true;
    loadUserCloudSnapshot(user.uid)
      .then((cloud) => {
        if (!active) return;
        if (cloud.devices.length > 0) {
          setDevices((prev) => {
            const seen = new Set(prev.map((d) => d.deviceId.toUpperCase()));
            return [...prev, ...cloud.devices.filter((d) => !seen.has(d.deviceId.toUpperCase()))];
          });
          setSelectedDeviceId((prev) => prev || cloud.devices[0].deviceId);
        }
        if (cloud.pairingCodes.length > 0) {
          setActivePairingCodes((prev) => {
            const seen = new Set(prev.map((c) => c.code.toUpperCase()));
            return [
              ...prev,
              ...cloud.pairingCodes.filter((c) => !seen.has(c.code.toUpperCase())),
            ];
          });
        }
        if (cloud.orders.length > 0) {
          setOrders((prev) => {
            const seen = new Set(prev.map((o) => o.orderId.toUpperCase()));
            return [...prev, ...cloud.orders.filter((o) => !seen.has(o.orderId.toUpperCase()))];
          });
        }
      })
      .catch((err) => {
        if (active) {
          setErrorMessage(err instanceof Error ? err.message : 'Cloud sync load failed.');
        }
      });
    return () => {
      active = false;
    };
  }, [authReady, isCloudReady, user?.uid]);

  // Surface auth errors cleanly
  useEffect(() => {
    if (authError) {
      setErrorMessage(authError);
    }
  }, [authError]);

  // Poll backend every 3s for real Windows Agent status & live order updates (preserving cloud records if backend restarts)
  useEffect(() => {
    const timer = window.setInterval(() => {
      fetchDevicesApi()
        .then((res) => {
          setDevices((prev) => {
            if (res.devices.length === 0 && isCloudReady) return prev;
            const liveIds = new Set(res.devices.map((d) => d.deviceId.toUpperCase()));
            return [
              ...res.devices,
              ...(isCloudReady ? prev.filter((d) => !liveIds.has(d.deviceId.toUpperCase())) : []),
            ];
          });
          setActivePairingCodes((prev) => {
            if (res.activePairingCodes.length === 0 && isCloudReady) return prev;
            const liveCodes = new Set(res.activePairingCodes.map((c) => c.code.toUpperCase()));
            return [
              ...res.activePairingCodes,
              ...(isCloudReady ? prev.filter((c) => !liveCodes.has(c.code.toUpperCase())) : []),
            ];
          });
        })
        .catch(() => {});

      fetchOrdersApi()
        .then((res) => {
          setOrders((prev) => {
            if (res.orders.length === 0 && isCloudReady) return prev;
            const liveOrderIds = new Set(res.orders.map((o) => o.orderId.toUpperCase()));
            return [
              ...res.orders,
              ...(isCloudReady ? prev.filter((o) => !liveOrderIds.has(o.orderId.toUpperCase())) : []),
            ];
          });
        })
        .catch(() => {});
    }, 3000);
    return () => window.clearInterval(timer);
  }, [isCloudReady]);

  // Live server price recalculation
  useEffect(() => {
    if (!uploadedDoc) {
      setPricing(null);
      return;
    }
    let active = true;
    calculatePriceApi({ documentId: uploadedDoc.id, settings })
      .then((res) => {
        if (active) setPricing(res.pricing);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [uploadedDoc, settings]);

  const activeDevice = devices.find((d) => d.deviceId === selectedDeviceId) ?? devices[0] ?? null;
  const activeOrder =
    orders.find((o) => o.orderId === activeOrderId) ??
    orders.find((o) =>
      ['awaiting_payment', 'authorized', 'sent_to_agent', 'downloading', 'printing'].includes(o.status)
    ) ??
    orders[0] ??
    null;

  const isPrintingNow = Boolean(
    activeOrder && ['sent_to_agent', 'downloading', 'printing'].includes(activeOrder.status)
  );

  const handleUploadPdf = async (file: File) => {
    setErrorMessage(null);
    setIsUploading(true);
    try {
      const { document } = await uploadPdfDocument(file);
      setUploadedDoc(document);
      if (isCloudReady && user?.uid) {
        void syncDocumentMetaToCloud(user.uid, document).catch(() => {});
      }
      const nextSettings: PrintSettings = {
        ...settings,
        pages: `1-${document.pageCount}`,
        orientation: document.orientation,
      };
      setSettings(nextSettings);
      setMessages((prev) => [
        ...prev,
        {
          id: `doc-${Date.now()}`,
          role: 'assistant',
          text: `PDF attached: ${document.originalName} (${document.pageCount} pages, ${document.widthMm}×${document.heightMm}mm).\n\nআপনি নিচের বাটন থেকে Copies / Color / 2-Side পরিবর্তন করতে পারেন অথবা লিখে/বলে নির্দেশ দিন।`,
          timestamp: new Date().toISOString(),
          tools: [
            {
              name: 'analyze_pdf',
              args: { document_id: document.id },
              resultSummary: `${document.pageCount} pages · ${Math.max(1, Math.round(document.sizeBytes / 1024))} KB`,
              timestamp: new Date().toISOString(),
            },
          ],
        },
      ]);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'PDF upload failed.');
    } finally {
      setIsUploading(false);
    }
  };

  const handleSendMessage = useCallback(
    async (text: string, source: 'text' | 'voice' = 'text') => {
      const trimmed = text.trim();
      if (!trimmed || isSending) return;
      stopSpeaking();
      setErrorMessage(null);

      setMessages((prev) => [
        ...prev,
        {
          id: `u-${Date.now()}`,
          role: 'user',
          text: trimmed,
          timestamp: new Date().toISOString(),
          source,
        },
      ]);
      setIsSending(true);
      setAiState('thinking');

      try {
        const res = await sendAiChatMessage({
          message: trimmed,
          history: messages.slice(-8).map((m) => ({ role: m.role, text: m.text })),
          documentId: uploadedDoc?.id,
          deviceId: activeDevice?.deviceId,
          currentSettings: settings,
          lastOrderId: activeOrder?.orderId,
          languageHint: voiceLang === 'bn-BD' ? 'bn' : 'en',
        });

        setSettings(res.updatedSettings);

        if (res.createdOrder) {
          setActiveOrderId(res.createdOrder.orderId);
          setOrders((prev) => [
            res.createdOrder!,
            ...prev.filter((o) => o.orderId !== res.createdOrder!.orderId),
          ]);
          if (isCloudReady && user?.uid) {
            void syncOrderToCloud(user.uid, res.createdOrder).catch(() => {});
          }
        } else if (res.referencedOrder) {
          setOrders((prev) =>
            prev.map((o) =>
              o.orderId === res.referencedOrder!.orderId ? res.referencedOrder! : o
            )
          );
          if (isCloudReady && user?.uid) {
            void syncOrderToCloud(user.uid, res.referencedOrder).catch(() => {});
          }
        }

        setMessages((prev) => [
          ...prev,
          {
            id: `a-${Date.now()}`,
            role: 'assistant',
            text: res.reply,
            timestamp: new Date().toISOString(),
            tools: res.toolsExecuted,
            suggestedOrderId: res.createdOrder?.orderId,
          },
        ]);

        if (autoSpeak) {
          speakText(res.reply, voiceLang, {
            onStart: () => setAiState('speaking'),
            onEnd: () => setAiState('idle'),
          });
        } else {
          setAiState('idle');
        }
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : 'Unable to reach AI assistant.');
        setAiState('error');
        window.setTimeout(() => setAiState('idle'), 2200);
      } finally {
        setIsSending(false);
      }
    },
    [
      activeDevice?.deviceId,
      activeOrder?.orderId,
      autoSpeak,
      isCloudReady,
      isSending,
      messages,
      settings,
      uploadedDoc?.id,
      user?.uid,
      voiceLang,
    ]
  );

  const handleToggleVoice = () => {
    if (isListening) {
      stopListeningRef.current?.();
      stopListeningRef.current = null;
      setIsListening(false);
      setAiState('idle');
      return;
    }
    setErrorMessage(null);
    setIsListening(true);
    setAiState('listening');
    stopListeningRef.current = startVoiceRecognition({
      lang: voiceLang,
      onTranscript: (transcript) => {
        setIsListening(false);
        stopListeningRef.current = null;
        void handleSendMessage(transcript, 'voice');
      },
      onError: (msg) => setErrorMessage(msg),
      onEnd: () => {
        setIsListening(false);
        setAiState((prev) => (prev === 'listening' ? 'idle' : prev));
      },
    });
  };

  const handleCreateOrderDirect = async () => {
    if (!uploadedDoc) {
      setErrorMessage('Please attach a PDF document first.');
      return;
    }
    if (!activeDevice) {
      setTab('devices');
      setErrorMessage('Connect a Windows PrintDrop Agent first.');
      return;
    }
    setErrorMessage(null);
    try {
      const { order } = await createOrderApi({
        deviceId: activeDevice.deviceId,
        documentId: uploadedDoc.id,
        settings,
      });
      setActiveOrderId(order.orderId);
      setOrders((prev) => [order, ...prev]);
      if (isCloudReady && user?.uid) {
        void syncOrderToCloud(user.uid, order).catch(() => {});
      }
      setMessages((prev) => [
        ...prev,
        {
          id: `ord-${Date.now()}`,
          role: 'assistant',
          text: `Order ${order.orderId} ready! Total ৳${order.pricing.totalBdt}. Tap bKash, Nagad, or Card below to authorize printing on ${order.deviceId}.`,
          timestamp: new Date().toISOString(),
          suggestedOrderId: order.orderId,
        },
      ]);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Order creation failed.');
    }
  };

  const handlePayOrderDemo = async (orderId: string, method: 'bkash' | 'nagad' | 'card') => {
    setErrorMessage(null);
    try {
      const { order } = await payOrderDemoApi(orderId, method);
      setOrders((prev) => prev.map((o) => (o.orderId === order.orderId ? order : o)));
      setActiveOrderId(order.orderId);
      if (isCloudReady && user?.uid) {
        void syncOrderToCloud(user.uid, order).catch(() => {});
      }
      setMessages((prev) => [
        ...prev,
        {
          id: `pay-${Date.now()}`,
          role: 'assistant',
          text: `Payment verified (Demo) for ${order.orderId} via ${method.toUpperCase()}. Sent to ${order.deviceId} print queue!`,
          timestamp: new Date().toISOString(),
        },
      ]);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Payment verification failed.');
    }
  };

  const handleCancelOrder = async (orderId: string) => {
    try {
      const { order } = await cancelOrderApi(orderId);
      setOrders((prev) => prev.map((o) => (o.orderId === order.orderId ? order : o)));
      if (isCloudReady && user?.uid) {
        void syncOrderToCloud(user.uid, order).catch(() => {});
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Could not cancel order.');
    }
  };

  const handleGenerateCode = async (shopName: string, deviceIdHint?: string) => {
    const { pairingCode } = await generatePairingCodeApi({ shopName, deviceIdHint });
    setActivePairingCodes((prev) => [pairingCode, ...prev]);
    if (isCloudReady && user?.uid) {
      void syncPairingCodeToCloud(user.uid, pairingCode).catch(() => {});
    }
    return pairingCode;
  };

  const handleCreateTestAgent = async () => {
    const { device } = await createTestAgentApi();
    setDevices((prev) => [device, ...prev.filter((d) => d.deviceId !== device.deviceId)]);
    setSelectedDeviceId(device.deviceId);
    if (isCloudReady && user?.uid) {
      void syncDeviceToCloud(user.uid, device).catch(() => {});
    }
  };

  const handleDeleteDevice = async (deviceId: string) => {
    await deleteDeviceApi(deviceId).catch(() => {});
    setDevices((prev) => prev.filter((d) => d.deviceId !== deviceId));
    if (isCloudReady && user?.uid) {
      void deleteDeviceFromCloud(user.uid, deviceId).catch(() => {});
    }
    if (selectedDeviceId === deviceId) setSelectedDeviceId('');
  };

  const handleSimulateHeartbeat = async (deviceId: string) => {
    const { device } = await simulateHeartbeatApi(deviceId);
    setDevices((prev) => prev.map((d) => (d.deviceId === device.deviceId ? device : d)));
    if (isCloudReady && user?.uid) {
      void syncDeviceToCloud(user.uid, device).catch(() => {});
    }
  };

  const handleSimulatePoll = async (deviceId: string) => {
    const res = await simulatePollApi(deviceId);
    if (res.claimedCount === 0 && res.message) setErrorMessage(res.message);
    const updated = await fetchOrdersApi();
    setOrders(updated.orders);
    if (isCloudReady && user?.uid) {
      for (const order of updated.orders.slice(0, 10)) {
        void syncOrderToCloud(user.uid, order).catch(() => {});
      }
    }
  };

  return (
    <div className="relative min-h-screen overflow-x-hidden text-slate-900">
      {/* Live vibrant 3D Chatroom background scene */}
      <Chatroom3DScene
        aiState={aiState}
        hasDocument={Boolean(uploadedDoc)}
        isPrinting={isPrintingNow}
      />

      {/* Minimal, crisp 3-zone top bar */}
      <header className="sticky top-0 z-30 flex h-[60px] items-center justify-between gap-6 border-b border-indigo-200/70 bg-white/92 px-4 sm:px-6">
        <button
          type="button"
          onClick={() => setTab('chat')}
          className="font-display text-xl font-bold tracking-tight text-indigo-700 whitespace-nowrap shrink-0"
        >
          PrintDrop
        </button>

        <nav className="flex items-center gap-1 rounded-xl bg-indigo-50/90 p-1">
          <button
            type="button"
            onClick={() => setTab('chat')}
            className={`inline-flex min-h-[36px] items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg px-3.5 text-xs font-semibold transition-colors ${
              tab === 'chat'
                ? 'bg-gradient-to-r from-indigo-600 to-violet-600 text-white shadow-xs'
                : 'text-slate-700 hover:text-indigo-700'
            }`}
          >
            <MessageSquare className="h-3.5 w-3.5" />
            <span>3D Chatroom</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('devices')}
            className={`inline-flex min-h-[36px] items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg px-3.5 text-xs font-semibold transition-colors ${
              tab === 'devices'
                ? 'bg-gradient-to-r from-indigo-600 to-cyan-600 text-white shadow-xs'
                : 'text-slate-700 hover:text-indigo-700'
            }`}
          >
            <Radio className="h-3.5 w-3.5" />
            <span>Connect Device</span>
          </button>
        </nav>

        <div className="flex items-center gap-2 shrink-0">
          {user ? (
            <button
              type="button"
              onClick={() => void signOutUser()}
              title={`Synced as ${user.email || user.displayName || 'Google user'} — Click to sign out`}
              className="inline-flex min-h-[36px] items-center gap-1.5 whitespace-nowrap rounded-xl border border-emerald-200 bg-emerald-50 px-3 text-xs font-semibold text-emerald-800 transition-colors hover:bg-emerald-100"
            >
              <Cloud className="h-3.5 w-3.5" />
              <span className="hidden sm:inline max-w-[110px] truncate">
                {user.displayName?.split(' ')[0] || 'Synced'}
              </span>
              <LogOut className="h-3 w-3 opacity-70" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void signInWithGoogle()}
              disabled={isSigningIn}
              className="inline-flex min-h-[36px] items-center gap-1.5 whitespace-nowrap rounded-xl border border-indigo-200 bg-white px-3 text-xs font-semibold text-indigo-700 transition-colors hover:bg-indigo-50 disabled:opacity-60"
            >
              <LogIn className="h-3.5 w-3.5" />
              <span>{isSigningIn ? 'Signing in...' : 'Sign in'}</span>
            </button>
          )}
        </div>
      </header>

      {/* Main Content (ONLY 3D Chatroom and Connect Device!) */}
      <main className="relative z-10">
        {tab === 'chat' ? (
          <ChatRoomView
            messages={messages}
            uploadedDoc={uploadedDoc}
            settings={settings}
            pricing={pricing}
            devices={devices}
            orders={orders}
            selectedDeviceId={activeDevice?.deviceId || ''}
            activeOrder={activeOrder}
            isSending={isSending}
            isUploading={isUploading}
            isListening={isListening}
            voiceLang={voiceLang}
            autoSpeak={autoSpeak}
            errorMessage={errorMessage}
            onDismissError={() => setErrorMessage(null)}
            onSelectDevice={setSelectedDeviceId}
            onUploadPdf={(file) => void handleUploadPdf(file)}
            onRemovePdf={() => {
              setUploadedDoc(null);
              setPricing(null);
            }}
            onUpdateSettings={(partial) => setSettings((prev) => ({ ...prev, ...partial }))}
            onSendMessage={(text, source) => void handleSendMessage(text, source)}
            onToggleVoice={handleToggleVoice}
            onToggleVoiceLang={() =>
              setVoiceLang((prev) => (prev === 'bn-BD' ? 'en-US' : 'bn-BD'))
            }
            onToggleAutoSpeak={() => {
              setAutoSpeak((prev) => {
                if (prev) stopSpeaking();
                return !prev;
              });
            }}
            onCreateOrderDirect={() => void handleCreateOrderDirect()}
            onPayOrderDemo={handlePayOrderDemo}
            onCancelOrder={handleCancelOrder}
            onSimulatePoll={(id) => void handleSimulatePoll(id)}
            onOpenConnectDevice={() => setTab('devices')}
          />
        ) : (
          <ConnectDeviceView
            devices={devices}
            activePairingCodes={activePairingCodes}
            serverOrigin={serverOrigin}
            onGenerateCode={handleGenerateCode}
            onDeviceAdded={(device) => {
              setDevices((prev) => [device, ...prev.filter((d) => d.deviceId !== device.deviceId)]);
              setSelectedDeviceId(device.deviceId);
              if (isCloudReady && user?.uid) {
                void syncDeviceToCloud(user.uid, device).catch(() => {});
              }
            }}
            onDeleteDevice={handleDeleteDevice}
            onCreateTestAgent={handleCreateTestAgent}
            onSimulateHeartbeat={handleSimulateHeartbeat}
            onSimulatePoll={handleSimulatePoll}
            onSelectForPrinting={(id) => {
              setSelectedDeviceId(id);
              setTab('chat');
            }}
          />
        )}
      </main>
    </div>
  );
}
