/**
 * Lightweight zero-dependency REST client for Vercel KV / Upstash Redis.
 * Works out of the box on Vercel Serverless Functions with built-in fetch.
 */

export const IS_SERVERLESS = Boolean(
  process.env.VERCEL ||
    process.env.VERCEL_ENV ||
    process.env.AWS_LAMBDA_FUNCTION_NAME ||
    process.env.NETLIFY
);

function getKvConfig(): { url: string; token: string } | null {
  const url = (
    process.env.KV_REST_API_URL ||
    process.env.UPSTASH_REDIS_REST_URL ||
    ''
  )
    .trim()
    .replace(/\/+$/, '');
  const token = (
    process.env.KV_REST_API_TOKEN ||
    process.env.UPSTASH_REDIS_REST_TOKEN ||
    ''
  ).trim();
  if (!url || !token || !/^https?:\/\//i.test(url)) {
    return null;
  }
  return { url, token };
}

export function hasCloudKv(): boolean {
  return getKvConfig() !== null;
}

async function kvCommand(args: Array<string | number>): Promise<unknown> {
  const cfg = getKvConfig();
  if (!cfg) return null;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(cfg.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(args),
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`Cloud KV error: HTTP ${res.status}`);
    }
    const data = (await res.json()) as { result?: unknown; error?: string };
    if (data.error) {
      throw new Error(`Cloud KV error: ${data.error}`);
    }
    return data.result ?? null;
  } finally {
    clearTimeout(timeout);
  }
}

export async function kvGet(key: string): Promise<string | null> {
  const result = await kvCommand(['GET', key]);
  return typeof result === 'string' ? result : null;
}

export async function kvSet(key: string, value: string, ttlSeconds?: number): Promise<void> {
  if (typeof ttlSeconds === 'number' && ttlSeconds > 0) {
    await kvCommand(['SET', key, value, 'EX', Math.round(ttlSeconds)]);
    return;
  }
  await kvCommand(['SET', key, value]);
}

export async function kvSetIfNotExists(key: string, value: string): Promise<boolean> {
  const result = await kvCommand(['SET', key, value, 'NX']);
  return result === 'OK';
}

export async function kvDel(key: string): Promise<void> {
  await kvCommand(['DEL', key]);
}
