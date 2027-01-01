# PEPRIS Parents Corner Exporter (Chrome / Edge MV3)

A local browser extension for `https://pepris.pesrp.edu.pk/parent_corner` that:

- captures private-school rows from the Parents Corner table (passive network observation + DOM fallback),
- replays the DataTables request to collect every page,
- reads the **hover tooltips** on the e-license / expired / pending buttons to capture validity / expiry details,
- exports everything to `.xlsx` (SheetJS, bundled in `lib/`).

**Certificate PDF download is intentionally omitted** — e-license certificates no longer open from Parents Corner, and no EMIS code is shown there. The number in the **Registration Number** column is the PEPRIS registration number (e.g. `382323523`), not an EMIS code.

No data leaves your browser; the extension uses your existing PEPRIS session and stores captured rows only in `chrome.storage.local`.

## Install (unpacked)

1. Open `chrome://extensions` (or `edge://extensions`).
2. Enable **Developer mode**.
3. Click **Load unpacked** and select this `pepris-extension` folder.
4. Open <https://pepris.pesrp.edu.pk/parent_corner> and let the school table load.

## Use

1. **Refresh data** — reads the currently visible table rows (including button labels and tooltip attributes).
2. **Collect all pages** — replays the most recent **filtered** list request (so a district filter is respected), automatically detects `start`/`length` vs `page=N` paging, and keeps advancing even when the server caps results at 10 rows per page. Stops when the reported `recordsFiltered` total is reached or two consecutive pages add no new rows. If the server blocks replayed requests part-way through, it automatically falls back to driving the page's own **Next** button (first switching "Show entries" to the largest option).
   - **Copy diagnostics** copies the exact request, page-by-page trace, stop reason, and captured total to the clipboard — useful for debugging if a run stops short.
3. **Read tooltips** — hovers/probes the status / e-license buttons in batches of 50 to collect the validity / expiry text shown on hover and merges it into the captured rows.
4. **Export Excel** — writes `PEPRIS_Parents_Corner_YYYY-MM-DD.xlsx` to Downloads with columns: School name, Level, Gender, Registration No, eLicense Valid Till, Validity / Expiry (tooltip), Tooltip text, Status, District, Tehsil, Address, Source.

**Detected requests** lists the endpoints the page called; **Use as list** lets you choose a different list endpoint if the automatic detection picks the wrong one. Delay between requests is configurable in Settings (default 500 ms).

## Files

- `manifest.json` — MV3 manifest, host permissions for PEPRIS only
- `hook.js` — MAIN-world passive observer of `fetch` / `XMLHttpRequest`
- `content.js` — relays network events, DOM scraping, DataTables pagination replay, tooltip probing
- `background.js` — local storage (`chrome.storage.local`), row merging, `chrome.downloads` Excel writer
- `popup.html` / `popup.css` / `popup.js` — UI, Excel builder, tooltip batch runner
- `shared.js` — row normalization, filename sanitizing
- `lib/xlsx.full.min.js` — SheetJS 0.18.5 (Apache-2.0, see `lib/XLSX-LICENSE`)

## Privacy & authorization

School records from PEPRIS may include owner or contact details. Only collect data your account is authorized to view, keep the exported file secure, and use a conservative delay so the portal isn't overloaded.
