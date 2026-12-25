import type { IncomingMessage, ServerResponse } from 'node:http';
import { createExpressApp } from '../server/app.ts';

// Disable Vercel's default body parser so Express JSON and multer PDF uploads receive raw streams.
export const config = {
  api: {
    bodyParser: false,
  },
};

const app = createExpressApp();

export default function handler(req: IncomingMessage, res: ServerResponse) {
  const rawUrl = req.url || '/';
  const qIndex = rawUrl.indexOf('?');
  const pathPart = qIndex >= 0 ? rawUrl.slice(0, qIndex) : rawUrl;
  const queryPart = qIndex >= 0 ? rawUrl.slice(qIndex + 1) : '';

  // Reconstruct original /api/... path when Vercel rewrites /api/(.*) -> /api/index?__pd_path=$1
  if (pathPart === '/api/index' || pathPart === '/api/index.ts') {
    const params = new URLSearchParams(queryPart);
    const rewrittenPath = params.get('__pd_path');
    params.delete('__pd_path');
    const cleanSuffix = rewrittenPath ? `/${rewrittenPath.replace(/^\/+/, '')}` : '';
    const remaining = params.toString();
    req.url = `/api${cleanSuffix}${remaining ? `?${remaining}` : ''}`;
  } else if (pathPart === '/api') {
    req.url = `/api${queryPart ? `?${queryPart}` : ''}`;
  }

  return app(req as Parameters<typeof app>[0], res as Parameters<typeof app>[1]);
}
