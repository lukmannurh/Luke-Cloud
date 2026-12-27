/**
 * POST /api/storage/download — segment download (<= 4 MB per call).
 * Owner (activated) or share-token access; pending accounts rejected.
 * Body: { nodeId, offset, length, shareToken? }
 * Responds 206 with Content-Range for partial segments.
 */
import { applyCors, json, rateLimited, tooMany, clientIp, readJson } from '../_lib.js';
import { resolveNode, authorizedChunks, fetchNodeRange } from '../_storage.js';

export const config = { maxDuration: 60 };
const MAX_SEGMENT = 4 * 1024 * 1024;

export default async function handler(req: any, res: any) {
  if (applyCors(req, res)) return;
  if (req.method !== 'POST') return json(res, 405, { error: 'Method Not Allowed' });
  const rlKey = `download:${clientIp(req)}`;
  if (rateLimited(rlKey, 6000, 60 * 60 * 1000)) return tooMany(res, rlKey);

  const body = await readJson(req);
  const nodeId = String(body.nodeId || '');
  const offset = body.offset === undefined ? 0 : Number(body.offset);
  const rawLength = body.length === undefined ? MAX_SEGMENT : Number(body.length);
  const shareToken = typeof body.shareToken === 'string' ? body.shareToken : undefined;
  if (!/^[0-9a-f-]{36}$/i.test(nodeId) ||
      !Number.isInteger(offset) || offset < 0 ||
      !Number.isInteger(rawLength) || rawLength <= 0) {
    return json(res, 400, { error: 'Invalid request' });
  }
  const length = Math.min(rawLength, MAX_SEGMENT);

  const resolved = await resolveNode(req, nodeId, shareToken);
  if (!resolved.ok) return json(res, resolved.status, { error: resolved.error });
  const { node, registry } = resolved;
  if (node.is_folder) return json(res, 404, { error: 'File not found' });

  const totalSize = Number(node.size || 0);
  if (totalSize === 0) {
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Length', '0');
    res.setHeader('X-Total-Size', '0');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, no-store');
    return res.end();
  }
  if (offset >= totalSize) {
    res.setHeader('Content-Range', `bytes */${totalSize}`);
    return json(res, 416, { error: 'Offset beyond end of file' });
  }
  const want = Math.min(length, totalSize - offset);

  const auth = authorizedChunks(node, registry);
  if ('error' in auth) return json(res, auth.status, { error: auth.error });

  try {
    const buf = await fetchNodeRange(node, auth.chunks, offset, want);
    const partial = offset > 0 || buf.length < totalSize;
    res.statusCode = partial ? 206 : 200;
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Length', String(buf.length));
    res.setHeader('X-Total-Size', String(totalSize));
    res.setHeader('Content-Range', `bytes ${offset}-${offset + buf.length - 1}/${totalSize}`);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, no-store');
    res.end(buf);
  } catch (e: any) {
    console.error('[storage/download] failed:', e?.message);
    return json(res, 502, { error: 'Storage download failed' });
  }
}
