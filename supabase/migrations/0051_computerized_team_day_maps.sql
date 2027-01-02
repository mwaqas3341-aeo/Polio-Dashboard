-- ============================================================
-- 0051 — Computerized (digitized) team day maps
-- ============================================================
-- Today a team route map is only a PHOTO of a hand-drawn sheet:
-- operational-plan.html compresses + rotates the picture and stores it in
-- the private `operational-plans` bucket, and team_day_maps keeps one row
-- per (campaign, team, day) with just `storage_path`. maps.html and the
-- 7MP PDF pages print that photo as-is. Nothing in the database knows
-- where the team starts, the order it walks, which mosque/school/market
-- landmarks it passes, or where the day's boundary runs — that knowledge
-- exists only as handwriting on paper (verified 2027-01-02: AIC No. 3
-- Hafeez Ul Qamar, Fateh Pur Urban, has 15 uploaded photos for mobile
-- teams 15-19 x Days 1-3, and its operational_plans.working_order is
-- mostly '.' — the route order was never typed in).
--
-- This migration adds the COMPUTERIZED version of each such photo, without
-- touching the photo flow (the picture stays the source document and the
-- submission gate in operational_plans_biu is unchanged):
--
--   team_day_maps                      (existing — the hand-drawn photo)
--     └─ team_day_map_digitizations    (one digitization effort/version
--          │                            per team-day photo, with review
--          │                            status and a GeoJSON rendering)
--          └─ team_day_map_features   (the traced pieces: coverage
--                                       boundary, route line, start/end
--                                       stops, landmarks, high-risk areas,
--                                       household blocks, transcribed labels)
--
-- Coordinates are stored twice-tiered on purpose:
--   * `coords`     — image-space, normalised 0..1 over the uploaded photo.
--                This is what tracing over the photo produces today, needs no GPS,
--                and the map always prints exactly over the source sheet.
--   * `geo_coords` — WGS84 [lon, lat], filled in later only when the
--                operator has ground-control points (known GPS for a
--                school/mosque corner, etc.). NULL until then.
-- PostGIS is NOT required by this migration (it is not installed on the
-- project — checked 2027-01-02); a follow-up can add a geometry column
-- populated from geo_coords once georeferencing starts.
--
-- RLS follows the plan tables: plan_team_visible(team_id) for visibility
-- (an AIC only ever sees their own teams), can_enter_data() to digitize,
-- plan_manager() (admin / district_coordinator / ucmo) to approve.
-- Both new tables get audit triggers (0046 policy: every table audited).
--
-- Additive only. Safe to apply before any screen uses it: every existing
-- row in team_day_maps simply gets digitization_status = 'not_started'.
-- ============================================================

-- ---------- 0. mirror of the digitization state on the photo row ----------
-- Existing screens (operational-plan.html badges, maps.html, forms.js desk
-- review) read team_day_maps; this column lets them show "photo only /
-- computerized ✓" without joining the new tables. Maintained by trigger.
alter table team_day_maps
  add column if not exists digitization_status text not null default 'not_started'
  check (digitization_status in ('not_started', 'draft', 'in_review', 'approved', 'rejected', 'needs_redigitize'));
comment on column team_day_maps.digitization_status is
  'Computerized-map state of this photo, mirrored from the current team_day_map_digitizations row by trigger. needs_redigitize when the photo file is replaced after digitization.';

