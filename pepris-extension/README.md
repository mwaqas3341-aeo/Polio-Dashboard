# PEPRIS Parents Corner Exporter (Chrome / Edge MV3)

A local browser extension for `https://pepris.pesrp.edu.pk/parent_corner` that fetches **all pages for the currently selected filter** — from a single district (~1,100 rows) to all of Punjab (70,000+ rows) — and exports them to Excel.

- **One-click full fetch**: **Fetch all (current filter)** reads the live district / tehsil / school-name / status selections from the page, builds a fresh `POST /get_parent_corner_schools_listing` request at 100 rows/page, and fetches every page automatically. No need to choose "Show entries" or pin endpoints.
- **Background durable collector**: runs in an offscreen document with checkpoint/resume after every page, so switching tabs, minimizing Chrome, closing the popup, or browser restarts do not stop it. A 1-minute watchdog auto-resumes if suspended.
- **Scales to 70,000+ rows**: rows are stored in 500-row chunks with an in-memory key index (`unlimitedStorage` permission), and Excel is generated in the service worker so the popup never handles the full dataset.
- **Status & validity**: parses the Action column HTML for status / hover tooltip text; **Read tooltips** can additionally probe buttons in the open tab.
- **Certificate PDF download is intentionally omitted** — e-license certificates no longer open from Parents Corner and no EMIS code is shown there. The number in the **Registration Number** column is the PEPRIS registration number.

No data leaves your browser; the extension uses your existing PEPRIS session and stores captured rows only in `chrome.storage.local`.

## Install (unpacked)

1. Open `chrome://extensions` (or `edge://extensions`) → **Developer mode**.
2. **Load unpacked** → select this `pepris-extension` folder.
3. Open <https://pepris.pesrp.edu.pk/parent_corner> and let the table load once.

## Use

1. Set whatever filter you want on the page (district, tehsil, school name, status buttons) — or leave all filters blank for all of Punjab.
2. Click **Fetch all (current filter)**. Progress shows `fetched / expected` rows and pages, plus the detected filter label. You can **Pause** and **Resume** anytime; closing the popup or switching/minimizing tabs is safe.
3. Click **Export Excel** → `PEPRIS_Parents_Corner_YYYY-MM-DD.xlsx` in Downloads (columns: School name, Level, Gender, Registration No, eLicense Valid Till, Validity / Expiry, Tooltip text, Status, District, Tehsil, Address, Source).
4. Optional: **Read tooltips** captures hover expiry text from the currently visible page buttons.
5. **Copy diagnostics** copies job state, page trace and stop reason to the clipboard.

**Settings**: request delay (default 100 ms; raise it if the portal feels slow), **Parallel page requests** (default 4, range 1–8; each batch fetches that many 100-row pages at once, and a failed page is retried and never skipped) and **Keep rows from previous runs** (unchecked by default so each fetch starts with a clean dataset for the active filter). If the server silently caps the page size, the collector detects the shortfall and keeps paging with the smaller size until it reaches `recordsFiltered`.

## How it works

- `hook.js` (MAIN world) passively observes `fetch`/XHR to learn the exact DataTables request.
- `content.js` reads active filter controls, captures visible rows on every redraw, probes tooltips, and can click the table's Next button as a last-resort fallback.
- `background.js` builds the filter-aware request, stores rows in 500-row chunks, deduplicates by composite key (school + registration + district + tehsil + address), manages the offscreen document and watchdog alarm, and generates Excel.
- `offscreen.js` runs the durable 100-row/page collector, fetching several pages in parallel with adaptive paging (`start/length` ↔ `page=N`, reduced page sizes, UI fallback) and checkpointing.

## Files

- `manifest.json` — MV3 manifest (`offscreen`, `alarms`, `unlimitedStorage`, `downloads`, `storage`, `webRequest`)
- `hook.js`, `content.js`, `offscreen.html`, `offscreen.js`, `background.js`, `shared.js`
- `popup.html`, `popup.css`, `popup.js`
- `lib/xlsx.full.min.js` — SheetJS 0.18.5 (Apache-2.0, see `lib/XLSX-LICENSE`)

## Privacy & authorization

School records from PEPRIS may include owner or contact details. Only collect data your account is authorized to view, keep exported files secure, and use a conservative delay so the portal isn't overloaded.
