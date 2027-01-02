// Automatic (no-tracing) conversion of an uploaded hand-drawn team day map:
// assets/js/autoconvert.js. The module works on plain typed arrays, so the whole
// CV pipeline runs in node — synthetic maps are drawn into Uint8Array masks.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { ROOT } = require("./helpers");
const AC = require("../assets/js/autoconvert.js");
const CM = require("../assets/js/computermap.js");

/* ---------------- synthetic raster helpers ---------------- */
const mk = (w, h) => new Uint8Array(w * h);
function line(mask, w, h, x0, y0, x1, y1, t = 1) {
  const dx = Math.abs(x1 - x0), dy = Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  let err = dx - dy, x = x0, y = y0;
  for (;;) {
    for (let oy = -t; oy <= t; oy++) for (let ox = -t; ox <= t; ox++) {
      const px = x + ox, py = y + oy;
      if (px >= 0 && py >= 0 && px < w && py < h) mask[py * w + px] = 1;
    }
    if (x === x1 && y === y1) break;
    const e2 = 2 * err;
    if (e2 > -dy) { err -= dy; x += sx; }
    if (e2 < dx) { err += dx; y += sy; }
  }
}
function ring(mask, w, h, x0, y0, x1, y1, t = 2) {
  line(mask, w, h, x0, y0, x1, y0, t); line(mask, w, h, x1, y0, x1, y1, t);
  line(mask, w, h, x1, y1, x0, y1, t); line(mask, w, h, x0, y1, x0, y0, t);
}
function disc(mask, w, h, cx, cy, r) {
  for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) {
    if (x * x + y * y <= r * r) { const px = cx + x, py = cy + y; if (px >= 0 && py >= 0 && px < w && py < h) mask[py * w + px] = 1; }
  }
}
function fillRect(mask, w, h, x0, y0, x1, y1) {
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (x >= 0 && y >= 0 && x < w && y < h) mask[y * w + x] = 1;
}
/* a hand-drawn-looking map: boundary ring, a two-segment route, a landmark disc
   and a line of "writing" (three small letter-like bars). */
function syntheticMap() {
  const w = 600, h = 450, mask = mk(w, h);
  ring(mask, w, h, 40, 40, 560, 400, 2);
  ring(mask, w, h, 70, 70, 170, 130, 2);        // household box, top-left (small enough not to out-length the route)
  ring(mask, w, h, 420, 300, 530, 360, 2);      // household box, bottom-right
  line(mask, w, h, 120, 340, 300, 250, 3);
  line(mask, w, h, 300, 250, 480, 120, 3);
  disc(mask, w, h, 300, 215, 6);
  for (let i = 0; i < 3; i++) fillRect(mask, w, h, 268 + i * 12, 168, 272 + i * 12, 182);
  return { mask, w, h };
}

/* ---------------- preprocessing ---------------- */
test("adaptiveThreshold sees dark pen on white paper and ignores light paper", () => {
  const w = 60, h = 40;
  const rgba = new Uint8ClampedArray(w * h * 4).fill(255);
  for (let x = 20; x < 40; x++) for (let y = 10; y < 30; y++) { const i = (y * w + x) * 4; rgba[i] = 20; rgba[i + 1] = 20; rgba[i + 2] = 20; }
  const lum = AC.luminance(rgba, w, h);
  const mask = AC.adaptiveThreshold(lum, w, h, { windowRatio: 0.2, contrast: 16 });
  assert.ok(mask[15 * w + 30] === 1, "dark square is ink");
  assert.ok(mask[2 * w + 2] === 0, "white paper is not ink");
  // a light-grey shadow must not become ink
  for (let x = 0; x < w; x++) for (let y = 0; y < h; y++) { const i = (y * w + x) * 4; if (mask[y * w + x]) continue; rgba[i] = rgba[i + 1] = rgba[i + 2] = 235; }
  const mask2 = AC.adaptiveThreshold(AC.luminance(rgba, w, h), w, h, { windowRatio: 0.2, contrast: 16 });
  assert.equal(mask2[2 * w + 2], 0, "light paper stays clean");
});

