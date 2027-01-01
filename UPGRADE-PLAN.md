# Upgrade plan — Polio Dashboard

Checked against the repository and the live database on 2026-12-31.
Front end and back end, sequenced by risk first, then value.

---

## 0. What the system is today (so the plan is proportionate)

| | |
|---|---|
| **Front end** | 27 static HTML pages, vanilla JS, no build step. 15 shared JS modules (~2,100 lines), one design-system sheet (`app.css`, 48 KB) + 15 page sheets. Supabase JS 2.121.0 pinned with SRI from jsDelivr. |
| **Back end** | Supabase: Postgres + RLS on all 39 tables, 46 migrations, ~20 functions/triggers, 2 private storage buckets, Auth (CNIC → synthetic email). No server code of our own. |
| **Data** | 1 district, 1 union council, 8 active AICs, 24 teams, 70 staff, 2 campaigns. `daily_reports` holds the only report data so far. |
| **Tests / CI** | 46 node tests (static + unit + jsdom UI), a GitHub Action on every push, a 12-hourly Supabase heartbeat. |
| **Hosting** | GitHub Pages (static). |

**Scale reality check:** at one district / one UC the current architecture is not the
bottleneck. The plan below therefore spends most of its effort where the risk actually is
— the *database* being out of step with the repo — and only then on features. Nothing in
it requires a framework rewrite.

---

## 1. P0 — the live database is 1 migration behind the repo — **APPLIED 2026-12-31**

> **Done.** Applied to `zeqbepueevdnhlvoykvz` on 2026-12-31, in three parts, after first
> correcting section 4 of `0046_hardening_access_audit_days.sql` (see the warning below).
> Verified after applying: `missed_children_confirmations` has **4 policies** (was 1),
> **14/14** of the previously unaudited tables now have their audit trigger (the only table
> without one is `heartbeat_log`, correctly), and all four day constraints read **1..7**
> (were 1..3 / 1..5 / 1..31). `team_members_guard()` and `operational_plans_biu()` were
> re-checked afterwards and still carry their live behaviour — no regression.
>
> **How close this came to breaking production.** The 0046 file in the repo carried
> *reconstructed* bodies of two functions, and they were **older than the live database**:
> its `team_members_guard()` had lost the inactive-staff, team-full and
> already-on-a-team checks and the `aic_staff_id` re-point (it would have let one person
> join two teams and rejected every transfer between Area Incharges), and its
> `operational_plans_biu()` had lost the `submitted_at` / `submitted_by` stamps
> (15 submitted plans use them). Applying the file as it stood would have regressed the
> app. Section 4 now states exactly what production runs (verified with
> `pg_get_functiondef`), and two tests pin those bodies so they cannot drift back.

### Original finding (for the record)

This is not a feature; it is a correctness problem, and it is live right now.

| What is in the repo | What is in Supabase today |
|---|---|
| `0046_hardening_access_audit_days.sql` exists (authored 2026-12-17) | **not in `supabase_migrations`** — the 46th applied migration is `aic_slots_only_for_active_staff` (2026-11-11) |
| `missed_children_confirmations` should have insert/update/delete policies for `can_enter_data() and aic_owns_team(...)` | only `mcc_select` exists → **every undo / delete of a confirmation is rejected by RLS** (`cannot_remove` sends a direct `delete`, silent failure in 2 places in `pages/reporting.html`) |
| Audit triggers on 14 newer tables (`team_day_maps`, `operational_day_maps`, `operational_plan_pictures`, `missed_children_confirmations`, `missed_child_events`, `campaign_carry_over_log`, `campaign_roster_snapshots`, `staff_adjustment_history`, `banks`, `profiles`, `campaign_teams`, `districts`, `tehsils`, `union_councils`) | **none of them exist** (verified: `has_audit = false` for all 14) |
| `campaign_day` checks widened to 1..7, `campaigns.total_days` 1..7 | still `1..3` (operational plans, day maps), `1..5` (fixed/transit), `1..31` (campaigns) |

