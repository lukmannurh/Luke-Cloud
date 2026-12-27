/**
 * POST /api/storage/download — segment download, owner or shared only.
 * Body: { nodeId, offset, length } (length <= 4MB).
 * Access is decided by RLS: the node row is read with the caller's JWT
 * (owner) or anonymously (shared nodes only). raw_ref is client-writable,
 * so every chunk must additionally be authorized: storage-channel
 * allowlist plus a valid server signature for the node owner, or a
 * storage_chunks registry row for this node (legacy backfill / signed
 * upload). Bytes are then fetched server-side from Telegram; bot tokens
 * never reach the browser.
 *  - v2 refs (Bot API file_id chunks): getFile + ranged fetch.
 *  - legacy refs (MTProto message ids): GramJS with a server bot token.
 */
import {
  applyCors, json, rateLimited, clientIp, botTokens, rotatedBots, telegramApiCreds,
  supabaseAsCaller, readJson, formatBotChatId, requireUser, chunkAuthorized, ADMIN_CHANNEL,
  type RegistryChunk,
} from '../_lib.js';

export const config = { maxDuration: 60 };

const MAX_SEGMENT = 4 * 1024 * 1024;

interface Chunk { partIndex: number; chunkSize: number; fileId?: string; messageId?: number; channelId?: string; signature?: string }

function parseChunks(rawRef: any): Chunk[] {
  const list = Array.isArray(rawRef?.chunks) ? rawRef.chunks : [];
  return list
    .map((c: any, i: number) => ({
      partIndex: Number(c.partIndex ?? i),
      chunkSize: Number(c.chunkSize ?? c.size ?? 0),
      fileId: c.fileId || c.file_id || undefined,
      messageId: c.messageId ? Number(c.messageId) : undefined,
      channelId: c.channelId || rawRef?.channelId || rawRef?.channel_id,
      signature: c.signature || undefined,
    }))
    .sort((a: Chunk, b: Chunk) => a.partIndex - b.partIndex);
}

async function botApiFileBytes(fileId: string, start: number, length: number): Promise<Buffer> {
  let lastError = '';
  const seed = [...fileId].reduce((a, c) => a + c.charCodeAt(0), start);
  for (const { token } of rotatedBots(seed)) {
    try {
      const meta = await fetch(
        `https://api.telegram.org/bot${token}/getFile?file_id=${encodeURIComponent(fileId)}`,
      );
      const data: any = await meta.json().catch(() => null);
      if (!meta.ok || !data?.ok || !data.result?.file_path) {
        lastError = data?.description || `HTTP ${meta.status}`;
        continue;
      }
      const fileRes = await fetch(
        `https://api.telegram.org/file/bot${token}/${data.result.file_path}`,
        { headers: { Range: `bytes=${start}-${start + length - 1}` } },
      );
      if (!fileRes.ok && fileRes.status !== 206) {
        lastError = `file HTTP ${fileRes.status}`;
        continue;
      }
      const buf = Buffer.from(await fileRes.arrayBuffer());
      // If the upstream ignored Range, slice locally.
      return fileRes.status === 206 ? buf : buf.subarray(start, start + length);
    } catch (e: any) {
      lastError = e?.message || 'network error';
    }
  }
  throw new Error(`Bot API download failed: ${lastError}`);
}

let gramClientPromise: Promise<any> | null = null;
async function gramClient(): Promise<any> {
  if (!gramClientPromise) {
    gramClientPromise = (async () => {
      const { apiId, apiHash } = telegramApiCreds();
      const tokens = botTokens();
      if (!apiId || !apiHash || !tokens.length) throw new Error('Legacy storage not configured');
      const { TelegramClient } = await import('telegram');
      const { StringSession } = await import('telegram/sessions');
      let lastError: any = null;
      for (const token of tokens) {
        try {
          const client = new TelegramClient(new StringSession(''), apiId, apiHash, {
            connectionRetries: 3,
          });
          await client.start({ botAuthToken: token });
          return client;
        } catch (e) {
          lastError = e;
        }
      }
      throw lastError || new Error('GramJS connect failed');
    })();
    gramClientPromise.catch(() => { gramClientPromise = null; });
  }
  return gramClientPromise;
}

