/**
 * POST /api/storage/upload — authenticated chunk upload (raw body, <=4MB).
 * Headers: Authorization: Bearer <supabase JWT>, X-File-Name, X-Part-Index.
 * Stores the chunk in a Telegram channel via Bot API sendDocument and
 * returns the v2 chunk reference. Bot tokens never leave the server.
 */
import { applyCors, json, requireUser, rateLimited, botTokens, channelForFile, readBody } from '../_lib.js';

export const config = { api: { bodyParser: false } };

const MAX_CHUNK = 4 * 1024 * 1024;

export default async function handler(req: any, res: any) {
  if (applyCors(req, res)) return;
  if (req.method !== 'POST') return json(res, 405, { error: 'Method Not Allowed' });

  const user = await requireUser(req);
  if (!user) return json(res, 401, { error: 'Unauthorized' });
  if (rateLimited(`upload:${user.id}`, 600, 60 * 60 * 1000)) {
    return json(res, 429, { error: 'Too many uploads, try again later' });
  }

  const filename = decodeURIComponent((req.headers['x-file-name'] as string) || 'file');
  const partIndex = Number(req.headers['x-part-index'] || 0);
  if (!Number.isInteger(partIndex) || partIndex < 0 || partIndex > 100000) {
    return json(res, 400, { error: 'Invalid part index' });
  }

  let body: Buffer;
  try {
    body = await readBody(req, MAX_CHUNK);
  } catch {
    return json(res, 413, { error: 'Chunk too large (max 4MB)' });
  }
  if (!body.length) return json(res, 400, { error: 'Empty chunk' });

  const tokens = botTokens();
  if (!tokens.length) return json(res, 500, { error: 'Storage not configured' });
  const channelId = channelForFile(filename, req.headers['x-file-type'] as string);
  const partName = `${filename}.part${partIndex}`;

  let lastError = '';
  for (const token of tokens) {
    try {
      const form = new FormData();
      form.append('chat_id', channelId);
      form.append('document', new Blob([new Uint8Array(body)]), partName);
      form.append('caption', `Luke Cloud chunk ${partIndex} of ${filename}`.slice(0, 1000));
      const tg = await fetch(`https://api.telegram.org/bot${token}/sendDocument`, {
        method: 'POST',
        body: form,
      });
      const data: any = await tg.json().catch(() => null);
      if (tg.ok && data?.ok && data.result?.document?.file_id) {
        return json(res, 200, {
          version: 2,
          partIndex,
          channelId,
          messageId: data.result.message_id,
          fileId: data.result.document.file_id,
          chunkSize: body.length,
        });
      }
      lastError = data?.description || `HTTP ${tg.status}`;
    } catch (e: any) {
      lastError = e?.message || 'network error';
    }
  }
  console.error('[storage/upload] all bots failed:', lastError);
  return json(res, 502, { error: 'Storage upload failed' });
}
