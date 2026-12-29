import { createHash, randomBytes } from 'crypto';
import {
  applyCors, clientIp, hookProof, isStorageChannel, json, rateLimited,
  readJson, requireUser, supabaseAsCaller, tooMany, type RegistryChunk,
} from './_lib.js';
import { authorizedChunks, deleteNodeChunks, type Chunk, type NodeRow } from './_storage.js';
import { dedupeChunks } from './_account.js';

/** Admin API. Role is checked in the database (user_roles) inside the
 *  admin_* RPCs; this handler only forwards the caller's JWT plus the
 *  server hook proof, so a forged client flag gains nothing. */

export const config = { maxDuration: 60 };

async function botHealth() {
  const tokens = [...new Set(['TELEGRAM_BOT_TOKEN_P','TELEGRAM_BOT_TOKEN_W1','TELEGRAM_BOT_TOKEN_W2','TELEGRAM_BOT_TOKEN_W3','TELEGRAM_BOT_TOKEN_W4','TELEGRAM_BOT_TOKEN_W5'].map((n) => process.env[n]).filter(Boolean) as string[])];
  return Promise.all(tokens.map(async (token, index) => {
    try {
      const r = await fetch(`https://api.telegram.org/bot${token}/getMe`, {
        signal: AbortSignal.timeout(8000),
      });
      const d: any = await r.json().catch(() => null);
      return { index, ok: !!d?.ok, username: d?.result?.username || null };
    } catch {
      return { index, ok: false, username: null };
    }
  }));
}

/** Map raw DB errors to safe codes; raw text never reaches the client. */
export function adminErrorCode(message: string): { status: number; error: string } {
  const m = String(message || '').toLowerCase();
  if (/forbidden/.test(m)) return { status: 403, error: 'forbidden' };
  if (/cannot change own status/.test(m)) return { status: 400, error: 'cannot_change_own_status' };
  if (/cannot disable an admin/.test(m)) return { status: 400, error: 'cannot_disable_admin' };
  if (/bad status/.test(m)) return { status: 400, error: 'bad_status' };
  if (/invite not revocable/.test(m)) return { status: 400, error: 'invite_not_revocable' };
  if (/node not found/.test(m)) return { status: 404, error: 'node_not_found' };
  if (/unknown action/.test(m)) return { status: 400, error: 'unknown_action' };
  if (/invalid input syntax|uuid/.test(m)) return { status: 400, error: 'invalid_target' };
  return { status: 500, error: 'admin_action_failed' };
}

