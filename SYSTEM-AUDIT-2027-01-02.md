# System audit — plan generation to print (2027-01-02)

Scope: plan questionnaire (`plan-setup.html`, `PS` gate in `nav.js`) → operational
plans & day maps (`operational-plan.html`) → microplan sheets & figures
(`microplan.html`) → computerized maps (`digitize-map.html`, `autoconvert.js`) →
reporting forms (`forms.js`: desk review, field validation, tour plan, UC summary,
2A/2B) → PDF/print (`pdfx.js`, `download-micro-plan.html`, `pdf-downloads.html`,
`maps.html`, supervision/UC form pages) → database (migrations, triggers, RLS).
Live-database spot checks were run (project `zeqbepueevdnhlvoykvz`).

## Verdict in one paragraph

The **database foundation is stronger than the presentation layer**. Totals,
targets and the digitization approval gate are maintained by triggers/RLS, and
the live data is internally consistent (0 mismatches between
`operational_plans.total_children` and its components, 0 between stored
school/MMP totals and assignments, migrations applied through
`20270102053757 computerized_team_day_maps`). The weaknesses are concentrated
where data becomes paper: **printed forms can look complete when data is
missing**, there are **three overlapping sources of target/coverage truth**,
the microplan PDF path depends on a hidden iframe and `eval()`, and
**computerized maps never reach any generated PDF**. The system is also still
at seed scale (2 campaigns with plans, 1 daily report, 0 prepared 2A forms, 1
digitization), so this is the right moment to harden before scale.

## What's already good

- DB triggers recompute plan totals/doses/capsules and auto-prepare
  `team_targets` only for submitted plans whose questionnaire is confirmed
  (migrations 0020→0046); verified consistent in live data.
- One formula definition (`calcFromFormula` in `supabaseClient.js`) mirrors the
  DB trigger so the on-screen preview matches the saved row.
- Digitization approval (boundary+route+start+end+landmark) is enforced in the
  database, not only in `computermap.js:summarize`.
- Renderers escape consistently (`FS.esc`/`esc`); PDFX verifies the generated
  bytes and its preview shows the exact file that downloads.
- Pure-logic test coverage where it matters most (autoconvert, CNIC PDF,
  outbox) runs in CI.

## P1 — correctness and trust in printed output

1. **Missing data prints as zero, silently.**
   - `FS.cell`/`FS.rv` return 0 for teams with no daily report; a printed 2A for
     a day with, say, 2 of 5 teams reported shows three rows of zeros. The
     header counts reported teams, but the rows themselves don't say
     "not reported". (`forms.js` — by design comment "Anything not reported
     shows 0", but nothing on the paper distinguishes 0-reported from
     not-reported.)
   - `FS.loadBase` ignores query errors: `B.formsErr` is stored and **never
     read anywhere**. A failed `campaign_forms`/`daily_reports` fetch renders a
     plausible-looking blank/zero form instead of an error.
   **Fix:** grey/"—" cells (or a "Not reported" row marker) for missing reports;
   surface `formsErr`/any load error as a banner and refuse to print on
   critical-table failure.

2. **"Plan completed" on the download page means questionnaire-only.**
   `download-micro-plan.html` sets `a.done` from `PS.teamDone` (MMP+school
   questions answered + confirmed). An AIC can be marked complete — and the
   Download button enabled — with empty operational plans, no figures and no
   maps (which then print as placeholder pages). The capsule question
   (`PS.capsDone`) isn't even part of it.
   **Fix:** a readiness checklist per AIC (questionnaire → day plans submitted →
   figures saved → maps uploaded → computerized optional) and gate the download
   on the items the PDF actually contains.

3. **Computerized maps never reach a generated PDF.**
   `FS.aicMaps` (staff PDFs) and `PDFX.assemble` (microplan PDF) embed only the
   uploaded photos. The photo+computerized side-by-side exists only in
   `maps.html` browser print. All digitization review work is invisible in the
   official outputs.
   **Fix (homework Phase 4):** add the computerized sheet (SVG render, as in
   `maps.html:sheetSplit`) as an optional part in both PDF paths.