test("colorMasks separates the pen colours a hand map is drawn with", () => {
  const w = 12, h = 3;
  const rgba = new Uint8ClampedArray(w * h * 4).fill(255);
  const put = (x, y, r, g, b) => { const i = (y * w + x) * 4; rgba[i] = r; rgba[i + 1] = g; rgba[i + 2] = b; };
  put(1, 1, 200, 20, 20); put(4, 1, 20, 20, 200); put(7, 1, 20, 160, 20); put(10, 1, 30, 30, 30);
  const c = AC.colorMasks(rgba, w, h, {});
  assert.equal(c.red[1 * w + 1], 1);
  assert.equal(c.blue[1 * w + 4], 1);
  assert.equal(c.green[1 * w + 7], 1);
  assert.equal(c.black[1 * w + 10], 1);
  assert.equal(c.red[1 * w + 4], 0);
});

test("closeGaps bridges a one-pixel pen lift", () => {
  const w = 40, h = 10, mask = mk(w, h);
  line(mask, w, h, 2, 5, 17, 5, 1);
  line(mask, w, h, 22, 5, 38, 5, 1);          // a real 2px gap at x=19,20
  const { comps } = AC.connectedComponents(mask, w, h);
  assert.equal(comps.length, 2, "two pieces before closing");
  const closed = AC.closeGaps(mask, w, h, 2);
  assert.equal(AC.connectedComponents(closed, w, h).comps.length, 1, "one stroke after closing");
});

/* ---------------- components / contours ---------------- */
test("connectedComponents counts and boxes separate blobs", () => {
  const w = 50, h = 50, mask = mk(w, h);
  disc(mask, w, h, 10, 10, 3);
  fillRect(mask, w, h, 30, 30, 36, 38);
  const { labels, comps } = AC.connectedComponents(mask, w, h);
  assert.equal(comps.length, 2);
  const box = comps.find((c) => c.minX === 30);
  assert.equal(box.maxX, 36);
  assert.equal(box.maxY, 38);
  assert.ok(labels[10 * w + 10] >= 0 && labels[10 * w + 10] !== labels[30 * w + 30]);
});

test("traceContour walks a closed ring and its area matches the drawn rectangle", () => {
  const w = 100, h = 80, mask = mk(w, h);
  ring(mask, w, h, 10, 10, 80, 60, 1);
  const { labels, comps } = AC.connectedComponents(mask, w, h);
  const c = AC.componentContour(mask, labels, comps[0], w, h);
  assert.ok(c.length > 20, "a real outline");
  const closed = c[0][0] === c[c.length - 1][0] && c[0][1] === c[c.length - 1][1];
  assert.ok(closed || Math.hypot(c[0][0] - c[c.length - 1][0], c[0][1] - c[c.length - 1][1]) <= 1.5, "ring closes");
  const area = AC.polygonArea(c);
  assert.ok(area > 70 * 45 * 0.8 && area < 70 * 45 * 1.2, `area ${area} near 3150`);
});

test("douglasPeucker keeps corners and drops collinear points", () => {
  const straight = [[0, 0], [1, 0], [2, 0], [3, 0], [4, 0]];
  assert.equal(AC.douglasPeucker(straight, 0.5).length, 2);
  const ell = [[0, 0], [1, 0], [2, 0], [2, 1], [2, 2], [2, 3]];
  const kept = AC.douglasPeucker(ell, 0.5);
  assert.equal(kept.length, 3);
  assert.ok(kept.some((p) => p[0] === 2 && p[1] === 0), "the corner survives");
});

/* ---------------- skeleton / route ---------------- */
test("skeletonize thins a stroke and longestPath recovers its two ends", () => {
  const w = 200, h = 60, mask = mk(w, h);
  line(mask, w, h, 10, 40, 100, 20, 5);
  line(mask, w, h, 100, 20, 190, 45, 5);
  const sk = AC.skeletonize(mask, w, h);
  let wide = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    if (!sk[y * w + x]) continue;
    let d = 0;
    for (const [dx, dy] of AC.D8) if (sk[(y + dy) * w + x + dx]) d++;
    if (d > 2) wide++;
  }
  assert.equal(wide, 0, "skeleton is one pixel wide (no junctions on a simple line)");
  const g = AC.skeletonGraph(sk, w, h);
  const path = AC.longestPath(g.edges, g.nodes);
  assert.ok(path.length > 100, `path follows the stroke (${path.length} pts)`);
  const ends = [path[0], path[path.length - 1]];
  const near = (p, x, y) => Math.hypot(p[0] - x, p[1] - y) < 12;
  assert.ok(ends.some((p) => near(p, 10, 40)), "one end at the route start");
  assert.ok(ends.some((p) => near(p, 190, 45)), "the other end at the route finish");
});

