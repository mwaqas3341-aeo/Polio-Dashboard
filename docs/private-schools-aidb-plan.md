# Private Schools Fetcher → A-I-DB: study notes and plan

Status: **study and plan only.** No code has been written into A-I-DB. Pushes to `mwaqas3341-aeo/A-I-DB` were refused earlier (403), so any change there needs write access or a PR you open.

---

## Part 1 — What the fetcher does (scope for now)

- **Private schools only** (PEPRIS Parents Corner). The universal/SIS scraper is parked.
- **Simpler:** one button, **Fetch private schools**, that uses the current district/tehsil/status filter from the PEPRIS page, then **Save Excel**.
- **Faster:** talk to the PEPRIS listing request directly, in parallel pages of 100, instead of clicking Next in the page. Target: a tehsil of about 333 schools in well under a minute. I assume the 15-minute runs came from the page-by-page path (clicking Next with delays); I have not confirmed which build you ran.
- **Reliable:** resume from the last saved page, retry failed pages, and report the row count the site reports against the rows fetched.
- The PEPRIS **Registration Number** is the only school code we use. EMIS codes are never used or claimed.

## Part 2 — What the A-I-DB repo is (studied)

Repo: `mwaqas3341-aeo/A-I-DB`, branch `main`, 50+ JS modules, a single `index.html` app shell. Data lives in Supabase (Postgres with row-level security per jurisdiction). Pages are hosted on GitHub Pages.

### Private schools section
- Module: `js/private_schools.js` (1,488 lines). Views: **Private** (Active) and **Inactive**. Entry point `openPrivateModule(sheetName)`.
- Data reads go through a `google.script.run` shim in `js/api.js`, which queries Supabase table **`private_schools`** with RLS scoping. Primary key: **`unique_id`** (A-I-DB generates `PS-YYYY-XXXXXXXX`).
- Bulk import already exists: button **"Import Previous Data"** → `openSchoolImportModal('private')` in `js/schools-import.js`. It accepts an Excel file, maps columns, previews, and writes. Duplicates are checked by **School Name** and by **registration_no** (normalized).
- The import template headers come from `getPrivColMap()` (the form config in `js/private_schools.js`). `Unique ID` is excluded from the template.

### Fields that overlap with the PEPRIS listing

| PEPRIS listing column | A-I-DB column (`col`) | Form header | Notes |
|---|---|---|---|
| School name | `school_name` | School Name | Primary duplicate key |
| School Level | `level` | Level | Allowed: Primary, Middle, High, Higher Secondary |
| School Gender | `school_gender` | School Gender | Allowed: Male, Female, Both |
| Registration Number | `registration_no` | Registeration No | **Hint in the app says "(EMIS Code)". This is wrong for PEPRIS; see Risk 1.** |
| eLicense Valid Till | `registration_expiry_date` | Date of Expiry of Registeration | Date |
| District | `district` | District | Jurisdiction |
| Tehsil | `tehsil` | Tehsil | Jurisdiction |
| Address | `physical_address` | School Physical Address | |
| Status (from button/tooltip) | `registration_status` | Registeration Status | Allowed: Registered, Non Registered, Expired, In Process, Provisional E-License Issued |

Other columns (owner, principal, building and hygiene certificates, enrolment, staff, gates, cameras, location) are **not on Parents Corner**. The sync must leave them untouched.

### Status mapping proposal (needs your confirmation)

| PEPRIS status (from the page) | A-I-DB `registration_status` |
|---|---|
| valid e-License | Registered |
| expired e-License | Expired |
| provisional e-License | Provisional E-License Issued |
| CEO approval pending / pending DRA / pending verification | In Process |

`data-normalization.js` already has aliases for these labels, so imported text such as "Provisional E-License Issued" is normalized.

### How the repo already receives outside data (the pattern to copy)
- `.github/workflows/sync-enrolment.yml` and `scripts/sync_enrolment.py` pull JSON from a separate scraper repo (`SIS-online-Enrolment-Updater`) on a 15-minute check, then upsert `public_schools` in Supabase using `ON CONFLICT (emis)`.
- Safety rules in that script (reuse them): **only update existing rows, never delete**, **write only the listed columns**, **keep codes as strings**, and use the **service-role key only in GitHub Actions secrets**.
- `.sync-state/last-sis-index-sha` records the last synced source commit, so unchanged data is skipped.

