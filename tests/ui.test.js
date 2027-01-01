// UI/UX rules from UI-UX-PLAN.md §5 ("Acceptance checks") that can be checked without a browser:
//   • no alert()/confirm()/prompt() left in a page (use UI.ok/UI.bad/UI.say/UI.confirm)
//   • no inline <style> block in a page (styles live in assets/css/**)
//   • every page loads the shared shell (app.css, ui.js, context.js)
//   • no page keeps its own campaign selector (the context bar in context.js owns it)
//   • an inline onclick never interpolates a value without esc(...)/Number(...)
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { ROOT, inlineScripts } = require("./helpers");

function htmlFiles(dir = ROOT, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith(".") || e.name === "node_modules" || e.name === "supabase") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) htmlFiles(p, out);
    else if (e.name.endsWith(".html")) out.push(path.relative(ROOT, p));
  }
  return out;
}

const PAGES = htmlFiles();
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");

/** the six destinations the sidebar may link to (nothing else should be a nav target) */
function stripStringsAndComments(code) {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:\\])\/\/[^\n]*/g, "$1 ")
    .replace(/`(?:\\.|[^`\\])*`/g, "``")
    .replace(/"(?:\\.|[^"\\])*"/g, '""')
    .replace(/'(?:\\.|[^'\\])*'/g, "''");
}

test("no page calls alert(), confirm() or prompt()", () => {
  const bad = [];
  const re = /(?<![\w.$])(alert|confirm|prompt)\s*\(/g;
  for (const f of PAGES) {
    inlineScripts(f).forEach((code, i) => {
      // drop words that merely appear inside a message or a regex literal
      const clean = code
        .replace(/`(?:\\.|[^`\\])*`/g, "``")
        .replace(/"(?:\\.|[^"\\])*"/g, '""')
        .replace(/'(?:\\.|[^'\\])*'/g, "''")
        .replace(/\/[^\n/]+\/[a-z]*/g, "/re/");
      let m;
      while ((m = re.exec(clean))) bad.push(`${f} inline#${i + 1}: ${m[1]}(`);
    });
  }
  assert.deepEqual([...new Set(bad)], [], "replace these with UI.ok / UI.bad / UI.say / UI.confirm");
});

test("no page has an inline <style> block", () => {
  const bad = PAGES.filter(f => /<style\b/i.test(read(f)));
  assert.deepEqual(bad, [], "move these styles into assets/css/** (app.css or assets/css/pages/<page>.css)");
});

