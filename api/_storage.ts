/**
 * Shared server-side storage access for download / stream / delete /
 * cron purge. Access rules:
 *  - Owner: valid JWT + activated account + RLS row (trash included,
 *    so the owner can preview from Trash).
 *  - Share: capability token (only its SHA-256 hash reaches the DB),
 *    resolved through proof-gated RPCs; trashed nodes never shared.
 *  - Pending Google accounts: rejected everywhere here.
 * Every Telegram chunk must be authorized (server signature or
 * registry row) and chunk sizes must add up to the node size, so a
 * forged or partial raw_ref is never served as a 200.
 */
import {
  botTokens, poolOrder, botAcquire, botRelease, botSuccess, botFailure,
  telegramApiCreds, supabaseAsCaller, supabaseAnon, formatBotChatId,
  requireUser, chunkAuthorized, hookProof, sha256Hex, ADMIN_CHANNEL,
  type RegistryChunk,
} from './_lib.js';

export interface Chunk {
  partIndex: number; chunkSize: number; fileId?: string;
  messageId?: number; channelId?: string; signature?: string;
}

export interface NodeRow {
  id: string; user_id: string; name: string; size: number;
  is_folder: boolean; is_deleted: boolean;
  telegram_channel_id: string | null; raw_ref: any; mime_type: string | null;
}

export function parseChunks(rawRef: any): Chunk[] {
  // raw_ref is client-writable JSON: anything malformed (not an
  // object, chunks not an array, null/string entries, non-numeric
  // fields) must become a clean authorization error downstream,
  // never a crash. Bad entries are dropped here; the size-sum and
  // part-index checks in authorizedChunks then reject the file.
  if (!rawRef || typeof rawRef !== 'object' || Array.isArray(rawRef)) return [];
  const list = Array.isArray(rawRef.chunks) ? rawRef.chunks : [];
  return list
    .filter((c: any) => c && typeof c === 'object' && !Array.isArray(c))
    .map((c: any, i: number) => ({
      partIndex: Number(c.partIndex ?? i),
      chunkSize: Number(c.chunkSize ?? c.size ?? 0),
      fileId: typeof (c.fileId || c.file_id) === 'string'
        ? (c.fileId || c.file_id) : undefined,
      messageId: c.messageId ? Number(c.messageId) : undefined,
      channelId: typeof (c.channelId || rawRef.channelId || rawRef.channel_id) === 'string'
        ? (c.channelId || rawRef.channelId || rawRef.channel_id) : undefined,
      signature: typeof c.signature === 'string' ? c.signature : undefined,
    }))
    .sort((a: Chunk, b: Chunk) => a.partIndex - b.partIndex);
}

export type ResolveResult =
  | { ok: true; node: NodeRow; registry: RegistryChunk[]; scope: 'owner' | 'share'; shareHash?: string }
  | { ok: false; status: number; error: string };

export async function resolveNode(
  req: any, nodeId: string, shareToken?: string,
): Promise<ResolveResult> {
  const hasAuth = !!req.headers?.authorization;
  // A share link must work even when the visitor happens to be signed
  // in with a pending/disabled account or an expired token: owner
  // access is tried first, and any failure there falls through to
  // the share-token path instead of blocking the link.
  let authFailure: ResolveResult | null = null;
  if (hasAuth) {
    const user = await requireUser(req);
    if (!user) {
      if (!shareToken) return { ok: false, status: 401, error: 'Unauthorized' };
      authFailure = { ok: false, status: 401, error: 'Unauthorized' };
    } else {
    // Activation, node row, and chunk registry in parallel (was
    // three sequential Supabase round-trips per download segment).
    // Results are only used after every check passes; the registry
    // RPC itself is pinned to auth.uid() + active account.
    const supabase = supabaseAsCaller(req);
    const [activeRes, nodeRes, regRes] = await Promise.all([
      supabase.rpc('is_active_user', { p_uid: user.id }),
      supabase
        .from('vfs_nodes')
        .select('id,user_id,name,size,is_folder,is_deleted,telegram_channel_id,raw_ref,mime_type')
        .eq('id', nodeId).maybeSingle(),
      supabase.rpc('storage_chunks_for_node', { p_node_id: nodeId }),
    ]);
    if (activeRes.error || activeRes.data !== true) {
      authFailure = { ok: false, status: 403, error: 'Account pending activation' };
    } else if (nodeRes.error) {
      return { ok: false, status: 500, error: 'Lookup failed' };
    } else {
      const node = nodeRes.data;
      if (node && node.user_id === user.id) {
        if (regRes.error) return { ok: false, status: 500, error: 'Lookup failed' };
        return { ok: true, node: node as NodeRow, registry: (regRes.data || []) as RegistryChunk[], scope: 'owner' };
      }
      // Not the owner: fall through to share-token access if presented.
    }
    }
  }
  if (shareToken) {
    const shareHash = sha256Hex(shareToken);
    const proof = hookProof();
    if (!proof) return { ok: false, status: 500, error: 'Storage not configured' };
    const anon = supabaseAnon();
    const [nodeRes, regRes] = await Promise.all([
      anon.rpc('shared_node_for_download', {
        p_token_hash: shareHash, p_node_id: nodeId, p_proof: proof,
      }),
      anon.rpc('storage_chunks_for_share', {
        p_token_hash: shareHash, p_node_id: nodeId, p_proof: proof,
      }),
    ]);
    if (nodeRes.error) return { ok: false, status: 500, error: 'Lookup failed' };
    const node = Array.isArray(nodeRes.data) ? nodeRes.data[0] : null;
    if (!node) return { ok: false, status: 404, error: 'File not found or link expired' };
    if (regRes.error) return { ok: false, status: 500, error: 'Lookup failed' };
    return { ok: true, node: node as NodeRow, registry: (regRes.data || []) as RegistryChunk[], scope: 'share', shareHash };
  }
  return authFailure || { ok: false, status: 404, error: 'File not found' };
}

