# Polio Campaign Management Dashboard

Production dashboard for planning and reporting Polio (NID/SNID) campaigns —
built for the Layyah district school education department, Area Incharge
workflow. Static frontend on GitHub Pages, Supabase for auth/database.

**Live Supabase project:** `zeqbepueevdnhlvoykvz` ("Polio Dash Board Management")

## Why it's built this way

The source reference material (5 campaign workbooks — school lists, MMP/CNIC
contact lists, house registration, missed-children carry-forward, and the
"During Campaign" working file) showed that almost the entire planning
package is **one calculation chain**: four registers feed a single per
team-per-day roll-up, and everything else (operational plan, logistics,
area summary) is a pure derivation of that roll-up, joined on
**team no. + campaign day**.

This app keeps that same shape:

```
INPUTS you actually type in:
  Schools (pages/schools.html)          → school_assignments
  MMP / CNIC contacts (pages/mmp.html)  → mmp_assignments
  House registration (pages/households.html)
  Missed children (pages/missed-children.html)

AUTO-GENERATED (no re-typing, ever):
  Team day plan (pages/team-targets.html → "Reference" panel)
                                         ← a SQL VIEW (`team_day_plan`) that
                                            joins the four inputs above by
                                            team_no + campaign_day, the same
                                            way "Team Micro Plan Summaries"
                                            was built with SUMIFS in the
                                            source spreadsheets. Vaccine
                                            doses use the 1.11× wastage
                                            factor found in the source file.

DURING THE CAMPAIGN:
  Daily reports / 2A form (pages/reporting.html) — field actuals,
  recorded against the plan above.
```

See `Polio_Dashboard_Requirement_Map.md` (shared separately) for the full
sheet-by-sheet breakdown this was derived from, including four open
questions that still need your sign-off (a broken formula in the source
file, inconsistent capsule labeling, the missing DDM card template/PDFs,
and whether the Google Form and 2A form are both live data-entry channels).

## Project structure

The app is a static site: one shell (`assets/js/nav.js` + `assets/js/context.js`), one
design system (`assets/css/app.css` + `assets/js/ui.js` + `assets/js/kit.js`) and one page
per screen. The menu is **five destinations** — Today · Campaign · Plan · Team · Reports —
filtered by the signed-in role; the sidebar and the campaign/day context bar are drawn by
`renderSidebar()`, so every page starts scoped to the same campaign.

```
index.html                   Login (CNIC or email + password, Supabase Auth)
setup-profile.html           First-login profile setup (step 1 of 2)
dashboard.html               Today — what needs doing now, by role
pages/
  campaigns.html               Campaign list, create/edit, dates and days, status, copy-forward, closed rosters
  area-summary.html            Area-level grand totals + missed children + field performance
  formulas.html                Calculation formulas (vaccine doses, Vitamin A capsules) per union council
  plan-setup.html              Plan questionnaire — one team at a time; the gate that unlocks the registers
  schools.html                 School register + campaign team/day assignment (table-first, drawer forms)
  mmp.html                     MMP / CNIC contact register + campaign assignment
  households.html              Door-to-door household census
  missed-children.html         Missed-children register + carry-forward
  team-targets.html            Team targets + the collapsible "register totals" reference panel
  operational-plan.html        Operational plan: teams, days, pictures, day maps, MMP list
  fixed-transit-plan.html      Fixed & transit team day plans
  logistics.html               Logistic plan, driven by the team targets
  microplan.html               Official "New Polio Microplan format 2026" sheets (Urdu, A4 landscape)
  maps.html                    UC map, AIC area maps and route maps for printing
  digitize-map.html            Computerize a hand-drawn team map: uploaded photo (left) beside the coloured computerized map (right). Auto-convert builds the whole map from the photo — no tracing — with click-to-refine kept for fixes
  download-micro-plan.html     Pre-campaign downloads (AIC summary, maps, micro plans)
  supervision-forms.html       Desk review, field validation, tour plan + supervision visits (4 tabs)
  uc-forms.html                UC summary and social mobilisation plan
  reporting.html               Daily reporting (2A)
  reporting-history.html       Previously prepared 2A forms
  report-2b.html               UC 2B form, built from the AIC 2A reports
  staff.html                   Staff, Area Incharges, teams, CNIC pictures
  accounts.html                Login accounts (create / reset / disable)
  pdf-downloads.html           PDF downloads (team lists, CNIC lists, 2A packs)
  audit-log.html               Read-only view of the DB-level audit trail
  change-password.html         Forced first-login password change (no shell — no session yet)
assets/
  css/app.css                  Design tokens + the whole component set (shell, context bar, cards, buttons,
                               fields, tables, pills, stats, flow ribbon, toast, dialog, drawer, responsive, print)
  css/pages/<page>.css         The few styles a single page still needs (moved out of inline <style> blocks)
  css/style.css                Legacy tokens kept so old class names keep working
  css/forms.css                The printed A4 sheets — do not edit layout (2A / 2B / microplan / UC summary)
  js/nav.js                    The shell: role-filtered menu, sidebar, context bar mount, plan gate, flow ribbon
  js/context.js                PDC — remembers the campaign / UC / day (localStorage + ?campaign=&day=)
  js/ui.js                     UI.toast / confirm / modal / drawer / busy / skeleton / empty / error + error copy
  js/kit.js                    K.h / field / select / table / card / stat / pill / toolbar / btn (accessible builders)
  js/config.js                 Public Supabase URL + anon key
  js/supabaseClient.js         Client init + auth helpers
  js/validators.js             CNIC / mobile / IBAN (mod-97) validators, wallet and team-type lists
  js/forms.js                  Shared planning loaders and the official sheet builders
  js/pdfx.js                   PDF helpers (html2pdf, jsPDF)
  js/export.js                 Shared Excel export (SheetJS)
  js/cnicpdf.js                CNIC PDF layout (A4, cards at 85.6x54 mm; two teams of two fit one page)
  js/autoconvert.js            AutoConvert — reads a hand-drawn team-map photo (threshold, colour masks, morphology,
                               contours, skeleton/Dijkstra route, OCR via tesseract.js) and emits the
                               team_day_map_features rows itself, as an `ai_assist` draft; no manual tracing required
supabase/migrations/           Schema, applied in order (0001 … 0046)
tests/                         node --test (glob unquoted — Node 20 cannot expand a quoted --test glob)
```

