/**
 * POST /api/storage/download — segment download, owner or shared only.
 * Body: { nodeId, offset, length } (length <= 4MB).
 * Access is decided by RLS: the node row is read with the caller's JWT
 * (owner) or anonymously (shared nodes only). Bytes are then fetched
 * server-side from Telegram; bot tokens never reach the browser.
 *  - v2 refs (Bot API file_id chunks): getFile + ranged fetch.
 *  - legacy refs (MTProto message ids): GramJS with a server bot token.
 */
import {
  applyCors, json, rateLimited, clientIp, botTokens, telegramApiCreds,
  supabaseAsCaller, readJson, formatBotChatId,
} from '../_lib.js';

export const config = { maxDuration: 60 };

const MAX_SEGMENT = 4 * 1024 * 1024;

interface Chunk { partIndex: number; chunkSize: number; fileId?: string; messageId?: number; channelId?: string }

function parseChunks(rawRef: any): Chunk[] {
  const list = Array.isArray(rawRef?.chunks) ? rawRef.chunks : [];
  return list
    .map((c: any, i: number) => ({
      partIndex: Number(c.partIndex ?? i),
      chunkSize: Number(c.chunkSize ?? c.size ?? 0),
      fileId: c.fileId || c.file_id || undefined,
      messageId: c.messageId ? Number(c.messageId) : undefined,
      channelId: c.channelId || rawRef?.channelId || rawRef?.channel_id,
    }))
    .sort((a: Chunk, b: Chunk) => a.partIndex - b.partIndex);
}

async function botApiFileBytes(fileId: string, start: number, length: number): Promise<Buffer> {
  let lastError = '';
  for (const token of botTokens()) {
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

async function legacyBytes(channelId: string, messageId: number, start: number, length: number): Promise<Buffer> {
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

  const body = await readJson(req);
  const nodeId = String(body.nodeId || '');
  const offset = Number(body.offset || 0);
  const length = Math.min(Number(body.length || MAX_SEGMENT), MAX_SEGMENT);
  if (!/^[0-9a-f-]{36}$/i.test(nodeId) || !Number.isInteger(offset) || offset < 0 || length <= 0) {
    return json(res, 400, { error: 'Invalid request' });
  }

  // RLS decides: owner JWT sees own node, anon sees shared nodes only.
  const supabase = supabaseAsCaller(req);
  const { data: node, error } = await supabase
    .from('vfs_nodes')
    .select('id,name,size,is_folder,telegram_channel_id,raw_ref,mime_type')
    .eq('id', nodeId)
    .maybeSingle();
  if (error) return json(res, 500, { error: 'Lookup failed' });
  if (!node || node.is_folder) return json(res, 404, { error: 'File not found or not shared' });

  const totalSize = Number(node.size || 0);
  if (offset >= totalSize && totalSize > 0) return json(res, 416, { error: 'Offset beyond end of file' });
  const want = totalSize > 0 ? Math.min(length, totalSize - offset) : length;

  const chunks = parseChunks(node.raw_ref);
  if (!chunks.length) return json(res, 404, { error: 'File data reference missing' });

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
