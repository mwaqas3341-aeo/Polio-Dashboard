-- 0047 — an account marked login_disabled in Accounts is really disabled.
--
-- Until now profiles.login_disabled was only *displayed* on the Accounts page: nothing read
-- it. A "Disabled" account could still sign in and still write, because every RLS policy is
-- driven by app_user_role() / user_scope_uc_ids() and neither checked it.
--
-- This migration makes the three access helpers treat a disabled profile exactly like a
-- profile that does not exist: app_user_role() returns NULL, user_scope_uc_ids() returns no
-- rows. can_manage() and can_enter_data() both derive from app_user_role(), so every
-- policy that calls them stops granting anything to a disabled account — with no policy
-- rewritten and no table touched. No disabled account exists today, so nothing changes for
-- any current user.
--
-- Applied to Supabase project zeqbepueevdnhlvoykvz on 2026-12-31.

create or replace function public.app_user_role()
returns text
language sql
stable
security definer
set search_path to 'public'
as $$
  select role from profiles where id = auth.uid() and not coalesce(login_disabled, false);
$$;

create or replace function public.user_scope_uc_ids()
returns setof uuid
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare r record;
begin
  select role, uc_id, district_id, login_disabled into r from profiles where id = auth.uid();
  -- a disabled account gets no scope at all, exactly like a missing profile
  if r.role is null or coalesce(r.login_disabled, false) then
    return;
  elsif r.role = 'admin' then
    return query select id from union_councils;
  elsif r.role = 'district_coordinator' then
    return query
      select uc.id from union_councils uc
      join tehsils t on t.id = uc.tehsil_id
      where t.district_id = r.district_id;
  elsif r.role = 'team_member' then
    return;
  else
    return query select r.uc_id where r.uc_id is not null;
  end if;
end;
$$;

-- Verification (run after applying):
--   select app_user_role();  -- for a disabled profile: NULL
--   select count(*) from user_scope_uc_ids();  -- for a disabled profile: 0
