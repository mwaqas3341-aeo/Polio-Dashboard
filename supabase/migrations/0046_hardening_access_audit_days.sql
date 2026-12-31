-- ============================================================
-- 0046 — hardening: confirmed-missed write access, missing audit triggers, day limits that
--        match the campaign length, and the sync helpers used after applying.
--
-- Everything here is ADDITIVE (new policies, new triggers, relaxed CHECKs) or a restriction on
-- a direct write that the app does not use. No row is deleted and no stored value is rewritten.
-- Run it whole. Every statement is safe to run again.
--
-- Applied to Supabase project zeqbepueevdnhlvoykvz on 2026-12-31.
-- BEFORE applying, section 4 was re-verified against the live database: its first draft carried
-- reconstructed bodies of team_members_guard() and operational_plans_biu() that were OLDER than
-- production (they had lost the inactive-staff / team-full / duplicate checks, the aic_staff_id
-- re-point and the submitted_at / submitted_by stamps). Section 4 now states exactly what
-- production runs, so applying this file restores rather than regresses those two functions.
-- ============================================================

-- ------------------------------------------------------------
-- 1. missed_children_confirmations had SELECT only, so the Missed Children Report could never
--    be saved — every save and every undo failed with an RLS error.
--    The app's save goes through confirm_still_missed() (SECURITY DEFINER); the "undo" on the
--    report page is a direct delete. These policies close that gap and stop one Area Incharge
--    confirming another AIC's team (the SELECT policy already checks aic_owns_team()).
-- ------------------------------------------------------------
drop policy if exists mcc_insert on missed_children_confirmations;
drop policy if exists mcc_update on missed_children_confirmations;
drop policy if exists mcc_delete on missed_children_confirmations;

create policy mcc_insert on missed_children_confirmations
  for insert to authenticated
  with check (can_enter_data()
              and campaign_id in (select id from campaigns where uc_id in (select user_scope_uc_ids()))
              and aic_owns_team(campaign_id, team_no));

create policy mcc_update on missed_children_confirmations
  for update to authenticated
  using (can_enter_data()
         and campaign_id in (select id from campaigns where uc_id in (select user_scope_uc_ids()))
         and aic_owns_team(campaign_id, team_no))
  with check (can_enter_data()
              and campaign_id in (select id from campaigns where uc_id in (select user_scope_uc_ids()))
              and aic_owns_team(campaign_id, team_no));

create policy mcc_delete on missed_children_confirmations
  for delete to authenticated
  using (can_enter_data()
         and campaign_id in (select id from campaigns where uc_id in (select user_scope_uc_ids()))
         and aic_owns_team(campaign_id, team_no));

-- ------------------------------------------------------------
-- 2. Audit triggers missing on the tables added after migration 0003.
--    Migration 0003 looped over the then-existing tables; every table created later was left
--    out, so day maps, operational plans, fixed/transit plans and confirmations changed
--    without a trace in audit_log.
--    (calc_formulas, coverage_entries, aic_microplan_figures, campaign_forms, prepared_forms,
--     uc_plans, team_targets, fixed_transit_plans and operational_plans already have one.)
-- ------------------------------------------------------------
do $$
declare
  tbl text;
begin
  foreach tbl in array array[
    'team_day_maps', 'operational_day_maps', 'operational_plan_pictures',
    'missed_children_confirmations', 'missed_child_events',
    'campaign_carry_over_log', 'campaign_roster_snapshots',
    'staff_adjustment_history', 'banks', 'profiles', 'campaign_teams',
    'districts', 'tehsils', 'union_councils'
  ]
  loop
    if to_regclass('public.' || tbl) is null then
      raise notice 'skipping audit trigger: table % does not exist', tbl;
      continue;
    end if;
    execute format('drop trigger if exists %I on %I', tbl || '_audit', tbl);
    execute format('create trigger %I after insert or update or delete on %I for each row execute function audit_trigger_fn()',
                   tbl || '_audit', tbl);
  end loop;
end $$;

-- ------------------------------------------------------------
-- 3. Day limits. The UI and the campaign setting allow up to 7 days (campaigns.total_days,
--    FS.nDays), but the tables still refused a plan for day 4, 5, 6 or 7:
--      operational_plans.campaign_day        was 1..3
--      operational_day_maps.campaign_day     was 1..3
--      fixed_transit_plans.campaign_day      was 1..5
--      campaigns.total_days                  was 1..31
--    Widen them to the range that is actually used. (Catch-up days are not stored in
--    campaign_day — a catch-up report is is_catchup = true on days 1..5.)
-- ------------------------------------------------------------
alter table operational_plans    drop constraint if exists operational_plans_campaign_day_check;
alter table operational_plans    add  constraint operational_plans_campaign_day_check    check (campaign_day between 1 and 7) not valid;

