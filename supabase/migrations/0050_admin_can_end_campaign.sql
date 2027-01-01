-- 0050 — an administrator can end a campaign even when the Missed Children Report is pending.
--
-- campaign_closure_guard() (migration 0020) refuses to set status = 'closed' while
-- campaigns.missed_children_status = 'pending'. That rule assumes every Area Incharge enters
-- their missed-children list. In practice only one or two of them use the system, so the
-- report can never be completed and the campaign could never be closed.
--
-- The requirement is that the administrator decides when to end a campaign.
-- So the guard now lets an administrator through:
--     if app_user_role() = 'admin' then return new; end if;
--
-- Only the administrator is exempted. A UCMO, district coordinator or Area Incharge still
-- gets the original message — nobody else can close a campaign past the pending report.
-- Nothing is deleted and no stored value is rewritten; only the refusal is relaxed for admin.
--
-- Applied to Supabase project zeqbepueevdnhlvoykvz on 2026-12-31.

create or replace function public.campaign_closure_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  -- An administrator can end a campaign at any time: the missed children report depends on
  -- Area Incharges entering data, and not every Area Incharge uses the system.
  if app_user_role() = 'admin' then
    return new;
  end if;
  if new.status = 'closed' and old.status is distinct from 'closed' and new.missed_children_status = 'pending' then
    raise exception 'Missed Children Report: PENDING. Only an administrator can end the campaign before the missed children list is entered.';
  end if;
  return new;
end;
$$;

-- Verification after applying (each in a rolled-back transaction):
--   as admin  -> update campaigns set status='closed' where id = ...;   -- must succeed
--   as ucmo   -> the same update must still raise the PENDING message