/** Node row for a verified preview token (owner scope, incl. trash). */
export async function resolveNodeForStreamToken(
  nodeId: string, ownerId?: string, shareHash?: string,
): Promise<ResolveResult> {
  const proof = hookProof();
  if (!proof) return { ok: false, status: 500, error: 'Storage not configured' };
  const anon = supabaseAnon();
  if (shareHash) {
    const [nodeRes, regRes] = await Promise.all([
      anon.rpc('shared_node_for_download', {
        p_token_hash: shareHash, p_node_id: nodeId, p_proof: proof,
      }),
      anon.rpc('storage_chunks_for_share', {
        p_token_hash: shareHash, p_node_id: nodeId, p_proof: proof,
      }),
    ]);
    if (nodeRes.error) return { ok: false, status: 500, error: 'Lookup failed' };
    const node = Array.isArray(nodeRes.data) ? nodeRes.data[0] : null;
    if (!node) return { ok: false, status: 404, error: 'File not found or link expired' };
    return { ok: true, node, registry: (regRes.data || []) as RegistryChunk[], scope: 'share', shareHash };
  }
  if (!ownerId) return { ok: false, status: 401, error: 'Unauthorized' };
  const [nodeRes, regRes] = await Promise.all([
    anon.rpc('node_for_stream', { p_node_id: nodeId, p_user_id: ownerId, p_proof: proof }),
    anon.rpc('storage_chunks_for_purge', { p_node_id: nodeId, p_proof: proof }),
  ]);
  if (nodeRes.error) return { ok: false, status: 500, error: 'Lookup failed' };
  const node = Array.isArray(nodeRes.data) ? nodeRes.data[0] : null;
  if (!node) return { ok: false, status: 404, error: 'File not found' };
  return { ok: true, node, registry: (regRes.data || []) as RegistryChunk[], scope: 'owner' };
}

/**
 * Validate chunk list against the node: every chunk authorized for the
 * owner and sizes summing exactly to the node size.
 */
export function authorizedChunks(
  node: NodeRow, registry: RegistryChunk[],
): { chunks: Chunk[] } | { error: string; status: number } {
  let chunks = parseChunks(node.raw_ref);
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
  const total = Number(node.size || 0);
  if (total === 0) return { chunks: [] };
  if (!chunks.length) return { error: 'File data reference missing', status: 404 };
  let sum = 0;
  for (const [i, chunk] of chunks.entries()) {
    const channelId = chunk.channelId || node.telegram_channel_id || '';
    if (chunk.partIndex !== i ||
        !Number.isInteger(chunk.chunkSize) || chunk.chunkSize <= 0 ||
        !chunkAuthorized(node.user_id, { ...chunk, channelId }, registry)) {
      return { error: 'Chunk reference not authorized', status: 403 };
    }
    chunk.channelId = channelId;
    sum += chunk.chunkSize;
  }
  if (sum !== total) {
    return { error: 'File data is incomplete', status: 502 };
  }
  return { chunks };
}

