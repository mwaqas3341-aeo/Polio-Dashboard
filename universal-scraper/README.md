# Universal Table Scraper (v0.1.0)

A general-purpose Chrome extension that collects tables from any website you can open in your browser, across every page, and exports them to Excel. PEPRIS Parents Corner will become one recipe in this extension. The PEPRIS-only extension in `../pepris-extension/` is unchanged.

**Status: Phase 1, automatic mode (v0.2.0).** Table detection, recipes, login pause/resume, multi-page collection, and Excel export work, and are tested end to end against a simulated site. Not yet built: chart/PDF capture (Phase 3), the PEPRIS recipe port (Phase 1b), and credential handling (Phase 2 decision).

## Install (developer mode)

1. Unzip `universal-scraper.zip`.
2. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and select the `universal-scraper` folder.

## Use (automatic)

1. Open the site and the page that shows the table. Log in if you can (or leave it to the extension: see below).
2. Click **Start (automatic)**. Chrome asks once for access to that site. Allow it.
3. That's it. The extension:
   - finds the largest table on the page (you can pick another with **Detect tables**),
   - walks every page,
   - if the site shows a login page, **waits and continues by itself** once you have logged in on that tab,
   - if you closed the site tab, **reopens it** in the background and keeps going,
   - saves the Excel file to Downloads (`uscraper/`) **when it finishes**.
4. You can switch tabs or close the popup. Check the status line in the popup any time.

**Save Excel now** saves what has been collected so far.

Optional settings (only if auto-detection gets it wrong): Next-page selector, login marker selector, login page URL pattern, delay between pages, and "Keep rows from previous runs".

## How it works

- **Each page is one step:** read the table, save the new rows, click Next, wait until the table changes, then continue.
- **Duplicates:** rows are keyed by page, row position, and cell text. Genuinely repeated values (for example, the same registration number in two rows) are kept because they are at different positions. Re-reading a page after a resume adds nothing new.
- **Storage:** rows are saved in chunks of 500 in `chrome.storage.local`, with an in-memory key index, so large tables (70,000+ rows) stay manageable.
- **Export:** built in an offscreen page (the service worker cannot load the Excel library). The Excel file has your table's headers, plus `Page`, `Links` (hrefs in the row), and `Tooltips` (title text, such as validity notes on hover).
- **Safety limits:** the loop stops at 5,000 pages, after 5 failed attempts to read a table, or when Next is disabled or does not change the table.

## Limits you should know

- **Speed is limited by the site.** Pages are read one at a time through the page itself, with a default 1.5 s delay. For 70,000 rows at 100 per page, expect roughly 20–30 minutes. Sites that load pages faster, or a lower delay, speed this up.
- **Background tabs:** Chrome slows down timers in hidden or minimized tabs, which slows page-by-page collection. Switching tabs is fine. Minimizing the window is slower. Keeping the site tab visible, or in its own window, is faster.
- **Chrome restarts:** a running job is saved after every page. If Chrome or the extension restarts mid-job, a one-minute background check resumes it from the saved page. This wake-up path is not covered by the automated tests yet.
- **Login is still typed by you.** Automatic means the extension does not need you to press Resume, but it cannot type your password for you unless you allow it to store credentials (not built yet).
- **Not supported yet:** charts that open PDFs, sites that need a one-time code (OTP), sites that open data in iframes, and CAPTCHAs (the extension never solves them; you complete them yourself).
- **Personal data:** exports may contain names, CNIC numbers, or phone numbers. Store and share them carefully, and only collect data you are authorized to access.

## Tests

The tests run the real background worker, core module, and page helper against a simulated 5-page site in jsdom. To run them:

```
cd /tmp/ut && npm init -y && npm i jsdom@24
cd <repo> && NODE_PATH=/tmp/ut/node_modules node universal-scraper/tests/run-tests.js
```

Current result: 12/12 passed (validation, duplicate keys, detection, automatic table pick and full run with automatic Excel save, manual Excel save, automatic continue after login, login marker wait, reopened tab, re-run without duplicates, stuck Next button, missing table, no Excel library in the worker).
