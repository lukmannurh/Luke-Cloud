/**
 * POST /api/auth/activate { code } — pending (Google) account
 * activation with a one-time invite code. The database consumes the
 * code and activates the account in one transaction, with DB-backed
 * rate limits per user and per IP hash. Already-active accounts get
 * an idempotent "active" without burning a code.
 */
import {
  applyCors, json, readJson, requireUser, supabaseAsCaller,
  rateLimited, tooMany, clientIp, sha256Hex,
} from '../_lib.js';

export function normalizeInviteCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/[\s-]/g, '');
}

export default async function handler(req: any, res: any) {
  if (applyCors(req, res)) return;
  if (req.method !== 'POST') return json(res, 405, { error: 'Method Not Allowed' });
  const user = await requireUser(req);
  if (!user) return json(res, 401, { error: 'Unauthorized' });
  const rlKey = `activate:${user.id}:${clientIp(req)}`;
  if (rateLimited(rlKey, 10, 15 * 60 * 1000)) return tooMany(res, rlKey);
  const body = await readJson(req);
  const code = normalizeInviteCode(String(body.code || ''));
  if (code.length < 8 || code.length > 64) {
    return json(res, 400, { status: 'invalid' });
  }
  const { data, error } = await supabaseAsCaller(req).rpc('activate_with_invite', {
    p_code_hash: sha256Hex(code),
    p_ip_hash: sha256Hex(clientIp(req)),
  });
  if (error) {
    console.error('[auth/activate] failed:', error.message);
    return json(res, 500, { status: 'error' });
  }
  const status = String(data || 'invalid');
  res.setHeader('Cache-Control', 'no-store');
  return json(res, status === 'active' ? 200 : status === 'locked' ? 429 : status === 'disabled' ? 403 : 400, { status });
}
