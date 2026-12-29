-- Final-state audit fixes (2026-12-29). Idempotent: safe to re-run.
--
-- Why this file exists: same-day migrations applied in filename order
-- overwrote each other. The 1.8 GB migration (perf) sorts BEFORE the
-- preview/share migration, so the older 500 MB / 200-part limits won;
-- the recovery/trash migration then re-added the public shared-node
-- policy and a storage_chunks_for_node that leaks registry rows for
-- shared nodes without an active-account check. This migration is
-- the single final word on those definitions, plus:
--   * CRITICAL: a disabled account could re-activate itself with an
--     invite code. activate_with_invite / consume_invite_code /
--     mark_account_status now refuse to flip 'disabled' to anything.
--     Only an admin (admin_action set_status) can re-enable.
--   * Admin delete_node works on the whole subtree and returns the
--     registry + raw_ref the API needs to authorize chunks and to
--     skip messages still used by copies outside the subtree.

begin;

-- ---------- account status: disabled is sticky ----------
alter table public.account_status drop constraint if exists account_status_status_check;
alter table public.account_status add constraint account_status_status_check
  check (status in ('pending','active','disabled'));

create or replace function public.activate_with_invite(p_code_hash text, p_ip_hash text)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_status text; v_expires timestamptz; v_confirmed timestamptz;
  v_user_tries int; v_ip_tries int; v_invite uuid;
begin
  if v_uid is null then return 'invalid'; end if;
  insert into public.account_status (user_id,status,source,expires_at)
  values (v_uid,'pending','unknown',now()+interval '7 days')
  on conflict (user_id) do nothing;
  select status, expires_at into v_status, v_expires
    from public.account_status where user_id=v_uid for update;
  if v_status='active' then return 'active'; end if;
  -- Disabled by an admin: never self-activate, never burn the invite.
  if v_status='disabled' then return 'disabled'; end if;
  if v_expires is not null and v_expires <= now() then return 'expired'; end if;
  select email_confirmed_at into v_confirmed from auth.users where id=v_uid;
  if v_confirmed is null then return 'unverified'; end if;
  select count(*) into v_user_tries from public.activation_attempts
   where user_id=v_uid and success=false and created_at > now()-interval '15 minutes';
  select count(*) into v_ip_tries from public.activation_attempts
   where ip_hash=coalesce(p_ip_hash,'') and p_ip_hash<>'' and success=false
     and created_at > now()-interval '15 minutes';
  if v_user_tries >= 5 or v_ip_tries >= 10 then return 'locked'; end if;
  update public.invite_codes
     set status='used', used_by=v_uid, used_at=now()
   where code_hash=p_code_hash and status='unused' and expires_at>now()
  returning id into v_invite;
  insert into public.activation_attempts (user_id, ip_hash, success)
  values (v_uid, coalesce(p_ip_hash,''), v_invite is not null);
  if v_invite is null then return 'invalid'; end if;
  update public.account_status
     set status='active', source='google-invite', activated_at=now(), expires_at=null
   where user_id=v_uid and status='pending';
  return 'active';
end;
$$;
revoke all on function public.activate_with_invite(text,text) from public;
grant execute on function public.activate_with_invite(text,text) to authenticated;

-- Signup-hook invite consumption: same disabled guard, checked
-- BEFORE the invite is burned.
create or replace function public.consume_invite_code(
  p_code_hash text, p_user_id uuid, p_proof text)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if not public.hook_proof_ok(p_proof) then return false; end if;
  if p_user_id is not null and exists (
    select 1 from public.account_status
     where user_id=p_user_id and status='disabled') then
    return false;
  end if;
  update public.invite_codes
     set status='used', used_by=p_user_id, used_at=now()
   where code_hash=p_code_hash and status='unused' and expires_at>now()
  returning id into v_id;
  if v_id is null then return false; end if;
  if p_user_id is not null then
    insert into public.account_status (user_id,status,source,activated_at)
    values (p_user_id,'active','invite',now())
    on conflict (user_id) do update
      set status='active', activated_at=now(), expires_at=null
      where public.account_status.status <> 'disabled';
  end if;
  return true;
end;
$$;
revoke all on function public.consume_invite_code(text,uuid,text) from public;
grant execute on function public.consume_invite_code(text,uuid,text) to anon, authenticated;

