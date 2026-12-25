/**
 * POST /api/notify — authenticated admin notification via Telegram bot.
 * Requires a valid Supabase JWT; chatId is restricted to known storage
 * channels (or the configured admin chat) so this cannot be used as an
 * open relay. Message length is capped and HTML parse mode is off.
 */
import { applyCors, json, requireUser, rateLimited, botTokens, KNOWN_CHANNELS, formatBotChatId, readJson } from './_lib.js';

export default async function handler(req: any, res: any) {
  if (applyCors(req, res)) return;
  if (req.method !== 'POST') return json(res, 405, { error: 'Method Not Allowed' });

  const user = await requireUser(req);
  if (!user) return json(res, 401, { error: 'Unauthorized' });
  if (rateLimited(`notify:${user.id}`, 30, 60 * 60 * 1000)) {
    return json(res, 429, { error: 'Too many notifications' });
  }

  const { chatId, message } = await readJson(req);
  if (!chatId || !message || typeof message !== 'string') {
    return json(res, 400, { error: 'Missing required fields: chatId, message' });
  }
  const target = formatBotChatId(String(chatId));
  const adminChat = process.env.TELEGRAM_ADMIN_CHAT_ID || '';
  if (!KNOWN_CHANNELS.has(target) && target !== adminChat) {
    return json(res, 403, { error: 'Chat not allowed' });
  }

  const tokens = botTokens();
  if (!tokens.length) return json(res, 500, { error: 'Bot service not configured' });

  for (const token of tokens) {
    try {
      const tg = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: target, text: message.slice(0, 1000) }),
      });
      if (tg.ok) return json(res, 200, { ok: true });
    } catch { /* try next token */ }
  }
  return json(res, 502, { error: 'Telegram API rejected the request' });
}