## Database

Tables, views and helper functions, all with RLS enabled and
role/UC-scoped as of migration `0004`. Schema in `supabase/migrations/`,
applied in order:

- `0001_initial_schema.sql` — the 19 base tables + `team_day_plan` (the core auto-generated roll-up)
- `0002_logistics_and_area_summary_views.sql` — `logistic_plan`, `area_incharge_summary`, `missed_children_status`
- `0003_audit_log_triggers.sql` — DB-level triggers that write to `audit_log` on every insert/update/delete to the operational tables (not app code — can't be bypassed)
- `0004_role_and_uc_scoped_rls.sql` — replaces the "any authenticated user" baseline policies with real scoping (see below)
- `0005_fix_helper_function_search_path.sql` — security-lint fix for the new helper functions
- `0006_ddm_cards_unique_constraint.sql` — one DDM card per team/day/campaign, enforced at the DB level
- `0007_team_member_cnic_photos_and_numbering.sql` — adds `team_members.member_no` and `staff.cnic_pic_front_path`/`cnic_pic_back_path`
- `0008_staff_documents_storage_bucket.sql` — private Storage bucket for CNIC photos, scoped by UC via the object path
- `0009_team_targets_table.sql` — adds `team_targets` (the AIC's manually-set plan numbers) and rebuilds `logistic_plan`/`area_incharge_summary` to roll up from it instead of the auto-computed register totals
- `0010_include_school_and_mmp_in_targets.sql` — fixes a real gap: the register-totals reference never included MMP/HRMP counts, only School list + House registration. `team_targets` now has explicit `target_school_children`/`target_household_children`/`target_mmp_children` columns that always sum to `target_children` (a generated column), so none of the three can be silently left out

Phase 1 (Campaign Details + Staff Management), applied in order after `0010`:

- `0011_payment_details_and_member_history.sql` — payment wallet number/type and IBAN on staff; member start/end dates and reasons
- `0012_lock_role_escalation.sql` — closes a hole where any signed-in user could make themselves admin; only an admin can grant roles
- `0013_staff_hierarchy.sql` — designations (UCMO, AIC, team member, driver), AIC numbers, driver-to-AIC link, 2 members per team, one active team per person
- `0014_phase1_staff_banking_adjustments.sql` — `banks` list, IBAN checksum, bank/IBAN match, father name, staff statuses, AIC numbers 1–20, append-only `staff_adjustment_history`, `adjust_team_member()` (leave / reserve / transfer / replace / swap)
- `0015_team_type_mobile.sql` — team types are exactly fixed, transit, mobile
- `0016_uc_plan_and_roster_snapshots.sql` — `uc_plans` (planned AIC/team counts per UC) and `campaign_roster_snapshots` (frozen roster saved when a campaign is closed)
- `0017_edit_team_and_tighten.sql` — `update_team()`; roster snapshots limited to admin / district coordinator / UCMO; plan table audited
- `0018_cnic_expiry_and_required_pictures.sql` — CNIC expiry (or lifetime flag); the database refuses to put a person on a team without both CNIC pictures and a valid expiry
- `0019_planned_team_hint.sql` — remembers the team a person is expected to join, for one-click placement
- `0021`–`0022` — official designation / department / place of posting on staff; a team may exist before its type is set
- `0023_partial_data_allowed.sql` — partial records allowed (no CNIC pictures needed to save or to join a team); unanswered figures are NULL, not 0
- `0020_operational_plan.sql` — Operational Plan for Mobile teams (Days 1–3, doses = children × 1.11 kept by trigger), plan pictures, day maps, AIC Area Map, school/MMP totals, and the Missed Children gate before a campaign can be closed

- `0024`–`0045` — reporting & planning features (see the feature sections below). In order:
  `0024_ucmo_area_map`, `0025_fixed_transit_plan_and_mmp_total`,
  `0026_staff_login_accounts` (CNIC login accounts + `must_change_password`),
  `0027_profile_login_disabled`, `0028_school_mmp_move_guard`, `0029_aic_microplan_figures`,
  `0030_campaign_forms`, `0031_campaign_forms_setup_types`, `0032_daily_reports_updated_at`,
  `0033_daily_reports_official_2a`, `0034_aic_scoped_lists_and_coverage` (AIC sees only their own
  teams), `0035_aic_scoped_reports_and_registers`, `0036_catchup_total_and_already_vaccinated`,
  `0037_prepared_forms`, `0038_team_day_maps`, `0039_missed_children_carry_forward`,
  `0040_campaign_catchup_days`, `0041_calc_formulas`, `0042_auto_targets_and_campaign_carry_over`
  (a submitted plan fills `team_targets` automatically; a hand-typed target is never overwritten),
  `0043_households_exclude_mmp`, `0044_plan_pictures_not_required`, `0045_aic_slot_active_only`.
- `0046_hardening_access_audit_days.sql` — **new**: write policies for
  `missed_children_confirmations` (the Missed Children Report previously had SELECT only and every
  save failed with an RLS error), audit triggers on the tables added after 0003 (`team_day_maps`,
  `operational_day_maps`, `operational_plan_pictures`, `missed_children_confirmations`,
  `missed_child_events`, `campaign_carry_over_log`, `campaign_roster_snapshots`,
  `staff_adjustment_history`, `banks`, `profiles`, `campaign_teams`, `districts`, `tehsils`,
  `union_councils`), the day limits widened from 1–3 / 1–5 to 1–7 so a 4–7 day campaign can store
  its plans, and the `team_members_guard()` / `operational_plans_biu()` definitions written back
  into the repo (they had been changed in the dashboard and never committed — see the note in the
  file; compare `team_members_guard()` against the live function once before relying on it).

- `0051_computerized_team_day_maps.sql` — computerized (traced/vector) versions of the hand-drawn
  team day-map photos: `team_day_map_digitizations` (versioned tracing per
  team-day photo, GeoJSON rendering, review status) + `team_day_map_features`
  (boundary, route, start/end stops, landmarks, high-risk areas, household blocks,
  transcribed labels; image-normalised 0–1 coordinates, WGS84 when georeferenced),
  the mirrored `team_day_maps.digitization_status`, the
  `start_team_day_map_digitization()` RPC and the `team_day_map_computerized_status`
  view. Photo flow and the plan-submission gate are unchanged. Design, conversion
  workflow and the AIC No. 3 backfill worklist: `COMPUTERIZED-MAPS-PLAN.md`.

**Apply order:** run every file in `supabase/migrations/` in number order. Migration 0046 ends with
three read-only checks (audit triggers, the day constraints, the write policies on the plan tables) —
run them and keep the output with the release notes.

Notes: staff, AICs and teams are permanent records that carry over between campaigns.
The keep-alive ping is a GitHub Action: `.github/workflows/heartbeat.yml` calls the REST API every
12 hours so the free-tier project is not paused. (An earlier note said `pg_cron` runs
`public.heartbeat()` inside Supabase — no such function exists in `supabase/migrations/`, so treat
the Action as the only keep-alive unless you add the SQL for it.)
Account-holder name verification is **not** implemented — no verification service is connected, and the screen says so.

Key tables: `districts` → `tehsils` → `union_councils` (geography),
`staff` (now includes `cnic_pic_front_path`/`cnic_pic_back_path`) /`teams`/
`team_members` (now includes `member_no`, the roster position) (HR),
`campaigns`, `schools` + `school_assignments`, `mmp_contacts` +
`mmp_assignments`, `households`, `missed_children`, `daily_reports`,
`supervision_visits`, `ddm_cards`, `audit_log`.

**Storage:** a private `staff-documents` bucket holds CNIC front/back
photos, one object per staff member at `{uc_id}/{staff_id}/front.<ext>` /
`back.<ext>`. Storage policies mirror the same UC-scoping as the tables —
only someone whose `user_scope_uc_ids()` includes that UC can upload,
view, update, or delete a given photo. The app fetches images via short-
lived signed URLs (5 minutes), never a public link.

### Access model

Every profile has a `role` and a `uc_id` (and, for coordinators, a
`district_id`):

| Role | Scope |
|---|---|
| `admin` | Everything, every UC |
| `district_coordinator` | Every UC within their `district_id` |
| `ucmo` | Read/write within their own `uc_id`, and can create login accounts for their AICs and team members |
| `aic` | Read/write within their own `uc_id` — and, since migration 0034, only their own teams' reports and registers |
| `encoder` | Read + operational-data entry (households, MMP, missed children, daily reports, school assignments) within their own `uc_id` — can't manage staff/teams/campaigns |
| `viewer` | Read-only within their own `uc_id` |
| `team_member` | Own login only; no union-council data until a team page is defined for them |

Geography tables (`districts`/`tehsils`/`union_councils`) are readable by
any signed-in user and open to insert (so a new campaign/school/team can
register a UC that doesn't exist yet) but only an `admin` can edit or
delete existing rows. `audit_log` is readable by `admin` and
`district_coordinator` only, and has no direct write policy for any
app role — only the database trigger (running as its owning role, which
bypasses RLS) can insert into it.

**First login:** a brand-new Supabase Auth user has no matching `profiles`
row yet, and under this RLS every UC-scoped table returns nothing until
one exists. `requireAuth()` in `assets/js/supabaseClient.js` checks for
this and redirects to `setup-profile.html`, where the user picks their
role and union council once; that single insert (allowed because
`id = auth.uid()`) is what unlocks everything else.

## Why targets are entered by hand, not auto-computed

Originally `team_day_plan` (summed live from the School list, House
registration, and MMP/CNIC inputs) was also used as *the* plan number. That's
now split in two, on request:

- **`team_targets`** — the Area Incharge's own number, typed in on
  `pages/team-targets.html`, the way it's done by hand when preparing a
  micro-plan. This is what the 2A form, Logistic Plan, and Area Incharge
  Summary use.
- **`team_day_plan`** (via the "Reference: what the registers add up to" panel on
  `pages/team-targets.html`) — still computed live from the registers, but only
  as a cross-check while you're deciding a target, not the target itself.

`team_plan` is the view that joins the two: your target, plus the register
totals alongside for comparison.

**The target is always three explicit parts, not one blind number:**
`target_school_children` + `target_household_children` +
`target_mmp_children` = `target_children` (a generated column — you can't
enter a total that skips one of the three). `pages/team-targets.html` has a
"Pull reference numbers" button that fetches what's currently in the School
list, House registration, and MMP/CNIC list for that team/day and pre-fills
all three fields, so MMP/HRMP children specifically can't be forgotten —
you can still edit any of the three before saving if your own plan differs
from what's registered so far.

### Assumptions made in the Logistic Plan (need your sign-off)

The source spreadsheet's blue/red capsule and carrier/DDM-card formulas were
inconsistent between sheets (see the requirement map). To keep moving,
`logistic_plan` currently uses standard EPI field conventions instead:
**blue capsule → children under 12 months, red capsule → children 12–59
months**, **1 vaccine carrier + 4 ice packs per team/day**, **1 DDM card +
1 tally sheet per team/day**. Correct these in
`0002_logistics_and_area_summary_views.sql` (and re-apply via Supabase) once
you confirm the real rule.

## Setting up an account

**Area Incharge and team-member logins** are created in the app by a UCMO or
an admin (`pages/accounts.html`, Edge Function `supabase/functions/staff-accounts`);
the Edge Function must be deployed for this to work:
`supabase functions deploy staff-accounts`.

- **Username = the person's CNIC.** The login page accepts a bare CNIC and
  maps it to `<cnic>@cnic.polio.local` (`loginEmail()` in
  `assets/js/password.js`).
- **First password = the same CNIC**, and `profiles.must_change_password` is
  set. `requireAuth()` in `assets/js/supabaseClient.js` holds that person on
  `pages/change-password.html` until they choose their own password (at least
  8 characters, not their CNIC); the page then clears the flag through
  `clear_must_change_password()`. A CNIC-only password must never stay in use
  — it is a public document number.

**Everyone else** (admin, district coordinator, UCMO, viewer) is created in
Supabase Auth (Authentication → Users). The first time such a person signs in
the app sends them to `setup-profile.html` to pick their role and union
council; that determines what they can see (see "Access model" above). Make
the very first account an `admin` so someone can see everything while the
rest of the district's users and UCs get set up.

## Deploying

This is a static site — enable GitHub Pages on this repo (Settings → Pages
→ Deploy from branch → `main` / root) and it's live. No build step.

## Not built yet (next steps)

- DDM card's *real* layout — `pages/pdf-downloads.html` generates and assigns one card per team/day already, but the visual design is a placeholder until you share the actual template
- The Excel exports (Team Micro Plan, Logistic Plan, CNIC List, School List, Area Incharge Summary) currently use plain generic headers/column order, not the exact sheet layout (merged headers, sheet name, row grouping) from your source files — I don't have those exact formats memorized cell-for-cell, so treat these as "the right numbers, generic layout" until you compare one against the original and tell me what to fix
- Confirm the Logistic Plan capsule/carrier assumptions above and correct the migration if needed
- An admin UI for editing other users' profiles/roles (currently only doable directly in Supabase, or by the user themselves on first login)

## 2026 supervision and UC-level formats (migration 0030 — applied)
- `pages/supervision-forms.html` — Desk Review (41 indicators x teams, 1/0/N scoring), Field Validation (10 checks x team/day, pass/fail) and Area Incharge Tour Plan; stored in `campaign_forms` (one row per campaign x form x AIC).
- `pages/uc-forms.html` — UC Summary (totals calculated live from AIC figures, operational plans, teams, missed children; a few typed fields) and the UC Social Mobilization Plan.
- `pages/pdf-downloads.html` — AIC-wise and whole-UC downloads: all AICs in one file, one file per AIC, one AIC with all teams, one AIC with each team separate, AIC pages only, UC pages only. Real PDF files or browser print; Microplan sheets are pulled from `microplan.html`.
- `pages/maps.html` — print pages for UC Map 12MP, AIC Map 8MP and Route Map 7MP (days 1-3).
- Look and feel follows the AEO Schools Portal (A-I-DB): dark top bar, three module groups (Campaign / Staff / Plan Management), module cards.

## Plan questionnaire, single PDF menu, auto desk review (migration 0031 — applied)
- `pages/plan-setup.html` — one team at a time (Back/Next, a dot per team, first unanswered team opened): the Vitamin A capsule question (Blue / Red quantities asked only when Yes) and, per team, missed children (fetched automatically), MMP and school (details asked only when Yes), then Check and confirm. A *Show all teams at once* button gives the full list. Plan Management links stay locked until everything is answered (soft lock in the menus; it is not a server rule).
- `pages/pdf-downloads.html` — the only PDF menu: plan package (all AICs, each AIC, one AIC, each team separate, one click per AIC), CNIC lists, staff PDF, DDM cards, payment lists, 2A forms for all teams.
- Desk review is filled automatically from real plan data (plans, maps, questionnaire, forms); indicators that cannot be verified from data stay blank and are not counted. Scores are calculated, never forced.

## Reporting, 2A and 2B (migration 0032 — applied)
- `pages/reporting.html` — the Area Incharge enters the day's figures for every team of his area, saves, and downloads the AIC-wise 2A form (this day or all days). Anything not reported shows 0.
- `pages/report-2b.html` — the UCMO's 2B form, built automatically from the reports and refreshed every 30 seconds: one row per Area Incharge plus the UC total, day-wise or cumulative.
- Both are built from the 2A fields already in `daily_reports`; the original 2B layout has not been supplied yet.

## Official 2A forms (migration 0033 — applied)
- Built from the official April 2026 2A sheets (campaign days and catch-up days): header, Mobile/CBV team table with leader and member names, Fixed and Transit table, Type-of-Teams vaccine summary, signature columns. Totals and "Remaining" are calculated.
- Entered on `pages/reporting.html` (new `daily_reports` columns, all existing columns kept); the UC 2B (`pages/report-2b.html`) sums the same figures per Area Incharge.
- Note: in the sample sheet the "Returned" figure for Mobile teams equalled the doses given; here it is calculated as Given − Used.
- 2A automations: households, household children, school/madrassa children and MMP children come from the saved Operational Plan; recorded missed (N.A) = children target − covered − refusals; catch-up "still missed" = target − covered; vaccine/finger-marker remaining are calculated. Covered figures are never capped at the target (remaining never goes below 0).

## Simplified PDF downloads and 2A history
- `pages/pdf-downloads.html` — UCMO / admin: (1) all AIC CNICs in one PDF, (2) all teams AIC-wise as a separate PDF per AIC, (3) all AICs with their teams in one PDF. Area Incharge: one PDF with the 2A forms of the days reported plus the team lists (CNIC cards). It shows how many people have no CNIC picture uploaded.
- `pages/reporting-history.html` — previous 2A forms by campaign and day. Saving a report on `pages/reporting.html` downloads that day's 2A form automatically.
- The older stand-alone pages (cnic-lists, staff-pdf, ddm-cards, payments, two-a-form, teams, uc-package) were deleted; the menu now points only at the pages below (UI-UX-PLAN.md §3.2).

## Tests and checks

No build step, no dependencies. The checks are plain Node scripts (`node:test`, Node 20+):

```bash
node --test tests/*.test.js        # or: npm test
```

What they cover:

- `tests/helpers.test.js` — the calculation/form helpers taken straight out of
  `assets/js/forms.js`: campaign-day dates (`FS.dayDate`, which used to print the previous day for
  any timezone east of UTC), the stored-zero vs legacy-column rule (`FS.rv`), the day/catch-up limits.
- `tests/helpers.unit.test.js` — `validators.js` (CNIC, mobile, IBAN mod-97, `esc`), `password.js`
  (CNIC login address, password rules), `supabaseClient.js` (`calcFromFormula`).
- `tests/static.test.js` — every page's inline JavaScript parses; every local asset exists; every
  third-party `<script>` is pinned to an exact version **with** an SRI hash; the `?v=` query string
  is the same on every page; and the escaping regressions (unescaped row data in `innerHTML`,
  unescaped inline `onclick=`) do not come back. It also fails if a redirect stub reappears.
- `tests/ui.test.js` — the UI rules from `UI-UX-PLAN.md` §5: no `alert()`/`confirm()`/`prompt()` in a
  page, no inline `<style>`, every page loads the shared UI layer, no page-local campaign `<select>`,
  an inline handler never interpolates an unescaped value, `ui.js` exposes the documented API, the
  sidebar offers exactly the five destinations, no `muted` paragraph is longer than 25 words, every
  `select`/`textarea` has an accessible name, and no state is rendered as `Loading…`. It also
  enforces one primary button per screen, the sidebar campaign chip, `PDC.crumb`/`PDC.saveState`,
  `UI.undoable` on the four registers, and the CNIC / phone input masks.

`.github/workflows/static-checks.yml` runs the same suite on every push.
`.github/workflows/heartbeat.yml` pings Supabase every 12 hours so the free-tier project is not
paused.

When you change a shared script, bump the `?v=` string in the pages that load it
(`?v=20261014i` today) — GitHub Pages caches aggressively, and the static check fails if two
different versions are in use at once.

## Security notes

- All row data goes into the page through an escape helper (`esc()` in
  `assets/js/validators.js`, loaded on every page that renders database rows). Do not interpolate a
  database value into `innerHTML` or into an `onclick="..."` string without it.
- Third-party scripts (supabase-js, SheetJS, jsPDF, html2pdf, pdf-lib, pdf.js) are loaded from
  jsDelivr at an exact version with a subresource-integrity hash. Keep it that way when upgrading.
- The Supabase **anon key** is public by design (`assets/js/config.js`); everything it can reach is
  limited by the RLS policies in `supabase/migrations/`. Anything that runs with the service role
  (the `staff-accounts` Edge Function) must only ever be called by an admin/UCMO.
