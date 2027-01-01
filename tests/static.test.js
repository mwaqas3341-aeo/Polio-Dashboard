// Static checks that do not need a browser or a database: every page's inline JavaScript
// parses, every local asset/script/link points at a file that exists, third-party scripts are
// pinned with an integrity hash, and known XSS holes (unescaped API data in innerHTML) stay shut.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { ROOT, inlineScripts } = require("./helpers");

const htmlFiles = () => {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith(".") || e.name === "node_modules" || e.name === "supabase") continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".html")) out.push(path.relative(ROOT, p));
    }
  };
  walk(ROOT);
  return out;
};

test("every inline <script> parses as JavaScript", () => {
  const bad = [];
  for (const f of htmlFiles()) {
    inlineScripts(f).forEach((code, i) => {
      try { new vm.Script(code, { filename: `${f}#inline${i + 1}` }); }
      catch (e) { bad.push(`${f} inline#${i + 1}: ${e.message}`); }
    });
  }
  assert.deepEqual(bad, []);
});

test("every local asset referenced by a page exists", () => {
  const missing = [];
  for (const f of htmlFiles()) {
    const html = fs.readFileSync(path.join(ROOT, f), "utf8");
    const dir = path.dirname(path.join(ROOT, f));
    const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map(m => m[1]);
    for (const ref of refs) {
      if (/^(https?:)?\/\/|^#|^mailto:|^data:/.test(ref)) continue;
      if (ref.includes("${") || ref.includes("<%")) continue;   // value is built at runtime in JS
      const clean = ref.split("?")[0].split("#")[0];
      if (!clean) continue;
      if (!fs.existsSync(path.resolve(dir, clean))) missing.push(`${f} -> ${ref}`);
    }
  }
  assert.deepEqual(missing, []);
});

test("a CDN script URL points at a real file, not a package root (jsDelivr adds a banner to those and the SRI hash then blocks the script)", () => {
  // https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.121.0 serves a generated banner comment
  // ("Do NOT use SRI with dynamically generated files") before the library, so the bytes the
  // browser receives never match the hash in the integrity attribute and the script is blocked.
  // Pin the file itself: .../@supabase/supabase-js@2.121.0/dist/umd/supabase.js
  const problems = [];
  for (const f of htmlFiles()) {
    const html = fs.readFileSync(path.join(ROOT, f), "utf8");
    for (const tag of html.match(/<script[^>]+src="https:\/\/cdn\.jsdelivr\.net\/npm\/[^"]+"[^>]*>/g) || []) {
      const url = tag.match(/src="([^"]+)"/)[1].replace(/^https:\/\/cdn\.jsdelivr\.net\/npm\//, "").split("?")[0];
      // <pkg>@<version> with nothing after the version = package root (dynamic entry point)
      const afterVersion = url.replace(/^(@[^/]+\/)?[^@]+@[^/]+/, "");
      if (!afterVersion || afterVersion === "/") problems.push(`${f}: CDN url has no file path — ${url}`);
      else if (!/\.[a-z0-9]+$/i.test(afterVersion)) problems.push(`${f}: CDN url does not end at a file — ${url}`);
    }
  }
  assert.deepEqual(problems, []);
});