**Impact — the database is silently rejecting things right now:**

- **Undo of a "still missed" confirmation is broken** (2 call sites in `reporting.html`: `mcAdd` and `mcCovered`). The delete is refused with no visible error.
- **Unconfirmed for Area Incharges.** `confirm_still_missed()` is `SECURITY DEFINER`, but it is owned by the migration role, so its INSERT bypasses RLS only because of that; the moment ownership or `SECURITY DEFINER` changes, the missing INSERT policy breaks the whole Final-day confirmation flow. 0046 is what makes the flow work by policy rather than by accident, and it is also what allows the direct `delete` used by the undo. One live test by an AIC account will show whether the admin-created path still works today (it should) — either way the defect is that the policy is absent.
- **Days 4–7 cannot be planned** on the operational / fixed-transit pages even though the UI offers them.
- **14 tables change without an audit trail** (day maps, plan pictures, confirmations, rosters, banks, profiles, campaign teams, geography).

**Fix (30–60 min, reversible):** apply `0046_hardening_access_audit_days.sql` to `zeqbepueevdnhlvoykvz`
whole — it is idempotent and additive (new policies, new triggers, relaxed CHECKs; no row
deleted, no value rewritten). Validate the new CHECKs afterwards; then verify with three
queries: policies on `missed_children_confirmations` (expect 4), audit triggers on the 14
tables (expect true), `campaign_day` constraints (expect 1..7). Re-run the two
`reporting.html` undo paths to see them succeed.

**Follow-up (P1):** stamp the migration into `supabase_migrations` and add a CI check that
the set of migration names in `supabase/migrations/` equals what is applied — so this
cannot drift again. Right now **nothing in the pipeline would have caught it.**

---

## 2. P0 — one genuine security hole, and one smaller one

**A disabled account keeps working (`profiles.login_disabled`).**
It is only read on the *Accounts* page for display. Nothing enforces it:

- `requireAuth()` (`assets/js/supabaseClient.js`) never selects `login_disabled`;
- `loadCurrentProfile()` selects `full_name, role, uc_id, staff_id, must_change_password` — not `login_disabled`;
- ~~no RLS helper (`app_user_role()`, `can_manage()`, `can_enter_data()`, `user_scope_uc_ids()`) checks it.~~
  **FIXED 2026-12-31 (migration 0047).** `app_user_role()` now returns NULL and
  `user_scope_uc_ids()` returns no rows for a disabled profile, so every policy that calls
  `can_manage()` / `can_enter_data()` stops granting anything — with no policy rewritten.
  `requireAuth()` also reads the flag (it was not even selected before) and signs the account
  out. No disabled account existed, so nothing changed for any current user. **Done.**

So an account marked *Disabled* in Accounts can still sign in and keep writing. Clean fix
in two places: add `not coalesce((select login_disabled from profiles where id = auth.uid()), false)`
to `can_enter_data()` / `can_manage()` / `user_scope_uc_ids()` (one migration) **and** make
`requireAuth()` redirect when the profile says disabled. Zero effect on any existing
account because the column defaults to `false`.

**Smaller one:** ~~the auth `site_url` is still `localhost:3000`.~~ **FIXED 2026-12-31 (live auth
config via the Supabase connector).** `site_url` is now `https://mwaqas3341-aeo.github.io/Polio-Dashboard/`
and the redirect allow-list covers `https://mwaqas3341-aeo.github.io/Polio-Dashboard/*` plus
`localhost:3000` / `localhost:5500` / `127.0.0.1:5500` for local work. Verified by re-reading
`get_auth_config` after the write. Nothing else in the auth config was touched (signup, JWT
expiry, token rotation all unchanged). **Still open: rotate the GitHub PAT** pasted in chat
earlier — that is a credential the sandbox cannot rotate, only the account owner can.

---

## 3. Front end — upgrades worth doing (in order)

### 3.1 Finish the half-built offline story (high value for field use) — **DONE 2026-12-31**

