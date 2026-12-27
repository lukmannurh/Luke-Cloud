alter table public.account_status drop constraint if exists account_status_status_check;
alter table public.account_status add constraint account_status_status_check check (status in ('pending','active','disabled'));
-- Admin role, audit log, and server-checked admin RPCs.
create table if not exists public.user_roles (
  user_id uuid primary key,
  role text not null check (role in ('admin')),
  created_at timestamptz not null default now()
);
alter table public.user_roles enable row level security;

create table if not exists public.admin_audit_log (
  id uuid primary key default gen_random_uuid(),
  admin_id uuid not null,
  action text not null,
  target text,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
alter table public.admin_audit_log enable row level security;
create index if not exists admin_audit_log_created_idx on public.admin_audit_log (created_at desc);

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path to 'public' as $$
  select auth.uid() is not null and exists (
    select 1 from public.user_roles where user_id = auth.uid() and role = 'admin'
  );
$$;
revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated;

create or replace function public.admin_overview(p_proof text)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare v jsonb;
begin
  if not public.is_admin() or not public.hook_proof_ok(p_proof) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'generated_at', now(),
    'users_total', (select count(*) from auth.users),
    'users_active', (select count(*) from public.account_status where status='active'),
    'users_pending', (select count(*) from public.account_status where status='pending'),
    'users_disabled', (select count(*) from public.account_status where status='disabled'),
    'files_total', (select count(*) from public.vfs_nodes where not is_folder and not is_deleted),
    'folders_total', (select count(*) from public.vfs_nodes where is_folder and not is_deleted),
    'storage_bytes', (select coalesce(sum(size),0) from public.vfs_nodes where not is_folder and not is_deleted),
    'trash_total', (select count(*) from public.vfs_nodes where is_deleted),
    'trash_oldest', (select min(deleted_at) from public.vfs_nodes where is_deleted),
    'chunks_total', (select count(*) from public.storage_chunks),
    'share_active', (select count(*) from public.share_links where revoked_at is null and expires_at > now()),
    'invites', (select coalesce(jsonb_object_agg(status, c), '{}'::jsonb) from (
        select case when status='unused' and expires_at <= now() then 'expired' else status end status, count(*) c
        from public.invite_codes group by 1) s),
    'users', (select coalesce(jsonb_agg(u order by u->>'created_at'), '[]'::jsonb) from (
        select jsonb_build_object(
          'id', au.id, 'email', au.email,
          'username', coalesce(au.raw_user_meta_data->>'username', split_part(au.email,'@',1)),
          'status', coalesce(s.status,'pending'),
          'role', coalesce(r.role,'user'),
          'created_at', au.created_at, 'last_sign_in_at', au.last_sign_in_at,
          'files', (select count(*) from public.vfs_nodes n where n.user_id = au.id::text and not n.is_folder and not n.is_deleted),
          'storage_bytes', (select coalesce(sum(n.size),0) from public.vfs_nodes n where n.user_id = au.id::text and not n.is_folder and not n.is_deleted)
        ) u
        from auth.users au
        left join public.account_status s on s.user_id = au.id
        left join public.user_roles r on r.user_id = au.id
      ) x),
    'invite_list', (select coalesce(jsonb_agg(i order by i->>'created_at' desc), '[]'::jsonb) from (
        select jsonb_build_object('id', id, 'label', label,
          'status', case when status='unused' and expires_at <= now() then 'expired' else status end,
          'created_at', created_at, 'expires_at', expires_at, 'used_at', used_at) i
        from public.invite_codes order by created_at desc limit 50) y),
    'recent_uploads', (select coalesce(jsonb_agg(a order by a->>'created_at' desc), '[]'::jsonb) from (
        select jsonb_build_object('node_id', n.id, 'name', n.name, 'size', n.size,
          'owner', coalesce(au.raw_user_meta_data->>'username', n.user_id),
          'created_at', max(c.created_at)) a
        from public.storage_chunks c
        join public.vfs_nodes n on n.id = c.node_id
        left join auth.users au on au.id::text = n.user_id
        group by n.id, n.name, n.size, au.raw_user_meta_data, n.user_id
        order by max(c.created_at) desc limit 10) z),
    'recent_files', (select coalesce(jsonb_agg(f), '[]'::jsonb) from (
        select jsonb_build_object('id', n.id, 'name', n.name, 'size', n.size,
          'is_folder', n.is_folder, 'is_deleted', n.is_deleted,
          'owner', coalesce(au.raw_user_meta_data->>'username', n.user_id)) f
        from public.vfs_nodes n
        left join auth.users au on au.id::text = n.user_id
        order by n.name limit 100) w),
    'audit', (select coalesce(jsonb_agg(a order by a->>'created_at' desc), '[]'::jsonb) from (
        select jsonb_build_object('action', action, 'target', target, 'detail', detail, 'created_at', created_at) a
        from public.admin_audit_log order by created_at desc limit 30) q)
  ) into v;
  return v;
end $$;
revoke all on function public.admin_overview(text) from public, anon;
grant execute on function public.admin_overview(text) to authenticated;

create or replace function public.admin_action(p_proof text, p_action text, p_target text, p_detail jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare v_admin uuid := auth.uid(); v_result jsonb := '{}'::jsonb; v_target uuid;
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

  elsif p_action = 'delete_node_chunks' then
    select coalesce(jsonb_agg(jsonb_build_object(
      'channel_id', channel_id, 'message_id', message_id, 'file_id', file_id)), '[]'::jsonb)
      into v_result
      from public.storage_chunks where node_id = p_target::uuid;
    v_result := jsonb_build_object('chunks', v_result,
      'name', (select name from public.vfs_nodes where id = p_target::uuid));

  elsif p_action = 'delete_node_confirm' then
    delete from public.share_links where node_id = p_target::uuid;
    delete from public.storage_chunks where node_id = p_target::uuid;
    delete from public.vfs_nodes where id = p_target::uuid;
    if not found then raise exception 'node not found'; end if;
    v_result := jsonb_build_object('deleted', true);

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
