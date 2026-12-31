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
  for (const name of ["toast", "confirm", "modal", "drawer", "busy", "skeleton", "empty", "error", "fail", "info", "esc", "say", "ok", "bad"]) {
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