## Part 3 — Integration options

**Option A — Excel hand-off (no A-I-DB code change). Fastest to start.**
1. The fetcher produces an Excel file whose headers match the private-school import template (`downloadSchoolImportTemplate('private')`).
2. An AEO uploads it with **Import Previous Data** in the Private module. The existing preview and duplicate check run as they do today.
- Pros: works now, no new permissions, the existing review step stays.
- Cons: manual step every time; the user still chooses which rows to write.

**Option B — Scheduled sync (like the enrolment sync). Recommended once A works.**
1. The fetcher (or a small scheduled job) writes a JSON file per district into a data folder, e.g. `data/private-schools/<district>.json`, in a repo that A-I-DB can read.
2. A new workflow `sync-private-schools.yml` and script `scripts/sync_private_schools.py`:
   - Matches each row by **registration_no** first, then by **school_name + district + tehsil** (same rules as the import).
   - **Updates** only the mapped columns on existing rows. **Inserts** new rows with a generated `unique_id`, and sets `status='Active'`.
   - Never deletes. Never touches the certificate or owner columns.
   - Writes a short summary (inserted / updated / unchanged / skipped, with reasons) to the workflow log and to `data/private-schools/last-sync.json`.
3. Secrets on the A-I-DB repo: `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` only.

**Option C — Direct write from the fetcher to Supabase.** Not recommended. It would put a service-role key in a browser extension, and would bypass the A-I-DB review step.

## Part 4 — Risks and what I need from you

1. **Wrong label in A-I-DB.** The "Registeration No" hint says "(EMIS Code)". PEPRIS does not show an EMIS code, and we must not claim one. Proposed change: relabel the hint to "PEPRIS Registration Number". This is a small text edit in `js/private_schools.js`, but I need your OK before I touch A-I-DB.
2. **Schema not in the repo.** No `CREATE TABLE private_schools` migration is in A-I-DB. Some code reads `private_schools` by `emis` and other code by `emis_code` (`js/api.js` lines ~757 and ~1362). Before Option B, someone with Supabase access must confirm the real columns and whether `registration_no` has a unique index. Without that, the sync must match on name + location.
3. **Duplicate registration numbers.** A registration number can appear more than once (the import already handles multi-numbers like "123456, 789012"). The sync must never collapse two different schools into one row.
4. **Write access.** Pushes to A-I-DB were refused (403). Options: (a) you add the Arena/GitHub connection with write access to A-I-DB, (b) you open a PR from a branch I push to your fork, or (c) I deliver the change as a patch and you apply it.
5. **Personal data.** The listing has school names and addresses, not owners' CNICs. If that changes, the sync must stay in the jurisdiction rules.
6. **Speed claim.** I have not timed the fetcher on the live site. I will measure it on a real 333-school tehsil when you run it, and report the number.
7. **Unfinished bug.** The PEPRIS v0.4.0 job stopped at 69,273 of 70,000 rows. It is not yet diagnosed. The rebuilt fetcher will be tested on this case before we call it reliable.

## Part 5 — Plan and milestones

| # | Step | Output | Done when |
|---|---|---|---|
| 1 | You confirm: Option A first, then B; status mapping; the "EMIS Code" label fix; how the repo gets write access | decisions | you reply |
| 2 | Build the PEPRIS **private fetcher** v0.5: one button, direct parallel listing requests, resume, retry, Excel in the import template's column order | `private-fetcher/` zip | a 333-school tehsil runs in under a minute and the row count matches the site's count |
| 3 | Confirm the Supabase `private_schools` columns and unique indexes (you, with Supabase access) | short schema note | columns and keys listed |
| 4 | Option A: test the Excel file through **Import Previous Data** on a copy of the data | test report | preview shows correct new / existing rows |
| 5 | Option B: write `sync_private_schools.py` and the workflow in A-I-DB, with a dry-run mode that only prints | PR to A-I-DB | dry run matches the manual import |
| 6 | Run the sync on one district, then all districts; keep the summary file | sync log | counts agree with the site |

## Part 6 — What happens to the other work

- The **universal scraper** (`universal-scraper/`) stays in this repo as a separate project. It is not the basis for the private fetcher.
- The **PEPRIS v0.4.0** extension (`pepris-extension/`) is the starting point for step 2, because it already has the PEPRIS request format. Its stalled-job bug is fixed as part of step 2, not patched separately.
