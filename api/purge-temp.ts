/** TEMPORARY owner-ordered full purge helper. Removed immediately after use. */
import { createHash, timingSafeEqual } from 'crypto';
import { json, readJson, botTokens, formatBotChatId, STORAGE_CHANNELS } from './_lib.js';

const SECRET_SHA256 = 'e917ce0fbcd2ac25532a79939e8508da28032b19275d25f5e89532068af658b1';

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') return json(res, 405, { error: 'Method Not Allowed' });
  const given = String(req.headers['x-purge-secret'] || '');
  const digest = createHash('sha256').update(given).digest();
  const expected = Buffer.from(SECRET_SHA256, 'hex');
  if (!given || !timingSafeEqual(digest, expected)) return json(res, 401, { error: 'Unauthorized' });

  const { items } = await readJson(req);
  if (!Array.isArray(items)) return json(res, 400, { error: 'items required' });
  const tokens = botTokens();
  if (!tokens.length) return json(res, 500, { error: 'no bot tokens' });

  let deleted = 0;
  let failed = 0;
  const errors: string[] = [];
  for (const item of items) {
    const channelId = formatBotChatId(String(item.channelId || ''));
    if (!STORAGE_CHANNELS.has(channelId)) { failed += (item.messageIds || []).length; continue; }
    const ids: number[] = [...new Set<number>((item.messageIds || []).map((n: any) => Number(n)).filter((n: number) => n > 0))];
    for (let i = 0; i < ids.length; i += 100) {
      const batch = ids.slice(i, i + 100);
      let ok = false;
      let lastErr = '';
      for (const token of tokens) {
        try {
          const r = await fetch(`https://api.telegram.org/bot${token}/deleteMessages`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_id: channelId, message_ids: batch }),
          });
          const d: any = await r.json().catch(() => null);
          if (d?.ok) { ok = true; break; }
          lastErr = String(d?.description || r.status);
        } catch (e: any) { lastErr = String(e?.message || e); }
      }
      if (ok) { deleted += batch.length; continue; }
      // Fall back to one-by-one so one bad id does not block the batch.
      for (const id of batch) {
        let one = false;
        for (const token of tokens) {
          try {
            const r = await fetch(`https://api.telegram.org/bot${token}/deleteMessage`, {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ chat_id: channelId, message_id: id }),
            });
            const d: any = await r.json().catch(() => null);
            if (d?.ok) { one = true; break; }
            lastErr = String(d?.description || r.status);
          } catch (e: any) { lastErr = String(e?.message || e); }
        }
        if (one) deleted += 1;
        else { failed += 1; if (errors.length < 10) errors.push(`${channelId}/${id}: ${lastErr}`); }
      }
    }
  }
  return json(res, 200, { ok: true, deleted, failed, errors });
}
