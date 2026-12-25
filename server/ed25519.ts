import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './store.ts';

const KEY_FILE = path.join(DATA_DIR, 'ed25519_keys.json');

interface KeyPairCache {
  privateKeyPem: string;
  publicKeyPem: string;
  publicKeyRawB64: string;
}

let cached: KeyPairCache | null = null;

function ensureKeyPair(): KeyPairCache {
  if (cached) return cached;
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }

  // Prefer environment-provided PEM key pair when deployed, otherwise persist in /data
  const envPriv = process.env.PRINTDROP_ED25519_PRIVATE_KEY_PEM;
  if (envPriv && envPriv.includes('PRIVATE KEY')) {
    const privObj = crypto.createPrivateKey(envPriv.replace(/\\n/g, '\n'));
    const pubObj = crypto.createPublicKey(privObj);
    const spkiDer = pubObj.export({ type: 'spki', format: 'der' });
    cached = {
      privateKeyPem: privObj.export({ type: 'pkcs8', format: 'pem' }).toString(),
      publicKeyPem: pubObj.export({ type: 'spki', format: 'pem' }).toString(),
      publicKeyRawB64: spkiDer.subarray(-32).toString('base64'),
    };
    return cached;
  }

  if (fs.existsSync(KEY_FILE)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(KEY_FILE, 'utf8')) as KeyPairCache;
      if (parsed.privateKeyPem && parsed.publicKeyRawB64) {
        cached = parsed;
        return cached;
      }
    } catch {
      // regenerate cleanly if corrupted
    }
  }

  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' });
  cached = {
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    // Last 32 bytes of Ed25519 SPKI DER are the raw 32-byte public key expected by cryptography.Ed25519PublicKey
    publicKeyRawB64: spkiDer.subarray(-32).toString('base64'),
  };
  fs.writeFileSync(KEY_FILE, JSON.stringify(cached, null, 2), { encoding: 'utf8', mode: 0o600 });
  return cached;
}

export function getPublicKeyRawBase64(): string {
  return ensureKeyPair().publicKeyRawB64;
}

export interface AgentJobPayload {
  job_id: string;
  device_id: string;
  expires: number;
  sha256: string;
  copies: number;
  color: boolean;
  duplex: boolean;
  paper: 'A4';
  pages: string;
}

/**
 * Formats page ranges strictly for PrintDrop Windows Agent regex:
 * (\d{1,4}(-\d{1,4})?(,\d{1,4}(-\d{1,4})?)*)?
 */
export function formatPagesForAgent(pagesSpec: string, maxPages: number): string {
  const cleaned = (pagesSpec || '').trim().toLowerCase();
  if (!cleaned || cleaned === 'all' || cleaned === '*') {
    return '';
  }
  const parts = cleaned
    .replace(/\s+/g, '')
    .split(',')
    .filter(Boolean);
  const valid: string[] = [];
  for (const part of parts) {
    const rangeMatch = /^(\d{1,4})-(\d{1,4})$/.exec(part);
    if (rangeMatch) {
      let a = Math.max(1, Math.min(maxPages, Number.parseInt(rangeMatch[1], 10)));
      let b = Math.max(1, Math.min(maxPages, Number.parseInt(rangeMatch[2], 10)));
      if (a > b) [a, b] = [b, a];
      valid.push(a === b ? `${a}` : `${a}-${b}`);
    } else if (/^\d{1,4}$/.test(part)) {
      const p = Math.max(1, Math.min(maxPages, Number.parseInt(part, 10)));
      valid.push(`${p}`);
    }
  }
  return valid.join(',');
}

export function signJobForAgent(payload: AgentJobPayload): { payload: string; signature: string } {
  const keys = ensureKeyPair();
  const privateKey = crypto.createPrivateKey(keys.privateKeyPem);
  const rawBytes = Buffer.from(JSON.stringify(payload), 'utf8');
  const signature = crypto.sign(null, rawBytes, privateKey);
  return {
    payload: rawBytes.toString('base64'),
    signature: signature.toString('base64'),
  };
}

export function computeSha256Hex(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex').toLowerCase();
}