test("third-party scripts are pinned to an exact version and carry an SRI hash", () => {
  const problems = [];
  for (const f of htmlFiles()) {
    const html = fs.readFileSync(path.join(ROOT, f), "utf8");
    for (const tag of html.match(/<script[^>]+src="https:\/\/[^"]+"[^>]*>/g) || []) {
      if (!/@\d+\.\d+\.\d+/.test(tag)) problems.push(`${f}: not pinned to an exact version — ${tag}`);
      if (!/integrity="sha384-/.test(tag)) problems.push(`${f}: no integrity hash — ${tag}`);
    }
    if (/cdnjs\.cloudflare\.com/.test(html)) problems.push(`${f}: still loads from cdnjs`);
  }
  assert.deepEqual(problems, []);
});

test("shared script query string is the same across the repo", () => {
  // A bumped ?v= on some pages but not others leaves an old script cached for those users.
  const versions = new Map();
  for (const f of htmlFiles()) {
    const html = fs.readFileSync(path.join(ROOT, f), "utf8");
    for (const m of html.matchAll(/(?:assets\/(?:js|css)\/[\w.-]+)"?\?v=(\w+)/g)) {
      const v = m[1];
      versions.set(v, (versions.get(v) || 0) + 1);
    }
  }
  assert.equal(versions.size, 1, `more than one asset version in use: ${[...versions].map(([v, n]) => `${v} (${n})`).join(", ")}`);
});

test("no unescaped API text is written straight into innerHTML", () => {
  // Regression guards for the pages that interpolated database values (names, addresses, error
  // messages) into innerHTML without escaping them.
  const rules = [
    ["pages/mmp.html", /\$\{\s*r\.full_name\s*\}/],
    ["pages/mmp.html", /\$\{\s*r\.cnic\s*\}/],
    ["pages/mmp.html", /\$\{\s*error\.message\s*\}/],
    ["pages/households.html", /\$\{\s*r\.head_of_family\s*\}/],
    ["pages/missed-children.html", /\$\{\s*r\.child_name\s*\}/],
    ["pages/schools.html", /\$\{\s*s\.name\s*\}/],
    ["pages/audit-log.html", /\$\{\s*r\.table_name\s*\}/],
    ["dashboard.html", /\$\{\s*c\.name\s*\}/],
  ];
  const hits = [];
  for (const [f, re] of rules) {
    if (re.test(fs.readFileSync(path.join(ROOT, f), "utf8"))) hits.push(`${f} matches ${re}`);
  }
  assert.deepEqual(hits, []);
});

test("pages that render database rows through innerHTML load validators.js (or define esc locally)", () => {
  // Every page that builds HTML from API data must have the shared esc() available.
  const pages = fs.readdirSync(path.join(ROOT, "pages")).filter(f => f.endsWith(".html")).map(f => `pages/${f}`);
  pages.push("dashboard.html", "index.html", "setup-profile.html");
  const missing = [];
  for (const f of pages) {
    const html = fs.readFileSync(path.join(ROOT, f), "utf8");
    if (!/innerHTML\s*=\s*`[^`]*\$\{/.test(html)) continue;       // page never builds HTML from data
    if (/http-equiv="refresh"/.test(html)) continue;                 // redirect stub
    if (!/(const|let|function)\s+esc\b/.test(html) && !/validators\.js\?v=/.test(html) && !/FS\.esc|\.esc\(/.test(html)) missing.push(`${f}: no esc() and no validators.js`);
  }
  assert.deepEqual(missing, []);
});

test("no redirect stub is left in pages/ (the eight old aliases were retired)", () => {
  // UI-UX-PLAN.md §3.2: the eight redirect stubs (teams, daily-reports, two-a-form, cnic-lists,
  // staff-pdf, ddm-cards, payments, uc-package) were deleted once the menu stopped linking them.
  const stubs = fs.readdirSync(path.join(ROOT, "pages")).filter(f => f.endsWith(".html"))
    .map(f => `pages/${f}`).filter(f => /http-equiv="refresh"/.test(fs.readFileSync(path.join(ROOT, f), "utf8")));
  assert.deepEqual(stubs, [], "a redirect stub came back — link the destination directly instead");
});

test("no inline event handler interpolates a value without escaping it", () => {
  // Guard against re-introducing onclick="open('${row.name}')" — a name with an apostrophe would
  // break out of the string. Values may only be interpolated through esc()/escH() or be a number.
  const bad = [];
  for (const f of htmlFiles()) {
    const html = fs.readFileSync(path.join(ROOT, f), "utf8");
    for (const m of html.matchAll(/on(?:click|change|input)="([^"]*)"/g)) {
      for (const expr of m[1].matchAll(/\$\{([^}]*)\}/g)) {
        const e = expr[1].trim();
        // safe: escaped through esc()/escH(), a literal number, a database id (uuid), or a
        // hand-built counter variable such as ${d}/${n}/${k}
        const safe = /^esc[H]?\(/.test(e) || /^Number\(/.test(e) || /^\d+$/.test(e) || /\.id$/.test(e) ||
                     /^team_no$/.test(e) || /^[dnk]$/.test(e) || /\.length$/.test(e) || /^id$/.test(e);
        if (!safe) bad.push(`${f}: ${m[0].slice(0, 100)}`);
      }
    }
  }
  assert.deepEqual(bad, []);
});

test("migration 0046 keeps the live team_members_guard and operational_plans_biu checks", () => {
  // 0046 was authored with reconstructed function bodies that were OLDER than production:
  // they had lost the team capacity / inactive-staff / duplicate-member checks and the
  // submitted_at stamp. Applying that draft would have let one person join two teams and
  // would have rejected every transfer between Area Incharges. Keep the live bodies.
  const sql = fs.readFileSync(path.join(ROOT, "supabase/migrations/0046_hardening_access_audit_days.sql"), "utf8");
  const guard = sql.slice(sql.indexOf("create or replace function team_members_guard()"), sql.indexOf("create or replace function team_members_guard()") + 2500);
  for (const needle of ["n >= 2", "Inactive staff cannot be placed on a team",
                        "already an active member of another team",
                        "update staff set aic_staff_id = t.aic_staff_id"]) {
    assert.ok(guard.includes(needle), `team_members_guard() lost: ${needle}`);
  }
  const biu = sql.slice(sql.indexOf("operational_plans_biu()"));
  for (const needle of ["new.submitted_at := now()", "new.submitted_by := auth.uid()",
                        "new.submitted_at := null", "team_day_maps"]) {
    assert.ok(biu.includes(needle), `operational_plans_biu() lost: ${needle}`);
  }
});

test("migration 0046 has the missed-children write policies, audit triggers and day limits", () => {
  const sql = fs.readFileSync(path.join(ROOT, "supabase/migrations/0046_hardening_access_audit_days.sql"), "utf8");
  for (const p of ["mcc_insert", "mcc_update", "mcc_delete"]) assert.ok(new RegExp(`create policy ${p} `).test(sql), `missing policy ${p}`);
  for (const t of ["team_day_maps", "operational_day_maps", "campaign_roster_snapshots", "staff_adjustment_history", "profiles"]) {
    assert.ok(sql.includes(`'${t}'`), `audit trigger list should include ${t}`);
  }
  for (const t of ["operational_plans", "operational_day_maps", "fixed_transit_plans", "campaigns"]) {
    assert.ok(new RegExp(`${t}[\\s\\S]{0,80}campaign_day between 1 and 7|${t}[\\s\\S]{0,120}total_days between 1 and 7`).test(sql),
      `day limit for ${t} should be 1..7`);
  }
});

test("the retired style.css is loaded by no page, and app.css still brings the icon font", () => {
  // style.css (the old design system) was removed from all 28 pages on 2026-12-31. Two things it
  // carried were NOT in app.css and would have gone with it silently:
  //   • the Bootstrap Icons @import — every page uses <i class="bi bi-..."> (86 glyphs);
  //   • the body.embed rules that hide the sidebar inside the PDF Downloads frame.
  const stillLinked = htmlFiles().filter(f => /href="[^"]*style\.css/.test(fs.readFileSync(path.join(ROOT, f), "utf8")));
  assert.deepEqual(stillLinked, [], "no page may load the retired style.css again");

  const app = fs.readFileSync(path.join(ROOT, "assets/css/app.css"), "utf8");
  assert.ok(/bootstrap-icons@1\.10\.5\/font\/bootstrap-icons\.css/.test(app),
    "app.css must import Bootstrap Icons or all 86 icons render as empty boxes");
  assert.ok(/body\.embed\s+\.ds-side/.test(app), "app.css must hide the sidebar for embedded pages");
  assert.equal(fs.existsSync(path.join(ROOT, "assets/css/style.css")), false, "style.css should be deleted, not just unlinked");
});

test("every page preconnects to the CDN before it asks for the library", () => {
  // First paint waited on cdn.jsdelivr.net: the browser could not start the connection until it
  // had parsed the <script> further down the head.
  const problems = [];
  for (const f of htmlFiles()) {
    const html = fs.readFileSync(path.join(ROOT, f), "utf8");
    if (!/cdn\.jsdelivr\.net/.test(html)) continue;
    const pre = html.indexOf('rel="preconnect" href="https://cdn.jsdelivr.net"');
    const cdn = html.indexOf("https://cdn.jsdelivr.net/npm/");
    if (pre < 0) problems.push(`${f}: no preconnect to cdn.jsdelivr.net`);
    else if (cdn >= 0 && pre > cdn) problems.push(`${f}: preconnect comes after the request`);
  }
  assert.deepEqual(problems, []);
});

test("compact buttons keep a 44px touch target without a busy spinner collision", () => {
  // UI-UX-PLAN.md § 3.4: 32–34px icon buttons are below the 44px target. The hit area is a
  // pseudo-element, so it must not share ::after with the aria-busy spinner.
  const css = fs.readFileSync(path.join(ROOT, "assets/css/app.css"), "utf8");
  assert.ok(/\.ds-btn--sm:not\(\[aria-busy="true"\]\)::after\s*\{[^}]*inset: -7px 0/.test(css),
    ".ds-btn--sm needs a 44px hit area (30 + 7 + 7)");
  assert.ok(/\.ds-btn--icon:not\(\[aria-busy="true"\]\)::after\s*\{[^}]*inset: -6px/.test(css),
    ".ds-btn--icon needs a 44px hit area (32 + 6 + 6)");
  assert.ok(/\.ds-btn\[aria-busy="true"\]::before\s*\{/.test(css),
    "the busy spinner must move to ::before so it cannot overwrite the hit area");
  assert.ok(!/\.ds-btn\[aria-busy="true"\]::after\s*\{/.test(css),
    "no aria-busy spinner may be declared on ::after any more");
});