/* ---------------- vocabulary ---------------- */
test("keywordToLandmarkType reads the English labels used on the sheets", () => {
  assert.equal(AC.keywordToLandmarkType("Jamia Masjid"), "mosque");
  assert.equal(AC.keywordToLandmarkType("Govt. High School"), "school");
  assert.equal(AC.keywordToLandmarkType("main bazaar"), "market");
  assert.equal(AC.keywordToLandmarkType("Basic Health Unit"), "health_facility");
  assert.equal(AC.keywordToLandmarkType("bus stop"), "transit_point");
  assert.equal(AC.keywordToLandmarkType("Chak No. 107"), null);
  assert.equal(AC.keywordToLandmarkType(""), null);
  assert.equal(AC.keywordToLandmarkType(null), null);
});

test("normalizeRing closes and clamps; normalizeLine clamps to the photo", () => {
  const ring = AC.normalizeRing([[10, 10], [90, 10], [90, 70], [10, 70]], 100, 80, 1);
  assert.equal(ring[0][0], ring[ring.length - 1][0]);
  assert.equal(ring[0][1], ring[ring.length - 1][1]);
  assert.ok(ring.every(([x, y]) => x >= 0 && x <= 1 && y >= 0 && y <= 1));
  const lineN = AC.normalizeLine([[-5, 200], [120, 200]], 100, 100, 0.5);
  assert.deepEqual(lineN, [[0, 1], [1, 1]]);
});

/* ---------------- the whole automatic conversion ---------------- */
test("autoConvert turns a synthetic hand map into an approvable computerized map, with no tracing", async () => {
  const { mask, w, h } = syntheticMap();
  const result = await AC.autoConvert(
    { mask, w, h, colors: null, seed: { areaName: "Ward No. 6 Ahsan Colony", startName: "MMP population", endName: "Arif Jutt" } },
    {
      simplifyRatio: 0.004,
      // stand-in for tesseract.js: the first text line reads "Jamia Masjid"
      recognize: async (lines) => lines.map((l, i) => ({ text: i === 0 ? "Jamia Masjid" : "", confidence: 92 })),
    }
  );
  assert.equal(result.method, "ai_assist", "automatic conversion is recorded as ai_assist");
  const kinds = result.features.map((f) => f.kind);
  for (const k of ["coverage_boundary", "route", "route_stop", "landmark", "household_block"]) assert.ok(kinds.includes(k), `missing ${k}`);
  assert.equal(result.report.householdBlocks, 2, "both drawn household boxes are detected");
  for (const b of result.features.filter((f) => f.kind === "household_block")) {
    assert.equal(b.geom_type, "polygon");
    assert.equal(b.confidence, "unclear", "counts are for the reviewer to fill in, never invented");
    assert.ok(b.coords.length >= 4 && b.coords[0][0] === b.coords[b.coords.length - 1][0]);
  }
  assert.ok(result.features.some((f) => f.route_role === "start"), "start stop");
  assert.ok(result.features.some((f) => f.route_role === "end"), "end stop");
  const lm = result.features.find((f) => f.kind === "landmark");
  assert.equal(lm.landmark_type, "mosque");
  assert.equal(lm.name_en, "Jamia Masjid");
  assert.equal(lm.confidence, "clear", "a read label is clear");
  const boundary = result.features.find((f) => f.kind === "coverage_boundary");
  assert.equal(boundary.name_en, "Ward No. 6 Ahsan Colony", "area name comes from the operational plan");
  assert.equal(boundary.coords[0][0], boundary.coords[boundary.coords.length - 1][0], "ring closed");
  for (const f of result.features) {
    const pts = f.geom_type === "point" ? f.coords : f.coords;
    for (const [x, y] of pts) assert.ok(x >= 0 && x <= 1 && y >= 0 && y <= 1, `${f.kind} coordinate in range`);
  }
  // the migration's approval rule is satisfied by the automatic draft
  const s = CM.summarize(result.features);
  assert.equal(s.readyToApprove, true);
  assert.equal(result.report.landmarks, 1);
  assert.equal(result.report.textLines, 2);
  assert.deepEqual(result.report.warnings, []);
});

