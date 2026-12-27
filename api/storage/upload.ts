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
import {
  applyCors, json, requireUser, rateLimited, botTokens, channelForFile,
  readBody, signChunk, supabaseAsCaller,
} from '../_lib.js';

export const config = { api: { bodyParser: false } };

const MAX_CHUNK = 4 * 1024 * 1024;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function handler(req: any, res: any) {
  if (applyCors(req, res)) return;
  if (req.method !== 'POST') return json(res, 405, { error: 'Method Not Allowed' });

  const user = await requireUser(req);
  if (!user) return json(res, 401, { error: 'Unauthorized' });
  if (rateLimited(`upload:${user.id}`, 600, 60 * 60 * 1000)) {
    return json(res, 429, { error: 'Too many uploads, try again later' });
  }

  let filename: string;
  try {
    filename = decodeURIComponent((req.headers['x-file-name'] as string) || 'file');
  } catch {
    return json(res, 400, { error: 'Invalid file name encoding' });
  }
  const partIndex = Number(req.headers['x-part-index'] || 0);
  if (!Number.isInteger(partIndex) || partIndex < 0 || partIndex > 100000) {
    return json(res, 400, { error: 'Invalid part index' });
  }
  const nodeId = String(req.headers['x-node-id'] || '');
  if (nodeId && !UUID_RE.test(nodeId)) {
    return json(res, 400, { error: 'Invalid node id' });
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
        return json(res, 200, {
          version: 2,
          partIndex,
          channelId,
          messageId,
          fileId,
          chunkSize: body.length,
          signature,
          registered,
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