create or replace function public.mark_account_status(
  p_user_id uuid, p_status text, p_source text, p_proof text)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if not public.hook_proof_ok(p_proof) then return false; end if;
  if p_user_id is null or p_status not in ('pending','active') then return false; end if;
  insert into public.account_status (user_id, status, source, activated_at, expires_at)
  values (p_user_id, p_status, coalesce(p_source,'hook'),
          case when p_status='active' then now() end,
          case when p_status='pending' then now() + interval '7 days' end)
  on conflict (user_id) do update
    set status = case
          when public.account_status.status in ('active','disabled')
            then public.account_status.status
          else excluded.status end,
        activated_at = coalesce(public.account_status.activated_at, excluded.activated_at),
        expires_at = case when excluded.status='active' then null
                          else public.account_status.expires_at end;
  return true;
end;
$$;
revoke all on function public.mark_account_status(uuid,text,text,text) from public;
grant execute on function public.mark_account_status(uuid,text,text,text) to anon, authenticated;

-- ---------- 1.8 GB / 600-part limits (final) ----------
alter table public.vfs_nodes drop constraint if exists vfs_nodes_size_limit;
alter table public.vfs_nodes add constraint vfs_nodes_size_limit
  check (coalesce(size,0) >= 0 and coalesce(size,0) <= 1932744883);

create or replace function public.reserve_upload_part(
  p_node_id uuid, p_part_index int, p_size bigint)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_uid text := (auth.uid())::text; v_total bigint;
begin
  if v_uid is null or not public.is_active_user(v_uid) then return false; end if;
  if p_size is null or p_size <= 0 or p_size > 4*1024*1024 then return false; end if;
  if p_part_index is null or p_part_index < 0 or p_part_index > 600 then return false; end if;
  perform pg_advisory_xact_lock(hashtext(p_node_id::text));
  if exists (select 1 from public.vfs_nodes where id=p_node_id and user_id<>v_uid) then
    return false;
  end if;
  insert into public.upload_parts (node_id,user_id,part_index,size)
  values (p_node_id,v_uid,p_part_index,p_size)
  on conflict (node_id,part_index) do update
    set size=excluded.size, updated_at=now()
    where public.upload_parts.user_id=excluded.user_id;
  select coalesce(sum(size),0) into v_total from public.upload_parts where node_id=p_node_id;
  if v_total > 1932744883 then
    delete from public.upload_parts where node_id=p_node_id and part_index=p_part_index;
    return false;
  end if;
  return true;
end;
$$;
revoke all on function public.reserve_upload_part(uuid,int,bigint) from public;
grant execute on function public.reserve_upload_part(uuid,int,bigint) to authenticated;

create or replace function public.register_storage_chunk(
  p_node_id uuid, p_channel_id text, p_message_id bigint, p_file_id text,
  p_part_index integer, p_chunk_size bigint, p_signature text)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_uid text := (auth.uid())::text; v_total bigint;
begin
  if v_uid is null or not public.is_active_user(v_uid) then return false; end if;
  if p_channel_id not in ('-1004398954359','-1004359856680','-1004381141913',
                          '-1004477097252','-1004294207603') then return false; end if;
  if p_part_index is null or p_part_index < 0 or p_part_index > 600 then return false; end if;
  if p_chunk_size is null or p_chunk_size <= 0 or p_chunk_size > 4*1024*1024 then return false; end if;
  perform pg_advisory_xact_lock(hashtext(p_node_id::text));
  select coalesce(sum(chunk_size),0) into v_total from public.storage_chunks
   where node_id=p_node_id and part_index<>p_part_index;
  if v_total + p_chunk_size > 1932744883 then return false; end if;
  insert into public.storage_chunks
    (node_id,user_id,channel_id,message_id,file_id,part_index,chunk_size,signature,source)
  values (p_node_id,v_uid,p_channel_id,p_message_id,p_file_id,p_part_index,p_chunk_size,p_signature,'upload')
  on conflict do nothing;
  return exists (select 1 from public.storage_chunks
                  where node_id=p_node_id and user_id=v_uid and part_index=p_part_index
                    and channel_id=p_channel_id
                    and message_id is not distinct from p_message_id
                    and file_id is not distinct from p_file_id);
end;
$$;
revoke all on function public.register_storage_chunk(uuid,text,bigint,text,integer,bigint,text) from public;
grant execute on function public.register_storage_chunk(uuid,text,bigint,text,integer,bigint,text) to authenticated;

-- ---------- chunk registry: owner + active only ----------
-- Trash rows stay readable BY THE OWNER (preview/delete from Trash
-- need them); shared access goes through the proof-gated share RPCs,
-- never through this function or a public policy.
create or replace function public.storage_chunks_for_node(p_node_id uuid)
returns table (part_index integer, channel_id text, message_id bigint,
               file_id text, chunk_size bigint, signature text, source text, user_id text)