4. **`twoAPdf` hard-codes catch-up days 1–3** (`for d<=3`) while
   `FS.nCatch` allows up to 5 — catch-up days 4–5 reports never print.
   **Fix:** use `FS.nCatch(B)`.

5. **2A vaccine summary column is mislabelled.** The "Total Vaccine Record"
   table heads the third numeric column **Returned** but computes
   *remaining = received − used*; meanwhile fixed/transit columns do have a
   real `vaccine_doses_returned`. Same word, two meanings, on an official form.
   **Fix:** rename to Remaining (and keep Returned only where it is returned).

## P2 — consistency: too many sources of truth

6. **Team identity is split: `team_id` (UUID) vs `team_no` (string).**
   Plans, day maps and digitizations key by `team_id`; `daily_reports`,
   `team_targets`, `school_assignments`, `mmp_assignments`,
   `missed_children` key by `team_no`. Renumbering a team, moving it to another
   AIC, or two UCs sharing numbers orphans history and can mis-aggregate
   (every `FS.rep`/`FS.tgt` lookup is by `team_no`). DB triggers also join
   through `team_no` (`plan_children_totals`).
   **Fix (structural):** add `team_id` to the reporting tables (keep `team_no`
   as a display snapshot), backfill, switch joins, keep `team_no` read-only.

7. **Three overlapping target/coverage systems.**
   (a) `operational_plans` (trigger-maintained totals, the de-facto truth);
   (b) `team_targets` — auto-prepared from plans when submitted+confirmed, but
   hand-typed rows are never overwritten, and `FS.cell` silently prefers the
   plan, so the Team Targets page can show a different number from the printed
   2A with no indication which won;
   (c) questionnaire coverage entries (`mmp_cov`/`sch_cov` JSON in
   `plan_setup`) recording children *covered* per school/MMP, while the
   operational-plan page maintains the *registered* lists in
   `school_assignments`/`mmp_assignments` — the same entities entered in two
   places, in two shapes.
   **Fix:** one coverage ledger keyed by assignment id; show target source
   (plan/manual) wherever a target is displayed; reconcile report for
   diverged manual targets.

