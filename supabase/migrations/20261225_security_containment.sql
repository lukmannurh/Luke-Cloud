-- Lukman Cloud security containment (2026-12-25 audit)
-- Closes: vfs_nodes public ALL policy, user table anon read,
-- over-broad table grants, peer_* RPC execute for anon/PUBLIC.

begin;

-- vfs_nodes: owner-only writes/reads + shared read
drop policy if exists "Allow VFS Operations By user_id" on public.vfs_nodes;
create policy "Owner manages own vfs nodes"
  on public.vfs_nodes for all to authenticated
  using ((auth.uid())::text = user_id)
  with check ((auth.uid())::text = user_id);
-- shared SELECT policy ("Allow public read access for shared nodes") is kept.

-- user: own row only; username checks go through RPC below
drop policy if exists "Anon can check username availability" on public."user";
drop policy if exists "Authenticated can read user rows for username checks" on public."user";
create policy "Users can read own profile"
  on public."user" for select to authenticated
  using ((auth.uid())::text = id);

create or replace function public.username_available(p_username text, p_exclude_id text default null)
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select not exists (
    select 1 from public."user"
    where username = lower(p_username)
      and (p_exclude_id is null or id <> p_exclude_id)
  );
$$;
revoke all on function public.username_available(text, text) from public;
grant execute on function public.username_available(text, text) to anon, authenticated;

-- table grants: least privilege (RLS remains the row gate)
revoke all on all tables in schema public from anon, authenticated;
grant select on public.vfs_nodes to anon;
grant select, insert, update, delete on public.vfs_nodes to authenticated;
grant select, insert, update on public."user" to authenticated;
grant select, insert, update, delete on public.storage_nodes to authenticated;
-- account/session/verification: no anon/authenticated grants at all.

-- peer_* functions belong to another system; not callable from the API roles
revoke execute on function public.peer_ack(text, uuid[]) from anon, authenticated, public;
revoke execute on function public.peer_peek(text, integer) from anon, authenticated, public;
revoke execute on function public.peer_post(text, text, text, uuid, uuid, jsonb, uuid) from anon, authenticated, public;
revoke execute on function public.peer_prune(text, integer) from anon, authenticated, public;
revoke execute on function public.peer_pull(text, integer) from anon, authenticated, public;
revoke execute on function public.peer_request_decide(text, text, text, text) from anon, authenticated, public;
revoke execute on function public.peer_request_list(text, text) from anon, authenticated, public;
revoke execute on function public.peer_request_open(text, uuid, uuid, text, jsonb, text) from anon, authenticated, public;
revoke execute on function public.peer_thread(text, uuid, integer) from anon, authenticated, public;
revoke execute on function public.is_node_in_shared_folder(uuid) from public;
grant execute on function public.is_node_in_shared_folder(uuid) to anon, authenticated;

commit;