**Shipped as `assets/js/outbox.js`** (new module, loaded by `pages/reporting.html`, and the
context bar now carries a "N changes waiting to send" chip). Deliberately narrow, because a
replay queue that guesses is worse than none:

- it engages **only** when a write failed *and* the failure is a network failure
  (`navigator.onLine === false` or a fetch/TypeError message) — never on a database refusal
  (RLS, a trigger exception, a duplicate key), which replaying would only repeat forever;
- it queues **only** an `ON CONFLICT` upsert, which is idempotent by construction; a plain
  UPDATE or DELETE is refused by `enqueue()` at runtime, not just by convention;
- the payload is the exact row array the page was already sending, and `reporting.html`
  passes the same `onConflict: "campaign_id,team_no,campaign_day,is_catchup"` it uses live —
  so a replay cannot duplicate a daily report;
- `flush()` runs on `online` and on page load, leaves the queue untouched while the browser
  says it is offline, stops at the first network error so the rest stay queued **in order**,
  and drops an entry only after 3 database refusals (and tells the user what was refused)
  so one bad row cannot wedge every later save;
- `tests/outbox.test.js` (9 tests) covers each of those rules against a fake client,
  including the partial-flush and the drop-after-three cases.

The rest of the original plan is still accurate as background:

1. Wrap the save calls in **one place** (`assets/js/crud.js`) with a localStorage outbox:
   on a network failure or `navigator.onLine === false`, store `{table, payload, id}` and
   show "Saved locally — will send when back online".
2. Flush the outbox on `online` and on page load; upsert-first so a retry is harmless
   (every write in this app is already an upsert or an RPC that tolerates retries —
   `adjust_team_member` is the one exception: guard with the `campaign_id + staff`
   history check before replaying).
3. A small "1 change waiting to send" chip in the context bar, next to the existing
   save-status span.

Reporting is the page that matters: an AIC in the field loses a whole day's figures to one
dropped connection today.

### 3.2 ~~Finish the 10 "Select a campaign above" stubs~~ — **NOT stubs; real bug found and fixed (2026-12-31)**
All ten pages (`area-summary · fixed-transit-plan · households · logistics · microplan ·
missed-children · mmp · schools · supervision-forms · team-targets`) were already built —
they query, render, add and edit. They were only *empty on first visit* because of one line
in `assets/js/context.js`:

    if (!state.campaignId || !rows.some(c => c.id === state.campaignId)) {
      const active = rows.find(c => c.status !== "closed") || rows[0];
      if (active) state.campaignId = active.id;      // <- bypassed set()
    }

`buildBar()` assigned `state.campaignId` directly, so `PDC.onChange()` listeners never ran.
With a single campaign the timing happened to work (the promise resolved after the
listener registered); with **two or more campaigns** — the real world — every one of the ten
pages stayed on "Select a campaign above" until the user touched the picker by hand. Now
the bar remembers `autoPicked`, calls `pushUrl()` and notifies the listeners. Verified in
jsdom: all ten pages render with two campaigns, and switching campaigns still works.

### 3.3 Retire `assets/css/style.css` — **DONE 2026-12-31**
The `<link>` is gone from all 28 pages and the file is deleted. Before deleting it, the two
things it provided that `app.css` did **not** were moved across (both were silent breakages
otherwise):

- the **Bootstrap Icons `@import`** — every page uses `<i class="bi bi-...">` (86 glyphs);
  without it the whole app renders empty boxes;
- the **`body.embed` rules** that hide the sidebar when a page is opened inside the PDF
  Downloads frame (`nav.js` sets that class).

A test in `tests/static.test.js` now fails if a page links `style.css` again, if `app.css`
loses the icon import or the embed rules, or if the file comes back.