test("detectHouseholdBlocks finds shared-wall cells and standalone boxes, not letter counters or the boundary interior", () => {
  const w = 600, h = 450, mask = mk(w, h);
  ring(mask, w, h, 30, 30, 570, 420, 2);                       // coverage boundary (interior must NOT become a block)
  ring(mask, w, h, 100, 100, 500, 340, 2);                     // a subdivided block…
  line(mask, w, h, 300, 100, 300, 340, 2);                     // …shared vertical wall
  line(mask, w, h, 100, 220, 500, 220, 2);                     // …shared horizontal wall → 4 cells
  ring(mask, w, h, 250, 370, 262, 382, 1);                     // a tiny ring like the counter of a written 'o'
  const blocks = AC.detectHouseholdBlocks(mask, w, h, {}, 540 * 390);
  assert.equal(blocks.length, 4, `expected the 4 shared-wall cells, got ${blocks.length}`);
  for (const b of blocks) assert.ok(b.ring.length >= 8 && b.size > 10000, "each cell is a real enclosed pocket");
});

test("detectHouseholdBlocks prefers the many small house boxes over the giant spaces between streets", () => {
  // The reported map: thick street bars divide the sheet into long lanes
  // (each lane traps a huge pocket), and a column of small numbered house
  // boxes sits inside one lane. The lane pockets must not win — by size
  // cap (old largest-first kept exactly those) or otherwise.
  const w = 600, h = 450, mask = mk(w, h);
  ring(mask, w, h, 30, 30, 570, 420, 2);
  for (const x of [200, 320, 440]) fillRect(mask, w, h, x, 40, x + 13, 410);   // street bars
  for (let i = 0; i < 12; i++) ring(mask, w, h, 495, 70 + i * 26, 531, 94 + i * 26, 1);  // house boxes in the last lane
  const blocks = AC.detectHouseholdBlocks(mask, w, h, {}, 540 * 390);
  assert.equal(blocks.length, 12, `expected the 12 house boxes, got ${blocks.length} blocks`);
  for (const b of blocks) assert.ok(b.size < 3000, `a lane-sized pocket (${b.size}px) was accepted as a block`);
});

test("detectRoute ignores the boundary ring inside a colour mask and closed box loops", () => {
  // Regression: the (purple) boundary flooded the blue colour mask, and a
  // closed rectangle loop in green was the longest skeleton of all — either
  // could be picked as the "route" (a stub at the top of the sheet).
  const w = 600, h = 450, mask = mk(w, h);
  ring(mask, w, h, 30, 30, 570, 420, 2);
  line(mask, w, h, 80, 350, 520, 120, 3);                       // the real route (black ink)
  const { labels, comps } = AC.connectedComponents(mask, w, h);
  const boundaryComp = comps.find((c) => c.minX <= 32 && c.minY <= 32);
  const blue = new Uint8Array(w * h);
  for (let i = 0; i < blue.length; i++) if (labels[i] === boundaryComp.id) blue[i] = 1;   // boundary drawn in "blue" pen
  line(blue, w, h, 100, 80, 180, 80, 2);                        // …plus a short blue dash
  const green = mk(w, h);
  ring(green, w, h, 200, 200, 350, 300, 2);                     // a closed box loop in green pen
  const route = AC.detectRoute(mask, w, h, boundaryComp.id, labels, { blue, red: mk(w, h), green, black: mask }, {});
  assert.ok(route && route.path.length > 300, `route should be the long ink line, got ${route && route.path.length} pts from ${route && route.name}`);
  const a = route.path[0], b = route.path[route.path.length - 1];
  assert.ok(Math.hypot(b[0] - a[0], b[1] - a[1]) > 400, "route ends are the ink line's two ends, not a loop's");
});

test("autoConvert says so when no household blocks are detected", async () => {
  const w = 300, h = 200, mask = mk(w, h);
  line(mask, w, h, 30, 150, 260, 60, 3);
  const result = await AC.autoConvert({ mask, w, h, colors: null, seed: {} }, {});
  assert.equal(result.report.householdBlocks, 0);
  assert.ok(result.report.warnings.some((x) => /household blocks/.test(x)), "the missing boxes are reported, not silently skipped");
});