language sql security definer set search_path = public stable as $$
  select sc.part_index, sc.channel_id, sc.message_id, sc.file_id,
         sc.chunk_size, sc.signature, sc.source, sc.user_id
    from public.storage_chunks sc
   where sc.node_id=p_node_id
     and sc.user_id=(auth.uid())::text
     and public.is_active_user()
   order by sc.part_index;
$$;
revoke all on function public.storage_chunks_for_node(uuid) from public, anon;
grant execute on function public.storage_chunks_for_node(uuid) to authenticated;

create or replace function public.delete_storage_chunks(p_node_id uuid)
returns integer language plpgsql security definer set search_path = public as $$
declare v_count integer;
begin
  if not public.is_active_user() then return 0; end if;
  delete from public.storage_chunks
   where node_id=p_node_id and user_id=(auth.uid())::text;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke all on function public.delete_storage_chunks(uuid) from public, anon;
grant execute on function public.delete_storage_chunks(uuid) to authenticated;

-- Chunk keys still used outside a set of nodes being deleted
-- (admin subtree delete / account delete copies). Proof-gated.
create or replace function public.used_chunk_keys_excluding(
  p_exclude_nodes uuid[], p_user_id text, p_proof text)
returns table (chunk_key text)
language sql security definer set search_path = public stable as $$
  select distinct coalesce(c->>'channelId', n.raw_ref->>'channelId', n.telegram_channel_id)
         || ':' || coalesce(c->>'messageId', c->>'message_id')
    from public.vfs_nodes n
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(n.raw_ref->'chunks')='array'
           then n.raw_ref->'chunks' else '[]'::jsonb end) c
   where public.hook_proof_ok(p_proof)
     and n.user_id=p_user_id
     and not (n.id = any(coalesce(p_exclude_nodes, '{}'::uuid[])))
     and coalesce(c->>'messageId', c->>'message_id') is not null;
$$;
revoke all on function public.used_chunk_keys_excluding(uuid[],text,text) from public;
grant execute on function public.used_chunk_keys_excluding(uuid[],text,text) to anon, authenticated;

-- ---------- RLS policies + grants (final) ----------
alter table public.vfs_nodes enable row level security;
alter table public."user" enable row level security;
-- The public shared-node SELECT policy must not exist: sharing is a
-- capability token resolved by proof-gated RPCs, not is_shared=true.
drop policy if exists "Allow public read access for shared nodes" on public.vfs_nodes;
drop policy if exists "Allow VFS Operations By user_id" on public.vfs_nodes;
drop policy if exists "Owner manages own vfs nodes" on public.vfs_nodes;
create policy "Owner manages own vfs nodes" on public.vfs_nodes
  for all to authenticated
  using ((auth.uid())::text = user_id and public.is_active_user())
  with check ((auth.uid())::text = user_id and public.is_active_user());

drop policy if exists "Anon can check username availability" on public."user";
drop policy if exists "Authenticated can read user rows for username checks" on public."user";
drop policy if exists "Users can read own profile" on public."user";
drop policy if exists "Users can insert own profile" on public."user";
drop policy if exists "Users can update own profile" on public."user";
create policy "Users can read own profile" on public."user"
  for select to authenticated
  using ((auth.uid())::text = id and public.is_active_user());
create policy "Users can insert own profile" on public."user"
  for insert to authenticated
  with check ((auth.uid())::text = id and public.is_active_user());
create policy "Users can update own profile" on public."user"
  for update to authenticated
  using ((auth.uid())::text = id and public.is_active_user())
  with check ((auth.uid())::text = id and public.is_active_user());

revoke all on public.vfs_nodes from anon;
grant select, insert, update, delete on public.vfs_nodes to authenticated;
revoke all on public."user" from anon;
grant select, insert, update on public."user" to authenticated;
-- Only SECURITY DEFINER internals may call this; no API role needs it.
revoke execute on function public.is_node_in_shared_folder(uuid)
  from public, anon, authenticated;

