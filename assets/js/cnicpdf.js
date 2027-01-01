/* CNIC list PDF builder — A4 portrait, each CNIC drawn at the official card size (85.60 x 53.98 mm).
   Pure layout code: images come from getImage(path) -> {dataUrl, w, h} | null, so it can be tested without a browser.
   groups: [{ heading, teams: [{ heading|null, note|null, people: [{ name, father, cnic, cell, detail, frontPath, backPath }] }] }]

   Page packing. A team has at most two members, so the page budget is sized for TWO COMPLETE
   TEAMS: group bar + 2 x (team bar + 2 CNIC pairs) = 261.0 mm of the 264.0 mm usable height
   (HEAD_BOTTOM 25.5 -> BOTTOM 289.5). The old layout enlarged every card by 5%, which left
   room for only three pairs per page — so the 4th member of a 2-team block was pushed onto
   the next page and a team was split. The cards are now drawn at the official size, which is
   what buys the fourth pair. tests/cnicpdf.test.js asserts the block still fits. */
const CARD_W_MM = 85.60, CARD_H_MM = 53.98, CARD_SCALE = 1.0;

function buildCnicPdf({ jsPDF, title, subtitle, groups, getImage, generatedOn, textImage }) {
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  // jsPDF's built-in fonts cannot draw Urdu / other non-Latin letters (they come out blank or garbled). When the caller supplies
  // textImage(str, {bold, pt, maxMm, color}) -> {dataUrl, wMm, hMm}, such text is drawn as a picture instead.
  const NONLATIN = /[^\u0000-\u00FF]/;
  const put = (str, x, yy, o = {}) => {
    str = String(str ?? "");
    if (textImage && NONLATIN.test(str)) {
      const im = textImage(str, { bold: o.bold, pt: o.pt || 10, maxMm: o.maxWidth || 180, color: o.color || "#141414" });
      if (im) { doc.addImage(im.dataUrl, "PNG", x, yy - im.hMm * 0.72, im.wMm, im.hMm, undefined, "FAST"); return; }
    }
    const { bold, pt, color, ...rest } = o; doc.text(str, x, yy, rest);
  };

  const PW = 210, PH = 297, M = 10, HEAD_BOTTOM = 25.5, FOOT_Y = 293, BOTTOM = 289.5;
  const FW = CARD_W_MM * CARD_SCALE, FH = CARD_H_MM * CARD_SCALE, GAP = 6;
  /* Vertical budget — every height in the page arithmetic lives here (tests re-derive the fit). */
  const CAP = 4.6;            // caption line above a pair (name + CNIC number / cell number)
  const GAP_BELOW = 1.0;      // air under a pair
  const BLOCK_H = CAP + FH + GAP_BELOW;      // 59.58 mm per person
  const GROUP_BAR = 7.5;      // the AIC heading band
  const TEAM_BAR = 6.4;       // the team heading band
  const TEAM_GAP = 1.2;       // air between two teams
  const NOTE_H = 4.6;         // the "no member assigned yet" line
  const CAP_PT = 10;          // caption size — was 12 at 1.05 scale
  const PAIR_W = 2 * FW + GAP;
  const stats = { people: 0, withBoth: 0, missing: 0, pages: 1, blocks: [] };
  let y = HEAD_BOTTOM, curGroup = "", curTeam = "";

  const header = () => {
    doc.setFont("helvetica", "bold").setFontSize(18).setTextColor(20); put(title, M, 11.5, { bold: true, pt: 18, maxWidth: PW - 2 * M });
    doc.setFont("helvetica", "normal").setFontSize(9).setTextColor(70); put(subtitle, M, 16, { pt: 9, maxWidth: PW - 2 * M, color: "#464646" });
    doc.setFont("helvetica", "bold").setFontSize(12).setTextColor(20);
    const where = [curGroup, curTeam].filter(Boolean).join("   |   "); if (where) put(where, M, 21.6, { bold: true, pt: 12, maxWidth: PW - 2 * M });
    doc.setDrawColor(150).setLineWidth(0.3).line(M, 24, PW - M, 24);
  };
  const newPage = () => { doc.addPage(); stats.pages++; y = HEAD_BOTTOM; header(); };
  header();

  /** Width of a string in the current font, in mm. jsPDF has getTextWidth; fall back to an estimate. */
  const textWidth = (s) => {
    const str = String(s ?? "");
    if (typeof doc.getTextWidth === "function") return doc.getTextWidth(str);
    return str.length * CAP_PT * 0.3528 * 0.52;
  };
  /** Trim a label with an ellipsis so it cannot run into the space reserved beside it. */
  const fit = (s, maxMm) => {
    let str = String(s ?? "");
    if (maxMm <= 0) return "";
    if (!NONLATIN.test(str) && textWidth(str) > maxMm) {
      while (str.length > 1 && textWidth(str + "\u2026") > maxMm) str = str.slice(0, -1);
      str = str.replace(/\s+$/, "") + "\u2026";
    }
    return str;
  };
  const fmtCnic = (c) => {
    const d = String(c ?? "").replace(/\D/g, "");
    return d.length === 13 ? `${d.slice(0, 5)}-${d.slice(5, 12)}-${d.slice(12)}` : String(c ?? "");
  };

  /** One caption line above a card: left label (bold, may be Urdu) and an optional right label. */
  const drawCaption = (x, baseline, left, right) => {
    const rTxt = fit(right, FW * 0.5);
    const rW = rTxt ? textWidth(rTxt) + 3 : 0;
    const lTxt = fit(left, FW - rW);
    doc.setFont("helvetica", "bold").setFontSize(CAP_PT); doc.setTextColor(10);
    put(lTxt, x, baseline, { bold: true, pt: CAP_PT, maxWidth: FW - rW });
    if (rTxt) {
      doc.setFont("helvetica", "normal").setFontSize(CAP_PT); doc.setTextColor(70);
      doc.text(rTxt, x + FW, baseline, { align: "right" });
    }
  };

  const drawFrame = (x, yy, captionLeft, captionRight, label, img) => {
    drawCaption(x, yy - 1.3, captionLeft, captionRight);
    doc.setDrawColor(120).setLineWidth(0.25);
    if (!img) {
      doc.setLineDashPattern([1.2, 1.2], 0); doc.rect(x, yy, FW, FH); doc.setLineDashPattern([], 0);
      doc.setFont("helvetica", "italic").setFontSize(9).setTextColor(150); doc.text(`${label} picture not available`, x + FW / 2, yy + FH / 2, { align: "center" });
      return false;
    }
    doc.rect(x, yy, FW, FH);                                   // the official card outline
    const s = Math.min(FW / img.w, FH / img.h), w = img.w * s, h = img.h * s;   // keep the picture's own proportions
    doc.addImage(img.dataUrl, "JPEG", x + (FW - w) / 2, yy + (FH - h) / 2, w, h, undefined, "FAST");
    return true;
  };

  /* ---- page plan -------------------------------------------------------------------------
     A team is one unit (heading + its members), never split. Pages fill in order, but a page
     that would end up nearly empty is re-balanced by moving the last team(s) of the page
     before it forward, so the pages carry a similar load instead of one full page and one
     almost blank one (teams of one member leave the tail of the document half empty).      */
  const teamH = (t) => (t.heading ? TEAM_BAR : 0) + (t.note ? NOTE_H : 0)
    + (t.people.length ? Math.min(t.people.length, 2) * BLOCK_H : 0) + TEAM_GAP;
  const barOf = (gi) => (groups[gi].heading ? GROUP_BAR : 0);
  const plan = (() => {
    const flat = [];
    groups.forEach((g, gi) => g.teams.forEach((t, ti) => flat.push({ gi, ti, h: teamH(t) })));
    const heights = (pgs) => { const seen = new Set(); return pgs.map(p => p.reduce((yy, it) => { const b = seen.has(it.gi) ? 0 : barOf(it.gi); seen.add(it.gi); return yy + b + it.h; }, 0)); };
    const pages = []; let cur = [], yy = HEAD_BOTTOM, seen = new Set();
    for (const it of flat) {
      const need = (seen.has(it.gi) ? 0 : barOf(it.gi)) + it.h;
      if (cur.length && yy + need > BOTTOM) { pages.push(cur); cur = []; yy = HEAD_BOTTOM; }
      cur.push(it); yy += (seen.has(it.gi) ? 0 : barOf(it.gi)) + it.h; seen.add(it.gi);
    }
    if (cur.length) pages.push(cur);
    /* pull the tail teams forward while that makes the last two pages more even */
    for (let guard = 0; guard < flat.length; guard++) {
      if (pages.length < 2) break;
      const last = pages[pages.length - 1], prev = pages[pages.length - 2];
      if (prev.length < 2) break;                              // never empty a page to fill the next
      const h = heights(pages), before = Math.abs(h[h.length - 2] - h[h.length - 1]);
      const candPrev = prev.slice(0, -1), candLast = [prev[prev.length - 1], ...last];
      const cand = pages.slice(0, -2).concat([candPrev], [candLast]);
      const ch = heights(cand), after = Math.abs(ch[ch.length - 2] - ch[ch.length - 1]);
      if (ch[ch.length - 1] > BOTTOM || after >= before) break;   // would not fit, or not more even
      pages.length = 0; pages.push(...cand);
    }
    return pages;
  })();
  stats.plan = plan.map((p, i) => ({ page: i + 1, teams: p.map(it => ({ aic: it.gi, team: it.ti })) }));

  const openedGroups = new Set();
  plan.forEach((page, pi) => {
    if (pi > 0) newPage();
    for (const it of page) {
      const g = groups[it.gi], t = g.teams[it.ti];
      curGroup = g.heading || ""; curTeam = t.heading || "";
      if (!openedGroups.has(it.gi) && g.heading) {
        openedGroups.add(it.gi);
        doc.setFillColor(40, 70, 60).rect(M, y, PW - 2 * M, 7.0, "F"); doc.setFont("helvetica", "bold").setFontSize(12).setTextColor(255);
        put(g.heading, M + 2, y + 5.2, { bold: true, pt: 12, color: "#ffffff", maxWidth: PW - 2 * M - 4 });
        doc.setTextColor(20); y += GROUP_BAR;
      }
      if (t.heading) { doc.setFillColor(232, 239, 237).rect(M, y, PW - 2 * M, 6.0, "F"); doc.setFont("helvetica", "bold").setFontSize(11).setTextColor(20); put(t.heading, M + 2, y + 4.4, { bold: true, pt: 11, maxWidth: PW - 2 * M - 4 }); y += TEAM_BAR; }
      if (t.note) { doc.setFont("helvetica", "italic").setFontSize(9).setTextColor(120); put(t.note, M + 2, y + 3.4, { pt: 9, color: "#787878", maxWidth: PW - 2 * M - 4 }); y += NOTE_H; }
      for (const p of t.people) {
        if (y + BLOCK_H > BOTTOM) newPage();                   // reachable only for a team of 3+
        const top = y, fy = y + CAP;
        const a = drawFrame(M, fy, p.name || "(name missing)", p.cnic ? `CNIC ${fmtCnic(p.cnic)}` : "", "FRONT", p.frontPath ? getImage(p.frontPath) : null);
        const b = drawFrame(M + FW + GAP, fy, p.cell || "(cell no. missing)", "", "BACK", p.backPath ? getImage(p.backPath) : null);
        stats.people++; if (a && b) stats.withBoth++; else stats.missing++;
        stats.blocks.push({ page: doc.getCurrentPageInfo ? doc.getCurrentPageInfo().pageNumber : stats.pages, top, bottom: fy + FH, name: p.name });
        y = top + BLOCK_H;
      }
      y += TEAM_GAP;
    }
  });
  const n = doc.getNumberOfPages(); stats.pages = n;
  for (let i = 1; i <= n; i++) { doc.setPage(i); doc.setFont("helvetica", "normal").setFontSize(9).setTextColor(110);
    doc.text(`${generatedOn || ""}`, M, FOOT_Y); doc.text(`Page ${i} of ${n}`, PW - M, FOOT_Y, { align: "right" }); }
  return { doc, stats, frame: { w: FW, h: FH },
           layout: { cap: CAP, blockH: BLOCK_H, groupBar: GROUP_BAR, teamBar: TEAM_BAR, teamGap: TEAM_GAP, noteH: NOTE_H,
                     headBottom: HEAD_BOTTOM, bottom: BOTTOM, pairW: PAIR_W, usable: BOTTOM - HEAD_BOTTOM } };
}
if (typeof module !== "undefined") module.exports = { buildCnicPdf, CARD_W_MM, CARD_H_MM, CARD_SCALE };
