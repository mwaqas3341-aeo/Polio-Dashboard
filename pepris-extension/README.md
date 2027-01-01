# PEPRIS Parents Corner Exporter (Chrome / Edge MV3)

A local browser extension for `https://pepris.pesrp.edu.pk/parent_corner` that:

- captures private-school rows from the Parents Corner table,
- **collects every page in the background** via an offscreen document (100 rows per page, checkpointed after each page so it survives tab switching, minimization, popup closing and browser restarts),
- preserves the active **district / tehsil filter** from the site's own request,
- reads the **hover tooltips** on the e-license / expired / pending buttons for validity / expiry details,
- exports everything to `.xlsx` (SheetJS, bundled in `lib/`).

**Certificate PDF download is intentionally omitted** — e-license certificates no longer open from Parents Corner, and no EMIS code is shown there. The number in the **Registration Number** column is the PEPRIS registration number (e.g. `382323523`), not an EMIS code.

No data leaves your browser; the extension uses your existing PEPRIS session and stores captured rows only in `chrome.storage.local`.

## Install (unpacked)

1. Open `chrome://extensions` (or `edge://extensions`).
2. Enable **Developer mode**.
3. Click **Load unpacked** and select this `pepris-extension` folder.
4. Open <https://pepris.pesrp.edu.pk/parent_corner>, set **Show entries = 100**, and apply your district filter.

## Use

1. **Start collection** — captures the most recent filtered list request (`/get_parent_corner_schools_listing`, including `post_params` with district/tehsil/status) and runs the pagination loop in an offscreen document at 100 rows/page (`start/length`, with automatic `page=N` and table-Next fallbacks). By default it clears previously captured rows so the Excel reflects the active filter only (tick **Keep rows from previous runs** in Settings to accumulate). The cursor and fetched-row count are checkpointed in `chrome.storage.local` after every page; a 1-minute alarm auto-resumes if the browser suspends the job. Rows are deduplicated by a composite key (school + registration + district + tehsil + address) so duplicate or blank registration numbers never drop a school.
2. You can **switch tabs, minimize Chrome, or close the popup** — collection keeps running. **Pause** stops it cleanly; **Resume** continues from the saved cursor without duplicating rows.
3. **Read tooltips** — probes the status / e-license buttons in the open tab to collect the validity / expiry text shown on hover and merges it into the rows (requires the PEPRIS tab to be open).
4. **Export Excel** — writes `PEPRIS_Parents_Corner_YYYY-MM-DD.xlsx` to Downloads with columns: School name, Level, Gender, Registration No, eLicense Valid Till, Validity / Expiry (tooltip), Tooltip text, Status, District, Tehsil, Address, Source.
5. **Copy diagnostics** — copies job status, page-by-page trace, stop reason and the captured request to the clipboard for troubleshooting.

**Detected requests** lists the endpoints the page called; **Use as list** pins a specific list endpoint. Delay between requests is configurable in Settings (default 400 ms).

## How background persistence works

- `hook.js` (MAIN world) observes `fetch`/XHR without modifying them.
- `content.js` relays network events, captures visible rows on every table redraw, probes tooltips, and can click the table's Next button as a last-resort fallback.
- `offscreen.js` runs the durable 100-row/page collector in an extension offscreen document — independent of tab visibility.
- `background.js` owns `chrome.storage.local` state, deduplicates rows by registration code, manages the offscreen document and a watchdog alarm.
- `popup.js` is only a control panel; closing it does not stop collection.

## Files

- `manifest.json` — MV3 manifest (`offscreen`, `alarms`, `downloads`, `storage`, `webRequest`)
- `hook.js`, `content.js`, `offscreen.js`, `offscreen.html`, `background.js`, `shared.js`
- `popup.html` / `popup.css` / `popup.js`
- `lib/xlsx.full.min.js` — SheetJS 0.18.5 (Apache-2.0, see `lib/XLSX-LICENSE`)

## Privacy & authorization

School records from PEPRIS may include owner or contact details. Only collect data your account is authorized to view, keep the exported file secure, and use a conservative delay so the portal isn't overloaded.
