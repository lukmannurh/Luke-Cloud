-- Luke Cloud: Google pending activation, capability share links,
-- server-enforced upload totals, scheduled trash purge support,
-- and reconciliation of columns/policies that existed only live.
-- Idempotent where practical; safe to re-run.

begin;

-- ---------- reconcile live-only schema ----------
alter table public.vfs_nodes add column if not exists is_shared boolean default false;
alter table public.vfs_nodes add column if not exists is_deleted boolean default false;
alter table public.vfs_nodes add column if not exists deleted_at timestamp;
alter table public.vfs_nodes add column if not exists mime_type text;
alter table public.vfs_nodes add column if not exists trash_batch uuid;
alter table public."user" add column if not exists username text;
alter table public."user" add column if not exists "displayUsername" text;
create unique index if not exists idx_user_username_unique on public."user"(username) where username is not null;

-- storage_nodes held legacy bot_token values and is unused by the app
-- (0 rows live). Drop it so no token can ever be read through the API.
drop table if exists public.storage_nodes;

-- ---------- account activation ----------
create table if not exists public.account_status (
  user_id uuid primary key,
  status text not null check (status in ('pending','active')),
  source text not null default 'unknown',
  created_at timestamptz not null default now(),
  activated_at timestamptz,
  expires_at timestamptz
);
alter table public.account_status enable row level security;
revoke all on public.account_status from public, anon, authenticated;

create table if not exists public.activation_attempts (
  id bigint generated always as identity primary key,
  user_id uuid not null,
  ip_hash text not null default '',
  success boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists activation_attempts_user_idx on public.activation_attempts(user_id, created_at desc);
create index if not exists activation_attempts_ip_idx on public.activation_attempts(ip_hash, created_at desc);
alter table public.activation_attempts enable row level security;
revoke all on public.activation_attempts from public, anon, authenticated;

-- Everyone who already exists at migration time stays active.
insert into public.account_status (user_id, status, source, activated_at)
select id, 'active', 'preexisting', now() from auth.users
on conflict (user_id) do nothing;

create or replace function public.hook_proof_ok(p_proof text)
returns boolean language sql security definer set search_path = public stable as $$
  select exists (
    select 1 from public.invite_hook_config
    where id = 1
      and proof_hash = encode(sha256(convert_to(coalesce(p_proof,''),'UTF8')),'hex')
  );
$$;
revoke all on function public.hook_proof_ok(text) from public, anon, authenticated;

create or replace function public.is_active_user(p_uid text default (auth.uid())::text)
returns boolean language sql security definer set search_path = public stable as $$
  select p_uid is not null and exists (
    select 1 from public.account_status
    where user_id::text = p_uid and status = 'active'
  );
$$;
revoke all on function public.is_active_user(text) from public;
grant execute on function public.is_active_user(text) to authenticated;

-- Status for the signed-in caller. A missing row means the account was
-- created outside the invite flow: it starts pending (fail closed).
create or replace function public.get_my_account_status()
returns table (status text, expires_at timestamptz)
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then return; end if;
  insert into public.account_status (user_id, status, source, expires_at)
  values (v_uid, 'pending', 'unknown', now() + interval '7 days')
  on conflict (user_id) do nothing;
  return query select a.status, a.expires_at from public.account_status a where a.user_id = v_uid;
end;
$$;
revoke all on function public.get_my_account_status() from public;
grant execute on function public.get_my_account_status() to authenticated;

-- Called only by the signup hook (proof-gated) before the auth user
-- exists, so there is deliberately no FK to auth.users.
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
    set status = case when public.account_status.status='active' then 'active' else excluded.status end,
        activated_at = coalesce(public.account_status.activated_at, excluded.activated_at),
        expires_at = case when excluded.status='active' then null else public.account_status.expires_at end;
  return true;
end;
$$;
revoke all on function public.mark_account_status(uuid,text,text,text) from public;
grant execute on function public.mark_account_status(uuid,text,text,text) to anon, authenticated;

-- Invite consumption also activates, in the same transaction.
create or replace function public.consume_invite_code(
  p_code_hash text, p_user_id uuid, p_proof text)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if not public.hook_proof_ok(p_proof) then return false; end if;
  update public.invite_codes
     set status='used', used_by=p_user_id, used_at=now()
   where code_hash=p_code_hash and status='unused' and expires_at>now()
  returning id into v_id;
  if v_id is null then return false; end if;
  if p_user_id is not null then
    insert into public.account_status (user_id,status,source,activated_at)
    values (p_user_id,'active','invite',now())
    on conflict (user_id) do update set status='active', activated_at=now(), expires_at=null;
  end if;
  return true;
end;
$$;
revoke all on function public.consume_invite_code(text,uuid,text) from public;
grant execute on function public.consume_invite_code(text,uuid,text) to anon, authenticated;

-- Pending (Google) activation: one atomic transaction consumes the
-- invite and flips the status. Idempotent for already-active users.
-- Returns: active | invalid | locked | expired | unverified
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
   where user_id=v_uid;
  return 'active';
end;
$$;
revoke all on function public.activate_with_invite(text,text) from public;
grant execute on function public.activate_with_invite(text,text) to authenticated;

-- ---------- capability share links ----------
create table if not exists public.share_links (
  id uuid primary key default gen_random_uuid(),
  node_id uuid not null references public.vfs_nodes(id) on delete cascade,
  owner_id text not null,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '30 days'),
  revoked_at timestamptz
);
create index if not exists share_links_node_idx on public.share_links(node_id);
alter table public.share_links enable row level security;
revoke all on public.share_links from public, anon, authenticated;

