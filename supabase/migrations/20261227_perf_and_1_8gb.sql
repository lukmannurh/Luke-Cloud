-- Performance indexes + 1.8 GB per-file limit (2026-12-27).
--
-- Limit: 1.8 GiB plaintext = 1932735283 bytes, in 3.5 MiB chunks
-- (527 chunks). Server/DB caps allow +9600 bytes on top for the
-- AES-GCM tag overhead of an encrypted max-size file (600 chunks
-- x 16-byte tag), so encryption never makes a legal file illegal.
-- Part index cap rises 200 -> 600 accordingly.
--
-- Indexes: directory listing (user+parent), folder listing
-- (user+is_folder), share revoke/expiry, pending-account expiry,
-- and cleanup sweeps. Redundant single-column indexes whose prefix
-- is covered by a composite (vfs user_id) or that duplicate a
-- unique constraint (username x2) are dropped.

begin;

-- ---------- 1.8 GB limit ----------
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

-- ---------- indexes ----------
create index if not exists vfs_nodes_dir_idx
  on public.vfs_nodes(user_id, parent_id, is_deleted);
create index if not exists vfs_nodes_folder_idx
  on public.vfs_nodes(user_id, is_folder, is_deleted);
create index if not exists share_links_owner_node_idx
  on public.share_links(owner_id, node_id) where revoked_at is null;
create index if not exists share_links_expiry_idx
  on public.share_links(expires_at) where revoked_at is null;
create index if not exists account_status_pending_expiry_idx
  on public.account_status(expires_at) where status = 'pending';
create index if not exists upload_parts_updated_idx
  on public.upload_parts(updated_at);
create index if not exists activation_attempts_created_idx
  on public.activation_attempts(created_at);
create index if not exists vfs_nodes_expired_trash_idx
  on public.vfs_nodes(deleted_at) where coalesce(is_deleted,false) = true;

-- Redundant: prefix covered by vfs_nodes_trash_idx / dir / folder.
drop index if exists public.idx_vfs_nodes_user_id;
-- Redundant: duplicates of the user_username_key unique constraint.
drop index if exists public.idx_user_username;
drop index if exists public.idx_user_username_unique;

commit;