test("autoConvert is honest: without OCR it converts the geometry but cannot name a landmark", async () => {
  const { mask, w, h } = syntheticMap();
  const result = await AC.autoConvert({ mask, w, h, colors: null, seed: {} }, { simplifyRatio: 0.004 });
  assert.equal(result.method, "ai_assist");
  assert.ok(result.features.some((f) => f.kind === "coverage_boundary"), "boundary still found");
  assert.ok(result.features.some((f) => f.kind === "route"), "route still found");
  assert.equal(result.features.some((f) => f.kind === "landmark"), false, "no landmark is invented");
  assert.ok(result.report.warnings.some((x) => /landmark/.test(x)), "the gap is reported");
  assert.equal(CM.summarize(result.features).readyToApprove, false, "and it cannot be approved yet");
});

test("autoConvert survives a photo with no boundary and says so", async () => {
  const w = 300, h = 200, mask = mk(w, h);
  line(mask, w, h, 30, 150, 260, 60, 3);
  const result = await AC.autoConvert({ mask, w, h, colors: null, seed: {} }, {});
  assert.ok(result.report.warnings.some((x) => /boundary/.test(x)));
  assert.ok(!result.report.boundary);
  assert.ok(result.report.routePoints >= 2, "the route is still converted");
});

test("autoConvert picks a red shaded area as a high-risk area, not as the route", async () => {
  const { mask, w, h } = syntheticMap();
  const red = mk(w, h);
  fillRect(red, w, h, 430, 300, 500, 360);       // a shaded block
  const result = await AC.autoConvert(
    { mask, w, h, colors: { red, blue: mk(w, h), green: mk(w, h), black: mask }, seed: {} },
    { simplifyRatio: 0.004, recognize: async () => [] }
  );
  const hrp = result.features.filter((f) => f.kind === "high_risk_area");
  assert.equal(hrp.length, 1);
  assert.equal(hrp[0].geom_type, "polygon");
  assert.ok(result.report.highRisk >= 1);
});

test("imageToCanvas turns a tainted-canvas getImageData failure into a clear error", () => {
  // A cross-origin photo loaded without CORS taints the canvas: drawImage
  // succeeds but getImageData throws a SecurityError. The caller must get a
  // message that names the problem, not the browser's raw getImageData text.
  const prevDocument = global.document;
  global.document = {
    createElement: () => ({
      width: 0, height: 0,
      getContext: () => ({
        drawImage() {},
        getImageData() {
          const e = new Error("Failed to execute 'getImageData' on 'CanvasRenderingContext2D': The canvas has been tainted by cross-origin data.");
          e.name = "SecurityError";
          throw e;
        },
      }),
    }),
  };
  try {
    assert.throws(
      () => AC.imageToCanvas({ naturalWidth: 20, naturalHeight: 10, width: 20, height: 10 }, 1200),
      /could not be read for auto-conversion.*tainted.*cross-origin\/CORS/i,
      "a tainted canvas must explain itself (reload, or trace by hand) instead of leaking the SecurityError",
    );
  } finally {
    if (prevDocument === undefined) delete global.document; else global.document = prevDocument;
  }
});

