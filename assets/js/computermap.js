/* computermap.js — rendering + colouring for computerized (digitized) team day maps.
   Shared by pages/digitize-map.html (the side-by-side editor: uploaded photo left,
   computerized map right) and pages/maps.html (printed sheets).

   A feature is one traced piece of a hand-drawn photo (migration 0051):
     { id?, kind, landmark_type, geom_type, coords: [[x,y],...] (0..1 over the photo),
       seq, route_role, name_en, name_ur, household_count, child_count,
       school_id, confidence, style: {stroke, fill} }
   The right-hand map is drawn from these features automatically — every click
   traced over the photo re-renders the clean, coloured computerized map at once.
   Colours are by feature kind / landmark type; a feature's own style overrides. */
const ComputerMap = (() => {
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const KIND_COLORS = {
    coverage_boundary: { stroke: "#7c3aed", fill: "rgba(124,58,237,0.16)" },
    route: { stroke: "#2563eb" },
    high_risk_area: { stroke: "#dc2626", fill: "rgba(220,38,38,0.22)" },
    household_block: { stroke: "#0f766e", fill: "rgba(15,118,110,0.20)" },
    border: { stroke: "#111827" },
    label: { stroke: "#374151" },
    other: { stroke: "#6b7280", fill: "rgba(107,114,128,0.14)" },
  };
  const STOP_COLORS = { start: "#16a34a", waypoint: "#d97706", end: "#dc2626" };
  const LANDMARK_COLORS = {
    mosque: "#15803d", madrassa: "#0d9488", school: "#2563eb", market: "#ea580c",
    health_facility: "#dc2626", fixed_site: "#7c3aed", transit_point: "#b45309",
    dera: "#92400e", water_body: "#0891b2", road: "#4b5563", other: "#6b7280",
  };
  const LANDMARK_CODES = {
    mosque: "Mo", madrassa: "Ma", school: "Sc", market: "Mk", health_facility: "+",
    fixed_site: "Fx", transit_point: "Tr", dera: "De", water_body: "Wa", road: "Rd", other: "•",
  };
  /* distinct team colours for composite (all-teams) printing */
  const TEAM_COLORS = ["#7c3aed", "#2563eb", "#059669", "#d97706", "#dc2626", "#0891b2", "#db2777", "#4d7c0f", "#9333ea", "#0f766e"];
  const teamColor = (teamNo) => TEAM_COLORS[Math.abs(parseInt(teamNo, 10) || 0) % TEAM_COLORS.length];

  const pt = (c, W, H) => `${(c[0] * W).toFixed(1)},${(c[1] * H).toFixed(1)}`;
  const centroid = (coords) => {
    if (!coords || !coords.length) return [0.5, 0.5];
    const s = coords.reduce((a, c) => [a[0] + c[0], a[1] + c[1]], [0, 0]);
    return [s[0] / coords.length, s[1] / coords.length];
  };
  const colorOf = (f) => {
    const st = (f.style && typeof f.style === "object") ? f.style : {};
    if (f.kind === "route_stop") return { stroke: st.stroke || STOP_COLORS[f.route_role] || "#374151", fill: st.fill || STOP_COLORS[f.route_role] || "#374151" };
    if (f.kind === "landmark") return { stroke: st.stroke || LANDMARK_COLORS[f.landmark_type] || LANDMARK_COLORS.other, fill: st.fill || LANDMARK_COLORS[f.landmark_type] || LANDMARK_COLORS.other };
    const k = KIND_COLORS[f.kind] || KIND_COLORS.other;
    return { stroke: st.stroke || k.stroke, fill: st.fill || k.fill || "none" };
  };

  function labelSVG(f, x, y, W, opts) {
    const names = [f.name_en, f.name_ur].filter(Boolean);
    if (!names.length || opts.labels === false) return "";
    const fs = Math.max(11, W * 0.019), lh = fs * 1.25;
    const anchor = opts.anchor || "middle";
    return names.map((n, i) =>
      `<text x="${x}" y="${y + i * lh}" font-size="${fs}" font-weight="700" text-anchor="${anchor}" fill="#111827" stroke="rgba(255,255,255,0.85)" stroke-width="3" paint-order="stroke" pointer-events="none">${esc(n)}</text>`).join("");
  }

  /* direction arrowhead at the midpoint of a route segment */
  function arrowSVG(a, b, color, W, H) {
    const ax = a[0] * W, ay = a[1] * H, bx = b[0] * W, by = b[1] * H;
    const mx = (ax + bx) / 2, my = (ay + by) / 2, ang = Math.atan2(by - ay, bx - ax), s = Math.max(8, W * 0.014);
    const p = (dx, dy) => `${(mx + dx * Math.cos(ang) - dy * Math.sin(ang)).toFixed(1)},${(my + dx * Math.sin(ang) + dy * Math.cos(ang)).toFixed(1)}`;
    return `<polygon points="${p(s, 0)} ${p(-s * 0.7, s * 0.55)} ${p(-s * 0.7, -s * 0.55)}" fill="${color}" pointer-events="none"/>`;
  }

  function featureSVG(f, W, H, opts = {}) {
    if (!f.coords || !f.coords.length) return "";
    const c = colorOf(f), fid = f.id ? ` data-fid="${esc(f.id)}"` : "";
    const sel = opts.selectedId && f.id === opts.selectedId;
    const wLine = sel ? Math.max(4, W * 0.006) : Math.max(2.5, W * 0.0038);
    const open = `<g${fid} style="cursor:pointer" opacity="${f.confidence === "illegible" ? 0.55 : 1}">`;
    const close = `</g>`;
    let body = "";
    if (f.geom_type === "polygon" || f.kind === "coverage_boundary" || f.kind === "high_risk_area" || f.kind === "household_block") {
      const dash = (f.kind === "border" || f.kind === "high_risk_area") ? ` stroke-dasharray="${W * 0.02} ${W * 0.012}"` : "";
      body = `<polygon points="${f.coords.map(p => pt(p, W, H)).join(" ")}" fill="${c.fill}" stroke="${c.stroke}" stroke-width="${wLine}" stroke-linejoin="round"${dash}/>`;
      const cen = centroid(f.coords);
      body += labelSVG(f, cen[0] * W, cen[1] * H, W, opts);
    } else if (f.geom_type === "line" || f.kind === "route") {
      body = `<polyline points="${f.coords.map(p => pt(p, W, H)).join(" ")}" fill="none" stroke="${c.stroke}" stroke-width="${Math.max(3, W * 0.005)}" stroke-linecap="round" stroke-linejoin="round"/>`;
      for (let i = 0; i + 1 < f.coords.length; i++) body += arrowSVG(f.coords[i], f.coords[i + 1], c.stroke, W, H);
    } else { /* point */
      const [x, y] = f.coords[0], cx = x * W, cy = y * H, r = Math.max(11, W * 0.021);
      if (f.kind === "route_stop") {
        const code = f.route_role === "start" ? "S" : f.route_role === "end" ? "E" : String(f.seq || "•");
        body = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${c.fill}" stroke="#fff" stroke-width="${Math.max(2, W * 0.003)}"/>` +
          `<text x="${cx}" y="${cy}" dy="${r * 0.38}" font-size="${r * 0.95}" font-weight="800" text-anchor="middle" fill="#fff" pointer-events="none">${esc(code)}</text>`;
      } else if (f.kind === "landmark") {
        const code = LANDMARK_CODES[f.landmark_type] || "•";
        body = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${c.fill}" stroke="#fff" stroke-width="${Math.max(2, W * 0.003)}"/>` +
          `<text x="${cx}" y="${cy}" dy="${r * 0.34}" font-size="${r * 0.72}" font-weight="800" text-anchor="middle" fill="#fff" pointer-events="none">${esc(code)}</text>`;
      } else if (f.kind === "label") {
        body = `<circle cx="${cx}" cy="${cy}" r="${Math.max(4, W * 0.008)}" fill="${c.stroke}"/>`;
      } else {
        body = `<circle cx="${cx}" cy="${cy}" r="${r * 0.6}" fill="${c.fill}" stroke="${c.stroke}" stroke-width="${wLine}"/>`;
      }
      body += labelSVG(f, cx, cy - r - Math.max(4, W * 0.006), W, opts);
    }
    if (sel) body += `<circle cx="${centroid(f.coords)[0] * W}" cy="${centroid(f.coords)[1] * H}" r="3" fill="none"/>`;
    return open + body + close;
  }

  /* inner SVG content (no outer <svg>) — used for the live overlay on the photo */
  function sceneInner(features, W = 1000, H = 1000, opts = {}) {
    const order = { coverage_boundary: 0, household_block: 1, high_risk_area: 2, border: 3, route: 4, landmark: 5, route_stop: 6, label: 7, other: 8 };
    const sorted = [...(features || [])].sort((a, b) => (order[a.kind] ?? 9) - (order[b.kind] ?? 9));
    return sorted.map(f => featureSVG(f, W, H, opts)).join("");
  }

  /* a complete, standalone computerized-map SVG (right-hand pane / print) */
  function svgScene(features, { w = 1000, h = 1000, title = "" } = {}) {
    const gid = "cmgrid" + Math.abs([...features.map(f => (f.id || "")).join("")].reduce((a, ch) => a + ch.charCodeAt(0), 0));
    return `<svg class="compmap-svg" viewBox="0 0 ${w} ${h}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${esc(title)}">` +
      `<defs><pattern id="${gid}" width="${w / 20}" height="${h / 20}" patternUnits="userSpaceOnUse"><path d="M ${w / 20} 0 L 0 0 0 ${h / 20}" fill="none" stroke="#e5e7eb" stroke-width="1"/></pattern></defs>` +
      `<rect x="0" y="0" width="${w}" height="${h}" fill="#fdfcf8"/><rect x="0" y="0" width="${w}" height="${h}" fill="url(#${gid})"/>` +
      `<rect x="2" y="2" width="${w - 4}" height="${h - 4}" fill="none" stroke="#111827" stroke-width="${Math.max(2, w * 0.003)}"/>` +
      sceneInner(features, w, h) + `</svg>`;
  }

  function toGeoJSON(features) {
    const feats = (features || []).map(f => {
      const g = f.geom_type === "polygon" ? { type: "Polygon", coordinates: [f.coords] }
        : f.geom_type === "line" ? { type: "LineString", coordinates: f.coords }
          : { type: "Point", coordinates: f.coords[0] };
      const { coords, ...props } = f;
      return { type: "Feature", geometry: g, properties: { ...props, coord_space: "image" } };
    });
    return { type: "FeatureCollection", features: feats };
  }

  /* mirrors the migration's approval rule so the screen can say what is missing */
  function summarize(features) {
    const list = features || [];
    const s = {
      boundary: list.filter(f => f.kind === "coverage_boundary").length,
      route: list.filter(f => f.kind === "route").length,
      landmarks: list.filter(f => f.kind === "landmark").length,
      highRisk: list.filter(f => f.kind === "high_risk_area").length,
      blocks: list.filter(f => f.kind === "household_block").length,
      hasStart: list.some(f => f.route_role === "start"),
      hasEnd: list.some(f => f.route_role === "end"),
    };
    s.missing = [];
    if (!s.boundary) s.missing.push("coverage boundary");
    if (!s.route) s.missing.push("route line");
    if (!s.hasStart) s.missing.push("starting point");
    if (!s.hasEnd) s.missing.push("ending point");
    if (!s.landmarks) s.missing.push("at least one landmark");
    s.readyToApprove = s.missing.length === 0;
    return s;
  }

  /* what can be auto-filled from the team's operational plan row (no guessing of
     positions — only the words the plan already collected). */
  function autoSeedFromPlan(plan) {
    if (!plan) return {};
    return {
      areaName: plan.village_area || "",
      startName: plan.head_first_family || "",
      endName: plan.head_last_family || "",
      placeName: plan.community_vaccination_place || "",
      households: plan.total_households ?? null,
    };
  }

  return { esc, KIND_COLORS, STOP_COLORS, LANDMARK_COLORS, LANDMARK_CODES, TEAM_COLORS, teamColor, colorOf, featureSVG, sceneInner, svgScene, toGeoJSON, summarize, autoSeedFromPlan, centroid };
})();
if (typeof module !== "undefined" && module.exports) module.exports = ComputerMap;
