/**
 * GET /api/cron/keepalive — daily Supabase keep-alive + Telegram notice.
 * Requires a non-empty CRON_SECRET (or VERCEL_CRON_SECRET) bearer token,
 * compared timing-safe. An empty/unset secret never authenticates.
 * Server env only (no VITE_ fallbacks); the response never contains the
 * raw Telegram result.
 */
import { timingSafeEqual } from 'crypto';
import { botTokens, supabaseAnon, ADMIN_CHANNEL } from '../_lib.js';

function secretMatches(presented: string, expected: string | undefined): boolean {
  if (!expected || !presented) return false;
  const a = Buffer.from(presented);
  const b = Buffer.from(`Bearer ${expected}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

export default async function handler(req: any, res: any) {
  if (req.method !== 'GET') {
    res.statusCode = 405;
    return res.end('Method Not Allowed');
  }

  const authHeader = String(req.headers['authorization'] || '');
  const authorized =
    secretMatches(authHeader, process.env.CRON_SECRET) ||
    secretMatches(authHeader, process.env.VERCEL_CRON_SECRET);
  if (!authorized) {
    res.statusCode = 401;
    return res.end('Unauthorized');
  }

  const startTime = Date.now();
  let success: boolean;
  try {
    const { error } = await supabaseAnon().from('vfs_nodes').select('id').limit(1);
    success = !error;
  } catch {
    success = false;
  }
  const duration = Date.now() - startTime;

  const wibTime = new Date().toLocaleString('en-US', { timeZone: 'Asia/Jakarta' });
  const text = success
    ? `🟢 [LukeCloud] Supabase Keep-Alive Cron Success\n------------------------------------------------\n📅 Timestamp: ${wibTime} WIB\n⚡ Response Time: ${duration}ms\n📊 Database Status: ACTIVE\n🤖 Worker Status: OK`
    : `🔴 [LukeCloud] Supabase Keep-Alive Cron FAILED\n------------------------------------------------\n📅 Timestamp: ${wibTime} WIB\n🚨 Action Required: Check Supabase DB Status`;

  let telegramSent = false;
  for (const token of botTokens()) {
    try {
      const tg = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: ADMIN_CHANNEL, text }),
      });
      const data: any = await tg.json().catch(() => null);
      if (tg.ok && data?.ok) { telegramSent = true; break; }
    } catch { /* try next token */ }
  }

  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json');
  return res.end(JSON.stringify({ success, duration, telegramSent }));
}
