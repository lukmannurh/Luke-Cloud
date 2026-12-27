/**
 * POST /api/storage/preview-token — short-lived (15 min) HMAC token
 * for GET /api/storage/stream, so <video>/<audio>/<img> can seek with
 * Range requests without an Authorization header and without ever
 * exposing chunk references or bot tokens. Access is checked exactly
 * like download (owner activated, or valid share token).
 * Body: { nodeId, shareToken? }
 */
import {
  applyCors, json, rateLimited, tooMany, clientIp, readJson, signPreviewToken,
} from '../_lib.js';
import { resolveNode } from '../_storage.js';

export default async function handler(req: any, res: any) {
  if (applyCors(req, res)) return;
  if (req.method !== 'POST') return json(res, 405, { error: 'Method Not Allowed' });
  const rlKey = `preview-token:${clientIp(req)}`;
  if (rateLimited(rlKey, 600, 60 * 60 * 1000)) return tooMany(res, rlKey);
  const body = await readJson(req);
  const nodeId = String(body.nodeId || '');
  if (!/^[0-9a-f-]{36}$/i.test(nodeId)) return json(res, 400, { error: 'Invalid request' });
  const shareToken = typeof body.shareToken === 'string' ? body.shareToken : undefined;
  const resolved = await resolveNode(req, nodeId, shareToken);
  if (!resolved.ok) return json(res, resolved.status, { error: resolved.error });
  if (resolved.node.is_folder) return json(res, 404, { error: 'File not found' });
  const exp = Math.floor(Date.now() / 1000) + 15 * 60;
  const token = signPreviewToken(
    resolved.scope === 'share'
      ? { n: nodeId, sh: resolved.shareHash, exp }
      : { n: nodeId, u: resolved.node.user_id, exp },
  );
  if (!token) return json(res, 500, { error: 'Storage not configured' });
  res.setHeader('Cache-Control', 'private, no-store');
  return json(res, 200, { token, expiresAt: exp * 1000, size: Number(resolved.node.size || 0) });
}
