-- 0048 — indexes for the columns the pages actually filter on.
--
-- Every page filters by campaign_id (52 call sites) and most also by uc_id (24), team_id or
-- aic_staff_id. Several tables carried a primary-key index only, so once a UC has a full
-- season of data each of those filters becomes a sequential scan. Column list below was
-- checked against information_schema before applying (households has campaign_id but no
-- uc_id; mmp_contacts and schools have uc_id but no campaign_id; campaigns and uc_plans are
-- already keyed on the column that is filtered, so they need nothing).
--
-- Additive only: no column is changed, no row is touched.
-- Applied to Supabase project zeqbepueevdnhlvoykvz on 2026-12-31.

create index if not exists households_campaign_idx            on public.households(campaign_id);
create index if not exists households_campaign_team_idx       on public.households(campaign_id, team_no);
create index if not exists mmp_contacts_uc_idx                on public.mmp_contacts(uc_id);
create index if not exists schools_uc_idx                     on public.schools(uc_id);
create index if not exists supervision_visits_campaign_idx    on public.supervision_visits(campaign_id);
create index if not exists supervision_visits_campaign_team_idx on public.supervision_visits(campaign_id, team_no);
create index if not exists staff_uc_idx                       on public.staff(uc_id);
create index if not exists staff_aic_idx                      on public.staff(aic_staff_id);
create index if not exists staff_designation_idx              on public.staff(designation);