### 3.4 Accessibility & mobility pass (WCAG-ish, no new deps)
- ~~Touch targets: currently 32–34 px for several icon buttons~~ — **DONE 2026-12-31.**
  `.ds-btn--sm` (30px) and `.ds-btn--icon` (32px) now carry a 44px hit area through a
  pseudo-element, so the visual size is unchanged. The busy spinner moved from `::after` to
  `::before` so it cannot overwrite that hit area (a test pins both rules).
- ~~`prefers-reduced-motion` — add it for the toast~~ — **DONE 2026-12-31**: the toast's own
  animation is now opted out next to its declaration. The toast close button also got a 44px
  hit area.
- Still open: focus-order audit after the rail/context bar, and the pill/attention-orange
  contrast pass against `--c-bg`.

### 3.5 Speed / loading (low effort, measurable)
- ~~Preload the single CDN script (`<link rel="preconnect">` to `cdn.jsdelivr.net`)~~ —
  **DONE 2026-12-31**: every page preconnects to `cdn.jsdelivr.net` and `fonts.gstatic.com`
  immediately before its first stylesheet (after the charset, so the encoding declaration
  still comes first). A test fails if the preconnect is missing or comes after the request.
- The 15 per-page CSS files tell the browser to fetch the shared sheet separately on every
  page view: one concatenated `app.css` build artefact (a tiny `npm run build:css`, no
  framework) would cut requests to 2. GitHub Pages caches by `?v=` — keep that.
- Lazy-load the heaviest pages (staff board builds ~70 cards + signed URLs): render
  skeletons first, already done via `UI.skeleton`.

### 3.6 Nice-to-have UI, only after the above
- Keyboard shortcut for the campaign picker / quick page jump (`Ctrl+K` palette).
- A "what changed" banner after a save (the `sync2A` message is the pattern).
- One-click "back to active" for a reserve/left person (undo instead of delete).

---

## 4. Back end — upgrades

### 4.1 Indexes the growing tables are missing (cheap, do now)
Verified in the live DB: these tables have **only their primary key** —
`schools` (queried by `uc_id`, `campaign_id`), `mmp_contacts`, `team_targets`
(unique on campaign/team/day is fine), `daily_reports` (unique index covers the report
lookup). Add single-column indexes on the foreign keys that pages filter on:

```sql
create index if not exists schools_uc_idx        on schools (uc_id);
create index if not exists mmp_contacts_uc_idx   on mmp_contacts (uc_id);
create index if not exists daily_reports_camp_idx on daily_reports (campaign_id, campaign_day);
create index if not exists team_members_staff_idx on team_members (staff_id);
```
At 70 staff / 24 teams none of this costs anything today; it is what stops the dashboard
from becoming slow at 5,000 households / 200 schools per campaign. Re-check `pg_stat_user_indexes`
after a campaign before adding more — do not index speculatively beyond these.

### 4.2 Make the repo the source of truth for the database (this is the real back-end upgrade)
The one real drift found today was `operational_plans_biu()` and `team_members_guard()`
(the 0046 §4 bodies were older than live — corrected and applied, see §1). An earlier note
in this document claimed `can_manage()` had drifted too; that was **wrong** and has been
retracted: migration 0013 line 47 already reads
`app_user_role() in ('admin','district_coordinator','ucmo','aic')`, which is exactly what
the live database returns. Repo and live agree. 0046's own comment admits the same for
`team_members_guard()` and `operational_plans_biu()`.

1. **Baseline dump.** `pg_dump --schema-only` the live project into
   `supabase/migrations/` as the current truth, then re-add the delta migrations on top;
   or simply reconcile the handful of drifted functions and add a comment per one (there
   are ~4 known: `can_manage`, `team_members_guard`, `operational_plans_biu`, and
   whatever 0046 §4 lists).
2. **A drift check in CI** (needs a `SUPABASE_SERVICE_KEY` repo secret, or run it monthly
   by hand): compare `supabase_migrations` + a hash of each function's `pg_get_functiondef`
   against the repo. This is the one addition that would have caught the 0046 gap.
3. **Never edit in the dashboard again** — the README should say so in bold.

