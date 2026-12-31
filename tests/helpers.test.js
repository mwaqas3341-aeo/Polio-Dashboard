const test = require("node:test");
const assert = require("node:assert/strict");
const { definition, build } = require("./helpers");

// --- FS.dayDate: the campaign-day date must not move with the server's timezone -------------
// Regression: it used new Date("YYYY-MM-DDT00:00:00") (local midnight) and then .toISOString(),
// which printed the day before for every timezone east of UTC (Pakistan is UTC+5).
const dayDateCode = definition("assets/js/forms.js", /^FS\.dayDate = .*$/m);
const fmtCode = definition("assets/js/forms.js", /^FS\.fmtDate = .*$/m);
const { FS: D } = build(["FS"], `const E_ = (v) => String(v ?? "");\n${fmtCode}\n${dayDateCode}`);

test("FS.dayDate prints the correct date on day 1, 3 and a catch-up day", () => {
  const B = { campaign: { start_date: "2026-12-01" } };
  assert.equal(D.dayDate(B, 1), "01/12/2026");
  assert.equal(D.dayDate(B, 3), "03/12/2026");
  assert.equal(D.dayDate(B, 8), "08/12/2026");     // catch-up day of a 3-day campaign
});

test("FS.dayDate crosses a month and a year boundary", () => {
  assert.equal(D.dayDate({ campaign: { start_date: "2026-12-30" } }, 4), "02/01/2027");
});

test("FS.dayDate returns an empty string without a start date", () => {
  assert.equal(D.dayDate({ campaign: { start_date: null } }, 1), "");
});

// --- FS.rv: an explicitly stored 0 must not fall back to the legacy column -------------------
const legacyCode = definition("assets/js/forms.js", /^FS\.LEGACY = .*$/m);
const rvCode = definition("assets/js/forms.js", /^FS\.rv = .*$/m);
const { FS: R } = build(["FS"], `${legacyCode}\n${rvCode}`);

test("FS.rv keeps a stored zero instead of reading the legacy columns", () => {
  assert.equal(R.rv({ missed_na: 0, missed_children_under_12m: 4, missed_children_12_59m: 2 }, "missed_na"), 0);
});

test("FS.rv falls back to the legacy columns only when the column is missing", () => {
  assert.equal(R.rv({ missed_children_under_12m: 4, missed_children_12_59m: 2 }, "missed_na"), 6);
  assert.equal(R.rv({ hrmp_vaccinated: 7 }, "mmp_vaccinated"), 7);
  assert.equal(R.rv(null, "missed_na"), 0);
});

// --- FS.nDays / FS.nCatch stay inside the limits the UI offers ------------------------------
const nDaysCode = definition("assets/js/forms.js", /^FS\.nDays = .*$/m);
const nCatchCode = definition("assets/js/forms.js", /^FS\.nCatch = .*$/m);
const { FS: N } = build(["FS"], `${nDaysCode}\n${nCatchCode}`);

test("FS.nDays follows total_days and stays between 1 and 7", () => {
  assert.equal(N.nDays({ campaign: { total_days: 5 } }), 5);
  assert.equal(N.nDays({ campaign: { total_days: 7 } }), 7);
  assert.equal(N.nDays({ campaign: { total_days: 99 } }), 7);   // clamped
  assert.equal(N.nDays({ campaign: {} }), 3);                   // default: 3 days
  assert.equal(N.nDays({ campaign: { total_days: "5" } }), 5);  // numeric strings from the API
});

test("FS.nCatch follows catchup_days and stays between 0 and 5", () => {
  assert.equal(N.nCatch({ campaign: { catchup_days: 5 } }), 5);
  assert.equal(N.nCatch({ campaign: { catchup_days: 0 } }), 0);
  assert.equal(N.nCatch({ campaign: {} }), 3);
});