-- Old btoa(id) links are dead: no token, no access.
update public.vfs_nodes set is_shared=false where is_shared=true;

create or replace function public.create_share_link(
  p_node_id uuid, p_token_hash text, p_expires_days int default 30)
returns timestamptz language plpgsql security definer set search_path = public as $$
declare v_uid text := (auth.uid())::text; v_exp timestamptz;
begin
  if v_uid is null or not public.is_active_user(v_uid) then return null; end if;
  if p_token_hash !~ '^[0-9a-f]{64}$' then return null; end if;
  if not exists (select 1 from public.vfs_nodes
                  where id=p_node_id and user_id=v_uid and coalesce(is_deleted,false)=false) then
    return null;
  end if;
  -- Rotating: creating a link revokes every previous link for the node.
  update public.share_links set revoked_at=now()
   where node_id=p_node_id and revoked_at is null;
  v_exp := now() + make_interval(days => least(greatest(coalesce(p_expires_days,30),1),365));
  insert into public.share_links (node_id, owner_id, token_hash, expires_at)
  values (p_node_id, v_uid, p_token_hash, v_exp);
  update public.vfs_nodes set is_shared=true where id=p_node_id;
  return v_exp;
end;
$$;
revoke all on function public.create_share_link(uuid,text,int) from public;
grant execute on function public.create_share_link(uuid,text,int) to authenticated;

-- Revoking a folder also revokes links on everything inside it.
create or replace function public.revoke_share_links(p_node_id uuid)
returns integer language plpgsql security definer set search_path = public as $$
declare v_uid text := (auth.uid())::text; v_count int;
begin
  if v_uid is null or not public.is_active_user(v_uid) then return 0; end if;
  with recursive tree as (
    select id from public.vfs_nodes where id=p_node_id and user_id=v_uid
    union all
    select n.id from public.vfs_nodes n join tree t on n.parent_id=t.id where n.user_id=v_uid
  ), revoked as (
    update public.share_links s set revoked_at=now()
     where s.owner_id=v_uid and s.revoked_at is null and s.node_id in (select id from tree)
    returning s.node_id
  )
  update public.vfs_nodes set is_shared=false
   where user_id=v_uid and id in (select id from tree)
     and not exists (select 1 from public.share_links s
                      where s.node_id=vfs_nodes.id and s.revoked_at is null and s.expires_at>now());
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke all on function public.revoke_share_links(uuid) from public;
grant execute on function public.revoke_share_links(uuid) to authenticated;

