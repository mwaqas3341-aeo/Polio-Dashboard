# Issues & improvement plan — how members leave a team, and what happens to their CNIC pictures

Written 2026-12-31, after the UI/desktop work. Every claim below was checked against the
live database (`zeqbepueevdnhlvoykvz`) and the code in this repository on that date.

---

## 1. The reported issue, pinned down

> "When a member is removed from team but from data CNIC pics are removed."

**What I expected to find.** A member who leaves a team — `Left Polio / the campaign`,
`Take off the team (reserve)`, `Move to another team`, `Replace`, `Swap` — losing their
CNIC picture files and/or their stored picture paths. I went looking for code and
database triggers that delete `staff.cnic_pic_front_path` / `cnic_pic_back_path` or
remove the objects in the `staff-documents` storage bucket.

**What the code actually does (this is safe).**

| Path | What it touches | CNIC pictures |
|---|---|---|
| `adjust_team_member` (leave / reserve / transfer / replace / swap) | `team_members.active=false`, `ended_on`, `end_reason`; `staff.status` | **never touched** |
| `staff_deactivate_cascade` trigger (status -> inactive / left_campaign / reserve) | `team_members.active=false` for that person | **never touched** |
| `team_members_guard` trigger | closes / opens a membership | **never touched** |
| Delete a person from Staff Management (`removeStaffRow`) | deletes the `staff` row **only when the person is inactive and off every team**, then `removeFilesIfUnused` | deleted **on purpose**, after the record is gone, and only when no other staff row still points at the same file |
| Replace a CNIC picture in the Edit panel (`saveCnic`) | uploads the new file, removes the **old** file of that same slot | the old picture is replaced, the path is re-pointed to the new file — never left null |
| "Delete the FRONT/BACK picture" in the View CNIC box | sets that column to `null` after a confirm | explicit, per-picture, with a confirmation |

No function in the database (`pg_get_functiondef` over `public`, all `prokind='f'`) mentions
`cnic_pic%`; the only trigger functions on `staff`, `teams` and `team_members` are the
guards / audit /`staff_deactivate_cascade`, and the audit trigger has recorded **0**
staff updates where a picture path went from a value to `null`. So **removing a member
from a team does not clear CNIC pictures today.** That is a confirmed invariant, not a
guess.

**So why does it look like pictures went missing?** The live data shows the real gap:

| Measure | Count |
|---|---|
| `team_members` rows with `active = true` whose staff CNIC front is empty | **45** |
| `team_member` staff with no CNIC front at all | **45** |
| `team_member` staff that *had* a picture before and lost it | **0** |
| Bucket objects in `staff-documents` / staff rows with any path | 76 / 36 |
| Orphaned storage objects (no staff row points at them) | 0 |

Read that table again: **45 of the people currently sitting on a team have never had a
CNIC picture in the first place** — they joined before migration `0018` made the two
pictures mandatory, so the "PNG required" guard only applies to joins from then on.
Nothing was deleted from them; there was nothing to delete.

**The actual defect (confirmed in the code, 2026-12-31).** `fillCnicPics()` — the function
that draws every CNIC thumbnail on Staff Management — was scoped to `#board`:

```
const els = [...document.querySelectorAll("#board .cnicpics[data-sid]")];
```

A member who is removed from a team is, by definition, no longer on the board. Their
**files** stay in the bucket and their **paths** stay on the `staff` row (verified above:
0 records ever lost a path, 0 orphan objects), but nothing in the UI draws their
thumbnail any more — so the pictures look like they were deleted. The only place a
leaver still appears (the Waiting list tab) showed just their name, CNIC digits and
status, with no picture column and no View CNIC button. **Fixed in this change** —
see §6.

**Where it also reads as "removed".** The Staff Management board renders a member's picture
status in red as soon as either path is empty:

```
function cnicLine(s) {
  if (!s.cnic_pic_front_path || !s.cnic_pic_back_path) return `<b style="color:#9b1c1c">CNIC pictures missing</b>`;
  ...
```

So a member who never had pictures shows the same red *"CNIC pictures missing"* line as a
member whose pictures really were cleared, and the PDF download says
`N people in this PDF · M with both CNIC pictures · K without a picture`. There is no
distinction between *"never uploaded"* and *"was there and is gone"*. That is the defect
worth fixing, and it is also the only way to be sure of the real failure if one exists.

**One genuine destructive path that remains** (it is correct, but it is the only one):
deleting an inactive person from the Staff Management list removes their record and,
because nothing else points at the file any more, removes the two stored pictures. The
confirmation says so ("Delete ... permanently? This cannot be undone"). If any user has
been using "Delete" on a member who merely stopped coming, that is where their pictures
went. The plan below turns that into an explicitly separate, auditable action.

---

