# UI/UX Change Plan — Polio Campaign Dashboard

**Status:** proposal for sign-off. Nothing here is implemented yet — the codebase is as it stands after the review fixes (branch `arena/fc5557f4-polio-dashboard`).
**Goal:** take the app from "everything is on 26 menu links and 6 dropdowns before you can type anything" to a tool a UCMO or Area Incharge can use on a phone, at 11 p.m., without training.

The plan is written against what the code actually does today. Every number in the "today" columns was counted from the repo at the time of writing, not estimated.

---

## 1. What the user sees today

A quick tour of the real problems, in the order a new user meets them.

### 1.1 The menu is the problem

`assets/js/nav.js` puts **25 working links** in **3 dropdown groups** (Campaign 6, Staff 3, Plan 16), plus Dashboard and Download Micro Plan. It is the same for everybody: a UCMO, an admin, a district coordinator, an Area Incharge and a team member all get the identical 27-entry menu. The only per-role filter in the whole file is one line that removes *Login accounts* for non-admins (`applyRoleGate`).

The labels themselves are a dictionary of the author's vocabulary, not the user's:

| Label in the menu today | What a first-time user reads |
|---|---|
| `1. Plan questionnaire (answer first)` | "answer first"? a numbered item, odd |
| `Register totals (reference)` | reference for what? |
| `Team targets (set by AIC)` | is this for the AIC, or does the AIC set it? |
| `Logistic plan (from targets)` | is this an input or an output? |
| `Area Incharge summary` | summary of what? |
| `Fixed & Transit plan` | is this a different plan from "Operational Plan"? |
| `Microplan (auto)` | "auto" what? |
| `Supervisory plan, desk review, validation` | three things in one menu item |

16 items sit inside Plan Management for **everybody**, including a UCMO who will never set a team target and an Area Incharge who cannot touch staff or campaigns. People give up here: the menu itself is the training course.

### 1.2 A page opens with 2–4 dropdowns before you can see anything

Every scoping screen asks the user to re-choose the same three things. Counted from the page bodies:

| Page | Controls before first useful content |
|---|---|
| `reporting.html` | Campaign, **Area Incharge**, Day — three dropdowns |
| `operational-plan.html` | Campaign, Area Incharge |
| `microplan.html` | Campaign, Area Incharge, Team |
| `plan-setup.html` | Campaign, Area Incharge |
| `report-2b.html` | Campaign, Day, Catch-up day? |
| `pdf-downloads.html` | Campaign, "What do you want to download?", Area Incharge |
| `maps.html` | Campaign, Area Incharge, "Print all Area Incharges" checkbox |
| `team-targets.html` | Campaign, Team no., Campaign day **and then 4 number fields** for a target that was already computed somewhere else |
| `schools.html` | "Add a school" (7 fields) above "Assign a school" (5 fields) above the table that holds the answer |

None of these choices is remembered. `localStorage` is used on exactly **one** page in the whole app (`staff.html`, for collapsed AIC cards). Re-open Reporting tomorrow morning and it is back to the same default campaign/day/AIC. `?campaign=` in the URL is read on **3 pages out of 35**.

### 1.3 The app explains itself in paragraphs

The pages contain **2,929 words** of prose above the tables. That is not a documentation page — it is what the user has to read to find the button. The worst offenders:

- `pages/team-targets.html` — **198 words** in two `<p>`s before the form, including an **88-word** paragraph and a **99-word** paragraph explaining why the total is the sum of three things. The form below it has 7 number inputs.
- `pages/accounts.html` — **170 words** in one 99-word paragraph mixing three rules (first password = CNIC, only a UCMO/admin creates logins, one login per team).
- `pages/logistics.html` — **104 words** opening with *"…while your Vitamin A capsule rule and carrier/DDM-card ratios are pending confirmation (see the requirement map)"*. That is a note to the developer, printed on a production screen.
- `pages/schools.html` — **132 words** spread over three cards, each starting with a `<h2>` and a sentence.

Some of these are literally code review artefacts still on screen: *"pending confirmation", "see the requirement map", "the assumption above"*. A user cannot act on any of it.

### 1.4 The same job is spread over many screens

An Area Incharge preparing a campaign from scratch must visit, in order, roughly: `plan-setup` → `schools` → `mmp` → `households` → `missed-children` → `team-targets` → `team-plan` → `operational-plan` → `fixed-transit-plan` → `maps` → `microplan` → check → `reporting`. Twelve destinations, no shared header, no indication of where they are in that sequence, and each one asking again "which campaign?".

The campaign flow is knowable — the code already encodes it (`plan-setup.html` unlocks the rest via the `data-gate` attribute, and `PS.gate()` computes "capsule question done, N of M teams confirmed"). It is just never shown as a flow.

### 1.5 Consistency debt (the thing that makes the UI feel cheap)

| Metric | Today |
|---|---|
| Pages | 35 (26 with navigation, 8 redirect stubs, 1 password page) |
| Inline `<style>` blocks | **22,236 characters** spread across 15 pages |
| CSS classes used in pages but defined nowhere in `style.css` | **120** |
| `alert()` calls / `confirm()` calls | 49 / 30 |
| Inline `onclick=` handlers | 82 |
| Inline `style="…"` attributes | 249 |
| `<label for="…">` (explicit label association) | **3** for **208** `<label>`s |
| `aria-*` attributes in the whole app | **2** |
| `role=` attributes | **1** |
| `tabindex` | **0** |
| `prefers-reduced-motion` | none |
| `:focus-visible` styling | none (focus ring is a box-shadow on `:focus` only) |
| Toast / notification system | none — success and error messages are scattered into per-page `#msg` / `#err` divs (6 pages use their own `id="msg"`) |
| Modal system | none — two ad-hoc overlays (`operational-plan.html`, `staff.html`), rest of the app uses `confirm()` |
| Shared `$(id)` helper | re-declared on **16 pages** |
| Own `esc()` helper | still re-declared on **4 pages** |

Each of these is small. Together they mean every page has its own idea of what an error looks like, where a message appears, how a dialog opens and what a card is.

### 1.6 The shell is a dark top bar with dropdowns

`assets/css/style.css` styles `.sidebar` as a **sticky 60 px dark bar across the top** (the comment in the file says so: "the old sidebar mount"). Three mega-dropdowns open from it; each menu is up to 16 entries long and `max-height:75vh` scrolling. Below 820 px the whole thing collapses into a burger that stacks all three groups vertically.

What this means in practice:

- On a phone (the likely device for a field AIC) the menu is a long scroll of 27 items with no grouping cues once opened.
- There is no persistent "you are here".
- There is no contextual area (no breadcrumb, no campaign switcher, no "what's next").
- Everything is inside `.main` with `max-width:1280px`, which is fine on a laptop and very wide on a 24" monitor; a print-heavy app is being viewed in a desktop grid.

### 1.7 Look and feel

The CSS is well-organised for its size (145 lines, tokens in `:root`, one accent colour per module) but it is a generic blue SaaS theme: gradient buttons, a coloured top edge on every card, uppercase micro-labels, KPI cards with `border-left:5px solid`. It reads as a template rather than a government health tool. It is also hard to scan: cards, KPI tiles, `dl-panel`, `module-card`, `section-title` and plain tables all compete at the same visual weight.

Typography is `Plus Jakarta Sans` from Google Fonts, `JetBrains Mono` for numbers, `Noto Nastaliq Urdu` for the 14 `dir="rtl"` areas — that part is genuinely good and should be kept.

---

## 2. What "professional and easy to use" means here

Six principles, in priority order. Every decision in the rest of the plan follows from them.

1. **One job per screen.** A screen answers one question and has one obvious next action.
2. **The app remembers.** Campaign, UC, AIC, day and filters persist between visits (`localStorage` + URL), so a page opens showing data, not dropdowns.
3. **Don't make the user pick what we already know.** If the user is an AIC, the AIC is them. If the user has one UC, do not ask which UC.
4. **Show, don't explain.** A sentence that describes the screen goes in a tooltip, an info icon or the README. Blank rows say what to do next; errors say what to do next.
5. **The workflow is visible.** A flow header shows where this screen sits, what is done and what is left.
6. **One visual language.** Two CSS files, one component set, no inline styles, no per-page `<style>`.

