/**
 * POST /api/storage/delete — owner-only permanent deletion from Trash.
 * Deletes the Telegram chunk messages server-side, then the VFS row
 * (RLS as caller). raw_ref is client-writable, so a chunk message is
 * only deleted when authorized for the owner: storage-channel allowlist
 * plus a valid server signature, or a storage_chunks registry row for
 * this node (legacy backfill / signed upload). Forged chunk references
 * are skipped (reported), never acted on. Folders: row only.
 */
import {
  applyCors, json, requireUser, rateLimited, botTokens, supabaseAsCaller,
  readJson, formatBotChatId, chunkAuthorized, type RegistryChunk,
} from '../_lib.js';

export default async function handler(req: any, res: any) {
  if (applyCors(req, res)) return;
  if (req.method !== 'POST') return json(res, 405, { error: 'Method Not Allowed' });
  const user = await requireUser(req);
  if (!user) return json(res, 401, { error: 'Unauthorized' });
  if (rateLimited(`delete:${user.id}`, 300, 60 * 60 * 1000)) {
    return json(res, 429, { error: 'Too many deletions' });
  }
  const { nodeId } = await readJson(req);
  if (!/^[0-9a-f-]{36}$/i.test(String(nodeId || ''))) {
    return json(res, 400, { error: 'Invalid node id' });
  }
  const supabase = supabaseAsCaller(req);
  const { data: node, error } = await supabase
    .from('vfs_nodes')
    .select('id,user_id,is_folder,is_deleted,telegram_channel_id,raw_ref')
    .eq('id', nodeId)
    .maybeSingle();
  if (error) return json(res, 500, { error: 'Lookup failed' });
  if (!node || node.user_id !== user.id) return json(res, 404, { error: 'File not found' });
  // Permanent deletion is only possible from Trash (soft delete first),
  // so a stray call can never destroy a live file.
  if (!node.is_deleted) return json(res, 409, { error: 'Move the file to Trash before deleting it permanently' });

  const { data: regRows, error: regError } = await supabase.rpc('storage_chunks_for_node', {
    p_node_id: nodeId,
  });
  if (regError) {
    console.error('[storage/delete] registry lookup failed:', regError.message);
    return json(res, 500, { error: 'Lookup failed' });
  }
  const registry = (regRows || []) as RegistryChunk[];

  const rawChunks = Array.isArray(node.raw_ref?.chunks) ? node.raw_ref.chunks : [];
  // Fall back to registry chunks when raw_ref carries none.
  const chunks = rawChunks.length
    ? rawChunks.map((c: any, i: number) => ({
        partIndex: Number(c.partIndex ?? i),
        channelId: String(c.channelId || node.raw_ref?.channelId || node.telegram_channel_id || ''),
        messageId: Number(c.messageId || c.message_id || 0),
        fileId: c.fileId || c.file_id || undefined,
        signature: c.signature || undefined,
      }))
    : registry.map((r) => ({
        partIndex: Number(r.part_index),
        channelId: r.channel_id,
        messageId: Number(r.message_id || 0),
        fileId: r.file_id || undefined,
        signature: r.signature || undefined,
      }));

  // Salinan file berbagi chunk yang sama. Jangan hapus pesan Telegram
  // yang masih dirujuk node lain milik user yang sama.
  const { data: siblings } = await supabase
    .from('vfs_nodes').select('id,raw_ref').eq('user_id', user.id).neq('id', nodeId);
  const stillUsed = new Set<string>();
  for (const sib of siblings || []) {
    const sc = Array.isArray((sib as any).raw_ref?.chunks) ? (sib as any).raw_ref.chunks : [];
    for (const c of sc) stillUsed.add(`${c.channelId || (sib as any).raw_ref?.channelId}:${Number(c.messageId || c.message_id || 0)}`);
  }
  let deletedMessages = 0;
  let skippedUnauthorized = 0;
  const tokens = botTokens();
  for (const chunk of chunks) {
    if (!chunk.messageId) continue;
    if (stillUsed.has(`${chunk.channelId}:${chunk.messageId}`)) continue;
    if (!chunkAuthorized(user.id, chunk, registry)) {
      skippedUnauthorized += 1;
      continue;
    }
    const channelId = formatBotChatId(chunk.channelId);
    for (const token of tokens) {
      try {
        const tg = await fetch(`https://api.telegram.org/bot${token}/deleteMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: channelId, message_id: chunk.messageId }),
        });
        const data: any = await tg.json().catch(() => null);
        if (data?.ok) { deletedMessages += 1; break; }
      } catch { /* try next token */ }
    }
  }

  const { error: delError } = await supabase.from('vfs_nodes').delete().eq('id', nodeId);
  if (delError) return json(res, 500, { error: 'Database delete failed' });
  // Registry cleanup (owner-pinned inside the RPC); failure only leaves
  // orphan rows that can no longer be served for a deleted node.
  const { error: regDelError } = await supabase.rpc('delete_storage_chunks', { p_node_id: nodeId });
  if (regDelError) console.error('[storage/delete] registry cleanup failed:', regDelError.message);
  return json(res, 200, { ok: true, deletedMessages, chunks: chunks.length, skippedUnauthorized });
}
