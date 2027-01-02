// ============================================================
// nav.js — the app shell (UI-UX-PLAN.md §3 and §4.2)
//
// Six destinations instead of the old 27-link dropdown menu, filtered by role.
// The plan questionnaire gate and the "Login accounts" rule are now data, not code.
//
// Public API kept from the old file (pages depend on it):
//   renderSidebar(activeHref)   renders the sidebar + context bar into #sidebar-mount
//   PS.teamDone / PS.capsDone / PS.gate   the plan-questionnaire gate
//   applyPlanGate(root)         marks links with [data-gate] as locked while the gate is closed
//   navHref(href)               resolves a root-relative page path for the current folder
// ============================================================

const NAV = [
  {
    key: "today", href: "dashboard.html", icon: "bi-house-door", label: "Today", mobile: 1,
    sub: [],
  },
  {
    key: "campaign", icon: "bi-flag", label: "Campaign",
    roles: ["admin", "district_coordinator", "ucmo", "aic", "encoder", "viewer"],
    sub: [
      { href: "pages/campaigns.html", icon: "bi-calendar3", label: "Campaigns", roles: ["admin", "district_coordinator", "ucmo"] },
      { href: "pages/area-summary.html", icon: "bi-bar-chart", label: "Area summary" },
      { href: "pages/formulas.html", icon: "bi-sliders", label: "Calculation formulas", roles: ["admin", "district_coordinator", "ucmo"] },
    ],
  },
  {
    key: "plan", icon: "bi-clipboard-check", label: "Plan", mobile: 3,
    roles: ["admin", "district_coordinator", "ucmo", "aic", "encoder", "viewer"],
    sub: [
      { href: "pages/plan-setup.html", icon: "bi-ui-checks-grid", label: "Questionnaire" },
      { href: "pages/schools.html", icon: "bi-mortarboard", label: "Schools", gate: true, roles: ["admin", "district_coordinator", "ucmo", "aic", "encoder"] },
      { href: "pages/mmp.html", icon: "bi-telephone", label: "MMP / CNIC list", gate: true, roles: ["admin", "district_coordinator", "ucmo", "aic", "encoder"] },
      { href: "pages/households.html", icon: "bi-house", label: "Households", gate: true, roles: ["admin", "district_coordinator", "ucmo", "aic", "encoder"] },
      { href: "pages/missed-children.html", icon: "bi-person-exclamation", label: "Missed children", gate: true, roles: ["admin", "district_coordinator", "ucmo", "aic", "encoder"] },
      { href: "pages/team-targets.html", icon: "bi-bullseye", label: "Team targets", gate: true, roles: ["admin", "district_coordinator", "ucmo", "aic"] },
      { href: "pages/operational-plan.html", icon: "bi-map", label: "Operational plan", gate: true, roles: ["admin", "district_coordinator", "ucmo", "aic"] },
      { href: "pages/fixed-transit-plan.html", icon: "bi-geo-alt", label: "Fixed & transit plan", gate: true, roles: ["admin", "district_coordinator", "ucmo", "aic"] },
      { href: "pages/logistics.html", icon: "bi-box-seam", label: "Logistic plan", gate: true },
      { href: "pages/microplan.html", icon: "bi-file-earmark-text", label: "Microplan", gate: true },
      { href: "pages/maps.html", icon: "bi-image", label: "Maps", gate: true },
      { href: "pages/digitize-map.html", icon: "bi-bezier2", label: "Computerize maps", gate: true, roles: ["admin", "district_coordinator", "ucmo", "aic", "encoder"] },
      { href: "pages/download-micro-plan.html", icon: "bi-download", label: "Plan downloads", gate: true },
      { href: "pages/supervision-forms.html", icon: "bi-ui-checks", label: "Desk review & validation", gate: true },
      { href: "pages/uc-forms.html", icon: "bi-building", label: "UC summary & mobilization", gate: true, roles: ["admin", "district_coordinator", "ucmo", "aic"] },
    ],
  },
  {
    key: "team", icon: "bi-people", label: "Team", mobile: 4,
    roles: ["admin", "district_coordinator", "ucmo"],
    sub: [
      { href: "pages/staff.html", icon: "bi-person-badge", label: "Staff", roles: ["admin", "district_coordinator", "ucmo"] },
      { href: "pages/accounts.html", icon: "bi-key", label: "Login accounts", roles: ["admin", "ucmo"] },
      { href: "pages/pdf-downloads.html", icon: "bi-file-earmark-pdf", label: "PDF downloads", roles: ["admin", "district_coordinator", "ucmo", "aic"] },
    ],
  },
  {
    key: "reports", icon: "bi-clipboard-data", label: "Reports", mobile: 2,
    roles: ["admin", "district_coordinator", "ucmo", "aic", "encoder", "viewer"],
    sub: [
      { href: "pages/reporting.html", icon: "bi-pencil-square", label: "Daily reporting (2A)", roles: ["admin", "district_coordinator", "ucmo", "aic", "encoder"] },
      { href: "pages/reporting-history.html", icon: "bi-clock-history", label: "Previous reports" },
      { href: "pages/report-2b.html", icon: "bi-file-earmark-bar-graph", label: "2B form (UC)", roles: ["admin", "district_coordinator", "ucmo", "viewer"] },
      { href: "pages/audit-log.html", icon: "bi-shield-check", label: "Audit log", roles: ["admin", "district_coordinator"] },
    ],
  },
];