async function legacyBytesViaCopy(channelId: string, messageId: number, start: number, length: number): Promise<Buffer> {
  // Legacy chunks have no Bot API file_id, only a message id. Forward the
  // message to the admin channel to obtain a file_id, download the
  // segment, then delete the copy. Needs no MTProto credentials.
  let lastError = '';
  for (const token of botTokens()) {
    try {
      const copy = await fetch(`https://api.telegram.org/bot${token}/forwardMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: ADMIN_CHANNEL,
          from_chat_id: formatBotChatId(channelId),
          message_id: messageId,
        }),
      });
      const data: any = await copy.json().catch(() => null);
      const fileId = data?.result?.document?.file_id
        || data?.result?.video?.file_id
        || data?.result?.photo?.[data.result.photo.length - 1]?.file_id
        || data?.result?.audio?.file_id
        || data?.result?.voice?.file_id
        || data?.result?.animation?.file_id;
      if (!copy.ok || !data?.ok || !fileId) {
        lastError = data?.description || `HTTP ${copy.status}`;
        continue;
      }
      try {
        return await botApiFileBytes(fileId, start, length);
      } finally {
        // Best-effort cleanup of the temporary forward.
        fetch(`https://api.telegram.org/bot${token}/deleteMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: ADMIN_CHANNEL, message_id: data.result.message_id }),
        }).catch(() => {});
      }
    } catch (e: any) {
      lastError = e?.message || 'network error';
    }
  }
  throw new Error(`Legacy forward download failed: ${lastError}`);
}

async function legacyBytes(channelId: string, messageId: number, start: number, length: number): Promise<Buffer> {
  try {
    return await legacyBytesViaCopy(channelId, messageId, start, length);
  } catch (copyError: any) {
    console.error('[storage/download] legacy forward path failed, trying MTProto:', copyError?.message);
  }
  const client = await gramClient();
  const target = formatBotChatId(channelId);
  const messages = await client.getMessages(target, { ids: [messageId] });
  const message = messages?.[0];
  if (!message?.media) throw new Error('Legacy message not found');
  const bigInt = (await import('big-integer')).default;
  const requestSize = 512 * 1024;
  const parts: Buffer[] = [];
  let received = 0;
  for await (const chunk of client.iterDownload({
    file: message.media,
    offset: bigInt(start),
    limit: Math.ceil(length / requestSize),
    requestSize,
  })) {
    parts.push(Buffer.from(chunk));
    received += chunk.length;
    if (received >= length) break;
  }
  return Buffer.concat(parts).subarray(0, length);
}

