import { createHash, randomBytes } from 'crypto';
import {
  applyCors, botTokens, clientIp, hookProof, json, rateLimited,
  readJson, requireUser, supabaseAsCaller, tooMany,
} from './_lib.js';

/** Admin API. Role is checked in the database (user_roles) inside the
 *  admin_* RPCs; this handler only forwards the caller's JWT plus the
 *  server hook proof, so a forged client flag gains nothing. */

async function botHealth() {
  const tokens = [...new Set(['TELEGRAM_BOT_TOKEN_P','TELEGRAM_BOT_TOKEN_W1','TELEGRAM_BOT_TOKEN_W2','TELEGRAM_BOT_TOKEN_W3','TELEGRAM_BOT_TOKEN_W4','TELEGRAM_BOT_TOKEN_W5'].map((n) => process.env[n]).filter(Boolean) as string[])];
  return Promise.all(tokens.map(async (token, index) => {
    try {
      const r = await fetch(`https://api.telegram.org/bot${token}/getMe`, {
        signal: AbortSignal.timeout(8000),
      });
      const d: any = await r.json().catch(() => null);
      return { index, ok: !!d?.ok, username: d?.result?.username || null };
    } catch {
      return { index, ok: false, username: null };
    }
  }));
}

async function deleteTelegramMessages(chunks: any[]) {
  const tokens = botTokens();
  let deleted = 0;
  for (const c of chunks || []) {
    for (const token of tokens) {
      try {
        const r = await fetch(`https://api.telegram.org/bot${token}/deleteMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: c.channel_id, message_id: c.message_id }),
          signal: AbortSignal.timeout(8000),
        });
        const d: any = await r.json().catch(() => null);
        if (d?.ok) { deleted += 1; break; }
      } catch { /* try next bot */ }
    }
  }
  return deleted;
}

export default async function handler(req: any, res: any) {
  if (applyCors(req, res)) return;
  const user = await requireUser(req);
  if (!user) return json(res, 401, { error: 'unauthorized' });
  if (rateLimited(`admin:${user.id}:${clientIp(req)}`, 120, 60_000)) {
    return tooMany(res, `admin:${user.id}`);
  }
  const db = supabaseAsCaller(req);
  const proof = hookProof();

  if (req.method === 'GET') {
    const [{ data, error }, bots] = await Promise.all([
      db.rpc('admin_overview', { p_proof: proof }),
      botHealth(),
    ]);
    if (error) {
      const forbidden = /forbidden/i.test(error.message || '');
      return json(res, forbidden ? 403 : 500, { error: forbidden ? 'forbidden' : 'admin overview failed' });
    }
    return json(res, 200, { overview: data, bots, api: { ok: true, at: new Date().toISOString() } });
  }

  if (req.method !== 'POST') return json(res, 405, { error: 'method not allowed' });
  const body = await readJson(req).catch(() => null);
  const action = String(body?.action || '');
  const target = body?.target ? String(body.target) : null;
  const detail = (body?.detail && typeof body.detail === 'object') ? body.detail : {};

  const call = async (a: string, t: string | null, d: any) => {
    const { data, error } = await db.rpc('admin_action', {
      p_proof: proof, p_action: a, p_target: t, p_detail: d,
    });
    if (error) throw error;
    return data;
  };

  try {
    if (action === 'invite_create') {
      const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      const group = () => Array.from(randomBytes(4), (b) => alphabet[b % alphabet.length]).join('');
      const code = `LUKE-${group()}-${group()}-${group()}`;
      const hash = createHash('sha256').update(code.replace(/-/g, ''), 'utf8').digest('hex');
      await call(action, null, { ...detail, code_hash: hash });
      return json(res, 200, { ok: true, code });
    }
    if (action === 'delete_node') {
      const info: any = await call('delete_node_chunks', target, {});
      const deleted = await deleteTelegramMessages(info?.chunks || []);
      const result: any = await call('delete_node_confirm', target, { name: info?.name || null });
      return json(res, 200, { ok: true, ...result, chunks_deleted: deleted, chunks_total: (info?.chunks || []).length });
    }
    const allowed = ['set_status', 'revoke_sessions', 'invite_revoke'];
    if (!allowed.includes(action)) return json(res, 400, { error: 'unknown action' });
    const result: any = await call(action, target, detail);
    return json(res, 200, { ok: true, ...result });
  } catch (e: any) {
    const msg = String(e?.message || '');
    if (/forbidden/i.test(msg)) return json(res, 403, { error: 'forbidden' });
    return json(res, 400, { error: msg || 'admin action failed' });
  }
}
