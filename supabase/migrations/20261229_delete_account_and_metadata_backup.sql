-- Self-service account deletion + daily metadata backup (2026-12-29).
--
-- There is no Supabase service-role key in Vercel (by design: it would
-- bypass RLS everywhere). These RPCs follow the existing pattern
-- instead: SECURITY DEFINER functions gated by BOTH the caller's JWT
-- (auth.uid() pins every row to the caller) AND the server hook proof
-- (sha256 of SUPABASE_HOOK_SECRET, known only to the Vercel API).
-- A stolen JWT alone cannot call them through PostgREST, and the API
-- cannot aim them at another user: there is no user-id parameter.
-- cleanup_expired already deletes auth.users the same way.

-- Everything the API needs to delete the caller's Telegram chunks
-- before any database row goes: identity, admin flag, all nodes
-- (live + Trash), and the chunk registry for those nodes.
create or replace function public.account_deletion_plan(p_proof text)
returns jsonb language plpgsql security definer set search_path = public stable as $$
declare
  v_uid uuid := auth.uid();
  v jsonb;
begin
  if v_uid is null or not public.hook_proof_ok(p_proof) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'is_admin', exists (
      select 1 from public.user_roles where user_id = v_uid and role = 'admin'),
    'username', coalesce(
      (select username from public."user" where id = v_uid::text),
      split_part(coalesce((select email from auth.users where id = v_uid), ''), '@', 1)),
    'email', (select email from auth.users where id = v_uid),
    'has_password', exists (
      select 1 from auth.users
       where id = v_uid and encrypted_password is not null
         and encrypted_password <> ''),
    'nodes', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', n.id, 'user_id', n.user_id, 'name', n.name,
        'size', coalesce(n.size, 0), 'is_folder', coalesce(n.is_folder, false),
        'is_deleted', coalesce(n.is_deleted, false),
        'telegram_channel_id', n.telegram_channel_id,
        'raw_ref', n.raw_ref, 'mime_type', n.mime_type)
        order by n.is_folder asc)
      from public.vfs_nodes n where n.user_id = v_uid::text), '[]'::jsonb),
    'registry', coalesce((
      select jsonb_agg(jsonb_build_object(
        'node_id', sc.node_id, 'part_index', sc.part_index,
        'channel_id', sc.channel_id, 'message_id', sc.message_id,
        'file_id', sc.file_id, 'chunk_size', sc.chunk_size,
        'signature', sc.signature, 'source', sc.source,
        'user_id', sc.user_id))
      from public.storage_chunks sc where sc.user_id = v_uid::text), '[]'::jsonb)
  ) into v;
  return v;
end;
$$;
revoke all on function public.account_deletion_plan(text) from public, anon;
grant execute on function public.account_deletion_plan(text) to authenticated;

-- Final step, called by the API only after every Telegram chunk is
-- deleted (or there were none). One transaction: shares, registry,
-- nodes, profile and the auth user go together or not at all.
-- Admins are refused here as well as in the API, so no client path
-- can delete an admin account through self-service.
create or replace function public.finalize_account_deletion(p_proof text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_nodes int := 0;
  v_shares int := 0;
begin
  if v_uid is null or not public.hook_proof_ok(p_proof) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if exists (select 1 from public.user_roles
              where user_id = v_uid and role = 'admin') then
    raise exception 'admin_cannot_self_delete' using errcode = '42501';
  end if;
  select email into v_email from auth.users where id = v_uid;

  delete from public.share_links where owner_id = v_uid::text;
  get diagnostics v_shares = row_count;
  delete from public.storage_chunks where user_id = v_uid::text;
  delete from public.upload_parts where user_id = v_uid::text;
  delete from public.vfs_nodes where user_id = v_uid::text;
  get diagnostics v_nodes = row_count;
  delete from public.recovery_codes where user_id = v_uid::text;
  delete from public.activation_attempts where user_id = v_uid;
  delete from public.account_status where user_id = v_uid;
  delete from public.user_roles where user_id = v_uid;
  -- Keep the invite audit trail (status stays 'used'); drop the link
  -- to the deleted person.
  update public.invite_codes set used_by = null where used_by = v_uid;
  -- Legacy Better Auth tables; public."user" cascades session/account.
  if v_email is not null then
    delete from public.verification where identifier = v_email;
  end if;
  delete from public."user" where id = v_uid::text;
  delete from auth.sessions where user_id = v_uid;
  delete from auth.refresh_tokens where user_id = v_uid::text;
  delete from auth.users where id = v_uid;
  return jsonb_build_object('deleted', true, 'nodes', v_nodes, 'shares', v_shares);
end;
$$;
revoke all on function public.finalize_account_deletion(text) from public, anon;
grant execute on function public.finalize_account_deletion(text) to authenticated;

-- Daily metadata backup for the cron: every node + chunk registry
-- row, so the file map can be rebuilt if the database is lost.
-- Deliberately excluded: bot tokens / hook secret (never in the DB),
-- share token hashes (capabilities), recovery code hashes, password
-- hashes, and chunk HMAC signatures (stripped below; a restored
-- registry can be re-trusted as 'backfill' after owner checks, the
-- same route legacy rows already use). Encryption metadata stays:
-- it is a passphrase-wrapped key, useless without the passphrase,
-- and without it encrypted files could never be restored.
create or replace function public.metadata_backup(p_proof text)
returns jsonb language plpgsql security definer set search_path = public stable as $$
declare v jsonb;
begin
  if not public.hook_proof_ok(p_proof) then return null; end if;
  select jsonb_build_object(
    'app', 'luke-cloud',
    'kind', 'metadata-backup',
    'version', 1,
    'generated_at', now(),
    'nodes', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', n.id, 'user_id', n.user_id, 'name', n.name, 'path', n.path,
        'parent_id', n.parent_id, 'size', coalesce(n.size, 0),
        'is_folder', coalesce(n.is_folder, false),
        'telegram_channel_id', n.telegram_channel_id,
        'mime_type', n.mime_type,
        'is_shared', coalesce(n.is_shared, false),
        'is_deleted', coalesce(n.is_deleted, false),
        'deleted_at', n.deleted_at, 'trash_batch', n.trash_batch,
        'raw_ref', case
          when jsonb_typeof(n.raw_ref -> 'chunks') = 'array' then
            jsonb_set(n.raw_ref, '{chunks}', coalesce((
              select jsonb_agg(c - 'signature')
              from jsonb_array_elements(n.raw_ref -> 'chunks') c), '[]'::jsonb))
          else n.raw_ref end)
        order by n.user_id, n.path)
      from public.vfs_nodes n), '[]'::jsonb),
    'storage_chunks', coalesce((
      select jsonb_agg(jsonb_build_object(
        'node_id', sc.node_id, 'user_id', sc.user_id,
        'channel_id', sc.channel_id, 'message_id', sc.message_id,
        'file_id', sc.file_id, 'part_index', sc.part_index,
        'chunk_size', sc.chunk_size, 'source', sc.source,
        'created_at', sc.created_at)
        order by sc.node_id, sc.part_index)
      from public.storage_chunks sc), '[]'::jsonb)
  ) into v;
  return v;
end;
$$;
revoke all on function public.metadata_backup(text) from public;
grant execute on function public.metadata_backup(text) to anon, authenticated;
