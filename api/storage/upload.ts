/**
 * POST /api/storage/upload — authenticated chunk upload (raw body, <=4MB).
 * Headers: Authorization: Bearer <supabase JWT>, X-File-Name, X-Part-Index,
 * X-Node-Id (client-generated node UUID the chunk will belong to).
 * Stores the chunk in a Telegram channel via Bot API sendDocument, signs
 * the chunk reference server-side, registers it in storage_chunks, and
 * returns the v2 chunk reference. Bot tokens never leave the server.
 * The signature + registry are what later authorize download/delete;
 * raw_ref alone (client-writable) proves nothing.
 */
import { createHash } from 'crypto';
import {
  applyCors, json, requireActiveUser, isPending, rateLimited, tooMany, poolOrder, botAcquire, botRelease, botSuccess, botFailure, channelForFile,
  readBody, signChunk, supabaseAsCaller, sleep, MAX_FILE_BYTES,
} from '../_lib.js';

export const config = { api: { bodyParser: false }, maxDuration: 60 };

const MAX_CHUNK = 4 * 1024 * 1024;

/** Telegram document name for one chunk (see header note). */
export function chunkDocumentName(filename: string, partIndex: number, totalParts: number): string {
  if (totalParts <= 1) return filename;
  const dot = filename.lastIndexOf('.');
  if (dot > 0 && dot < filename.length - 1) {
    return `${filename.slice(0, dot)}.part${partIndex}${filename.slice(dot)}`;
  }
  return `${filename}.part${partIndex}`;
}
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function handler(req: any, res: any) {
  if (applyCors(req, res)) return;
  if (req.method !== 'POST') return json(res, 405, { error: 'Method Not Allowed' });

  const user = await requireActiveUser(req);
  if (!user) return json(res, 401, { error: 'Unauthorized' });
  if (isPending(user)) return json(res, 403, { error: 'Account pending activation' });
  const rlKey = `upload:${user.id}`;
  if (rateLimited(rlKey, 3000, 60 * 60 * 1000)) return tooMany(res, rlKey);

  let filename: string;
  try {
    filename = decodeURIComponent((req.headers['x-file-name'] as string) || 'file');
  } catch {
    return json(res, 400, { error: 'Invalid file name encoding' });
  }
  const partIndex = Number(req.headers['x-part-index'] || 0);
  if (!Number.isInteger(partIndex) || partIndex < 0 || partIndex > 600) {
    return json(res, 400, { error: 'Invalid part index' });
  }
  const fileSize = Number(req.headers['x-file-size'] || 0);
  if (!Number.isInteger(fileSize) || fileSize <= 0 || fileSize > MAX_FILE_BYTES) {
    return json(res, 413, { error: 'File too large (max 1.8GB per file)' });
  }
  const nodeId = String(req.headers['x-node-id'] || '');
  if (!UUID_RE.test(nodeId)) {
    return json(res, 400, { error: 'Invalid node id' });
  }

  let body: Buffer;
  try {
    body = await readBody(req, MAX_CHUNK);
  } catch {
    return json(res, 413, { error: 'Chunk too large (max 4MB)' });
  }
  if (!body.length) return json(res, 400, { error: 'Empty chunk' });
  // Server-enforced total: the sum of reserved parts for this node
  // can never exceed 1.8 GB, whatever X-File-Size claims.
  const { data: reserved, error: reserveError } = await supabaseAsCaller(req).rpc(
    'reserve_upload_part',
    { p_node_id: nodeId, p_part_index: partIndex, p_size: body.length },
  );
  if (reserveError || reserved !== true) {
    return json(res, 413, { error: 'File too large (max 1.8GB per file)' });
  }

  // Seed mixes the node id so concurrent uploads of different files
  // do not all start on the same bot for the same part index.
  const seed = partIndex + [...nodeId].reduce((a, c) => a + c.charCodeAt(0), 0);
  const bots = poolOrder(seed);
  if (!bots.length) return json(res, 500, { error: 'Storage not configured' });
  const channelId = channelForFile(filename, req.headers['x-file-type'] as string);
  const totalParts = Math.min(601, Math.max(1,
    Number(req.headers['x-total-parts'] || 0) || Math.ceil(fileSize / MAX_CHUNK)));
  const partName = chunkDocumentName(filename, partIndex, totalParts);
  const caption = (totalParts <= 1
    ? `Luke Cloud · ${filename}`
    : `Luke Cloud · bagian ${partIndex + 1} dari ${totalParts} · ${filename}`).slice(0, 1000);

  let lastError = '';
  for (const { token, index: botIndex } of bots) {
    botAcquire(botIndex);
    try {
      const form = new FormData();
      form.append('chat_id', channelId);
      form.append('document', new Blob([new Uint8Array(body)]), partName);
      form.append('caption', caption);
      const tg = await fetch(`https://api.telegram.org/bot${token}/sendDocument`, {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(120_000),
      });
      const data: any = await tg.json().catch(() => null);
      if (tg.ok && data?.ok && data.result?.document?.file_id) {
        const messageId = data.result.message_id;
        const fileId = data.result.document.file_id;
        const signature = signChunk(user.id, { channelId, messageId, fileId, partIndex });
        // Best-effort registry write (as the caller; the RPC pins user_id
        // to auth.uid()). The signature alone also authorizes later
        // download/delete, so a registry failure must not fail the upload.
        let registered = false;
        if (nodeId) {
          try {
            const { data: reg, error: regError } = await supabaseAsCaller(req).rpc(
              'register_storage_chunk',
              {
                p_node_id: nodeId,
                p_channel_id: channelId,
                p_message_id: messageId,
                p_file_id: fileId,
                p_part_index: partIndex,
                p_chunk_size: body.length,
                p_signature: signature,
              },
            );
            registered = !regError && reg === true;
            if (regError) console.error('[storage/upload] registry write failed:', regError.message);
          } catch (e: any) {
            console.error('[storage/upload] registry write failed:', e?.message);
          }
        }
        botSuccess(botIndex);
        botRelease(botIndex);
        return json(res, 200, {
          version: 2,
          partIndex,
          channelId,
          messageId,
          fileId,
          chunkSize: body.length,
          signature,
          registered,
          botIndex,
          chunkSha256: createHash('sha256').update(body).digest('hex'),
        });
      }
      lastError = data?.description || `HTTP ${tg.status}`;
      botFailure(botIndex, tg.status, Number(data?.parameters?.retry_after || 0));
      botRelease(botIndex);
      if (tg.status === 429) {
        const retryAfter = Number(data?.parameters?.retry_after || 1);
        await sleep(Math.min(Math.max(retryAfter, 1), 3) * 1000);
      }
    } catch (e: any) {
      botFailure(botIndex);
      botRelease(botIndex);
      lastError = e?.message || 'network error';
    }
  }
  console.error('[storage/upload] all bots failed:', lastError);
  return json(res, 502, { error: 'Storage upload failed' });
}