-- Minimal public view of a shared node. Never returns raw_ref,
-- user_id, or chunk references. Encryption metadata (wrapped key)
-- is included so a recipient with the passphrase can decrypt.
create or replace function public.get_shared_node(p_token_hash text, p_child_id uuid default null)
returns jsonb language plpgsql security definer set search_path = public stable as $$
declare v_root uuid; v_owner text; v_target uuid; v_result jsonb;
begin
  select s.node_id, s.owner_id into v_root, v_owner
    from public.share_links s
    join public.vfs_nodes n on n.id=s.node_id
   where s.token_hash=p_token_hash and s.revoked_at is null and s.expires_at>now()
     and coalesce(n.is_deleted,false)=false and public.is_active_user(s.owner_id);
  if v_root is null then return null; end if;
  v_target := coalesce(p_child_id, v_root);
  if not exists (
    with recursive tree as (
      select id from public.vfs_nodes where id=v_root
      union all
      select n.id from public.vfs_nodes n join tree t on n.parent_id=t.id
       where n.user_id=v_owner and coalesce(n.is_deleted,false)=false
    ) select 1 from tree where id=v_target
  ) then return null; end if;
  select jsonb_build_object(
    'node', jsonb_build_object(
      'id', n.id, 'name', n.name, 'is_folder', n.is_folder, 'size', n.size,
      'mime_type', n.mime_type, 'parent_id', n.parent_id,
      'encryption', n.raw_ref->'encryption'),
    'children', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id, 'name', c.name, 'is_folder', c.is_folder, 'size', c.size,
        'mime_type', c.mime_type, 'parent_id', c.parent_id,
        'encryption', c.raw_ref->'encryption') order by c.is_folder desc, c.name)
      from public.vfs_nodes c
      where c.parent_id=n.id and c.user_id=v_owner and coalesce(c.is_deleted,false)=false
    ), '[]'::jsonb),
    'root_id', v_root
  ) into v_result
  from public.vfs_nodes n
  where n.id=v_target and n.user_id=v_owner and coalesce(n.is_deleted,false)=false;
  return v_result;
end;
$$;
revoke all on function public.get_shared_node(text,uuid) from public;
grant execute on function public.get_shared_node(text,uuid) to anon, authenticated;

-- Server-only (proof-gated): full node row for a valid share token.
create or replace function public.shared_node_for_download(
  p_token_hash text, p_node_id uuid, p_proof text)
returns table (id uuid, user_id text, name text, size bigint, is_folder boolean,
               is_deleted boolean, telegram_channel_id text, raw_ref jsonb, mime_type text)
language plpgsql security definer set search_path = public stable as $$
declare v_root uuid; v_owner text;
begin
  if not public.hook_proof_ok(p_proof) then return; end if;
  select s.node_id, s.owner_id into v_root, v_owner
    from public.share_links s join public.vfs_nodes n on n.id=s.node_id
   where s.token_hash=p_token_hash and s.revoked_at is null and s.expires_at>now()
     and coalesce(n.is_deleted,false)=false and public.is_active_user(s.owner_id);
  if v_root is null then return; end if;
  return query
  with recursive tree(node_id) as (
    select n.id from public.vfs_nodes n where n.id=v_root
    union all
    select c.id from public.vfs_nodes c join tree t on c.parent_id=t.node_id
     where c.user_id=v_owner and coalesce(c.is_deleted,false)=false
  )
  select n.id, n.user_id, n.name, n.size, n.is_folder, coalesce(n.is_deleted,false),
         n.telegram_channel_id, n.raw_ref, n.mime_type
    from public.vfs_nodes n
   where n.id=p_node_id and n.id in (select tree.node_id from tree)
     and coalesce(n.is_deleted,false)=false;
end;
$$;
revoke all on function public.shared_node_for_download(text,uuid,text) from public;
grant execute on function public.shared_node_for_download(text,uuid,text) to anon, authenticated;

create or replace function public.storage_chunks_for_share(
  p_token_hash text, p_node_id uuid, p_proof text)
returns table (part_index integer, channel_id text, message_id bigint,
               file_id text, chunk_size bigint, signature text, source text, user_id text)
language plpgsql security definer set search_path = public stable as $$
begin
  if not public.hook_proof_ok(p_proof) then return; end if;
  if not exists (select 1 from public.shared_node_for_download(p_token_hash,p_node_id,p_proof)) then
    return;
  end if;
  return query select sc.part_index, sc.channel_id, sc.message_id, sc.file_id,
                      sc.chunk_size, sc.signature, sc.source, sc.user_id
                 from public.storage_chunks sc where sc.node_id=p_node_id
                order by sc.part_index;
