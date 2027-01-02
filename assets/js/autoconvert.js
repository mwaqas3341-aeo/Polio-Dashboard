/* autoconvert.js — fully automatic conversion of an uploaded hand-drawn team
   day-map photo into computerized-map features (migration 0051, method 'ai_assist').

   The point of this module is that nobody has to trace: the photo is analysed in
   the browser and the coverage boundary, the route in walking order, the start /
   waypoint / end stops, landmarks, high-risk areas and written labels are
   extracted as image-normalised 0..1 features. Text labels are read with an
   optional OCR recognizer (tesseract.js in digitize-map.html); without it the
   geometry is still converted and the label regions are flagged for review.

   Design rule: an automatic conversion is a DRAFT. It is never approved by the
   code — a UCMO/administrator reviews it against the photo first (the migration
   keeps the approval gate: boundary + route + start + end + >=1 landmark, by a
   plan manager only). Auto features therefore carry confidence 'unclear' (or
   'clear' only when OCR actually read the words), so the review screen shows
   honestly what the machine inferred.

   Every image algorithm works on plain typed arrays (Uint8Array masks), so the
   whole pipeline is unit-testable in node (tests/autoconvert.test.js); the
   browser only supplies pixels through fromImage()/fromImageData(). */
const AutoConvert = (() => {
  "use strict";

  const D8 = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
  const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
  const tick = () => new Promise((r) => setTimeout(r, 0));

  /* ------------------------------------------------------------------ *
   *  Raster preprocessing
   * ------------------------------------------------------------------ */

  function luminance(rgba, w, h) {
    const out = new Uint8Array(w * h);
    for (let i = 0, p = 0; i < rgba.length; i += 4, p++) {
      out[p] = (rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) >> 8;
    }
    return out;
  }

  function integral(img, w, h) {
    const W = w + 1;
    const I = new Float64Array(W * (h + 1));
    for (let y = 0; y < h; y++) {
      let row = 0;
      const base = y * w, out = (y + 1) * W;
      for (let x = 0; x < w; x++) {
        row += img[base + x];
        I[out + x + 1] = I[y * W + x + 1] + row;
      }
    }
    return I;
  }

  /* Local-mean (adaptive) threshold: a pixel is ink when it is darker than its
     surroundings. Works on photos where the paper is bright but unevenly lit. */
  function adaptiveThreshold(lum, w, h, opts = {}) {
    const r = Math.max(4, Math.round(Math.min(w, h) * (opts.windowRatio || 0.03)));
    const c = opts.contrast != null ? opts.contrast : 16;
    const cap = opts.cap != null ? opts.cap : 215;
    const I = integral(lum, w, h);
    const W = w + 1;
    const out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      const y0 = Math.max(0, y - r), y1 = Math.min(h - 1, y + r);
      for (let x = 0; x < w; x++) {
        const x0 = Math.max(0, x - r), x1 = Math.min(w - 1, x + r);
        const area = (y1 - y0 + 1) * (x1 - x0 + 1);
        const sum = I[(y1 + 1) * W + x1 + 1] - I[y0 * W + x1 + 1] - I[(y1 + 1) * W + x0] + I[y0 * W + x0];
        const v = lum[y * w + x];
        out[y * w + x] = v < sum / area - c && v < cap ? 1 : 0;
      }
    }
    return out;
  }

  /* Colour families, so a route drawn in blue/red/green pen can be told apart
     from a black boundary. Returns one binary mask per family. */
  function colorMasks(rgba, w, h, opts = {}) {
    const satMin = opts.satMin != null ? opts.satMin : 0.28;
    const red = new Uint8Array(w * h), blue = new Uint8Array(w * h);
    const green = new Uint8Array(w * h), black = new Uint8Array(w * h);
    for (let p = 0, i = 0; i < rgba.length; i += 4, p++) {
      const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      const v = mx, s = mx === 0 ? 0 : (mx - mn) / mx;
      if (v < 90 || s < 0.18 || s < satMin) { black[p] = 1; continue; }
      let hue;
      if (mx === r) hue = ((g - b) / (mx - mn)) * 60;
      else if (mx === g) hue = ((b - r) / (mx - mn)) * 60 + 120;
      else hue = ((r - g) / (mx - mn)) * 60 + 240;
      if (hue < 0) hue += 360;
      if (hue < 70 || hue >= 330) red[p] = 1;       // red + orange
      else if (hue < 165) green[p] = 1;
      else blue[p] = 1;                              // blue + purple
    }
    return { red, blue, green, black };
  }

  /* ------------------------------------------------------------------ *
   *  Morphology (separable sliding-window max/min, so it stays fast)
   * ------------------------------------------------------------------ */

  function slideMax(src, n, r, dst) {
    const dq = new Int32Array(n);
    let head = 0, tail = 0;
    for (let i = 0; i < n; i++) {
      const add = i + r;
      if (add < n) {
        while (tail > head && src[dq[tail - 1]] <= src[add]) tail--;
        dq[tail++] = add;
      }
      while (dq[head] < i - r) head++;
      dst[i] = src[dq[head]];
    }
  }

  function slideMin(src, n, r, dst) {
    const dq = new Int32Array(n);
    let head = 0, tail = 0;
    for (let i = 0; i < n; i++) {
      const add = i + r;
      if (add < n) {
        while (tail > head && src[dq[tail - 1]] >= src[add]) tail--;
        dq[tail++] = add;
      }
      while (dq[head] < i - r) head++;
      dst[i] = src[dq[head]];
    }
  }

  function dilate(mask, w, h, r) {
    if (r <= 0) return new Uint8Array(mask);
    const W = w + 2 * r, H = h + 2 * r;
    const padded = new Uint8Array(W * H);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) padded[(y + r) * W + x + r] = mask[y * w + x];
    const tmp = new Uint8Array(W * H), outPad = new Uint8Array(W * H);
    const row = new Uint8Array(W), rowOut = new Uint8Array(W);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) row[x] = padded[y * W + x];
      slideMax(row, W, r, rowOut);
      for (let x = 0; x < W; x++) tmp[y * W + x] = rowOut[x];
    }
    const col = new Uint8Array(H), colOut = new Uint8Array(H);
    for (let x = 0; x < W; x++) {
      for (let y = 0; y < H; y++) col[y] = tmp[y * W + x];
      slideMax(col, H, r, colOut);
      for (let y = 0; y < H; y++) outPad[y * W + x] = colOut[y];
    }
    const out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[y * w + x] = outPad[(y + r) * W + x + r];
    return out;
  }

  function erode(mask, w, h, r) {
    if (r <= 0) return new Uint8Array(mask);
    const W = w + 2 * r, H = h + 2 * r;
    const padded = new Uint8Array(W * H).fill(1);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) padded[(y + r) * W + x + r] = mask[y * w + x];
    const tmp = new Uint8Array(W * H), outPad = new Uint8Array(W * H);
    const row = new Uint8Array(W), rowOut = new Uint8Array(W);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) row[x] = padded[y * W + x];
      slideMin(row, W, r, rowOut);
      for (let x = 0; x < W; x++) tmp[y * W + x] = rowOut[x];
    }
    const col = new Uint8Array(H), colOut = new Uint8Array(H);
    for (let x = 0; x < W; x++) {
      for (let y = 0; y < H; y++) col[y] = tmp[y * W + x];
      slideMin(col, H, r, colOut);
      for (let y = 0; y < H; y++) outPad[y * W + x] = colOut[y];
    }
    const out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[y * w + x] = outPad[(y + r) * W + x + r];
    return out;
  }

  /* Bridge small gaps in a hand-drawn outline (pen lifts, light strokes). */
  function closeGaps(mask, w, h, r) {
    return erode(dilate(mask, w, h, r), w, h, r);
  }

  /* ------------------------------------------------------------------ *
   *  Connected components (8-connected, union-find)
   * ------------------------------------------------------------------ */

  function connectedComponents(mask, w, h) {
    const n = w * h;
    const lab = new Int32Array(n).fill(-1);
    const parent = [];
    const find = (a) => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
    const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[rb] = ra; };
    let next = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (!mask[i]) continue;
        const nbs = [];
        if (x > 0 && lab[i - 1] >= 0) nbs.push(lab[i - 1]);
        if (y > 0) {
          if (lab[i - w] >= 0) nbs.push(lab[i - w]);
          if (x > 0 && lab[i - w - 1] >= 0) nbs.push(lab[i - w - 1]);
          if (x < w - 1 && lab[i - w + 1] >= 0) nbs.push(lab[i - w + 1]);
        }
        if (!nbs.length) { lab[i] = next; parent.push(next); next++; }
        else { const l = nbs[0]; for (let k = 1; k < nbs.length; k++) union(l, nbs[k]); lab[i] = l; }
      }
    }
    const map = new Map();
    for (let i = 0; i < n; i++) {
      if (!mask[i]) continue;
      const root = find(lab[i]);
      let c = map.get(root);
      if (!c) { const x = i % w, y = (i / w) | 0; c = { id: map.size, size: 0, minX: x, maxX: x, minY: y, maxY: y }; map.set(root, c); }
      const x = i % w, y = (i / w) | 0;
      c.size++;
      if (x < c.minX) c.minX = x; if (x > c.maxX) c.maxX = x;
      if (y < c.minY) c.minY = y; if (y > c.maxY) c.maxY = y;
    }
    const comps = [...map.values()];
    for (let i = 0; i < n; i++) if (mask[i]) lab[i] = map.get(find(lab[i])).id;
    return { labels: lab, comps };
  }

  function removeSpecks(mask, w, h, minSize = 8) {
    const { labels, comps } = connectedComponents(mask, w, h);
    const bad = new Set(comps.filter((c) => c.size < minSize).map((c) => c.id));
    if (!bad.size) return new Uint8Array(mask);
    const out = new Uint8Array(mask);
    for (let i = 0; i < out.length; i++) if (bad.has(labels[i])) out[i] = 0;
    return out;
  }

  const countOnes = (m) => { let n = 0; for (let i = 0; i < m.length; i++) n += m[i]; return n; };

  /* ------------------------------------------------------------------ *
   *  Contour tracing (Moore neighbour, Jacob-style stop)
   * ------------------------------------------------------------------ */

  function traceContour(mask, w, h, sx, sy) {
    const fg = (x, y) => x >= 0 && x < w && y >= 0 && y < h && mask[y * w + x] === 1;
    if (!fg(sx, sy)) return [];
    const contour = [[sx, sy]];
    let x = sx, y = sy, b = 4;                    // came from the west
    const seen = new Set();
    seen.add(((y * w + x) << 3) | b);
    for (let steps = 0; steps < w * h * 8; steps++) {
      let found = -1;
      for (let k = 0; k < 8; k++) {
        const d = (b + 1 + k) & 7;
        if (fg(x + D8[d][0], y + D8[d][1])) { found = d; break; }
      }
      if (found < 0) break;
      x += D8[found][0]; y += D8[found][1];
      b = (found + 4) & 7;
      const key = ((y * w + x) << 3) | b;
      if (seen.has(key)) break;                   // Jacob's stopping criterion
      seen.add(key);
      contour.push([x, y]);
    }
    const last = contour[contour.length - 1];
    if (last[0] !== sx || last[1] !== sy) contour.push([sx, sy]);
    return contour;
  }

  /* Outer contour of one connected component, in pixel coordinates. */
  function componentContour(mask, labels, comp, w, h) {
    let sx = -1, sy = -1;
    for (let y = comp.minY; y <= comp.maxY && sx < 0; y++) {
      for (let x = comp.minX; x <= comp.maxX; x++) {
        const i = y * w + x;
        if (labels[i] === comp.id && mask[i]) { sx = x; sy = y; break; }   // topmost-leftmost
      }
    }
    if (sx < 0) return [];
    const only = new Uint8Array(w * h);
    for (let i = 0; i < only.length; i++) only[i] = labels[i] === comp.id ? 1 : 0;
    return traceContour(only, w, h, sx, sy);
  }

  /* ------------------------------------------------------------------ *
   *  Geometry helpers
   * ------------------------------------------------------------------ */

  function polygonArea(ring) {
    let a = 0;
    for (let i = 0; i + 1 < ring.length; i++) a += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
    return Math.abs(a) / 2;
  }

  function ringPerimeter(ring) {
    let p = 0;
    for (let i = 0; i + 1 < ring.length; i++) p += Math.hypot(ring[i + 1][0] - ring[i][0], ring[i + 1][1] - ring[i][1]);
    return p;
  }

  function ringCentroid(ring) {
    let cx = 0, cy = 0, a = 0;
    for (let i = 0; i + 1 < ring.length; i++) {
      const [x0, y0] = ring[i], [x1, y1] = ring[i + 1];
      const cr = x0 * y1 - x1 * y0;
      a += cr; cx += (x0 + x1) * cr; cy += (y0 + y1) * cr;
    }
    a /= 2;
    if (Math.abs(a) < 1e-6) return [ring[0][0], ring[0][1]];
    return [cx / (6 * a), cy / (6 * a)];
  }

  function pointInPolygon(pt, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }

  function perpendicularDist(p, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    if (len < 1e-9) return Math.hypot(p[0] - a[0], p[1] - a[1]);
    return Math.abs(dy * p[0] - dx * p[1] + b[0] * a[1] - b[1] * a[0]) / len;
  }

  function douglasPeucker(points, epsilon) {
    const pts = points.map((p) => [p[0], p[1]]);
    if (pts.length < 3) return pts;
    const keep = new Array(pts.length).fill(false);
    keep[0] = keep[pts.length - 1] = true;
    const stack = [[0, pts.length - 1]];
    while (stack.length) {
      const [a, b] = stack.pop();
      let maxD = 0, idx = -1;
      for (let i = a + 1; i < b; i++) {
        const d = perpendicularDist(pts[i], pts[a], pts[b]);
        if (d > maxD) { maxD = d; idx = i; }
      }
      if (maxD > epsilon && idx > 0) { keep[idx] = true; stack.push([a, idx], [idx, b]); }
    }
    return pts.filter((_, i) => keep[i]);
  }

  function convexHull(points) {
    const pts = [...points].sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));
    if (pts.length < 3) return pts;
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lower = [];
    for (const p of pts) {
      while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
      lower.push(p);
    }
    const upper = [];
    for (let i = pts.length - 1; i >= 0; i--) {
      const p = pts[i];
      while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
      upper.push(p);
    }
    lower.pop(); upper.pop();
    return lower.concat(upper);
  }

  /* ------------------------------------------------------------------ *
   *  Skeleton + graph (route extraction)
   * ------------------------------------------------------------------ */

  function skeletonize(mask, w, h) {
    const src = new Uint8Array(mask);
    const at = (x, y) => (x < 0 || y < 0 || x >= w || y >= h) ? 0 : src[y * w + x];
    let changed = true, guard = 0;
    while (changed && guard++ < 200) {
      changed = false;
      for (let step = 0; step < 2; step++) {
        const toRemove = [];
        for (let y = 1; y < h - 1; y++) {
          for (let x = 1; x < w - 1; x++) {
            const i = y * w + x;
            if (!src[i]) continue;
            const p2 = at(x, y - 1), p3 = at(x + 1, y - 1), p4 = at(x + 1, y), p5 = at(x + 1, y + 1);
            const p6 = at(x, y + 1), p7 = at(x - 1, y + 1), p8 = at(x - 1, y), p9 = at(x - 1, y - 1);
            const B = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
            if (B < 2 || B > 6) continue;
            const seq = [p2, p3, p4, p5, p6, p7, p8, p9];
            let A = 0;
            for (let k = 0; k < 8; k++) if (seq[k] === 0 && seq[(k + 1) & 7] === 1) A++;
            if (A !== 1) continue;
            if (step === 0) { if (p2 * p4 * p6 !== 0 || p4 * p6 * p8 !== 0) continue; }
            else { if (p2 * p4 * p8 !== 0 || p2 * p6 * p8 !== 0) continue; }
            toRemove.push(i);
          }
        }
        if (toRemove.length) { changed = true; for (const i of toRemove) src[i] = 0; }
      }
    }
    return src;
  }

  function skeletonGraph(sk, w, h) {
    const n = w * h;
    const at = (x, y) => (x < 0 || y < 0 || x >= w || y >= h) ? 0 : sk[y * w + x];
    const nodeAt = new Int32Array(n).fill(-1);
    const nodes = [];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (!sk[i]) continue;
        let d = 0;
        for (const [dx, dy] of D8) if (at(x + dx, y + dy)) d++;
        if (d !== 2) { nodeAt[i] = nodes.length; nodes.push({ x, y, deg: d }); }
      }
    }
    const edges = [];
    const visited = new Set();
    const K = n + 1;
    const ekey = (p, q) => (p < q ? p * K + q : q * K + p);
    for (let i = 0; i < nodes.length; i++) {
      const nd = nodes[i];
      for (const [dx, dy] of D8) {
        const nx = nd.x + dx, ny = nd.y + dy;
        if (!at(nx, ny)) continue;
        const p = nd.y * w + nd.x, q = ny * w + nx;
        const ek = ekey(p, q);
        if (visited.has(ek)) continue;
        visited.add(ek);
        const pts = [[nd.x, nd.y], [nx, ny]];
        let px = nd.x, py = nd.y, cx = nx, cy = ny, guard = 0;
        while (nodeAt[cy * w + cx] === -1 && guard++ < n) {
          let fx = -1, fy = -1;
          for (const [ddx, ddy] of D8) {
            const tx = cx + ddx, ty = cy + ddy;
            if (!at(tx, ty) || (tx === px && ty === py)) continue;
            fx = tx; fy = ty; break;
          }
          if (fx < 0) break;
          const q2 = cy * w + cx, q3 = fy * w + fx;
          const ek2 = ekey(q2, q3);
          if (visited.has(ek2)) { cx = fx; cy = fy; break; }
          visited.add(ek2);
          pts.push([fx, fy]);
          px = cx; py = cy; cx = fx; cy = fy;
        }
        const endId = nodeAt[cy * w + cx];
        if (endId === -1) continue;
        edges.push({ a: i, b: endId, pts });
      }
    }
    if (!edges.length) {                       // a pure cycle (no endpoints/junctions)
      let startIdx = -1;
      for (let i = 0; i < n; i++) if (sk[i]) { startIdx = i; break; }
      if (startIdx >= 0) {
        const sx = startIdx % w, sy = (startIdx / w) | 0;
        const pts = [[sx, sy]];
        let px = -1, py = -1, cx = sx, cy = sy, guard = 0;
        while (guard++ < n) {
          let fx = -1, fy = -1;
          for (const [dx, dy] of D8) {
            const tx = cx + dx, ty = cy + dy;
            if (!at(tx, ty) || (tx === px && ty === py)) continue;
            fx = tx; fy = ty; break;
          }
          if (fx < 0 || (fx === sx && fy === sy)) break;
          pts.push([fx, fy]); px = cx; py = cy; cx = fx; cy = fy;
        }
        if (pts.length > 2) { nodes.push({ x: sx, y: sy, deg: 2 }); edges.push({ a: 0, b: 0, pts }); }
      }
    }
    return { nodes, edges };
  }

  function dijkstra(adj, start, n) {
    const dist = new Float64Array(n).fill(Infinity);
    const prev = new Array(n).fill(null);
    dist[start] = 0;
    const heap = [];
    const push = (d, v) => {
      heap.push([d, v]);
      let i = heap.length - 1;
      while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; const t = heap[p]; heap[p] = heap[i]; heap[i] = t; i = p; }
    };
    const pop = () => {
      const top = heap[0], last = heap.pop();
      if (heap.length) {
        heap[0] = last;
        let i = 0;
        for (;;) {
          const l = 2 * i + 1, r = l + 1; let m = i;
          if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
          if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
          if (m === i) break;
          const t = heap[m]; heap[m] = heap[i]; heap[i] = t; i = m;
        }
      }
      return top;
    };
    push(0, start);
    while (heap.length) {
      const [d, u] = pop();
      if (d > dist[u]) continue;
      for (const e of adj[u]) {
        const nd = d + e.w;
        if (nd < dist[e.to]) { dist[e.to] = nd; prev[e.to] = { from: u, ei: e.ei, rev: e.rev }; push(nd, e.to); }
      }
    }
    return { dist, prev };
  }

  /* Longest path between two loose ends of the skeleton graph — the route. */
  function longestPath(edges, nodes) {
    const n = nodes.length;
    if (!n) return [];
    if (edges.length === 1 && edges[0].a === edges[0].b) return edges[0].pts.map((p) => [p[0], p[1]]);
    const adj = Array.from({ length: n }, () => []);
    edges.forEach((e, ei) => {
      const w = Math.max(1, e.pts.length);
      if (e.a === e.b) { adj[e.a].push({ to: e.b, w, ei, rev: false }); return; }
      adj[e.a].push({ to: e.b, w, ei, rev: false });
      adj[e.b].push({ to: e.a, w, ei, rev: true });
    });
    const endpoints = nodes.map((nd, i) => i).filter((i) => adj[i].length === 1);
    const starts = endpoints.length >= 2 ? endpoints : [0];
    let best = [];
    for (const s of starts) {
      const { dist, prev } = dijkstra(adj, s, n);
      let t = s;
      for (let i = 0; i < n; i++) if (dist[i] > dist[t] && dist[i] < Infinity) t = i;
      if (!isFinite(dist[t])) continue;
      const pathEdges = [];
      let cur = t;
      while (cur !== s && prev[cur]) { pathEdges.push(prev[cur]); cur = prev[cur].from; }
      pathEdges.reverse();
      const pts = [];
      for (const pe of pathEdges) {
        const seq = pe.rev ? [...edges[pe.ei].pts].reverse() : edges[pe.ei].pts;
        for (const p of seq) {
          const last = pts[pts.length - 1];
          if (last && last[0] === p[0] && last[1] === p[1]) continue;
          pts.push([p[0], p[1]]);
        }
      }
      if (pts.length > best.length) best = pts;
    }
    return best;
  }

  /* ------------------------------------------------------------------ *
   *  Detection
   * ------------------------------------------------------------------ */

  function detectBoundary(mask, labels, comps, w, h, opts) {
    const minArea = (opts.minBoundaryAreaFrac || 0.01) * w * h;
    const maxArea = (opts.maxBoundaryAreaFrac || 0.95) * w * h;
    let best = null;
    for (const c of comps) {
      if (c.size < Math.max(20, minArea * 0.02) || c.size > maxArea) continue;
      const touches = (c.minX <= 1 ? 1 : 0) + (c.minY <= 1 ? 1 : 0) + (c.maxX >= w - 2 ? 1 : 0) + (c.maxY >= h - 2 ? 1 : 0);
      if (touches >= 3) continue;                          // the photo/sheet frame
      const ring = componentContour(mask, labels, c, w, h);
      if (ring.length < 8) continue;
      const area = polygonArea(ring);
      if (area < minArea || area > maxArea) continue;
      /* a coverage boundary is a closed REGION: its outline encloses far more
         area than the pen stroke it was drawn with. A route line (or a text
         line) has area ~= its own ink, and must not be mistaken for it. */
      if (area / c.size < (opts.minBoundarySolidity || 1.8)) continue;
      const per = ringPerimeter(ring);
      const circ = per > 0 ? (4 * Math.PI * area) / (per * per) : 0;
      const score = area * (circ > 0.12 ? 1 : 0.45);
      if (!best || score > best.score) best = { ring, area, score, circ, id: c.id };
    }
    if (!best) return null;
    return { ring: best.ring, labelId: best.id, area: best.area, circularity: best.circ };
  }

  /* Background pockets enclosed by ink, 4-connected (the complement pairing
     of the 8-connected ink components above, so a closed pen stroke always
     traps its interior). A household box — a standalone rectangle, or one
     cell of a subdivided block with shared walls — is exactly such a pocket;
     the digits written inside it are ink islands inside the pocket and do
     not break it. The coverage boundary's interior is also a pocket, and is
     excluded by relative area in detectHouseholdBlocks. */
  function enclosedPockets(mask, w, h) {
    const labels = new Int32Array(w * h).fill(-1);
    const comps = [];
    const stack = [];
    for (let start = 0; start < w * h; start++) {
      if (mask[start] || labels[start] >= 0) continue;
      const id = comps.length;
      const c = { id, size: 0, minX: w, maxX: -1, minY: h, maxY: -1, sx: 0, sy: 0 };
      stack.length = 0;
      stack.push(start);
      labels[start] = id;
      while (stack.length) {
        const i = stack.pop();
        const x = i % w, y = (i / w) | 0;
        c.size++;
        c.sx += x; c.sy += y;
        if (x < c.minX) c.minX = x; if (x > c.maxX) c.maxX = x;
        if (y < c.minY) c.minY = y; if (y > c.maxY) c.maxY = y;
        const nb = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1];
        for (const n of nb) {
          if (n >= 0 && !mask[n] && labels[n] < 0) { labels[n] = id; stack.push(n); }
        }
      }
      comps.push(c);
    }
    return { labels, comps };
  }

  /* Household blocks: enclosed pockets of plausible box size/shape. Letter
     counters ('o', 'a', …) are far below the minimum area/dimension; the
     boundary interior and the sheet frame are excluded by area. Returns
     pixel-space rings (outer contour of each pocket) in reading order. */
  function detectHouseholdBlocks(mask, w, h, opts = {}, boundaryArea = 0) {
    const { labels, comps } = enclosedPockets(mask, w, h);
    const minArea = Math.max(120, (opts.minBlockAreaFrac != null ? opts.minBlockAreaFrac : 0.0002) * w * h);
    let maxArea = (opts.maxBlockAreaFrac != null ? opts.maxBlockAreaFrac : 0.2) * w * h;
    // The boundary interior pocket is ~the boundary's whole area; a block is
    // only part of it. Without a detected boundary, be stricter still.
    maxArea = Math.min(maxArea, boundaryArea > 0 ? 0.65 * boundaryArea : 0.12 * w * h);
    const minDim = Math.max(8, Math.round(Math.min(w, h) * (opts.minBlockDimRatio != null ? opts.minBlockDimRatio : 0.014)));
    const maxBlocks = opts.maxHouseholdBlocks || 200;
    const cands = [];
    for (const c of comps) {
      if (c.minX <= 0 || c.minY <= 0 || c.maxX >= w - 1 || c.maxY >= h - 1) continue;  // outside the sheet
      if (c.size < minArea || c.size > maxArea) continue;
      const bw = c.maxX - c.minX + 1, bh = c.maxY - c.minY + 1;
      if (bw < minDim || bh < minDim) continue;
      const aspect = bw / bh;
      if (aspect < 0.25 || aspect > 4) continue;
      if (c.size / (bw * bh) < 0.45) continue;                                          // not box-shaped
      // Outer contour of this pocket alone (digits inside are holes; the
      // Moore tracer follows the outer ring, inset by the stroke width).
      const only = new Uint8Array(w * h);
      let sx = -1, sy = -1;
      for (let y = c.minY; y <= c.maxY; y++) {
        for (let x = c.minX; x <= c.maxX; x++) {
          const i = y * w + x;
          if (labels[i] === c.id) { only[i] = 1; if (sx < 0) { sx = x; sy = y; } }
        }
      }
      if (sx < 0) continue;
      const ring = traceContour(only, w, h, sx, sy);
      if (ring.length < 8) continue;
      const ringArea = polygonArea(ring);
      if (ringArea < 0.45 * c.size) continue;
      // How rectangular is the pocket's outline? A drawn box scores ~1;
      // the irregular spaces between streets score much lower. (Unlike the
      // pixel solidity above, this is unaffected by digits inside the box.)
      cands.push({
        ring, size: c.size, minX: c.minX, maxX: c.maxX, minY: c.minY, maxY: c.maxY,
        cx: c.size ? c.sx / c.size : (c.minX + c.maxX) / 2, cy: c.size ? c.sy / c.size : (c.minY + c.maxY) / 2,
        rect: ringArea / Math.max(1, bw * bh),
      });
    }
    /* The sheet's household boxes are small and near-uniform (a numbered
       box per house); the spaces between streets also trap pockets, but
       they are orders of magnitude larger and irregular. So: require a
       rectangular outline, and when there are enough rectangular pockets
       to judge the sheet's typical box size (the median), reject pockets
       far larger than that typical box. Largest-first capping — the old
       behaviour — did the opposite, keeping the giant street spaces and
       dropping the actual house boxes. */
    const regular = cands.filter((b) => b.rect >= 0.62);
    let final = regular;
    if (regular.length >= 8) {
      const sizes = regular.map((b) => b.size).sort((a, b2) => a - b2);
      const median = sizes[Math.floor(sizes.length / 2)];
      const ceiling = Math.max(8 * median, 0.015 * w * h);
      final = regular.filter((b) => b.size <= ceiling);
    }
    // Over the cap: keep the most rectangular pockets, then reading order.
    final.sort((a, b) => (b.rect - a.rect) || (a.minY - b.minY) || (a.minX - b.minX));
    const kept = final.slice(0, maxBlocks);
    /* Household boxes live INSIDE the coverage boundary. The sheet template
       also draws legend cells and a title box outside it (left column /
       top), and those used to be counted as households. Applied AFTER the
       size selection above, so excluding them cannot disturb the median
       box size. Two safeguards learned from real sheets, where the
       detected "boundary" is sometimes the wavy wash outline around the
       area rather than the straight coverage rectangle (that outline's
       interior excludes whole streets of real houses):
         - the ring is trusted only when it is actually rectangular (its
           area fills most of its bounding box); otherwise its BOUNDING
           BOX is used instead (the legend column still falls outside it,
           while houses near the rectangle's corners survive);
         - either way the exclusion applies only if at least 40% of the
           selected blocks survive (a legend column is ~48 pockets and can
           rival the detected houses in count), and the box must not cover
           nearly the whole sheet. Otherwise keep everything. */
    if (opts.boundaryRing && opts.boundaryRing.length >= 3 && kept.length) {
      const ring = opts.boundaryRing;
      let rMinX = Infinity, rMaxX = -Infinity, rMinY = Infinity, rMaxY = -Infinity;
      for (const [px, py] of ring) {
        if (px < rMinX) rMinX = px; if (px > rMaxX) rMaxX = px;
        if (py < rMinY) rMinY = py; if (py > rMaxY) rMaxY = py;
      }
      const bboxArea = Math.max(1, (rMaxX - rMinX + 1) * (rMaxY - rMinY + 1));
      const rectangular = polygonArea(ring) / bboxArea >= 0.72;
      const keepAtLeast = Math.max(3, Math.ceil(kept.length * 0.4));
      let pool = null;
      if (rectangular) {
        const inside = kept.filter((b) => pointInPolygon([b.cx, b.cy], ring));
        if (inside.length >= keepAtLeast) pool = inside;
      }
      if (!pool && bboxArea <= 0.92 * w * h) {
        const ex = 0.03 * w, ey = 0.03 * h;
        const inside = kept.filter((b) => b.cx >= rMinX - ex && b.cx <= rMaxX + ex && b.cy >= rMinY - ey && b.cy <= rMaxY + ey);
        if (inside.length >= keepAtLeast) pool = inside;
      }
      if (pool) {
        kept.length = 0;
        kept.push(...pool);
      }
    }
    kept.sort((a, b) => (a.minY - b.minY) || (a.minX - b.minX));
    return kept.map((b) => ({
      ring: b.ring, size: b.size, cx: b.cx, cy: b.cy,
      minX: b.minX, maxX: b.maxX, minY: b.minY, maxY: b.maxY,
    }));
  }

  /* The number written inside a household box is the team's walking order:
     house 1 first, then 2, 3, … up to the sheet's household total. So the
     route is not a line to trace at all — it is the box centroids in
     ascending number order. That also makes the route immune to the photo
     being upside down (the numbers still sort the same way). */

  /* A read counts as a house number only when the crop is essentially just
     digits: "Ward No. 6" or "Plot 12" are not house 6 / house 12. */
  function parseHouseNumber(text) {
    if (text == null) return null;
    const t = String(text).trim();
    if (!t) return null;
    const digits = t.replace(/[^0-9]/g, "");
    if (!digits || digits.length > 3) return null;
    const letters = (t.match(/[A-Za-z]/g) || []).length;
    if (letters > digits.length) return null;
    const n = parseInt(digits, 10);
    return n >= 1 ? n : null;
  }

  const blockCentroidOf = (b) => {
    if (b && b.cx != null && b.cy != null) return [b.cx, b.cy];
    if (b && b.ring && b.ring.length) return ringCentroid(b.ring);
    return [0, 0];
  };

  /* Match OCR reads to the boxes they were written in. Reads are processed
     most-confident first, so when two boxes claim the same number (a
     misread digit), the better read wins and the other box stays
     unnumbered instead of being silently renumbered. `reads` items:
     { text, cx, cy, conf, line? } in pixel coordinates. */
  function assignHouseNumbers(blocks, reads, opts = {}) {
    const byBlock = new Map();
    const byNum = new Map();
    const usedReads = new Set();
    const confOf = (r) => (r && r.conf != null && isFinite(Number(r.conf)) ? Number(r.conf) : 0);
    const ordered = [...(reads || [])].sort((a, b) => confOf(b) - confOf(a));
    const ctrs = (blocks || []).map(blockCentroidOf);
    for (const read of ordered) {
      const num = parseHouseNumber(read.text);
      if (!num || read.cx == null || read.cy == null) continue;
      let idx = -1;
      for (let i = 0; i < blocks.length; i++) {
        if (blocks[i].ring && pointInPolygon([read.cx, read.cy], blocks[i].ring)) { idx = i; break; }
      }
      if (idx < 0) {
        for (let i = 0; i < blocks.length; i++) {
          const b = blocks[i];
          if (b.minX != null && read.cx >= b.minX && read.cx <= b.maxX && read.cy >= b.minY && read.cy <= b.maxY) { idx = i; break; }
        }
      }
      if (idx < 0) {
        let bestD = Infinity;
        for (let i = 0; i < blocks.length; i++) {
          const d = Math.hypot(ctrs[i][0] - read.cx, ctrs[i][1] - read.cy);
          const b = blocks[i];
          const diag = b.minX != null ? Math.hypot(b.maxX - b.minX + 1, b.maxY - b.minY + 1) : 0;
          if (d < bestD && d <= Math.max(12, diag * 0.75)) { bestD = d; idx = i; }
        }
      }
      if (idx < 0 || byBlock.has(idx) || byNum.has(num)) continue;
      byBlock.set(idx, { num, conf: confOf(read), read });
      byNum.set(num, idx);
      usedReads.add(read);
    }
    return { byBlock, byNum, usedReads };
  }

  /* Turn the numbered boxes into the walking route — but only when the
     reads form a credible sequence: enough houses, nearly every number
     between the first and the last present, numbering starting near 1,
     and no huge jump (a jump usually means two areas or misreads). When
     the sequence is not credible this returns null and the caller falls
     back to the drawn ink lines. */
  function routeFromHouseNumbers(blocks, assignments, opts = {}) {
    const byBlock = assignments && assignments.byBlock ? assignments.byBlock : assignments;
    if (!byBlock || typeof byBlock.forEach !== "function" || !blocks || !blocks.length) return null;
    const entries = [];
    byBlock.forEach((a, i) => { if (blocks[i]) entries.push({ i, num: a.num }); });
    entries.sort((x, y) => x.num - y.num);
    const count = entries.length;
    if (count < (opts.minNumberedHouses || 8)) return null;
    const min = entries[0].num, max = entries[count - 1].num, span = max - min + 1;
    const coverage = count / span;
    if (coverage < (opts.minSequenceCoverage || 0.7)) return null;
    if (min > (opts.maxFirstNumber || 10)) return null;
    let maxGap = 1;
    for (let k = 1; k < entries.length; k++) maxGap = Math.max(maxGap, entries[k].num - entries[k - 1].num);
    if (maxGap > Math.max(6, span * 0.25)) return null;
    const ctrs = blocks.map(blockCentroidOf);
    return {
      pts: entries.map((e) => ctrs[e.i]),
      numbers: entries.map((e) => e.num),
      count, min, max, coverage: Math.round(coverage * 1000) / 1000,
    };
  }

  function detectRoute(mask, w, h, boundaryLabelId, labels, colors, opts) {
    const withoutBoundary = (src) => {
      const out = new Uint8Array(src);
      if (boundaryLabelId != null && labels) {
        for (let i = 0; i < out.length; i++) if (labels[i] === boundaryLabelId) out[i] = 0;
      }
      return out;
    };
    const cands = [];
    if (colors) {
      for (const c of ["blue", "red", "green"]) {
        if (!colors[c]) continue;
        // The boundary is excluded from colour candidates too (it was only
        // removed from the ink candidate): a purple boundary otherwise
        // floods the blue mask and its ring wins as a bogus "route".
        const clean = removeSpecks(withoutBoundary(colors[c]), w, h, Math.max(4, Math.round(w * h * 0.000008)));
        if (countOnes(clean) > Math.max(20, w * h * 0.0005)) cands.push({ name: c, mask: clean });
      }
    }
    cands.push({ name: "ink", mask: withoutBoundary(mask) });
    /* A route is an open path between two different places. Closed loops
       (a box outline, a ring) can be the longest skeleton around, but they
       are not a route — prefer the longest OPEN path, fall back to any. */
    const endsApart = (path) => {
      if (path.length < 2) return false;
      const a = path[0], b = path[path.length - 1];
      return Math.hypot(b[0] - a[0], b[1] - a[1]) > Math.max(10, Math.min(w, h) * 0.03);
    };
    let bestOpen = null, bestAny = null;
    for (const c of cands) {
      const sk = skeletonize(c.mask, w, h);
      const g = skeletonGraph(sk, w, h);
      const path = longestPath(g.edges, g.nodes);
      if (path.length < 2) continue;
      if (!bestAny || path.length > bestAny.length) bestAny = { name: c.name, path, length: path.length };
      if (endsApart(path) && (!bestOpen || path.length > bestOpen.length)) bestOpen = { name: c.name, path, length: path.length };
    }
    return bestOpen || bestAny;
  }

  /* Group small ink components into text lines (letters side by side). */
  function detectTextLines(comps, w, h, opts = {}) {
    const maxH = Math.max(6, Math.round(Math.min(w, h) * (opts.lineHeightRatio || 0.06)));
    const cand = comps.filter((c) => {
      const bw = c.maxX - c.minX + 1, bh = c.maxY - c.minY + 1;
      return bh >= 3 && bh <= maxH && bw <= Math.min(w, maxH * 6) && c.size >= 4 && c.size <= maxH * maxH * 3;
    });
    if (!cand.length) return [];
    const parent = cand.map((_, i) => i);
    const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
    const uni = (a, b) => { a = find(a); b = find(b); if (a !== b) parent[b] = a; };
    for (let i = 0; i < cand.length; i++) {
      for (let j = i + 1; j < cand.length; j++) {
        const a = cand[i], b = cand[j];
        const oy = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
        const minH = Math.min(a.maxY - a.minY + 1, b.maxY - b.minY + 1);
        if (oy <= minH * 0.4) continue;
        const gap = Math.max(0, Math.max(a.minX, b.minX) - Math.min(a.maxX, b.maxX));
        if (gap <= maxH * 2.5) uni(i, j);
      }
    }
    const groups = new Map();
    cand.forEach((c, i) => {
      const r = find(i);
      if (!groups.has(r)) groups.set(r, []);
      groups.get(r).push(c);
    });
    const lines = [];
    for (const g of groups.values()) {
      const minX = Math.min(...g.map((c) => c.minX)), maxX = Math.max(...g.map((c) => c.maxX));
      const minY = Math.min(...g.map((c) => c.minY)), maxY = Math.max(...g.map((c) => c.maxY));
      lines.push({ minX, maxX, minY, maxY, width: maxX - minX + 1, height: maxY - minY + 1, comps: g });
    }
    lines.sort((a, b) => (a.minY - b.minY) || (a.minX - b.minX));
    return lines;
  }

  /* A compact symbol (cross / solid square) next to writing, used only when OCR
     did not name it. Deliberately conservative: a false landmark is worse than
     a missing one, because approval needs at least one landmark. */
  function classifySymbol(comp, mask, w, h) {
    const bw = comp.maxX - comp.minX + 1, bh = comp.maxY - comp.minY + 1;
    if (bw < 4 || bh < 4) return null;
    const aspect = bw / bh, fill = comp.size / (bw * bh);
    const cy = Math.floor((comp.minY + comp.maxY) / 2), cx = Math.floor((comp.minX + comp.maxX) / 2);
    let rowFill = 0, colFill = 0;
    for (let x = comp.minX; x <= comp.maxX; x++) if (mask[cy * w + x]) rowFill++;
    for (let y = comp.minY; y <= comp.maxY; y++) if (mask[y * w + cx]) colFill++;
    if (aspect > 0.6 && aspect < 1.7 && rowFill / bw > 0.75 && colFill / bh > 0.75 && fill < 0.65) return "health_facility";
    if (fill > 0.8 && bw <= 14 && bh <= 14) return "school";
    return null;
  }

  const LANDMARK_KEYWORDS = {
    mosque: ["mosque", "masjid", "masjed", "masjit", "mosqe", "jamia"],
    madrassa: ["madrassa", "madrasa", "madrassah", "madarssa", "madressa", "madarsa"],
    school: ["school", "primary", "elementary", "gps", "ggms", "ggps", "high school"],
    market: ["market", "bazar", "bazaar", "mandi", "shop", "chowk"],
    health_facility: ["hospital", "health", "dispensary", "clinic", "bhu", "rhc", "thq", "doctor", "medical"],
    fixed_site: ["fixed site", "fixed", "centre", "center"],
    transit_point: ["transit", "bus stand", "bus stop", "pickup", "stop"],
    dera: ["dera", "haveli", "killi"],
    water_body: ["water", "pond", "canal", "river", "tubewell", "tube well", "hand pump", "pump", "dhand"],
    road: ["road", "street", "gali", "lane", "avenue", "muhalla"],
  };

  function keywordToLandmarkType(text) {
    if (!text) return null;
    const t = String(text).toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ");
    const words = t.split(/\s+/).filter(Boolean);
    if (!words.length) return null;
    for (const [type, kws] of Object.entries(LANDMARK_KEYWORDS)) {
      for (const kw of kws) {
        if (kw.includes(" ")) { if (t.includes(kw)) return type; }
        else if (words.includes(kw)) return type;
      }
    }
    return null;
  }

  /* ------------------------------------------------------------------ *
   *  Normalisation
   * ------------------------------------------------------------------ */

  function normalizeRing(ring, w, h, eps) {
    if (!ring || ring.length < 3) return null;
    const pts = ring.map(([x, y]) => [x, y]);
    if (pts[0][0] !== pts[pts.length - 1][0] || pts[0][1] !== pts[pts.length - 1][1]) pts.push([pts[0][0], pts[0][1]]);
    let simp = douglasPeucker(pts, eps);
    if (simp.length < 4) simp = pts.slice(0, 4);
    simp[simp.length - 1] = [simp[0][0], simp[0][1]];
    return simp.map(([x, y]) => [clamp01(x / w), clamp01(y / h)]);
  }

  function normalizeLine(pts, w, h, eps) {
    if (!pts || pts.length < 2) return null;
    let simp = douglasPeucker(pts.map((p) => [p[0], p[1]]), eps);
    if (simp.length < 2) simp = [pts[0], pts[pts.length - 1]];
    return simp.map(([x, y]) => [clamp01(x / w), clamp01(y / h)]);
  }

  const ptNorm = (x, y, w, h) => [clamp01(x / w), clamp01(y / h)];

  /* ------------------------------------------------------------------ *
   *  The pipeline
   * ------------------------------------------------------------------ */

  async function autoConvert(input, opts = {}) {
    const mask = input.mask, w = input.w, h = input.h;
    const colors = input.colors || null;
    const seed = input.seed || {};
    const warnings = [];
    const features = [];
    let n = 0;
    const fid = () => "auto-" + ++n;
    const eps = Math.max(1.2, Math.min(w, h) * (opts.simplifyRatio || 0.004));
    const progress = (t) => { if (opts.onProgress) opts.onProgress(t); };

    progress("Finding the coverage boundary…");
    await tick();
    const { labels, comps } = connectedComponents(mask, w, h);
    const boundary = detectBoundary(mask, labels, comps, w, h, opts);
    if (boundary) {
      const ring = normalizeRing(boundary.ring, w, h, eps);
      if (ring) {
        features.push({ id: fid(), kind: "coverage_boundary", geom_type: "polygon", coords: ring, name_en: seed.areaName || null, confidence: boundary.circularity > 0.2 ? "clear" : "unclear", auto: true });
      } else warnings.push("boundary found but too small to keep");
    } else warnings.push("no closed coverage boundary detected — trace or draw one");

    /* Household boxes are found before the route: each box carries its
       printed house number, and that number order — not the ink skeleton —
       is the walking route. Boxes outside the boundary (the sheet's legend
       column and title box) are excluded here. */
    let blocks = [];
    if (opts.detectHouseholdBlocks !== false) {
      blocks = detectHouseholdBlocks(mask, w, h,
        { ...opts, boundaryRing: boundary ? boundary.ring : null },
        boundary ? boundary.area : 0);
    }

    progress("Reading the labels…");
    await tick();
    const lines = detectTextLines(comps, w, h, opts);
    let texts = null;
    if (opts.recognize && lines.length) {
      try {
        texts = await opts.recognize(lines.map((l) => ({ x: l.minX, y: l.minY, w: l.width, h: l.height })), opts.image || null);
      } catch (e) {
        warnings.push("label reading failed: " + (e && e.message ? e.message : e));
      }
    }
    const lineMeta = lines.map((l, i) => {
      const raw = texts ? texts[i] : null;
      const text = typeof raw === "string" ? raw : (raw && raw.text) || "";
      const conf = raw && raw.confidence != null ? raw.confidence : null;
      return { ...l, text: String(text || "").replace(/\s+/g, " ").trim(), conf };
    });

    /* House numbers first: the route is the numbered boxes in ascending
       order (house 1 → house N). This is the order the team actually
       walks, and it is unaffected by the photo being upside down. The
       drawn ink lines are only a fallback when the numbers do not read
       as a credible sequence. */
    const used = new Set();
    const reads = lineMeta.map((lm) => ({ text: lm.text, conf: lm.conf, cx: (lm.minX + lm.maxX) / 2, cy: (lm.minY + lm.maxY) / 2, line: lm }));
    const numberAssign = assignHouseNumbers(blocks, reads);
    numberAssign.usedReads.forEach((r) => { if (r.line) used.add(r.line); });
    const numberRoute = routeFromHouseNumbers(blocks, numberAssign, opts);
    /* A box whose writing reads "Plot" is an empty plot, not a household:
       still drawn (the reviewer sees it) but marked, never counted as a
       numbered house. */
    const plotBlocks = new Set();
    for (const lm of lineMeta) {
      if (!/\bplots?\b/i.test(lm.text || "")) continue;
      const c = [(lm.minX + lm.maxX) / 2, (lm.minY + lm.maxY) / 2];
      const bi = blocks.findIndex((b) => b.ring && pointInPolygon(c, b.ring));
      if (bi >= 0) { plotBlocks.add(bi); used.add(lm); }
    }

    progress("Following the route…");
    await tick();
    let routeSource = null;
    if (numberRoute) {
      const line = normalizeLine(numberRoute.pts, w, h, eps);
      if (line && line.length >= 2) {
        routeSource = "house_numbers";
        features.push({ id: fid(), kind: "route", geom_type: "line", coords: line, confidence: "unclear", auto: true });
        const waypoints = pickWaypoints(line).slice(0, 6);
        features.push({ id: fid(), kind: "route_stop", geom_type: "point", route_role: "start", seq: 1, coords: [line[0]], name_en: seed.startName || null, confidence: "unclear", auto: true });
        waypoints.forEach((p, i) => features.push({ id: fid(), kind: "route_stop", geom_type: "point", route_role: "waypoint", seq: i + 2, coords: [p], confidence: "unclear", auto: true }));
        features.push({ id: fid(), kind: "route_stop", geom_type: "point", route_role: "end", seq: waypoints.length + 2, coords: [line[line.length - 1]], name_en: seed.endName || null, confidence: "unclear", auto: true });
      }
    }
    if (!routeSource) {
      if (numberAssign.byBlock.size >= 3) {
        warnings.push(`house numbers were read on ${numberAssign.byBlock.size} boxes but not as a complete sequence — the route follows the drawn ink lines instead; check the numbers against the sheet`);
      }
      const route = detectRoute(mask, w, h, boundary ? boundary.labelId : null, labels, colors, opts);
      if (route && route.path.length >= 2) {
        const line = normalizeLine(route.path, w, h, eps);
        if (line && line.length >= 2) {
          routeSource = "ink_lines";
          features.push({ id: fid(), kind: "route", geom_type: "line", coords: line, confidence: "unclear", auto: true });
          const stopInfo = buildStops(line, seed);
          if (stopInfo.start) {
            features.push({ id: fid(), kind: "route_stop", geom_type: "point", route_role: "start", seq: 1, coords: [stopInfo.start], name_en: seed.startName || null, confidence: "unclear", auto: true });
          }
          stopInfo.waypoints.forEach((p, i) => features.push({ id: fid(), kind: "route_stop", geom_type: "point", route_role: "waypoint", seq: i + 2, coords: [p], confidence: "unclear", auto: true }));
          if (stopInfo.end) {
            features.push({ id: fid(), kind: "route_stop", geom_type: "point", route_role: "end", seq: stopInfo.waypoints.length + 2, coords: [stopInfo.end], name_en: seed.endName || null, confidence: "unclear", auto: true });
          }
        } else warnings.push("route found but too short to keep");
      } else warnings.push("no route line detected — draw the walking route");
    }
    for (const lm of lineMeta) {
      if (used.has(lm)) continue;              // a house number or a "Plot" cell, already placed
      const type = keywordToLandmarkType(lm.text);
      if (!type) continue;
      used.add(lm);
      features.push({
        id: fid(), kind: "landmark", landmark_type: type, geom_type: "point",
        coords: [ptNorm((lm.minX + lm.maxX) / 2, (lm.minY + lm.maxY) / 2, w, h)],
        name_en: lm.text || null,
        confidence: confToConfidence(lm.conf),
        auto: true,
      });
    }

    /* written labels that are not landmarks */
    let labelCount = 0;
    for (const lm of lineMeta) {
      if (used.has(lm) || labelCount >= (opts.maxLabels || 25)) continue;
      if (lm.width < Math.max(10, lm.height * 1.5)) continue;      // a symbol, not a line of writing
      labelCount++;
      features.push({
        id: fid(), kind: "label", geom_type: "point",
        coords: [ptNorm((lm.minX + lm.maxX) / 2, (lm.minY + lm.maxY) / 2, w, h)],
        name_en: lm.text || null,
        confidence: lm.text ? confToConfidence(lm.conf) : "illegible",
        auto: true,
      });
    }

    /* symbols with no readable label */
    if (opts.detectSymbols !== false) {
      const inLine = new Set();
      for (const lm of lines) for (const c of lm.comps) inLine.add(c.id);
      let sym = 0;
      for (const c of comps) {
        if (sym >= (opts.maxSymbolLandmarks || 6)) break;
        if (inLine.has(c.id)) continue;
        const type = classifySymbol(c, mask, w, h);
        if (!type) continue;
        sym++;
        features.push({
          id: fid(), kind: "landmark", landmark_type: type, geom_type: "point",
          coords: [ptNorm((c.minX + c.maxX) / 2, (c.minY + c.maxY) / 2, w, h)],
          name_en: null, confidence: "unclear", auto: true,
        });
      }
    }

    /* The plan names the team's community vaccination place (a house/shop —
       often the start). If the photo yielded no landmark at all, place that
       named place at the route start so the draft can satisfy the ≥1-landmark
       approval rule; it is flagged 'unclear' for the reviewer to move. Nothing
       is invented when the plan does not name a place. */
    if (seed.placeName && opts.detectPlaceLandmark !== false && !features.some((f) => f.kind === "landmark")) {
      const startStop = features.find((f) => f.kind === "route_stop" && f.route_role === "start");
      const routeF = features.find((f) => f.kind === "route");
      const pt = startStop ? startStop.coords[0] : routeF ? routeF.coords[0] : null;
      if (pt) features.push({ id: fid(), kind: "landmark", landmark_type: "fixed_site", geom_type: "point", coords: [pt], name_en: String(seed.placeName), confidence: "unclear", auto: true });
    }

    progress("Shading high-risk areas…");
    await tick();
    if (colors && colors.red && opts.detectHighRisk !== false) {
      const red = removeSpecks(colors.red, w, h, Math.max(10, Math.round(w * h * 0.00002)));
      const rl = connectedComponents(red, w, h);
      for (const c of rl.comps) {
        if (c.size < (opts.minHrpAreaFrac || 0.002) * w * h) continue;
        const bw = c.maxX - c.minX + 1, bh = c.maxY - c.minY + 1;
        if (Math.max(bw, bh) / Math.max(1, Math.min(bw, bh)) > 5) continue;   // a line, not an area
        const ring = componentContour(red, rl.labels, c, w, h);
        const area = polygonArea(ring);
        if (area > 0 && c.size / area < 0.3) continue;                        // a thin outline, not shading
        const poly = normalizeRing(ring, w, h, eps);
        if (poly) features.push({ id: fid(), kind: "high_risk_area", geom_type: "polygon", coords: poly, name_en: "High-risk area", confidence: "unclear", auto: true });
      }
    }

    /* Household blocks: the boxes drawn on the sheet (standalone rectangles
       or cells of a subdivision). Their household/child counts are NOT read
       automatically — each box is flagged 'unclear' for the reviewer to
       count in the panel. */
    progress("Boxing household blocks…");
    await tick();
    if (opts.detectHouseholdBlocks !== false) {
      blocks.forEach((b, bi) => {
        const poly = normalizeRing(b.ring, w, h, eps);
        if (!poly) return;
        const f = { id: fid(), kind: "household_block", geom_type: "polygon", coords: poly, confidence: "unclear", auto: true };
        const style = {};
        const a = numberAssign.byBlock.get(bi);
        if (a) { f.house_number = a.num; style.house_number = a.num; }
        if (plotBlocks.has(bi)) { f.name_en = "Plot"; style.plot = true; }
        if (Object.keys(style).length) f.style = style;
        features.push(f);
      });
      if (!features.some((f) => f.kind === "household_block")) {
        warnings.push("no household blocks detected — draw them with the Household block tool and add each box's counts");
      }
    }

    if (!features.some((f) => f.kind === "landmark")) {
      warnings.push("no landmark detected — name a mosque / school / market so the map can be approved");
    }

    const report = {
      boundary: features.some((f) => f.kind === "coverage_boundary"),
      routePoints: (features.find((f) => f.kind === "route") || { coords: [] }).coords.length,
      start: features.some((f) => f.route_role === "start"),
      end: features.some((f) => f.route_role === "end"),
      waypoints: features.filter((f) => f.route_role === "waypoint").length,
      landmarks: features.filter((f) => f.kind === "landmark").length,
      labels: features.filter((f) => f.kind === "label").length,
      highRisk: features.filter((f) => f.kind === "high_risk_area").length,
      householdBlocks: features.filter((f) => f.kind === "household_block").length,
      routeSource: routeSource || null,
      houseNumbersRead: numberAssign.byBlock.size,
      houseNumberMax: numberRoute ? numberRoute.max : null,
      textLines: lines.length,
      warnings,
    };
    progress("");
    return { method: "ai_assist", features, report };
  }

  function confToConfidence(conf) {
    if (conf == null) return "unclear";
    const c = Number(conf);
    if (!isFinite(c)) return "unclear";
    if (c >= 70) return "clear";
    if (c >= 40) return "unclear";
    return "illegible";
  }

  /* Sharp turns along an ordered line, used as waypoint stops. Does not
     reorder the line — callers decide the direction (house numbers say
     which end is the start; the ink fallback guesses top-left). */
  function pickWaypoints(ordered) {
    const waypoints = [];
    if (!ordered || ordered.length < 3) return waypoints;
    for (let i = 1; i < ordered.length - 1; i++) {
      const p0 = ordered[i - 1], p1 = ordered[i], p2 = ordered[i + 1];
      const v1x = p1[0] - p0[0], v1y = p1[1] - p0[1], v2x = p2[0] - p1[0], v2y = p2[1] - p1[1];
      const l1 = Math.hypot(v1x, v1y), l2 = Math.hypot(v2x, v2y);
      if (l1 < 1e-6 || l2 < 1e-6) continue;
      const ang = Math.acos(Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (l1 * l2)))) * 180 / Math.PI;
      if (ang > 55) {
        const last = waypoints[waypoints.length - 1];
        if (!last || Math.hypot(p1[0] - last[0], p1[1] - last[1]) > 0.04) waypoints.push(p1);
      }
    }
    return waypoints;
  }

  /* Build the ordered route + its stops. The start is taken as the end nearer
     the top-left of the sheet (the usual convention); the reviewer can flip it. */
  function buildStops(line, seed) {
    if (!line || line.length < 2) return { line: null, start: null, end: null, waypoints: [] };
    const a = line[0], b = line[line.length - 1];
    const ordered = a[0] + a[1] <= b[0] + b[1] ? line : [...line].reverse();
    return { line: ordered, start: ordered[0], end: ordered[ordered.length - 1], waypoints: pickWaypoints(ordered).slice(0, 6) };
  }

  /* ------------------------------------------------------------------ *
   *  Browser glue (the only place that touches canvas / OCR)
   * ------------------------------------------------------------------ */

  const UNREADABLE_MSG = "The map photo could not be read for auto-conversion: the browser blocked reading its pixels (the canvas was tainted because the photo was loaded without cross-origin/CORS permission). Reload the page and try again, or trace the map by hand.";
  function unreadableError(detail) {
    const e = new Error(UNREADABLE_MSG + (detail ? " (" + detail + ")" : ""));
    e.name = "SecurityError";
    return e;
  }

  function imageToCanvas(img, maxDim) {
    const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
    if (!iw || !ih) throw new Error("The map photo has no size");
    const scale = Math.min(1, (maxDim || 1200) / Math.max(iw, ih));
    const w = Math.max(1, Math.round(iw * scale)), h = Math.max(1, Math.round(ih * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, w, h);
    let rgba;
    try {
      rgba = ctx.getImageData(0, 0, w, h).data;
    } catch (e) {
      // A cross-origin photo loaded without CORS (img.crossOrigin="anonymous")
      // taints the canvas and getImageData throws a SecurityError. Name the
      // real problem instead of surfacing the browser's getImageData message.
      // fromImage() catches this and retries via a same-origin blob (below).
      throw unreadableError();
    }
    return { canvas, ctx, w, h, rgba };
  }

  /* Fetch a photo URL as a same-origin source whose pixels may be read.
     The displayed <img> (Supabase Storage, cross-origin) can taint a canvas
     depending on how it was loaded/cached and on the signed URL's redirect,
     even with crossorigin="anonymous" — a blob:/ImageBitmap source cannot:
     it is same-origin, so getImageData always succeeds. fetch(signedUrl) is
     the pattern the rest of the app already uses for stored pictures
     (hashOf in digitize-map.html, ImgTools.rotateStored). */
  async function readableSourceFromUrl(url) {
    if (!url || typeof fetch !== "function") throw unreadableError("no photo address to fetch");
    const res = await fetch(url);
    if (!res || res.ok === false) throw unreadableError("the photo download failed (HTTP " + (res && res.status) + ")");
    const blob = await res.blob();
    if (typeof createImageBitmap === "function") {
      try {
        return { source: await createImageBitmap(blob, { imageOrientation: "from-image" }), revoke: null };
      } catch (e) { /* fall through to the <img> path */ }
    }
    if (typeof Image === "undefined" || typeof URL === "undefined" || !URL.createObjectURL) throw unreadableError("this browser cannot decode the downloaded photo");
    const objUrl = URL.createObjectURL(blob);
    const im = new Image();
    try {
      await new Promise((resolve, reject) => {
        im.onload = () => resolve();
        im.onerror = () => reject(new Error("the downloaded photo could not be decoded"));
        im.src = objUrl;
      });
    } catch (e) {
      URL.revokeObjectURL(objUrl);
      throw unreadableError(e.message || e);
    }
    return { source: im, revoke: () => URL.revokeObjectURL(objUrl) };
  }

  async function fromImage(img, opts = {}) {
    const maxDim = opts.maxDim || 1200;
    let built = null;
    try {
      built = imageToCanvas(img, maxDim);
    } catch (directError) {
      // The <img> as loaded cannot be read (tainted canvas / broken image):
      // re-fetch its URL as a blob and read that instead. Only if that also
      // fails does the user see the clear unreadable-photo error.
      const url = opts.src || (img && (img.currentSrc || img.src)) || "";
      let loaded = null;
      try {
        loaded = await readableSourceFromUrl(url);
        built = imageToCanvas(loaded.source, maxDim);
      } catch (e) {
        throw unreadableError(e && e.message && e.message !== UNREADABLE_MSG ? e.message : undefined);
      } finally {
        // The canvas pixels are already copied out by imageToCanvas (or the
        // read failed), so the blob URL is safe to release now.
        if (loaded && loaded.revoke) loaded.revoke();
      }
    }
    const lum = luminance(built.rgba, built.w, built.h);
    let mask = adaptiveThreshold(lum, built.w, built.h, opts);
    mask = removeSpecks(mask, built.w, built.h, opts.minSpeck || Math.max(4, Math.round(built.w * built.h * 0.00001)));
    if (opts.closeGaps) mask = closeGaps(mask, built.w, built.h, opts.closeGaps);
    const colors = colorMasks(built.rgba, built.w, built.h, opts);
    const result = await autoConvert(
      { mask, w: built.w, h: built.h, colors, seed: opts.seed || {} },
      { ...opts, image: { canvas: built.canvas, ctx: built.ctx, w: built.w, h: built.h } }
    );
    result.canvas = built.canvas;
    result.mask = mask;
    result.colors = colors;
    return result;
  }

  /* OCR one text-line crop at a time. `cx` is the working-image context.
     Crops are blown up before reading (hand-written house numbers are only
     ~15-25 px tall in the working image). A crop the recognizer scores
     badly is retried rotated 180° — several uploaded photos arrive upside
     down — and whichever orientation scores higher (by a margin) wins. */
  async function tesseractRecognizer(lines, cx) {
    if (typeof Tesseract === "undefined") throw new Error("OCR is not available on this page");
    const worker = await Tesseract.createWorker("eng");
    try {
      const out = [];
      const readCrop = async (canvas) => {
        const { data } = await worker.recognize(canvas);
        return { text: (data && data.text) || "", confidence: data ? data.confidence : null };
      };
      for (const ln of lines) {
        const pad = Math.round(Math.max(4, ln.h * 0.4));
        const x = Math.max(0, ln.x - pad), y = Math.max(0, ln.y - pad);
        const ww = Math.min(cx.canvas.width - x, ln.w + pad * 2), hh = Math.min(cx.canvas.height - y, ln.h + pad * 2);
        const scale = Math.max(1, Math.min(3, Math.round(48 / Math.max(1, hh))));
        const crop = (rotated) => {
          const c = document.createElement("canvas");
          c.width = Math.max(1, ww * scale); c.height = Math.max(1, hh * scale);
          const g = c.getContext("2d");
          g.imageSmoothingEnabled = true;
          if (rotated) { g.translate(c.width, c.height); g.rotate(Math.PI); }
          g.drawImage(cx.canvas, x, y, ww, hh, 0, 0, c.width, c.height);
          return c;
        };
        let r = await readCrop(crop(false));
        if (r.confidence == null || r.confidence < 60) {
          const alt = await readCrop(crop(true));
          if (alt.confidence != null && (r.confidence == null || alt.confidence > r.confidence + 10)) r = alt;
        }
        out.push(r);
      }
      return out;
    } finally {
      await worker.terminate();
    }
  }

  return {
    D8, LANDMARK_KEYWORDS,
    luminance, adaptiveThreshold, colorMasks,
    dilate, erode, closeGaps, connectedComponents, removeSpecks, countOnes,
    traceContour, componentContour, polygonArea, ringPerimeter, ringCentroid, pointInPolygon,
    douglasPeucker, convexHull, skeletonize, skeletonGraph, longestPath,
    detectBoundary, detectHouseholdBlocks, enclosedPockets, detectRoute, detectTextLines, classifySymbol, keywordToLandmarkType,
    parseHouseNumber, assignHouseNumbers, routeFromHouseNumbers,
    normalizeRing, normalizeLine, buildStops, pickWaypoints, confToConfidence,
    autoConvert, fromImage, tesseractRecognizer, imageToCanvas,
  };
})();
if (typeof module !== "undefined" && module.exports) module.exports = AutoConvert;
