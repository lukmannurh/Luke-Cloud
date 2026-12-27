-- One-time invite codes (2026-12-27).
-- Replaces the shared static SIGNUP_INVITE_CODE: every code is generated
-- by the owner (via Flint), works for exactly one new account, and
-- expires. Only the SHA-256 hash of a code is stored, never plaintext.
-- The before-user-created hook consumes a code through
-- consume_invite_code(), a single atomic UPDATE, so two concurrent
-- signups with the same code cannot both pass.

begin;

create table if not exists public.invite_codes (
  id uuid primary key default gen_random_uuid(),
  code_hash text not null unique,
  label text not null default '',
  status text not null default 'unused'
    check (status in ('unused', 'used', 'revoked')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '7 days'),
  used_by uuid,
  used_at timestamptz
);

alter table public.invite_codes enable row level security;
revoke all on table public.invite_codes from public, anon, authenticated;

-- Verifier for the signup hook. The hook proves itself with
-- sha256(SUPABASE_HOOK_SECRET); only sha256 of that proof is stored,
-- so a database leak does not yield a usable proof, and the public
-- anon key alone cannot burn invite codes through the RPC below.
create table if not exists public.invite_hook_config (
  id integer primary key check (id = 1),
  proof_hash text not null
);

alter table public.invite_hook_config enable row level security;
revoke all on table public.invite_hook_config from public, anon, authenticated;

create or replace function public.consume_invite_code(
  p_code_hash text,
  p_user_id uuid,
  p_proof text
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_expected text;
  v_id uuid;
begin
  select proof_hash into v_expected from public.invite_hook_config where id = 1;
  if v_expected is null
     or encode(sha256(convert_to(coalesce(p_proof, ''), 'UTF8')), 'hex') <> v_expected then
    return false;
  end if;

  update public.invite_codes
     set status = 'used', used_by = p_user_id, used_at = now()
   where code_hash = p_code_hash
     and status = 'unused'
     and expires_at > now()
  returning id into v_id;

  return v_id is not null;
end;
$$;

revoke all on function public.consume_invite_code(text, uuid, text) from public;
grant execute on function public.consume_invite_code(text, uuid, text) to anon, authenticated;

commit;