And two constraints from the existing app that the plan preserves:

- **Official formats are non-negotiable.** 2A, 2B, microplan, desk review and the rest are printed official sheets. They keep their exact layout and `forms.css` print rules; the redesign happens *around* them (the shell, the wrappers, the way you get to them), never inside the printed page.
- **Urdu/RTL is first-class.** `dir="rtl"` regions, `Noto Nastaliq Urdu`, the Urdu day labels stay.

---

## 3. Information architecture

### 3.1 From 27 links to 5 destinations

Reorganise by **the user's job**, not by the author's data model. The 25 working pages are kept; their entry points change.

```
┌──────────────────────────────────────────────────────────────────┐
│  Polio Campaign Dashboard           [Campaign ▾]  [UC ▾]   👤     │   ← persistent context bar
├────────────┬─────────────────────────────────────────────────────┤
│  ⌂ Today   │                                                     │
│  ⚑ Campaign│                    (page content)                   │
│  ▤ Plan    │                                                     │
│  👥 Team   │                                                     │
│  ▦ Reports │                                                     │
│  ⚙ Settings│                                                     │
└────────────┴─────────────────────────────────────────────────────┘
```

Six destinations. Each is a **hub page**, not one form: it opens on the thing you do most, with the rest of its screens one click away.

| Destination | What lives there | Who sees it |
|---|---|---|
| **Today** | The role's dashboard: "what needs doing now" (missing reports, unconfirmed teams, drafts), plus a single active-campaign card. This replaces the current `dashboard.html` module grid. | everyone |
| **Campaign** | Campaign list, create, edit, dates/days, status, copy-forward, plus the **planning flow header** (see 4.1). `campaigns.html`, `formulas.html` (now a "Calculation settings" tab), `area-summary.html` | admin, district_coordinator, ucmo, aic (read) |
| **Plan** | The four registers (`schools`, `mmp`, `households`, `missed-children`), team targets, the operational / fixed-transit plans, maps, microplan, DDH/2A downloads | aic, ucmo, admin |
| **Team** | `staff.html`, `accounts.html`, `pdf-downloads.html` | ucmo, admin, district_coordinator |
| **Reports** | `reporting.html` (2A), `report-2b.html`, `reporting-history.html`, `audit-log.html`, `supervision` pages | ucmo, admin, aic (own), viewer (read) |
| **Settings** | Calculation formulas, personal password change, (later) notification preferences | everyone |

**Role-based menu.** The single biggest complexity win, and the cheapest: filter the menu by `profiles.role`. AIC never sees Team Management; UCMO never sees team-targets entry; viewer sees only Today and Reports. Rough cut:

| Entry | admin | district_coord | ucmo | aic | encoder | viewer |
|---|---|---|---|---|---|---|
| Today | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Campaign (edit) | ✓ | ✓ | ✓ | — | — | — |
| Campaign (view) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Plan · registers | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| Plan · targets | ✓ | ✓ | ✓ | ✓ | — | — |
| Plan · operational plan | ✓ | ✓ | ✓ | ✓ | — | — |
| Plan · microplan / maps | ✓ | ✓ | ✓ | ✓ | — | ✓ |
| Team | ✓ | ✓ | ✓ | — | — | — |
| Reports · 2A entry | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| Reports · 2B | ✓ | ✓ | ✓ | — | ✓ | ✓ |
| Reports · audit log | ✓ | ✓ | — | — | — | — |
| Settings · formulas | ✓ | ✓ | ✓ | — | — | — |

*(Confirms exactly the split the RLS already enforces — this table is only the menu. The database stays the authority.)*

### 3.2 Page inventory: keep, merge, retire

| Pages today | Decision | Why |
|---|---|---|
| 8 redirect stubs (`teams`, `daily-reports`, `two-a-form`, `cnic-lists`, `staff-pdf`, `ddm-cards`, `payments`, `uc-package`) | **Retire** (delete after one release; nav no longer links them) | They are already redirects; keeping them adds noise to search results and the mental model |
| `dashboard.html` + the module-card grid | **Rebuild as "Today"** | Today is role-driven content; the 4 module cards are a second navigation system competing with the menu |
| `campaigns.html` | Split: campaign list goes under Campaign; detail form becomes "Plan campaign" inside the flow | 389 words of prose + 6 cards + 9 buttons on one page is why the app feels complicated |
| `formulas.html` | Move under **Settings** | It is not a campaign workflow step; it is a per-UC constant |
| `team-plan.html` ("Register totals (reference)") | **Fold into `logistics.html` / `team-targets.html` as a collapsible panel** | It is a reference view of data already visible elsewhere; as a standalone menu item it is confusing |
| `area-summary.html` + `logistics.html` | Keep, but move inside Plan → Outputs | They are derived reports, not inputs |
| `supervision.html` | Merge into `supervision-forms.html` (tabs) | Two near-identical names in the menu today |
| rest (schools, mmp, households, missed-children, team-targets, operational-plan, fixed-transit-plan, microplan, maps, plan-setup, reporting, report-2b, reporting-history, accounts, staff, audit-log, pdf-downloads, download-micro-plan, change-password) | **Keep, rebuilt** | |

Net: **27 menu entries → 6 destinations, 6 sub-sections, ~18 screens.** Same capability, a third of the choices.

---

## 4. The core interaction changes

These are the things that will actually make it feel easier, in priority order.

### 4.1 A persistent context bar (fixes §1.2)

One shared `assets/js/shell.js` renders the top bar on every page:

```
Campaign: [NID February 2026 ▾]   Union Council: [Fateh Pur Urban ▾]   ⓘ  farhan@… ▾
```

Rules:

- **It remembers.** The chosen campaign/UC/day is written to `localStorage` (`pdc.context`) and read back on every page. A page opened from the menu arrives already scoped.
- **It flows through the URL.** `?campaign=<id>&day=<n>` is written on navigation so links are shareable and the back button works. (Already done on 3 pages — extend to all.)
- **It hides what the user cannot change.** An AIC has one UC: that chip is text, not a dropdown. An AIC's "Area Incharge" selector on Reporting is them, prefilled and disabled — already the case on 1 page, do it on all.
- **One place to change context.** Today each page has its own `campSel`; after the change, the bar owns the campaign and pages listen to a `context:changed` event.
- **The current phase is shown**: "Planning" / "Campaign (day 2 of 3)" / "Catch-up" — derived from the campaign row, not a new field.

This one component removes **~22 campaign dropdowns, ~9 AIC dropdowns, 3 day dropdowns** from the page bodies.

### 4.2 The planning flow (fixes §1.4)

The unlock logic already exists (`PS.gate()` in `nav.js`: capsule question + every team confirmed). Turn it into a visible **flow ribbon** across the top of the Plan hub and each planning page:

```
① Questionnaire ✓  ─  ② Registers 3/4  ─  ③ Targets ✓  ─  ④ Operational plan 2/3  ─  ⑤ Print & submit
```

- Each step is a link, shows ✓ / `n of m` from real counts, and the current step is highlighted.
- It replaces the "Plan Management is locked until…" warning card and the padlock icons on menu links.
- A locked step explains in place: *"Confirm the questionnaire for each team to unlock the registers"* with a single **Continue** button — no `alert()`.

### 4.3 One shared component kit (fixes §1.5)

New shared files, replacing per-page copies:

| File | Contents | Replaces |
|---|---|---|
| `assets/css/app.css` | Design tokens, shell, components (§5) | style.css + the 15 inline `<style>` blocks |
| `assets/js/ui.js` | `UI.toast()`, `UI.confirm()`, `UI.modal()`, `UI.skeleton()`, `UI.empty()`, `UI.error()`, `UI.busy(button, on)` | 49 `alert()`, 30 `confirm()`, 20 "Loading…", 50 `empty-state` divs, 6 per-page `#msg` blocks |
| `assets/js/kit.js` | `h(tag, props, …children)` element builder; `Field`, `DataTable`, `Toolbar`, `Pill`, `Stat` builders | 16 copies of `const $`, 82 `onclick=`, 249 inline `style=` |
| `assets/js/context.js` | Reads/writes the context bar, fires `context:changed` | 22 campaign selects |