-- ---------- 1. digitizations: one versioned effort per team-day photo ----------
create table if not exists team_day_map_digitizations (
  id uuid primary key default gen_random_uuid(),
  -- the photo this computerized map was traced from. The triple is a real
  -- FK to team_day_maps' unique key, so a digitization can never point at
  -- a team/day whose photo is not (or no longer) uploaded, and it stays
  -- attached to the right campaign row even when a campaign carry-over
  -- reuses the same storage file (0042 copies the path verbatim).
  campaign_id uuid not null,
  team_id uuid not null,
  campaign_day int not null check (campaign_day between 1 and 7),
  team_day_map_id uuid references team_day_maps(id) on delete cascade,
  version int not null default 1 check (version >= 1),
  is_current boolean not null default true,
  status text not null default 'draft'
    check (status in ('draft', 'in_review', 'approved', 'rejected')),
  method text not null default 'manual_trace'
    check (method in ('manual_trace', 'ai_assist', 'gps_survey', 'imported_geojson')),
  -- snapshot of the photo at digitize time. Re-uploading a photo keeps the
  -- same storage_path (upsert), so the path alone cannot prove the traced
  -- photo is still the current file — source_content_hash can.
  source_storage_path text not null,
  source_content_hash text,
  -- the whole computerized map as one GeoJSON FeatureCollection (image-space
  -- coordinates unless coord_space says otherwise) — the rendering/export
  -- source for maps.html, the 7MP sheets and GeoJSON download. The features
  -- table below is the queryable twin of this document.
  geojson jsonb not null default '{"type": "FeatureCollection", "features": []}'::jsonb
    check (jsonb_typeof(geojson) = 'object' and geojson ->> 'type' = 'FeatureCollection'),
  ground_control_points jsonb not null default '[]'::jsonb
    check (jsonb_typeof(ground_control_points) = 'array'),
  coord_space text not null default 'image'
    check (coord_space in ('image', 'wgs84', 'mixed')),
  coverage_area_km2 numeric(12, 4) check (coverage_area_km2 is null or coverage_area_km2 >= 0),
  route_length_km numeric(10, 3) check (route_length_km is null or route_length_km >= 0),
  north_deg numeric(6, 2),
  transcribed_title text,
  notes text,
  digitized_by uuid default auth.uid(),
  digitized_at timestamptz not null default now(),
  reviewed_by uuid,
  reviewed_at timestamptz,
  review_notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (campaign_id, team_id, campaign_day, version),
  foreign key (campaign_id, team_id, campaign_day)
    references team_day_maps(campaign_id, team_id, campaign_day) on delete cascade
);
-- exactly one current version per team-day photo
create unique index if not exists tdm_digitizations_current_idx
  on team_day_map_digitizations (campaign_id, team_id, campaign_day) where is_current;
create index if not exists tdm_digitizations_campaign_idx
  on team_day_map_digitizations (campaign_id, campaign_day);
create index if not exists tdm_digitizations_team_idx
  on team_day_map_digitizations (team_id);
create index if not exists tdm_digitizations_geojson_gin
  on team_day_map_digitizations using gin (geojson);
comment on table team_day_map_digitizations is
  'Computerized (traced/vector) version of one hand-drawn team day-map photo. Versioned; the current version is mirrored onto team_day_maps.digitization_status.';

-- ---------- 2. features: the traced pieces of one digitization ----------
create table if not exists team_day_map_features (
  id uuid primary key default gen_random_uuid(),
  digitization_id uuid not null references team_day_map_digitizations(id) on delete cascade,
  kind text not null
    check (kind in ('coverage_boundary', 'route', 'route_stop', 'landmark',
                    'high_risk_area', 'household_block', 'border', 'label', 'other')),
  -- required for landmarks (see check below); the supervision Field
  -- Validation form verifies mosques, madrassas, schools and markets by name
  landmark_type text
    check (landmark_type is null or landmark_type in
      ('mosque', 'madrassa', 'school', 'market', 'health_facility',
       'fixed_site', 'transit_point', 'dera', 'water_body', 'road', 'other')),
  geom_type text not null check (geom_type in ('point', 'line', 'polygon')),
  -- image-space geometry, normalised 0..1 over the source photo:
  --   point   [[x, y]]
  --   line    [[x, y], ...]            in walking order for routes
  --   polygon [[x, y], ..., [x, y]]    ring closed (first point repeated)
  coords jsonb not null,
  -- same geometry in WGS84 [lon, lat] once georeferenced; null until then
  geo_coords jsonb,
  seq int check (seq is null or seq >= 1),          -- order along the route
  route_role text check (route_role is null or route_role in ('start', 'waypoint', 'end')),
  name_en text,                                      -- transcribed label
  name_ur text,                                      -- as written (Urdu script)
  household_count int check (household_count is null or household_count >= 0),
  child_count int check (child_count is null or child_count >= 0),
  school_id uuid references schools(id) on delete set null,
  mmp_contact_id uuid references mmp_contacts(id) on delete set null,
  style jsonb not null default '{}'::jsonb,         -- stroke/fill/dash overrides for printing
  confidence text not null default 'clear'
    check (confidence in ('clear', 'unclear', 'illegible')),  -- handwriting honesty flag
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (kind <> 'landmark' or landmark_type is not null),
  check (landmark_type is null or kind = 'landmark'),
  check (kind <> 'landmark' or geom_type = 'point'),
  check (kind <> 'route_stop' or route_role is not null),
  check (route_role is null or kind = 'route_stop'),
  check (kind not in ('coverage_boundary', 'high_risk_area', 'household_block') or geom_type = 'polygon'),
  check (kind <> 'route' or geom_type = 'line')
);
create index if not exists tdm_features_digitization_idx
  on team_day_map_features (digitization_id, kind, seq);