// Telegram file_path values stay valid for at least an hour and are
// bot-specific. Caching (bot, fileId) -> file_path in-instance for
// 30 minutes removes one Telegram round-trip from repeat segment
// reads of the same chunk (preview seeking, segment overlap). The
// chunk was already authorized before this is called; the path is
// useless without the bot token, which never leaves the server.
const filePathCache = new Map<string, { path: string; expiresAt: number }>();

async function botApiFileBytes(fileId: string, start: number, length: number): Promise<Buffer> {
  let lastError = '';
  const seed = [...fileId].reduce((a, c) => a + c.charCodeAt(0), start);
  for (const { token, index } of poolOrder(seed)) {
    botAcquire(index);
    try {
      const cacheKey = `${index}:${fileId}`;
      const cached = filePathCache.get(cacheKey);
      let filePath = cached && cached.expiresAt > Date.now() ? cached.path : '';
      if (!filePath) {
        const meta = await fetch(
          `https://api.telegram.org/bot${token}/getFile?file_id=${encodeURIComponent(fileId)}`,
          { signal: AbortSignal.timeout(30_000) },
        );
        const data: any = await meta.json().catch(() => null);
        if (!meta.ok || !data?.ok || !data.result?.file_path) {
          lastError = data?.description || `HTTP ${meta.status}`;
          botFailure(index, meta.status, Number(data?.parameters?.retry_after || 0));
          continue;
        }
        filePath = data.result.file_path;
        if (filePathCache.size > 512) filePathCache.clear();
        filePathCache.set(cacheKey, { path: filePath, expiresAt: Date.now() + 30 * 60 * 1000 });
      }
      const fileRes = await fetch(
        `https://api.telegram.org/file/bot${token}/${filePath}`,
        {
          headers: { Range: `bytes=${start}-${start + length - 1}` },
          signal: AbortSignal.timeout(60_000),
        },
      );
      if (!fileRes.ok && fileRes.status !== 206) {
        lastError = `file HTTP ${fileRes.status}`;
        filePathCache.delete(cacheKey);
        botFailure(index, fileRes.status);
        continue;
      }
      const buf = Buffer.from(await fileRes.arrayBuffer());
      const out = fileRes.status === 206 ? buf : buf.subarray(start, start + length);
      if (out.length !== length) {
        lastError = `short read ${out.length}/${length}`;
        botFailure(index);
        continue;
      }
      botSuccess(index);
      return out;
    } catch (e: any) {
      lastError = e?.message || 'network error';
      botFailure(index);
    } finally {
      botRelease(index);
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
        } catch (e) { lastError = e; }
      }
      throw lastError || new Error('GramJS connect failed');
    })();
    gramClientPromise.catch(() => { gramClientPromise = null; });
  }
  return gramClientPromise;
}

async function deleteTelegramMessage(token: string, chatId: string, messageId: number): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(`https://api.telegram.org/bot${token}/deleteMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, message_id: messageId }),
        signal: AbortSignal.timeout(15_000),
      });
      const data: any = await res.json().catch(() => null);
      if (data?.ok) return true;
      const desc = String(data?.description || '');
      if (/not found|message to delete not found/i.test(desc)) return true;
    } catch { /* retry */ }
  }
  return false;
}

async function legacyBytesViaCopy(
  channelId: string, messageId: number, start: number, length: number,
): Promise<Buffer> {
  let lastError = '';
  for (const { token, index } of poolOrder(messageId)) {
    botAcquire(index);
    try {
      const copy = await fetch(`https://api.telegram.org/bot${token}/forwardMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: ADMIN_CHANNEL,
          from_chat_id: formatBotChatId(channelId),
          message_id: messageId,
        }),
        signal: AbortSignal.timeout(30_000),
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
        botFailure(index, copy.status, Number(data?.parameters?.retry_after || 0));
        continue;
      }
      try {
        const bytes = await botApiFileBytes(fileId, start, length);
        botSuccess(index);
        return bytes;
      } finally {
        // The temporary copy in the admin channel is always deleted
        // and awaited (with retries), never fire-and-forget.
        const removed = await deleteTelegramMessage(token, ADMIN_CHANNEL, data.result.message_id);
        if (!removed) {
          console.error('[storage] temporary forward copy could not be deleted, message', data.result.message_id);
        }
      }
    } catch (e: any) {
      lastError = e?.message || 'network error';
      botFailure(index);
    } finally {
      botRelease(index);
    }
  }
  throw new Error(`Legacy forward download failed: ${lastError}`);
}

