-- Recovery codes and trash (2026-12-27).
-- Recovery: one active code per user, only its SHA-256 hash is stored.
-- The code itself is generated server-side with 100 bits of entropy and
-- shown once. Reset consumes the code, sets a bcrypt password hash in
-- auth.users, and revokes all sessions. Five wrong attempts lock the
-- code for 15 minutes.
-- Trash: vfs_nodes gains a batch id so a folder and its contents move
-- to trash and back together. Shared access never includes trashed
-- nodes.

begin;

alter table public.vfs_nodes
  add column if not exists trash_batch uuid;
create index if not exists vfs_nodes_trash_idx
  on public.vfs_nodes (user_id, is_deleted, deleted_at);

-- Shared reads exclude trashed nodes, including through a shared folder.
create or replace function public.is_node_in_shared_folder(node_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
stable
as $$
declare
  current_parent uuid;
  current_is_shared boolean;
  current_is_deleted boolean;
begin
  select parent_id, is_shared, coalesce(is_deleted, false)
    into current_parent, current_is_shared, current_is_deleted
    from public.vfs_nodes where id = node_id;
  if current_is_deleted then
    return false;
  end if;
  if current_is_shared then
    return true;
  end if;
  while current_parent is not null loop
    select parent_id, is_shared, coalesce(is_deleted, false)
      into current_parent, current_is_shared, current_is_deleted
      from public.vfs_nodes where id = current_parent;
    if current_is_deleted then
      return false;
    end if;
    if current_is_shared then
      return true;
    end if;
  end loop;
  return false;
end;
$$;
revoke all on function public.is_node_in_shared_folder(uuid) from public;
grant execute on function public.is_node_in_shared_folder(uuid) to anon, authenticated;

drop policy if exists "Allow public read access for shared nodes" on public.vfs_nodes;
create policy "Allow public read access for shared nodes"
  on public.vfs_nodes for select to anon, authenticated
  using (
    coalesce(is_deleted, false) = false
    and (is_shared = true or public.is_node_in_shared_folder(id))
  );

-- Chunk registry reads also exclude trashed nodes.
create or replace function public.storage_chunks_for_node(p_node_id uuid)
returns table (
  part_index integer,
  channel_id text,
  message_id bigint,
  file_id text,
  chunk_size bigint,
  signature text,
  source text,
  user_id text
)
language sql
security definer
set search_path = public
stable
as $$
  select sc.part_index, sc.channel_id, sc.message_id, sc.file_id,
         sc.chunk_size, sc.signature, sc.source, sc.user_id
  from public.storage_chunks sc
  join public.vfs_nodes n on n.id = sc.node_id and n.user_id = sc.user_id
  where sc.node_id = p_node_id
    and coalesce(n.is_deleted, false) = false
    and (
      sc.user_id = (auth.uid())::text
      or n.is_shared = true
      or public.is_node_in_shared_folder(n.id)
    )
  order by sc.part_index;
$$;
revoke all on function public.storage_chunks_for_node(uuid) from public;
grant execute on function public.storage_chunks_for_node(uuid) to anon, authenticated;

create table if not exists public.recovery_codes (
  user_id text primary key references public."user"(id) on delete cascade,
  code_hash text not null check (code_hash ~ '^[0-9a-f]{64}$'),
  attempts integer not null default 0,
  locked_until timestamptz,
  created_at timestamptz not null default now(),
  last_attempt_at timestamptz
);
alter table public.recovery_codes enable row level security;
revoke all on table public.recovery_codes from public, anon, authenticated;
-- No policies on purpose: only the functions below can touch it.

create or replace function public.set_recovery_code(p_code_hash text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid text := (auth.uid())::text;
begin
  if v_uid is null then return false; end if;
  if p_code_hash is null or p_code_hash !~ '^[0-9a-f]{64}$' then return false; end if;
  if not exists (select 1 from public."user" where id = v_uid) then return false; end if;
  insert into public.recovery_codes (user_id, code_hash, attempts, locked_until, created_at, last_attempt_at)
  values (v_uid, p_code_hash, 0, null, now(), null)
  on conflict (user_id) do update
    set code_hash = excluded.code_hash,
        attempts = 0,
        locked_until = null,
        created_at = now(),
        last_attempt_at = null;
  return true;
end;
$$;
revoke all on function public.set_recovery_code(text) from public;
grant execute on function public.set_recovery_code(text) to authenticated;

create or replace function public.get_recovery_status()
returns table (has_code boolean, created_at timestamptz)
language sql
security definer
set search_path = public
stable
as $$
  select exists (
           select 1 from public.recovery_codes
           where user_id = (auth.uid())::text
         ),
         (select created_at from public.recovery_codes
          where user_id = (auth.uid())::text);
$$;
revoke all on function public.get_recovery_status() from public;
grant execute on function public.get_recovery_status() to authenticated;

create or replace function public.revoke_recovery_code()
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid text := (auth.uid())::text;
  v_count integer;
begin
  if v_uid is null then return false; end if;
  delete from public.recovery_codes where user_id = v_uid;
  get diagnostics v_count = row_count;
  return v_count > 0;
end;
$$;
revoke all on function public.revoke_recovery_code() from public;
grant execute on function public.revoke_recovery_code() to authenticated;

create or replace function public.reset_password_with_recovery(
  p_username text,
  p_code_hash text,
  p_new_password text
)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_uid text;
  v_hash text;
  v_attempts integer;
  v_locked_until timestamptz;
begin
  if p_username is null or p_code_hash is null or p_new_password is null then
    return false;
  end if;
  if length(p_new_password) < 8 or length(p_new_password) > 72 then
    return false;
  end if;
  if p_code_hash !~ '^[0-9a-f]{64}$' then
    return false;
  end if;

  select u.id, rc.code_hash, rc.attempts, rc.locked_until
    into v_uid, v_hash, v_attempts, v_locked_until
    from public."user" u
    join public.recovery_codes rc on rc.user_id = u.id
   where u.username = lower(trim(p_username))
   for update of rc;

  if v_uid is null then
    return false;
  end if;
  if v_locked_until is not null and v_locked_until > now() then
    return false;
  end if;
  if v_locked_until is not null and v_locked_until <= now() then
    v_attempts := 0;
  end if;

  if v_hash <> p_code_hash then
    update public.recovery_codes
       set attempts = v_attempts + 1,
           locked_until = case when v_attempts + 1 >= 5
                               then now() + interval '15 minutes'
                               else null end,
           last_attempt_at = now()
     where user_id = v_uid;
    return false;
  end if;

  delete from public.recovery_codes where user_id = v_uid;

  update auth.users
     set encrypted_password = extensions.crypt(p_new_password, extensions.gen_salt('bf', 10)),
         recovery_token = '',
         recovery_sent_at = null,
         updated_at = now()
   where id = v_uid::uuid;

  delete from auth.sessions where user_id = v_uid::uuid;
  delete from auth.refresh_tokens where user_id = v_uid;

  return true;
end;
$$;
revoke all on function public.reset_password_with_recovery(text, text, text) from public;
grant execute on function public.reset_password_with_recovery(text, text, text) to anon, authenticated;

commit;
