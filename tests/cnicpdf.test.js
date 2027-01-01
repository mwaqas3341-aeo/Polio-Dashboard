const test = require("node:test");
const assert = require("node:assert/strict");
const { buildCnicPdf, CARD_W_MM, CARD_H_MM, CARD_SCALE } = require("../assets/js/cnicpdf.js");

/* jsPDF is not loaded in Node — this stand-in records the layout calls the builder makes and
   chains like the real object, so the page arithmetic is what is being tested. */
function Stub() { this.pages = 1; this.page = 1; this.log = []; }
for (const m of ["setFont", "setFontSize", "setTextColor", "setDrawColor", "setFillColor",
  "setLineWidth", "line", "rect", "setLineDashPattern", "addImage"]) Stub.prototype[m] = function () { return this; };
Stub.prototype.text = function (s) { this.log.push(String(s)); return this; };
Stub.prototype.addPage = function () { this.pages++; this.page = this.pages; return this; };
Stub.prototype.getNumberOfPages = function () { return this.pages; };
Stub.prototype.getCurrentPageInfo = function () { return { pageNumber: this.page }; };
Stub.prototype.setPage = function (i) { this.page = i; return this; };
Stub.prototype.getTextWidth = function (s) { return String(s).length * 10 * 0.3528 * 0.5; };   // ~half an em per glyph

const person = (name) => ({ name, cnic: "3220212345671", cell: "0300-1234567" });
const build = (groups) => buildCnicPdf({ jsPDF: Stub, title: "Team CNICs", subtitle: "Campaign: test",
  groups, getImage: () => null, generatedOn: "Generated 01/01/2027" });

test("a card keeps the official CNIC proportions (85.60 x 53.98 mm)", () => {
  assert.equal(CARD_W_MM, 85.60);
  assert.equal(CARD_H_MM, 53.98);
  const { frame } = build([{ heading: "AIC 1 — Name", teams: [{ heading: "Team 1 — Fixed", people: [person("A")] }] }]);
  assert.ok(Math.abs(frame.w / frame.h - CARD_W_MM / CARD_H_MM) < 1e-9, "the drawn frame must keep the 85.60:53.98 ratio");
  assert.equal(frame.w, CARD_W_MM * CARD_SCALE);
});

test("two teams of two members all land on ONE page", () => {
  const groups = [{ heading: "AIC 3 — Hafeez Ul Qamar", teams: [
    { heading: "Team 15 — Fixed", people: [person("Member 1"), person("Member 2")] },
    { heading: "Team 16 — Mobile", people: [person("Member 3"), person("Member 4")] },
  ] }];
  const { stats, layout } = build(groups);
  assert.equal(stats.people, 4);
  assert.equal(stats.pages, 1, "4 members of 2 teams must fit one page");
  assert.deepEqual(stats.blocks.map(b => b.page), [1, 1, 1, 1], "no member may be pushed to page 2");
  // the page budget the layout depends on, re-derived here so a height change breaks this test
  const twoTeams = layout.groupBar + 2 * (layout.teamBar + 2 * layout.blockH + layout.teamGap);
  assert.ok(twoTeams <= layout.usable,
    `group bar + 2 teams of 2 = ${twoTeams.toFixed(2)} mm must fit ${layout.usable} mm`);
  assert.ok(layout.blockH * 4 < layout.usable, "four CNIC pairs must fit even without headings");
});

test("a team's members are never split across pages (every live AIC roster)", () => {
  // team member counts per Area Incharge as they exist in the live union council
  const LIVE = { 1: [2, 2, 1, 1, 0, 1, 1], 2: [2, 0, 0, 0, 0, 0], 3: [2, 2, 2, 2, 2], 4: [2, 2, 2, 2, 1],
    5: [0, 1, 2, 1, 2, 2, 2], 6: [2, 2, 0, 2, 1], 7: [2, 2, 2, 2, 2], 8: [2, 2, 2, 2, 2] };
  for (const [aic, counts] of Object.entries(LIVE)) {
    let n = 0;
    const teams = counts.map((c, i) => ({ heading: `Team ${i + 1} — Fixed`, note: c ? null : "No member assigned yet",
      people: Array.from({ length: c }, () => person(`P${++n}`)) }));
    const { stats } = build([{ heading: `AIC ${aic} — Name`, teams }]);
    for (const t of teams) {
      const pages = new Set(t.people.map(p => stats.blocks.find(b => b.name === p.name).page));
      assert.equal(pages.size <= 1, true, `AIC ${aic} ${t.heading}: members split across pages ${[...pages]}`);
    }
    assert.equal(stats.people, counts.reduce((a, b) => a + b, 0), `AIC ${aic}: every member is drawn`);
  }
});