async function legacyBytes(
  channelId: string, messageId: number, start: number, length: number,
): Promise<Buffer> {
  try {
    return await legacyBytesViaCopy(channelId, messageId, start, length);
  } catch (copyError: any) {
    console.error('[storage] legacy forward path failed, trying MTProto:', copyError?.message);
  }
  const client = await gramClient();
  const messages = await client.getMessages(formatBotChatId(channelId), { ids: [messageId] });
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
  const out = Buffer.concat(parts).subarray(0, length);
  if (out.length !== length) throw new Error('Legacy short read');
  return out;
}

/** Exact bytes [offset, offset+length) of a node, or throw. */
export async function fetchNodeRange(
  node: NodeRow, chunks: Chunk[], offset: number, length: number,
): Promise<Buffer> {
  // A 4 MB segment spans at most two 3.5 MB chunks; fetch the parts
  // in parallel instead of sequentially.
  const jobs: Array<{ chunk: Chunk; within: number; take: number }> = [];
  let cursor = 0;
  let remaining = length;
  for (const chunk of chunks) {
    const chunkEnd = cursor + chunk.chunkSize;
    if (remaining <= 0) break;
    if (offset < chunkEnd) {
      const within = Math.max(0, offset - cursor);
      const take = Math.min(chunk.chunkSize - within, remaining);
      if (take > 0) {
        jobs.push({ chunk, within, take });
        remaining -= take;
      }
    }
    cursor = chunkEnd;
  }
  const parts = await Promise.all(jobs.map(async ({ chunk, within, take }) => {
    const bytes = chunk.fileId
      ? await botApiFileBytes(chunk.fileId, within, take)
      : await legacyBytes(
          chunk.channelId || node.telegram_channel_id || '',
          Number(chunk.messageId), within, take,
        );
    if (bytes.length !== take) throw new Error('Short read from storage');
    return bytes;
  }));
  const buf = Buffer.concat(parts);
  if (buf.length !== length) throw new Error('Short read from storage');
  return buf;
}

/**
 * Delete a node's Telegram chunk messages. Returns counts; callers
 * must not delete the DB row when failed > 0 (retry from Trash).
 */
export async function deleteNodeChunks(
  node: NodeRow, chunks: Chunk[], stillUsed: Set<string>,
): Promise<{ deleted: number; failed: number; skippedShared: number }> {
  let deleted = 0; let failed = 0; let skippedShared = 0;
  // Bounded parallelism across the bot pool: deleting a 1.8 GB file
  // is 527 message deletes, which sequentially would outlive the
  // function timeout.
  const queue = chunks.filter((chunk) => {
    if (!chunk.messageId) return false;
    const channelId = formatBotChatId(chunk.channelId || node.telegram_channel_id || '');
    if (stillUsed.has(`${chunk.channelId}:${chunk.messageId}`) ||
        stillUsed.has(`${channelId}:${chunk.messageId}`)) {
      skippedShared += 1;
      return false;
    }
    return true;
  });
  let cursor = 0;
  const worker = async () => {
    while (cursor < queue.length) {
      const chunk = queue[cursor];
      cursor += 1;
      const channelId = formatBotChatId(chunk.channelId || node.telegram_channel_id || '');
      let ok = false;
      for (const { token, index } of poolOrder(chunk.partIndex + Number(chunk.messageId || 0))) {
        botAcquire(index);
        try {
          ok = await deleteTelegramMessage(token, channelId, chunk.messageId!);
          if (ok) { botSuccess(index); break; }
          botFailure(index);
        } finally {
          botRelease(index);
        }
      }
      if (ok) deleted += 1; else failed += 1;
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, Math.max(1, queue.length)) }, worker));
  return { deleted, failed, skippedShared };
}

export const MIME_BY_EXT: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif',
  webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml', avif: 'image/avif',
  mp4: 'video/mp4', webm: 'video/webm', ogg: 'video/ogg', mov: 'video/quicktime',
  mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', flac: 'audio/flac',
  pdf: 'application/pdf', txt: 'text/plain;charset=utf-8',
  md: 'text/markdown;charset=utf-8', csv: 'text/csv;charset=utf-8',
  json: 'application/json;charset=utf-8',
};

export function contentTypeFor(node: NodeRow): string {
  const ext = node.name.split('.').pop()?.toLowerCase() || '';
  if (MIME_BY_EXT[ext]) return MIME_BY_EXT[ext];
  if (node.mime_type && node.mime_type !== 'application/octet-stream') return node.mime_type;
  return 'application/octet-stream';
}
