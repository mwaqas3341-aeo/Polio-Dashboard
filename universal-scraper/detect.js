/* Universal Scraper — page helper, injected into the site tab.
 * Idempotent: defines window.__uscraper once. Uses only DOM APIs.
 */
(function () {
  'use strict';
  if (window.__uscraper) return;

  const norm = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  const SAFE_ID = /^[A-Za-z][\w-]*$/;

  // Visible = no ancestor (or itself) is display:none / hidden.
  const isVisible = (el) => {
    for (let e = el; e && e.nodeType === 1; e = e.parentElement) {
      if (e.hasAttribute('hidden')) return false;
      const st = window.getComputedStyle(e);
      if (st.display === 'none' || st.visibility === 'hidden') return false;
    }
    return !!el;
  };
  const textOf = (el) => norm(el.innerText || el.textContent || el.value || '');

  // Build a selector that points back to this element.
  function cssPath(el) {
    if (el.id && SAFE_ID.test(el.id) && document.querySelectorAll('#' + el.id).length === 1) return '#' + el.id;
    const parts = [];
    let e = el;
    while (e && e.nodeType === 1 && e !== document.documentElement) {
      if (e.id && SAFE_ID.test(e.id) && document.querySelectorAll('#' + e.id).length === 1) {
        parts.unshift('#' + e.id);
        break;
      }
      let part = e.tagName.toLowerCase();
      const parent = e.parentElement;
      if (parent) {
        const same = Array.from(parent.children).filter((c) => c.tagName === e.tagName);
        if (same.length > 1) part += ':nth-of-type(' + (same.indexOf(e) + 1) + ')';
      }
      parts.unshift(part);
      e = parent;
    }
    return parts.join(' > ');
  }

  function headersOf(table) {
    let ths = table.querySelectorAll('thead th');
    if (!ths.length) {
      const first = table.querySelector('tr');
      ths = first ? first.querySelectorAll('th') : [];
    }
    return Array.from(ths).map((th) => textOf(th));
  }

  function bodyRows(table) {
    let trs = table.querySelectorAll('tbody tr');
    if (!trs.length) trs = table.querySelectorAll('tr');
    return Array.from(trs).filter((tr) => tr.querySelector('td'));
  }

  // Loading / empty placeholders are not data rows.
  function isPlaceholder(tr) {
    const tds = tr.querySelectorAll('td');
    if (tds.length === 1 && (tds[0].colSpan || 1) > 1) return true;
    const t = textOf(tr).toLowerCase();
    return tds.length <= 2 && /^(processing|loading|no data available|no matching records found|no data)/.test(t);
  }

  function readRows(table) {
    return bodyRows(table).filter((tr) => !isPlaceholder(tr)).map((tr) => {
      const tds = Array.from(tr.querySelectorAll('td'));
      return {
        cells: tds.map((td) => textOf(td)),
        links: Array.from(tr.querySelectorAll('a[href]')).map((a) => a.href),
        tips: Array.from(tr.querySelectorAll('[title],[data-original-title]'))
          .map((el) => norm(el.getAttribute('data-original-title') || el.getAttribute('title')))
          .filter(Boolean)
      };
    });
  }

  // Signature of what the table shows now, used to detect a page change.
  function signature(rows) {
    if (!rows.length) return '';
    return rows.length + '#' + rows[0].cells.join('\u241f') + '#' + rows[rows.length - 1].cells.join('\u241f');
  }

  function detectTables() {
    const out = [];
    for (const table of Array.from(document.querySelectorAll('table'))) {
      if (!isVisible(table)) continue;
      const rows = readRows(table);
      if (!rows.length) continue;
      out.push({
        selector: cssPath(table),
        headers: headersOf(table),
        rowCount: rows.length,
        preview: rows.slice(0, 3).map((r) => r.cells.slice(0, 6).join(' | '))
      });
    }
    return out;
  }

  function isDisabled(el) {
    if (el.disabled) return true;
    if (el.getAttribute('aria-disabled') === 'true') return true;
    const cls = (el.className && String(el.className)) || '';
    if (/\bdisabled\b/.test(cls)) return true;
    const li = el.closest('li');
    if (li && /\bdisabled\b/.test(String(li.className || ''))) return true;
    return false;
  }

  // Find the "next page" control. If a selector is given, use it exactly.
  function findNextEl(selector) {
    if (selector) return document.querySelector(selector);
    const candidates = Array.from(document.querySelectorAll('a,button,li,span,input[type=button],input[type=submit]'));
    for (const el of candidates) {
      if (!isVisible(el)) continue;
      const text = textOf(el);
      const label = norm(el.getAttribute('aria-label') || el.getAttribute('title') || '');
      const cls = String(el.className || '');
      const looksNext = /^(next|next page|next ›|›|>|»|next »|next >)$/i.test(text) ||
        /^next( page)?$/i.test(label) || /\bnext\b/.test(cls) && /paginate|page/.test(cls);
      if (looksNext) return el.tagName === 'LI' ? (el.querySelector('a,button') || el) : el;
    }
    return null;
  }

  function signatureOf(tableSelector) {
    const table = document.querySelector(tableSelector);
    return table ? signature(readRows(table)) : '';
  }

  // One step: read the current page, then click Next (if any).
  function readAndAdvance(tableSelector, nextSelector) {
    const table = document.querySelector(tableSelector);
    if (!table) return { ok: false, reason: 'table not found: ' + tableSelector };
    const rows = readRows(table);
    const headers = headersOf(table);
    const sig = signature(rows);
    const next = findNextEl(nextSelector || null);
    let clicked = false;
    let nextState = 'none';
    if (next) {
      if (isDisabled(next)) nextState = 'disabled';
      else {
        next.click();
        clicked = true;
        nextState = 'clicked';
      }
    }
    return { ok: true, headers, rows, sig, clicked, nextState };
  }

  window.__uscraper = { detectTables, readAndAdvance, signatureOf, findNextEl, readRows, cssPath };
})();
