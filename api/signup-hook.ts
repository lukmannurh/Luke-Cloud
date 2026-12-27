/**
 * Supabase Auth "before user created" hook.
 * Luke Cloud is private (family/friends, ~10-20 users):
 *  - Email/guest sign-up needs a one-time invite code, consumed
 *    atomically before the account exists; the account is active.
 *  - Google (OAuth) first login is allowed but the account starts
 *    PENDING: no file/profile/share access (RLS + API enforce it)
 *    until the user enters a one-time invite code on the activation
 *    screen. An OAuth sign-up that somehow carries a valid invite
 *    code is activated immediately.
 * Signature verification includes a 5-minute freshness window.
 */
import { createHmac, timingSafeEqual } from 'crypto';
import { json, readBody, supabaseAnon, sha256Hex, hookProof } from './_lib.js';

export const config = { api: { bodyParser: false } };

function verifySignature(req: any, raw: Buffer): boolean {
  const secret = process.env.SUPABASE_HOOK_SECRET || '';
  if (!secret) return false;
  const id = req.headers['webhook-id'] as string;
  const timestamp = req.headers['webhook-timestamp'] as string;
  const signature = req.headers['webhook-signature'] as string;
  if (!id || !timestamp || !signature) return false;
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > 300) return false;
  const key = secret.startsWith('v1,whsec_')
    ? Buffer.from(secret.slice('v1,whsec_'.length), 'base64')
    : Buffer.from(secret);
  const expected = createHmac('sha256', key)
    .update(`${id}.${timestamp}.${raw.toString('utf8')}`)
    .digest('base64');
  return signature.split(' ').some((part) => {
    const value = part.includes(',') ? part.split(',')[1] : part;
    const a = Buffer.from(value);
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
  });
}

export function normalizeInviteCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/[\s-]/g, '');
}

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') return json(res, 405, { error: 'Method Not Allowed' });
  const raw = await readBody(req, 64 * 1024);
  if (!verifySignature(req, raw)) {
    return json(res, 401, { error: { http_code: 401, message: 'Invalid hook signature' } });
  }
  let payload: any = {};
  try { payload = JSON.parse(raw.toString('utf8')); } catch { /* handled below */ }
  const user = payload?.user || {};
  const userId = typeof user.id === 'string' ? user.id : null;
  const provider = String(
    user.app_metadata?.provider ||
    user.identities?.[0]?.provider ||
    'email',
  ).toLowerCase();
  const isOAuth = provider !== 'email' && provider !== 'phone' && provider !== 'anonymous';
  const invite = normalizeInviteCode(String(user.user_metadata?.invite_code || ''));
  const proof = hookProof();
  const anon = supabaseAnon();

  if (invite && proof) {
    const { data, error } = await anon.rpc('consume_invite_code', {
      p_code_hash: sha256Hex(invite),
      p_user_id: userId,
      p_proof: proof,
    });
    if (!error && data === true) return json(res, 200, {});
    // Invalid invite: email sign-up is rejected; OAuth falls through
    // to pending so the user can enter a correct code afterwards.
    if (!isOAuth) {
      return json(res, 200, {
        error: { http_code: 403, message: 'The invite code is invalid, expired, or already used. Ask the owner for a new one-time code.' },
      });
    }
  }

  if (isOAuth) {
    if (userId && proof) {
      const { error } = await anon.rpc('mark_account_status', {
        p_user_id: userId,
        p_status: 'pending',
        p_source: provider,
        p_proof: proof,
      });
      if (error) console.error('[signup-hook] mark pending failed:', error.message);
      // Even if marking fails, get_my_account_status() creates a
      // pending row on first check: access fails closed.
    }
    return json(res, 200, {});
  }

  return json(res, 200, {
    error: { http_code: 403, message: 'This account is not registered. Create an account with a one-time invite code, a username, and a password.' },
  });
}
