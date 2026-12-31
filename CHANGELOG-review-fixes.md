# Review fixes — what changed and what you need to run

Everything below is in the working tree on `arena/fc5557f4-polio-dashboard`
(not pushed yet). Two things need action on your side: **apply migrations**
and **deploy the Edge Function**.

## 1. Apply the database changes

Run every file in `supabase/migrations/` in number order if you have not already.
The only new file is **`0046_hardening_access_audit_days.sql`**:

| What it does | Why it matters |
|---|---|
| Adds insert/update/delete policies on `missed_children_confirmations` | The Missed Children Report page (`pages/reporting.html`) had SELECT only, so every save and every "undo" failed with an RLS error |
| Adds audit triggers to 14 tables created after migration 0003 (`team_day_maps`, `operational_day_maps`, `operational_plan_pictures`, `missed_children_confirmations`, `missed_child_events`, `campaign_carry_over_log`, `campaign_roster_snapshots`, `staff_adjustment_history`, `banks`, `profiles`, `campaign_teams`, `districts`, `tehsils`, `union_councils`) | Those changes were invisible in the audit log |
| Widens `campaign_day` CHECKs to 1–7 on `operational_plans`, `operational_day_maps`, `fixed_transit_plans` and `total_days` on `campaigns` | A 4–7 day campaign (which the UI already allows) could not save a plan for day 4+ |
| Writes `team_members_guard()` and `operational_plans_biu()` back into the repo | They had been edited straight in the Supabase dashboard (migrations 0023 and 0044 say "see the live definitions") |

New constraints are added `NOT VALID`: they apply to every new/updated row and
old rows are left alone. To enforce them on old rows too, after checking them:

```sql
alter table operational_plans    validate constraint operational_plans_campaign_day_check;
alter table operational_day_maps validate constraint operational_day_maps_campaign_day_check;
alter table fixed_transit_plans  validate constraint fixed_transit_plans_campaign_day_check;
alter table campaigns            validate constraint campaigns_dates_check;
```

**One thing to compare once** — `team_members_guard()` in migration 0046 was
reconstructed from 0018 + 0023 (the note "CNIC pictures no longer block placement").
Before you rely on it, run:

```sql
select pg_get_functiondef('public.team_members_guard()'::regprocedure);
```

If the live body differs, paste it back into a new migration (0047) so the repo
is the source of truth again. `operational_plans_biu()` in 0046 is byte-identical
to the 0044 version.

## 2. Deploy the Edge Function (not changed, just needed)

The CNIC login accounts flow — new `pages/change-password.html`, the forced
password change in `requireAuth()`, `assets/js/password.js` — assumes
`supabase/functions/staff-accounts` is deployed:

```bash
supabase functions deploy staff-accounts
```

## 3. Frontend fixes already in the tree

**Bugs**
- `assets/js/forms.js` `FS.dayDate` printed the day before for every timezone east
  of UTC (Pakistan is UTC+5) — 2B form dates and 2A headers were a day early.
  Now computed in UTC.
- `assets/js/forms.js` `FS.rv` replaced a stored `0` with the legacy column sum.
- Day counts follow the campaign length: `pages/microplan.html`,
  `pages/operational-plan.html`, `pages/fixed-transit-plan.html`,
  `assets/js/forms.js` (`renderFV` day list, `render2ADays` catch-up loop).
- `pages/team-targets.html` manual save now sends `auto_from_plan: false` and
  `source_plan_id: null` so the automatic plan sync (0042) cannot overwrite a
  typed target, and the table reads `auto_from_plan` separately (the `team_plan`
  view does not expose it). Vaccine factor comes from `loadFormula()`.
- `pages/team-plan.html` labels the real formula factor instead of a hard-coded
  `×1.11`.
- `pages/mmp.html` stamps `uc_id` on new contacts and filters the assignment
  dropdown to the signed-in person's UC (RLS is UC-scoped).
- `pages/missed-children.html` sends the NOT NULL `source` column.
- `assets/js/crud.js` one shared `ensureGeographyIds`; `ensureUnionCouncil` calls it.
- `pages/households.html` column names corrected to `children_under_12m` / `children_12_59m`.
- `pages/report-2b.html` polling 30 s → 120 s, skips hidden tabs, does not rebuild
  the sheet when nothing changed, ignores a failed poll instead of blanking it,
  hides the page from `team_member` too.

**Security**
- All database rows rendered through `innerHTML` go through `esc()`
  (`assets/js/validators.js`), including `.message` text from Supabase errors.
- `pages/schools.html` uses the shared `esc()` instead of a private copy.
- Third-party scripts pinned to exact versions with SRI hashes (34 pages, plus
  `assets/js/pdfx.js`); cdnjs replaced by jsDelivr; asset query string `?v=20261014i` everywhere.
- Forced password change: `profiles.must_change_password` now redirects to
  `pages/change-password.html` (min 8 characters, cannot be the CNIC), which
  clears the flag via `clear_must_change_password()`.

**Dead pages**
`teams.html`, `daily-reports.html`, `two-a-form.html`, `cnic-lists.html`,
`staff-pdf.html`, `ddm-cards.html`, `payments.html` are now redirect stubs to the
pages that replaced them; `daily-reports.html` was removed from the menu.

**Tests / CI / docs**
- `tests/` with 23 `node:test` checks (`node --test "tests/*.test.js"` or `npm test`),
  run by `.github/workflows/static-checks.yml` on every push:
  helper/date arithmetic, validators, password rules, inline-script syntax on every
  page, asset link check, CDN pin + SRI check, asset version consistency, escaping
  regressions.
- `.github/workflows/heartbeat.yml` (moved from `ops/heartbeat.yml` which GitHub
  never ran).
- README: migrations 0024–0046, `ucmo` / `team_member` roles, the CNIC login +
  forced-password flow, tests, security notes, and the wrong `pg_cron heartbeat()`
  claim corrected.

## 4. Still open (deliberately not touched)

- Storage bucket `staff-documents` policies (`0008`) are still UC-scoped, not
  per-AIC like `aic_owns_staff_doc()`; one AIC can read another AIC's team
  members' CNIC pictures in the same UC. That is a product decision — say the word
  and it becomes a small migration.
- `pages/team-plan.html`'s "vaccine doses" column comes from the `team_plan` view,
  which still multiplies by 1.11 in SQL; the label now shows the real factor but
  the number only follows the formula if the view is updated (also in SQL).
- Stale CDN helper pages in `assets/js/pdfx.js` are kept for the old download
  pages; the redirect stubs mean they are rarely reached.
