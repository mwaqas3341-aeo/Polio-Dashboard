# General-Purpose Scraper — Plan (draft v1)

Status: planning only. No code changes yet. PEPRIS becomes recipe #1.

## 1. Goals

- Turn the PEPRIS extension into a general browser-based scraper that works on any site the user is authorized to use.
- Support three source types:
  1. Public tables and lists (PEPRIS, any public directory).
  2. Login-protected tables (SIS Punjab, SEDHR). Username/password login, no OTP.
  3. Charts or links that open PDFs, which are captured and turned into rows.
- Keep what already works: background collection that survives tab switching and popup closing, chunked storage, Excel export, dedupe without dropping blank or repeated keys.
- Each site is a **recipe**, saved and re-used.

## 2. Confirmed inputs

| Site | Login | Data type | Notes |
|---|---|---|---|
| `pepris.pesrp.edu.pk/parent_corner` | none | paginated table | Recipe #1. Already built (v0.4.0). |
| `sis.punjab.gov.pk` | username + password (some accounts) | table, chart → PDF | Login page has an arithmetic CAPTCHA (seen on the public login page). Not yet confirmed on the logged-in pages. |
| `sedhr.pesrp.edu.pk/adminOfc/profileOfficer/…` | required | profile/data (TBC) | Needs login. Page content not yet seen. |

Confirmed by you: no OTP on any of these sites.

## 3. Architecture changes

### 3.1 Recipe engine
A recipe is a JSON object saved in `chrome.storage.local`:

```
{
  "name": "SIS – Staff table",
  "startUrl": "https://sis.punjab.gov.pk/…",
  "hosts": ["sis.punjab.gov.pk"],
  "login": { "mode": "manual" | "autofill", "loggedInCheck": { "selector": "…" or "urlPattern": "…" } },
  "source": { "type": "table" | "json" | "chart-pdf", "selector": "…" },
  "paging": { "type": "none" | "start-length" | "page-param" | "next-button" },
  "fields": [ { "header": "…", "as": "text|date|status|number" } ],
  "dedupeKey": ["col1", "col2"]
}
```

- Generic detection (tables, repeated blocks, JSON responses) produces a candidate recipe. The user confirms it in a preview panel.
- PEPRIS becomes a built-in recipe with the existing paging and tooltip logic.

### 3.2 Login-aware collector
- **Login check:** the content script checks for a logged-in marker (a dashboard element or URL pattern) before starting.
- **Not logged in:** collection pauses and the popup shows "Log in on the site, then press Resume." The user always finishes the login step.
- **Session expiry:** if a request returns a login page or HTTP 401/403, collection pauses and asks for re-login. It resumes from the last saved cursor, so no rows are lost or duplicated.
- **Collection uses the user's own browser session** (cookies), so no tokens are stored.

### 3.3 Credentials (decision needed)
Some sites need username and password. Three options:

| Option | How it works | Risk | Recommendation |
|---|---|---|---|
| A. Type each time | User types the password on the site. Extension never sees it. | None extra. Slower. | Default. |
| B. Browser password manager | Chrome/Edge autofill fills the login form. Extension never sees the password. | Depends on the user's browser security. | Recommended for repeat use. |
| C. Extension stores credentials | Extension saves username/password in `chrome.storage.local` and fills the form. | Passwords stored in plain text on the computer. Anyone with access to the browser profile can read them. | Only if you accept the risk. I would add a clear warning and a "forget" button. |

**CAPTCHA:** the SIS login page uses an arithmetic CAPTCHA. The extension will not solve CAPTCHAs automatically, because that defeats a protection the site put in place. Each login will need the CAPTCHA answer typed by the user. If this is too slow, we need to discuss it with the site owner (for example, asking PMIU-PESRP for an API or data export).

### 3.4 Chart → PDF mode
1. Detect clickable chart elements (SVG or canvas charts, and chart cards with "view", "download", or "PDF" controls).
2. Click each one in sequence, with a delay.
3. Capture the resulting PDF:
   - Fetch the PDF URL with the user's session cookies, or
   - Capture the blob URL the page opens.
4. Save the PDF in the extension's storage, and extract tables and text with a bundled PDF reader (pdf.js).
5. Write one output row per chart or PDF, with the chart title, PDF name, and extracted fields.

Open question: how the chart opens the PDF (new tab, iframe, or download). I need to see the page to confirm.

### 3.5 Permissions
- Host access is requested per site when the user adds a recipe (`optional_host_permissions`), not broad `<all_urls>`.
- Recipes list their hosts. Removing a recipe removes the host permission.

### 3.6 Data handling
- Output files are stored locally and exported only when the user clicks Export.
- A warning appears when a recipe's fields include names, CNIC, phone, or address, reminding the user to protect the file.
- Logs and diagnostics never include passwords, session cookies, or CAPTCHA answers.

## 4. Build phases

**Phase 0 — Recon with you (short)**
- Log in to SIS and SEDHR in your browser. Send screenshots or the exact path to: the table, the chart, and the PDF link.
- For SEDHR, send the fields you want from the profile page.
- Confirm which login option (A, B, or C above) you want.

**Phase 1 — Core engine (recipe format, login-aware collector, generic table detection, preview panel)**
- Move PEPRIS into a recipe without changing its behavior.
- Acceptance: PEPRIS runs exactly as v0.4.0 from the recipe.

**Phase 2 — Login flows (manual and browser autofill)**
- Login-state detection, pause and resume on expiry, and per-recipe login check.
- Acceptance: SIS and SEDHR table recipes pause for login and resume after it.

**Phase 3 — Chart and PDF mode**
- Chart detection, click-through, PDF capture, and PDF table/text extraction.
- Acceptance: one SIS chart produces one PDF-derived row set.

**Phase 4 — Optional credential storage (option C only, if chosen)**
- Encrypted-at-rest is not possible in an extension without a user key. Plain storage with warnings only.

**Phase 5 — Hardening**
- Recipe health check, clear error messages, rate limits, and a "re-detect fields" button when a site changes.

**Phase 6 — Testing (in your browser)**
- You run each recipe. I fix selectors and logic from your reports. I cannot reach these sites from the sandbox.

## 5. Risks

- **Site layout changes** break recipes. Mitigation: health check plus re-detect.
- **Rate limits or account lockouts** from too many logins or fast requests. Mitigation: delays, no automatic retries on login failure.
- **CAPTCHA on every login** slows collection. Mitigation: batch runs per session.
- **Terms of use / data rules.** Government portals may limit automated collection. Mitigation: use only accounts and data you're authorized to access.
- **Personal data** (CNIC, phone, address) in exports. Mitigation: warnings, local storage only, and no uploads.

## 6. Open questions

1. Option A, B, or C for stored credentials?
2. Which SIS table and chart do you need first? Send screenshots or the path after login.
3. What fields do you need from the SEDHR profile page?
4. Should the SIS and SEDHR recipes share one login, or are they separate accounts?
5. Is the output for your own office, or for data you're authorized to collect for others?

## 7. Next step

After your answers to section 6, I'll turn this draft into a detailed spec and start Phase 1.
