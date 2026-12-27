/**
 * Recovery codes.
 * POST /api/auth/recovery { action: "generate" }  (authenticated)
 *   Generates a one-time code, stores only its SHA-256 hash through
 *   set_recovery_code (pinned to auth.uid()), returns the code once.
 *   Generating a new code replaces the old one.
 * POST /api/auth/recovery { action: "reset", username, code, newPassword }
 *   No login required. Verifies and consumes the code in the database
 *   (reset_password_with_recovery), which also revokes all sessions.
 *   Every failure returns the same message.
 */
import { createHash, randomInt } from 'crypto';
import {
  applyCors, json, readJson, requireActiveUser, isPending, supabaseAnon, supabaseAsCaller,
  rateLimited, clientIp,
} from '../_lib.js';

// 32 symbols, 20 characters = 100 bits of entropy.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function normalizeRecoveryCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/[\s-]/g, '');
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function generateCode(): string {
  const chars = Array.from({ length: 20 }, () => ALPHABET[randomInt(ALPHABET.length)]);
  const groups = [0, 1, 2, 3].map((i) => chars.slice(i * 5, i * 5 + 5).join(''));
  return `LUKE-${groups.join('-')}`;
}

export default async function handler(req: any, res: any) {
  if (applyCors(req, res)) return;
  if (req.method !== 'POST') return json(res, 405, { error: 'Method Not Allowed' });
  const body = await readJson(req);
  const action = String(body.action || '');

  if (action === 'generate') {
    const user = await requireActiveUser(req);
    if (!user) return json(res, 401, { error: 'Unauthorized' });
    if (isPending(user)) return json(res, 403, { error: 'Account pending activation' });
    if (rateLimited(`recovery-generate:${user.id}`, 10, 60 * 60 * 1000)) {
      return json(res, 429, { error: 'Too many requests. Try again later.' });
    }
    const code = generateCode();
    const { data, error } = await supabaseAsCaller(req).rpc('set_recovery_code', {
      p_code_hash: sha256Hex(normalizeRecoveryCode(code)),
    });
    if (error || data !== true) {
      console.error('[auth/recovery] generate failed:', error?.message);
      return json(res, 500, { error: 'Could not create a recovery code. Try again.' });
    }
    res.setHeader('Cache-Control', 'no-store');
    return json(res, 200, { code });
  }

  if (action === 'reset') {
    const username = String(body.username || '').trim().toLowerCase();
    const code = normalizeRecoveryCode(String(body.code || ''));
    const newPassword = String(body.newPassword || '');
    if (rateLimited(`recovery-reset-ip:${clientIp(req)}`, 20, 60 * 60 * 1000) ||
        rateLimited(`recovery-reset-user:${username}`, 10, 60 * 60 * 1000)) {
      return json(res, 429, { error: 'Too many attempts. Try again later.' });
    }
    const generic = 'Recovery failed. Check the username and code, then try again.';
    if (!/^[a-z0-9_]{1,64}$/.test(username) || code.length < 16 || code.length > 64 ||
        newPassword.length < 8 || newPassword.length > 72) {
      return json(res, 400, { error: generic });
    }
    const { data, error } = await supabaseAnon().rpc('reset_password_with_recovery', {
      p_username: username,
      p_code_hash: sha256Hex(code),
      p_new_password: newPassword,
    });
    if (error || data !== true) {
      if (error) console.error('[auth/recovery] reset failed:', error.message);
      return json(res, 400, { error: generic });
    }
    res.setHeader('Cache-Control', 'no-store');
    return json(res, 200, { ok: true });
  }

  return json(res, 400, { error: 'Invalid request' });
}
