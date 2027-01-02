/* PDFX — the one place where PDFs are created, checked, previewed and downloaded.

   Why this exists: every html2pdf export used to put its hidden copy of the form in a box styled
   "position:fixed; left:-99999px". html2pdf copies that inline style onto its own clone, so the page it
   photographs is 99,999 px off-screen and the PDF came out completely blank. PDFX.fromPages() builds the box
   WITHOUT any positioning, waits for fonts, and refuses to hand back a PDF whose first page is blank.

   Public API
     PDFX.fromPages(pages, {landscape})      html pages (strings) -> Promise<ArrayBuffer>  (landscape: "auto" (default) = 2A/2B/microplan landscape, rest portrait; throws PDFX.NoData when empty)
     PDFX.verify(bytes)                      Promise<{pages}>  throws when the first page is blank / file is unreadable
     PDFX.save(bytes, filename)              download the bytes
     PDFX.download({filename, makeBytes, say})   generate -> verify -> save   (say(text, isError) shows messages)
     PDFX.preview({title, filename, makeBytes})  modal: generate -> verify -> show every page -> Download button (same bytes)
     PDFX.textImage(str, opts)               canvas rendering of Urdu / non-Latin text for jsPDF documents                  */
const PDFX = (() => {
  const CFG = { pdfjs: "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js", worker: "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js" };
  class NoData extends Error { constructor(m) { super(m || "There is nothing to put in this PDF yet."); this.name = "NoData"; } }
  const FONT = '"Jameel Noori Nastaleeq","Noto Nastaliq Urdu","Noto Naskh Arabic","Segoe UI",Tahoma,Arial,sans-serif';

  const SRI = {
    "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js": "sha384-/1qUCSGwTur9vjf/z9lmu/eCUYbpOTgSjmpbMQZ1/CtX2v/WcAIKqRv+U1DUCG6e",
    "https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.min.js": "sha384-weMABwrltA6jWR8DDe9Jp5blk+tZQh7ugpCsF3JwSA53WZM9/14PjS5LAJNHNjAI",
  };
  const loadScript = (src) => new Promise((ok, no) => { const s = document.createElement("script"); s.src = src; s.onload = ok; if (SRI[src]) { s.integrity = SRI[src]; s.crossOrigin = "anonymous"; } s.onerror = () => no(new Error("Could not load the PDF viewer library. Check your internet connection and reload.")); document.head.appendChild(s); });
  let libP = null;
  const pdfjs = () => libP || (libP = (window.pdfjsLib ? Promise.resolve() : loadScript(CFG.pdfjs)).then(() => { if (!pdfjsLib.GlobalWorkerOptions.workerSrc) pdfjsLib.GlobalWorkerOptions.workerSrc = CFG.worker; return pdfjsLib; }).catch(e => { libP = null; throw e; }));

  /* ---------- html pages -> PDF ---------- */
  // Landscape: microplan sheets, 2A and 2B.  Everything else (maps, UC / supervision / social-mobilization forms, lists) is portrait.
  const isLandscape = (h) => /fx-2a|class=["']sheet[ "']|data-landscape/.test(String(h));
  let libL = null;
  const pdfLib = () => libL || (libL = (window.PDFLib ? Promise.resolve() : loadScript("https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.min.js")).then(() => window.PDFLib).catch(e => { libL = null; throw e; }));
  /* ONE-PAGE MODE (landscape sheets: operational plan, AIC summary, 2A, 2B): the sheet is measured and laid out just wide enough that all of it fits ONE A4 landscape page,
     nothing clipped and nothing spilling onto a second page. The wider the layout has to be, the smaller the type prints, so 2A gets a compact layout first. */
  /* FIT_CSS(k) renders the compact sheet type scaled by k (1 = normal). The fit loop below first
     widens the layout (prints smaller, type unchanged); a sheet whose height is driven by row
     COUNT (numbers never wrap, so widening stops helping) then converges by scaling k down —
     height falls ~linearly with type size, so the sheet always fits one page instead of clipping. */
  const FIT_CSS = (k = 1) => { const p = (v) => Math.round(v * k * 10) / 10; return `.pdf-fit .scroll,.pdf-fit .fx-wrap{overflow:visible!important} .pdf-fit .fx-page{margin:0;box-sizing:border-box}
    .pdf-fit .fx-2a h1,.pdf-fit h1.fx-title{font-size:${p(23)}px;font-weight:900;margin:${p(2)}px 0} .pdf-fit .fx-2a h2{font-size:${p(16)}px;font-weight:900;margin:${p(2)}px 0} .pdf-fit .fx-2a .fx-hdr{font-size:${p(14)}px;font-weight:700;padding:${p(3)}px ${p(8)}px}
    .pdf-fit .fx-2a table.fx{font-size:${p(13.5)}px} .pdf-fit .fx-2a table.fx td{padding:${p(2)}px ${p(4)}px;font-weight:600;line-height:1.15}
    .pdf-fit .fx-2a table.fx th{font-size:${p(10.5)}px;font-weight:800;padding:${p(2)}px ${p(2)}px;line-height:1.1} .pdf-fit .fx-2a .fx-note,.pdf-fit .fx-2a .fx-sig{font-size:${p(13)}px;font-weight:800;margin-top:${p(3)}px}`; };
  async function buildRun(pages, landscape) {
    const fit = !!landscape, W0 = landscape ? 1100 : 771;           // 1100 / 771 px = printable width of A4 landscape / portrait (297 / 210 mm minus 3 mm margins) at 96 dpi
    const box = document.createElement("div");
    box.className = "pdf-std" + (fit ? " pdf-fit" : ""); box.style.cssText = "width:" + W0 + "px;background:#fff;";   // NO position / left / top here — see the note at the top of this file
    let st = null;
    if (fit) { st = document.createElement("style"); st.textContent = FIT_CSS(1); box.appendChild(st); }
    const wrap = pages.map((h, i) => { const d = document.createElement("div"); d.className = "pdf-pg"; d.style.cssText = i ? "break-before:page;" : ""; d.innerHTML = h; box.appendChild(d); return d; });
    document.body.appendChild(box);
    let W = W0;
    try {
      if (fit) {
        let FK = 1;   // cumulative type scale (see FIT_CSS): the second lever when widening stops shrinking the height
        const need = () => { let w = 0, h = 0; wrap.forEach(d => { const pg = d.firstElementChild; w = Math.max(w, pg ? pg.scrollWidth : 0, d.scrollWidth); h = Math.max(h, d.scrollHeight); }); return { w, h }; };
        for (let i = 0; i < 120; i++) {                              // grow the layout until the widest part fits the width and the tallest part fits ONE page
          box.style.width = W + "px"; st.textContent = FIT_CSS(FK); const n = need(), availH = Math.floor(W * 204 / 291) - 2;
          if (n.w > W + 1) { W = Math.ceil(n.w) + 2; continue; }
          if (n.h > availH) {
            // Widening the layout shrinks the printed sheet. Height falls
            // roughly (never faster than) in step with width, so jump by
            // the measured overshoot instead of creeping 2% at a time — a
            // sheet that is still too tall after the loop would be clipped
            // by the wrapper height below, losing its last rows. But height
            // also has a floor widening cannot cross (row count x row
            // height; figures never wrap), so once near the limit, scale
            // the TYPE down by the measured overshoot instead: height then
            // falls ~linearly and the loop converges to one page.
            const over = n.h / Math.max(1, availH);
            if (over > 1.3 && W < 6000) W = Math.min(12000, Math.ceil(W * Math.min(1.6, Math.max(1.03, over * 1.02))) + 1);
            else if (FK > 0.41) FK = Math.max(0.4, FK * (availH / n.h) * 0.97);
            else W = Math.min(12000, Math.ceil(W * 1.05) + 1);
            continue;
          }
          break;
        }
        const availH = Math.floor(W * 204 / 291) - 2;
        if (need().h > availH + 1) console.warn("PDFX fit: sheet is still taller than one landscape page at layout width " + W + "px; its bottom would be clipped");
        wrap.forEach(d => { d.style.height = availH + "px"; d.style.overflow = "hidden"; });
        PDFX.lastFit = { layoutWidth: W, scale: +(W0 / W).toFixed(3), fontScale: FK };
      }
      const imgs = [...box.querySelectorAll("img")];                 // images must be decoded before the page is photographed
      await Promise.all(imgs.map(im => im.complete ? 0 : new Promise(r => { im.onload = im.onerror = r; })));
      const job = html2pdf().set({ margin: [3, 3, 3, 3], image: { type: "jpeg", quality: 0.95 }, html2canvas: { scale: fit ? Math.min(3, Math.max(1.6, 2 * 1400 / W)) : 2, useCORS: true, width: W, windowWidth: W, x: 0, scrollX: 0, scrollY: 0 },
        jsPDF: { unit: "mm", format: "a4", orientation: landscape ? "landscape" : "portrait" }, pagebreak: { mode: fit ? ["css"] : ["css", "avoid-all"], avoid: fit ? [] : ["tr", ".fx-team"] } }).from(box);
      if (!fit) return await job.outputPdf("arraybuffer");
      return await job.toContainer().then(function () { const c = this.prop.container; c.style.width = W + "px"; c.style.left = "0"; c.style.right = "auto"; c.style.margin = "0"; }).toCanvas().toPdf().output("arraybuffer");   // html2pdf's own container is page-wide and centred, which clipped wide sheets
    } finally { box.remove(); }
  }
  /* pages: html strings. opts.landscape: true / false forces one orientation; default "auto" picks it per page and joins the runs into one PDF. */
  async function fromPages(pages, { landscape = "auto" } = {}) {
    pages = (pages || []).filter(h => h && String(h).trim());
    if (!pages.length) throw new NoData();
    if (!window.html2pdf) throw new Error("The PDF library did not load. Check your internet connection and reload the page.");
    if (document.fonts && document.fonts.ready) await document.fonts.ready;
    const runs = [];                                                  // consecutive pages with the same orientation
    pages.forEach(h => { const l = landscape === "auto" ? isLandscape(h) : !!landscape, last = runs[runs.length - 1]; if (last && last.l === l && !l) last.pages.push(h); else runs.push({ l, pages: [h] }); });   // landscape sheets: one run (= one page) each
    if (runs.length === 1) return await buildRun(runs[0].pages, runs[0].l);
    const lib = await pdfLib(), out = await lib.PDFDocument.create();
    for (const r of runs) { const src = await lib.PDFDocument.load(await buildRun(r.pages, r.l)), pgs = await out.copyPages(src, src.getPageIndices()); pgs.forEach(p => out.addPage(p)); }
    return (await out.save()).buffer;
  }

  /* ---------- checking ---------- */
  const inkOf = (canvas) => { const c = canvas.getContext("2d"), d = c.getImageData(0, 0, canvas.width, canvas.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] < 235 || d[i + 1] < 235 || d[i + 2] < 235) n++; return n; };
  async function open(bytes) { const lib = await pdfjs(); return await lib.getDocument({ data: bytes.slice(0) }).promise; }
  async function renderPage(pdf, n, targetPx, canvas) {
    const page = await pdf.getPage(n), v1 = page.getViewport({ scale: 1 }), vp = page.getViewport({ scale: targetPx / v1.width });
    canvas = canvas || document.createElement("canvas"); canvas.width = Math.round(vp.width); canvas.height = Math.round(vp.height);
    const ctx = canvas.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise; return canvas;
  }
  async function verify(bytes) {
    if (!bytes || !bytes.byteLength) throw new Error("The PDF is empty (0 bytes).");
    let pdf; try { pdf = await open(bytes); } catch (e) { throw new Error("The PDF file could not be read back: " + (e.message || e)); }
    if (!pdf.numPages) throw new Error("The PDF has no pages.");
    // Sample first / middle / last pages: checking only page 1 let multi-page
    // PDFs with a blank page in the middle (e.g. a picture that failed to
    // decode) pass verification and download incomplete.
    const checkPages = [...new Set([1, Math.ceil(pdf.numPages / 2), pdf.numPages])];
    for (const n of checkPages) {
      const c = await renderPage(pdf, n, 400);
      if (inkOf(c) < 40) throw new Error(`Page ${n} of the PDF came out blank, so nothing was downloaded. Please reload the page and try again; if it happens again tell the administrator.`);
    }
    return { pages: pdf.numPages, pdf };
  }

  /* ---------- saving ---------- */
  function save(bytes, filename) {
    const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" })), a = document.createElement("a");
    a.href = url; a.download = String(filename || "document.pdf").replace(/[^\w\u0600-\u06FF.\-]+/g, "_").replace(/(\.pdf)?$/i, ".pdf"); document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  async function download({ filename, makeBytes, say = () => {} }) {
    try { say("Preparing the PDF…"); const bytes = await makeBytes(); say("Checking the PDF…"); const v = await verify(bytes); save(bytes, filename); say(`Done — ${v.pages} page(s) downloaded.`); return true; }
    catch (e) { if (!(e instanceof NoData)) console.error(e); say(e instanceof NoData ? e.message : "Could not create the PDF: " + (e.message || e), true); return false; }
  }

  /* ---------- preview modal (shows the real PDF pages; Download saves the very same bytes) ---------- */
  let css = false;
  function addCss() {
    if (css) return; css = true; const s = document.createElement("style");
    s.textContent = `.pvx{position:fixed;inset:0;z-index:100000;background:rgba(20,25,24,.82);display:flex;flex-direction:column}
      .pvx-bar{display:flex;gap:.5rem;align-items:center;flex-wrap:wrap;padding:.5rem .7rem;background:#fff;border-bottom:1px solid #ccc}
      .pvx-bar b{flex:1 1 140px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .pvx-bar button{padding:.45rem .9rem;border-radius:8px;border:1px solid #1a7f5a;background:#1a7f5a;color:#fff;font:inherit;cursor:pointer}
      .pvx-bar button.g{background:#fff;color:#222;border-color:#bbb} .pvx-bar button:disabled{opacity:.45;cursor:default}
      .pvx-body{flex:1;overflow:auto;padding:.7rem;-webkit-overflow-scrolling:touch} .pvx-msg{max-width:640px;margin:2rem auto;background:#fff;border-radius:10px;padding:1rem 1.2rem;text-align:center}
      .pvx-msg.err{border:2px solid #c0392b;color:#8e2417} .pvx-pg{margin:0 auto .7rem;background:#fff;box-shadow:0 1px 6px rgba(0,0,0,.35);min-height:120px}
      .pvx-pg canvas{display:block;width:100%;height:auto} .pvx-note{color:#fff;text-align:center;font-size:.8rem;margin:.2rem 0 .6rem}`;
    document.head.appendChild(s);
  }
  async function preview({ title, filename, makeBytes }) {
    addCss(); const root = document.createElement("div"); root.className = "pvx";
    root.innerHTML = `<div class="pvx-bar"><b></b><button class="g" data-z="-">−</button><button class="g" data-z="+">+</button><button data-a="dl" disabled>Download PDF</button><button class="g" data-a="x">Close</button></div><div class="pvx-body"></div>`;
    root.querySelector("b").textContent = title || "Preview"; document.body.appendChild(root); document.body.style.overflow = "hidden";
    const body = root.querySelector(".pvx-body"), dl = root.querySelector('[data-a="dl"]'); let bytes = null, zoom = 1, io = null;
    const close = () => { io && io.disconnect(); root.remove(); document.body.style.overflow = ""; document.removeEventListener("keydown", esc); }, esc = (e) => { if (e.key === "Escape") close(); };
    document.addEventListener("keydown", esc); root.querySelector('[data-a="x"]').onclick = close;
    const msg = (t, err) => { body.innerHTML = `<div class="pvx-msg${err ? " err" : ""}"></div>`; body.firstChild.textContent = t; };
    dl.onclick = () => { if (bytes) save(bytes, filename); };
    const setZoom = (z) => { zoom = Math.max(1, Math.min(3, z)); body.querySelectorAll(".pvx-pg").forEach(p => p.style.width = (zoom * 100) + "%"); };
    root.querySelector('[data-z="+"]').onclick = () => setZoom(zoom + 0.5); root.querySelector('[data-z="-"]').onclick = () => setZoom(zoom - 0.5);
    try {
      msg("Preparing the document…"); bytes = await makeBytes(); msg("Checking the document…");
      const v = await verify(bytes), pdf = v.pdf, first = await pdf.getPage(1), landscape = first.getViewport({ scale: 1 }).width > first.getViewport({ scale: 1 }).height, px = landscape ? 1500 : 1100;
      body.innerHTML = `<div class="pvx-note">${v.pages} page(s) — this is the exact file that will be downloaded</div>`;
      const slots = []; for (let n = 1; n <= v.pages; n++) { const d = document.createElement("div"); d.className = "pvx-pg"; d.dataset.n = n; d.style.maxWidth = landscape ? "1400px" : "820px"; body.appendChild(d); slots.push(d); }
      io = new IntersectionObserver(es => es.forEach(async en => { if (!en.isIntersecting || en.target.dataset.done) return; en.target.dataset.done = 1; try { const c = await renderPage(pdf, +en.target.dataset.n, px); en.target.innerHTML = ""; en.target.appendChild(c); } catch (e) { en.target.textContent = "This page could not be shown: " + (e.message || e); } }), { root: body, rootMargin: "600px 0px" });
      slots.forEach(s => io.observe(s)); dl.disabled = false;
    } catch (e) { if (!(e instanceof NoData)) console.error(e); msg(e instanceof NoData ? e.message : "Could not create the document: " + (e.message || e), !(e instanceof NoData)); }
  }


  /* ---------- micro plan documents: html sheets + full-page landscape maps in ONE pdf ----------
     parts: [{ html: [page html…] }  |  { image: dataUrl | null, caption }  |  { loadImage: async () => dataUrl | null, caption }]
     Every map is placed on its own A4 LANDSCAPE sheet with no margins: the picture is scaled (never cropped, never stretched) as large as the sheet
     allows, under a thin caption line that says what the map is. A missing picture gets a clearly marked placeholder sheet, never a gap. */
  const A4L = [841.89, 595.28], CAP = 16;
  const ascii = (t) => String(t == null ? "" : t).replace(/[\u2013\u2014]/g, "-").replace(/[^\x20-\x7E]/g, "?");
  const loadImg = (src) => new Promise((ok, no) => { const im = new Image(); im.onload = () => ok(im); im.onerror = () => no(new Error("The picture could not be read")); im.src = src; });
  async function prepImage(dataUrl) {        // -> { bytes, kind: "jpg"|"png", w, h }  (large pictures are shrunk to 2800 px so a combined pdf of many maps stays a sensible size)
    const im = await loadImg(dataUrl), w = im.naturalWidth, h = im.naturalHeight, long = Math.max(w, h), mime = (dataUrl.match(/^data:([^;]+);/) || [])[1] || "";
    const raw = () => Uint8Array.from(atob(dataUrl.split(",")[1]), c => c.charCodeAt(0));
    if (long <= 2800 && (mime === "image/jpeg" || mime === "image/png")) return { bytes: raw(), kind: mime === "image/png" ? "png" : "jpg", w, h };
    const k = Math.min(1, 2800 / long), c = document.createElement("canvas"); c.width = Math.round(w * k); c.height = Math.round(h * k);
    const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(im, 0, 0, c.width, c.height);
    const b = await new Promise(r => c.toBlob(r, "image/jpeg", 0.88)); return { bytes: new Uint8Array(await b.arrayBuffer()), kind: "jpg", w: c.width, h: c.height };
  }
  /* where a w x h picture goes on the sheet: as large as possible below the caption line, centred, aspect ratio kept */
  const place = (w, h) => { const W = A4L[0], H = A4L[1], availH = H - CAP, s = Math.min(W / w, availH / h), dw = w * s, dh = h * s; return { x: (W - dw) / 2, y: (availH - dh) / 2, w: dw, h: dh }; };
  async function assemble(parts, { onProgress } = {}) {
    const L = await pdfLib(), out = await L.PDFDocument.create(), bold = await out.embedFont(L.StandardFonts.HelveticaBold), reg = await out.embedFont(L.StandardFonts.Helvetica);
    let n = 0; const total = parts.length;
    for (const part of parts) {
      if (onProgress) onProgress(n, total);
      if (part.html) {
        const bytes = await fromPages(part.html, { landscape: true }), src = await L.PDFDocument.load(bytes);
        (await out.copyPages(src, src.getPageIndices())).forEach(pg => out.addPage(pg));
      } else {
        const page = out.addPage(A4L);
        page.drawText(ascii(part.caption), { x: 8, y: A4L[1] - 11, size: 9.5, font: bold, color: L.rgb(0, 0, 0), maxWidth: A4L[0] - 16 });
        const dataUrl = part.image || (part.loadImage ? await part.loadImage() : null);   // lazy parts fetch their picture only when reached, so a 100-map PDF never holds every photo in memory at once
        if (dataUrl) {
          const im = await prepImage(dataUrl), emb = im.kind === "png" ? await out.embedPng(im.bytes) : await out.embedJpg(im.bytes), p = place(im.w, im.h);
          page.drawImage(emb, { x: p.x, y: p.y, width: p.w, height: p.h });
        } else {
          page.drawText("Map picture not uploaded yet", { x: A4L[0] / 2 - 120, y: A4L[1] / 2, size: 20, font: reg, color: L.rgb(0.7, 0.1, 0.1) });
        }
      }
      n++;
    }
    if (onProgress) onProgress(total, total);
    if (!out.getPageCount()) throw new NoData("There is nothing to put in this PDF yet.");
    return (await out.save()).buffer;
  }

  /* ---------- Urdu / non-Latin text for jsPDF (its built-in fonts cannot draw it) ---------- */
  function textImage(str, { bold = false, pt = 10, maxMm = 180, color = "#141414" } = {}) {
    try {
      const S = 22.68;                                                    // canvas pixels per millimetre of the PDF page
      const fontPx = Math.round(pt * 0.3528 * S), font = `${bold ? "bold " : ""}${fontPx}px ${FONT}`;
      const c = document.createElement("canvas"), g = c.getContext("2d"); g.font = font;
      const w = Math.max(10, Math.min(Math.ceil(g.measureText(str).width) + 8, Math.round(maxMm * S))), h = Math.round(fontPx * 1.7);
      c.width = w; c.height = h;                                           // resizing a canvas resets its context, so the font is set again below
      g.font = font; g.fillStyle = color; g.textBaseline = "middle"; g.fillText(str, 4, h / 2, w - 8);
      return { dataUrl: c.toDataURL("image/png"), wMm: w / S, hMm: h / S };
    } catch (e) { return null; }
  }
  return { CFG, NoData, fromPages, assemble, _place: place, _A4L: A4L, verify, save, download, preview, textImage, _renderPage: renderPage, _open: open };
})();
if (typeof module !== "undefined") module.exports = PDFX;
