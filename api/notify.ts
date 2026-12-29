/**
 * POST /api/notify — authenticated admin notification via Telegram bot.
 * Requires a valid Supabase JWT; chatId is restricted to known storage
 * channels (or the configured admin chat) so this cannot be used as an
 * open relay. Message length is capped and HTML parse mode is off.
 */
import { applyCors, json, requireActiveUser, isPending, rateLimited, tooMany, poolOrder, botAcquire, botRelease, botSuccess, botFailure, KNOWN_CHANNELS, formatBotChatId, readJson } from './_lib.js';

export default async function handler(req: any, res: any) {
  if (applyCors(req, res)) return;
  if (req.method !== 'POST') return json(res, 405, { error: 'Method Not Allowed' });

  const user = await requireActiveUser(req);
  if (!user) return json(res, 401, { error: 'Unauthorized' });
  if (isPending(user)) return json(res, 403, { error: 'Account pending activation' });
  const adminEmails = (process.env.ADMIN_EMAILS || 'lukman@lukman.cloud')
    .split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
  const email = 'email' in user ? user.email : undefined;
  if (!email || !adminEmails.includes(email.toLowerCase())) {
    return json(res, 403, { error: 'Admin only' });
  }
  const rlKey = `notify:${user.id}`;
  if (rateLimited(rlKey, 30, 60 * 60 * 1000)) return tooMany(res, rlKey);

  const { chatId, message } = await readJson(req);
  if (!chatId || !message || typeof message !== 'string') {
    return json(res, 400, { error: 'Missing required fields: chatId, message' });
  }
  const target = formatBotChatId(String(chatId));
  const adminChat = process.env.TELEGRAM_ADMIN_CHAT_ID || '';
  if (!KNOWN_CHANNELS.has(target) && target !== adminChat) {
    return json(res, 403, { error: 'Chat not allowed' });
  }

  const bots = poolOrder(0);
  if (!bots.length) return json(res, 500, { error: 'Bot service not configured' });

  for (const { token, index } of bots) {
    botAcquire(index);
    try {
      const tg = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: target, text: message.slice(0, 1000) }),
        signal: AbortSignal.timeout(15_000),
      });
      if (tg.ok) { botSuccess(index); return json(res, 200, { ok: true }); }
      botFailure(index, tg.status);
    } catch { botFailure(index); } finally { botRelease(index); }
  }
  return json(res, 502, { error: 'Telegram API rejected the request' });
}