## 2. What I will fix in code, in priority order

### P0 — Make a missing picture visible, and make it recoverable
1. **Distinguish "never uploaded" from "removed"** on Staff Management and the PDF
   download: add a `cnic_pictures_removed_at` / `cnic_pictures_removed_by` stamp (written
   by the existing "Delete the FRONT/BACK picture" path in `viewCnic`) so the board can
   say *"CNIC pictures not uploaded yet"* vs *"CNIC pictures deleted on <date> by
   <user>"*. Without this every picture gap looks like the same red warning.
2. **"Add picture" first-class action** on any member, UCMO, driver or AIC card that has
   no picture, so the 45 members can be completed without hunting through Edit. The Edit
   panel already allows it; give it a one-click entry point on the card.
3. **"Complete the CNIC pictures" queue** on Staff Management: a filter/counter of
   everyone missing a front or back picture (AICs, drivers, members), sorted by team, so
   the district can work through the 45 in a campaign's quiet days.

### P0 — Make "removing a member" never ambiguous about pictures
4. **Explicit read-only notice in every "Remove from team" confirmation** — `Move /
   change`, `Replace`, `Leave`, `Reserve`, `Swap`: *"Their CNIC pictures and personal
   record are kept. Only the team membership ends."* Today the dialogs explain what
   happens to the membership, not what happens to the pictures; that silence is the
   whole confusion.
5. **Separate "Remove from team" from "Delete person"** in the wording and the flow:
   `Left / reserve` keeps the record and the pictures (status change only, already
   correct); `Delete person` is hidden behind the current "inactive and off every team"
   guard, and should stay there — I will not loosen it. I will add one more line to its
   confirmation stating the two pictures are deleted with the record, and write the
   picture paths into the audit-log note before deleting.