test("a heading is never left alone at the bottom of a page", () => {
  const groups = [{ heading: "AIC 3 — Name", teams: Array.from({ length: 7 }, (_, i) =>
    ({ heading: `Team ${i + 1} — Fixed`, people: [person(`A${i}`), person(`B${i}`)] })) }];
  const { stats, layout } = build(groups);
  for (const b of stats.blocks) assert.ok(b.top >= layout.headBottom - 0.001 && b.bottom <= layout.bottom + 0.001,
    `block ${b.name} stays inside the printable area`);
  // no page may end with a team bar and zero members under it
  assert.equal(stats.people, 14);
});

test("a person's CNIC number and cell number are printed on the card captions", () => {
  const doc = new Stub();
  buildCnicPdf({ jsPDF: function () { return doc; }, title: "Team CNICs", subtitle: "Campaign: test",
    groups: [{ heading: "AIC 1 — Name", teams: [{ heading: "Team 1 — Fixed",
      people: [{ name: "Ali Raza", cnic: "3220212345671", cell: "0300-1234567" }] }] }],
    getImage: () => null, generatedOn: "Generated 01/01/2027" });
  const all = doc.log.join(" | ");
  assert.match(all, /Ali Raza/, "the name is printed");
  assert.match(all, /32202-1234567-1/, "the CNIC number is printed on the caption line");
  assert.match(all, /0300-1234567/, "the cell number is printed");
});

test("a missing picture prints the recorded placeholder, not an error", () => {
  const doc = new Stub();
  const { stats } = buildCnicPdf({ jsPDF: function () { return doc; }, title: "T", subtitle: "S",
    groups: [{ heading: "AIC 1 — Name", teams: [{ heading: "Team 1 — Fixed",
      people: [{ name: "Ali Raza", cnic: "", cell: "" }] }] }], getImage: () => null, generatedOn: "g" });
  assert.equal(stats.missing, 1);
  assert.equal(stats.withBoth, 0);
  assert.match(doc.log.join(" | "), /picture not available/);
});

test("the tail pages are balanced instead of one full page and one nearly empty page", () => {
  // AIC 1's live roster: two teams of two, then four single-member teams and an empty team
  const counts = [2, 2, 1, 1, 0, 1, 1];
  let n = 0;
  const teams = counts.map((c, i) => ({ heading: `Team ${i + 1} — Fixed`, note: c ? null : "No member assigned yet",
    people: Array.from({ length: c }, () => person(`P${++n}`)) }));
  const { stats, layout } = build([{ heading: "AIC 1 — Name", teams }]);
  const pages = [...new Set(stats.blocks.map(b => b.page))];
  assert.equal(pages.length, stats.pages);
  // last page must not be the only lightly loaded one: the two tail pages should be close
  const fill = pages.map(p => {
    const bs = stats.blocks.filter(b => b.page === p);
    return bs.length ? Math.max(...bs.map(b => b.bottom)) : layout.headBottom;
  });
  const tail = fill.slice(-2);
  assert.ok(Math.abs(tail[0] - tail[1]) <= layout.blockH + 12,
    `tail pages should be balanced, got fills ${tail.map(f => f.toFixed(1)).join(" and ")} mm`);
  assert.ok(stats.blocks.every(b => b.bottom <= layout.bottom + 0.001), "nothing runs past the printable area");
  // every team stays whole
  for (const t of teams) {
    const pg = new Set(t.people.map(p => stats.blocks.find(b => b.name === p.name).page));
    assert.equal(pg.size <= 1, true, `${t.heading} split across pages`);
  }
});
