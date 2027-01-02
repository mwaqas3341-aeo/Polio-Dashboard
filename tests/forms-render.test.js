// Renderer behaviour for the official forms (assets/js/forms.js), loaded in a
// vm sandbox with stubbed browser/DB globals — the renderers are pure given a
// B object, so they can be checked in node without a browser or database.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { ROOT } = require("./helpers");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");

function loadFS(extra = {}) {
  const src = read("assets/js/forms.js");
  const ctx = {
    console,
    supabaseClient: { from() { throw new Error("no db in test"); }, storage: { from() { throw new Error("no storage in test"); } } },
    ...extra,
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(src + "\n;globalThis.FS = FS;", ctx);
  return ctx.FS;
}
const FS = loadFS();

function makeB() {
  const aic = { id: "a1", aic_no: 3, full_name: "Hafeez Ul Qamar" };
  const B = {
    campaign: { id: "c1", name: "NID Dec 2026", total_days: 3, catchup_days: 2, start_date: "2026-12-01", campaign_type: "NID" },
    geo: { uc: "Fateh Pur", tehsil: "Karor", district: "Layyah" },
    ucmo: { full_name: "UCMO Sahib" },
    aics: [aic],
    teams: [
      { id: "t1", team_no: "15", team_type: "mobile", aic_staff_id: "a1", workers: [{ member_no: 1, member_role: "leader", active: true, staff: { full_name: "Lead One" } }] },
      { id: "t2", team_no: "16", team_type: "mobile", aic_staff_id: "a1", workers: [] },
    ],
    plans: [{ team_id: "t1", campaign_day: 1, total_households: 10, children_households_1_5: 20, children_under_1: 5, school_children: 0, mmp_children: 0, total_children: 25, required_doses: 27.75 }],
    ft: [], figs: new Map(), forms: {}, dayMaps: [], mmpRows: [], missed: [], targets: [],
    reports: [{ team_no: "15", campaign_day: 1, is_catchup: false, children_vaccinated_first_visit: 12, households_visited: 9 }],
    formula: { doses_per_child: 1.11 },
  };
  return { B, aic };
}

test("printed 2A marks a team with no report as (not reported) with em-dashes, never zeros", () => {
  const { B, aic } = makeB();
  const html = FS.render2AOfficial(B, aic, 1, false);
  assert.equal((html.match(/class="notrep"/g) || []).length, 1, "exactly the unreported team gets the notrep row");
  assert.equal((html.match(/\(not reported\)/g) || []).length, 1);
  assert.ok(html.includes("<td>12</td>"), "the reported team's real figure still prints");
  assert.ok(html.includes("<td>—</td>"), "unreported cells are em-dashes");
  assert.ok(html.includes("<th>Remaining</th>"), "vaccine summary column is Remaining (received - used), not Returned");
  assert.ok(!html.includes("<th>Given</th><th>Used</th><th>Returned</th>"), "the mislabelled Returned header is gone");
});

test("printed 2B marks an AIC with no reports the same way", () => {
  const { B } = makeB();
  B.aics.push({ id: "a2", aic_no: 4, full_name: "No Reports Yet" });
  const html = FS.render2B(B, 1, false);
  assert.ok(html.includes("(not reported)"), "the report-less AIC is marked");
  assert.ok(html.includes("<td>—</td>"), "its cells are em-dashes");
  assert.ok(html.includes("<td>12</td>"), "the reporting AIC's figure still prints");
});

test("desk review no longer auto-passes the supervision-plan indicators", () => {
  const { B, aic } = makeB();
  const A = FS.deskAuto(B, aic, B.teams[0]);
  assert.deepEqual([A[30], A[31], A[32]], ["", "", ""], "indicators 31-33 stay blank for the reviewer instead of defaulting to pass");
});

test("FS.imgData downscales large photos to a 2000px JPEG but keeps small pictures byte-for-byte", async () => {
  const canvases = [];
  const ctxFor = (w, h) => ({
    supabaseClient: { storage: { from: () => ({ createSignedUrl: async () => ({ data: { signedUrl: "https://x.test/m.jpg" } }) }) } },
    fetch: async () => ({ ok: true, blob: async () => ({ type: "image/jpeg" }) }),
    createImageBitmap: async () => ({ width: w, height: h, close() {} }),
    document: {
      createElement: () => {
        const c = { width: 0, height: 0, getContext: () => ({ fillRect() {}, drawImage() {} }), toDataURL: (m) => "data:" + m + ";base64,FAKE" };
        canvases.push(c); return c;
      },
    },
    FileReader: class { readAsDataURL() { this.result = "data:original-bytes"; this.onload(); } },
  });
  const big = await loadFS(ctxFor(4000, 3000)).imgData("operational-plans", "m.jpg");
  assert.equal(big, "data:image/jpeg;base64,FAKE", "a large photo is re-encoded as a capped JPEG");
  assert.deepEqual([canvases[0].width, canvases[0].height], [2000, 1500], "long edge capped at 2000px, aspect kept");
  const small = await loadFS(ctxFor(800, 600)).imgData("operational-plans", "m.jpg");
  assert.equal(small, "data:original-bytes", "a small photo keeps its original bytes");
});

test("Phase A pins: load failures throw, saves are concurrency-checked, print paths are honest", () => {
  const forms = read("assets/js/forms.js");
  assert.ok(forms.includes("nothing was drawn from an incomplete load"), "loadBase throws on critical-table failures instead of printing zeros");
  assert.ok(forms.includes('q.eq("updated_at", ex.updated_at)'), "saveForm checks updated_at (optimistic concurrency)");
  assert.ok(forms.includes("changed elsewhere since you loaded it"), "a concurrent save is reported instead of silently overwriting");
  const pdfx = read("assets/js/pdfx.js");
  assert.ok(pdfx.includes("checkPages") && pdfx.includes("Math.ceil(pdf.numPages / 2)"), "verify samples first/middle/last pages, not just page 1");
  assert.ok(pdfx.includes("part.loadImage"), "assemble fetches lazy map pictures one at a time");
  const pdl = read("pages/pdf-downloads.html");
  assert.ok(pdl.includes("FS.nCatch(B)") && !pdl.includes("d <= 3; d++") , "2A catch-up printing follows the campaign's catch-up day count");
  const nav = read("assets/js/nav.js");
  assert.ok(nav.includes("Gate the campaign actually selected"), "the plan gate evaluates the selected campaign");
  const dl = read("pages/download-micro-plan.html");
  assert.ok(dl.includes("capsule question") && dl.includes("day plans submitted"), "download readiness shows questionnaire, capsule, plans and maps");
  assert.ok(dl.includes("loadImage: async"), "microplan PDF maps are fetched lazily per part");
  const mp = read("pages/microplan.html");
  assert.ok(mp.includes("figTimer = setTimeout(() => saveFigures(), 900)"), "microplan figures autosave (debounced) like the questionnaire");
});