create index if not exists tdm_features_school_idx
  on team_day_map_features (school_id) where school_id is not null;
comment on table team_day_map_features is
  'Traced features of a computerized team day map (boundary, route, stops, landmarks, HRP areas, household blocks, labels). coords are image-normalised 0..1; geo_coords WGS84 when georeferenced.';

-- ---------- 3. guards ----------
-- coordinates must be [x, y] number pairs in range; polygon rings closed
create or replace function team_day_map_feature_biu() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  pt jsonb;
  n int;
  parent_status text;
begin
  -- an approved computerized map is locked, like a submitted plan:
  -- its features can only be changed by a plan manager (reopen first)
  select status into parent_status from team_day_map_digitizations where id = new.digitization_id;
  if parent_status = 'approved' and not plan_manager() and auth.uid() is not null then
    raise exception 'This computerized map is approved. Ask your UCMO or administrator to reopen it before editing';
  end if;
  if tg_op = 'UPDATE' and new.digitization_id <> old.digitization_id then
    raise exception 'A map feature cannot be moved to another digitization';
  end if;
  if jsonb_typeof(new.coords) <> 'array' or jsonb_array_length(new.coords) = 0 then
    raise exception 'Map feature coordinates are required';
  end if;
  n := jsonb_array_length(new.coords);
  if new.geom_type = 'point' and n <> 1 then
    raise exception 'A point feature needs exactly one [x, y] coordinate';
  end if;
  if new.geom_type = 'polygon' and n < 4 then
    raise exception 'A polygon needs at least 4 points (a closed ring)';
  end if;
  if new.geom_type = 'polygon' and (new.coords -> 0) is distinct from (new.coords -> -1) then
    raise exception 'A polygon ring must be closed (first point repeated at the end)';
  end if;
  for pt in select value from jsonb_array_elements(new.coords) loop
    if jsonb_typeof(pt) <> 'array' or jsonb_array_length(pt) <> 2
       or (pt ->> 0) is null or (pt ->> 1) is null
       or (pt ->> 0) !~ '^-?[0-9]+(\.[0-9]+)?$' or (pt ->> 1) !~ '^-?[0-9]+(\.[0-9]+)?$' then
      raise exception 'Each map coordinate must be a numeric [x, y] pair';
    end if;
    if (pt ->> 0)::numeric not between 0 and 1 or (pt ->> 1)::numeric not between 0 and 1 then
      raise exception 'Image coordinates must be between 0 and 1 (position on the uploaded photo)';
    end if;
  end loop;
  if new.geo_coords is not null then
    if jsonb_typeof(new.geo_coords) <> 'array' or jsonb_array_length(new.geo_coords) = 0 then
      raise exception 'geo_coords must be an array of [lon, lat] pairs';
    end if;
    for pt in select value from jsonb_array_elements(new.geo_coords) loop
      if jsonb_typeof(pt) <> 'array' or jsonb_array_length(pt) <> 2
         or (pt ->> 0)::numeric not between -180 and 180
         or (pt ->> 1)::numeric not between -90 and 90 then
        raise exception 'geo_coords must be [lon, lat] pairs within WGS84 ranges';
      end if;
    end loop;
  end if;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists team_day_map_features_biu_trg on team_day_map_features;
create trigger team_day_map_features_biu_trg
  before insert or update on team_day_map_features
  for each row execute function team_day_map_feature_biu();

