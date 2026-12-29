/**
 * GET /api/cron/keepalive — daily Vercel Cron (CRON_SECRET bearer).
 *  1. Supabase keep-alive ping + Telegram notice.
 *  2. Auto-purge Trash older than 30 days for ALL users (server-side,
 *     no owner login needed): Telegram chunks first, DB row only
 *     after every chunk is deleted; failures stay for the next run.
 *  3. Remove pending Google accounts that never activated (7 days)
 *     and revoke expired share links.
 *  4. Send a metadata backup (nodes + chunk registry, no secrets)
 *     as a JSON document to the admin Telegram channel. This rides
 *     the existing daily cron — no extra Vercel cron is added — and
 *     a backup failure never fails the keepalive/purge work.
 * An empty/unset secret never authenticates.
 */
import { timingSafeEqual } from 'crypto';
import {
  botTokens, supabaseAnon, hookProof, ADMIN_CHANNEL, type RegistryChunk,
} from '../_lib.js';
import { authorizedChunks, deleteNodeChunks, type NodeRow } from '../_storage.js';
import { chooseBackupPayload } from '../_backup.js';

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

async function sendMetadataBackup(): Promise<{
  sent: boolean; nodes?: number; chunks?: number; bytes?: number; error?: string;
}> {
  try {
    const proof = hookProof();
    if (!proof) return { sent: false, error: 'hook proof not configured' };
    const { data, error } = await supabaseAnon().rpc('metadata_backup', {
      p_proof: proof,
    });
    if (error || !data) {
      // e.g. migration not applied yet: report, never break the cron.
      return { sent: false, error: error?.message || 'metadata_backup returned nothing' };
    }
    const nodes = Array.isArray(data.nodes) ? data.nodes.length : 0;
    const chunks = Array.isArray(data.storage_chunks) ? data.storage_chunks.length : 0;
    const payload = chooseBackupPayload(data);
    const chatId = process.env.TELEGRAM_ADMIN_CHAT_ID || ADMIN_CHANNEL;
    const caption =
      `🗄️ [LukeCloud] Metadata backup ${new Date().toISOString().slice(0, 10)}\n` +
      `${nodes} nodes · ${chunks} chunks · ${(payload.jsonBytes / 1024).toFixed(1)} KB JSON` +
      (payload.gzipped ? ' (gzipped)' : '');
    let lastError = 'no bot token';
    for (const token of botTokens()) {
      try {
        const form = new FormData();
        form.append('chat_id', chatId);
        form.append('caption', caption);
        form.append('document', new Blob([payload.body as any], {
          type: payload.gzipped ? 'application/gzip' : 'application/json',
        }), payload.filename);
        const tg = await fetch(`https://api.telegram.org/bot${token}/sendDocument`, {
          method: 'POST', body: form, signal: AbortSignal.timeout(30_000),
        });
        const result: any = await tg.json().catch(() => null);
        if (tg.ok && result?.ok) {
          return { sent: true, nodes, chunks, bytes: payload.body.length };
        }
        lastError = result?.description || `HTTP ${tg.status}`;
      } catch (e: any) {
        lastError = e?.message || 'network error';
      }
    }
    return { sent: false, nodes, chunks, error: lastError };
  } catch (e: any) {
    return { sent: false, error: e?.message || 'backup failed' };
  }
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

  const backup = await sendMetadataBackup();
  if (!backup.sent) console.error('[cron] metadata backup failed:', backup.error);

  const duration = Date.now() - startTime;
  const wibTime = new Date().toLocaleString('en-US', { timeZone: 'Asia/Jakarta' });
  const text = success
    ? `🟢 [LukeCloud] Daily cron OK\n📅 ${wibTime} WIB · ${duration}ms\n🗑️ Trash purged: ${trash.purged} (failed ${trash.failed})\n👤 Pending removed: ${cleanup?.pending_removed ?? 0} · Shares expired: ${cleanup?.shares_expired ?? 0}\n🗄️ Metadata backup: ${backup.sent ? `sent (${backup.nodes} nodes, ${backup.chunks} chunks)` : `FAILED (${backup.error || 'unknown'})`}`
    : `🔴 [LukeCloud] Daily cron FAILED\n📅 ${wibTime} WIB\n🚨 Check Supabase DB status`;

  let telegramSent = false;
  for (const token of botTokens()) {
    try {
      const tg = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: ADMIN_CHANNEL, text }),
        signal: AbortSignal.timeout(15_000),
      });
      const data: any = await tg.json().catch(() => null);
      if (tg.ok && data?.ok) { telegramSent = true; break; }
    } catch { /* try next token */ }
  }

  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json');
  return res.end(JSON.stringify({ success, duration, telegramSent, trash, cleanup, backup }));
}
