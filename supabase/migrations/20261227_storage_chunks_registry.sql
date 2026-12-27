-- Luke Cloud chunk registry (2026-12-27 audit fix)
-- raw_ref is client-writable, so it can no longer be the authority for
-- which Telegram chunk belongs to which node. This registry is:
--  * backfilled once from existing raw_ref values (trusted snapshot),
--  * appended by /api/storage/upload via register_storage_chunk, which
--    stores the server HMAC signature of the chunk,
--  * read by download/delete via storage_chunks_for_node.
-- A chunk is served only if it is in this registry for that node
-- (backfill, or upload with a valid server signature) or carries a valid
-- server signature bound to the node owner. Direct table access is
-- denied for anon/authenticated; only the SECURITY DEFINER RPCs below
-- (and the service role) can touch it.

begin;

create table if not exists public.storage_chunks (
  id uuid primary key default gen_random_uuid(),
  node_id uuid not null,
  user_id text not null,
  channel_id text not null,
  message_id bigint,
  file_id text,
  part_index integer not null,
  chunk_size bigint,
  signature text,
  source text not null check (source in ('backfill', 'upload')),
  created_at timestamptz not null default now(),
  unique (node_id, part_index)
);
create unique index if not exists storage_chunks_channel_message_uidx
  on public.storage_chunks (channel_id, message_id)
  where message_id is not null and message_id > 0;
create unique index if not exists storage_chunks_file_id_uidx
  on public.storage_chunks (file_id)
  where file_id is not null;

alter table public.storage_chunks enable row level security;
revoke all on public.storage_chunks from public, anon, authenticated;
-- No policies on purpose: deny-all for anon/authenticated.

-- One-time backfill from the existing (pre-registry) raw_ref snapshot.
insert into public.storage_chunks
  (node_id, user_id, channel_id, message_id, file_id, part_index, chunk_size, source)
select
  n.id,
  n.user_id,
  coalesce(c->>'channelId', n.raw_ref->>'channelId', n.telegram_channel_id),
  nullif(coalesce(c->>'messageId', c->>'message_id'), '')::bigint,
  coalesce(c->>'fileId', c->>'file_id'),
  coalesce((c->>'partIndex')::integer, (ord - 1)::integer),
  nullif(coalesce(c->>'chunkSize', c->>'size'), '')::bigint,
  'backfill'
from public.vfs_nodes n
cross join lateral jsonb_array_elements(
  case when jsonb_typeof(n.raw_ref->'chunks') = 'array'
       then n.raw_ref->'chunks' else '[]'::jsonb end
) with ordinality as t(c, ord)
where coalesce(c->>'channelId', n.raw_ref->>'channelId', n.telegram_channel_id) is not null
  and coalesce(nullif(coalesce(c->>'messageId', c->>'message_id'), '')::bigint, 0) > 0
on conflict do nothing;

-- Called by /api/storage/upload with the uploader's JWT. The row is only
-- trusted later if p_signature verifies server-side, so a direct call by
-- a user with a forged chunk identity gains nothing: the unique indexes
-- also stop claiming a chunk already registered to someone else.
create or replace function public.register_storage_chunk(
  p_node_id uuid,
  p_channel_id text,
  p_message_id bigint,
  p_file_id text,
  p_part_index integer,
  p_chunk_size bigint,
  p_signature text
) returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid text := (auth.uid())::text;
begin
  if v_uid is null then return false; end if;
  if p_channel_id not in (
    '-1004398954359', '-1004359856680', '-1004381141913',
    '-1004477097252', '-1004294207603'
  ) then return false; end if;
  if p_part_index is null or p_part_index < 0 or p_part_index > 100000 then
    return false;
  end if;
  insert into public.storage_chunks
    (node_id, user_id, channel_id, message_id, file_id, part_index, chunk_size, signature, source)
  values
    (p_node_id, v_uid, p_channel_id, p_message_id, p_file_id, p_part_index, p_chunk_size, p_signature, 'upload')
  on conflict do nothing;
  return exists (
    select 1 from public.storage_chunks
    where node_id = p_node_id and user_id = v_uid and part_index = p_part_index
      and channel_id = p_channel_id
      and message_id is not distinct from p_message_id
      and file_id is not distinct from p_file_id
  );
end;
$$;
revoke all on function public.register_storage_chunk(uuid, text, bigint, text, integer, bigint, text) from public;
grant execute on function public.register_storage_chunk(uuid, text, bigint, text, integer, bigint, text) to authenticated;

-- Read path for download/delete. Owner sees own rows; anonymous/shared
-- access only for rows of a node that is shared (same rule as vfs_nodes).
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
  where sc.node_id = p_node_id
    and (
      sc.user_id = (auth.uid())::text
      or exists (
        select 1 from public.vfs_nodes n
        where n.id = sc.node_id
          and n.user_id = sc.user_id
          and (n.is_shared = true or public.is_node_in_shared_folder(n.id))
      )
    )
  order by sc.part_index;
$$;
revoke all on function public.storage_chunks_for_node(uuid) from public;
grant execute on function public.storage_chunks_for_node(uuid) to anon, authenticated;

-- Cleanup after owner deletes a node via /api/storage/delete.
create or replace function public.delete_storage_chunks(p_node_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  delete from public.storage_chunks
  where node_id = p_node_id and user_id = (auth.uid())::text;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke all on function public.delete_storage_chunks(uuid) from public;
grant execute on function public.delete_storage_chunks(uuid) to authenticated;

commit;
