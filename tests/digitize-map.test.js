// Computerized-map editor: assets/js/computermap.js (coloured rendering used by
// digitize-map.html and maps.html) + the side-by-side page wiring.
// Pure-function checks run the real module; page checks are static (same style
// as the other suites — no browser or database needed).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { ROOT } = require("./helpers");
const CM = require("../assets/js/computermap.js");

const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const FEATURES = [
  { id: "1", kind: "coverage_boundary", geom_type: "polygon", name_en: "Ward No. 6", coords: [[0.1, 0.1], [0.9, 0.1], [0.9, 0.9], [0.1, 0.9], [0.1, 0.1]] },
  { id: "2", kind: "route", geom_type: "line", coords: [[0.2, 0.2], [0.5, 0.5], [0.8, 0.8]] },
  { id: "3", kind: "route_stop", geom_type: "point", route_role: "start", seq: 1, name_en: "MMP population", coords: [[0.2, 0.2]] },
  { id: "4", kind: "route_stop", geom_type: "point", route_role: "end", seq: 3, name_en: "Arif Jutt", coords: [[0.8, 0.8]] },
  { id: "5", kind: "landmark", landmark_type: "mosque", geom_type: "point", name_en: "Jamia Masjid", coords: [[0.5, 0.5]] },
  { id: "6", kind: "high_risk_area", geom_type: "polygon", name_en: "HRP cluster", coords: [[0.3, 0.3], [0.4, 0.3], [0.4, 0.4], [0.3, 0.3]] },
];

test("summarize mirrors the migration approval rule (boundary+route+start+end+landmark)", () => {
  const s = CM.summarize(FEATURES);
  assert.equal(s.readyToApprove, true);
  assert.deepEqual(s.missing, []);
  const bare = CM.summarize([]);
  assert.equal(bare.readyToApprove, false);
  assert.deepEqual(bare.missing, ["coverage boundary", "route line", "starting point", "ending point", "at least one landmark"]);
  const noEnd = CM.summarize(FEATURES.filter(f => f.route_role !== "end"));
  assert.deepEqual(noEnd.missing, ["ending point"]);
});

test("the computerized SVG is coloured by kind and carries the transcribed labels, escaped", () => {
  const svg = CM.svgScene(FEATURES, { w: 1000, h: 800 });
  assert.ok(svg.includes("<svg"), "standalone svg");
  assert.ok(svg.includes(CM.KIND_COLORS.coverage_boundary.stroke), "boundary colour");
  assert.ok(svg.includes(CM.KIND_COLORS.route.stroke), "route colour");
  assert.ok(svg.includes(CM.STOP_COLORS.start) && svg.includes(CM.STOP_COLORS.end), "start/end colours");
  assert.ok(svg.includes(CM.LANDMARK_COLORS.mosque), "mosque colour");
  for (const n of ["Ward No. 6", "MMP population", "Arif Jutt", "Jamia Masjid"]) assert.ok(svg.includes(n), `label ${n}`);
  const evil = CM.svgScene([{ ...FEATURES[4], name_en: "<script>alert(1)</script>" }], {});
  assert.ok(!evil.includes("<script>alert"), "feature names must be escaped in SVG");
});

test("a feature's own style overrides the kind colour (colouring control)", () => {
  const f = { ...FEATURES[0], style: { stroke: "#ff0000", fill: "rgba(255,0,0,0.2)" } };
  assert.equal(CM.colorOf(f).stroke, "#ff0000");
  assert.ok(CM.featureSVG(f, 1000, 1000).includes('stroke="#ff0000"'));
});

test("toGeoJSON emits a FeatureCollection in image space with feature properties", () => {
  const gj = CM.toGeoJSON(FEATURES);
  assert.equal(gj.type, "FeatureCollection");
  assert.equal(gj.features.length, FEATURES.length);
  const poly = gj.features.find(f => f.properties.kind === "coverage_boundary");
  assert.equal(poly.geometry.type, "Polygon");
  assert.deepEqual(poly.geometry.coordinates[0][0], [0.1, 0.1]);
  assert.equal(poly.properties.coord_space, "image");
  assert.equal(gj.features.find(f => f.properties.route_role === "start").geometry.type, "Point");
});

test("autoSeedFromPlan reads the route bookends the plan already collected (no position guessing)", () => {
  const seed = CM.autoSeedFromPlan({
    village_area: "Ward No.6 Ahsan Colony", head_first_family: "MMP population",
    head_last_family: "Arif Jutt", community_vaccination_place: "Lateef", total_households: 102 });
  assert.deepEqual(seed, { areaName: "Ward No.6 Ahsan Colony", startName: "MMP population", endName: "Arif Jutt", placeName: "Lateef", households: 102 });
  assert.deepEqual(CM.autoSeedFromPlan(null), {});
});