### 4.3 Triggers and policies as code, tested
- Move the write path for confirmations onto the RPC only (`confirm_still_missed`), and
  replace the two direct deletes in `reporting.html` with an RPC `unconfirm_still_missed`
  — the RLS problem then cannot recur and the undo is atomic with re-checking ownership.
- A tiny SQL test harness: a throwaway schema + `pgTAP`-style asserts, run in CI against a
  Postgres container. Not today's priority, but nothing currently tests RLS at all — the
  46 tests are static/pure-JS, which is why a broken delete policy survived three weeks
  in the live project.
- The `staff` RLS select policy has one oddity worth a look: the AIC clause is
  `(id = my_staff_id() or aic_staff_id = my_staff_id())`, which for an AIC sees only
  themselves and their own direct reports — an AIC therefore cannot see other AICs in
  their UC even though the UI shows them on some pages. Decide which is intended and make
  the policy say it explicitly.

### 4.4 Data hygiene the live data actually shows
- **45 team members have no CNIC picture, 1 driver has none** (all 45 are active on a
  team). The rule that would have stopped this applies only to new joins.
  **Roster-health card — DONE 2026-12-31 (client-side, no migration).** The dashboard now has
  a *Roster health* section: no CNIC picture (count + how many print with the placeholder),
  CNIC expired / expiring within 60 days (a lifetime CNIC is never counted), AICs without an
  area map, and the active headcount. Re-measured against live: 45 of 66 active team members
  have no picture, 5 AICs have no area map, 0 CNICs expired.
  It needed no SQL function and no RLS change: `staff` is already readable within
  `user_scope_uc_ids()` (the staff select policy), so the read is 2–3 scope-filtered queries.
  **One honest limit:** it counts *people rows*, not *team membership* — the in-team set is a
  `team_members` read, and the `staff` policy hides same-UC team members from a UCMO/AIC
  (§ 4.3), so the card would silently undercount for non-admins. It counts people instead,
  which is exact for an admin. `roster_health(campaign)` as a SQL function would fix both
  that and the round trips — still worth doing (§ 4.5).
  **Also done:** the Accounts page now has a *CNIC pictures* filter (Missing a picture /
  Both pictures) and a "Pic missing" pill on the row, so the 45 can actually be found and
  worked through instead of being counted on a card and nowhere else.
- ~~One batch pass to complete the pictures is still a data-entry job for the UCs.~~
  **DECIDED 2026-12-31: the pictures are not available and will not be provided.**
  The user's direction ("no pics available for missing pics") settles the open question:
  nothing blocks a picture-less placement any more (migration 0023 already removed that
  check — verified live: `adjust_team_member('assign', …)` on a picture-less member
  succeeded in a rolled-back transaction), so the only thing left was the app treating the
  gap as unfinished work. Changed to record it instead:
  - dashboard card → **"CNIC picture not available"**, neutral tone, "Recorded in Staff",
    and the section subtitle no longer says "still to complete — open Staff to upload";
  - Accounts filter → "No picture on file", row pill → "No picture";
  - Staff page → "CNIC picture not available" / "Picture not available" / "No picture on file"
    (grey, not red);
  - CNIC PDF placeholder → **"picture not available"**; the PDF Downloads note stops telling
    the user to go and upload them.
  No schema change, no data touched. Nothing in the database was counting these people as
  invalid — 45 of 66 active team members, and the 5 AICs without an area map, are unchanged.
  Still open: whether a missing picture should block *reporting* for that team next campaign
  (I would not block it, only note it).
