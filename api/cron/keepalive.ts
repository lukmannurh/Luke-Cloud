/**
 * GET /api/cron/keepalive — daily Vercel Cron (CRON_SECRET bearer).
 *  1. Supabase keep-alive ping + Telegram notice.
 *  2. Auto-purge Trash older than 30 days for ALL users (server-side,
 *     no owner login needed): Telegram chunks first, DB row only
 *     after every chunk is deleted; failures stay for the next run.
 *  3. Remove pending Google accounts that never activated (7 days)
 *     and revoke expired share links.
 * An empty/unset secret never authenticates.
 */
import { timingSafeEqual } from 'crypto';
import {
  botTokens, supabaseAnon, hookProof, ADMIN_CHANNEL, type RegistryChunk,
} from '../_lib.js';
import { authorizedChunks, deleteNodeChunks, type NodeRow } from '../_storage.js';

export const config = { maxDuration: 60 };

function secretMatches(presented: string, expected: string | undefined): boolean {
  if (!expected || !presented) return false;
  const a = Buffer.from(presented);
  const b = Buffer.from(`Bearer ${expected}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function purgeExpiredTrash(): Promise<{ purged: number; failed: number }> {
  const proof = hookProof();
  if (!proof) return { purged: 0, failed: 0 };
  const anon = supabaseAnon();
  const { data: rows, error } = await anon.rpc('list_expired_trash', {
    p_proof: proof, p_limit: 100,
  });
  if (error || !Array.isArray(rows)) {
    console.error('[cron] list_expired_trash failed:', error?.message);
    return { purged: 0, failed: 0 };
  }
  let purged = 0; let failed = 0;
  for (const row of rows as any[]) {
    try {
      const node = row as NodeRow;
      if (!node.is_folder) {
        const { data: reg } = await anon.rpc('storage_chunks_for_purge', {
          p_node_id: node.id, p_proof: proof,
        });
        const registry = (reg || []) as RegistryChunk[];
        // Node size is not in the purge list; derive it from chunks
        // so the completeness check in authorizedChunks can run.
        const chunkSum = registry.reduce((a, r) => a + Number(r.chunk_size || 0), 0);
        const rawSum = (Array.isArray(node.raw_ref?.chunks) ? node.raw_ref.chunks : [])
          .reduce((a: number, c: any) => a + Number(c.chunkSize ?? c.size ?? 0), 0);
        node.size = chunkSum || rawSum;
        if (node.size > 0) {
          const auth = authorizedChunks(node, registry);
          if ('error' in auth) { failed += 1; continue; }
          const { data: usedRows } = await anon.rpc('used_chunk_keys', {
            p_exclude_node: node.id, p_user_id: node.user_id, p_proof: proof,
          });
          const stillUsed = new Set<string>(
            (usedRows || []).map((r: any) => String(r.chunk_key)),
          );
          const result = await deleteNodeChunks(node, auth.chunks, stillUsed);
          if (result.failed > 0) { failed += 1; continue; }
        }
      }
      const { data: done } = await anon.rpc('delete_purged_node', {
        p_node_id: node.id, p_proof: proof,
      });
      if (done === true) purged += 1; else failed += 1;
    } catch (e: any) {
      console.error('[cron] purge node failed:', e?.message);
      failed += 1;
    }
  }
  return { purged, failed };
}

export default async function handler(req: any, res: any) {
  if (req.method !== 'GET') {
    res.statusCode = 405;
    return res.end('Method Not Allowed');
  }
  const authHeader = String(req.headers['authorization'] || '');
  const authorized =
    secretMatches(authHeader, process.env.CRON_SECRET) ||
    secretMatches(authHeader, process.env.VERCEL_CRON_SECRET);
  if (!authorized) {
    res.statusCode = 401;
    return res.end('Unauthorized');
  }

  const startTime = Date.now();
  let success: boolean;
  try {
    const { error } = await supabaseAnon().from('vfs_nodes').select('id').limit(1);
    success = !error;
  } catch {
    success = false;
  }

  const trash = await purgeExpiredTrash();
  let cleanup: any = null;
  const proof = hookProof();
  if (proof) {
    const { data, error } = await supabaseAnon().rpc('cleanup_expired', { p_proof: proof });
    if (!error) cleanup = data;
    else console.error('[cron] cleanup_expired failed:', error.message);
  }

  const duration = Date.now() - startTime;
  const wibTime = new Date().toLocaleString('en-US', { timeZone: 'Asia/Jakarta' });
  const text = success
    ? `🟢 [LukeCloud] Daily cron OK\n📅 ${wibTime} WIB · ${duration}ms\n🗑️ Trash purged: ${trash.purged} (failed ${trash.failed})\n👤 Pending removed: ${cleanup?.pending_removed ?? 0} · Shares expired: ${cleanup?.shares_expired ?? 0}`
    : `🔴 [LukeCloud] Daily cron FAILED\n📅 ${wibTime} WIB\n🚨 Check Supabase DB status`;

  let telegramSent = false;
  for (const token of botTokens()) {
    try {
      const tg = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: ADMIN_CHANNEL, text }),
      });
      const data: any = await tg.json().catch(() => null);
      if (tg.ok && data?.ok) { telegramSent = true; break; }
    } catch { /* try next token */ }
  }

  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json');
  return res.end(JSON.stringify({ success, duration, telegramSent, trash, cleanup }));
}