/* Flat list kept for the dashboard module grid and for anything that still walks it. */
const NAV_GROUPS = NAV.map(g => ({ key: g.key, icon: g.icon, label: g.label, links: (g.sub || []).map(l => ({ ...l })) })).filter(g => g.links.length);
const NAV_LINKS = NAV.flatMap(g => (g.href ? [{ href: g.href, label: g.label }] : [])).concat(NAV_GROUPS.flatMap(g => g.links));

let NAV_ME = null;          // the signed-in profile, cached for this page
async function navProfile() {
  if (NAV_ME !== null) return NAV_ME;
  try { NAV_ME = (typeof loadCurrentProfile === "function") ? await loadCurrentProfile() : null; } catch (e) { NAV_ME = null; }
  return NAV_ME;
}
const navRole = async () => { const p = await navProfile(); return p && p.role ? p.role : null; };
const roleAllows = (roles, role) => !roles || !role || roles.includes(role);

/** Resolves a root-relative page path ("pages/x.html" or "dashboard.html") for the current folder. */
function navHref(h) {
  const inPages = window.location.pathname.includes("/pages/");
  if (!h) return h;
  if (inPages) return h.startsWith("pages/") ? h.replace("pages/", "") : "../" + h;
  return h;
}
/** The page filename of a nav entry ("pages/schools.html" -> "schools.html"). */
const navFile = (h) => String(h || "").split("/").pop();