- **CNIC PDF page packing** — the generated per-AIC CNIC PDF used to enlarge every card by
  5% (89.88 x 56.68 mm), which left height for only **three** CNIC pairs per page, so a team
  of two members could not sit with a second team: the 4th member was pushed onto the next
  page and a team was split. The cards are now drawn at the official proportion
  (85.60 x 53.98 mm) with a compact caption line (name + CNIC number over the front, cell
  number over the back) and lighter team bars, which fits **two complete teams (4 members)
  on one page** — verified with real jsPDF output: group bar 7.5 + 2 x (team bar 6.4 + 2 x
  59.58 + 1.2) = 261.0 mm of the 264.0 mm usable height. A team heading and its members now
  always travel together (`ensure()` reserves the whole team), and a page that breaks shows
  the AIC name in the running header. `tests/cnicpdf.test.js` pins the fit and asserts no
  member of a two-member team ever lands on a second page, for all 8 live AIC rosters.
- **Plan questionnaire — one team at a time (2026-12-31).** The page printed every team's
  card at once (up to seven screens: missed-children tables, coverage rows with a day
  selector, an "add" form, and a second full-width review table that had to be read before
  the Confirm button would work). The user's direction was that this is far too complex.
  The page now shows **one team at a time** in a wizard: a dot per team (green tick when
  confirmed), Back / Next, opening on the first team that still needs answers, with
  *Show all teams at once* kept as an escape hatch. The four steps per team are the same
  four answers as before — missed children (still fetched automatically), MMP yes/no,
  school yes/no, then Check and confirm — but the questions are in plain words, each says
  what "No" means, the review table became three one-line rows, and the micro-plan link
  moved out of the card. **Nothing changed in the data contract**: answers still go through
  `FS.draft(B, "plan_setup", …)` / `FS.saveForm`, so the gate in `PS.teamDone`, the coverage
  entries in `coverage_entries`, the 2A forms and the summary workbook all read exactly
  what they read before. No migration, no RLS.
- **CNIC PDF — balanced pages (2026-12-31, follow-up to PR #21).** A team of one member is
  common (teams 6, 7 and 9 of AIC 1, team 34 of AIC 6), and filling pages greedily left a
  full page and a nearly blank one (AIC 1: 82% then 31% of the page used; AIC 4: 96% then
  31%). The builder now plans the pages first and, while the last two pages get more even,
  pulls the last team of the page before forward — AIC 1 and AIC 4 now split 54%/54%
  instead of 82%/31%. A team is still never split, and nothing exceeds the printable area.
- **`campaign_roster_snapshots` / `staff_adjustment_history` had no audit trigger until
  0046**; once 0046 is applied they do. Note the roster snapshot table is the intended
  immutable record — add an explicit `revoke update, delete` on it if it is meant to be
  append-only through the API.

### 4.5 Optional: server-side where it belongs
Everything today is client → PostgREST → RLS. That is appropriate for this app and I would
not add a server tier now. The two places where a database function is genuinely better
than client code, both cheap — `roster_health()` would now also feed the roster-health card
(§ 4.4):

- **2A/2B totals**: `FS.sumReports` in JS re-sums every report on every render. A SQL view
  `2a_totals(campaign, aic, day, is_catchup)` would make the 2B page and the dashboard
  pick numbers the same way the database enforces them.
- **A single `roster_health(campaign)` function** returning the counters for the
  dashboard card (members w/o pictures, CNIC expired/expiring, teams w/o type, AICs w/o
  area map) so the card is one round trip.

### 4.6 Operations
- **Backups:** free-tier Supabase has daily backups but no PITR. Export `pg_dump` weekly
  to a private GitHub Actions artefact; the database is the project's only irreplaceable
  asset.
- **Staging:** create a second Supabase project (free) for migration dry-runs, and point
  the workflow at it before touching production.
- **Monitoring:** the heartbeat workflow only proves the project is awake. Add one query
  that fails on `rest/v1/daily_reports?select=id&limit=1` with an expired key, and
  surface a "database unreachable" state in the app's login page (it mostly exists: the
  `LIB_MISSING` guard).

---

## 5. Suggested order and rough effort