test("the digitize page is side-by-side: uploaded photo left, computerized map right, both clickable", () => {
  const html = read("pages/digitize-map.html");
  for (const id of ["photoImg", "overlaySvg", "compStage", "tools", "featList", "saveBtn", "approveBtn"]) {
    assert.ok(html.includes(`id="${id}"`), `missing #${id}`);
  }
  assert.ok(html.includes("Uploaded hand-drawn map") && html.includes("Computerized map"), "both panes labelled");
  assert.ok(html.includes("start_team_day_map_digitization"), "saving starts from the migration RPC");
  assert.ok(html.includes("team_day_map_features"), "features are persisted");
  assert.ok(html.includes("ComputerMap.svgScene") && html.includes("ComputerMap.sceneInner"),
    "right pane auto-renders from features; left pane overlays the tracing on the photo");
  for (const t of ["boundary", "route", "start", "end", "landmark", "hrp", "block", "label"]) {
    assert.ok(html.includes(`data-tool="${t}"`), `tool ${t} missing`);
  }
});

test("the uploaded photo loads in CORS mode, before src, so Auto-convert can read its pixels", () => {
  // Photos come from Supabase Storage (cross-origin). Without CORS mode the
  // canvas AutoConvert.fromImage draws into is tainted and getImageData()
  // throws "Failed to execute 'getImageData'…" — the auto-convert failure.
  // crossOrigin must be set on #photoImg BEFORE its src is assigned.
  const html = read("pages/digitize-map.html");
  const cors = html.indexOf('img.crossOrigin = "anonymous"');
  assert.ok(cors >= 0, 'photo loading must set img.crossOrigin = "anonymous"');
  const src = html.indexOf("img.src = url", cors);
  assert.ok(src > cors, "img.crossOrigin must be set before img.src = url (setting it after src is too late)");
  assert.ok(/id="photoImg"[^>]*crossorigin="anonymous"/.test(html),
    "#photoImg markup must also carry crossorigin=\"anonymous\"");
  // If the canvas is still unreadable (tainted), the user gets a clear message,
  // not the browser's raw SecurityError: pinned in the page catch and in
  // autoconvert.js's imageToCanvas, which wraps getImageData.
  assert.ok(html.includes("the photo could not be read (the browser blocked reading its pixels)"),
    "runAutoConvert must explain an unreadable (tainted) canvas");
  assert.ok(/e\.name === "SecurityError"/.test(html), "runAutoConvert must detect the tainted-canvas SecurityError");
  const ac = read("assets/js/autoconvert.js");
  assert.ok(ac.includes("could not be read for auto-conversion") && ac.includes("tainted"),
    "AutoConvert.imageToCanvas must turn a getImageData SecurityError into a clear error");
  const readPixels = ac.indexOf("ctx.getImageData(0, 0, w, h)");
  assert.ok(readPixels > ac.indexOf("let rgba;") && readPixels < ac.indexOf("return { canvas, ctx, w, h, rgba };"),
    "getImageData must stay inside the guarded read in imageToCanvas");
  // Belt and braces (the reported recurrence): if the displayed <img> still
  // taints the canvas, fromImage refetches the photo as a same-origin blob
  // (createImageBitmap / blob:) and reads that — and the page hands it a
  // freshly signed URL, since the <img>'s own URL may have expired.
  assert.ok(ac.includes("readableSourceFromUrl") && ac.includes("createImageBitmap") && ac.includes("fetch(url)"),
    "fromImage must fall back to a blob copy of the photo when the <img> canvas is tainted");
  assert.ok(html.includes("await signedUrl(photoPath)") && html.includes("src: freshUrl"),
    "runAutoConvert must pass a freshly signed URL for the blob fallback");
});

test("operational plan, maps sheet and nav all lead to the computerized map", () => {
  const op = read("pages/operational-plan.html");
  assert.ok(op.includes("digitize-map.html"), "operational-plan Day-map tab must link to the digitizer");
  assert.ok(op.includes("digitization_status"), "operational-plan must read the computerized status");
  const maps = read("pages/maps.html");
  assert.ok(maps.includes("sheetSplit") && maps.includes("ComputerMap.svgScene"),
    "maps.html 7MP sheets must print photo (left) + computerized map (right)");
  assert.ok(maps.includes("team_day_map_features"), "maps.html must load traced features");
  const nav = read("assets/js/nav.js");
  assert.ok(nav.includes("pages/digitize-map.html"), "nav must link the digitizer page");
  assert.ok(fs.existsSync(path.join(ROOT, "assets/css/pages/digitize-map.css")), "page stylesheet exists");
  assert.ok(fs.existsSync(path.join(ROOT, "assets/js/computermap.js")), "shared renderer exists");
});