/* ---------------- the plan-questionnaire gate (unchanged logic) ---------------- */
const PS = {
  yn: (v) => v === "yes" || v === "no", num: (v) => v !== undefined && v !== null && v !== "" && Number(v) >= 0,
  teamDone(a) { a = a || {}; return this.yn(a.mmp) && this.yn(a.schools) && a.confirmed === true; },
  capsDone(c) { c = c || {}; return c.vit_a_needed === "no" || c.vit_a_needed === "yes"; },   // quantities come from the Calculation formulas
  async gate() {
    if (this._g) return this._g;
    return this._g = (async () => { try {
      const db = (typeof supabaseClient !== "undefined") ? supabaseClient : null; if (!db) return { open: true };
      // Admin, UCMO and district coordinators are never locked out: they review plans AIC by AIC.
      const p = await navProfile(); if (p && ["admin", "ucmo", "district_coordinator"].includes(p.role)) return { open: true, privileged: true };
      // Gate the campaign actually selected in the context bar; only fall back to the latest campaign when none is selected.
      let c = null;
      try { const pid = (typeof PDC !== "undefined" && PDC.get && PDC.get().campaignId) || null;
        if (pid) { const { data } = await db.from("campaigns").select("id, uc_id").eq("id", pid).maybeSingle(); c = data; } } catch (e) { /* fall through to latest */ }
      if (!c) { const { data: cs } = await db.from("campaigns").select("id, uc_id").order("start_date", { ascending: false }).limit(1); c = (cs || [])[0]; }
      if (!c) return { open: true, none: true };
      const [f, t] = await Promise.all([db.from("campaign_forms").select("aic_staff_id, form_type, data").eq("campaign_id", c.id).in("form_type", ["campaign_setup", "plan_setup"]),
        db.from("teams").select("team_no, aic_staff_id").eq("uc_id", c.uc_id).not("aic_staff_id", "is", null)]);
      if (f.error || t.error) return { open: true };
      const forms = f.data || [], teams = t.data || [], caps = (forms.find(x => x.form_type === "campaign_setup") || {}).data;
      const answered = (team) => this.teamDone((((forms.find(x => x.form_type === "plan_setup" && x.aic_staff_id === team.aic_staff_id) || {}).data || {}).teams || {})[team.team_no]);
      const done = teams.filter(answered).length, capsOk = this.capsDone(caps);
      return { open: capsOk && done === teams.length, capsOk, done, total: teams.length, campaign: c.id };
    } catch (e) { return { open: true }; } })();
  },
};

/** Marks links with [data-gate] as locked while the questionnaire is incomplete. */
async function applyPlanGate(root) {
  const g = await PS.gate(); if (g.open) return g;
  (root || document).querySelectorAll("[data-gate]").forEach(a => {
    a.classList.add("is-locked", "locked"); a.title = "Answer the plan questionnaire first";
    if (!a.querySelector(".lk")) a.insertAdjacentHTML("beforeend", ' <i class="bi bi-lock-fill lk" style="margin-left:auto;font-size:.75rem"></i>');
    a.addEventListener("click", (e) => { e.preventDefault(); location.href = navHref("pages/plan-setup.html"); });
  });
  return g;
}

/* ---------------- sidebar ---------------- */
const NAV_COLLAPSE_KEY = "pdc.nav.collapsed";

function navLink(l, here, role, gated) {
  const href = navHref(l.href);
  const active = navFile(l.href) === here;
  const locked = l.gate && gated && !gated.open;
  return `<a href="${href}"${l.gate ? ' data-gate="1"' : ""} class="${active ? "is-active" : locked ? "is-locked" : ""}"${active ? ' aria-current="page"' : ""}>
    <i class="bi ${l.icon}"></i><span class="ds-lbl">${adminEscape(l.label)}</span>${locked ? '<i class="bi bi-lock-fill" style="margin-left:auto;font-size:.7rem"></i>' : ""}</a>`;
}

function adminEscape(v) { return String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }

async function renderSidebar(activeHref) {
  const mount = document.getElementById("sidebar-mount");
  if (!mount) return;
  const embedded = new URLSearchParams(location.search).get("embed") === "1" || window.self !== window.top;
  if (embedded) {
    document.body.classList.add("embed");
    mount.innerHTML = "";
    // PRINT-SAFE: only unwraps layout wrappers created by the shell, never the page's own structure
    const shell = document.querySelector(".app-shell"), body = document.querySelector(".ds-main-body");
    if (shell) { shell.classList.remove("ds-shell"); shell.classList.add("is-embed"); }
    if (body) body.classList.remove("ds-main-body");
    return;
  }

  // keyboard users land on the sidebar first otherwise: add a skip link once per page
  if (!document.querySelector(".ds-skip")) {
    const body = document.querySelector(".ds-main-body") || document.querySelector(".ds-main");
    if (body && !body.id) body.id = "dsContent";
    if (body) body.setAttribute("tabindex", "-1");        // so the skip target can receive focus
    const skip = document.createElement("a");
    skip.className = "ds-skip"; skip.href = "#" + (body ? body.id : "dsContent"); skip.textContent = "Skip to content";
    document.body.insertBefore(skip, document.body.firstChild);
  }

  const here = activeHref || window.location.pathname.split("/").pop() || "dashboard.html";
  const me = await navProfile();
  const role = me && me.role ? me.role : null;
  const gated = await PS.gate();
  const collapsed = (() => { try { return new Set(JSON.parse(localStorage.getItem(NAV_COLLAPSE_KEY) || "[]")); } catch (e) { return new Set(); } })();

  const top = NAV.filter(g => roleAllows(g.roles, role));
  /** the group whose sub-list holds the page we are on (used to highlight a collapsed group) */
  const isCurrent = (g) => (g.sub || []).some(l => roleAllows(l.roles, role) && navFile(l.href) === here);
  const groupsHtml = top.map(g => {
    if (g.href) {
      const active = navFile(g.href) === here;
      return `<a href="${navHref(g.href)}" class="${active ? "is-active" : ""}"${active ? ' aria-current="page"' : ""}><i class="bi ${g.icon}"></i><span class="ds-lbl">${adminEscape(g.label)}</span></a>`;
    }
    const sub = (g.sub || []).filter(l => roleAllows(l.roles, role));
    if (!sub.length) return "";
    const open = !collapsed.has(g.key) || sub.some(l => navFile(l.href) === here);
    const counts = sub.map(l => (l.gate ? 1 : 0)).reduce((a, b) => a + b, 0);
    return `<button type="button" class="ds-navbtn${isCurrent(g) ? " is-current" : ""}" data-group="${g.key}" aria-expanded="${open}"${isCurrent(g) ? ' aria-current="true"' : ""}${g.mobile ? ` data-mobile="${g.mobile}"` : ""}>
        <i class="bi ${g.icon}"></i><span class="ds-lbl">${adminEscape(g.label)}</span>
        <i class="bi bi-chevron-${open ? "down" : "right"}" style="margin-left:auto;font-size:.65rem"></i></button>
      <div class="ds-sub" data-sub="${g.key}" ${open ? "" : "hidden"}>${sub.map(l => navLink(l, here, role, gated)).join("")}</div>`;
  }).join("");

  const initials = String((me && me.full_name) || "?").trim().split(/\s+/).slice(0, 2).map(w => w[0] || "").join("").toUpperCase();
  mount.className = "ds-side";
  const sideCollapsed = (() => { try { return localStorage.getItem("pdc.nav.rail") === "1"; } catch (e) { return false; } })();
  mount.innerHTML = `
    <div class="ds-brand-row">
      <a class="ds-brand" href="${navHref("dashboard.html")}"><i class="bi bi-shield-plus"></i>
        <span>Polio Dashboard<small>Layyah district</small></span></a>
      <button type="button" class="ds-rail-btn" id="railBtn" aria-label="Collapse the menu" aria-expanded="${!sideCollapsed}" title="Collapse the menu">
        <i class="bi bi-layout-sidebar-inset"></i></button>
    </div>
    <div class="ds-side-camp" id="sideCamp" aria-live="polite"></div>
    <nav class="ds-nav" aria-label="Main">${groupsHtml}</nav>
    <div class="ds-side-foot">
      <div class="ds-user"><span class="ds-avatar" aria-hidden="true">${adminEscape(initials)}</span>
        <span class="ds-user-txt"><b>${adminEscape((me && me.full_name) || "Signed in")}</b><small>${adminEscape(adminRoleLabel(role))}</small></span>
        <button type="button" class="ds-signout" id="signOutBtn" aria-label="Sign out" title="Sign out"><i class="bi bi-box-arrow-right"></i></button></div>
    </div>`;

  // remembered sidebar width: expanded (232px) or the icon rail (64px); the phone bar ignores it
  const applyRail = (on) => {
    mount.classList.toggle("is-rail", on);
    mount.querySelectorAll(".ds-navbtn, .ds-nav a").forEach(el => {
      if (on) {
        const lbl = el.querySelector(".ds-lbl") || el;
        el.title = String(lbl.textContent || "").trim();
      } else el.removeAttribute("title");
    });
    const b = mount.querySelector("#railBtn");
    if (b) { b.setAttribute("aria-expanded", String(!on)); b.setAttribute("aria-label", on ? "Expand the menu" : "Collapse the menu"); b.title = b.getAttribute("aria-label"); }
    if (on) mount.querySelectorAll(".ds-sub").forEach(x => x.setAttribute("hidden", ""));   // the rail has no room for sub-lists
    else mount.querySelectorAll(".ds-navbtn").forEach(btn => {
      const key = btn.dataset.group, sub = mount.querySelector(`[data-sub="${key}"]`);
      if (!sub) return;
      const open = !collapsed.has(key) || [...sub.querySelectorAll("a")].some(a => a.classList.contains("is-active"));
      if (open) sub.removeAttribute("hidden"); else sub.setAttribute("hidden", "");
      btn.setAttribute("aria-expanded", String(open));
    });
  };
  applyRail(sideCollapsed);
  if (window.matchMedia && window.matchMedia("(max-width: 1024px)").matches) {
    mount.querySelectorAll(".ds-navbtn, .ds-nav a").forEach(el => {
      const lbl = el.querySelector(".ds-lbl") || el;
      el.title = String(lbl.textContent || "").trim();
    });
  }
  const railBtn = mount.querySelector("#railBtn");
  if (railBtn) railBtn.addEventListener("click", () => {
    const on = !mount.classList.contains("is-rail");
    applyRail(on);
    try { localStorage.setItem("pdc.nav.rail", on ? "1" : "0"); } catch (e) {}
  });
  const out = mount.querySelector("#signOutBtn");
  if (out) out.addEventListener("click", async () => {
    const ok = await UI.confirm({ title: "Sign out?", body: "You will need to sign in again to continue.", confirmLabel: "Sign out", cancelLabel: "Stay signed in" });
    if (ok) signOut();
  });

  // group open/close, remembered
  /* the phone bottom bar: priority items first, and the two hubs that matter in the field
     (2A reporting, the registers) open their first page directly (UI-UX-PLAN.md §5.3) */
  mount.querySelectorAll(".ds-navbtn[data-mobile]").forEach(btn => {
    const key = btn.dataset.group;
    const direct = { reports: "pages/reporting.html", plan: "pages/schools.html", campaign: "pages/campaigns.html", team: "pages/staff.html" }[key];
    if (direct) btn.dataset.mobileHref = navHref(direct);
  });

  /* The sidebar is an icon rail for two different reasons: the user collapsed it, or the
     window is 1024px or narrower — app.css has a @media (max-width:1024px) block that shrinks
     the sidebar to the rail and hides .ds-sub, and it also hides the collapse button. In that
     second case the .is-rail class is never set, so this handler only toggled the `hidden`
     attribute on a sub-list that CSS already forces to display:none: tapping a group did
     nothing at all (a phone in Chrome "Desktop site" lays out at ~980px, i.e. inside that
     band). Treat both cases as a rail: a click opens the group's first page. */
  const isRailNow = () => mount.classList.contains("is-rail") ||
    !!(window.matchMedia && window.matchMedia("(max-width: 1024px)").matches);

  /* In the rail there is no room for an inline sub-list (app.css hides .ds-sub there), so a
     click opens a small flyout next to the icon listing the group's pages. Previously the
     click only toggled the `hidden` attribute on a sub-list CSS had already hidden, so
     nothing at all happened on a tablet or a phone in Chrome "Desktop site" (~980px). */
  let flyout = null;
  const closeFlyout = () => {
    if (flyout) { flyout.remove(); flyout = null; }
    mount.querySelectorAll(".ds-navbtn[aria-expanded=true]").forEach(b => b.setAttribute("aria-expanded", "false"));
  };
  const openFlyout = (btn) => {
    const sub = mount.querySelector(`[data-sub="${btn.dataset.group}"]`);
    if (!sub) return;
    const already = flyout && flyout.dataset.group === btn.dataset.group;
    closeFlyout();
    if (already) return;
    flyout = document.createElement("div");
    flyout.className = "ds-flyout";
    flyout.dataset.group = btn.dataset.group;
    flyout.innerHTML = `<span class="ds-flyout__title">${adminEscape(btn.querySelector(".ds-lbl").textContent)}</span>` +
      [...sub.querySelectorAll("a")].map(a => a.outerHTML).join("");
    document.body.appendChild(flyout);
    const r = btn.getBoundingClientRect();
    flyout.style.top = Math.max(8, Math.min(r.top, window.innerHeight - flyout.offsetHeight - 8)) + "px";
    flyout.style.left = Math.max(8, Math.round(r.right) + 6) + "px";
    btn.setAttribute("aria-expanded", "true");
  };
  document.addEventListener("click", (e) => {
    if (!flyout) return;
    // a link inside the flyout is a normal navigation — close the menu as it leaves
    if (flyout.contains(e.target) && e.target.closest("a")) { closeFlyout(); return; }
    if (flyout.contains(e.target) || e.target.closest(".ds-navbtn")) return;
    closeFlyout();
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeFlyout(); });
  window.addEventListener("resize", () => { if (flyout && !isRailNow()) closeFlyout(); });

  mount.querySelectorAll(".ds-navbtn").forEach(btn => btn.addEventListener("click", (e) => {
    if (window.matchMedia && window.matchMedia("(max-width: 720px)").matches && btn.dataset.mobileHref) {
      e.stopPropagation();
      window.location.href = btn.dataset.mobileHref;
      return;
    }
    if (isRailNow()) { e.stopPropagation(); openFlyout(btn); return; }
    const key = btn.dataset.group, sub = mount.querySelector(`[data-sub="${key}"]`);
    if (!sub) return;
    const open = sub.hasAttribute("hidden");
    if (open) sub.removeAttribute("hidden"); else sub.setAttribute("hidden", "");
    btn.setAttribute("aria-expanded", String(open));
    const chev = btn.querySelector("i:last-child"); if (chev) chev.className = `bi bi-chevron-${open ? "down" : "right"}`;
    if (open) collapsed.delete(key); else collapsed.add(key);
    try { localStorage.setItem(NAV_COLLAPSE_KEY, JSON.stringify([...collapsed])); } catch (e) {}
  }));
  // plan flow ribbon on the dashboard (UI-UX-PLAN.md §4.2)
  if (here === "dashboard.html") renderFlowOnDashboard(gated);

  // context bar (campaign / day / phase)
  if (typeof PDC !== "undefined") {
    const shell = document.querySelector(".ds-shell");
    const main = document.querySelector(".ds-main");
    if (shell && main && !document.querySelector(".ds-context")) {
      const bar = document.createElement("div");
      bar.className = "ds-context";
      bar.setAttribute("role", "region");
      bar.setAttribute("aria-label", "Current campaign and day");
      main.insertBefore(bar, main.firstChild);
      bar.id = "pdcBar";
      await PDC.buildBar(bar);
    }
  }
  await applyPlanGate(mount);
}