end;
$$;
revoke all on function public.storage_chunks_for_share(text,uuid,text) from public;
grant execute on function public.storage_chunks_for_share(text,uuid,text) to anon, authenticated;


-- Server-only (proof-gated): owner node row for range streaming.
create or replace function public.node_for_stream(p_node_id uuid, p_user_id text, p_proof text)
returns table (id uuid, user_id text, name text, size bigint, is_folder boolean,
               is_deleted boolean, telegram_channel_id text, raw_ref jsonb, mime_type text)
language sql security definer set search_path = public stable as $$
  select n.id, n.user_id, n.name, n.size, n.is_folder, coalesce(n.is_deleted,false),
         n.telegram_channel_id, n.raw_ref, n.mime_type
    from public.vfs_nodes n
   where public.hook_proof_ok(p_proof) and n.id=p_node_id and n.user_id=p_user_id
     and public.is_active_user(p_user_id);
$$;
revoke all on function public.node_for_stream(uuid,text,text) from public;
grant execute on function public.node_for_stream(uuid,text,text) to anon, authenticated;

-- ---------- upload totals enforced server-side ----------
create table if not exists public.upload_parts (
  node_id uuid not null,
  user_id text not null,
  part_index integer not null,
  size bigint not null,
  updated_at timestamptz not null default now(),
  primary key (node_id, part_index)
);
alter table public.upload_parts enable row level security;
revoke all on public.upload_parts from public, anon, authenticated;

create or replace function public.reserve_upload_part(
  p_node_id uuid, p_part_index int, p_size bigint)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_uid text := (auth.uid())::text; v_total bigint;
begin
  if v_uid is null or not public.is_active_user(v_uid) then return false; end if;
  if p_size is null or p_size <= 0 or p_size > 4*1024*1024 then return false; end if;
  if p_part_index is null or p_part_index < 0 or p_part_index > 200 then return false; end if;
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
  if v_total > 500*1024*1024 then
    delete from public.upload_parts where node_id=p_node_id and part_index=p_part_index;
    return false;
  end if;
  return true;
end;
$$;
revoke all on function public.reserve_upload_part(uuid,int,bigint) from public;
grant execute on function public.reserve_upload_part(uuid,int,bigint) to authenticated;

do $$ begin
  alter table public.vfs_nodes add constraint vfs_nodes_size_limit
    check (coalesce(size,0) >= 0 and coalesce(size,0) <= 500*1024*1024);
exception when duplicate_object then null; end $$;

-- ---------- existing RPCs: active users only ----------
create or replace function public.register_storage_chunk(
  p_node_id uuid, p_channel_id text, p_message_id bigint, p_file_id text,
  p_part_index integer, p_chunk_size bigint, p_signature text)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_uid text := (auth.uid())::text; v_total bigint;
begin
  if v_uid is null or not public.is_active_user(v_uid) then return false; end if;
  if p_channel_id not in ('-1004398954359','-1004359856680','-1004381141913',
                          '-1004477097252','-1004294207603') then return false; end if;
  if p_part_index is null or p_part_index < 0 or p_part_index > 200 then return false; end if;
  if p_chunk_size is null or p_chunk_size <= 0 or p_chunk_size > 4*1024*1024 then return false; end if;
  perform pg_advisory_xact_lock(hashtext(p_node_id::text));
  select coalesce(sum(chunk_size),0) into v_total from public.storage_chunks
   where node_id=p_node_id and part_index<>p_part_index;
  if v_total + p_chunk_size > 500*1024*1024 then return false; end if;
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

-- Owner-only now; shared access goes through the proof-gated RPC.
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
revoke all on function public.storage_chunks_for_node(uuid) from public;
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
revoke all on function public.delete_storage_chunks(uuid) from public;
grant execute on function public.delete_storage_chunks(uuid) to authenticated;

create or replace function public.set_recovery_code(p_code_hash text)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_uid text := (auth.uid())::text;
begin
  if v_uid is null or not public.is_active_user(v_uid) then return false; end if;
  if p_code_hash is null or p_code_hash !~ '^[0-9a-f]{64}$' then return false; end if;
  if not exists (select 1 from public."user" where id=v_uid) then return false; end if;
  insert into public.recovery_codes (user_id,code_hash,attempts,locked_until,created_at,last_attempt_at)
  values (v_uid,p_code_hash,0,null,now(),null)
  on conflict (user_id) do update set code_hash=excluded.code_hash, attempts=0,
    locked_until=null, created_at=now(), last_attempt_at=null;
  return true;