Two rules that come with it, enforced by a new test in `tests/`:

- **No `alert`/`confirm`/`prompt` in `pages/`.** `tests/ui.test.js` fails the build on a new one.
- **No new inline `<style>`.** Same test.

Phased: the kit lands first and is adopted page by page, so there is never a big-bang rewrite.

### 4.4 Say what to do, not why the code is like that (fixes §1.3)

Rewrite every explanatory paragraph to one of four forms:

| Old (verbatim from the repo) | New |
|---|---|
| *"Driven by your Team Targets (not the auto-computed register totals), using standard EPI conventions while your Vitamin A capsule rule and carrier/DDM-card ratios are pending confirmation (see the requirement map): blue capsule → children under 12 months…"* (`logistics.html`, 104 words) | A 2-line summary plus ⓘ **"How these figures are calculated"** which opens a panel. The pending-confirmation note is removed from the screen (it belongs in the changelog); if the rule is still unsettled, the affected column gets a small "assumption" pill. |
| The 198-word preamble on `team-targets.html` | The form itself makes the rule obvious: three fields, a live total, and a "these add up to the total" hint under each. |
| *"Each person signs in with their 13-digit CNIC as the username and the same CNIC as the first password. Passwords are not changed by users; only an administrator can reset them. Only an administrator or the UCMO…"* (`accounts.html`, 170 words) | A "How logins work" info panel; on the screen just: **Create logins** button + a 6-column table. |
| "Loading…" inside every card | A skeleton row (3 lines, shimmer) |
| `<p class="muted">No campaigns yet. <a…>` | `UI.empty({title, hint, action})` — consistent block, one primary button |

Target: **under 300 words of prose across the whole app**, everything else behind an info icon.

### 4.5 Forms, tables and errors (fixes the day-to-day friction)

- **Sticky action bar** on every long form: primary action bottom-right, always visible (the Operational Plan editor and the 2A grid are the two that need it most).
- **Inline validation** on blur using the existing `Validate` (already written, barely used): CNIC mask `XXXXX-XXXXXXX-X`, mobile `03XX-XXXXXXX`, IBAN checksum, with the error under the field and the `aria-describedby` wired up.
- **Unsaved-changes guard** on forms that can lose work (today only the Operational Plan editor has one, and it uses `confirm()`).
- **Tables:** search + filter + sort, a sticky header, a sticky first column on wide tables (the 2A grid has ~20 columns), row click = open, no row-click conflicts with the inline `onclick` handlers.
- **Errors**: `UI.error(error)` turns a Supabase error into "what happened / what to do" using a small map (RLS denial → "You don't have access to this record"; `23505` → "Already exists"; network → "Connection lost, retrying…"), with the raw message behind **Details** for admins.
- **Bulk actions** where the app already loops: "Create logins for all without one" (exists, keep) → extend to "Confirm all teams" on the questionnaire, "Mark all done" on checklists.

### 4.6 Progressive disclosure (fixes the "too much" feeling directly)

Concretely, on the worst pages:

**`team-targets.html` (the most complained-about shape)**
```
Targets for [Team 3 ▾] on [Day 2 ▾]                        [ Pull from registers ]

School children     20        ┐
Household children  35        ├─  Total 60 children  ·  67 doses
MMP / HRMP children  5        ┘
Households (houses) 12

[ Save target ]                                    ✓ Saved 2 min ago
```
Three always-present parts, one live total, the reference pull is a button not a paragraph.

**`reporting.html` (2A entry)** — the 168-line page with 12 buttons and 5 sections becomes:
```
Reporting › Day 2 of 3        [ Save report ]  [ Download 2A ▾ ]

[ Mobile / CBV (3 teams) ]  [ Fixed & Transit (2) ]    ← tabs, was two stacked grids
  Team | … 20 columns …  (sticky header, sticky Team column)
[ Children still missed (final day) ]                    ← only on the last day, was always shown
[ Prepared 2A forms ▾ ]                                   ← collapsed, was a full card
```
The 6 buttons become 2 primary + a dropdown menu. The giant "2A form — all days of this Area Incharge" print preview below the fold moves to its own tab/route (it is a print artefact, not an input).

**`schools.html`, `mmp.html`, `households.html`** — the classic "Add" form on top of the table becomes:
```
School list (31)                                [ + Add school ]
[ search … ] [ team ▾ ] [ day ▾ ]  [ Export ⬇ ]
table…
```
"Add school" opens a modal/drawer; the table is the page. Editing a row happens in place (already possible) or in the same drawer.

**`operational-plan.html`** — the day grid + full-screen editor is the best-built page in the app; keep its structure, give it the sticky action bar, the new shell, and move its "Reports (Excel)" buttons into the Download menu.

### 4.7 Mobile

The field user is on a phone. Today the only mobile affordance is a burger menu at 820 px.

- Sidebar → **bottom tab bar** under 640 px (5 icons, labels), because thumbs, not fingertips.
- Every table gets a **card list** variant on small screens (`DataTable` renders both; CSS picks), or horizontal scroll with a sticky first column where a card makes no sense (the 2A grid).
- Touch targets ≥ 44 px (today: `.btn.small` is ~28 px tall, most inline links smaller).
- `input` font-size ≥ 16 px on mobile to stop iOS zooming (today `.9rem`).
- The context bar collapses to one chip ("NID Feb · Day 2 ▾") that opens a picker sheet.

### 4.8 Print stays exactly as it is