export default async function handler(req: any, res: any) {
  if (applyCors(req, res)) return;
  const user = await requireUser(req);
  if (!user) return json(res, 401, { error: 'unauthorized' });
  if (rateLimited(`admin:${user.id}:${clientIp(req)}`, 120, 60_000)) {
    return tooMany(res, `admin:${user.id}`);
  }
  const db = supabaseAsCaller(req);
  const proof = hookProof();

  if (req.method === 'GET') {
    const [{ data, error }, bots] = await Promise.all([
      db.rpc('admin_overview', { p_proof: proof }),
      botHealth(),
    ]);
    if (error) {
      const mapped = adminErrorCode(error.message || '');
      return json(res, mapped.status === 403 ? 403 : 500,
        { error: mapped.status === 403 ? 'forbidden' : 'admin_overview_failed' });
    }
    return json(res, 200, { overview: data, bots, api: { ok: true, at: new Date().toISOString() } });
  }

  if (req.method !== 'POST') return json(res, 405, { error: 'method not allowed' });
  const body = await readJson(req).catch(() => null);
  const action = String(body?.action || '');
  const target = body?.target ? String(body.target) : null;
  const detail = (body?.detail && typeof body.detail === 'object') ? body.detail : {};

  const call = async (a: string, t: string | null, d: any) => {
    const { data, error } = await db.rpc('admin_action', {
      p_proof: proof, p_action: a, p_target: t, p_detail: d,
    });
    if (error) throw error;
    return data;
  };

  try {
    if (action === 'invite_create') {
      const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      const group = () => Array.from(randomBytes(4), (b) => alphabet[b % alphabet.length]).join('');
      const code = `LUKE-${group()}-${group()}-${group()}`;
      const hash = createHash('sha256').update(code.replace(/-/g, ''), 'utf8').digest('hex');
      await call(action, null, { ...detail, code_hash: hash });
      return json(res, 200, { ok: true, code });
    }
    if (action === 'delete_node') {
      // Whole subtree, authorized chunk by chunk. Refuses (deleting
      // nothing) when a file cannot be verified, a chunk sits outside
      // the storage-channel allowlist, or the final-state migration
      // is not applied yet (no subtree plan in the RPC result).
      const info: any = await call('delete_node_chunks', target, {});
      const nodes = (Array.isArray(info?.nodes) ? info.nodes : null) as NodeRow[] | null;
      const nodeIds = Array.isArray(info?.node_ids) ? info.node_ids : null;
      if (!nodes || !nodeIds || !info?.owner_id) {
        return json(res, 409, { error: 'migration_required' });
      }
      const registry = (Array.isArray(info.registry) ? info.registry : []) as
        Array<RegistryChunk & { node_id: string }>;
      const registryByNode = new Map<string, RegistryChunk[]>();
      for (const row of registry) {
        const list = registryByNode.get(row.node_id) || [];
        list.push(row);
        registryByNode.set(row.node_id, list);
      }
      const allChunks: Chunk[] = [];
      let blockedFiles = 0;
      for (const node of nodes) {
        if (node.is_folder || Number(node.size || 0) === 0) continue;
        const auth = authorizedChunks(node, registryByNode.get(node.id) || []);
        if ('error' in auth) { blockedFiles += 1; continue; }
        allChunks.push(...auth.chunks);
      }
      if (blockedFiles > 0) {
        return json(res, 409, { error: 'files_blocked', blockedFiles });
      }
      const unique = dedupeChunks(allChunks);
      const offAllowlist = unique.filter((c) => !isStorageChannel(c.channelId));
      if (offAllowlist.length > 0) {
        return json(res, 409, { error: 'chunk_channel_not_allowed', chunks: offAllowlist.length });
      }
      // Copies outside the subtree share chunk messages: never delete
      // a message another live node still references.
      const { data: usedRows, error: usedError } = await db.rpc(
        'used_chunk_keys_excluding', {
          p_exclude_nodes: nodeIds, p_user_id: info.owner_id, p_proof: proof,
        });
      if (usedError) {
        console.error('[admin] used_chunk_keys_excluding failed:', usedError.message);
        return json(res, 500, { error: 'admin_action_failed' });
      }
      const stillUsed = new Set<string>(
        (usedRows || []).map((r: any) => String(r.chunk_key)));
      const anchor = nodes.find((n) => !n.is_folder) || nodes[0];
      const result = unique.length
        ? await deleteNodeChunks(anchor, unique, stillUsed)
        : { deleted: 0, failed: 0, skippedShared: 0 };
      if (result.failed > 0) {
        // Rows stay; retrying is safe (deleted messages read as gone).
        return json(res, 502, {
          error: 'chunk_delete_failed',
          chunks_deleted: result.deleted, chunks_failed: result.failed,
          chunks_total: unique.length, chunks_skipped_shared: result.skippedShared,
        });
      }
      const done: any = await call('delete_node_confirm', target, { name: info?.name || null });
      return json(res, 200, {
        ok: true, ...done,
        chunks_deleted: result.deleted, chunks_total: unique.length,
        chunks_skipped_shared: result.skippedShared,
      });
    }
    const allowed = ['set_status', 'revoke_sessions', 'invite_revoke'];
    if (!allowed.includes(action)) return json(res, 400, { error: 'unknown_action' });
    const result: any = await call(action, target, detail);
    return json(res, 200, { ok: true, ...result });
  } catch (e: any) {
    const mapped = adminErrorCode(e?.message || '');
    if (mapped.status >= 500) console.error('[admin] action failed:', e?.message);
    return json(res, mapped.status, { error: mapped.error });
  }
}