-- same lock for deletions (a separate trigger: NEW is null on DELETE)
create or replace function team_day_map_features_delete_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  parent_status text;
begin
  select status into parent_status from team_day_map_digitizations where id = old.digitization_id;
  if parent_status = 'approved' and not plan_manager() and auth.uid() is not null then
    raise exception 'This computerized map is approved. Ask your UCMO or administrator to reopen it before editing';
  end if;
  return old;
end $$;
drop trigger if exists team_day_map_features_del_trg on team_day_map_features;
create trigger team_day_map_features_del_trg
  before delete on team_day_map_features
  for each row execute function team_day_map_features_delete_guard();

-- approval rules mirror the supervision desk/field checks for route maps
-- (assets/js/forms.js: starting + ending point, movement pattern, landmarks):
-- a computerized map may only be approved with a boundary, a route line,
-- a start and an end stop, and at least one landmark. Only a plan manager
-- (admin / district_coordinator / ucmo) may approve or reopen one.
create or replace function team_day_map_digitizations_biu() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  n_boundary int; n_route int; has_start boolean; has_end boolean; n_landmarks int;
begin
  if tg_op = 'UPDATE' then
    if new.campaign_id <> old.campaign_id or new.team_id <> old.team_id
       or new.campaign_day <> old.campaign_day or new.version <> old.version then
      raise exception 'Campaign, team, day and version of a digitization cannot be changed';
    end if;
    if old.status = 'approved' and new.status <> 'approved' and not plan_manager() and auth.uid() is not null then
      raise exception 'An approved computerized map can only be reopened by a UCMO or administrator';
    end if;
    -- locked while approved, except the system flip of is_current when a
    -- newer version is opened (start_team_day_map_digitization): that update
    -- changes neither the tracing (geojson) nor the workflow status
    if old.status = 'approved' and new.status = 'approved' and not plan_manager() and auth.uid() is not null
       and (new.geojson is distinct from old.geojson
            or new.source_storage_path is distinct from old.source_storage_path
            or new.coverage_area_km2 is distinct from old.coverage_area_km2
            or new.route_length_km is distinct from old.route_length_km) then
      raise exception 'This computerized map is approved. Ask your UCMO or administrator to reopen it before editing';
    end if;
  end if;
  if new.status = 'approved' and (tg_op = 'INSERT' or old.status <> 'approved') then
    if auth.uid() is not null and not plan_manager() then
      raise exception 'Only a UCMO or administrator can approve a computerized map';
    end if;
    select count(*) filter (where kind = 'coverage_boundary'),
           count(*) filter (where kind = 'route'),
           coalesce(bool_or(route_role = 'start'), false),
           coalesce(bool_or(route_role = 'end'), false),
           count(*) filter (where kind = 'landmark')
      into n_boundary, n_route, has_start, has_end, n_landmarks
      from team_day_map_features where digitization_id = new.id;
    if n_boundary = 0 then raise exception 'Cannot approve: trace the coverage boundary first'; end if;
    if n_route = 0 then raise exception 'Cannot approve: trace the route line first'; end if;
    if not has_start then raise exception 'Cannot approve: mark the starting point'; end if;
    if not has_end then raise exception 'Cannot approve: mark the ending point'; end if;
    if n_landmarks = 0 then raise exception 'Cannot approve: mark at least one landmark'; end if;
    new.reviewed_by := coalesce(new.reviewed_by, auth.uid());
    new.reviewed_at := coalesce(new.reviewed_at, now());
  end if;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists team_day_map_digitizations_biu_trg on team_day_map_digitizations;
create trigger team_day_map_digitizations_biu_trg
  before insert or update on team_day_map_digitizations
  for each row execute function team_day_map_digitizations_biu();

-- keep team_day_maps.digitization_status mirroring the CURRENT version.
-- (Updating team_day_maps here does not change its storage_path, so the
-- needs_redigitize trigger below stays silent — no loop.)
create or replace function team_day_map_digitizations_sync() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_status text;
  r record;
