// Print/PDF layout: AIC summary + each team operational plan on ONE landscape
// page; each day map filling its page without being stretched.
// PDFX.assemble already places map pictures aspect-preserved on whole A4
// landscape sheets; these pins cover the paths around it that were broken:
// the download page never loaded microplan.css (so the sheets rendered
// unstyled), maps.html printed landscape pictures on a short portrait sheet,
// and the official-form map pages used a fixed-height picture box.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { ROOT } = require("./helpers");

const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");

test("the micro-plan download page loads microplan.css, so AIC/team sheets arrive styled in the PDF", () => {
  const html = read("pages/download-micro-plan.html");
  assert.ok(html.includes("assets/css/pages/microplan.css"), "download-micro-plan.html must link microplan.css (its frame-copy only picked up inline <style> tags)");
  const mp = read("assets/css/pages/microplan.css");
  assert.ok(/@page\s*\{\s*size:\s*A4 landscape/.test(mp), "microplan sheets are landscape");
  assert.ok(/table\.of\s*\{[^}]*table-layout:\s*fixed/.test(mp), "the official sheet table styling exists where the PDF builder can see it");
});

test("microplan browser print shrinks the type scale so a sheet fits one landscape page", () => {
  const mp = read("assets/css/pages/microplan.css");
  const print = mp.slice(mp.indexOf("@media print"));
  assert.ok(/--t-body:\s*10pt/.test(print), "print body size is reduced from the 12pt screen scale");
  assert.ok(/\.sheet\s*\{[^}]*width:\s*100%/.test(print), "the sheet takes the full printable width in print");
});

test("maps.html prints one whole landscape page per map, picture letter-boxed not stretched", () => {
  const css = read("assets/css/pages/maps.css");
  assert.ok(/@page\s*\{\s*size:\s*A4 landscape;\s*margin:\s*8mm/.test(css), "map print page is A4 landscape");
  assert.ok(/\.sheet\s*\{[^}]*height:\s*193mm/.test(css), "the sheet fills the printable height (194mm) so the map fills the page");
  const print = css.slice(css.indexOf("@media print"));
  assert.ok(/\.sheet \.pic \{ flex:1/.test(print), "the picture area flexes to fill the sheet");
  assert.ok(/object-fit:\s*contain/.test(print), "the picture is contained (aspect preserved), never stretched");
  const html = read("pages/maps.html");
  assert.equal((html.match(/id="out"/g) || []).length, 1, "exactly one #out mount");
});

test("official-form map pages (7MP/8MP/12MP) fill the page height instead of a fixed 225mm box", () => {
  const forms = read("assets/js/forms.js");
  assert.ok(forms.includes('class="fx-page fx-map"'), "FS.mapPage marks its page as a map page");
  const css = read("assets/css/forms.css");
  assert.ok(/\.pdf-std \.fx-page\.fx-map \{[^}]*height:\s*277mm/.test(css), "PDF map page takes (just under) the full printable height");
  assert.ok(/\.pdf-std \.fx-map \.fx-pic \{ flex:1/.test(css), "the picture flexes to fill the map page in generated PDFs");
  const print = css.slice(css.indexOf("@media print {"));
  assert.ok(/\.fx-map \.fx-pic \{ flex:1/.test(print), "and in browser print");
  assert.ok(/\.fx-map \.fx-pic img \{[^}]*object-fit:\s*contain/.test(css), "aspect ratio preserved");
});

test("PDFX one-page fit widens decisively and reports a sheet it still cannot fit", () => {
  const pdfx = read("assets/js/pdfx.js");
  assert.ok(pdfx.includes("over * 1.02"), "fit loop jumps by the measured overshoot instead of creeping 2% (which could clip the sheet bottom)");
  assert.ok(pdfx.includes("still taller than one landscape page"), "a sheet that cannot fit one page is warned about, not silently clipped");
  assert.ok(pdfx.includes("Math.min(W / w, availH / h)"), "assemble() still places map pictures aspect-preserved (never stretched)");
});

test("the digitize page reports when the route came from the printed house numbers", () => {
  const html = read("pages/digitize-map.html");
  assert.ok(html.includes("Route from house numbers"), "report chip names the house-number route");
  assert.ok(html.includes("r.routeSource"), "the chip is driven by report.routeSource");
  const ac = read("assets/js/autoconvert.js");
  assert.ok(ac.includes('routeSource = "house_numbers"') && ac.includes('routeSource = "ink_lines"'),
    "autoConvert records which way the route was found (numbers first, ink lines as fallback)");
});