end;
$$;
revoke all on function public.set_recovery_code(text) from public;
grant execute on function public.set_recovery_code(text) to authenticated;

create or replace function public.get_recovery_status()
returns table (has_code boolean, created_at timestamptz)
language sql security definer set search_path = public stable as $$
  select public.is_active_user() and exists (
           select 1 from public.recovery_codes where user_id=(auth.uid())::text),
         (select created_at from public.recovery_codes where user_id=(auth.uid())::text);
$$;
revoke all on function public.get_recovery_status() from public;
grant execute on function public.get_recovery_status() to authenticated;

create or replace function public.revoke_recovery_code()
returns boolean language plpgsql security definer set search_path = public as $$
declare v_count integer;
begin
  if not public.is_active_user() then return false; end if;
  delete from public.recovery_codes where user_id=(auth.uid())::text;
  get diagnostics v_count = row_count;
  return v_count > 0;
end;
$$;
revoke all on function public.revoke_recovery_code() from public;
grant execute on function public.revoke_recovery_code() to authenticated;


-- Recovery reset only for active accounts (pending Google has none).
create or replace function public.reset_password_with_recovery(
  p_username text, p_code_hash text, p_new_password text)
returns boolean language plpgsql security definer set search_path = public, extensions as $$
declare v_uid text; v_hash text; v_attempts integer; v_locked_until timestamptz;
begin
  if p_username is null or p_code_hash is null or p_new_password is null then return false; end if;
  if length(p_new_password) < 8 or length(p_new_password) > 72 then return false; end if;
  if p_code_hash !~ '^[0-9a-f]{64}$' then return false; end if;
  select u.id, rc.code_hash, rc.attempts, rc.locked_until
    into v_uid, v_hash, v_attempts, v_locked_until
    from public."user" u
    join public.recovery_codes rc on rc.user_id = u.id
    join public.account_status a on a.user_id::text = u.id and a.status='active'
   where u.username = lower(trim(p_username))
   for update of rc;
  if v_uid is null then return false; end if;
  if v_locked_until is not null and v_locked_until > now() then return false; end if;
  if v_locked_until is not null and v_locked_until <= now() then v_attempts := 0; end if;
  if v_hash <> p_code_hash then
    update public.recovery_codes
       set attempts = v_attempts + 1,
           locked_until = case when v_attempts + 1 >= 5 then now() + interval '15 minutes' else null end,
           last_attempt_at = now()
     where user_id = v_uid;
    return false;
  end if;
  delete from public.recovery_codes where user_id = v_uid;
  update auth.users
     set encrypted_password = crypt(p_new_password, gen_salt('bf')),
         recovery_token = '', recovery_sent_at = null, updated_at = now()
   where id = v_uid::uuid;
  delete from auth.sessions where user_id = v_uid::uuid;
  delete from auth.refresh_tokens where user_id = v_uid;
  return true;
end;
$$;
revoke all on function public.reset_password_with_recovery(text,text,text) from public;
grant execute on function public.reset_password_with_recovery(text,text,text) to anon, authenticated;

-- ---------- scheduled purge / cleanup (proof-gated, server cron) ----------
create or replace function public.list_expired_trash(p_proof text, p_limit int default 50)
returns table (id uuid, user_id text, is_folder boolean,
               telegram_channel_id text, raw_ref jsonb)
language sql security definer set search_path = public stable as $$
  select n.id, n.user_id, n.is_folder, n.telegram_channel_id, n.raw_ref
    from public.vfs_nodes n
   where public.hook_proof_ok(p_proof)
     and coalesce(n.is_deleted,false)=true
     and n.deleted_at is not null
     and n.deleted_at < now() - interval '30 days'
   order by n.is_folder asc, n.deleted_at asc
   limit least(greatest(coalesce(p_limit,50),1),200);
$$;
revoke all on function public.list_expired_trash(text,int) from public;
grant execute on function public.list_expired_trash(text,int) to anon, authenticated;

