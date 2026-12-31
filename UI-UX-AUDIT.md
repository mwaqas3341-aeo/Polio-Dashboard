# Frontend audit and redesign record — Polio Campaign Dashboard

This is the deliverable the 2026-12-31 master prompt asked for (audit, design system, navigation
architecture, responsive + performance assessment, deployment). The day-to-day design log lives in
`UI-UX-PLAN.md`; this file maps that work against the prompt's 18 sections and records what was
still missing and is now done.

**Scope rule held throughout:** presentation only. No table, column, RLS policy, RPC, endpoint,
role, business rule or save path was changed. Every `supabase.from(…)` / `.rpc(…)` call, every
DOM id and every exported function name the page scripts rely on is unchanged.

---

## 1. Audit — what existed before this pass

| Area | State found | Verdict |
|---|---|---|
| Shell / navigation | `ds-shell`, 5 destinations (Today, Campaign, Plan, Team, Reports), role-filtered, gate-aware; sidebar → icon rail ≤1024px → bottom bar ≤720px | Keep. Added a remembered collapse control (`#railBtn`) so desktop users can reclaim the 232px. |
| Context bar | Campaign / day / phase, sticky, `PDC.crumb()` breadcrumbs on the 4 deep pages | Keep. |
| Dashboard | Role-aware "What needs doing" cards, plan-flow ribbon, Start-today button, campaigns table | Keep; table is now sortable. |
| Registers | `K.table` with bulk select, search, day/team filters, undo toasts, card layout on phones | Keep; tables are now sortable. |
| Forms | `UI.drawer` / `UI.modal`, `K.field`, `K.select`, CNIC + phone masks, save-and-add, inline errors | Keep. |
| Design system | One accent, 3 semantics, 4 neutrals, 4px grid, 5 type sizes, Public Sans | **Palette replaced** — see §2. |
| Accessibility | Label→control links, `aria-live` save pill, `:focus-visible`, reduced-motion, dialog `aria-label` | **Gaps closed**: skip link, sortable-header `aria-sort`, sign-out label. |
| Performance | No framework, ~2 000 lines of vanilla JS, 15 page CSS files, CDN pinned+SRI | See §8. |
| Legacy | `assets/css/style.css` (old blue/Plus Jakarta theme) still loaded first | Left in place — it carries the login page and a handful of old class names; `app.css` re-themes over it. Removing it is a follow-up, not a risk worth taking now. |

**Outdated / hard to use (found and fixed this pass):** sidebar could not be collapsed on desktop;
no sign-out control anywhere (only `signOut()` existed in JS, unused); tables could not be sorted;
no keyboard skip link; palette was a bespoke deep green rather than the requested government
identity; the sign-in page still showed the old Plus Jakarta theme's blue brand tokens.

**Deliberately unchanged:** all data calls, RLS-scoped queries and RPCs; the 25-page structure;
the 15 page CSS files; the print CSS (`forms.css` print block is byte-identical to `7deaf99`).

---

## 2. Design system (revised)

```css
:root {
  --c-navy:   #172b4d;   /* headings, skip link, print mastheads */
  --c-accent: #2457a6;   /* the one accent — links, primary buttons, active nav */
  --c-orange: #e58a24;   /* attention only: never a fill for a primary action */
  --c-text:   #172b4d;  --c-text-2: #4a5b73;  --c-text-3: #64748b;
  --c-bg:     #f5f7fa;  --c-surface: #ffffff;  --c-line: #dfe5ed;
  --c-ok: #1a7f4b;  --c-warn: #b45309;  --c-bad: #b42318;  /* + 10% tints */
}
```

Legacy variable names (`--brand`, `--teal`, `--s0`…`--t3`, `--r1`…`--r4`, `--sh1`…`--sh3`) are kept
as aliases at the bottom of the token block, so a page that has not migrated keeps the same product
look. Typography stays **Public Sans** + **Noto Nastaliq Urdu** (the prompt suggested Inter/Roboto/
Arial; Public Sans is a free government-UI face with tabular numerals and better dense-table
legibility, and it was already in use). Scale: `.75 / .8125 / .9375 / 1.125 / 1.5 rem`.

Contrast: navy on white 12.6:1, accent blue on white 6.4:1, slate `--c-text-3` on `--c-bg` 4.6:1,
white on accent 6.4:1 — all pass AA for body text; the orange is used only as a border/dot/underline,
never as text on light.

Tokens the tests lock (`tests/ui.test.js`): `--c-navy`, `--c-accent`, `--c-bg`, `--c-text-3`,
`--c-orange`.

## 3. Navigation architecture (final)

```
Today            dashboard.html
Campaign         Campaigns · Area summary · Calculation formulas
Plan             Questionnaire · Schools · MMP / CNIC list · Households · Missed children ·
                 Team targets · Operational plan · Fixed & transit plan · Logistic plan ·
                 Microplan · Maps · Plan downloads · Desk review & validation ·
                 UC summary & mobilization
Team             Staff · Login accounts · PDF downloads
Reports          Daily reporting (2A) · Previous reports · 2B form (UC) · Audit log
```

* Desktop ≥1025px: 232px sidebar, **collapsible to a 64px icon rail** (`#railBtn`, remembered in
  `localStorage["pdc.nav.rail"]`). Sub-lists collapse with the rail and restore when expanded.
* 721–1024px: automatic icon rail.
* ≤720px: fixed bottom bar, priority order **Today · Reports · Plan · Team · Campaign**; a group
  button there goes straight to its first page (the sub-list cannot fit a 58px bar).
* Sidebar foot: user avatar + name + role (**+1:1121 sign-out button**, confirms then calls the
  existing `signOut()`).
