/**
 * Supabase Auth "before user created" hook.
 * Luke Cloud is private (family/friends, ~10-20 users): new accounts are
 * only created when the sign-up carries the invite code from server env
 * SIGNUP_INVITE_CODE. Existing users are unaffected (hook runs only
 * before a new auth user is created, including Google OAuth first login).
 */
import { createHmac, timingSafeEqual } from 'crypto';
import { json, readBody } from './_lib.js';

export const config = { api: { bodyParser: false } };

function verifySignature(req: any, raw: Buffer): boolean {
  const secret = process.env.SUPABASE_HOOK_SECRET || '';
  if (!secret) return false;
  const id = req.headers['webhook-id'] as string;
  const timestamp = req.headers['webhook-timestamp'] as string;
  const signature = req.headers['webhook-signature'] as string;
  if (!id || !timestamp || !signature) return false;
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

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') return json(res, 405, { error: 'Method Not Allowed' });
  const raw = await readBody(req, 64 * 1024);
  if (!verifySignature(req, raw)) {
    return json(res, 401, { error: { http_code: 401, message: 'Invalid hook signature' } });
  }
  let payload: any = {};
  try { payload = JSON.parse(raw.toString('utf8')); } catch { /* handled below */ }
  const invite = String(payload?.user?.user_metadata?.invite_code || '');
  const expected = process.env.SIGNUP_INVITE_CODE || '';
  const ok = expected.length > 0
    && invite.length === expected.length
    && timingSafeEqual(Buffer.from(invite), Buffer.from(expected));
  if (!ok) {
    return json(res, 200, {
      error: { http_code: 403, message: 'Luke Cloud is invite-only. Ask the owner for an invite code.' },
    });
  }
  return json(res, 200, {});
}
