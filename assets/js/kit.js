/* ============================================================
   kit.js — small element builders so pages stop writing HTML strings with
   inline styles and onclick attributes (UI-UX-PLAN.md §4.3).

     K.h(tag, attrs, ...children)        element; attrs: class, data-*, aria-*, onClick(fn)
     K.field({label, control, help, error, required})  labelled wrapper (always for/id)
     K.select({label, options, value, onChange})       <select> with options [[value,label]]
     K.table({columns, rows, empty})     columns: [{key,label,align,render}]
     K.toolbar(...children) / K.pill(text, tone) / K.stat({label, value, note, tone, href})
     K.section(title, sub) / K.card(title, ...children)
     K.formBusy(form, on)                disables a whole form while saving
     K.on(selector, event, fn)           one delegated listener per page

   Everything uses textContent for user data; there is no innerHTML for values.
   ============================================================ */
const K = (() => {
  const ATTRS = new Set(["value", "checked", "selected", "disabled", "required", "readOnly", "multiple", "hidden"]);
  const PROP = new Set(["textContent", "innerHTML", "value", "checked", "disabled", "selected", "id", "type", "name", "className", "title", "placeholder", "min", "max", "step", "inputMode", "href", "target", "rel", "for"]);

  /** h("button", {class:"btn", onClick: () => …}, "Save") */
  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === "class" || k === "className") el.className = v;
      else if (k === "dataset") Object.assign(el.dataset, v);
      else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
      else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (PROP.has(k)) el[k] = v;
      else if (ATTRS.has(k)) el[k] = v;
      else el.setAttribute(k, v === true ? "" : String(v));
    }
    for (const c of children.flat(Infinity)) {
      if (c === null || c === undefined || c === false) continue;
      el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return el;
  }

  let uid = 0;
  /** A labelled field. `control` may be an element or a builder that receives the id. */
  function field({ label, control, help, error, required = false, id, className }) {
    // if the control already carries an id (K.select(...)), label THAT — never invent a second one
    const existing = control && control.id;
    const cid = id || existing || `f${++uid}`;
    const el = typeof control === "function" ? control(cid) : control;
    if (el && !el.id) el.id = cid;
    const describedBy = [];
    if (help) describedBy.push(cid + "-h");
    if (error) describedBy.push(cid + "-e");
    if (el) {
      if (describedBy.length) el.setAttribute("aria-describedby", describedBy.join(" "));
      if (required) { el.setAttribute("aria-required", "true"); }
      if (error) el.setAttribute("aria-invalid", "true");
    }
    return h("div", { class: "ds-field" + (className ? " " + className : "") },
      label ? h("label", { for: cid }, label, required ? h("span", { class: "ds-req" }, " *") : null) : null,
      el,
      help ? h("span", { class: "ds-help", id: cid + "-h" }, help) : null,
      error ? h("span", { class: "ds-err", id: cid + "-e", role: "alert" }, error) : null);
  }

  /** options: [[value, label], ...] or [{value,label}] */
  function select({ id, options = [], value, onChange, className, placeholder }) {
    const el = h("select", { id, class: className, onChange: onChange ? (e) => onChange(e.target.value, e) : undefined });
    if (placeholder !== undefined) el.appendChild(h("option", { value: "" }, placeholder));
    for (const o of options) {
      const [v, l] = Array.isArray(o) ? o : [o.value, o.label];
      el.appendChild(h("option", { value: v }, l));
    }
    if (value !== undefined && value !== null) el.value = String(value);
    return el;
  }

  /** columns: [{key, label, align, render(row)}], rows: array. Renders a <table class="ds-table">. */
  function table({ columns, rows, empty, onRowClick, className }) {
    const tbody = h("tbody");
    if (!rows || !rows.length) {
      tbody.appendChild(h("tr", null, h("td", { colspan: columns.length }, empty || UI.empty({ title: "Nothing here yet" }))));
    } else {
      for (const r of rows) {
        const tr = h("tr", onRowClick ? { class: "ds-row-click", onClick: (e) => { if (!e.target.closest("button, a, input, select")) onRowClick(r, e); } } : null);
        for (const c of columns) {
          const v = c.render ? c.render(r) : r[c.key];
          // data-label lets app.css turn the row into a card on a phone (UI-UX-PLAN.md phase 5)
          tr.appendChild(h("td", { class: (c.align === "right" || c.num ? "num" : "") + (c.className ? " " + c.className : ""),
            "data-label": c.label || "" },
            v instanceof Node ? v : (v === null || v === undefined ? "" : String(v))));
        }
        tbody.appendChild(tr);
      }
    }
    return h("table", { class: "ds-table ds-table--cards" + (className ? " " + className : "") },
      h("thead", null, h("tr", null, columns.map(c => h("th", { class: (c.align === "right" || c.num ? "num" : "") + (c.className ? " " + c.className : "") }, c.label)))),
      tbody);
  }

  const card = (title, ...children) => h("section", { class: "ds-card" }, title ? h("div", { class: "ds-card-head" }, h("h2", null, title)) : null, ...children);
  const section = (title, sub) => h("div", { class: "ds-section" }, title, sub ? h("span", { class: "ds-section-sub" }, sub) : null);
  const pill = (text, tone = "") => h("span", { class: "ds-pill" + (tone ? ` ds-pill--${tone}` : "") }, text);
  const stat = ({ label, value, note, tone = "", href }) => {
    const inner = [h("div", { class: "ds-stat-label" }, label), h("div", { class: "ds-stat-value" }, value === null || value === undefined ? "—" : String(value)), note ? h("div", { class: "ds-stat-note" }, note) : null];
    return href ? h("a", { class: "ds-stat" + (tone ? ` ds-stat--${tone}` : ""), href }, ...inner) : h("div", { class: "ds-stat" + (tone ? ` ds-stat--${tone}` : "") }, ...inner);
  };
  const toolbar = (...children) => h("div", { class: "ds-toolbar" }, ...children);
  const btn = (label, { onClick, variant, icon, type = "button", small, title, href } = {}) => {
    const cls = "ds-btn" + (variant ? ` ds-btn--${variant}` : "") + (small ? " ds-btn--sm" : "");
    const kids = [icon ? h("i", { class: "bi " + icon }) : null, label];
    return href ? h("a", { class: cls, href, title }, ...kids) : h("button", { class: cls, type, onClick, title }, ...kids);
  };

  function formBusy(form, on) {
    if (!form) return;
    form.querySelectorAll("button, input, select, textarea").forEach(el => {
      if (on) { if (!el.disabled) el.dataset.wasDisabled = ""; el.disabled = true; }
      else if (el.dataset.wasDisabled === "") { el.disabled = false; delete el.dataset.wasDisabled; }
    });
    const b = form.querySelector("[type=submit]");
    if (b) b.setAttribute("aria-busy", on ? "true" : "false");
  }

  /** One delegated listener for the whole page. */
  function on(root, selector, event, fn) {
    (root || document).addEventListener(event, (e) => {
      const t = e.target.closest && e.target.closest(selector);
      if (t && (root || document).contains(t)) fn(e, t);
    });
  }

  const $ = (id) => document.getElementById(id);

  return { h, field, select, table, card, section, pill, stat, toolbar, btn, formBusy, on, $ };
})();

if (typeof module !== "undefined") module.exports = { K };