begin
  r := case when tg_op = 'DELETE' then old else new end;
  if tg_op = 'DELETE' or r.is_current then
    select status into v_status from team_day_map_digitizations
     where campaign_id = r.campaign_id and team_id = r.team_id
       and campaign_day = r.campaign_day and is_current;
    update team_day_maps
       set digitization_status = coalesce(v_status, 'not_started')
     where campaign_id = r.campaign_id and team_id = r.team_id and campaign_day = r.campaign_day
       and digitization_status is distinct from coalesce(v_status, 'not_started');
  end if;
  return coalesce(new, old);
end $$;
drop trigger if exists team_day_map_digitizations_sync_trg on team_day_map_digitizations;
create trigger team_day_map_digitizations_sync_trg
  after insert or update or delete on team_day_map_digitizations
  for each row execute function team_day_map_digitizations_sync();

-- a replaced photo invalidates the tracing made over the old photo:
-- the approved trace stays as history, but the map needs re-digitizing.
create or replace function team_day_maps_source_changed() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and new.storage_path is distinct from old.storage_path
     and new.digitization_status not in ('not_started', 'needs_redigitize') then
    new.digitization_status := 'needs_redigitize';
  end if;
  return new;
end $$;
drop trigger if exists team_day_maps_source_changed_trg on team_day_maps;
create trigger team_day_maps_source_changed_trg
  before update on team_day_maps
  for each row execute function team_day_maps_source_changed();

-- ---------- 4. start (or resume) digitizing a photo ----------
-- Idempotent: returns the current digitization if one is live, otherwise
-- opens the next version snapshotting the photo's current storage_path.
-- A new version is also opened when the photo was replaced after tracing
-- (digitization_status = 'needs_redigitize').
create or replace function start_team_day_map_digitization(p_campaign uuid, p_team uuid, p_day int)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  m team_day_maps%rowtype;
  cur team_day_map_digitizations%rowtype;
  new_id uuid;
  next_version int;
begin
  if not can_enter_data() then raise exception 'Not allowed'; end if;
  if not plan_team_visible(p_team) then raise exception 'Not allowed'; end if;
  select * into m from team_day_maps
   where campaign_id = p_campaign and team_id = p_team and campaign_day = p_day;
  if not found then
    raise exception 'Upload the hand-drawn Day % map photo first', p_day;
  end if;
  select * into cur from team_day_map_digitizations
   where campaign_id = p_campaign and team_id = p_team and campaign_day = p_day and is_current;
  if found and m.digitization_status <> 'needs_redigitize' then
    return cur.id;
  end if;
  select coalesce(max(version), 0) + 1 into next_version
    from team_day_map_digitizations
   where campaign_id = p_campaign and team_id = p_team and campaign_day = p_day;
  update team_day_map_digitizations set is_current = false
   where campaign_id = p_campaign and team_id = p_team and campaign_day = p_day and is_current;
  insert into team_day_map_digitizations
    (campaign_id, team_id, campaign_day, team_day_map_id, version,
     source_storage_path, digitized_by)
  values
    (p_campaign, p_team, p_day, m.id, next_version, m.storage_path, auth.uid())
  returning id into new_id;
  return new_id;
end $$;
revoke all on function start_team_day_map_digitization(uuid, uuid, int) from public, anon;
grant execute on function start_team_day_map_digitization(uuid, uuid, int) to authenticated;

-- ---------- 5. status view: one row per uploaded team-day photo ----------
create or replace view team_day_map_computerized_status as
select
  m.campaign_id,
  m.team_id,
  m.campaign_day,
  m.storage_path,
  m.digitization_status,
  d.id as digitization_id,
  d.version,
  d.status as digitization_workflow_status,
  d.method,
  d.coord_space,
  d.coverage_area_km2,
  d.route_length_km,
  d.reviewed_at,
  count(f.id) as feature_count,
  count(*) filter (where f.kind = 'landmark') as landmark_count,
  count(*) filter (where f.kind = 'high_risk_area') as high_risk_area_count,
  count(*) filter (where f.kind = 'household_block') as household_block_count,
  coalesce(bool_or(f.kind = 'coverage_boundary'), false) as has_boundary,
  coalesce(bool_or(f.kind = 'route'), false) as has_route,
  coalesce(bool_or(f.route_role = 'start'), false) as has_start_point,
  coalesce(bool_or(f.route_role = 'end'), false) as has_end_point,
  coalesce(bool_or(f.school_id is not null), false) as has_linked_school,
  coalesce(bool_or(f.confidence = 'illegible'), false) as has_illegible_labels