function adminRoleLabel(role) {
  return ({ admin: "Administrator", district_coordinator: "District coordinator", ucmo: "UCMO", aic: "Area Incharge", encoder: "Data entry", viewer: "Viewer", team_member: "Team member" })[role] || role || "Signed in";
}

/* The role gate for Login accounts is now part of the NAV table (roles: [...]).
   Kept for compatibility with any page that called it. */
async function applyRoleGate() { /* no-op: handled by the role-filtered NAV */ }

/* ---------------- plan flow ribbon ---------------- */
/* Shows the five planning steps with what is done and what is left, from data the gate already
   fetched (PS.gate()) plus the two register counts. Nothing here blocks a page: it is guidance. */
async function renderFlowOnDashboard(gated) {
  const mount = document.getElementById("flowMount");
  if (!mount) return;
  const steps = [
    { n: 1, label: "Questionnaire", href: "pages/plan-setup.html", state: "todo" },
    { n: 2, label: "Registers", href: "pages/schools.html", state: "todo" },
    { n: 3, label: "Targets", href: "pages/team-targets.html", state: "todo" },
    { n: 4, label: "Operational plan", href: "pages/operational-plan.html", state: "todo" },
    { n: 5, label: "Print & report", href: "pages/download-micro-plan.html", state: "todo" },
  ];
  const gate = gated || await PS.gate();
  const campId = (typeof PDC !== "undefined" && PDC.get().campaignId) || (gate && gate.campaign) || null;
  let regs = null, targets = { n: 0, total: 0 };
  if (campId && typeof supabaseClient !== "undefined") {
    const [{ count: nSchools }, { count: nMmp }, { count: nHouse }, { count: nMiss }] = await Promise.all([
      supabaseClient.from("school_assignments").select("*", { count: "exact", head: true }).eq("campaign_id", campId),
      supabaseClient.from("mmp_assignments").select("*", { count: "exact", head: true }).eq("campaign_id", campId),
      supabaseClient.from("households").select("*", { count: "exact", head: true }).eq("campaign_id", campId),
      supabaseClient.from("missed_children").select("*", { count: "exact", head: true }).eq("campaign_id", campId),
    ]);
    regs = { schools: nSchools || 0, mmp: nMmp || 0, households: nHouse || 0, missed: nMiss || 0 };
    const { data: t } = await supabaseClient.from("team_targets").select("team_no, campaign_day").eq("campaign_id", campId);
    targets.n = (t || []).length;
  }
  if (gate && gate.total) steps[0] = { ...steps[0], state: gate.open ? "done" : "current", sub: gate.open ? "confirmed" : `${gate.done} of ${gate.total} teams` };

  const regCount = regs ? (regs.schools ? 1 : 0) + (regs.households ? 1 : 0) + (regs.mmp ? 1 : 0) : 0;
  steps[1] = { ...steps[1], state: regCount >= 3 ? "done" : gate && gate.open ? "current" : "locked",
    sub: regs ? `${regCount} of 3 registers` : "—" };
  steps[2] = { ...steps[2], state: targets.n ? "done" : steps[1].state === "done" ? "current" : "locked",
    sub: targets.n ? `${targets.n} set` : "not set" };

  mount.innerHTML = `<div class="ds-flow" role="list" aria-label="Planning steps">` + steps.map(s => {
    const cls = s.state === "done" ? "is-done" : s.state === "current" ? "is-current" : s.state === "locked" ? "is-locked" : "";
    const icon = s.state === "done" ? '<i class="bi bi-check2"></i>' : s.n;
    const inner = `<span class="ds-step-n">${icon}</span><span>${adminEscape(s.label)}${s.sub ? `<span class="ds-step-sub">${adminEscape(s.sub)}</span>` : ""}</span>`;
    return s.state === "locked"
      ? `<a class="${cls}" href="${navHref(s.href)}" data-gate="1" role="listitem">${inner}</a>`
      : `<a class="${cls}" href="${navHref(s.href)}" role="listitem">${inner}</a>`;
  }).join("") + `</div>`;
  await applyPlanGate(mount);
}
