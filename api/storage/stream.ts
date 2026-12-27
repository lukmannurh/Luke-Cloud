/**
 * GET /api/storage/stream?nodeId=<id>&t=<preview token>
 * HTTP Range streaming for preview (video seek, audio, PDF, image).
 * Correct 206 + Content-Range; each response is capped at 4 MB and
 * the browser re-requests the next range. The preview token is
 * revalidated against the database (share revocation/expiry and
 * account activation apply immediately).
 */
import {
  applyCors, json, rateLimited, tooMany, clientIp, verifyPreviewToken, parseRange,
} from '../_lib.js';
import {
  resolveNodeForStreamToken, authorizedChunks, fetchNodeRange, contentTypeFor,
} from '../_storage.js';

export const config = { maxDuration: 60 };
const MAX_SEGMENT = 4 * 1024 * 1024;

export default async function handler(req: any, res: any) {
  if (applyCors(req, res)) return;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return json(res, 405, { error: 'Method Not Allowed' });
  }
  const rlKey = `stream:${clientIp(req)}`;
  if (rateLimited(rlKey, 3600, 60 * 60 * 1000)) return tooMany(res, rlKey);

  const url = new URL(req.url || '/', 'http://localhost');
  const nodeId = url.searchParams.get('nodeId') || '';
  const token = url.searchParams.get('t') || '';
  const payload = verifyPreviewToken(token);
  if (!payload || payload.n !== nodeId) return json(res, 401, { error: 'Preview link expired' });

  const resolved = await resolveNodeForStreamToken(nodeId, payload.u, payload.sh);
  if (!resolved.ok) return json(res, resolved.status, { error: resolved.error });
  const { node, registry } = resolved;
  if (node.is_folder) return json(res, 404, { error: 'File not found' });

  const total = Number(node.size || 0);
  const range = parseRange(req.headers?.range as string | undefined, total);
  if (range === 'unsatisfiable') {
    res.setHeader('Content-Range', `bytes */${total}`);
    res.setHeader('Accept-Ranges', 'bytes');
    return json(res, 416, { error: 'Range not satisfiable' });
  }
  const start = range ? range.start : 0;
  const end = range ? Math.min(range.end, start + MAX_SEGMENT - 1) : Math.min(total - 1, MAX_SEGMENT - 1);
  const length = total === 0 ? 0 : end - start + 1;

  res.setHeader('Content-Type', contentTypeFor(node));
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (total === 0) {
    res.statusCode = 200;
    res.setHeader('Content-Length', '0');
    return res.end();
  }
  res.statusCode = range || length < total ? 206 : 200;
  res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
  res.setHeader('Content-Length', String(length));
  if (req.method === 'HEAD') return res.end();

  const auth = authorizedChunks(node, registry);
  if ('error' in auth) return json(res, auth.status, { error: auth.error });
  try {
    const buf = await fetchNodeRange(node, auth.chunks, start, length);
    res.end(buf);
  } catch (e: any) {
    console.error('[storage/stream] failed:', e?.message);
    if (!res.headersSent) return json(res, 502, { error: 'Storage download failed' });
    res.end();
  }
}