Everything printed is official: 2A, 2B, microplan (Urdu, A4 landscape), desk review, UC summary, maps, CNIC cards. Those keep `forms.css` untouched. The redesign only changes the screen chrome around them and adds:
- a consistent "Print / Save as PDF" button in the page header,
- a print preview step (`PDFX.preview`, already exists) rather than opening a raw tab,
- the `@media print` rules scoped per document type so the new shell never leaks into a printout (verified by a print smoke test in the plan's phase 6).

---

## 5. Visual design system

A restrained, document-first look: mostly white, one accent, system-ish type, and a lot more whitespace. The aim is a government statistical tool (think UK ONS / OCHA dashboards), not a startup landing page.

### 5.1 Tokens

```css
:root {
  /* Colour — government-administration identity (revised 2026-12-31, see Phase 12):
     navy #172B4D · professional blue #2457A6 · slate #64748B · light #F5F7FA · orange #E58A24 */
  --c-navy: #172b4d;              /* headings, skip link, print mastheads */
  --c-accent: #2457a6;            /* the one accent: links, primary buttons, active nav */
  --c-accent-weak: #eaf1fb;
  --c-orange: #e58a24;            /* attention only — never a fill for primary actions */
  --c-text: #172b4d;  --c-text-2: #4a5b73;  --c-text-3: #64748b;
  --c-bg: #f5f7fa;    --c-surface: #ffffff;  --c-line: #dfe5ed;
  --c-ok: #1a7f4b;  --c-warn: #b45309;  --c-bad: #b42318;   /* each with a 10% tint */
  /* Spacing — 4px grid, 7 steps only */
  --sp-1: 4px; --sp-2: 8px; --sp-3: 12px; --sp-4: 16px; --sp-5: 24px; --sp-6: 32px; --sp-7: 48px;
  /* Type — one family, 5 sizes, no monospace for body */
  --font: 'Public Sans', system-ui, -apple-system, 'Segoe UI', sans-serif;   /* tall x-height, tabular numerals, free */
  --font-ur: 'Noto Nastaliq Urdu', serif;
  --fs-xs: .75rem; --fs-sm: .8125rem; --fs-md: .9375rem; --fs-lg: 1.125rem; --fs-xl: 1.5rem;
  /* Radius & elevation */
  --r-sm: 6px; --r-md: 10px;
  --shadow-1: 0 1px 2px rgba(15,23,42,.06);
  --shadow-2: 0 8px 24px rgba(15,23,42,.10);
}
```

Notes: `Public Sans` is a free, high-legibility UI face (and better than Jakarta for dense numbers); keep `tabular-nums` everywhere numbers line up (`font-variant-numeric: tabular-nums`). Set a dark-mode token set once so `prefers-color-scheme: dark` can be enabled later without touching components (not shipped in phase 1 — just don't paint hex values into components).

### 5.2 Component list (the whole kit)

| Component | Replaces | Visual rules |
|---|---|---|
| **AppShell** (sidebar + context bar + content) | `.app-shell`, `.sidebar`, `.nav-*` | 240 px sidebar > 1024 px, icon rail 64 px 640–1024, bottom tab bar < 640 |
| **ContextBar** | 22 `campSel` selects | 48 px, two chips + user menu, sticky |
| **PageHeader** | `.topbar` | title + subtitle (one line) + 1 primary action max |
| **Card** | `.card` | white, 1 px line, 10 px radius, 16 px padding, **no coloured top edge** |
| **Section** | `.section-title` | 13 px semibold sentence case + optional info icon, no uppercase, no rule line |
| **Stat** | `.kpi` | label above, big tabular number, delta line; no left border; warning state = amber number only |
| **Button** | `.btn` | 4 variants (primary, secondary, ghost, danger) × 2 sizes (40 px, 32 px); no gradients; focus ring 2 px offset |
| **Field** | `<label>` + input | label above (12 px, sentence case), 40 px control, help text, error text, `id`/`for`/`aria-describedby` always |
| **Table** | `table` | 14 px, header row on `--c-bg`, no zebra, sticky header, numeric right-aligned tabular, row hover only (no bright hover fill) |
| **Pill/Badge** | `.badge`, `.tag` | one component, 4 tones, 11 px, 20 px tall |
| **Toast** | `#msg` divs | bottom-right, 4 s, one action max, `role="status"` |
| **Modal/Drawer** | 2 overlays + `confirm()` | one component; `<dialog>`-based (native focus trap, Esc), drawer variant for forms |
| **EmptyState** | `.empty-state` | icon + sentence + button, 320 px wide block |
| **Skeleton** | "Loading…" | 3 shimmer lines, respects `prefers-reduced-motion` |
| **Tabs** | two different `.tabs` in 2 pages | underline style, keyboard arrow support |
| **FlowRibbon** | padlock menu items + "locked" card | horizontal stepper, ✓ / n of m / locked |
| **Info popover** | long `<p class="muted">` | ⓘ button → popover with the moved prose |

### 5.3 Accessibility baseline (part of "professional")

- Every `<label>` gets `for`; every control an `id` (3 → 208 fixed).
- Keyboard: visible `:focus-visible` ring on all interactives; menus, tabs, dialogs, popovers operable by keyboard; Esc closes; focus returns to the trigger.
- `role`/`aria-*` on the shell (landmarks), tabs (`aria-selected`), dialogs (`aria-modal`), toasts (`aria-live="polite"`), busy buttons (`aria-busy`), error text (`aria-describedby`).
- Colour contrast AA on text and on pill text; never colour alone (pills carry words).
- `prefers-reduced-motion` kills the `slideUp`/`pulse` animations.
- RTL: the shell supports `dir=rtl` blocks; Urdu strings get `lang="ur"`.

---

## 6. Per-page redesign notes

The 18 screens kept, with the specific change for each. (This is the checklist the implementation follows.)

| # | Page | Change |
|---|---|---|
| 1 | `index.html` (login) | Simplify to one card: title, CNIC/e-mail field with a **format hint**, password, Sign in; move the district line to a footer. Add "Forgot password?" → one line of text ("Ask your UCMO or administrator to reset it") instead of nothing. Show a distinct message for "first password must be changed". |
| 2 | `setup-profile.html` | Turn the three free-text geography fields into cascading selects fed by `districts → tehsils → union_councils` (`ensureGeographyIds` already exists). Two steps, progress "1 of 2". |
| 3 | `pages/change-password.html` | Add a strength hint line, show/hide toggle, and confirm it is a **first-login** screen ("Step 2 of 2"). |
| 4 | `dashboard.html` → **Today** | Role-specific: AIC sees "Teams not reported today (2)", "Draft plans (1)", "Missed children still open (3)" as actionable cards; UCMO sees reporting progress per AIC; admin sees campaign status. Remove the module grid (the sidebar is the navigation). Keep the campaigns table as a compact list. |
| 5 | `pages/campaigns.html` | List → **Campaign hub**: header with name, dates, day chips, status stepper (planning → active → catch-up → closed) and the flow ribbon; the edit form moves to a **Settings tab**; the 389 words of prose dropped to ≤ 40. |
| 6 | `pages/plan-setup.html` | The questionnaire becomes a **guided checklist**: one question per row, left-hand team list with ✓/○, auto-save per answer (already debounced), single "Confirm all" action. The gate explanation appears inline, not as a separate card. |
| 7 | `pages/schools.html` | Table first; **+ Add school** opens a drawer. Filters (team, day, search) in one toolbar row. Assignment form folded into the drawer so a school and its assignment are one flow. |
| 8 | `pages/mmp.html` | Same pattern as schools. Contact + assignment in one drawer. CNIC input masked. |
| 9 | `pages/households.html` | Same pattern; the 5 household figure fields grouped in one row with a live child total. |
| 10 | `pages/missed-children.html` | Table + drawer; status as a pill; "Mark covered" as a row action; the confirm-nothing-missed step (final day) as a clearly-marked banner action. |
| 11 | `pages/team-targets.html` | See §4.6. Three parts + live total; reference pull is a button; the reference table moves to a collapsible "compare with registers" panel. |
| 12 | `pages/operational-plan.html` | Keep the team cards + full-screen editor (best flow in the app); adopt shell/kit; sticky save; Excel buttons into the Download menu. |
| 13 | `pages/fixed-transit-plan.html` | Same card pattern as Operational Plan; day columns from `total_days` (already fixed). |
| 14 | `pages/microplan.html` | The print sheet stays; the controls reduce to Campaign + AIC + Team in the context bar; the AIC-figures form (collapsed card today) becomes a labelled tab; print is one button. |
| 15 | `pages/maps.html` | Three tabs (UC map · AIC map · route maps) with a print button each; "print all" becomes a checkbox in the toolbar. |
| 16 | `pages/reporting.html` (2A) | See §4.6: tabs for Mobile vs Fixed/Transit, sticky header, 2 primary buttons + dropdown, print preview in its own tab, missed-children card only on the last day. |
| 17 | `pages/report-2b.html` | Keep the live page; move day/catch-up into the context bar; the "Live / checked 19:42" line becomes a small status pill; drop the manual refresh wording. |
| 18 | `pages/staff.html` | The heaviest page (760 lines, 54 buttons, 11 cards). Split into three tabs: **Staff board**, **Waiting list**, **Find a person**; the AIC cards keep their collapsible pattern (already persisted). Add a real search box at the top. |
| 19 | `pages/accounts.html` | "How logins work" popover; one toolbar (Create all / Create selected / Reset / Disable / Enable) moved to a **⋯ Actions** menu; status pill per row. |
| 20 | `pages/audit-log.html` | Table with page size, a date range filter, and an expandable row for the diff (today `Details` shows 3 keys inline). |
| 21 | `pages/pdf-downloads.html` | Rename to **Downloads** (they are no longer only staff/CNIC); one campaign chip in the context bar; the three options as radio cards with a one-line description each; a single Download button whose label follows the selection (already does). |
| 22 | `pages/download-micro-plan.html` | Keep the AIC list; move it to the Plan hub as the "Print & submit" step; the progress bar becomes the existing `UI.busy`. |
| 23 | `pages/supervision-forms.html` + `pages/supervision.html` | Merge into **Supervision** with three tabs (Visits · Desk review · Validation). |
| 24 | `pages/uc-forms.html` | Keep; adopt shell + tabs component. |
| 25 | `pages/formulas.html` → **Settings → Calculation** | Explain the five numbers in a table; the "Try it" card stays and becomes the preview. |
| 26 | 8 stubs | Delete once no link points at them. |

---

## 7. Implementation plan

Six phases. Each phase ends in a deployable state, and each has an acceptance check that can be verified without Supabase for the most part.

> **Status (2026-12-31):** Phases 0–6 **done**. See "Progress log" at the bottom of this file.

### Phase 0 — Foundation (≈ 1 day)
- `assets/css/app.css` with tokens + shell + component styles. Keep `style.css` in place; pages migrate one at a time (`app.css` loaded after, so old classes still work).
- `assets/js/ui.js` (`toast`, `confirm`, `modal`, `empty`, `skeleton`, `busy`), `assets/js/kit.js` (`h`, `Field`, `DataTable`, `Toolbar`, `Pill`, `Stat`), `assets/js/context.js`.
- `assets/js/nav.js` rewritten to render the six destinations, from a **data table** (`NAV_ITEMS` with `roles: []` per entry) so role filtering is declarative.
- `tests/ui.test.js`: fail on `alert(`/`confirm(`/`prompt(`, new inline `<style>`, an inline `onclick` that is unescaped, a page that has a `campSel` outside `context.js`.
- **Done when:** `node --test` passes, the 6-destination menu renders, the new context bar persists campaign/UC across two pages.

### Phase 1 — Shell on every page (≈ 1–2 days)
- Every page is wrapped in the new AppShell (sidebar + context bar); remove each page's own campaign/AIC/UC dropdowns that the context bar now owns; wire `context:changed`.
- Replace `alert`/`confirm`/`prompt` with `UI.*` on the pages that have them (12 pages, 77 calls).
- Replace "Loading…" with skeletons; replace ad-hoc `#msg`/`#err` handling with `UI.toast`/`UI.error`.
- **Done when:** no page has its own campaign selector, no `alert()` remains, all 26 pages share one header, and the tests are green.

### Phase 2 — The six hubs (≈ 2 days)
- Build **Today**, **Campaign hub**, **Plan hub** (with the FlowRibbon), **Team**, **Reports**, **Settings**.
- Move `formulas.html` under Settings, fold `team-plan.html` into a collapsible panel on the targets page, merge `supervision.html` into `supervision-forms.html`.
- Delete the 8 stubs.
- **Done when:** every existing screen is reachable from a hub, and a role filtered menu shows the right 10–14 entries per role.

### Phase 3 — Simplify the registers & targets (≈ 2–3 days)
- `schools`, `mmp`, `households`, `missed-children`: table-first + drawer form + toolbar filters.
- `team-targets`: the three-part form with live total and the collapsible comparison.
- `reporting`: tabs, sticky header, two buttons, print preview moved out.
- **Done when:** each of these pages has **zero prose paragraphs** above the table (info popovers only) and the same visual rhythm.

### Phase 4 — Prose purge, error copy, validation (≈ 1–2 days)
- Rewrite every `muted` paragraph to the 4 allowed forms (§4.4); target < 300 words total app-wide.
- Error map in `ui.js`; field-level validation using `Validate` on every CNIC / mobile / IBAN / day / number input.
- Add `aria-*`, `for=`, `role=`, focus-visible, reduced-motion (§5.3).
- **Done when:** an accessibility pass finds **0** unlabelled controls; word count under 300; `alert` count 0.

### Phase 5 — Mobile pass (≈ 1 day)
- Sidebar → bottom tab bar < 640 px; `DataTable` card variant; touch sizes; 16 px inputs; context picker sheet.
- **Done when:** the three most-used screens (Today, Reporting, one register) are usable at 360 px wide with no horizontal scroll of the page itself.

### Phase 6 — Polish & verify (≈ 1 day)
- Print smoke test: 2A, 2B, microplan, desk review, UC summary, maps, CNIC cards all print identically to today (compare PDFs before/after).
- Visual QA with a real admin + AIC (10-minute task-based test: "enter today's report for team 2", "find a school", "print the 2A for yesterday").
- Update `README.md` screenshots/sections; delete the dead CSS classes; drop `style.css` legacy names once nothing refers to them.

**Rough total: 8–12 working days** (one developer, no data migration).

### Technical risks and how the plan handles them

| Risk | Mitigation |
|---|---|
| 26 pages × bespoke inline JS | Phases are per-page; old and new coexist (`app.css` loaded after `style.css`), so a page can ship halfway |
| Printed official forms break | `forms.css` untouched; print smoke test in phase 6; the new shell lives outside `@media print` |
| Role filtering leaks a page | Menu filtering is cosmetic; RLS is unchanged. The role table in §3.1 is derived from the existing RLS, not a new rule |
| Context bar fights pages that query for themselves | One event (`context:changed`) + `context.js` is the only reader of the URL; pages adopt it one at a time |
| Tests are only static (no browser) | Add Playwright later if wanted; the `tests/ui.test.js` static rules catch most regressions cheaply |

---

## 8. What changes for the user — before/after

**An Area Incharge entering day-2 figures (the most frequent job, ~60% of use)**

| | Today | After |
|---|---|---|
| Clicks to the grid | Open menu → Plan Management → scroll 16 items → Reporting, then pick campaign → pick AIC → pick day | Land on **Today** → "Day 2 not reported" card → **Enter figures** |
| What is on screen | 143 words of instructions, three dropdowns, two stacked grids, six buttons, a live 2A preview, a prepared-forms card, a missed-children card | Tabs (Mobile / Fixed), one grid, 2 primary buttons, the rest behind menus/tabs |
| Where the campaign/day come from | Re-chosen every visit | Stored from last time; shown as a chip, changeable in one click |
| Error handling | `alert()` or a red line inside the card | Toast with the reason and the next step |

**A UCMO reviewing a campaign**

Menu goes from 27 entries to 6, the campaign has a visible five-step flow with real counts, and the two screens that answer "is everything in?" (Today, Reports) are one click from the landing page.

---

## 9. Decisions needed from you

These are the places where I cannot pick for you; everything else in the plan is my recommendation.

1. **Save targets by hand?** Keep the manual `team-targets` screen at all (it is now auto-filled from the plan), or reduce it to an "override" action inside the team card? *Recommendation: keep it, hidden behind "Edit target" in the Operational Plan day card.*
2. **One login per team** stays as is? (It affects how Accounts reads.)
3. **Rename anything?** "Microplan (auto)" → "Microplan", "Register totals (reference)" → fold away, "Area Incharge summary" → "Area summary", "Download Micro Plan" → "Plan downloads", "Staff PDF downloads (CNIC lists)" → "Staff downloads". *Recommendation: use these names.*
4. ~~**Design direction.**~~ **Answered 2026-12-31:** the government navy/blue identity (§5.1, Phase 12) — navy `#172B4D`, professional blue `#2457A6`, orange `#E58A24` as attention only.
5. **Urdu UI?** Currently only labels inside printed sheets are Urdu. Should the screen chrome (menus, buttons) also be Urdu? *Recommendation: not in this round — RTL-safe CSS, but English chrome.*
6. **Nav layout.** Persistent left sidebar on desktop (the plan) vs keeping the top bar and fixing its dropdowns. *Recommendation: left sidebar.*
7. **Delete the 8 redirect stubs now**, or leave one more release? *Recommendation: delete in phase 2.*
8. **Mobile priority.** Is a phone the primary device for AICs? If yes, phase 5 moves to phase 2 (cost: ~1 day earlier).

## 10. Out of scope (noticed, not touched here)

- **Supabase side**: nothing in this plan needs a migration. The one thing worth doing while you are in the dashboard is applying `supabase/migrations/0046` and confirming `team_members_guard()` matches (see `CHANGELOG-review-fixes.md`).
- **`staff-documents` storage policies** are still UC-wide rather than per-AIC (from the earlier review) — a product decision, not UI.
- **`team_plan` view** still multiplies by 1.11 in SQL rather than the UC formula — the label now shows the real factor; the number follows only if the view changes.
- **Real DDM card layout** — still a placeholder pending the template; it is a print artefact, not a UI change.
- **Dark mode** — tokens are ready for it, but it is not part of this round.


---

## 11. Progress log

### Phase 0 — done
- `assets/css/app.css` — design tokens + `ds-*` components + legacy class re-theme + responsive + print.
- `assets/js/ui.js` — `toast`, `confirm`, `modal`, `drawer`, `busy`, `skeleton`, `empty`, `error`, `fail`, `info`, `esc`, `say`, `ok`, `bad`.
- `assets/js/kit.js` — `K.h/field/select/table/card/section/pill/stat/toolbar/btn/formBusy/on/$`.
- `assets/js/context.js` — `PDC.init/get/set/onChange/ready/campaigns/campaign/formula/query/href/buildBar`.
- `assets/js/nav.js` — declarative `NAV` (Today / Campaign / Plan / Team / Reports, role-filtered), plan gate, sidebar + context bar + flow ribbon.
- `tests/ui.test.js`.

### Phase 1 — done
- All 30 pages wrapped in the shell; `dashboard.html` rebuilt as **Today**.
- 16 inline `<style>` blocks (22 kB) moved to `assets/css/pages/<page>.css`.
- 74 `alert`/`confirm` calls → `UI.ok` / `UI.bad` / `UI.say` / `UI.confirm`; the one `prompt()` → a `UI.modal` with a textarea. **Zero remain.**
- All 27 page-local campaign `<select>`s removed; pages read `PDC.get().campaignId`, await `PDC.ready()`, redraw on `PDC.onChange`.
- Bug fixed on the way: `team-targets.html` read a Supabase `{data}` envelope as an array.

### Phase 2 — done
- Six destinations in the menu; the Campaign hub (`campaigns`, `area-summary`, `formulas`) and Plan hub carry the flow ribbon.
- `team-plan.html` folded into `team-targets.html` as a collapsible **"Reference: what the registers add up to"** panel.
- `supervision.html` merged into `supervision-forms.html` as a fourth tab (**Supervision visits**).
- The 8 redirect stubs and both folded pages deleted (`git rm`); `tests/static.test.js` now fails if a stub comes back.
- `pages/` is down to 25 files.

### Phase 3 — done
- `schools`, `mmp`, `households`, `missed-children`: table-first + toolbar (search, team/day filters) + `UI.drawer` forms; row actions; total footer line.
- `team-targets` keeps its live total and gains the collapsible comparison panel.
- `reporting` (2A): pagehead with Print / Save, the four PDF buttons in a collapsible panel, prepared forms and the all-days sheet in collapsible panels. Zero prose above the grid.
- `K.table` now emits `data-label` + `ds-table--cards`, so a register becomes a card list on a phone.

### Phase 4 — done
- Muted prose over 25 words removed or replaced by a one-line hint (1,121 → 132 words **including** the field hints and "Loading…" lines, which are gone; the remaining muted `<p>`s are all ≤ 15 words). The long explanations live in the plan doc / tooltips instead of the page body.
- All `<label>`s without `for=` linked to their control; every remaining `select`/`textarea` got an `aria-label` — **0 unlabelled controls**.
- All `Loading…` placeholders replaced with `UI.skeleton(...)`.
- `tests/ui.test.js` enforces: ≤ 25 words per muted paragraph, accessible name for every `select`/`textarea`, no `Loading…`.

### Phase 5 — done
- Icon rail ≤ 1024 px, bottom tab bar ≤ 720 px (already in `app.css`), 16 px inputs (no iOS zoom), full-width drawers, sidebar hidden on a phone.
- New `@media (max-width: 640px)` turns `ds-table--cards` rows into cards (`data-label` from `K.table`), and the toolbar wraps.
- Print rules untouched: `assets/css/forms.css` and its `@media print` block are byte-identical to `7deaf99`.

### Phase 6 — done
- `README.md`: project structure rewritten to the 25 surviving pages + the new `assets/css|js` layers; every reference to a deleted page updated; test list extended with `tests/ui.test.js`.
- Dead page CSS removed with the pages that used it (no orphan files in `assets/css/pages/`).
- Verified: `node --test "tests/*.test.js"` → **33 pass / 0 fail**; every inline script parses; all 24 shell pages boot with the sidebar and context bar in a jsdom + mocked-Supabase harness.

### Phase 6b — page-by-page rebuilds (the §6 remainder) — done
- `staff.html` split into three tabs: **Staff board** (AIC cards + teams), **Waiting list** (own tab, no longer a hidden `<details>`), **Find a person`** (the filterable list). Collapse/expand all moved to the pagehead.
- `accounts.html`: pagehead + "How logins work" panel, one toolbar, the secondary actions in a **⋯ Actions** menu (new `.ds-menu` component), status pills per row.
- `campaigns.html`: campaign hub — a header card with the campaign name, dates, day chips and a status stepper (`.ds-hub`, `.ds-ribbon`, `.ds-chips`), then the list table.
- `operational-plan.html`: pagehead + toolbar + context line, Excel downloads in a **Downloads** menu, editor save/submit in a sticky action bar (`.ds-stickybar`).
- `microplan.html`: toolbar + two tabs (**Print sheet** / **AIC summary figures**); the figures form is no longer a hidden `<details>`.
- `maps.html`: three tabs (**UC map** / **AIC map** / **Route maps**) with the sheets tagged `data-bucket` and one print button.
- `logistics`, `area-summary`, `plan-setup`, `pdf-downloads`, `formulas`, `uc-forms`, `supervision-forms`, `report-2b`, `download-micro-plan`: adopted `ds-pagehead` / `ds-toolbar` / `ds-tabs` / `ds-card`.
- `uc-forms` and `supervision-forms` tabs now set `aria-selected` (CSS in the page stylesheet reads it).
- `audit-log.html`: toolbar gained **date range** (From / To), a **rows** selector (50 / 100 / 200) and a reload button; each Details cell is now an expandable full diff row (`.ds-diff`) instead of three inline keys.
- `reporting.html` (2A): **Mobile / CBV** and **Fixed & transit** are now tabs; the duplicate `prepList` / `full` blocks from the earlier pass removed (they were rendering the same panels twice).
- `fixed-transit-plan.html`, `team-targets.html`, `reporting-history.html`: pagehead + `ds-card` + `ds-btn`.
- `index.html` (login): one card — CNIC/e-mail with a format hint, password, Sign in; the district line and the "forgot password" answer moved to helper lines under the form.
- `pages/change-password.html`: "Step 2 of 2" subtitle, an 8-character strength hint and a **Show passwords** toggle.
- `setup-profile.html`: two steps (**Your name** → **Where you work**) with a `.ds-steps` indicator; district → tehsil → union council are now **cascading selects** (the district/tehsil names come from the selects and `ensureGeographyIds` still finds-or-creates the row; the UC stays a typed name with a datalist of that tehsil's UCs).
- `plan-setup.html`: the questionnaire now opens with a **Team checklist** (one chip per team, ✓ / ○, click to jump to that card) and a **Confirm all ready teams** action, next to the existing progress bar and per-question cards.
- `reporting.html` (2A): sticky table header on the day grids (`table.fx thead th`).
- `pdf-downloads.html`: the download kinds are **radio cards** with a one-line description each (the old select stays as the source of truth, the cards drive it), and one primary Download button.
- `download-micro-plan.html`: AIC list inside a `ds-card` with a primary **Download all** button; the download buttons use `UI.busy` while generating and the progress bar is marked `aria-hidden` decoration.
- `tests/ui.test.js` still passes (33 checks); all 25 pages boot.

### Phase 7 — ease-of-use round (2026-12-31) — done
- **Start today's work** — `dashboard.html` pagehead now carries one primary button that names and opens the single next step (questionnaire → operational plans → targets while planning; day reports → missed children → 2B while active). The reason is appended to the subtitle.
- **Keyboard + save-and-add** — `/` focuses the register search, `N` opens Add, `Esc` clears the selection (`schools`, `mmp`, `households`, `missed-children`). Add drawers on `schools`, `mmp` and `households` gained **Save & add another**: `UI.drawer` actions may return `"again"` to keep the drawer open; fields reset, the team/day (and the next house number) are kept.
- **Bulk actions** — `K.table({selectable})` adds a checkbox column with a select-all header; the four registers got a bulk bar: schools/contacts/households **Move selected** (team + day) and **Remove selected**; missed children **Mark selected covered**.
- **Print preview** — new `UI.printPreview({title, sheets:[{label,pages}], orientation, note})` shows the sheets and the page count before the print dialog. Wired on `reporting.html` (2A) and `microplan.html`.
- **CNIC mask** — `maskCnic(el)` / `maskAllCnics()` in `validators.js` formats `32202-1234567-1` while typing; used on the MMP contact form and the staff person form.
- New CSS: `.ds-bulkbar`, `.ds-td-check`.

### Phase 8 — the rest of the ease-of-use list (2026-12-31) — done
- **Campaign in the sidebar** — `#sideCamp` chip under the brand ("Working in · NID Feb 2026 · Day 1 of 3"), painted by `PDC.buildBar` and kept in step on every `PDC.set`.
- **Shared breadcrumb** — `PDC.crumb([{label, href?}])`; wired on `operational-plan`, `microplan`, `reporting` (2A) and `report-2b` (`#mcrumb` / `#crumb`).
- **Teaching empty states** — bare "No …" rows replaced by `UI.empty({title, text, action})` on `campaigns` (with a + New campaign button), `accounts`, `audit-log`, `fixed-transit-plan`.
- **Undo instead of confirm** — `UI.undoable({message, onUndo, onExpire})` puts an Undo button in the toast; the row/status leaves the screen at once and the delete commits when the toast expires unless Undo is pressed. Used by the Schools row remove, the schools / contacts / households bulk removes and the missed-children bulk "mark covered". `UI.toast` gained an action button.
- **Mobile bottom bar** — NAV groups carry `mobile: 1..4` (Today, Reports, Plan, Team) so the phone bar is ordered by what is actually used there; on a phone a group button goes straight to its first page (`2A`, `Schools`, `Staff`, `Campaigns`).
- **Network feedback** — `PDC.saveState("saving"|"saved"|"error")` pill in the context bar + an offline warning; `plan-setup` auto-save reports to it; `UI.loadFailed(message, onRetry)` gives a Try-again button on failed register loads (`schools`, `households`, `mmp`).

### Phase 9 — closing the list (2026-12-31) — done
- **One primary button per screen** — `campaigns` (New campaign), `households` / `missed-children` (Add), `mmp` (Assign to campaign) are the single solid button; `schools`' "Assign to campaign" became secondary (Add school is the primary). A tab pane or the sticky action bar counts as its own screen.
- **CNIC / phone masks everywhere** — `maskCnic` / `maskMobile` in `validators.js` (caret-aware, sets a real example placeholder). Wired on the MMP contact drawer, staff person form, operational-plan MMP drawer, schools (head-teacher phone), households (phone). Placeholders normalised to `32202-1234567-1` / `03XX-XXXXXXX`.
- **Empty states that teach** — the last bare rows (`area-summary`, `campaigns` error/snapshot/no-AIC, `logistics`, `maps`, `microplan`) are now `UI.empty({title, text, action})` with the next step as a button.
- **New tests** (`tests/ui.test.js`, +4 → 37 total): one primary button per screen, sidebar campaign chip + `PDC.crumb`/`PDC.saveState` exported, registers use `UI.undoable`, CNIC/phone masks present.

### Phase 10 — production incident: admin could not log in (2026-12-31) — fixed
- **Cause.** The overhaul pinned the Supabase CDN script to `cdn.jsdelivr.net/npm/@supabase/supabase-js@2.121.0` **with an SRI hash**. That URL is the package root: jsDelivr serves a *generated* banner comment in front of the library ("Do NOT use SRI with dynamically generated files"), so the bytes the browser receives never match the `integrity` attribute. The browser blocked the script, `supabase` was undefined, `supabaseClient.js` left `supabaseClient = null`, and the login page's inline script threw a ReferenceError on line 3 — **before** the `submit` handler was attached. The Sign in button therefore did nothing, with no message.
  The previous pages used the unpinned `@2` URL with no hash, so they were not affected; the incident began with the merge.
- **Fix.** All 28 tags now point at the real file: `.../supabase-js@2.121.0/dist/umd/supabase.js`. The other four CDN pins (xlsx, html2pdf, jspdf, pdf-lib) were already file paths and their hashes were verified against the npm tarballs — unchanged.
- **Never silent again.** `supabaseClient.js` keeps `LIB_MISSING_TEXT`; `requireAuth()` shows it when the client is null instead of throwing; the login page shows it up front, catches `signInWithPassword` throwing, and reports a network failure in plain words.
- **Regression test.** `tests/static.test.js`: a `cdn.jsdelivr.net/npm/...` `<script src>` must end at a file, not a package root. Verified it fails on the old URL.
- Asset query bumped to `?v=20261231a` so browsers drop the cached broken page.

### Phase 11 — dashboard rendered nothing after login (2026-12-31) — fixed
- **Symptom.** After signing in, the sidebar drew but the page was blank; the only content was the
  campaigns table at the bottom with its "Targets" button.
- **Cause.** `renderSidebar()` builds the context bar and resolves the campaign **asynchronously**,
  and the dashboard (unlike every other page) called it without `await` and read
  `PDC.get().campaignId` straight away. That read returned `null`, so `CAMP` was null: the subtitle
  said "No campaign yet", `loadTodo()` returned early and painted no cards, and the Start button
  stayed on its static label. The campaigns table still loaded because it does not depend on the
  context.
- **Fix.** `dashboard.html` now awaits `PDC.ready()` before reading the context, and falls back to
  the first non-closed campaign when the bar has not picked one yet (then writes it back with
  `PDC.set`). The no-campaign state also sets the Start button to "Create the first campaign".
- **Regression test.** `tests/ui.test.js`: a page that reads `PDC.get()` must await `PDC.ready()`
  (or handle a null campaign explicitly). All 24 other pages already awaited it.

### Phase 12 — master prompt: government identity + sidebar collapse + sortable tables (2026-12-31)
- **Palette** — replaced the deep green with the government-administration identity the brief
  asked for: navy `#172B4D` (text/headings), professional blue `#2457A6` (the one accent), slate
  `#64748B`, light `#F5F7FA`, orange `#E58A24` (attention only). Every legacy variable alias
  (`--brand`, `--teal`, `--s0`…) still points at these, so unmigrated pages follow automatically.
- **Collapsible sidebar** — `#railBtn` in the brand row collapses the desktop sidebar to the 64px
  icon rail and remembers the choice (`pdc.nav.rail`); sub-lists collapse with it. `aria-expanded`
  and `aria-label` follow.
- **Sign out** — the sidebar foot gained `#signOutBtn` (confirm dialog → the existing `signOut()`).
  There was no way to sign out from the UI before.
- **Skip link** — `.ds-skip` is inserted on every shelled page for keyboard users; it lands on
  `#dsContent`.
- **Sortable tables** — `K.table` columns can be `sortable: true` (optional `sortValue(row)`):
  clicking a header cycles ascending → descending, sets `aria-sort`, and sorts a **copy** (the
  caller's `rows` is never mutated). Enabled on the dashboard campaigns table and on the four
  registers (team/day/name/CNIC/house/street/children/age/…).
- **Deliverables** — `UI-UX-AUDIT.md` records the audit, the design system, the final navigation
  architecture, the responsive/performance assessment, changed files, test report and known issues.
- Tests: 39 → **41** (palette tokens + sidebar controls; `K.table` sorting).
- Still out of scope for a presentation pass: `team_plan.vaccine_needed × 1.11` (needs a migration),
  live migration `0046`, and real-browser print / Lighthouse / usability-testing.

### Phase 13 — 2A is refreshed from the daily reports on every save (2026-12-31)
- The AIC's 2A form is generated from the saved `daily_reports` rows (`FS.render2AOfficial`), so it must
  never lag behind them. Saving a day now calls `sync2A()`:
  * every team has reported → the day's 2A is **marked prepared** (`FS.markPrepared` → `prepared_forms`)
    and the sheet is redrawn;
  * a team is still missing → the "prepared" mark for that day is **removed** (so nobody prints a 2A
    full of zeros) and the message names the missing team(s);
  * either way the on-page 2A sheet (`#full`) is redrawn from the rows just saved.
- The message now says which state the 2A is in ("updated and prepared" / "updated … stays marked not
  prepared"). It is placed after `draw()` because `drawGrid()` rewrites `#msg`.
- `prepare()` still exists for the explicit "Prepare & download 2A — this day" button; it no longer
  starts a PDF download when it is called automatically after a save (`afterSave`).
- The 2B is unchanged: it already summed `daily_reports` live.
- Tests: 41 → **42** (save() must call sync2A; markPrepared / delete / redraw present).

### Phase 14 — desktop regressions fixed (2026-12-31)

The mobile view was signed off; four desktop-only defects found while checking the
collapsible sidebar and the context bar at 1024px+:

- **Sidebar rail and the collapse button fought each other.** `@media (max-width: 1024px)`
  already turns the sidebar into an icon rail, but `#railBtn` stayed visible there, so the
  "Collapse" label described a state the layout was not in and clicking it changed nothing
  visible. The button is now hidden at that width (`.ds-rail-btn { display: none }`), and the
  rail's own `.ds-brand-row` borders / `.ds-signout` are dropped so the icon column stays
  centred.
- **Clicking a group in rail mode did nothing.** The rail hides `.ds-sub` in CSS, so expanding
  the sub-list set `aria-expanded` but showed no items. A group click in rail mode now opens
  that group's first page (`nav.js`), and `.ds-navbtn` / nav links get a `title` while railed
  so the icons keep an accessible name.
- **No way to sign out below 1024px.** Sign-out lived only in the sidebar footer, which the
  rail hides. The context bar now carries `#ctxSignOut`, shown only at <=1024px, wired to the
  same confirm + `signOut()` as the sidebar button.
- **The "⋯" overflow menu had no shadow.** `.ds-menu__list` used `var(--sh-2)`, which was never
  defined (`app.css` defines `--shadow-2`), so the dropdown floated with no separation. Fixed,
  and a test now fails if `app.css` ever uses an undefined custom property again.
- Also: the brand row title truncates with an ellipsis instead of pushing the collapse button
  out of the 232px sidebar, and the skip link is `position: fixed` so it is visible when the
  page is scrolled.

- **Collapsed groups lost their location.** Collapsing the sidebar showed no hint of which
  section the open page sat in. The group that contains the current page now gets
  `.is-current` (navy-blue text/icon) on its button, so the rail still says where you are.
- **The rail's top row** is now just the expand control: the logo/lockup link and the campaign
  chip are hidden below 1024px, so the 64px column is a clean stack of icons.

Tests: 44 pass / 0 fail (two new desktop regression checks). Asset query `?v=20261231f`.

### Phase 15 — CNIC pictures after a member leaves a team (2026-12-31)

Reported: "when a member is removed from a team their CNIC pictures are removed from the
data". Checked against the live database and the code — the files and the stored paths
are **never** touched by a membership change (0 audit rows ever cleared a picture path,
0 orphan storage objects). The defect was in presentation: `fillCnicPics()` was scoped to
`#board`, and a removed member is no longer on the board, so nothing drew their
thumbnail; the Waiting list (the only place they reappear) had no picture column at all.
Fixed: thumbnails fill page-wide, the waiting list now shows the CNIC status line,
thumbnails and View CNIC, and the wording is "not uploaded yet" instead of "missing".
Full analysis and improvement plan in `ISSUES-PLAN.md`.

### Phase 16 — desktop layout restored under Chrome "Desktop site" (2026-12-31)

Screenshots from an Android phone in Chrome's *Desktop site* mode showed a broken desktop
layout: a 47 px-wide white strip where the sidebar should be, the sidebar labels
("Campaign / Plan / Team / Reports") spilling out over the page, and a large blank area
above the context bar. Two genuine CSS bugs, both since the master-prompt pass:

1. **The legacy `.app-shell` re-theme broke the modern shell.** Every page is
   `<div class="app-shell ds-shell">`. `.ds-shell` (line 108) sets `display:flex` — the
   sidebar beside the main column. `.app-shell` (line 594, the legacy re-theme block) sets
   `display:block` with the **same specificity**, and being later in the file it won. The
   shell became a block box, so `.ds-side` (width 232, `height:100vh`) and `.ds-main`
   stacked vertically instead of sitting side by side, and the sticky sidebar
   (`position:sticky; top:0`) ended up overlapping the context bar. Verified before/after
   with jsdom: computed `display` was `block`, is now `flex`. The legacy rule is now
   `.app-shell:not(.ds-shell)` — still styles any un-migrated page that uses the old class
   alone, never overrides the shell it is paired with.
2. **The icon rail never hid the group labels.** The collapse rules hid
   `.ds-nav a > span.ds-lbl` but group rows are `<button class="ds-navbtn"><span
   class="ds-lbl">…`, so "Campaign / Plan / Team / Reports" stayed visible in the 64 px
   rail and spilled out of it. Both the `.is-rail` and the `<=1024px` rules now hide
   `button.ds-navbtn > span.ds-lbl` as well, and the `<=720px` phone bar re-shows both
   label types (the bar needs the words).

Chrome's *Desktop site* mode lays the page out at ~980 px, which is the `<=1024px` rail
band — so both bugs hit at once on a phone. A 47 px strip also matches a 232 px sidebar
rendered beside a 980 px layout scaled to the 1080 px screen (232 x 1080/980/2.3 ≈ 47).

Tests: 49 pass / 0 fail (two new regression checks plus the phone-bar label guard).
Asset query `?v=20261231h`.

### Phase 17 — dead sidebar menus at rail width, campaign creation, and an audit-trigger regression (2026-12-31)

Three separate faults, reported as two symptoms.

**Menus did nothing when tapped (desktop / Chrome "Desktop site").** `app.css` has a
`@media (max-width: 1024px)` block that shrinks the sidebar to the 64px icon rail **and hides
`.ds-sub`**. `nav.js` only treated `.ds-side.is-rail` — the user-collapsed state — as a rail.
In the CSS-only band that class is never set, so a tap on a group button toggled `hidden` on
a list CSS had already forced to `display:none`: **no visible change at all**. A phone in
Chrome *Desktop site* lays out at ~980px, i.e. inside that band, which is why the same tap
works on a real monitor but not there. `isRailNow()` now covers both cases, and a rail click
opens a `.ds-flyout` listing every page of that group (44px rows, Escape / outside click /
navigation closes it), so the sub-pages that were previously unreachable are one tap away.
The rail band also gets `title` tooltips. Verified in jsdom at 980px, >1024px (inline
expand still works) and ≤720px (phone bar still goes straight to its page).

**"New campaign cannot be added".** The `campaigns` INSERT policy requires
`uc_id in user_scope_uc_ids()`, but `ensureUnionCouncil()` *creates* district/tehsil/UC rows
when the name is new — so a UCMO or AIC typing a new UC name left a stray UC row behind and
then failed with a raw `new row violates row-level security policy`. Reproduced on live
(rolled back): UCMO + new UC → 42501, admin → fine. The form now resolves the UC first
(`findUnionCouncil()`, creates nothing) and says plainly that the union council is not one
of theirs, listing the ones they do cover; a raw RLS error on the insert is translated the
same way. The database path itself is healthy — admin and UCMO inserts, the Vitamin A form
insert, `carry_over_campaign_data` and the missed-children carry-forward trigger all succeed.

**A regression from Phase 16's 0046.** 0046 put the audit trigger on 14 tables, but
`audit_trigger_fn()` reads `new.id` — and `banks` (keyed on `code`) and `uc_plans` (keyed on
`uc_id`) have no `id` column. Every write to those two failed with
`record "new" has no field "id"` (confirmed live). The Staff page only reads `banks`, so no
screen broke visibly, but the tables were unwritable. Migration `0049` reads the key out of
the row's JSON; those rows are journalled with an empty `record_id` rather than failing.

Tests: 55 pass / 0 fail. One pre-existing test asserted the old "jump to the group's first
page" rail behaviour and was updated to the flyout. Asset query `?v=20261231j`.

### Not done / deliberately out of scope
- A real browser print comparison of 2A / 2B / microplan / UC summary / maps (no browser in the sandbox — the print CSS itself is unchanged).
- The 10-minute usability test with an admin and an AIC.
- `style.css` legacy names are kept (still referenced by old class names in a few sheets).
- `team_plan.vaccine_needed` still multiplies by `1.11` in the SQL view (migration `0043`); the
  Calculation formulas page writes `doses_per_child` into `operational_plans.required_doses`, so the
  two numbers agree only while the formula is left at 1.11. It needs a migration (computed against
  `calc_formulas`) before anyone changes the formula.
- The screens say "Select a campaign above" before the context bar resolves; it is one line and the
  right-hand pill explains the same thing, so it was left alone.
- The 10-minute usability test and the real-browser print comparison cannot run in this sandbox.
