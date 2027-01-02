/* ============================================================
   context.js — the campaign / union council / day the user is looking at.

   One place remembers what was chosen last time (localStorage) and one place
   reads it from the URL, so a page opens showing data instead of asking the
   same three questions again (UI-UX-PLAN.md §4.1).

     await PDC.load()                      -> { campaignId, ucId, day, catchup }
     PDC.get()                             current values (after load)
     PDC.campaign() / PDC.ucId() / PDC.day()
     PDC.set({ campaignId, ucId, day })    saves + writes the URL + fires the event
     PDC.onChange(fn)                      fires on every change
     PDC.campaigns()                       campaign rows, cached per page load
     PDC.formula()                         the UC's calc_formulas row (cached)
     PDC.buildBar(mountEl)                 renders the context bar into an element
     PDC.query(extra)                      URLSearchParams string for links

   Candidate campaign dropdowns on a page (legacy pages) are discovered by id
   (`campSel`, `filterCampaign`, `*_campaign`, `campSel`-like) and kept in sync
   until each page is migrated to the bar.
   ============================================================ */
const PDC = (() => {
  const KEY = "pdc.context";
  const listeners = new Set();
  let state = { campaignId: null, ucId: null, day: null, catchup: false };
  let loaded = false;
  let campaignRows = null, formulaRow, formulaUc;
  let readyPromise = null, resolveReady = null;
  /** Resolves with the context after the page's bar has picked a campaign.
   *  Pages wait on this instead of guessing — no page-local campaign <select> is needed. */
  const ready = () => {
    if (readyPromise) return readyPromise;
    init();
    if (state.campaignId) { readyPromise = Promise.resolve(get()); return readyPromise; }
    readyPromise = new Promise((res) => { resolveReady = res; });
    return readyPromise;
  };

  const store = {
    read() { try { return JSON.parse(localStorage.getItem(KEY) || "{}") || {}; } catch (e) { return {}; } },
    write(v) { try { localStorage.setItem(KEY, JSON.stringify(v)); } catch (e) {} },
  };

  const url = () => new URLSearchParams(location.search);

  /** Reads URL (wins) over localStorage. Called once per page. */
  function init() {
    if (loaded) return state;
    loaded = true;
    const saved = store.read(), q = url();
    state = {
      campaignId: q.get("campaign") || saved.campaignId || null,
      ucId: q.get("uc") || saved.ucId || null,
      day: q.get("day") ? Number(q.get("day")) : (saved.day ?? null),
      catchup: q.get("catchup") === "1" || (!q.has("catchup") && saved.catchup === true),
    };
    return state;
  }

  const get = () => { init(); return { ...state }; };

  function pushUrl() {
    try {
      const q = url();
      const set = (k, v) => { if (v === null || v === undefined || v === "" || v === false) q.delete(k); else q.set(k, v); };
      set("campaign", state.campaignId); set("uc", state.ucId);
      set("day", state.day); set("catchup", state.catchup ? "1" : null);
      const qs = q.toString();
      history.replaceState(null, "", location.pathname + (qs ? "?" + qs : "") + location.hash);
    } catch (e) { /* file:// or an embed — the values are still in memory */ }
  }

  /** Merge + persist + notify. Pages that own a campaign/day control call this. */
  function set(patch, { silent = false } = {}) {
    init();
    const next = { ...state };
    if ("campaignId" in patch && patch.campaignId !== next.campaignId) { next.campaignId = patch.campaignId || null; if (!("day" in patch)) next.day = null; }
    if ("ucId" in patch) next.ucId = patch.ucId || null;
    if ("day" in patch) next.day = patch.day == null || patch.day === "" ? null : Number(patch.day);
    if ("catchup" in patch) next.catchup = !!patch.catchup;
    state = next;
    store.write(state);
    if (state.campaignId && resolveReady) { resolveReady(get()); resolveReady = null; }
    pushUrl();
    /* keep the sidebar chip in step with the bar (name + day) */
    if (campaignRows) {
      const c = campaignRows.find(r => r.id === state.campaignId) || null;
      paintSideCamp(c, c ? Math.min(Math.max(parseInt(c.total_days) || 3, 1), 7) : 3);
    }
    if (!silent) listeners.forEach(fn => { try { fn(get()); } catch (e) { console.error(e); } });
    return get();
  }

  const onChange = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

  /** "Saving… / Saved 14:32" pill in the context bar — for slow network feedback (UI-UX-PLAN.md §9). */
  function saveState(state) {
    const el = typeof document !== "undefined" && document.getElementById("pdcSave");
    if (!el) return;
    const offline = typeof navigator !== "undefined" && navigator.onLine === false;
    if (offline) { el.textContent = "Offline — changes may not save"; el.className = "ds-save ds-save--bad"; return; }
    if (state === "saving") { el.textContent = "Saving…"; el.className = "ds-save ds-save--busy"; return; }
    if (state === "error") { el.textContent = "Could not save — try again"; el.className = "ds-save ds-save--bad"; return; }
    if (state === "saved") {
      const t = new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
      el.textContent = `Saved ${t}`; el.className = "ds-save ds-save--ok";
      clearTimeout(el._t); el._t = setTimeout(() => { el.textContent = ""; el.className = "ds-save"; }, 4000);
      return;
    }
    el.textContent = ""; el.className = "ds-save";
  }

  /** Breadcrumb text for a deep page: Campaign → UC → AIC → Team → Day.
   *  parts: [{ label, href? }] — returns an HTML string. */
  function crumb(parts) {
    const esc2 = (v) => String(v ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
    return (parts || []).filter(Boolean).map(p => p.href
      ? `<a href="${p.href}">${esc2(p.label)}</a>`
      : `<b>${esc2(p.label)}</b>`).join(' <span class="ds-crumb-sep" aria-hidden="true">›</span> ');
  }

  /* ---------------- data helpers ---------------- */
  async function campaigns(force = false) {
    if (campaignRows && !force) return campaignRows;
    const { data } = await supabaseClient.from("campaigns")
      .select("id, name, status, start_date, end_date, total_days, catchup_days, uc_id, campaign_type")
      .order("start_date", { ascending: false });
    campaignRows = data || [];
    const bar = document.getElementById("pdcBar");
    if (bar && bar.children.length) buildBar(bar).catch(() => {});
    return campaignRows;
  }
  async function campaign(id) {
    const rows = await campaigns();
    return rows.find(c => c.id === (id === undefined ? state.campaignId : id)) || null;
  }
  async function formula(ucId) {
    const uc = ucId === undefined ? state.ucId : ucId;
    if (formulaRow !== undefined && formulaUc === (uc || null)) return formulaRow;
    let row = null;
    if (uc && typeof supabaseClient !== "undefined") {
      const { data } = await supabaseClient.from("calc_formulas")
        .select("doses_per_child, blue_per_child, blue_base, red_per_child, red_base").eq("uc_id", uc).maybeSingle();
      row = data || null;
    }
    formulaUc = uc || null; formulaRow = row;
    return row;
  }

  /* ---------------- the bar ---------------- */
  const PHASES = { planning: "Planning", active: "Campaign running", catchup: "Catch-up", completed: "Completed", closed: "Closed" };

  /** Builds the bar from the page's own ids. */
  function query(extra = {}) {
    const q = new URLSearchParams();
    const merged = { ...get(), ...extra };
    if (merged.campaignId) q.set("campaign", merged.campaignId);
    if (merged.ucId) q.set("uc", merged.ucId);
    if (merged.day) q.set("day", merged.day);
    if (merged.catchup) q.set("catchup", "1");
    /* page-specific parameters (team, auto, …) are passed through untouched —
       otherwise a link such as digitize-map.html?team=…&auto=1 silently lost
       the team and the page opened on the wrong record. */
    for (const [k, v] of Object.entries(extra)) {
      if (k === "campaignId" || k === "ucId" || k === "day" || k === "catchup") continue;
      if (v === null || v === undefined || v === "" || v === false) continue;
      q.set(k, String(v));
    }
    return q.toString();
  }

  function href(page, extra = {}) {
    const qs = query(extra);
    return page + (qs ? "?" + qs : "");
  }

  async function buildBar(mount) {
    init();
    const rows = await campaigns();
    const me = (typeof loadCurrentProfile === "function") ? await loadCurrentProfile().catch(() => null) : null;
    // A signed-in AIC belongs to one UC and one person: never ask for what we already know.
    if (me && me.uc_id && !state.ucId) state.ucId = me.uc_id;
    /* Auto-pick a campaign when the URL and localStorage have none. This must go through
       set() so the pages that are waiting on PDC.onChange() actually render: assigning
       state.campaignId directly left every page showing "Select a campaign above" until
       the user touched the picker by hand. */
    let autoPicked = false;
    if (!state.campaignId || !rows.some(c => c.id === state.campaignId)) {
      const active = rows.find(c => c.status !== "closed") || rows[0];
      if (active) state.campaignId = active.id, autoPicked = true;
    }
    store.write(state);

    const camp = rows.find(c => c.id === state.campaignId) || null;
    const nDays = Math.min(Math.max(parseInt(camp && camp.total_days) || 3, 1), 7);
    const opt = (r, sel) => `<option value="${r.id}" ${r.id === sel ? "selected" : ""}>${String(r.name ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]))}${r.status === "closed" ? " (closed)" : ""}</option>`;
    const dayOpts = Array.from({ length: nDays }, (_, i) => `<option value="${i + 1}" ${Number(state.day) === i + 1 ? "selected" : ""}>Day ${i + 1}</option>`).join("");

    mount.innerHTML = `
      <div class="ds-picker"><span>Campaign</span>
        <select id="pdcCampaign" aria-label="Campaign">${rows.map(r => opt(r, state.campaignId)).join("") || '<option value="">No campaign yet</option>'}</select>
      </div>
      <div class="ds-picker"><span>Day</span>
        <select id="pdcDay" aria-label="Campaign day" ${camp ? "" : "disabled"}><option value="">—</option>${dayOpts}</select>
      </div>
      <div class="ds-context-right">
        <span class="ds-save" id="pdcSave" aria-live="polite"></span>
        <button type="button" class="ds-save ds-save--bad" id="pdcOutbox" hidden aria-live="polite"
                title=""></button>
        <span class="ds-phase" id="pdcPhase"></span>
        <button type="button" class="ds-context-out" id="ctxSignOut" aria-label="Sign out" title="Sign out"><i class="bi bi-box-arrow-right"></i></button>
      </div>`;

    const ctxOut = mount.querySelector("#ctxSignOut");
    if (ctxOut) ctxOut.addEventListener("click", async () => {
      const ok = await UI.confirm({ title: "Sign out?", body: "You will need to sign in again to continue.", confirmLabel: "Sign out", cancelLabel: "Stay signed in" });
      if (ok && typeof signOut === "function") signOut();
    });

    const phase = mount.querySelector("#pdcPhase");
    if (camp) phase.innerHTML = `<span class="ds-dot" style="background:${camp.status === "closed" ? "var(--c-text-3)" : "var(--c-ok)"}"></span>${PHASES[camp.status] || camp.status || ""}`;
    else phase.textContent = "";

    mount.querySelector("#pdcCampaign").addEventListener("change", (e) => set({ campaignId: e.target.value || null }));
    mount.querySelector("#pdcDay").addEventListener("change", (e) => set({ day: e.target.value || null }));
    paintSideCamp(camp, nDays);
    if (autoPicked || state.campaignId) {
      pushUrl();
      listeners.forEach(fn => { try { fn(get()); } catch (e) { console.error(e); } });
    }
    if (resolveReady) { resolveReady(get()); resolveReady = null; }
    return get();
  }

  /** The sidebar chip: which campaign and day you are entering data for (UI-UX-PLAN.md §4.1).
   *  Shown twice on purpose — losing track of the campaign is a data-integrity problem. */
  function paintSideCamp(camp, nDays) {
    const el = typeof document !== "undefined" && document.getElementById("sideCamp");
    if (!el) return;
    if (!camp) { el.innerHTML = ""; el.hidden = true; return; }
    el.hidden = false;
    const esc2 = (v) => String(v ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
    const day = Math.min(Math.max(Number(state.day) || 1, 1), nDays || 3);
    const phase = camp.status === "closed" ? "Closed" : camp.status === "planning" ? "Planning" : `Day ${day} of ${nDays}`;
    el.innerHTML = `<span class="ds-side-camp__k">Working in</span>
      <b class="ds-side-camp__name" title="${esc2(camp.name)}">${esc2(camp.name)}</b>
      <span class="ds-side-camp__phase">${esc2(phase)}</span>`;
  }

  return { init, load: async () => init(), ready, get, set, onChange, campaigns, campaign, formula, query, href, buildBar, crumb, saveState };
})();

/* ---------------- keep the legacy dropdowns in sync ---------------- */
/* Until a page is migrated it owns a <select> such as campSel / filterCampaign / t_campaign.
   These two hooks make those behave like the bar: same remembered campaign, and picking one
   updates the context for every other page. */
document.addEventListener("change", (e) => {
  const el = e.target;
  if (!el || el.tagName !== "SELECT" || !el.id) return;
  if (/^(campSel|filterCampaign|[a-z]+_campaign)$/.test(el.id) && el.value) PDC.set({ campaignId: el.value });
}, true);

document.addEventListener("DOMContentLoaded", () => {
  PDC.init();
  // a page without the bar still remembers its campaign: if the context has one, prefer it once options exist
  PDC.onChange((s) => {
    document.querySelectorAll("select#campSel, select#filterCampaign, select[id$='_campaign']").forEach(el => {
      if (el.value !== s.campaignId && [...el.options].some(o => o.value === s.campaignId)) {
        el.value = s.campaignId;
        el.dispatchEvent(new Event("change", { bubbles: false }));   // only this select's own handler
      }
    });
  });
});

if (typeof module !== "undefined") module.exports = { PDC };