test("fromImage refetches a tainted <img> as a same-origin blob and reads that instead", async () => {
  // Regression: even with crossorigin="anonymous" on the displayed <img>, a
  // Supabase signed-URL photo could still taint the canvas (cache/redirect/
  // expiry), and auto-convert failed at getImageData. fromImage must fall
  // back to fetching the photo URL as a blob — same-origin, never tainted —
  // and convert from that.
  const saved = { document: global.document, fetch: global.fetch, createImageBitmap: global.createImageBitmap };
  const restore = (k) => { if (saved[k] === undefined) delete global[k]; else global[k] = saved[k]; };
  let fetched = null;
  global.document = {
    createElement: () => {
      const ctx = {
        _src: null,
        drawImage(src) { this._src = src; },
        getImageData(_x, _y, w, h) {
          if (this._src && this._src.__tainted) {
            const e = new Error("Failed to execute 'getImageData' on 'CanvasRenderingContext2D': The canvas has been tainted by cross-origin data.");
            e.name = "SecurityError";
            throw e;
          }
          return { data: new Uint8ClampedArray(w * h * 4).fill(255) };   // blank paper
        },
      };
      return { width: 0, height: 0, getContext: () => ctx };
    },
  };
  global.fetch = async (url) => { fetched = url; return { ok: true, status: 200, blob: async () => ({ type: "image/jpeg" }) }; };
  global.createImageBitmap = async () => ({ width: 20, height: 10 });
  const taintedImg = {
    naturalWidth: 20, naturalHeight: 10, width: 20, height: 10, __tainted: true,
    currentSrc: "https://example.test/map.jpg?token=stale", src: "https://example.test/map.jpg?token=stale",
  };
  try {
    const result = await AC.fromImage(taintedImg, { src: "https://example.test/map.jpg?token=fresh" });
    assert.equal(fetched, "https://example.test/map.jpg?token=fresh",
      "the fallback must fetch the fresh photo URL passed in opts.src, not the tainted <img>'s stale one");
    assert.equal(result.method, "ai_assist");
    assert.equal(result.canvas.width, 20);
    assert.equal(result.canvas.height, 10);
  } finally {
    restore("document"); restore("fetch"); restore("createImageBitmap");
  }
});

test("the digitize page wires the automatic conversion end to end (static)", () => {
  const fs = require("node:fs");
  const html = fs.readFileSync(path.join(ROOT, "pages/digitize-map.html"), "utf8");
  for (const needle of ["autoconvert.js", "AutoConvert.fromImage", "autoBtn", "autoOcr", "ai_assist", "tesseract", "householdBlocks"]) {
    assert.ok(html.includes(needle), `digitize-map.html missing ${needle}`);
  }
  const op = fs.readFileSync(path.join(ROOT, "pages/operational-plan.html"), "utf8");
  assert.ok(op.includes("digitize-map.html") && /auto:\s*1/.test(op),
    "the plan's day-map tab offers one-click auto conversion");
  const ctx = fs.readFileSync(path.join(ROOT, "assets/js/context.js"), "utf8");
  assert.ok(ctx.includes("page-specific parameters"), "PDC.query passes page params (team, auto) through");
});

/* ---------------- house numbers: the printed walking order ---------------- */
test("parseHouseNumber accepts a bare number and rejects labels that merely contain digits", () => {
  assert.equal(AC.parseHouseNumber("12"), 12);
  assert.equal(AC.parseHouseNumber(" 7 "), 7);
  assert.equal(AC.parseHouseNumber("102"), 102);
  assert.equal(AC.parseHouseNumber("Ward No. 6"), null, "a ward label is not house 6");
  assert.equal(AC.parseHouseNumber("Plot"), null);
  assert.equal(AC.parseHouseNumber(""), null);
  assert.equal(AC.parseHouseNumber(null), null);
  assert.equal(AC.parseHouseNumber("1024"), null, "house numbers on these sheets are at most 3 digits");
});

const fakeBlock = (x, y, w = 40, h = 30) => ({
  ring: [[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]],
  cx: x + w / 2, cy: y + h / 2, minX: x, maxX: x + w, minY: y, maxY: y + h, size: w * h,
});

test("assignHouseNumbers puts each read in the box it was written in; a duplicated number goes to the surer read", () => {
  const blocks = [fakeBlock(0, 0), fakeBlock(100, 0), fakeBlock(200, 0)];
  const reads = [
    { text: "2", cx: 120, cy: 15, conf: 90 },   // middle box
    { text: "1", cx: 20, cy: 15, conf: 95 },    // first box
    { text: "1", cx: 220, cy: 15, conf: 40 },   // third box claims "1" too, but worse
  ];
  const a = AC.assignHouseNumbers(blocks, reads);
  assert.equal(a.byBlock.size, 2);
  assert.equal(a.byBlock.get(0).num, 1);
  assert.equal(a.byBlock.get(1).num, 2);
  assert.equal(a.byBlock.has(2), false, "the weaker duplicate read leaves the box unnumbered, not renumbered");
  assert.equal(a.usedReads.size, 2);
});