export default async function handler(req: any, res: any) {
  if (applyCors(req, res)) return;
  if (req.method !== 'POST') return json(res, 405, { error: 'Method Not Allowed' });
  if (rateLimited(`download:${clientIp(req)}`, 1200, 60 * 60 * 1000)) {
    return json(res, 429, { error: 'Too many downloads, try again later' });
  }

  // A presented-but-invalid JWT is an auth failure (401), never a 500
  // and never silently downgraded to anonymous shared access.
  if (req.headers?.authorization) {
    const user = await requireUser(req);
    if (!user) return json(res, 401, { error: 'Unauthorized' });
  }

  const body = await readJson(req);
  const nodeId = String(body.nodeId || '');
  const offset = body.offset === undefined ? 0 : Number(body.offset);
  const rawLength = body.length === undefined ? MAX_SEGMENT : Number(body.length);
  if (
    !/^[0-9a-f-]{36}$/i.test(nodeId) ||
    !Number.isInteger(offset) || offset < 0 ||
    !Number.isInteger(rawLength) || rawLength <= 0
  ) {
    return json(res, 400, { error: 'Invalid request' });
  }
  const length = Math.min(rawLength, MAX_SEGMENT);

  // RLS decides: owner JWT sees own node, anon sees shared nodes only.
  const supabase = supabaseAsCaller(req);
  const { data: node, error } = await supabase
    .from('vfs_nodes')
    .select('id,user_id,name,size,is_folder,is_deleted,telegram_channel_id,raw_ref,mime_type')
    .eq('id', nodeId)
    .maybeSingle();
  if (error) return json(res, 500, { error: 'Lookup failed' });
  if (!node || node.is_folder || node.is_deleted) return json(res, 404, { error: 'File not found or not shared' });

  // A 0-byte file has no chunks. Access was already decided by RLS above.
  if (Number(node.size || 0) === 0) {
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Length', '0');
    res.setHeader('X-Total-Size', '0');
    res.setHeader('Content-Range', 'bytes 0-0/0');
    res.setHeader('Cache-Control', 'private, no-store');
    return res.end();
  }

  const totalSize = Number(node.size || 0);
  if (offset >= totalSize && totalSize > 0) return json(res, 416, { error: 'Offset beyond end of file' });
  const want = totalSize > 0 ? Math.min(length, totalSize - offset) : length;

  let chunks = parseChunks(node.raw_ref);

  // Registry rows for this node (owner, or shared-node rule inside RPC).
  const { data: regRows, error: regError } = await supabase.rpc('storage_chunks_for_node', {
    p_node_id: nodeId,
  });
  if (regError) {
    console.error('[storage/download] registry lookup failed:', regError.message);
    return json(res, 500, { error: 'Lookup failed' });
  }
  const registry = (regRows || []) as RegistryChunk[];

  if (!chunks.length && registry.length) {
    chunks = registry.map((r) => ({
      partIndex: Number(r.part_index),
      chunkSize: Number(r.chunk_size || 0),
      fileId: r.file_id || undefined,
      messageId: r.message_id ? Number(r.message_id) : undefined,
      channelId: r.channel_id,
      signature: r.signature || undefined,
    }));
  }
  if (!chunks.length) return json(res, 404, { error: 'File data reference missing' });

  // Every chunk must be authorized for the node owner; one forged chunk
  // rejects the whole request instead of serving someone else's bytes.
  for (const chunk of chunks) {
    const channelId = chunk.channelId || node.telegram_channel_id || '';
    if (!Number.isInteger(chunk.chunkSize) || chunk.chunkSize <= 0 ||
        !chunkAuthorized(node.user_id, { ...chunk, channelId }, registry)) {
      return json(res, 403, { error: 'Chunk reference not authorized' });
    }
    chunk.channelId = channelId;
  }

  try {
    const out: Buffer[] = [];
    let cursor = 0; // absolute position of current chunk start
    let remaining = want;
    const skip = offset;
    for (const chunk of chunks) {
      const chunkEnd = cursor + chunk.chunkSize;
      if (remaining <= 0) break;
      if (skip >= chunkEnd) { cursor = chunkEnd; continue; }
      const within = Math.max(0, skip - cursor);
      const take = Math.min(chunk.chunkSize - within, remaining);
      if (take > 0) {
        const bytes = chunk.fileId
          ? await botApiFileBytes(chunk.fileId, within, take)
          : await legacyBytes(
              chunk.channelId || node.telegram_channel_id || '',
              Number(chunk.messageId),
              within,
              take,
            );
        out.push(bytes);
        remaining -= bytes.length;
        if (bytes.length < take) break;
      }
      cursor = chunkEnd;
    }
    const buf = Buffer.concat(out);
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Length', String(buf.length));
    res.setHeader('X-Total-Size', String(totalSize));
    res.setHeader('Content-Range', `bytes ${offset}-${offset + buf.length - 1}/${totalSize}`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.end(buf);
  } catch (e: any) {
    console.error('[storage/download] failed:', e?.message);
    return json(res, 502, { error: 'Storage download failed' });
  }
}
