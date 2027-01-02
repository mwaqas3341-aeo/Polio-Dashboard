# Universal Table Scraper (v0.1.0)

A general-purpose Chrome extension that collects tables from any website you can open in your browser, across every page, and exports them to Excel. PEPRIS Parents Corner will become one recipe in this extension. The PEPRIS-only extension in `../pepris-extension/` is unchanged.

**Status: Phase 1.** Table detection, recipes, login pause/resume, multi-page collection, and Excel export work, and are tested end to end against a simulated site. Not yet built: chart/PDF capture (Phase 3), the PEPRIS recipe port (Phase 1b), and credential handling (Phase 2 decision).

## Install (developer mode)

1. Unzip `universal-scraper.zip`.
2. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and select the `universal-scraper` folder.

## Use

1. Open the site and log in if it needs it. Open the list page with the table.
2. Click **Detect tables on this tab**. Chrome asks for access to that one site. Allow it.
3. Pick the table. Give the recipe a name.
4. Optional, only if auto-detection gets it wrong:
   - **Next-page selector:** the CSS selector of the "Next" control. Blank means it is found automatically.
   - **Login marker selector:** an element that only appears when you are logged in (for example, a Logout link). If it is missing, collection pauses.
   - **Login page URL pattern:** a regular expression matching the login page address (for example `login`). If the tab lands there, collection pauses.
5. Click **Start collecting**. You can switch tabs or close the popup. Collection continues.
6. Click **Export Excel** when it finishes. The file goes to your Downloads folder under `uscraper/`.

If the site asks you to log in again, the job pauses with "Log in on the site, then press Resume." Log in, then click **Resume**. Resume continues from the last saved page, so nothing is lost or duplicated.

## How it works

- **Each page is one step:** read the table, save the new rows, click Next, wait until the table changes, then continue.
- **Duplicates:** rows are keyed by page, row position, and cell text. Genuinely repeated values (for example, the same registration number in two rows) are kept because they are at different positions. Re-reading a page after a resume adds nothing new.
- **Storage:** rows are saved in chunks of 500 in `chrome.storage.local`, with an in-memory key index, so large tables (70,000+ rows) stay manageable.
- **Export:** the Excel file has your table's headers, plus `Page`, `Links` (hrefs in the row), and `Tooltips` (title text, such as validity notes on hover).
- **Safety limits:** the loop stops at 5,000 pages, after 5 failed attempts to read a table, or when Next is disabled or does not change the table.

## Limits you should know

- **Speed is limited by the site.** Pages are read one at a time through the page itself, with a default 1.5 s delay. For 70,000 rows at 100 per page, expect roughly 20–30 minutes. Sites that load pages faster, or a lower delay, speed this up.
- **Background tabs:** Chrome slows down timers in hidden or minimized tabs, which slows page-by-page collection. Switching tabs is fine. Minimizing the window is slower. Keeping the site tab visible, or in its own window, is faster.
- **Chrome restarts:** a running job is saved after every page. If Chrome or the extension restarts mid-job, a one-minute background check resumes it from the saved page, as long as the site tab is open again. This wake-up path is not covered by the automated tests yet.
- **Not supported yet:** charts that open PDFs, sites that need a one-time code (OTP), sites that open data in iframes, and CAPTCHAs (the extension never solves them; you complete them yourself).
- **Personal data:** exports may contain names, CNIC numbers, or phone numbers. Store and share them carefully, and only collect data you are authorized to access.

## Tests

The tests run the real background worker, core module, and page helper against a simulated 5-page site in jsdom. To run them:

```
cd /tmp/ut && npm init -y && npm i jsdom@24
cd <repo> && NODE_PATH=/tmp/ut/node_modules node universal-scraper/tests/run-tests.js
```

Current result: 11/11 passed (validation, duplicate keys, detection, full multi-page run, Excel export, login pause/resume, login marker, tab close, re-run without duplicates, stuck Next button, missing table).