create or replace function public.storage_chunks_for_purge(p_node_id uuid, p_proof text)
returns table (part_index integer, channel_id text, message_id bigint,
               file_id text, chunk_size bigint, signature text, source text, user_id text)
language sql security definer set search_path = public stable as $$
  select sc.part_index, sc.channel_id, sc.message_id, sc.file_id,
         sc.chunk_size, sc.signature, sc.source, sc.user_id
    from public.storage_chunks sc
   where public.hook_proof_ok(p_proof) and sc.node_id=p_node_id
   order by sc.part_index;
$$;
revoke all on function public.storage_chunks_for_purge(uuid,text) from public;
grant execute on function public.storage_chunks_for_purge(uuid,text) to anon, authenticated;

create or replace function public.delete_purged_node(p_node_id uuid, p_proof text)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_count int;
begin
  if not public.hook_proof_ok(p_proof) then return false; end if;
  delete from public.vfs_nodes
   where id=p_node_id and coalesce(is_deleted,false)=true
     and deleted_at < now() - interval '30 days';
  get diagnostics v_count = row_count;
  if v_count=0 then return false; end if;
  delete from public.storage_chunks where node_id=p_node_id;
  delete from public.upload_parts where node_id=p_node_id;
  return true;
end;
$$;
revoke all on function public.delete_purged_node(uuid,text) from public;
grant execute on function public.delete_purged_node(uuid,text) to anon, authenticated;

create or replace function public.cleanup_expired(p_proof text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_pending int := 0; v_shares int := 0;
begin
  if not public.hook_proof_ok(p_proof) then return null; end if;
  -- Pending accounts that never activated within 7 days are removed.
  with gone as (
    delete from public.account_status
     where status='pending' and expires_at is not null and expires_at <= now()
    returning user_id
  ), del_auth as (
    delete from auth.users where id in (select user_id from gone) returning id
  ) select count(*) into v_pending from del_auth;
  with expired as (
    update public.share_links set revoked_at=now()
     where revoked_at is null and expires_at <= now() returning node_id
  ) select count(*) into v_shares from expired;
  update public.vfs_nodes n set is_shared=false
   where n.is_shared=true and not exists (
     select 1 from public.share_links s
      where s.node_id=n.id and s.revoked_at is null and s.expires_at>now());
  delete from public.activation_attempts where created_at < now()-interval '30 days';
  delete from public.upload_parts where updated_at < now()-interval '30 days';
  return jsonb_build_object('pending_removed', v_pending, 'shares_expired', v_shares);
end;
$$;
revoke all on function public.cleanup_expired(text) from public;
grant execute on function public.cleanup_expired(text) to anon, authenticated;


-- Chunk keys still referenced by nodes that are NOT being purged
-- (copies share chunks; purging must not break a live copy).
create or replace function public.used_chunk_keys(p_exclude_node uuid, p_user_id text, p_proof text)
returns table (chunk_key text)
language sql security definer set search_path = public stable as $$
  select distinct coalesce(c->>'channelId', n.raw_ref->>'channelId', n.telegram_channel_id)
         || ':' || coalesce(c->>'messageId', c->>'message_id')
    from public.vfs_nodes n
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(n.raw_ref->'chunks')='array'
           then n.raw_ref->'chunks' else '[]'::jsonb end) c
   where public.hook_proof_ok(p_proof)
     and n.user_id=p_user_id and n.id<>p_exclude_node
     and not (coalesce(n.is_deleted,false)=true
              and n.deleted_at < now() - interval '30 days');
$$;
revoke all on function public.used_chunk_keys(uuid,text,text) from public;
grant execute on function public.used_chunk_keys(uuid,text,text) to anon, authenticated;

-- ---------- RLS: active owner only; anon sees nothing ----------
drop policy if exists "Allow public read access for shared nodes" on public.vfs_nodes;
drop policy if exists "Owner manages own vfs nodes" on public.vfs_nodes;
create policy "Owner manages own vfs nodes" on public.vfs_nodes
  for all to authenticated
  using ((auth.uid())::text = user_id and public.is_active_user())
  with check ((auth.uid())::text = user_id and public.is_active_user());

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
revoke execute on function public.is_node_in_shared_folder(uuid) from public, anon, authenticated;

commit;