test("every page loads the shared UI layer", () => {
  const missing = [];
  for (const f of PAGES) {
    const html = read(f);
    if (/http-equiv\s*=\s*["']refresh/i.test(html)) continue;   // redirect stubs have no scripts
    // the sign-in / profile-setup / first-password pages are deliberately shell-free:
    // there is no sidebar to draw before the user has a session.
    if (["index.html", "setup-profile.html", "pages/change-password.html"].includes(f)) continue;
    const need = ["assets/js/ui.js", "assets/js/context.js"];
    if (!/assets\/css\/app\.css/.test(html) && !/assets\/css\/forms\.css/.test(html)) missing.push(`${f}: app.css or forms.css`);
    for (const n of need) if (!html.includes(n)) missing.push(`${f}: ${n}`);
  }
  assert.deepEqual(missing, []);
});

test("no page keeps a campaign selector of its own — the context bar owns it", () => {
  // Every page reads the campaign from PDC (assets/js/context.js); the bar in the shell is the
  // only campaign control. Camping a page-local <select> breaks the "pick once" promise (§4.1).
  const bad = [];
  for (const f of PAGES) {
    const html = read(f);
    const ids = [...html.matchAll(/<select\b[^>]*\bid\s*=\s*["']([^"']+)["']/gi)].map(m => m[1]);
    for (const id of ids) {
      if (/^(campSel|filterCampaign)$/i.test(id) || /_campaign$/i.test(id)) bad.push(`${f}: <select id="${id}">`);
    }
  }
  assert.deepEqual([...new Set(bad)], [], "use PDC.get().campaignId / PDC.ready() instead");
});

test("an inline onclick never interpolates an unescaped template value", () => {
  // Same allow-list as tests/static.test.js, plus: a literal argument (true/false/this.x) is fine.
  const isSafe = (e) => /^esc[H]?\(/.test(e) || /^Number\(/.test(e) || /^\d+$/.test(e) || /\.id$/.test(e) ||
                        /^team_no$/.test(e) || /^[dnk]$/.test(e) || /\.length$/.test(e) || /^id$/.test(e);
  const bad = [];
  for (const f of PAGES) {
    const html = read(f);
    for (const m of html.matchAll(/on(?:click|change|input)=\"([^\"]*)\"/g)) {
      for (const expr of m[1].matchAll(/\$\{([^}]*)\}/g)) {
        const e = expr[1].trim();
        if (!isSafe(e)) bad.push(`${f}: ${m[0].slice(0, 100)}`);
      }
    }
  }
  assert.deepEqual(bad, []);
});

test("ui.js exposes the primitives the plan promises", () => {
  const src = fs.readFileSync(path.join(ROOT, "assets/js/ui.js"), "utf8");
  const exported = src.match(/return \{([^}]*)\};\s*\}\)\(\);/);
  assert.ok(exported, "ui.js must end with a returned API object");
  for (const name of ["toast", "confirm", "modal", "drawer", "busy", "skeleton", "empty", "error", "fail", "info", "esc", "say", "ok", "bad", "printPreview", "undoable", "loadFailed"]) {
    assert.ok(new RegExp(`\\b${name}\\b`).test(exported[1]), `UI.${name} is missing`);
  }
});

test("the sidebar offers the plan's destinations and no leftovers", () => {
  const nav = fs.readFileSync(path.join(ROOT, "assets/js/nav.js"), "utf8");
  const keys = [...new Set([...nav.matchAll(/\bkey:\s*"([a-z]+)"/g)].map(m => m[1]))];
  for (const k of ["today", "campaign", "plan", "team", "reports"]) assert.ok(keys.includes(k), `nav destination "${k}" missing`);
  assert.deepEqual(keys.sort(), ["campaign", "plan", "reports", "team", "today"]);
});

test("no page explains itself with a paragraph longer than one line", () => {
  // UI-UX-PLAN.md §4.4 / Phase 4: muted prose is a one-line hint (≤ 25 words); anything longer
  // belongs in an info popover. Keeps the app from growing back into a wall of text.
  const bad = [];
  for (const f of PAGES) {
    const html = read(f).replace(/<script[\s\S]*?<\/script>/gi, "");
    for (const m of html.matchAll(/<p\b[^>]*class="[^"]*muted[^"]*"[^>]*>([\s\S]*?)<\/p>/gi)) {
      const words = m[1].replace(/<[^>]+>/g, " ").trim().split(/\s+/).filter(Boolean).length;
      if (words > 25) bad.push(`${f}: ${words} words — "${m[1].replace(/<[^>]+>/g, "").trim().slice(0, 60)}…"`);
    }
  }
  assert.deepEqual(bad, [], "move long explanations into UI.info() / a popover");
});

test("every select, textarea and input has an accessible name", () => {
  const bad = [];
  for (const f of PAGES) {
    const html = read(f).replace(/<script[\s\S]*?<\/script>/gi, "");
    const forIds = new Set([...html.matchAll(/<label[^>]*\bfor="([^"]+)"/g)].map(m => m[1]));
    for (const m of html.matchAll(/<(select|textarea)\b([^>]*)>/g)) {
      const attrs = m[2];
      const id = (attrs.match(/\bid="([^"]+)"/) || [])[1];
      if (id && forIds.has(id)) continue;
      if (/aria-label|aria-labelledby/.test(attrs)) continue;
      bad.push(`${f}: <${m[1]}${id ? ` id="${id}"` : ""}>`);
    }
  }
  assert.deepEqual([...new Set(bad)], []);
});

test("no state is rendered with the old 'Loading…' text", () => {
  const bad = [];
  for (const f of PAGES) {
    const html = read(f).replace(/<script[\s\S]*?<\/script>/gi, "");
    if (/Loading…/.test(html)) bad.push(f);
  }
  assert.deepEqual(bad, [], "use UI.skeleton() instead");
});

test("only one primary button per screen (tab panes and sticky bars count as their own screen)", () => {
  // a page may carry more than one ds-btn (primary) only when they live in different panes:
  // inside a hidden tab (id="tab-*") or the sticky action bar.
  const offenders = [];
  for (const f of PAGES) {
    const html = read(f);
    const body = html.slice(html.indexOf("<body"), html.lastIndexOf("<script"));
    const lines = body.split("\n");
    let pane = "main";
    const primaries = new Map();
    for (const line of lines) {
      const m = line.match(/id="(tab-[a-z0-9-]+)"/);
      if (m) pane = m[1];
      if (/class="ds-stickybar"/.test(line)) pane = "stickybar";
      const n = (line.match(/class="ds-btn(?:\s+ds-btn--primary)?"/g) || []).length;
      if (n) primaries.set(pane, (primaries.get(pane) || 0) + n);
    }
    for (const [paneName, n] of primaries) if (n > 1) offenders.push(`${f} [${paneName}]: ${n}`);
  }
  assert.deepEqual(offenders, [], `more than one primary button on a screen: ${offenders.join(", ")}`);
});

test("the sidebar carries the campaign chip and context.js exposes crumb/saveState", () => {
  const nav = fs.readFileSync(path.join(ROOT, "assets/js/nav.js"), "utf8");
  assert.ok(/id="sideCamp"/.test(nav), "sidebar campaign chip (#sideCamp) is missing");
  const ctx = fs.readFileSync(path.join(ROOT, "assets/js/context.js"), "utf8");
  assert.ok(/function crumb\(/.test(ctx), "PDC.crumb() is missing");
  assert.ok(/function saveState\(/.test(ctx), "PDC.saveState() is missing");
  assert.ok(/crumb,\s*saveState|saveState\s*}/.test(ctx) || /buildBar, crumb, saveState/.test(ctx), "PDC must export crumb and saveState");
});

test("destructive register actions undo instead of asking", () => {
  for (const f of ["pages/schools.html", "pages/mmp.html", "pages/households.html", "pages/missed-children.html"]) {
    const src = read(f);
    assert.ok(/UI\.undoable\(/.test(src), `${f} should use UI.undoable for its row / bulk remove`);
  }
});

test("CNIC and phone inputs are masked while typing", () => {
  const validators = fs.readFileSync(path.join(ROOT, "assets/js/validators.js"), "utf8");
  assert.ok(/function maskCnic\(/.test(validators), "maskCnic helper missing");
  assert.ok(/function maskMobile\(/.test(validators), "maskMobile helper missing");
  for (const f of ["pages/mmp.html", "pages/staff.html", "pages/operational-plan.html"]) {
    assert.ok(/maskCnic\(/.test(read(f)), `${f} should mask its CNIC field`);
  }
});

test("a page that reads PDC.get() waits for PDC.ready() first (dashboard race, 2026-12-31)", () => {
  // renderSidebar() resolves the campaign asynchronously; reading PDC.get() straight after it
  // returns null and the page renders "No campaign yet" with empty cards.
  for (const f of [...PAGES, "dashboard.html"]) {
    const src = read(f);
    if (!/PDC\.get\(/.test(src)) continue;
    const body = src.slice(src.indexOf("<script"), src.lastIndexOf("</script>"));
    const hasReady = /PDC\.ready\(\)/.test(src);
    // a page may read PDC.get() only if it awaited ready() or if it handles a null campaign itself
    if (!hasReady && !/campaignId \|\||!cid|No campaign/i.test(src)) {
      assert.fail(`${f} reads PDC.get() but never awaits PDC.ready()`);
    }
  }
});

test("the design system keeps the government palette and the sidebar has its controls", () => {
  const css = fs.readFileSync(path.join(ROOT, "assets/css/app.css"), "utf8");
  const tokens = css.slice(css.indexOf(":root {"), css.indexOf("/* ---------- base ---------- */"));
  for (const [name, value] of [["--c-navy", "#172b4d"], ["--c-accent", "#2457a6"], ["--c-bg", "#f5f7fa"],
                               ["--c-text-3", "#64748b"], ["--c-orange", "#e58a24"]]) {
    assert.ok(new RegExp(`${name}:\\s*${value}`, "i").test(tokens), `design-system token ${name} should be ${value}`);
  }
  const nav = fs.readFileSync(path.join(ROOT, "assets/js/nav.js"), "utf8");
  assert.ok(/id="railBtn"/.test(nav), "the desktop sidebar needs its collapse control (#railBtn)");
  assert.ok(/id="signOutBtn"/.test(nav), "the sidebar needs a sign-out control (#signOutBtn)");
  assert.ok(/ds-skip/.test(nav), "a keyboard skip link is missing");
  assert.ok(/\.ds-side\.is-rail/.test(css), "the collapsed sidebar style (.ds-side.is-rail) is missing");
});

test("K.table supports sortable columns", () => {
  const kit = fs.readFileSync(path.join(ROOT, "assets/js/kit.js"), "utf8");
  assert.ok(/ds-th-sort/.test(kit), "kit.table should render a sort button in sortable headers");
  assert.ok(/aria-sort/.test(kit), "sortable headers need aria-sort for screen readers");
  const users = ["dashboard.html", "pages/schools.html", "pages/mmp.html", "pages/households.html", "pages/missed-children.html"];
  for (const f of users) assert.ok(/sortable:\s*true/.test(read(f)), `${f} should mark at least one column sortable`);
});

test("a saved daily report refreshes the 2A of that Area Incharge (no separate step needed)", () => {
  const src = read("pages/reporting.html");
  const saveFn = src.slice(src.indexOf("async function save()"), src.indexOf("async function sync2A"));
  assert.ok(/sync2A\(/.test(saveFn), "save() must call sync2A() so the 2A is regenerated from the saved rows");
  assert.ok(/FS\.markPrepared\(/.test(src.slice(src.indexOf("async function sync2A"))),
    "sync2A() must mark the 2A prepared when every team has reported");
  assert.ok(/prepared_forms"\)\.delete\(\)/.test(src), "an incomplete day must drop its prepared mark");
  assert.ok(/draw\(\);/.test(src.slice(src.indexOf("async function sync2A"), src.indexOf("/* ---- final campaign day"))),
    "sync2A() must redraw the 2A sheet");
});

test("the desktop sidebar controls stay usable at every width", () => {
  const css = fs.readFileSync(path.join(ROOT, "assets/css/app.css"), "utf8");
  const nav = fs.readFileSync(path.join(ROOT, "assets/js/nav.js"), "utf8");
  // below 1024px the sidebar is a rail already, so the manual collapse button must step aside
  const railMq = css.slice(css.indexOf("@media (max-width: 1024px)"));
  assert.ok(/\.ds-rail-btn\s*\{\s*display:\s*none;/.test(railMq.slice(0, railMq.indexOf("@media (max-width: 720px)"))),
    "the collapse button should be hidden at rail width (<=1024px)");
  // The rail has no room for an inline sub-list: a group click must open a flyout with that
  // group's pages. It used to toggle `hidden` on a sub-list CSS had already hidden, so on a
  // tablet or a phone in Chrome "Desktop site" (~980px) tapping a group did nothing at all.
  assert.ok(/isRailNow = \(\) => mount\.classList\.contains\("is-rail"\)[\s\S]{0,160}max-width: 1024px/.test(nav),
    "rail mode must cover the <=1024px band as well as the user-collapsed rail");
  assert.ok(/function openFlyout|const openFlyout/.test(nav),
    "clicking a nav group in rail mode must open a flyout listing the group's pages");
  assert.ok(/if \(isRailNow\(\)\) \{ e\.stopPropagation\(\); openFlyout\(btn\); return; \}/.test(nav),
    "the rail click handler must open the flyout");
  assert.ok(/\.ds-flyout\s*\{/.test(css), "app.css must style the rail flyout");
  assert.ok(/\.ds-flyout a \{[^}]*min-height: 44px/.test(css), "flyout links must keep a 44px touch target");
  // every CSS custom property used must be defined
  const defined = new Set([...css.matchAll(/(--[a-z0-9-]+)\s*:/g)].map(m => m[1]));
  const missing = [...new Set([...css.matchAll(/var\((--[a-z0-9-]+)/g)].map(m => m[1]))].filter(v => !defined.has(v));
  assert.deepEqual(missing, [], "app.css uses undefined custom properties: " + missing.join(", "));
});

test("signing out is reachable below 1024px (sidebar foot is hidden there)", () => {
  const css = fs.readFileSync(path.join(ROOT, "assets/css/app.css"), "utf8");
  const ctx = fs.readFileSync(path.join(ROOT, "assets/js/context.js"), "utf8");
  assert.ok(/id="ctxSignOut"/.test(ctx), "the context bar needs a sign-out button (#ctxSignOut)");
  assert.ok(/\.ds-context-out\s*\{\s*display:\s*none;\s*\}\s*@media \(max-width: 1024px\)\s*\{\s*\.ds-context-out\s*\{\s*display:\s*grid;/.test(css),
    "#ctxSignOut should only appear at <=1024px where the sidebar sign-out is hidden");
});

test("a member who leaves a team still shows their CNIC pictures", () => {
  const src = read("pages/staff.html");
  // fillCnicPics must not be scoped to the board: leavers are no longer on it
  assert.ok(/querySelectorAll\("\.cnicpics\[data-sid\]"\)/.test(src),
    "fillCnicPics() must fill every CNIC thumbnail on the page, not only #board ones");
  assert.ok(!/#board \.cnicpics/.test(src), "CNIC thumbnails outside the board (waiting list) would stay empty");
  // the waiting list must show the picture status and the thumbnails for anyone off a team
  const wait = src.slice(src.indexOf("async function loadWait()"), src.indexOf("async function placePlanned"));
  assert.ok(/cnic_pic_front_path, cnic_pic_back_path/.test(wait), "loadWait() must select the CNIC picture paths");
  assert.ok(/cnicLine\(s\)/.test(wait), "the waiting list must show the CNIC picture status");
  assert.ok(/cnicBox\(s\)/.test(wait), "the waiting list must show the CNIC thumbnails / View CNIC button");
  assert.ok(/fillCnicPics\(\)/.test(wait), "loadWait() must fill the thumbnails it just rendered");
});

test("removing a member from a team never deletes their CNIC pictures", () => {
  // the adjustment engine closes the membership and changes status only
  const sql = ["0014_phase1_staff_banking_adjustments.sql", "0013_staff_hierarchy.sql"]
    .map(f => fs.readFileSync(path.join(ROOT, "supabase/migrations", f), "utf8")).join("\n");
  const adjust = sql.slice(sql.indexOf("create or replace function adjust_team_member("));
  assert.ok(!/cnic_pic/.test(adjust), "adjust_team_member() must not touch the CNIC picture columns");
  const cascade = sql.slice(sql.indexOf("create or replace function staff_deactivate_cascade()"));
  assert.ok(!/cnic_pic/.test(cascade.slice(0, cascade.indexOf("end $$;") + 6)),
    "staff_deactivate_cascade() must not touch the CNIC picture columns");
  // and the only place that removes the files is an explicit person delete
  const staff = read("pages/staff.html");
  const removes = [...staff.matchAll(/"staff-documents"\)\.remove\(/g)].length;
  assert.ok(removes <= 4, "unexpected number of storage removals in staff.html");
  assert.ok(
    /removeFilesIfUnused\(\[who\.cnic_pic_front_path, who\.cnic_pic_back_path, who\.area_map_path\]\)/.test(staff) ||
    /removeFilesIfUnused\(\[s\.cnic_pic_front_path, s\.cnic_pic_back_path, s\.area_map_path\]\)/.test(staff),
    "picture files are removed with the person record, through removeFilesIfUnused()");
});

test("the legacy .app-shell re-theme does not break the modern .ds-shell layout", () => {
  const css = fs.readFileSync(path.join(ROOT, "assets/css/app.css"), "utf8");
  // Every page has <div class="app-shell ds-shell">. If .app-shell declares display:block for
  // that element it has the same specificity as .ds-shell and, being later in the file, wins —
  // the shell stops being a flex row and the sidebar/main stack vertically (mobile screenshot).
  const legacy = [...css.matchAll(/^\.app-shell[^{]*\{([^}]*)\}/gm)];
  assert.ok(legacy.length > 0, ".app-shell should still style legacy pages");
  for (const m of legacy) {
    const sel = m[0].slice(0, m[0].indexOf("{"));
    if (/display\s*:\s*block/.test(m[1])) {
      assert.ok(/:not\(\.ds-shell\)/.test(sel),
        "a .app-shell rule that sets display must be scoped with :not(.ds-shell) — otherwise it overrides .ds-shell on every page");
    }
  }
  // and the shell really is a flex row
  assert.ok(/\.ds-shell\s*\{\s*display:\s*flex/.test(css), ".ds-shell must be the flex shell");
});

test("the sidebar rail hides the group-button labels too, not only the link labels", () => {
  const css = fs.readFileSync(path.join(ROOT, "assets/css/app.css"), "utf8");
  const nav = fs.readFileSync(path.join(ROOT, "assets/js/nav.js"), "utf8");
  // group rows are <button class="ds-navbtn"><i/><span class="ds-lbl">…</span></button>
  // the label sits on the next template line, so allow any whitespace between them
  assert.ok(/class="ds-navbtn[\s\S]{0,400}?<span class="ds-lbl">/.test(nav),
    "group rows keep their label inside a <span class=ds-lbl> child of the button");
  // so any rule that collapses the sidebar to icons must match the button label as well
  // only look at rail rules that hide the link labels — those must hide the button label too
  const collapseRules = [...css.matchAll(/\.ds-side\.is-rail[^{]*\{[^}]*display:\s*none/g)]
    .map(m => m[0].slice(0, m[0].indexOf("{")))
    .filter(sel => /a\s*>\s*span\.ds-lbl/.test(sel));
  assert.ok(collapseRules.length > 0, "the rail label-collapse rule is missing");
  for (const sel of collapseRules) {
    assert.ok(/button\.ds-navbtn\s*>\s*span\.ds-lbl/.test(sel),
      "a rail rule hides link labels but not the <button class=ds-navbtn> label: " + sel.slice(0, 120));
  }
  // and the <=1024px block must do the same
  const mq = css.slice(css.indexOf("@media (max-width: 1024px)"), css.indexOf("@media (max-width: 720px)"));
  assert.ok(/\.ds-nav button\.ds-navbtn > span\.ds-lbl/.test(mq),
    "the <=1024px sidebar rule must hide the group-button labels as well");
});

test("the phone bottom bar keeps its group labels visible", () => {
  const css = fs.readFileSync(path.join(ROOT, "assets/css/app.css"), "utf8");
  const mq = css.slice(css.indexOf("@media (max-width: 720px)"));
  assert.ok(/\.ds-nav button\.ds-navbtn > span\.ds-lbl\s*\{\s*display:\s*block/.test(mq.slice(0, mq.indexOf("@media (max-width: 640px)"))),
    "the <=720px bottom bar must re-show the group-button labels it inherits hidden from the <=1024px rule");
});

test("a login_disabled account is signed out and loses its database access", () => {
  // DB side: the access helpers must treat a disabled profile like a missing one
  const mig = fs.readFileSync(path.join(ROOT, "supabase/migrations/0047_enforce_login_disabled.sql"), "utf8");
  assert.ok(/app_user_role[\s\S]{0,300}not coalesce\(login_disabled, false\)/.test(mig),
    "app_user_role() must return NULL for a disabled profile");
  assert.ok(/user_scope_uc_ids[\s\S]{0,400}coalesce\(r\.login_disabled, false\)/.test(mig),
    "user_scope_uc_ids() must return no rows for a disabled profile");
  assert.ok(/team_member/.test(mig), "user_scope_uc_ids() must keep its team_member branch");
  // Client side: requireAuth() must read the flag and sign the account out
  const js = fs.readFileSync(path.join(ROOT, "assets/js/supabaseClient.js"), "utf8");
  assert.ok(/must_change_password, login_disabled/.test(js), "loadCurrentProfile() must select login_disabled");
  assert.ok(/profile\.login_disabled\)\s*\{\s*\n?\s*await signOut\(\)/.test(js),
    "requireAuth() must sign out a disabled account");
});

test("the context bar tells the pages when it auto-picks a campaign", () => {
  // Regression: buildBar() assigned state.campaignId directly instead of calling set(), so
  // pages that wait on PDC.onChange() stayed on "Select a campaign above" whenever the user
  // had not touched the picker yet (i.e. on every fresh visit).
  const js = fs.readFileSync(path.join(ROOT, "assets/js/context.js"), "utf8");
  const start = js.indexOf("async function buildBar");
  const bar = js.slice(start, js.indexOf("\n  }", js.indexOf("paintSideCamp(camp, nDays)", start)));
  assert.ok(/autoPicked/.test(bar), "buildBar() must remember that it auto-picked a campaign");
  assert.ok(/listeners\.forEach/.test(bar), "buildBar() must notify PDC.onChange() listeners after auto-picking");
  assert.ok(/pushUrl\(\)/.test(bar), "the auto-picked campaign must be written to the URL too");
});

test("creating a campaign for a union council outside the user's scope explains itself", () => {
  // campaigns_insert's policy requires uc_id in user_scope_uc_ids(). ensureUnionCouncil()
  // creates a district/tehsil/UC row when the name is new, so a UCMO or AIC typing a new UC
  // name got a stray UC row and then a raw "violates row-level security policy" error.
  const page = read("pages/campaigns.html");
  const crud = read("assets/js/crud.js");
  assert.ok(/async function myScopeUcIds/.test(crud), "crud.js must expose myScopeUcIds()");
  assert.ok(/async function findUnionCouncil/.test(crud), "crud.js must expose findUnionCouncil()");
  assert.ok(/rpc\("user_scope_uc_ids"\)/.test(crud), "myScopeUcIds() must read user_scope_uc_ids");
  const submit = page.slice(page.indexOf('addEventListener("submit"'), page.indexOf("saveVitAnswer(data.id"));
  assert.ok(/findUnionCouncil\(/.test(submit), "the campaign form must look the UC up before writing");
  assert.ok(/is not one of your union councils/.test(submit), "it must say plainly that the UC is not theirs");
  assert.ok(/row-level security/i.test(submit), "a raw RLS error on the insert must be translated too");
});

test("audit_trigger_fn() works on the tables that have no id column", () => {
  // 0046 added the audit trigger to banks (keyed on `code`) and uc_plans (keyed on `uc_id`),
  // but the function read new.id — so every write to those two tables failed with
  // 'record "new" has no field "id"'. 0049 fixes it by reading the key out of the row's JSON.
  const mig = fs.readFileSync(path.join(ROOT, "supabase/migrations/0049_audit_trigger_tables_without_id.sql"), "utf8");
  assert.ok(/to_jsonb\(new\) ->> 'id'/.test(mig), "the fix must read id from the row's JSON, not new.id directly");
  assert.ok(!/values \(actor, 'insert', tg_table_name, new\.id/.test(mig), "it must not reference new.id directly");
});

test("each open campaign has its own End campaign button", () => {
  const page = read("pages/campaigns.html");
  assert.ok(/function endCampaign\(/.test(page), "campaigns.html must define endCampaign()");
  // the row action is only rendered while the campaign is not already ended
  assert.ok(/c\.status === "closed" \? "" : `[^`]*End campaign/.test(page),
    "the End campaign button must not be shown for a campaign that is already ended");
  assert.ok(/onclick="endCampaign\('\$\{c\.id\}'\)"/.test(page), "the list row must call endCampaign with the campaign id");
  // the database refuses to close while the Missed Children Report is pending; say so plainly
  assert.ok(/Missed Children Report/i.test(page.slice(page.indexOf("function endCampaign"), page.indexOf("async function openCampaign"))),
    "endCampaign() must explain the pending-Missed-Children refusal");
  // and it must confirm before writing
  const fn = page.slice(page.indexOf("function endCampaign"), page.indexOf("async function openCampaign"));
  assert.ok(/UI\.confirm/.test(fn) && /status: "closed"/.test(fn), "endCampaign() must confirm before it writes the status");
  assert.ok(fn.indexOf("UI.confirm") < fn.indexOf('status: "closed"'), "the confirm must come before the write");
});

test("creating a campaign offers to end the previous one", () => {
  const page = read("pages/campaigns.html");
  const submit = page.slice(page.indexOf('addEventListener("submit"'), page.indexOf("async function endCampaign"));
  assert.ok(/End the previous campaign\?/.test(submit), "the create flow must ask about campaigns still open");
  assert.ok(/neq\("status", "closed"\)/.test(submit), "it must only consider campaigns that are not already ended");
  assert.ok(/status: "closed"/.test(submit), "confirming must mark them closed");
  assert.ok(/refused\.length/.test(submit), "a campaign the database refuses must be reported, not silently skipped");
});

test("an administrator can end a campaign whose Missed Children Report is pending", () => {
  // Only one or two Area Incharges use the system, so the missed-children report cannot
  // always be finished and the campaign could never be closed. Migration 0050 lets an
  // administrator through; nobody else gets past the guard.
  const mig = fs.readFileSync(path.join(ROOT, "supabase/migrations/0050_admin_can_end_campaign.sql"), "utf8");
  const fn = mig.slice(mig.indexOf("create or replace function public.campaign_closure_guard"));
  assert.ok(/if app_user_role\(\) = 'admin' then\s*return new;/.test(fn),
    "campaign_closure_guard() must let an administrator through");
  assert.ok(/new\.missed_children_status = 'pending'/.test(fn),
    "the pending-report refusal must still exist for everyone else");
  assert.ok(!/can_manage\(\)/.test(fn),
    "the exemption must be admin-only, not every can_manage() role");

  const page = read("pages/campaigns.html");
  const endFn = page.slice(page.indexOf("async function endCampaign"), page.indexOf("async function openCampaign"));
  assert.ok(/As an administrator you can end it anyway/.test(endFn),
    "an admin must be told they can end it while the report is pending");
  assert.ok(/only an administrator can end a campaign without it/.test(endFn),
    "a non-admin must be told the override is not theirs");
  assert.ok(/loadCurrentProfile\(\)/.test(endFn), "endCampaign() must read the signed-in role");
});

test("a campaign in Planning can be started from its own row or the hub", () => {
  // The pages pick the first campaign whose status is not 'closed' as "the running campaign",
  // but nothing in the UI could ever move a campaign out of Planning.
  const page = read("pages/campaigns.html");
  assert.ok(/async function startCampaign\(/.test(page), "campaigns.html must define startCampaign()");
  assert.ok(/c\.status === "planning" \? `[^`]*Start campaign/.test(page),
    "the hub must offer Start campaign only while the campaign is in Planning");
  assert.ok(/c\.status === "planning" \? `[^`]*Start<\/button>` : ""\}/.test(page),
    "the list row must offer Start only while the campaign is in Planning");
  assert.ok(/onclick="startCampaign\('\$\{c\.id\}'\)"/.test(page), "the row must call startCampaign with the campaign id");

  const fn = page.slice(page.indexOf("async function startCampaign"), page.indexOf("async function startCampaign") + 2200);
  assert.ok(/status: "active"/.test(fn), "starting a campaign sets status active");
  assert.ok(/UI\.confirm/.test(fn) && fn.indexOf("UI.confirm") < fn.indexOf('status: "active"'),
    "it must confirm before it writes");
  assert.ok(!/status: "closed"/.test(fn), "startCampaign must not touch closure");
  // the endCampaign test slices run to openCampaign — startCampaign is declared after it on purpose
  assert.ok(page.indexOf("async function openCampaign") < page.indexOf("async function startCampaign"),
    "startCampaign() must be declared after openCampaign() so the endCampaign() slice stays intact");
});

test("the dashboard shows roster health, counting real gaps instead of hiding them", () => {
  // 45 of 66 active team members have no CNIC picture and 5 AICs have no area map (live DB,
  // 2026-12-31). Nothing showed that. Read-only, scope-filtered through user_scope_uc_ids() so
  // no new SQL function or RLS change is needed.
  const page = read("dashboard.html");
  assert.ok(/async function loadRosterHealth\(/.test(page), "dashboard.html must define loadRosterHealth()");
  assert.ok(/id="healthCards"/.test(page) && /id="healthSection" hidden/.test(page),
    "the health section must exist and start hidden, so a failed read cannot show an empty card");
  assert.ok(/rpc\("user_scope_uc_ids"\)/.test(page),
    "it must scope the staff read through user_scope_uc_ids() — crud.js is not loaded on this page");
  assert.ok(/cnic_pic_front_path/.test(page) && /cnic_pic_back_path/.test(page),
    "a person is only complete with BOTH pictures");
  assert.ok(/cnic_expiry/.test(page) && /cnic_lifetime/.test(page), "a lifetime CNIC must not be counted as expiring");
  assert.ok(/area_map_path/.test(page), "AICs without an area map must be counted");
  assert.ok(/a health card must never break the dashboard/.test(page), "the section must be hidden on any error");
  assert.ok(/loadRosterHealth\(\)/.test(page.slice(page.indexOf("Promise.all([loadTodo()"))),
    "it must be loaded with the other dashboard cards");
});

test("Accounts can list the people whose CNIC picture is missing", () => {
  const page = read("pages/accounts.html");
  assert.ok(/id="picSel"/.test(page), "Accounts needs a CNIC-pictures filter");
  assert.ok(/<option value="missing">No picture on file<\/option>/.test(page), "it must offer a no-picture-on-file option");
  assert.ok(/cnic_pic_front_path/.test(page) && /cnic_pic_back_path/.test(page),
    "the filter must read the actual picture columns");
  assert.ok(/picMissing: !s\.cnic_pic_front_path \|\| !s\.cnic_pic_back_path/.test(page),
    "either picture missing counts as incomplete");
  assert.ok(/pics === "missing" \? p\.picMissing : !p\.picMissing/.test(page), "the filter must be applied in draw()");
  assert.ok(/No picture/.test(page), "the row itself must show the gap, not only the filter");
  /* The pictures are not available and will not be provided, so the app records the fact and
     stops asking for them: no "not uploaded yet" nagging, no warning colour, no "still to
     complete" on the dashboard. The database does not block a picture-less placement
     (migration 0023), so nothing is actually stuck. */
  for (const f of ["dashboard.html", "pages/staff.html", "pages/pdf-downloads.html"]) {
    const src = read(f);
    // "not uploaded yet" for the *CNIC pictures* is the nagging wording that is gone; the two
    // area-map inputs still legitimately say "Not uploaded yet" until a map is added.
    assert.ok(!/CNIC[^`"]{0,40}not uploaded/i.test(src), f + " must not nag about CNIC pictures");
    assert.ok(!/picture not uploaded/i.test(src), f + " must say 'not available', not 'not uploaded'");
    assert.ok(!/still to complete/.test(src), f + " must not call the gap an unfinished task");
  }
  assert.ok(/picture not available/.test(read("assets/js/cnicpdf.js")),
    "the CNIC PDF placeholder must read 'picture not available'");
  assert.ok(/\["kindSel", "stSel", "picSel"\]/.test(page), "changing the picture filter must redraw the table");
});

test("team-targets carries the breadcrumb the other deep pages have", () => {
  const page = read("pages/team-targets.html");
  assert.ok(/<div class="ds-contextline" id="crumb"><\/div>/.test(page), "team-targets must have the breadcrumb mount");
  assert.ok(/PDC\.crumb\(\[/.test(page), "it must fill the breadcrumb through context.js, like reporting.html");
  assert.ok(/href: "campaigns\.html"/.test(page), "the campaign crumb must link back to Campaigns");
  assert.ok(/async function paintCrumb\(/.test(page) && /await paintCrumb\(campaignId\)/.test(page),
    "it must be repainted for the selected campaign");
});

test("the plan questionnaire asks one team at a time in plain words", () => {
  const page = read("pages/plan-setup.html");
  // A guided wizard replaces the wall of every team's card: one team, Back/Next, a dot per team,
  // and a deliberate "show all" escape hatch for anyone who wants the old full list.
  assert.ok(/id="wizard"/.test(page), "the questionnaire must have a wizard mount");
  assert.ok(/id="showAll"/.test(page), "there must be a way to see every team at once");
  assert.ok(/function drawWizard\(/.test(page) && /class="wdot/.test(page), "one team at a time, with a dot per team");
  assert.ok(/id="wPrev"/.test(page) && /id="wNext"/.test(page), "Back / Next between teams");
  assert.ok(/WI\.i = firstPending\(teamList\(\)\)/.test(page), "it must open on the first team that still needs answers");
  // the questions are in plain language, and the summary no longer needs a table read
  assert.ok(/Did this team visit an MMP/.test(page), "the MMP question must be plain words");
  assert.ok(/Did this team cover any school\?/.test(page), "the school question must be plain words");
  assert.ok(/Check and confirm/.test(page) && !/Review and confirm/.test(page), "the final step says check, not review a table");
  assert.ok(/class="rline"/.test(page), "the summary is a few lines, not a nested table");
  // answers still save through the same form contract the gate and the 2A forms read
  assert.ok(/FS\.draft\(B, "plan_setup"/.test(page) && /persist\("plan_setup"/.test(page),
    "the guided flow must keep writing plan_setup through FS");
});