-- ---------- admin delete_node: whole subtree ----------
-- delete_node_chunks returns every node in the subtree (with raw_ref)
-- plus its registry rows, so the API can authorize each chunk,
-- allowlist channels and skip messages copies still use.
-- delete_node_confirm removes shares/registry/upload parts/nodes for
-- the subtree in one transaction. Other actions unchanged.
create or replace function public.admin_action(
  p_proof text, p_action text, p_target text, p_detail jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare
  v_admin uuid := auth.uid(); v_result jsonb := '{}'::jsonb; v_target uuid;
  v_owner text; v_ids uuid[];
begin
  if not public.is_admin() or not public.hook_proof_ok(p_proof) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if p_action = 'set_status' then
    v_target := p_target::uuid;
    if v_target = v_admin then raise exception 'cannot change own status'; end if;
    if exists (select 1 from public.user_roles where user_id = v_target and role='admin')
       and (p_detail->>'status') <> 'active' then
      raise exception 'cannot disable an admin';
    end if;
    if (p_detail->>'status') not in ('active','disabled') then raise exception 'bad status'; end if;
    insert into public.account_status (user_id, status, source, activated_at)
    values (v_target, p_detail->>'status', 'admin', now())
    on conflict (user_id) do update set status = excluded.status, source = 'admin';
    if (p_detail->>'status') = 'disabled' then
      delete from auth.sessions where user_id = v_target;
      delete from auth.refresh_tokens where user_id = v_target::text;
    end if;
    v_result := jsonb_build_object('status', p_detail->>'status');

  elsif p_action = 'revoke_sessions' then
    v_target := p_target::uuid;
    delete from auth.sessions where user_id = v_target;
    delete from auth.refresh_tokens where user_id = v_target::text;
    v_result := jsonb_build_object('revoked', true);

  elsif p_action = 'invite_create' then
    insert into public.invite_codes (code_hash, label, expires_at)
    values (p_detail->>'code_hash', coalesce(p_detail->>'label','admin'),
            now() + make_interval(days => least(greatest(coalesce((p_detail->>'days')::int,7),1),90)));
    v_result := jsonb_build_object('created', true);

  elsif p_action = 'invite_revoke' then
    update public.invite_codes set status='revoked'
     where id = p_target::uuid and status='unused';
    if not found then raise exception 'invite not revocable'; end if;
    v_result := jsonb_build_object('revoked', true);

  elsif p_action in ('delete_node_chunks', 'delete_node_confirm') then
    v_target := p_target::uuid;
    select user_id into v_owner from public.vfs_nodes where id = v_target;
    if v_owner is null then raise exception 'node not found'; end if;
    with recursive tree as (
      select id from public.vfs_nodes where id = v_target
      union all
      select n.id from public.vfs_nodes n join tree t on n.parent_id = t.id
       where n.user_id = v_owner
    ) select array_agg(id) into v_ids from tree;

    if p_action = 'delete_node_chunks' then
      v_result := jsonb_build_object(
        'name', (select name from public.vfs_nodes where id = v_target),
        'owner_id', v_owner,
        'node_ids', to_jsonb(v_ids),
        'nodes', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', n.id, 'user_id', n.user_id, 'name', n.name,
            'size', coalesce(n.size,0), 'is_folder', coalesce(n.is_folder,false),
            'is_deleted', coalesce(n.is_deleted,false),
            'telegram_channel_id', n.telegram_channel_id,
            'raw_ref', n.raw_ref, 'mime_type', n.mime_type)
            order by n.is_folder asc)
          from public.vfs_nodes n where n.id = any(v_ids)), '[]'::jsonb),
        'registry', coalesce((
          select jsonb_agg(jsonb_build_object(
            'node_id', sc.node_id, 'part_index', sc.part_index,
            'channel_id', sc.channel_id, 'message_id', sc.message_id,
            'file_id', sc.file_id, 'chunk_size', sc.chunk_size,
            'signature', sc.signature, 'source', sc.source,
            'user_id', sc.user_id))
          from public.storage_chunks sc where sc.node_id = any(v_ids)), '[]'::jsonb),
        -- Back-compat flat chunk list for older API builds.
        'chunks', coalesce((
          select jsonb_agg(jsonb_build_object(
            'channel_id', channel_id, 'message_id', message_id, 'file_id', file_id))
          from public.storage_chunks where node_id = any(v_ids)), '[]'::jsonb));
    else
      delete from public.share_links where node_id = any(v_ids);
      delete from public.storage_chunks where node_id = any(v_ids);
      delete from public.upload_parts where node_id = any(v_ids);
      delete from public.vfs_nodes where id = any(v_ids);
      if not found then raise exception 'node not found'; end if;
      v_result := jsonb_build_object('deleted', true, 'nodes', coalesce(array_length(v_ids,1),0));
    end if;

  else
    raise exception 'unknown action';
  end if;

  insert into public.admin_audit_log (admin_id, action, target, detail)
  values (v_admin, p_action, p_target,
          coalesce(p_detail,'{}'::jsonb) - 'code_hash');
  return v_result;
end $$;
revoke all on function public.admin_action(text,text,text,jsonb) from public, anon;
grant execute on function public.admin_action(text,text,text,jsonb) to authenticated;

commit;
