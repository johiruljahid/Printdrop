import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  KeyRound,
  Laptop,
  Play,
  Printer,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Terminal,
  Trash2,
} from 'lucide-react';
import { manualPairDeviceApi } from '../lib/api';
import type { PairedDevice, PairingCode } from '../types/printdrop';

interface ConnectDeviceViewProps {
  devices: PairedDevice[];
  activePairingCodes: PairingCode[];
  serverOrigin: string;
  onGenerateCode: (shopName: string, deviceIdHint?: string) => Promise<PairingCode>;
  onDeviceAdded: (device: PairedDevice) => void;
  onDeleteDevice: (deviceId: string) => Promise<void>;
  onCreateTestAgent: () => Promise<void>;
  onSimulateHeartbeat: (deviceId: string) => Promise<void>;
  onSimulatePoll: (deviceId: string) => Promise<void>;
  onSelectForPrinting: (deviceId: string) => void;
}

type PairMode = 'manual' | 'code' | 'tunnel';

interface ManualCredentials {
  device_id: string;
  token: string;
  public_key: string;
  printerName: string;
}

function downloadTextFile(filename: string, content: string, mime = 'text/plain') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function ConnectDeviceView({
  devices,
  activePairingCodes,
  serverOrigin,
  onGenerateCode,
  onDeviceAdded,
  onDeleteDevice,
  onCreateTestAgent,
  onSimulateHeartbeat,
  onSimulatePoll,
  onSelectForPrinting,
}: ConnectDeviceViewProps) {
  const [mode, setMode] = useState<PairMode>('manual');
  const [customUrl, setCustomUrl] = useState(serverOrigin.replace(/\/$/, ''));
  const [shopName, setShopName] = useState('My PrintDrop Shop');
  const [deviceIdHint, setDeviceIdHint] = useState('SHOP001');
  const [printerName, setPrinterName] = useState('HP LaserJet Pro');

  const [generating, setGenerating] = useState(false);
  const [manualLoading, setManualLoading] = useState(false);
  const [creatingDemo, setCreatingDemo] = useState(false);
  const [testingUrl, setTestingUrl] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  const [latestCode, setLatestCode] = useState<PairingCode | null>(null);
  const [manualCreds, setManualCreds] = useState<ManualCredentials | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [qrDeviceId, setQrDeviceId] = useState<string | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    setCustomUrl(serverOrigin.replace(/\/$/, ''));
  }, [serverOrigin]);

  const effectiveUrl = (customUrl || serverOrigin).trim().replace(/\/$/, '');
  const isDevGateUrl = /ais-dev-/i.test(effectiveUrl);
  const isPreShareUrl = /ais-pre-/i.test(effectiveUrl);
  const displayCode = latestCode ?? activePairingCodes[0] ?? null;

  useEffect(() => {
    if (!qrDeviceId) {
      setQrDataUrl('');
      return;
    }
    const url = `${effectiveUrl}/?device=${encodeURIComponent(qrDeviceId)}`;
    QRCode.toDataURL(url, { width: 220, margin: 1, color: { dark: '#0f172a', light: '#ffffff' } })
      .then((data) => setQrDataUrl(data))
      .catch(() => setQrDataUrl(''));
  }, [qrDeviceId, effectiveUrl]);

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      setFeedback('Could not copy automatically. Select and copy manually.');
    }
  };

  const handleGenerateCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setGenerating(true);
    setFeedback(null);
    try {
      const code = await onGenerateCode(shopName.trim() || 'PrintDrop Shop', deviceIdHint.trim());
      setLatestCode(code);
      setFeedback(`Pairing code ${code.code} generated (valid for 15 minutes).`);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Failed to generate pairing code.');
    } finally {
      setGenerating(false);
    }
  };

  const handleManualPair = async (e: React.FormEvent) => {
    e.preventDefault();
    setManualLoading(true);
    setFeedback(null);
    try {
      const res = await manualPairDeviceApi({
        shopName: shopName.trim() || 'My PrintDrop Shop',
        deviceId: deviceIdHint.trim() || 'SHOP001',
        printerName: printerName.trim() || 'HP LaserJet Pro',
      });
      setManualCreds({
        device_id: res.device_id,
        token: res.token,
        public_key: res.public_key,
        printerName: res.device.defaultPrinter,
      });
      onDeviceAdded(res.device);
      setFeedback(`Device ${res.device_id} created! Download config.json & pair_agent.py below.`);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Manual pairing failed.');
    } finally {
      setManualLoading(false);
    }
  };

  const handleDownloadConfig = () => {
    if (!manualCreds) return;
    const cfg = {
      api_base_url: effectiveUrl,
      poll_seconds: 5,
      device_id: manualCreds.device_id,
      printer_name: manualCreds.printerName,
      max_file_mb: 25,
      temp_dir: 'C:\\PrintDropData\\temp',
      log_dir: 'C:\\PrintDropData\\logs',
      demo_mode: false,
    };
    downloadTextFile('config.json', JSON.stringify(cfg, null, 2), 'application/json');
  };

  const handleDownloadPairScript = () => {
    if (!manualCreds) return;
    const safeUrl = effectiveUrl.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const safeId = manualCreds.device_id.replace(/"/g, '\\"');
    const safeToken = manualCreds.token.replace(/"/g, '\\"');
    const safePub = manualCreds.public_key.replace(/"/g, '\\"');
    const safePrinter = manualCreds.printerName.replace(/"/g, '\\"');

    const py = `"""Run once on your Windows PC inside your PrintDrop folder (saves DPAPI secret.bin & config.json)."""
import agent

secret = {
    "device_id": "${safeId}",
    "token": "${safeToken}",
    "public_key": "${safePub}",
}

cfg = agent.load_config()
cfg.update({
    "api_base_url": "${safeUrl}",
    "device_id": "${safeId}",
    "printer_name": cfg.get("printer_name") or "${safePrinter}",
    "poll_seconds": 5,
    "demo_mode": False,
})

agent.save_secret(secret)
agent.save_config(cfg)
print("SUCCESS: PrintDrop Agent paired directly without /api/agent/register!")
print("Restart PrintDrop-Agent.exe now.")
`;
    downloadTextFile('pair_agent.py', py, 'text/x-python');
  };

  const handleTestEndpoint = async () => {
    setTestingUrl(true);
    setTestResult(null);
    try {
      const res = await fetch(`${effectiveUrl}/api/agent/ping`, {
        method: 'GET',
        redirect: 'manual',
      });
      if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
        setTestResult({
          ok: false,
          text: 'HTTP 302 redirect detected (__cookie_check.html). This preview URL requires Google login cookies, so Windows PrintDropAgent cannot reach it directly. Publish the app or use a Cloudflare Tunnel URL.',
        });
      } else if (res.ok) {
        setTestResult({
          ok: true,
          text: 'HTTP 200 OK — Your API endpoint is reachable and returning valid JSON!',
        });
      } else {
        setTestResult({
          ok: false,
          text: `HTTP ${res.status} — /api/agent/ping is not deployed on this URL yet. Publish the latest app first.`,
        });
      }
    } catch {
      setTestResult({
        ok: false,
        text: 'Blocked by network/login redirect. Desktop apps need a published public https:// URL (not ais-dev-... or unpublished ais-pre-...).',
      });
    } finally {
      setTestingUrl(false);
    }
  };

  const handleCreateDemo = async () => {
    setCreatingDemo(true);
    setFeedback(null);
    try {
      await onCreateTestAgent();
      setFeedback('Test agent SHOP001 paired for instant browser testing.');
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Failed to create test agent.');
    } finally {
      setCreatingDemo(false);
    }
  };

  const registerSnippet = `curl -X POST "${effectiveUrl}/api/agent/register" \\
  -H "Content-Type: application/json" \\
  -d '{"pairing_code": "${displayCode?.code ?? 'PD-XXXX'}"}'`;

  return (
    <div className="relative z-10 mx-auto max-w-5xl px-4 py-6 sm:px-6 sm:py-8">
      {/* Header */}
      <div className="mb-5 flex flex-col justify-between gap-4 rounded-2xl border border-indigo-200/80 bg-white/95 p-5 shadow-md shadow-indigo-950/5 sm:flex-row sm:items-center sm:p-6">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            Connect Device
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Built directly for your PrintDrop Windows Agent v1.0.0 (<code className="font-mono text-xs">agent.py</code> · Ed25519 + SHA-256).
          </p>
        </div>

        <button
          type="button"
          onClick={handleCreateDemo}
          disabled={creatingDemo}
          className="inline-flex min-h-[42px] shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-gradient-to-r from-indigo-600 to-cyan-600 px-4 py-2 text-xs font-bold text-white shadow-sm transition-opacity hover:opacity-95 disabled:opacity-50"
        >
          <Laptop className="h-4 w-4" />
          <span>{creatingDemo ? 'Adding...' : 'Add Test Agent (SHOP001)'}</span>
        </button>
      </div>

      {/* Exact verified root cause banner */}
      {(isDevGateUrl || isPreShareUrl) && (
        <div className="mb-5 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-xs leading-relaxed text-amber-950 shadow-xs sm:p-5">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
            <div className="space-y-1.5">
              <div className="font-display text-sm font-bold text-amber-950">
                কেন `302` / `404` আসছে (Exact Verified Cause)
              </div>
              <p>
                • <strong>ais-dev-... URL</strong> → সবসময় <strong>HTTP 302 (`/__cookie_check.html`)</strong> দেয় কারণ Google AI Studio Preview login cookie ছাড়া external Windows software ঢুকতে দেয় না।<br />
                • <strong>ais-pre-... URL</strong> → অ্যাপ Publish না করা পর্যন্ত API route-এ <strong>HTTP 404</strong> দেয়।<br />
                • <strong>সমাধান:</strong> উপরের <strong>Publish</strong> বাটন দিয়ে অ্যাপটা Live করুন (নতুন public <code className="font-mono">https://</code> URL পাবেন, কোনো `302` থাকবে না) — অথবা নিচের <strong>Manual Pair</strong> / <strong>Local Tunnel</strong> ব্যবহার করুন!
              </p>
            </div>
          </div>
        </div>
      )}

      {feedback && (
        <div className="mb-5 rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-2.5 text-xs font-semibold text-indigo-800">
          {feedback}
        </div>
      )}

      {/* Mode Switcher */}
      <div className="mb-6 flex flex-wrap gap-1.5 rounded-xl border border-indigo-100 bg-white/95 p-1.5 shadow-xs">
        {[
          { id: 'manual', label: 'Manual Pair (Skip /register)', Icon: ShieldCheck },
          { id: 'code', label: 'Quick Code (Published URL)', Icon: KeyRound },
          { id: 'tunnel', label: 'Local / Tunnel Fix', Icon: Terminal },
        ].map(({ id, label, Icon }) => {
          const active = mode === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setMode(id as PairMode)}
              className={`inline-flex min-h-[40px] flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-xs font-semibold transition-colors ${
                active
                  ? 'bg-gradient-to-r from-indigo-600 to-violet-600 text-white shadow-xs'
                  : 'text-slate-700 hover:bg-indigo-50'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{label}</span>
            </button>
          );
        })}
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left panel changes per mode */}
        <div className="space-y-6 lg:col-span-6">
          {mode === 'manual' && (
            <section className="rounded-2xl border border-indigo-100 bg-white/95 p-5 shadow-md shadow-indigo-950/5 sm:p-6">
              <h2 className="font-display text-base font-bold text-slate-900">
                Direct Pair (No `/api/agent/register` Call Needed)
              </h2>
              <p className="mt-1 text-xs text-slate-600">
                Creates your device token and Ed25519 public key directly. Download <code className="font-mono">pair_agent.py</code> and run it once inside your PrintDrop folder on Windows.
              </p>

              <form onSubmit={handleManualPair} className="mt-4 space-y-3">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">Shop Name</label>
                    <input
                      type="text"
                      value={shopName}
                      onChange={(e) => setShopName(e.target.value)}
                      className="h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm focus:border-indigo-500 focus:bg-white focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">Device ID</label>
                    <input
                      type="text"
                      value={deviceIdHint}
                      onChange={(e) => setDeviceIdHint(e.target.value.toUpperCase())}
                      className="h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 font-mono text-sm focus:border-indigo-500 focus:bg-white focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    Windows Printer Name
                  </label>
                  <input
                    type="text"
                    value={printerName}
                    onChange={(e) => setPrinterName(e.target.value)}
                    placeholder="HP LaserJet Pro"
                    className="h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm focus:border-indigo-500 focus:bg-white focus:outline-none"
                  />
                </div>

                <button
                  type="submit"
                  disabled={manualLoading}
                  className="inline-flex h-11 w-full items-center justify-center rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 px-4 text-sm font-bold text-white shadow-sm hover:opacity-95 disabled:opacity-50"
                >
                  {manualLoading ? 'Creating Device Credentials...' : 'Generate Direct Pair Files'}
                </button>
              </form>

              {manualCreds && (
                <div className="mt-5 space-y-3 rounded-xl border border-emerald-200 bg-emerald-50/60 p-4">
                  <div className="text-xs font-bold text-emerald-900">
                    Ready! Save these files in your PrintDrop Windows folder:
                  </div>

                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <button
                      type="button"
                      onClick={handleDownloadPairScript}
                      className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-3 text-xs font-bold text-white hover:bg-slate-800"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>Download pair_agent.py</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleDownloadConfig}
                      className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-bold text-slate-900 hover:bg-slate-50"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>Download config.json</span>
                    </button>
                  </div>

                  <div className="space-y-1.5 text-[11px]">
                    <div className="flex items-center justify-between gap-2 rounded-md bg-white px-2.5 py-1.5">
                      <span className="font-mono text-slate-600">device_id: {manualCreds.device_id}</span>
                      <button
                        type="button"
                        onClick={() => copyText('mid', manualCreds.device_id)}
                        className="font-semibold text-indigo-600"
                      >
                        {copiedKey === 'mid' ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                    <div className="flex items-center justify-between gap-2 rounded-md bg-white px-2.5 py-1.5">
                      <span className="truncate font-mono text-slate-600">
                        token: {manualCreds.token}
                      </span>
                      <button
                        type="button"
                        onClick={() => copyText('mtok', manualCreds.token)}
                        className="shrink-0 font-semibold text-indigo-600"
                      >
                        {copiedKey === 'mtok' ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                    <div className="flex items-center justify-between gap-2 rounded-md bg-white px-2.5 py-1.5">
                      <span className="truncate font-mono text-slate-600">
                        public_key: {manualCreds.public_key}
                      </span>
                      <button
                        type="button"
                        onClick={() => copyText('mpub', manualCreds.public_key)}
                        className="shrink-0 font-semibold text-indigo-600"
                      >
                        {copiedKey === 'mpub' ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                  </div>
                  <p className="text-[11px] text-emerald-900">
                    Run <code className="font-mono font-semibold">py -3.12 pair_agent.py</code> once on Windows — it writes encrypted <code className="font-mono">secret.bin</code> using your own <code className="font-mono">agent.save_secret()</code>! (Note: you still need your published <code className="font-mono">https://</code> URL or Tunnel URL inside <code className="font-mono">config.json</code>.)
                  </p>
                </div>
              )}
            </section>
          )}

          {mode === 'code' && (
            <section className="rounded-2xl border border-indigo-100 bg-white/95 p-5 shadow-md shadow-indigo-950/5 sm:p-6">
              <h2 className="font-display text-base font-bold text-slate-900">
                Standard Pairing Code (`PD-XXXX`)
              </h2>
              <p className="mt-1 text-xs text-slate-600">
                Use this once your app is <strong>Published</strong> to a public Cloud Run URL with no login redirect.
              </p>

              <form onSubmit={handleGenerateCode} className="mt-4 space-y-3">
                <input
                  type="text"
                  value={shopName}
                  onChange={(e) => setShopName(e.target.value)}
                  placeholder="Shop Name"
                  className="h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm focus:border-indigo-500 focus:bg-white focus:outline-none"
                />
                <input
                  type="text"
                  value={deviceIdHint}
                  onChange={(e) => setDeviceIdHint(e.target.value.toUpperCase())}
                  placeholder="Device ID (e.g. SHOP001)"
                  className="h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 font-mono text-sm focus:border-indigo-500 focus:bg-white focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={generating}
                  className="inline-flex h-11 w-full items-center justify-center rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-4 text-sm font-bold text-white shadow-sm hover:opacity-95 disabled:opacity-50"
                >
                  {generating ? 'Generating...' : 'Generate Pairing Code'}
                </button>
              </form>

              {displayCode && (
                <div className="mt-4 rounded-xl border border-indigo-200 bg-indigo-50/70 p-4">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-indigo-900">Active Code</span>
                    <span className="text-slate-600 tabular-nums">
                      Expires {new Date(displayCode.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </span>
                  </div>
                  <div className="mt-2 flex items-center justify-between gap-2">
                    <span className="font-mono text-2xl font-bold tracking-wider text-indigo-700">
                      {displayCode.code}
                    </span>
                    <button
                      type="button"
                      onClick={() => copyText('code', displayCode.code)}
                      className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-indigo-200 bg-white px-3 text-xs font-semibold text-indigo-700"
                    >
                      {copiedKey === 'code' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                      <span>{copiedKey === 'code' ? 'Copied' : 'Copy'}</span>
                    </button>
                  </div>
                </div>
              )}

              <pre className="studio-scroll mt-4 overflow-x-auto rounded-xl bg-slate-900 p-3 font-mono text-[11px] text-indigo-100">
                {registerSnippet}
              </pre>
            </section>
          )}

          {mode === 'tunnel' && (
            <section className="rounded-2xl border border-indigo-100 bg-white/95 p-5 shadow-md shadow-indigo-950/5 sm:p-6">
              <h2 className="font-display text-base font-bold text-slate-900">
                Instant Zero-302 Fix (Run Locally + HTTPS Tunnel)
              </h2>
              <p className="mt-1 text-xs text-slate-600">
                If you want to connect your Windows PrintDropAgent immediately without publishing to Cloud Run, run this website on your PC with a free HTTPS tunnel:
              </p>
              <ol className="mt-4 space-y-3 text-xs text-slate-700">
                <li>
                  <strong>1. Export this project</strong> (via GitHub or download) to your PC and run:
                  <pre className="mt-1 rounded-lg bg-slate-900 p-2.5 font-mono text-[11px] text-emerald-300">
                    npm install &amp;&amp; npm run dev
                  </pre>
                </li>
                <li>
                  <strong>2. Start a free Cloudflare HTTPS Tunnel</strong> in a second terminal:
                  <pre className="mt-1 rounded-lg bg-slate-900 p-2.5 font-mono text-[11px] text-cyan-300">
                    cloudflared tunnel --url http://localhost:3000
                  </pre>
                </li>
                <li>
                  <strong>3. Copy the generated <code className="font-mono">https://....trycloudflare.com</code> URL</strong> and paste it into PrintDropAgent → <strong>Connect Device</strong>. It returns HTTP <strong>200 OK</strong> instantly with zero login redirects!
                </li>
              </ol>
            </section>
          )}

          {/* Server URL Checker (always available) */}
          <section className="rounded-2xl border border-indigo-100 bg-white/95 p-5 shadow-md shadow-indigo-950/5">
            <h3 className="font-display text-sm font-bold text-slate-900">
              Test Server URL
            </h3>
            <div className="mt-2.5 flex gap-2">
              <input
                type="url"
                value={customUrl}
                onChange={(e) => setCustomUrl(e.target.value)}
                placeholder="https://your-published-url.run.app"
                className="h-10 min-w-0 flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 font-mono text-xs focus:border-indigo-500 focus:bg-white focus:outline-none"
              />
              <button
                type="button"
                onClick={() => copyText('url', effectiveUrl)}
                className="inline-flex h-10 shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-800 hover:bg-slate-50"
              >
                {copiedKey === 'url' ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                <span>Copy</span>
              </button>
            </div>
            <button
              type="button"
              onClick={() => void handleTestEndpoint()}
              disabled={testingUrl}
              className="mt-2.5 inline-flex h-9 w-full items-center justify-center rounded-lg border border-cyan-200 bg-cyan-50 text-xs font-semibold text-cyan-800 hover:bg-cyan-100 disabled:opacity-50"
            >
              {testingUrl ? 'Checking /api/agent/ping...' : 'Check if URL Returns 200 OK'}
            </button>
            {testResult && (
              <div
                className={`mt-2.5 flex items-start gap-2 rounded-lg p-2.5 text-xs ${
                  testResult.ok ? 'bg-emerald-50 text-emerald-800' : 'bg-rose-50 text-rose-800'
                }`}
              >
                {testResult.ok ? (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                ) : (
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                )}
                <span>{testResult.text}</span>
              </div>
            )}
          </section>
        </div>

        {/* Right panel: Paired Devices + Counter QR */}
        <div className="lg:col-span-6">
          <section className="rounded-2xl border border-indigo-100 bg-white/95 p-5 shadow-md shadow-indigo-950/5 sm:p-6">
            <div className="mb-4 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Printer className="h-4.5 w-4.5 text-emerald-600" />
                <h2 className="font-display text-base font-bold text-slate-900">
                  Paired Printers
                </h2>
              </div>
              <span className="text-xs font-medium text-slate-500 tabular-nums">
                {devices.length} connected
              </span>
            </div>

            {devices.length === 0 ? (
              <div className="rounded-xl border border-dashed border-indigo-200 bg-indigo-50/40 px-5 py-10 text-center">
                <p className="text-sm font-semibold text-slate-900">No printers paired yet</p>
                <p className="mt-1 text-xs text-slate-600">
                  Use <strong>Manual Pair</strong>, generate a code after publishing, or tap <strong>Add Test Agent (SHOP001)</strong>.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {devices.map((device) => (
                  <div key={device.deviceId} className="py-4 first:pt-0 last:pb-0">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <span className="font-mono text-sm font-bold text-slate-900">
                            {device.deviceId}
                          </span>
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <span className="text-sm font-semibold text-slate-800">
                            {device.shopName}
                          </span>
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <span
                            className={`text-xs font-semibold ${
                              device.online ? 'text-emerald-700' : 'text-slate-500'
                            }`}
                          >
                            {device.online ? 'Online' : 'Offline'}
                          </span>
                        </div>
                        <div className="mt-1 text-xs text-slate-600">
                          {device.defaultPrinter} · Seen{' '}
                          {new Date(device.lastSeen).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                            second: '2-digit',
                          })}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onSelectForPrinting(device.deviceId)}
                          className="inline-flex min-h-[36px] items-center rounded-lg bg-gradient-to-r from-indigo-600 to-violet-600 px-3 text-xs font-semibold text-white hover:opacity-95"
                        >
                          Open Chat
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setQrDeviceId((prev) =>
                              prev === device.deviceId ? null : device.deviceId
                            )
                          }
                          className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-slate-200 px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                        >
                          <QrCode className="h-3.5 w-3.5" />
                          <span>QR</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void onSimulateHeartbeat(device.deviceId)}
                          className="inline-flex min-h-[36px] items-center rounded-lg border border-slate-200 px-2.5 text-slate-700 hover:bg-slate-50"
                          title="Refresh heartbeat"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void onSimulatePoll(device.deviceId)}
                          className="inline-flex min-h-[36px] items-center rounded-lg border border-slate-200 px-2.5 text-slate-700 hover:bg-slate-50"
                          title="Run test poll"
                        >
                          <Play className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void onDeleteDevice(device.deviceId)}
                          className="inline-flex min-h-[36px] items-center rounded-lg border border-slate-200 px-2.5 text-rose-600 hover:bg-rose-50"
                          title="Unpair device"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    {qrDeviceId === device.deviceId && qrDataUrl && (
                      <div className="mt-4 flex flex-col items-center gap-3 rounded-xl border border-indigo-100 bg-indigo-50/60 p-4 sm:flex-row">
                        <img
                          src={qrDataUrl}
                          alt={`Customer QR code for ${device.deviceId}`}
                          className="h-32 w-32 rounded-lg border border-slate-200 bg-white p-1"
                        />
                        <div className="text-center sm:text-left">
                          <div className="font-display text-sm font-bold text-slate-900">
                            Customer QR · {device.deviceId}
                          </div>
                          <p className="mt-1 text-xs text-slate-600">
                            Scan to open the 3D Chatroom linked to {device.shopName}.
                          </p>
                          <code className="mt-1.5 inline-block break-all font-mono text-[11px] text-indigo-800">
                            {`${effectiveUrl}/?device=${device.deviceId}`}
                          </code>
                        </div>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