test("routeFromHouseNumbers orders centroids by number and rejects incredible sequences", () => {
  const blocks = [fakeBlock(0, 0), fakeBlock(100, 50), fakeBlock(200, 0), fakeBlock(300, 50),
    fakeBlock(0, 100), fakeBlock(100, 150), fakeBlock(200, 100), fakeBlock(300, 150)];
  const mkReads = (nums) => nums.map((n, i) => ({ text: String(n), cx: blocks[i].cx, cy: blocks[i].cy, conf: 90 }));
  // boxes are stored out of walk order: their numbers are 5,3,7,1,8,2,6,4
  const order = [5, 3, 7, 1, 8, 2, 6, 4];
  const good = AC.routeFromHouseNumbers(blocks, AC.assignHouseNumbers(blocks, mkReads(order)));
  assert.ok(good, "a complete 1..8 sequence is credible");
  assert.deepEqual(good.numbers, [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(good.pts[0], [blocks[3].cx, blocks[3].cy], "route starts at house 1's box");
  assert.deepEqual(good.pts[7], [blocks[4].cx, blocks[4].cy], "route ends at house 8's box");
  const sparse = AC.routeFromHouseNumbers(blocks, AC.assignHouseNumbers(blocks, mkReads([1, 2, 3, 40, 41, 42, 43, 44])));
  assert.equal(sparse, null, "two far-apart clusters are not one walking sequence");
  const few = AC.routeFromHouseNumbers(blocks, AC.assignHouseNumbers(blocks, mkReads([1, 2, 3, 0, 0, 0, 0, 0].map((n, i) => n || 90 + i))));
  assert.equal(few, null, "fewer than 8 numbered houses is not enough to trust");
});

test("detectHouseholdBlocks excludes legend cells outside the boundary, and falls back to the bounding box when the ring is not rectangular", () => {
  // Real sheets: the detected boundary is sometimes the wavy wash outline
  // (a diamond-ish ring here), whose interior excludes whole streets of
  // real houses. The filter must then use the ring's bounding box — the
  // legend column is still outside it — instead of trusting the ring.
  const w = 600, h = 450, mask = mk(w, h);
  ring(mask, w, h, 30, 30, 570, 420, 2);                          // coverage boundary (area arg)
  for (const [x, y] of [[230, 90], [450, 90], [230, 300], [450, 300]]) ring(mask, w, h, x, y, x + 60, y + 50, 1);  // houses
  ring(mask, w, h, 40, 300, 100, 350, 1);                         // legend cell, far left
  const diamond = [[390, 20], [580, 225], [390, 430], [200, 225], [390, 20]];
  const blocks = AC.detectHouseholdBlocks(mask, w, h, { boundaryRing: diamond }, 540 * 390);
  assert.equal(blocks.length, 4, `expected the 4 houses (legend excluded via bounding box), got ${blocks.length}`);
  for (const b of blocks) assert.ok(b.cx >= 182, "no block from the legend strip survives");
});

/* A sheet in the real template style: boundary, a legend column OUTSIDE the
   boundary, and numbered household boxes in boustrophedon (snake) order. */
function numberedMap() {
  const w = 900, h = 520, mask = mk(w, h);
  ring(mask, w, h, 110, 40, 885, 480, 2);                       // coverage boundary
  for (let i = 0; i < 3; i++) ring(mask, w, h, 25, 90 + i * 100, 100, 160 + i * 100, 2);  // legend cells (outside)
  const boxes = [];
  const xs = [160, 300, 440, 580, 720];
  xs.forEach((x, i) => boxes.push({ x, y: 90, num: i + 1 }));   // row 1: 1..5 left→right
  xs.forEach((x, i) => boxes.push({ x, y: 210, num: 10 - i })); // row 2: 6..10 right→left (snake)
  for (const b of boxes) {
    ring(mask, w, h, b.x, b.y, b.x + 110, b.y + 70, 2);
    b.cx = b.x + 55; b.cy = b.y + 35;
    fillRect(mask, w, h, b.cx - 10, b.cy - 6, b.cx - 6, b.cy + 6);   // the written number (digit-like bars)
    fillRect(mask, w, h, b.cx + 4, b.cy - 6, b.cx + 8, b.cy + 6);
  }
  return { mask, w, h, boxes };
}
const readsByBox = (boxes, pick) => async (lines) => lines.map((l) => {
  const cx = l.x + l.w / 2, cy = l.y + l.h / 2;
  const b = boxes.find((b) => cx >= b.x && cx <= b.x + 110 && cy >= b.y && cy <= b.y + 70);
  return { text: b ? pick(b) : "", confidence: 92 };
});

test("autoConvert walks the route in printed house-number order (snake rows), and legend cells are not households", async () => {
  const { mask, w, h, boxes } = numberedMap();
  const result = await AC.autoConvert({ mask, w, h, colors: null, seed: { startName: "First house", endName: "Last house" } },
    { simplifyRatio: 0.004, recognize: readsByBox(boxes, (b) => String(b.num)) });
  assert.equal(result.report.routeSource, "house_numbers", "the numbers, not the ink skeleton, give the route");
  assert.equal(result.report.houseNumbersRead, 10);
  assert.equal(result.report.houseNumberMax, 10);
  assert.equal(result.report.householdBlocks, 10, "only the boxes inside the boundary count (3 legend cells excluded)");

  const route = result.features.find((f) => f.kind === "route");
  const nearPt = (p, bx, by) => Math.abs(p[0] - bx / w) < 0.01 && Math.abs(p[1] - by / h) < 0.01;
  const b1 = boxes.find((b) => b.num === 1), b10 = boxes.find((b) => b.num === 10);
  assert.ok(nearPt(route.coords[0], b1.cx, b1.cy), "route starts at house 1 (top-left)");
  assert.ok(nearPt(route.coords[route.coords.length - 1], b10.cx, b10.cy), "route ends at house 10 (snake back to the left)");
  const start = result.features.find((f) => f.route_role === "start"), end = result.features.find((f) => f.route_role === "end");
  assert.equal(start.name_en, "First house");
  assert.equal(end.name_en, "Last house");
  assert.ok(nearPt(start.coords[0], b1.cx, b1.cy) && nearPt(end.coords[0], b10.cx, b10.cy), "stops sit on the first/last numbered houses");

  const numbered = result.features.filter((f) => f.kind === "household_block" && f.style && f.style.house_number != null);
  assert.equal(numbered.length, 10, "every box carries the number read from it");
  assert.deepEqual(numbered.map((f) => f.style.house_number).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  for (const f of numbered) {
    const [cx, cy] = AC.ringCentroid(f.coords);
    const b = boxes.find((b) => b.num === f.style.house_number);
    assert.ok(Math.abs(cx - b.cx / w) < 0.02 && Math.abs(cy - b.cy / h) < 0.02, `house ${f.style.house_number}'s number sits on its own box`);
  }
});

test("autoConvert places the plan's vaccination place as a landmark when the photo found none", async () => {
  const { mask, w, h } = syntheticMap();
  const result = await AC.autoConvert({ mask, w, h, colors: null, seed: { placeName: "Lateef" } }, { simplifyRatio: 0.004 });
  const lm = result.features.filter((f) => f.kind === "landmark");
  assert.equal(lm.length, 1, "the seeded vaccination place becomes the draft's landmark");
  assert.equal(lm[0].landmark_type, "fixed_site");
  assert.equal(lm[0].name_en, "Lateef");
  assert.equal(lm[0].confidence, "unclear", "placed by the plan text, not read from the photo — the reviewer confirms/moves it");
  const start = result.features.find((f) => f.route_role === "start");
  assert.deepEqual(lm[0].coords, start.coords, "it sits at the route start until the reviewer moves it");
  assert.equal(result.report.landmarks, 1);
  assert.ok(!result.report.warnings.some((x) => /landmark/.test(x)), "and the missing-landmark warning clears");
});

test("autoConvert falls back to the drawn ink route when the house numbers are only partly read", async () => {
  const { mask, w, h, boxes } = numberedMap();
  line(mask, w, h, 170, 440, 760, 405, 3);    // a drawn route line below the boxes
  const result = await AC.autoConvert({ mask, w, h, colors: null, seed: {} },
    { simplifyRatio: 0.004, recognize: readsByBox(boxes, (b) => ([1, 2, 10].includes(b.num) ? String(b.num) : "")) });
  assert.equal(result.report.houseNumbersRead, 3);
  assert.equal(result.report.routeSource, "ink_lines", "3 numbers are not a walking sequence — draw the route from ink");
  assert.ok(result.report.warnings.some((x) => /not as a complete sequence/.test(x)), "the fallback is reported, not silent");
  assert.ok(result.features.some((f) => f.route_role === "start") && result.features.some((f) => f.route_role === "end"));
});
