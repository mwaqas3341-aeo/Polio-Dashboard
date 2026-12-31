/* ============================================================
   ui.js — shared UI primitives (UI-UX-PLAN.md §4.3)

   Replaces the per-page habits this app grew: alert()/confirm(), "Loading…"
   text, per-page #msg divs, hand-rolled overlays.

     UI.toast(message, {tone, title, timeout})   non-blocking message
     UI.confirm({title, body, confirmLabel, danger})  Promise<boolean>
     UI.modal({title, body, actions}) / UI.drawer({...})
     UI.busy(element, on)                       spinner on a button
     UI.skeleton(rows)                          HTML string
     UI.empty({icon, title, text, action})      HTML string
     UI.error(err, fallback)                    {title, detail} from a thrown / Supabase error
     UI.fail(err)                               toast the mapped error (returns true)
     UI.info(text)                              info button; click shows a popover

   No dependencies. Escapes everything unless explicitly told otherwise.
   ============================================================ */
const UI = (() => {
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  /* ---------------- toast ---------------- */
  let host = null;
  function toastHost() {
    if (host && document.body.contains(host)) return host;
    host = document.createElement("div");
    host.className = "ds-toasts";
    host.setAttribute("aria-live", "polite");
    host.setAttribute("aria-atomic", "false");
    document.body.appendChild(host);
    return host;
  }
  const ICONS = { ok: "bi-check-circle-fill", bad: "bi-exclamation-circle-fill", warn: "bi-exclamation-triangle-fill", "": "bi-info-circle-fill" };
  /**
   * @param {string} message  plain text (escaped by this function)
   * @param {{tone?: "ok"|"bad"|"warn"|"", title?: string, timeout?: number}} [opts]
   */
  function toast(message, opts = {}) {
    const tone = opts.tone || "";
    const el = document.createElement("div");
    el.className = "ds-toast" + (tone ? ` ds-toast--${tone}` : "");
    el.setAttribute("role", tone === "bad" ? "alert" : "status");
    el.innerHTML = `<i class="bi ${ICONS[tone] || ICONS[""]}"></i>
      <div class="ds-toast-body">${opts.title ? `<b>${esc(opts.title)}</b>` : ""}<span>${esc(message)}</span></div>
      ${opts.action && opts.action.label ? `<button type="button" class="ds-toast-act">${esc(opts.action.label)}</button>` : ""}
      <button type="button" class="ds-toast-x" aria-label="Dismiss"><i class="bi bi-x-lg"></i></button>`;
    const kill = () => el.remove();
    el.querySelector(".ds-toast-x").addEventListener("click", kill);
    if (opts.action && opts.action.onClick) {
      el.querySelector(".ds-toast-act").addEventListener("click", () => { kill(); try { opts.action.onClick(); } catch (e) { console.error(e); } });
    }
    toastHost().appendChild(el);
    const ms = opts.timeout ?? (tone === "bad" ? 9000 : 4500);
    if (ms) setTimeout(kill, ms);
    return el;
  }

  /* ---------------- dialogs ---------------- */
  function dialog({ title = "", body = "", kind = "dialog", actions = [], dismissible = true }) {
    return new Promise((resolve) => {
      const d = document.createElement("dialog");
      d.className = "ds-" + kind;
      d.setAttribute("aria-label", title || (kind === "drawer" ? "Drawer" : "Dialog"));
      d.innerHTML = `<div class="ds-dialog-head"><h2>${esc(title)}</h2>
          ${dismissible ? `<button type="button" class="ds-btn ds-btn--ghost ds-btn--icon" data-x aria-label="Close"><i class="bi bi-x-lg"></i></button>` : ""}
        </div>
        <div class="ds-dialog-body"></div>
        ${actions.length ? `<div class="ds-dialog-foot"></div>` : ""}`;
      const bodyEl = d.querySelector(".ds-dialog-body");
      if (typeof body === "string") bodyEl.innerHTML = body; else if (body) bodyEl.appendChild(body);
      const finish = (value) => { if (d.open) d.close(); d.remove(); resolve(value); };
      const foot = d.querySelector(".ds-dialog-foot");
      (actions.length ? actions : [{ label: "Close", value: null, variant: "secondary" }]).forEach(a => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "ds-btn" + (a.variant ? ` ds-btn--${a.variant}` : "");
        b.textContent = a.label;
        b.addEventListener("click", async () => {
          // "Save and add another": an action can return the string "again" to keep the drawer open.
          if (a.onClick) { const r = await a.onClick(d, finish); if (r === false || r === "again") return; }
          finish(a.value);
        });
        (foot || d.querySelector(".ds-dialog-head")).appendChild(b);
      });
      d.querySelectorAll("[data-x]").forEach(x => x.addEventListener("click", () => finish(null)));
      if (dismissible) d.addEventListener("cancel", (e) => { e.preventDefault(); finish(null); });
      d.addEventListener("close", () => { if (d.isConnected) d.remove(); });
      document.body.appendChild(d);
      d.showModal();
    });
  }

  /**
   * Promise<boolean>. Replaces confirm().
   * Accepts either `UI.confirm("Question?")` or
   * `UI.confirm({title, body, confirmLabel, danger})`.
   */
  function confirm(opts) {
    if (typeof opts === "string") opts = { title: "Please confirm", body: opts };
    const { title = "Are you sure?", body = "", confirmLabel = "Confirm", cancelLabel = "Cancel", danger = false } = opts || {};
    const b = document.createElement("div");
    b.innerHTML = typeof body === "string" && body.includes("<") ? body : `<p style="margin:0">${esc(body)}</p>`;
    return dialog({
      title, body: b,
      actions: [
        { label: cancelLabel, value: false, variant: "secondary" },
        { label: confirmLabel, value: true, variant: danger ? "danger" : "" },
      ],
    }).then(v => v === true);
  }

  /** Promise<null | any> — the value of the action that closed it. */
  const modal = (opts) => dialog({ ...opts, kind: "dialog" });
  const drawer = (opts) => dialog({ ...opts, kind: "drawer" });

  /* ---------------- undo instead of confirm ----------------
     Puts a toast with an Undo button; the caller removes the row from the screen at once and
     only commits (or rolls back) when the toast expires. `label` is what was deleted.
     undoable({ message, undoLabel = "Undo", timeout = 6000, onUndo, onExpire }) -> void */
  function undoable({ message, undoLabel = "Undo", timeout = 6000, onUndo, onExpire } = {}) {
    let done = false;
    const el = toast(message, {
      tone: "",
      timeout: 0,
      action: { label: undoLabel, onClick: async () => { if (done) return; done = true; try { await onUndo && onUndo(); } catch (e) { console.error(e); } } },
    });
    setTimeout(async () => {
      if (done) return;
      done = true;
      el.remove();
      try { await (onExpire && onExpire()); } catch (e) { console.error(e); }
    }, timeout);
  }

  /* ---------------- print preview ----------------
     Shows what is about to go to the printer before it goes (UI-UX-PLAN.md §4.5).
     opts: { title, sheets: [{ label, pages }], orientation, note, before }  -> Promise<boolean> */
  async function printPreview(opts = {}) {
    const sheets = opts.sheets || [];
    const pages = sheets.reduce((n, s) => n + (s.pages || 1), 0);
    const rows = sheets.length
      ? sheets.map(s => `<tr><td data-label="Sheet">${esc(s.label)}</td><td data-label="Pages" class="num">${s.pages ?? 1}</td></tr>`).join("")
      : `<tr><td colspan="2">${esc(opts.empty || "Nothing to print yet.")}</td></tr>`;
    const body = document.createElement("div");
    body.innerHTML = `<table class="ds-table ds-table--cards" style="width:100%">
        <thead><tr><th>Sheet</th><th class="num">Pages</th></tr></thead><tbody>${rows}</tbody></table>
      <p class="ds-muted" style="margin:var(--sp-3) 0 0">
        ${esc(opts.orientation || "A4 portrait")} · about ${pages} page${pages === 1 ? "" : "s"} in total.
        ${opts.note ? esc(opts.note) : ""}</p>`;
    const ok = await dialog({
      title: opts.title || "Print preview",
      body,
      kind: "dialog",
      actions: [
        { label: "Cancel", value: false, variant: "secondary" },
        { label: "Open the print dialog", value: true, onClick: async () => { if (opts.before) await opts.before(); return true; } },
      ],
    });
    return ok === true;
  }

  /* ---------------- button busy state ---------------- */
  function busy(el, on = true) {
    if (!el) return;
    if (on) { el.dataset.wasDisabled = el.disabled ? "1" : ""; el.disabled = true; el.setAttribute("aria-busy", "true"); }
    else { el.disabled = el.dataset.wasDisabled === "1"; delete el.dataset.wasDisabled; el.removeAttribute("aria-busy"); }
  }

  /* ---------------- HTML-string helpers ---------------- */
  const skeleton = (rows = 3) => `<div class="ds-skel" aria-hidden="true">${Array.from({ length: rows }, () => "<span></span>").join("")}</div>`;

  /** @param {{icon?: string, title?: string, text?: string, action?: string}} o  action is trusted HTML (a button/link you built) */
  /** A failed load with a Retry button (UI-UX-PLAN.md §9: offline / slow network). */
  function loadFailed(message, onRetry) {
    const wrap = document.createElement("div");
    wrap.className = "ds-empty ds-empty--bad";
    wrap.innerHTML = `<i class="bi bi-wifi-off"></i><b>Could not load</b><p>${esc(message || "The network did not answer.")}</p>`;
    if (onRetry) {
      const b = document.createElement("button");
      b.type = "button"; b.className = "ds-btn ds-btn--secondary ds-btn--sm"; b.textContent = "Try again";
      b.addEventListener("click", () => { b.disabled = true; b.textContent = "Trying…"; Promise.resolve(onRetry()).catch(() => {}); });
      wrap.appendChild(b);
    }
    return wrap;
  }

  function empty({ icon = "bi-inbox", title = "Nothing here yet", text = "", action = "" } = {}) {
    return `<div class="ds-empty"><i class="bi ${icon}"></i><b>${esc(title)}</b>${text ? `<p>${esc(text)}</p>` : ""}${action}</div>`;
  }

  /* ---------------- error mapping (UI-UX-PLAN.md §4.5) ---------------- */
  const RULES = [
    [/row-level security|permission denied/i, "You don't have access to this", "Ask your UCMO or administrator if you need it."],
    [/duplicate key|already exists|unique constraint/i, "That record already exists", "Edit the existing one instead."],
    [/Failed to fetch|NetworkError|Load failed|network/i, "Connection problem", "Check your internet and try again — nothing was lost."],
    [/JWT|not authenticated|refresh token/i, "Your session has ended", "Sign in again to continue."],
    [/violates foreign key/i, "This is still in use", "Another record refers to it, so it cannot be removed."],
    [/violates not-null/i, "A required field is empty", ""],
    [/violates check constraint/i, "That value is not allowed", ""],
    [/timeout|timed out/i, "The server took too long", "Try again in a moment."],
  ];
  /** @returns {{title: string, detail: string}} */
  function error(err, fallback = "Something went wrong") {
    const raw = String((err && (err.message || err.error_description)) || err || "");
    for (const [re, title, hint] of RULES) if (re.test(raw)) return { title, detail: hint };
    return { title: fallback, detail: raw && raw.length < 160 ? raw : "" };
  }
  /** Toast a mapped error. Returns true when it handled something. */
  function fail(err, fallback) {
    if (!err) return false;
    const e = error(err, fallback);
    toast(e.detail ? `${e.title} — ${e.detail}` : e.title, { tone: "bad" });
    return true;
  }

  /* ---------------- info popover ---------------- */
  let pop = null;
  function closeInfo() { if (pop) { pop.remove(); pop = null; } }
  /** An ⓘ button carrying HTML content for the popover. */
  function info(html, label = "More information") {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "ds-info-btn";
    b.setAttribute("aria-label", label);
    b.dataset.info = html;
    b.innerHTML = '<i class="bi bi-info-lg"></i>';
    return b;
  }
  document.addEventListener("click", (e) => {
    const trigger = e.target.closest && e.target.closest("[data-info]");
    if (!trigger) { closeInfo(); return; }
    e.stopPropagation();
    const wasOpen = pop && pop._for === trigger;
    closeInfo();
    if (wasOpen) return;
    pop = document.createElement("div");
    pop.className = "ds-info-pop";
    pop._for = trigger;
    pop.setAttribute("role", "tooltip");
    pop.innerHTML = trigger.dataset.info;
    document.body.appendChild(pop);
    const r = trigger.getBoundingClientRect();
    const pr = pop.getBoundingClientRect();
    pop.style.left = Math.max(8, Math.min(r.left, window.innerWidth - pr.width - 8)) + window.scrollX + "px";
    pop.style.top = r.bottom + window.scrollY + 6 + "px";
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeInfo(); });

  /* ---------------- drop-in replacements for alert() ---------------- */
  /** generic message with an automatic tone (for messages built from variables) */
  const say = (message) => toast(String(message ?? ""), { tone: "" });
  /** a message that reports success (was an alert("... saved") etc.) */
  const ok = (message) => toast(String(message ?? ""), { tone: "ok" });
  /** a message that reports a problem */
  const bad = (message) => toast(String(message ?? ""), { tone: "bad" });

  return { toast, confirm, modal, drawer, busy, skeleton, empty, error, fail, info, esc, closeInfo, say, ok, bad, printPreview, undoable, loadFailed };
})();

if (typeof module !== "undefined") module.exports = { UI };