6. **Stop the "both pictures" rule relying on the trigger alone.** The client today
   allows saving a member without pictures ("can be added later") while
   `team_members_guard` refuses to put them on a team — so a person can be saved, look
   complete in the list, and then silently fail to join a team. Keep the server rule,
   but surface it in the panel: when the member is being placed on a team and a picture
   is missing, say so **before** Save ("This person cannot join a team until the CNIC
   pictures are uploaded — save now and add them in People not on a team"). No new
   server rule, no behaviour change on existing records.

### P1 — Prove nothing is lost, going forward
7. **Audit trail for pictures.** Every place a picture column is set, cleared or
   replaced gets an explicit audit note ("CNIC front picture deleted by <user> because
   …", "replaced"). The audit trigger already stores `old_value`/`new_value`, so this
   only needs the UI to write a readable reason into the audit row rather than relying
   on raw JSON diff.
8. **A read-only "where did it go?" check** — a query (not a new page) the UCMO can run
   from the audit log: filter `table = 'staff'` and `cnic_pic_front_path` changed, which
   gives every picture change with its user and time. Today the data to answer "who
   removed it" exists but nobody can see it through the app.

### P2 — The same class of issue elsewhere (found while auditing "membership changes")
9. **`update_team` moving a team to another AIC** re-points `staff.aic_staff_id` for the
   team's active members but — correctly — not their CNIC docs; `staff_docs_select` and
   `aic_owns_staff_doc(name)` read ownership from `staff.aic_staff_id`, so an AIC sees
   the member's CNICs only while the member belongs to them. After a team swap, an AIC
   who previously could open the CNIC gets "not found". Nothing is lost, but the error
   is unhelpful; note it in the AIC view ("CNIC pictures are visible only for your own
   team members — ask the UCMO for the PDF").
10. **`removeFilesIfUnused` runs after the record is deleted** and swallows any error
    (`.catch(() => {})`). If a *different* staff row pointed at the same path it is
    skipped correctly, but a failed `storage.remove` leaves an orphan object with no
    record of the attempt. Log the attempt so "why is this file still in the bucket"
    has an answer.

---

## 3. What I deliberately did **not** touch

- No schema change to `staff`, `team_members`, `teams`, or any existing column.
- No change to `adjust_team_member`, `staff_deactivate_cascade`, `team_members_guard`
  or any trigger: they already do not touch pictures, and the audit log confirms it.
- No change to the RLS policies on `staff-documents` (`0008`, `0034`) — the CNIC
  pictures stay scoped by UC folder and AIC ownership.
- No new tables. All of the above fits into existing columns, the existing audit trail,
  and Staff Management.

---

## 4. Improvement suggestions for the application overall

Ordered by how much operational pain they remove, not by effort.

**Data integrity — high value**
1. **A single "roster health" card on the dashboard**: members without both pictures ·
   members without CNIC expiry · expired CNICs · teams with a missing type · AICs with
   no area map · people not on any team. One screen that answers "is the roster ready
   for the next campaign?". The numbers all exist already; only the query is new.
2. **Never let an incomplete person join a team without a warning** (item 6 above).
   Keep the server guard; make the UI say it in advance rather than after the fact.
3. **Audit everything that removes data**, not just who saved a row: picture deletion,
   record deletion, status change. The audit table already captures the diff; make the
   list readable in plain language.

**Reporting — high value**
4. **A CNIC expiry checklist** (already computed in `cnicLine`): 90-day / 30-day /
   expired buckets, exportable to print, so cards are renewed before a campaign rather
   than during it.
5. **2A/2B reconciliation line on the UCMO dashboard** — teams that reported late or not
   at all per campaign day; the data is in `daily_reports`, and `prepared_forms` now
   tracks which 2As were generated.
6. **Print-ready team list with pictures** (the PDF page already produces it) — a QR on
   each page that opens the person's record would make field verification quicker.

**UX / operations — medium value**
7. **A per-page "what changed?" banner** after a save, instead of a toast that disappears:
   the same message `sync2A` shows on 2A is the pattern to reuse.
8. **Undo for soft changes**: status changes (reserve / left) are reversible today only
   by editing; a one-click "back to active" on the person's card would prevent people
   from being deleted instead of parked.
9. **Persistence of the context bar's selection across reloads is already there** —
   next step is the same for the last-used page per role (an AIC lands straight on
   Reporting, a UCMO on the dashboard).
10. **Offline tolerance for Reporting**: the save is a single row; queue it in
    localStorage when the network drops and flush on reconnect. Field connectivity is
    the main reason a day's report is late.

**Technical hygiene — do when touching these files**
11. `assets/css/style.css` is still loaded before `app.css`; the old rules are
    overridden everywhere now, so it can be retired (needs a visual pass first).
12. `team_plan.vaccine_needed × 1.11` is hardcoded in SQL — move to a named setting so
    the buffer is visible and changeable.
13. Migration `0046_hardening_access_audit_days.sql` is not applied to the live project
    yet; until it is, the hardening it describes is not in force. Apply it in a quiet
    window and note it in the migration header.
14. The 10 "Select a campaign above" stubs and the missing breadcrumb on
    `pages/team-targets.html` are the last two UI loose ends from the audit.

**Security — worth a scheduled review**
15. Rotate the GitHub PAT that was pasted in chat earlier, and take the auth `site_url`
    off `localhost:3000` onto the GitHub Pages URL.
16. Add a **true** `requireAuth()` → `login_disabled` check on every page (the current
    call honours it only on login), so a disabled account cannot keep an old tab open.

---

## 5. What was changed today (2026-12-31)

| File | Change |
|---|---|
| `pages/staff.html` `fillCnicPics()` | No longer scoped to `#board` — it fills **every** `.cnicpics[data-sid]` on the page, so a leaver's thumbnails are drawn wherever they are shown. It also returns early when the board data has not loaded yet (the waiting list can load first). |
| `pages/staff.html` `loadWait()` | The Waiting list now selects `cnic_pic_front_path`, `cnic_pic_back_path`, `cnic_expiry`, `cnic_lifetime` and renders the same **CNIC status line + thumbnails + View CNIC** as the board, then calls `fillCnicPics()`. A member who left a team keeps their pictures visible and one click away. |
| `pages/staff.html` `cnicLine()` | Wording: *"CNIC pictures missing"* -> **"CNIC pictures not uploaded yet"**, because that is what is true for the 45 records; no record has ever lost a picture. |
| `tests/ui.test.js` | Two new checks: (1) the thumbnails are not scoped to `#board` and the waiting list renders the CNIC status/thumbnails; (2) `adjust_team_member` and `staff_deactivate_cascade` must never mention `cnic_pic`, and `staff.html` may only remove picture files through `removeFilesIfUnused` when a person record is deleted. |

Not changed: no schema, no trigger, no RLS policy, no row for any person. Tests: **46 pass / 0 fail**.
Verified with a jsdom run of `pages/staff.html` where a member is off the team
(`waiting list shows Leaver: true`, `has CNIC status: true`, `has cnicpics slot: true`,
0 errors).

---

## 6. Verification I can and cannot do here

- **Can:** query the live database, run the 44-test suite, boot all 25 pages under
  jsdom, and reason from `pg_get_functiondef` / `audit_log` / `storage.objects`. That is
  how the table in §1 was produced, and it can be re-run at any time.
- **Cannot:** inspect an actual browser or the storage bucket's contents directly (no
  browser, no CDN in this sandbox). So "the picture disappears on screen" is a claim I
  can only map to code and data, not reproduce pixel-for-pixel. If one specific member's
  pictures have really vanished, send their name and I will pull that record's audit
  history and storage objects and tell you exactly what happened.