8. **Desk-review auto-scores inflate.**
   `FS.deskAuto` unconditionally marks indicators 31–33 (supervision plan
   exists/has dates/has reasons) as "1" because a tour plan is generated —
   whether or not any visit was actually planned with a chosen team.
   Several other indicators are decided by exact-string matches against Urdu
   figure values. Magic indices (0–38) make this hard to audit.
   **Fix:** leave unverifiable indicators blank (the file's own stated rule)
   instead of defaulting pass; name the indices.

9. **Save behaviour is inconsistent.**
   Questionnaire answers autosave; microplan **figures** save only via an
   explicit button, with no dirty warning on navigate-away (typed figures
   re-render the sheet in memory, so they *print* correctly but are lost on
   reload). `FS.saveForm` is last-write-wins (update by id, no `updated_at`
   check) — two tabs/users silently overwrite each other.
   **Fix:** autosave/confirm-dirty for figures like the questionnaire;
   optimistic-concurrency check in `saveForm`.

10. **The plan gate is approximate.**
    `PS.gate` evaluates the *latest* campaign by `start_date`, not the
    campaign selected in the context bar; it fails open on any query error
    (deliberate, but silent); and its result is cached for the page's lifetime.
    Deleting a school/MMP assignment after confirmation doesn't unconfirm the
    team (only in-page edits reset `confirmed`), though the DB target trigger
    uses the same weak check.
    **Fix:** gate on the selected campaign; show *why* it's open when it
    fails open; revalidate confirmation in the target trigger.

11. **Plan data the converter ignores.**
    `autoSeedFromPlan` returns `placeName` (community vaccination place) which
    the digitize page displays but `autoconvert.js` never uses — the seeded
    vaccination place never becomes a landmark, even though approval needs
    one. `working_order` is free text (seed data shows `"."` placeholders) and
    can't seed route direction.
    **Fix:** emit the vaccination place as a landmark attached to the nearest
    route stop when no landmark was detected; make working order structured
    (or drop the field).

## P3 — print/PDF pipeline robustness and performance

12. **Hidden-iframe + `eval()` coupling (`download-micro-plan.html`).**
    Sheets are harvested from a live `microplan.html` iframe via
    `cw.eval(...)` with 250 ms polling loops (up to ~50 s) and a comment
    admitting a race with the frame's own load. Any rename of microplan DOM
    ids breaks downloads with a generic error; inline styles had to be
    special-cased (and the linked-stylesheet miss was a real bug until this
    week). The custom preview also joins sheets into one scrolling block, so
    preview ≠ the paginated PDF, unlike `PDFX.preview` used elsewhere.
    **Fix:** extract microplan sheet renderers into a shared JS module
    (like `FS.*`) callable from both pages; delete the iframe.

13. **Memory on multi-AIC downloads.** `buildParts` collects every map as a
    full-resolution data URL before `assemble` starts (all-AICs = up to ~128
    images); `FS.imgData` never downscales. `prepImage` caps embedding size
    but the strings are all held at once. Low-end phones will jank/OOM.
    **Fix:** downscale at fetch (max ~2000 px JPEG) and/or assemble in a
    streaming pass that fetches per part.

14. **`PDFX.verify` checks only page 1** for ink. A multi-page PDF with blank
    later pages (e.g. an image that failed to decode) passes verification.
    **Fix:** sample first/middle/last pages (or all under a size cap).

15. **Browser-print landscape relies on named pages** (`page: land` in
    `forms.css`). Chrome honours them; Firefox does not, so 2A/2B browser
    prints fall back to portrait. The PDFX path (the primary one) is fine.
    **Fix:** document PDFX as the supported path, or add a print stylesheet
    that also constrains width/offers landscape via `@page size` on the
    document when only 2A/2B sheets are shown.

16. **Single-CDN rendering stack** (html2pdf/html2canvas/pdf-lib via jsDelivr,
    SRI-pinned). Correct failure messaging exists, but there is no offline
    fallback and the FIT layout loop is browser-only math with no unit tests —
    extract the pure fit-width computation so it can be tested in node.

## P4 — platform, data scale, testing

17. **No rendering tests for print.** The suite (129 tests) pins strings and
    pure logic well, but nothing renders a sheet and counts pages, and
    `FS.render*` functions have no golden-fixture tests with a fixed `B`.
    Every print regression so far (unstyled sheets, portrait maps, clipped
    fit) reached production because only static pins guard it.
    **Fix:** golden fixtures for the main renderers; a headless pass
    (Playwright/Chromium print-to-PDF) asserting page counts per sheet type —
    at minimum as a CI smoke job.

18. **`loadBase` loads whole tables** (`select *` on `daily_reports`,
    `operational_plans`, all `campaign_forms` JSON) for every page that uses
    it, and `microplan.html` re-implements its own near-identical load
    instead of sharing it — two loaders to keep in sync, differing in
    keys (`team_no` vs `team_id`) and error handling.
    **Fix:** one loader, column-scoped selects, shared error surfacing (see #1).

19. **Manual cache-stamp bumps** (`?v=20270102d` ×271). One missed file =
    stale JS in the field, which has already caused a production bug
    (tainted-canvas recurrence). **Fix:** generate stamps in a tiny build
    step, or add a CI check that the stamp matches the commit/`git log` date.

20. **Unexercised surface.** No `prepared_forms` rows, one daily report, no
    saved desk/field/tour/SM forms in live data — the entire reporting-forms
    print chain is effectively untested in production conditions. Treat the
    next campaign's first full run as a dress rehearsal with the P1 fixes in.

## Suggested order

- **Phase A (quick, no schema change):** #1 missing-data honesty on prints
  (2A row markers + load-error banner), #2 readiness checklist, #4 catch-up
  loop, #5 column label, #14 verify sampling, #13 image downscale-at-fetch.
- **Phase B (consistency):** #7 target/coverage reconciliation + source
  badges, #8 desk-auto honesty, #9 figures autosave + saveForm concurrency,
  #10 gate on selected campaign, #11 placeName landmark + structured
  working order.
- **Phase C (structural):** #6 `team_id` keys for reporting tables, #12 shared
  sheet-renderer module (kill the iframe), #3 computerized maps in generated
  PDFs, #17 headless print tests + golden fixtures, #18 single loader,
  #19 stamp automation.