from team_day_maps m
left join team_day_map_digitizations d
  on d.campaign_id = m.campaign_id and d.team_id = m.team_id
 and d.campaign_day = m.campaign_day and d.is_current
left join team_day_map_features f on f.digitization_id = d.id
group by m.campaign_id, m.team_id, m.campaign_day, m.storage_path,
         m.digitization_status, d.id, d.version, d.status, d.method,
         d.coord_space, d.coverage_area_km2, d.route_length_km, d.reviewed_at;
alter view team_day_map_computerized_status set (security_invoker = true);
comment on view team_day_map_computerized_status is
  'Every uploaded team-day hand-map photo with its computerized-map state and feature counts (desk-review evidence).';

-- ---------- 6. RLS (same shape as team_day_maps / operational_plan_pictures) ----------
alter table team_day_map_digitizations enable row level security;
alter table team_day_map_features enable row level security;
drop policy if exists tdmz_select on team_day_map_digitizations;
drop policy if exists tdmz_write on team_day_map_digitizations;
drop policy if exists tdmz_delete on team_day_map_digitizations;
create policy tdmz_select on team_day_map_digitizations for select using (plan_team_visible(team_id));
create policy tdmz_write on team_day_map_digitizations for insert
  with check (can_enter_data() and plan_team_visible(team_id));
create policy tdmz_update on team_day_map_digitizations for update
  using (can_enter_data() and plan_team_visible(team_id))
  with check (can_enter_data() and plan_team_visible(team_id));
create policy tdmz_delete on team_day_map_digitizations for delete
  using (plan_manager() and plan_team_visible(team_id));

drop policy if exists tdmf_select on team_day_map_features;
drop policy if exists tdmf_write on team_day_map_features;
create policy tdmf_select on team_day_map_features for select
  using (exists (select 1 from team_day_map_digitizations d
                  where d.id = digitization_id and plan_team_visible(d.team_id)));
create policy tdmf_write on team_day_map_features for all
  using (can_enter_data() and exists (select 1 from team_day_map_digitizations d
                  where d.id = digitization_id and plan_team_visible(d.team_id)))
  with check (can_enter_data() and exists (select 1 from team_day_map_digitizations d
                  where d.id = digitization_id and plan_team_visible(d.team_id)));

-- ---------- 7. audit triggers (0046: every public table except audit_log) ----------
do $$
declare tbl text;
begin
  for tbl in select unnest(array['team_day_map_digitizations', 'team_day_map_features']) loop
    execute format('drop trigger if exists %I on %I', tbl || '_audit', tbl);
    execute format('create trigger %I after insert or update or delete on %I for each row execute function audit_trigger_fn()', tbl || '_audit', tbl);
  end loop;
end $$;

-- ============================================================
-- Verification after applying (all should behave; wrap writes in a
-- transaction and roll back if testing against live data):
--   select digitization_status, count(*) from team_day_maps group by 1;
--     -> every existing row: not_started
--   select start_team_day_map_digitization(campaign_id, team_id, 1)
--     from team_day_maps limit 1;                       -> a uuid (draft v1)
--   ... same call again                                -> the SAME uuid
--   insert a feature with coords [[1.2, 0.5]]          -> rejected (<> 0..1)
--   insert a polygon whose ring is not closed          -> rejected
--   update the digitization to status='approved' as AIC -> rejected (manager only)
--   as UCMO, approve a digitization with no route      -> rejected
--   update team_day_maps set storage_path = storage_path || '.new'
--     -> digitization_status becomes needs_redigitize
-- AIC No. 3 backfill worklist (see COMPUTERIZED-MAPS-PLAN.md):
--   select t.team_no, m.campaign_day, m.storage_path, m.digitization_status
--     from team_day_maps m
--     join teams t on t.id = m.team_id
--     join staff s on s.id = t.aic_staff_id
--    where s.aic_no = 3 and s.designation = 'aic'
--    order by t.team_no, m.campaign_day, m.updated_at;
-- ============================================================
