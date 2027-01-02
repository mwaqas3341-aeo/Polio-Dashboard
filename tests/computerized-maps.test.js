// Static checks for the computerized (digitized) team day-map schema:
// COMPUTERIZED-MAPS-PLAN.md + supabase/migrations/0051_computerized_team_day_maps.sql.
// The migration itself was smoke-tested against a real PostgreSQL (ephemeral,
// stubbed RLS helpers) when authored; these tests pin its contract so later
// edits cannot silently drop the guards, RLS or audit triggers.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { ROOT } = require("./helpers");

const MIG = "supabase/migrations/0051_computerized_team_day_maps.sql";
const sql = () => fs.readFileSync(path.join(ROOT, MIG), "utf8");
const plan = () => fs.readFileSync(path.join(ROOT, "COMPUTERIZED-MAPS-PLAN.md"), "utf8");

test("the computerized-map migration and plan exist and are numbered after 0050", () => {
  assert.ok(fs.existsSync(path.join(ROOT, MIG)), `${MIG} missing`);
  const nums = fs.readdirSync(path.join(ROOT, "supabase/migrations"))
    .map(f => (/^(\d{4})_/.exec(f) || [])[1]).filter(Boolean).map(Number);
  assert.equal(Math.max(...nums), 51, "0051 should be the latest migration");
  assert.ok(fs.existsSync(path.join(ROOT, "COMPUTERIZED-MAPS-PLAN.md")), "plan doc missing");
});

test("0051 is additive: it digitizes the existing photo row and never drops/changes it", () => {
  const s = sql();
  assert.ok(/alter table team_day_maps\s+add column if not exists digitization_status/.test(s),
    "photo row gains a mirrored digitization_status");
  assert.ok(!/drop table|drop column|delete from team_day_maps|truncate/i.test(s),
    "0051 must not remove the existing photo flow");
  // the submission gate keeps keying off the photo row (team_day_maps), which 0051 leaves intact
  assert.ok(s.includes("references team_day_maps(campaign_id, team_id, campaign_day)"),
    "digitizations must FK to the photo row's unique key");
});

test("0051 has the digitization + feature tables with the tracing vocabulary", () => {
  const s = sql();
  for (const t of ["team_day_map_digitizations", "team_day_map_features"]) {
    assert.ok(s.includes(`create table if not exists ${t}`), `missing table ${t}`);
    assert.ok(new RegExp(`alter table ${t} enable row level security`).test(s), `${t} RLS not enabled`);
    assert.ok(s.includes(`'${t}'`), `${t} missing from the audit-trigger list`);
  }
  for (const kind of ["coverage_boundary", "route", "route_stop", "landmark", "high_risk_area", "household_block", "label"]) {
    assert.ok(s.includes(`'${kind}'`), `feature kind ${kind} missing`);
  }
  for (const lt of ["mosque", "madrassa", "school", "market", "fixed_site", "transit_point"]) {
    assert.ok(s.includes(`'${lt}'`), `landmark type ${lt} missing`);
  }
  assert.ok(/create unique index if not exists tdm_digitizations_current_idx/.test(s),
    "exactly one current digitization version per team-day photo");
});

test("0051 coordinates are image-normalised 0..1 with a WGS84 twin column, no PostGIS needed", () => {
  const s = sql();
  assert.ok(s.includes("coords jsonb not null"), "image-space coords column missing");
  assert.ok(s.includes("geo_coords jsonb"), "WGS84 geo_coords column missing");
  assert.ok(s.includes("not between 0 and 1"), "image coordinate range guard missing");
  assert.ok(s.includes("must be closed (first point repeated"), "polygon ring guard missing");
  assert.ok(!/create extension[^;]*postgis/i.test(s),
    "PostGIS is not installed on the project; the core schema must not require it");
});

test("0051 approval requires boundary + route + start + end + a landmark, by a plan manager", () => {
  const s = sql();
  for (const needle of ["Cannot approve: trace the coverage boundary first",
                        "Cannot approve: trace the route line first",
                        "Cannot approve: mark the starting point",
                        "Cannot approve: mark the ending point",
                        "Cannot approve: mark at least one landmark",
                        "Only a UCMO or administrator can approve a computerized map",
                        "needs_redigitize"]) {
    assert.ok(s.includes(needle), `missing guard: ${needle}`);
  }
});

test("0051 RLS is team-scoped like the plan tables, and starting a tracing is an RPC over a photo", () => {
  const s = sql();
  assert.ok(/create policy tdmz_select on team_day_map_digitizations for select using \(plan_team_visible\(team_id\)\)/.test(s));
  assert.ok(/create policy tdmz_delete on team_day_map_digitizations for delete\s+using \(plan_manager\(\) and plan_team_visible\(team_id\)\)/.test(s));
  assert.ok(s.includes("start_team_day_map_digitization(p_campaign uuid, p_team uuid, p_day int)"));
  assert.ok(s.includes("Upload the hand-drawn Day % map photo first"),
    "digitizing must refuse when no photo is uploaded");
  assert.ok(/alter view team_day_map_computerized_status set \(security_invoker = true\)/.test(s),
    "status view must respect the caller's RLS (security_invoker)");
});

test("the plan documents the live AIC No. 3 worklist the schema was designed around", () => {
  const p = plan();
  for (const needle of ["Hafeez Ul Qamar", "Fateh Pur Urban", "Teams 15", "15 unique photos",
                        "SNID Nov 2026", "carried-over", "ground_control_points", "confidence"]) {
    assert.ok(p.includes(needle), `plan doc missing: ${needle}`);
  }
  assert.ok(/0051/.test(p) && /team_day_map_digitizations/.test(p) && /team_day_map_features/.test(p),
    "plan doc must name the migration and both tables");
});