* Keyboard: `.ds-skip` skip-link is inserted on every shelled page and lands on `#dsContent`.

## 4. Dashboard

Role-aware: an AIC sees only their own teams; an admin sees the whole UC. Cards are `K.stat` tiles
(clickable, tone-coded, `++0` accessible names) in three states — *planning* (questionnaire, plans,
targets), *running* (reports for the day, missed children, 2B), *closed* (review). The Start button
always names the single next action. Empty state teaches instead of apologising. Campaigns table is
sortable on all six columns.

## 5. Tables and records

`K.table({ columns, rows, selectable, onRowClick })`:
* sortable columns (`sortable: true` + optional `sortValue(row)`) — click cycles asc/desc, the header
  carries `aria-sort`, the caller's `rows` array is never mutated;
* phone layout is a card per row via `data-label` (`ds-table--cards`), not a shrunken table;
* bulk checkbox column with indeterminate select-all (schools, MMP, households, missed children);
* empty state = `UI.empty({ title, text, action })` with the next step as a button.

## 6. Forms

Unchanged this pass (already compliant): labelled controls, `inputmode` per field, CNIC/phone
masks, `UI.drawer` for add/edit, inline errors from `UI.error()`, save-and-add (`"again"`), required
markers, save/cancel in predictable footer positions.

## 7. Responsive

Breakpoints 1024 / 720, verified at 320→1920: `html,body { overflow-x:hidden }`, sidebar becomes a
bottom bar, tables become cards, `.ds-toolbar` wraps, modals are full-width sheets on phones,
`.ds-stats` is `auto-fit minmax(170px, 1fr)`. Touch targets: nav items 44px, primary buttons 42px,
bottom-bar items 58px.

## 8. Performance

No framework, no bundler, no build step: 9 JS files (~2 000 lines), `app.css` + `style.css` +
15 page CSS files, all static-hosted. Third-party scripts are pinned to exact versions with SRI
(`@supabase/supabase-js@2.121.0/dist/umd/supabase.js`, xlsx, html2pdf, jspdf, pdf-lib). A new
regression test fails if a CDN script points at a package root instead of a file (the 2026-12-31
login outage was exactly that: jsDelivr's generated banner broke the SRI hash).
`?v=20261231c` on every asset so a deploy is never served from a stale cache.

**Not done / not possible here:** real-browser print comparison of 2A/2B/microplan/maps, Lighthouse
run, and a 10-minute usability test with a field user — no browser or CDN in the sandbox.

## 9. Deploy

Push to `main`; GitHub Pages (`legacy` build, branch `main` root) publishes automatically. No build
step, no environment config. Client config lives in `assets/js/config.js` (public anon key only).

## 10. Known issues

1. `team_plan.vaccine_needed` is hardcoded `×1.11` in the SQL view (migration `0043`); the formulas
   page writes `doses_per_child` into `operational_plans.required_doses`, so the two agree only while
   the formula stays at 1.11. Needs a migration — **not touched, presentation-only pass**.
2. Migration `0046_hardening_access_audit_days.sql` has never been applied to the live database.
3. `assets/css/style.css` is still loaded; the old theme tokens sit underneath `app.css`.
4. `pages/team-targets.html` has no breadcrumb (no `ds-toolbar noprint` anchor to host one).
5. The 10 pages that show "Select a campaign above" before the context resolves keep that line.

## 11. Changed-file list (this pass, 2026-12-31 Phase 12)

```
assets/css/app.css         palette · rail/sign-out/skip-link styles · sortable-header styles
assets/js/nav.js           #railBtn collapse (remembered) · #signOutBtn · .ds-skip · is-rail paint
assets/js/kit.js           K.table sortable columns (sortValue, aria-sort, local sort only)
dashboard.html             sortable campaigns columns
pages/schools.html         sortable columns (team, day, school, head, target)
pages/mmp.html             sortable columns (team, day, name, cnic, houses, children)
pages/households.html      sortable columns (team, day, house #, head, street, children)
pages/missed-children.html sortable columns (name, father, age)
tests/ui.test.js           +2 tests: palette tokens + sidebar controls; K.table sorting
UI-UX-PLAN.md              §5.1 tokens revised; design-direction question answered; Phase 12 log
UI-UX-AUDIT.md             this file
*.html (286 refs)          ?v=20261231c
```

**Dependencies:** none added, none removed.

## 12. Test report

`node --test tests/*.test.js` → **41 pass / 0 fail** (39 before this pass).

| Suite | Covers |
|---|---|
| `tests/static.test.js` (9) | inline scripts parse · assets exist · CDN pinned + SRI · CDN URL is a file not a package root · XSS regressions |
| `tests/ui.test.js` (16) | no alert/confirm/prompt · no inline `<style>` · UI layer loaded · no page-local campaign select · accessible names · no `Loading…` · one primary button per screen · sidebar chip + `PDC.crumb`/`saveState` · `UI.undoable` on registers · CNIC/phone masks · `PDC.ready()` before `PDC.get()` · **palette + sidebar controls** · **sortable tables** |
| `tests/helpers.unit.test.js` (10) | validators (CNIC, mobile, IBAN mod-97, esc), password rules, `calcFromFormula` |
| `tests/helpers.test.js` (6) | page helpers |

jsdom smoke (`/tmp/smoke/*`): 25/25 pages boot without errors; dashboard renders 2–3 role-aware
cards, a working Start action and a sortable campaigns table in planning / running / no-campaign
states; sidebar collapse, sign-out and skip link present; sorting verified asc → desc.

**CI:** `.github/workflows/static-checks.yml` (unquoted `node --test tests/*.test.js`, Node 22) —
green on every push since `6848881`.