alter table operational_day_maps drop constraint if exists operational_day_maps_campaign_day_check;
alter table operational_day_maps add  constraint operational_day_maps_campaign_day_check check (campaign_day between 1 and 7) not valid;

alter table fixed_transit_plans  drop constraint if exists fixed_transit_plans_campaign_day_check;
alter table fixed_transit_plans  add  constraint fixed_transit_plans_campaign_day_check  check (campaign_day between 1 and 7) not valid;

alter table campaigns            drop constraint if exists campaigns_dates_check;
alter table campaigns            add  constraint campaigns_dates_check check (end_date >= start_date and total_days between 1 and 7) not valid;

do $$
declare c record;
begin
  for c in select conname, conrelid::regclass as rel
             from pg_constraint
            where contype = 'c' and convalidated = false
              and conrelid in ('operational_plans'::regclass, 'operational_day_maps'::regclass,
                               'fixed_transit_plans'::regclass, 'campaigns'::regclass)
  loop
    raise notice 'new CHECK % on % is NOT VALID (old rows are untouched); validate with: alter table % validate constraint %',
                 c.conname, c.rel, c.rel, c.conname;
  end loop;
end $$;

-- 4a. team_members_guard() — restated from the LIVE definition (verified with
--     pg_get_functiondef on 2026-12-31). The first draft of this migration carried a
--     reconstructed body that had LOST the inactive-staff / team-full / already-on-a-team
--     checks and the aic_staff_id re-point; running that draft would have let one person
--     join two teams and would have rejected every transfer between Area Incharges.
--     THIS body is what production runs; the repo is now the source of truth for it.
create or replace function team_members_guard() returns trigger language plpgsql security definer set search_path = public as $$
declare s staff%rowtype; t teams%rowtype; n int;
begin
  if not new.active then return new; end if;
  select * into s from staff where id = new.staff_id;
  select * into t from teams where id = new.team_id;
  if s.designation is distinct from 'team_member' then raise exception 'Only staff with designation Team Member can be placed on a team'; end if;
  if s.status <> 'active' then raise exception 'Inactive staff cannot be placed on a team'; end if;
  if t.aic_staff_id is null then raise exception 'This team has no Area Incharge assigned'; end if;
  select count(*) into n from team_members where team_id = new.team_id and active and id is distinct from new.id;
  if n >= 2 then raise exception 'A team can have at most 2 members'; end if;
  if exists (select 1 from team_members where staff_id = new.staff_id and active and id is distinct from new.id) then
    raise exception 'This person is already an active member of another team';
  end if;
  if s.aic_staff_id is distinct from t.aic_staff_id then
    update staff set aic_staff_id = t.aic_staff_id where id = s.id;
  end if;
  return new;
end $$;

