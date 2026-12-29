/**
 * POST /api/auth/delete-account — delete my own account and files.
 *
 * No service-role key exists in Vercel; this uses the same pattern
 * as the rest of the server: the caller's JWT (auth.uid() pins every
 * RPC to the caller, there is no target parameter) plus the server
 * hook proof, through SECURITY DEFINER RPCs
 * (20261229_delete_account_and_metadata_backup.sql).
 *
 * Order is deliberate and partial failure is safe:
 *  1. Confirm: typed username must match; accounts with a password
 *     must re-enter it (verified against Supabase Auth). Google-only
 *     accounts have no password, so the typed username + the live
 *     session are the confirmation.
 *  2. Admins are refused (403) — self-service never deletes an admin.
 *  3. Every file's chunks are authorized first (signature/registry,
 *     sizes add up). One unauthorized/incomplete file aborts before
 *     anything is deleted, so a forged raw_ref can never aim this at
 *     someone else's Telegram messages.
 *  4. Telegram chunk messages are deleted (deduped across copies).
 *     Any failure aborts with 502 and the account stays intact;
 *     retrying is safe because already-deleted messages report
 *     "not found", which counts as deleted. Very large accounts may
 *     need more than one call (60 s function limit): each retry
 *     continues where the last stopped.
 *  5. Only then one RPC transaction removes shares, registry,
 *     nodes, profile and the auth user.
 */
import {
  applyCors, json, requireUser, rateLimited, tooMany, clientIp,
  supabaseAsCaller, supabaseAnon, hookProof, readJson, type RegistryChunk,
} from '../_lib.js';
import { authorizedChunks, deleteNodeChunks, type Chunk, type NodeRow } from '../_storage.js';
import { usernameConfirmed, dedupeChunks } from '../_account.js';

export const config = { maxDuration: 60 };

export default async function handler(req: any, res: any) {
  if (applyCors(req, res)) return;
  if (req.method !== 'POST') return json(res, 405, { error: 'Method Not Allowed' });
  const user = await requireUser(req);
  if (!user) return json(res, 401, { error: 'Unauthorized' });
  const rlKey = `delete-account:${user.id}:${clientIp(req)}`;
  if (rateLimited(rlKey, 10, 60 * 60 * 1000)) return tooMany(res, rlKey);

  const proof = hookProof();
  if (!proof) return json(res, 500, { error: 'Account deletion not configured' });
  const body = await readJson(req).catch(() => ({}));
  const db = supabaseAsCaller(req);

  const { data: plan, error: planError } = await db.rpc('account_deletion_plan', {
    p_proof: proof,
  });
  if (planError || !plan) {
    console.error('[delete-account] plan failed:', planError?.message);
    return json(res, 500, { error: 'Account deletion unavailable' });
  }
  if (plan.is_admin) {
    return json(res, 403, { error: 'admin_cannot_self_delete' });
  }
  if (!usernameConfirmed(body?.username, plan.username, plan.email)) {
    return json(res, 400, { error: 'wrong_username' });
  }
  if (plan.has_password) {
    const password = String(body?.password || '');
    if (!password || !plan.email) {
      return json(res, 400, { error: 'wrong_password' });
    }
    const anon = supabaseAnon();
    const { error: pwError } = await anon.auth.signInWithPassword({
      email: plan.email, password,
    });
    // The verification session is discarded immediately; the caller
    // keeps using their own session until the account is gone.
    await anon.auth.signOut().catch(() => {});
    if (pwError) return json(res, 401, { error: 'wrong_password' });
  }

  const nodes = (Array.isArray(plan.nodes) ? plan.nodes : []) as NodeRow[];
  const registry = (Array.isArray(plan.registry) ? plan.registry : []) as
    Array<RegistryChunk & { node_id: string }>;
  const registryByNode = new Map<string, RegistryChunk[]>();
  for (const row of registry) {
    const list = registryByNode.get(row.node_id) || [];
    list.push(row);
    registryByNode.set(row.node_id, list);
  }

  // Authorize everything before deleting anything.
  const allChunks: Chunk[] = [];
  let blockedFiles = 0;
  for (const node of nodes) {
    if (node.is_folder || Number(node.size || 0) === 0) continue;
    const auth = authorizedChunks(node, registryByNode.get(node.id) || []);
    if ('error' in auth) { blockedFiles += 1; continue; }
    allChunks.push(...auth.chunks);
  }
  if (blockedFiles > 0) {
    return json(res, 409, {
      error: 'files_blocked', blockedFiles,
      message: 'Some files are incomplete or cannot be verified, so nothing was deleted. Delete those files first or ask the owner for help.',
    });
  }

  const uniqueChunks = dedupeChunks(allChunks);
  let deletedMessages = 0;
  if (uniqueChunks.length) {
    const anchor = nodes.find((n) => !n.is_folder) || nodes[0];
    const result = await deleteNodeChunks(anchor, uniqueChunks, new Set());
    deletedMessages = result.deleted;
    if (result.failed > 0) {
      // Account and database rows stay; only some Telegram messages
      // are gone. Retrying finishes the job (see header).
      return json(res, 502, {
        error: 'chunk_delete_failed',
        deletedMessages, failedMessages: result.failed, chunks: uniqueChunks.length,
      });
    }
  }

  const { data: done, error: doneError } = await db.rpc('finalize_account_deletion', {
    p_proof: proof,
  });
  if (doneError || !done?.deleted) {
    const admin = /admin_cannot_self_delete/i.test(doneError?.message || '');
    console.error('[delete-account] finalize failed:', doneError?.message);
    return json(res, admin ? 403 : 500, {
      error: admin ? 'admin_cannot_self_delete' : 'finalize_failed',
      deletedMessages, chunks: uniqueChunks.length,
    });
  }
  return json(res, 200, {
    ok: true,
    nodes: done.nodes ?? nodes.length,
    shares: done.shares ?? 0,
    deletedMessages,
    chunks: uniqueChunks.length,
  });
}