| # | Item | Where | Effort | Why now |
|---|---|---|---|---|
| 1 | Apply `0046` to live | back end | 1 h | broken undo + 14 unaudited tables live today |
| 2 | Record it in `supabase_migrations`, add drift check | back end | 2 h | stops the whole class recurring |
| 3 | ~~Enforce `login_disabled` in RLS + `requireAuth`~~ — **done 2026-12-31** (0047) | both | 1 h | ✅ |
| 4 | ~~`site_url` off localhost~~ **done 2026-12-31**; **rotate PAT still open** | ops | 10 min | hygiene |
| 5 | ~~Reconcile `can_manage()` drift~~ — retracted, repo and live already agree | — | 0 | — |
| 6 | ~~The 4 missing indexes~~ — **done 2026-12-31** (0048, 9 indexes) | back end | 20 min | ✅ |
| 7 | ~~Convert the 10 campaign stubs~~ — **fixed 2026-12-31** (1 line in `context.js`; they were not stubs) | front end | 1 day | ✅ |
| 8 | ~~Offline outbox for Reporting~~ — **done 2026-12-31** (`assets/js/outbox.js`, 9 tests) | front end | 1 day | ✅ |
| 9 | ~~Retire `style.css`, preconnect CDN, 44px targets~~ — **done 2026-12-31** | front end | half day | ✅ |
| 10 | ~~Roster-health card~~ **done 2026-12-31** (client-side, 2–3 scoped reads) + Accounts *CNIC pictures* filter; `roster_health()` SQL function still open | both | 1 day | ✅ |
| 11 | SQL totals view + `roster_health()` | back end | half day | one source for numbers |
| 12 | SQL/RLS test harness + weekly dump | back end/ops | 1 day | the safety net this audit showed is missing |

**What I would NOT do** (and why): no React/Vue rewrite (the pages are mostly forms and
tables; vanilla + 15 small modules is 2,100 lines and works), no own server tier (RLS is
the access control and it is well designed), no microservices, no new UI dependency.

---

## 6. How this was verified

Every "live" statement above comes from the project `zeqbepueevdnhlvoykvz` today:
`pg_policy` on `missed_children_confirmations` (1 policy: select), `pg_trigger` audit
check over 22 tables (14 missing), `pg_constraint` for the `campaign_day` / `total_days`
CHECKs, `supabase_migrations` (46 rows, last `aic_slots_only_for_active_staff`),
`pg_get_functiondef` for `can_manage`, `team_members_guard`, `staff_deactivate_cascade`,
`confirm_still_missed`, and `information_schema.columns` for `profiles`/`staff`.
Repository statements are file/line references as given inline.

---

## 7. Added since the plan: the campaign lifecycle (2026-12-31)

None of this was in the upgrade plan; it came from the user's reports.

- **End a campaign** — a per-row *End campaign* button and an offer to end the remaining open
  campaigns after creating a new one (PR #16). Ended campaigns show an *Ended* pill and no
  button. Nothing is deleted: a closure snapshot of the roster is still saved and staff, teams
  and all their data carry over.
- **Admin override for the closure guard** (PR #17, migration 0050) — both live campaigns had
  `missed_children_status = 'pending'` and, with only one or two Area Incharges actually using
  the system, the report could never be completed, so **no campaign could ever be closed**.
  `campaign_closure_guard()` now returns immediately for `app_user_role() = 'admin'`; every
  other role still gets the original refusal. Verified on the live database, both directions,
  inside a rolled-back transaction (admin closes a pending campaign ✓, UCMO still refused ✓).
- **team-targets breadcrumb** — the one deep page that had none now reads
  `Campaign › Team targets` (through `PDC.crumb`, like reporting.html).
- **Start campaign** — nothing in the UI could move a campaign out of `planning`, even though
  every page treats the first non-closed campaign as "the running campaign". A *Start* button
  in each Planning row and in the campaign hub sets `status = 'active'` after a confirmation
  that says the dates do not move. No trigger gates that transition (checked: the closure
  guard only watches `closed`, the snapshot only fires on closure), so the only side effect is
  the audit row. Confirmed in jsdom end to end: planning → active, and the button disappears
  once it is no longer Planning.