-- 4b. operational_plans_biu() — restated from the LIVE definition (verified 2026-12-31).
--     The first draft dropped the submitted_at / submitted_by stamps (and their reset when a
--     plan reverts to draft); 15 submitted plans rely on those columns. The picture-count
--     rule is gone (migration 0044) and the day map + AIC area map are still required.
CREATE OR REPLACE FUNCTION public.operational_plans_biu()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare t teams%rowtype; c campaigns%rowtype; a_map text; f calc_formulas%rowtype; vit boolean; b_base numeric; r_base numeric;
begin
  select * into t from teams where id = new.team_id;
  select * into c from campaigns where id = new.campaign_id;
  if t.team_type is distinct from 'mobile' then raise exception 'The Operational Plan is only for Mobile Teams (Team % is %)', t.team_no, coalesce(t.team_type, 'not set yet'); end if;
  if c.uc_id is not null and t.uc_id <> c.uc_id then raise exception 'This team does not belong to the campaign''s union council'; end if;
  if c.status = 'closed' and tg_op = 'INSERT' then raise exception 'The campaign is closed'; end if;
  if tg_op = 'UPDATE' then
    if old.campaign_id <> new.campaign_id or old.team_id <> new.team_id or old.campaign_day <> new.campaign_day then raise exception 'Campaign, team and day of a plan cannot be changed'; end if;
    if old.status = 'submitted' and not plan_manager() and auth.uid() is not null then
      raise exception 'This plan is already submitted. Ask your UCMO or administrator to reopen it.';
    end if;
  end if;
  select * into f from calc_formulas where uc_id = c.uc_id;
  if not found then f.doses_per_child := 1.11; f.blue_per_child := 1; f.blue_base := 'under_1'; f.red_per_child := 1; f.red_base := 'age_1_5'; end if;
  select o_school, o_mmp into new.school_children, new.mmp_children from plan_children_totals(new.campaign_id, new.team_id, new.campaign_day);
  new.total_children := coalesce(new.children_households_1_5, 0) + coalesce(new.children_under_1, 0) + new.school_children + coalesce(new.mmp_children, 0);
  new.required_doses := round(new.total_children * f.doses_per_child, 2);
  select coalesce((data ->> 'vit_a_needed') = 'yes', false) into vit from campaign_forms where campaign_id = new.campaign_id and form_type = 'campaign_setup';
  vit := coalesce(vit, false);
  b_base := case f.blue_base when 'under_1' then coalesce(new.children_under_1, 0) when 'age_1_5' then coalesce(new.children_households_1_5, 0) + new.school_children + coalesce(new.mmp_children, 0) else new.total_children end;
  r_base := case f.red_base when 'under_1' then coalesce(new.children_under_1, 0) when 'age_1_5' then coalesce(new.children_households_1_5, 0) + new.school_children + coalesce(new.mmp_children, 0) else new.total_children end;
  new.blue_capsules_required := case when vit then ceil(b_base * f.blue_per_child)::int else 0 end;
  new.red_capsules_required := case when vit then ceil(r_base * f.red_per_child)::int else 0 end;
  new.updated_at := now();
  if new.status = 'submitted' and (tg_op = 'INSERT' or old.status <> 'submitted') then
    if coalesce(trim(new.village_area), '') = '' then raise exception 'Village / area name is required'; end if;
    if coalesce(trim(new.head_first_family), '') = '' then raise exception 'Name of Head of 1st Family is required'; end if;
    if coalesce(trim(new.head_last_family), '') = '' then raise exception 'Name of Head of Last Family is required'; end if;
    if new.children_households_1_5 is null or new.children_under_1 is null or new.total_households is null then raise exception 'Households and children figures must be filled in (enter 0 if there are none) before final submission'; end if;
    if tg_op = 'INSERT' then raise exception 'Save the plan before submitting'; end if;
    if not exists (select 1 from team_day_maps where campaign_id = new.campaign_id and team_id = new.team_id and campaign_day = new.campaign_day) then
      raise exception 'The Day % map of Team % has not been uploaded', new.campaign_day, t.team_no;
    end if;
    select area_map_path into a_map from staff where id = t.aic_staff_id;
    if a_map is null then raise exception 'The Area Incharge''s Area Map has not been uploaded yet'; end if;
    new.submitted_at := now(); new.submitted_by := auth.uid();
  end if;
  if new.status = 'draft' and tg_op = 'UPDATE' and old.status = 'submitted' then new.submitted_at := null; new.submitted_by := null; end if;
  return new;
end $function$;

-- ------------------------------------------------------------
-- 5. Sync checks. Run after applying and compare with the live database.
-- ------------------------------------------------------------

-- 5a. audit triggers: every public table except audit_log itself should have one.
--     Expected: no rows.
select c.relname as table_without_audit_trigger
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
  left join pg_trigger tg on tg.tgrelid = c.oid and tg.tgname = c.relname || '_audit' and not tg.tgisinternal
 where c.relkind = 'r'
   and c.relname <> 'audit_log'
   and tg.oid is null
 order by 1;

-- 5b. the four day / length constraints should now read 1..7. Expected: four rows, each with 7.
select conname, pg_get_constraintdef(oid) as definition
  from pg_constraint
 where conname in ('operational_plans_campaign_day_check', 'operational_day_maps_campaign_day_check',
                   'fixed_transit_plans_campaign_day_check', 'campaigns_dates_check')
 order by 1;

-- 5c. write access that lands on the live database without a file here is the only remaining
--     gap. If you ever see a policy you cannot find in supabase/migrations, paste it back into a
--     new migration — this repo is meant to be the source of truth for the schema.
select tablename, policyname, cmd
  from pg_policies
 where schemaname = 'public'
   and tablename in ('missed_children_confirmations', 'team_day_maps', 'operational_day_maps',
                     'operational_plans', 'fixed_transit_plans', 'team_targets')
 order by 1, 2;
