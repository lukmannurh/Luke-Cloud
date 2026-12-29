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
  applyCors, json, requireActiveUser, isPending, rateLimited, tooMany,
  supabaseAsCaller, supabaseAnon, hookProof, readJson, type RegistryChunk,
} from '../_lib.js';

export const config = { maxDuration: 60 };
import { authorizedChunks, deleteNodeChunks, type NodeRow } from '../_storage.js';

export default async function handler(req: any, res: any) {
  if (applyCors(req, res)) return;
  if (req.method !== 'POST') return json(res, 405, { error: 'Method Not Allowed' });
  const user = await requireActiveUser(req);
  if (!user) return json(res, 401, { error: 'Unauthorized' });
  if (isPending(user)) return json(res, 403, { error: 'Account pending activation' });
  const rlKey = `delete:${user.id}`;
  if (rateLimited(rlKey, 600, 60 * 60 * 1000)) return tooMany(res, rlKey);
  const { nodeId } = await readJson(req);
  if (!/^[0-9a-f-]{36}$/i.test(String(nodeId || ''))) {
    return json(res, 400, { error: 'Invalid node id' });
  }
  const supabase = supabaseAsCaller(req);
  const { data: node, error } = await supabase
    .from('vfs_nodes')
    .select('id,user_id,name,size,is_folder,is_deleted,telegram_channel_id,raw_ref,mime_type')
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

  const nodeRow = node as unknown as NodeRow;
  let deletedMessages = 0;
  let failedMessages = 0;
  let chunkCount = 0;
  if (!node.is_folder && Number((node as any).size || 0) > 0) {
    const { data: fullNode } = await supabase
      .from('vfs_nodes')
      .select('id,user_id,name,size,is_folder,is_deleted,telegram_channel_id,raw_ref,mime_type')
      .eq('id', nodeId).maybeSingle();
    const auth = authorizedChunks((fullNode || nodeRow) as NodeRow, registry);
    if ('error' in auth) return json(res, auth.status, { error: auth.error });
    chunkCount = auth.chunks.length;
    // Copies share chunks; never delete a message another node uses.
    // Server-side RPC, not a sibling scan: PostgREST caps plain
    // selects at 1000 rows, which silently missed copies (and then
    // deleted their chunks) in accounts with >1000 nodes.
    const proof = hookProof();
    if (!proof) return json(res, 500, { error: 'Storage not configured' });
    const { data: usedRows, error: usedError } = await supabaseAnon().rpc(
      'used_chunk_keys', { p_exclude_node: nodeId, p_user_id: user.id, p_proof: proof });
    if (usedError) {
      console.error('[storage/delete] used_chunk_keys failed:', usedError.message);
      return json(res, 500, { error: 'Lookup failed' });
    }
    const stillUsed = new Set<string>(
      (usedRows || []).map((r: any) => String(r.chunk_key)));
    const result = await deleteNodeChunks((fullNode || nodeRow) as NodeRow, auth.chunks, stillUsed);
    deletedMessages = result.deleted;
    failedMessages = result.failed;
    if (failedMessages > 0) {
      // Keep the Trash row so the user can retry; never orphan silently.
      return json(res, 502, {
        error: 'Some file parts could not be deleted from storage. The item stays in Trash; try again.',
        deletedMessages, failedMessages, chunks: chunkCount,
      });
    }
  }

  const { error: delError } = await supabase.from('vfs_nodes').delete().eq('id', nodeId);
  if (delError) return json(res, 500, { error: 'Database delete failed' });
  // Registry cleanup (owner-pinned inside the RPC); failure only leaves
  // orphan rows that can no longer be served for a deleted node.
  const { error: regDelError } = await supabase.rpc('delete_storage_chunks', { p_node_id: nodeId });
  if (regDelError) console.error('[storage/delete] registry cleanup failed:', regDelError.message);
  return json(res, 200, { ok: true, deletedMessages, failedMessages, chunks: chunkCount });
}
