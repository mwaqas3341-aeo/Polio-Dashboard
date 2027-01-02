/* PEPRIS Exporter — isolated-world content script.
 * Relays observed network events to the service worker, captures visible rows
 * on every table redraw, probes hover tooltips, and can advance the table's
 * own Next button as a fallback (driven by the offscreen collector).
 */
(() => {
  'use strict';
  const S = self.PeprisShared;
  let badge = null;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const updateBadge = (count) => {
    if (!badge) {
      badge = document.createElement('div');
      badge.id = 'pepris-ext-badge';
      badge.title = 'PEPRIS Exporter — open the extension icon to export';
      badge.style.cssText = 'position:fixed;bottom:12px;right:12px;z-index:2147483646;' +
        'background:#0b5cab;color:#fff;padding:7px 12px;border-radius:20px;' +
        'font:600 12px/1.2 system-ui,sans-serif;box-shadow:0 2px 8px rgba(0,0,0,.25);' +
        'pointer-events:none;opacity:.9;';
      (document.body || document.documentElement).appendChild(badge);
    }
    badge.textContent = `PEPRIS Exporter · ${count} row${count === 1 ? '' : 's'} captured`;
  };

  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data || event.data.__peprisExt !== true) return;
    if (event.data.kind === 'network') {
      chrome.runtime.sendMessage({ type: 'NETWORK_EVENT', payload: event.data.payload }, (res) => {
        if (res && typeof res.total === 'number') updateBadge(res.total);
        void chrome.runtime.lastError;
      });
    }
  });

  const attrsOf = (el) => ({
    title: el.getAttribute('title') || '',
    originalTitle: el.getAttribute('data-original-title') || '',
    content: el.getAttribute('data-content') || '',
    ariaLabel: el.getAttribute('aria-label') || '',
    toggle: el.getAttribute('data-toggle') || '',
    className: typeof el.className === 'string' ? el.className : ''
  });

  const rowKeyOf = (tr) => {
    // Composite of School name, Registration No, District, Tehsil, Address
    // (skip column 0 = row number) so duplicate/blank registration numbers never collide
    const cells = Array.from(tr.querySelectorAll('td')).slice(1);
    return cells.map((c) => (c.innerText || '').toLowerCase().replace(/\s+/g, ' ').trim())
      .filter(Boolean).join('|').slice(0, 300) || (tr.innerText || '').trim().slice(0, 200);
  };

  const scrapeDom = () => {
    const snapshots = [];
    for (const table of Array.from(document.querySelectorAll('table'))) {
      const headers = Array.from(table.querySelectorAll('thead th')).map((th) => th.innerText.trim());
      const rows = Array.from(table.querySelectorAll('tbody tr'));
      if (!rows.length) continue;
      const data = rows.map((tr) => {
        const cells = Array.from(tr.querySelectorAll('td'));
        return {
          key: rowKeyOf(tr),
          cells: cells.map((c) => ({
            text: c.innerText.trim(),
            attrs: attrsOf(c),
            buttons: Array.from(c.querySelectorAll('button, a, span, i')).map((el) => ({
              text: el.innerText.trim(),
              href: el.getAttribute('href') || '',
              attrs: attrsOf(el)
            }))
          })),
          rowAttrs: attrsOf(tr)
        };
      });
      snapshots.push({ headers, rows: data, url: location.href });
    }
    return snapshots;
  };

  const sendSnapshot = () => new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage({ type: 'DOM_SNAPSHOT', payload: scrapeDom() }, (res) => {
        if (res && typeof res.total === 'number') updateBadge(res.total);
        void chrome.runtime.lastError;
        resolve();
      });
    } catch (_) { resolve(); }
  });

  let snapTimer = null;
  let snapSuppressed = false;
  const scheduleSnapshot = () => {
    if (snapSuppressed) return;
    clearTimeout(snapTimer);
    snapTimer = setTimeout(() => { sendSnapshot(); }, 250);
  };
  // While the background collector is fetching, visible-table redraws only add
  // work — suppress them (badge count comes from the background ADD_ROWS reply).
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || !msg.type) return false;
    if (msg.type === 'SNAPSHOT_SUPPRESS') {
      snapSuppressed = !!msg.payload.value;
      sendResponse({ ok: true, suppressed: snapSuppressed });
      return false;
    }
    return false;
  });
  const observeTables = () => {
    for (const table of document.querySelectorAll('table')) {
      const body = table.querySelector('tbody');
      if (body && !body.__peprisObserved) {
        body.__peprisObserved = true;
        new MutationObserver(scheduleSnapshot).observe(body, { childList: true, subtree: true, characterData: true });
      }
    }
  };
  setTimeout(() => { observeTables(); sendSnapshot(); }, 1200);
  document.addEventListener('click', () => setTimeout(() => { observeTables(); sendSnapshot(); }, 600), true);
  document.addEventListener('change', () => setTimeout(() => { observeTables(); sendSnapshot(); }, 600), true);

  // --- Tooltip probing -----------------------------------------------------
  const probeTooltips = async (start, count) => {
    const tables = Array.from(document.querySelectorAll('table'));
    const allRows = [];
    for (const t of tables) allRows.push(...Array.from(t.querySelectorAll('tbody tr')));
    const slice = allRows.slice(start, start + count);
    const results = [];
    const jq = window.jQuery;

    for (const tr of slice) {
      const rowKey = rowKeyOf(tr);
      const candidates = Array.from(tr.querySelectorAll('[title], [data-original-title], [data-content], [data-toggle="tooltip"], button, a'))
        .filter((el) => el.getAttribute('title') || el.getAttribute('data-original-title') ||
          el.getAttribute('data-content') || (el.getAttribute('data-toggle') || '').includes('tooltip'));
      const targets = candidates.length ? candidates : Array.from(tr.querySelectorAll('td button, td a'));
      let found = '';
      for (const el of targets) {
        let text = el.getAttribute('data-original-title') || el.getAttribute('title') || el.getAttribute('data-content') || '';
        if (!text && jq && typeof jq(el).tooltip === 'function') {
          try {
            jq(el).tooltip('show');
            await sleep(25);
            text = (document.querySelector('.tooltip-inner') || {}).innerText || '';
            jq(el).tooltip('hide');
          } catch (_) { /* ignore */ }
        }
        if (!text) {
          try {
            el.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
            el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
            await sleep(15);
            text = (document.querySelector('.tooltip-inner') || {}).innerText || '';
            el.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }));
          } catch (_) { /* ignore */ }
        }
        if (text && text.trim()) { found = text.trim(); break; }
      }
      if (found) results.push({ key: rowKey, index: start + results.length, text: found });
    }
    return { results, totalRows: allRows.length, nextStart: start + slice.length };
  };

  // --- UI Next fallback ----------------------------------------------------
  const setLargestPageLength = () => {
    for (const select of Array.from(document.querySelectorAll('select'))) {
      const opts = Array.from(select.options || []);
      if (!opts.some((o) => /^(10|25|50)\b/.test((o.value || '') + ' ' + o.text))) continue;
      const scored = opts.map((o) => ({
        o, n: /all/i.test(o.text) ? 1e9 : (parseInt(o.value, 10) || parseInt(o.text, 10) || 0)
      })).sort((a, b) => b.n - a.n);
      if (scored.length && scored[0].n > 10) {
        select.value = scored[0].o.value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        return scored[0].o.text.trim();
      }
    }
    return '';
  };

  const nextPageButton = () => {
    const sels = [
      'a.paginate_button.next:not(.disabled)', '#table_next:not(.disabled)',
      '.paginate_button.next:not(.disabled)', 'li.next:not(.disabled) > a',
      'button[aria-label="Next"]', 'a[rel="next"]', '.next-page', '.pagination .next'
    ];
    for (const sel of sels) {
      const el = document.querySelector(sel);
      if (el && !el.disabled && !/disabled/.test(el.className) && el.getAttribute('aria-disabled') !== 'true') return el;
    }
    return Array.from(document.querySelectorAll('a, button')).find(
      (el) => /^(next|next\s*»|»\s*next|›)\s*$/i.test((el.innerText || '').trim()) && !el.disabled && !/disabled/.test(el.className)
    );
  };

  const rowFingerprint = () => Array.from(document.querySelectorAll('table tbody tr')).map((tr) => rowKeyOf(tr)).join('|');
  let uiInitialized = false;

  const uiNext = async () => {
    if (!uiInitialized) {
      uiInitialized = true;
      const label = setLargestPageLength();
      await sleep(500);
      if (label) return { ok: true, label, changed: false };
    }
    const btn = nextPageButton();
    if (!btn) return { ok: false, reason: 'No Next button' };
    const before = rowFingerprint();
    btn.click();
    let changed = false;
    for (let i = 0; i < 25; i++) {
      await sleep(80);
      if (rowFingerprint() !== before) { changed = true; break; }
    }
    await sendSnapshot();
    return { ok: changed, changed };
  };

  const getFilters = () => {
    const out = { district: '', tehsil: '', school_name: '', status: [] };
    const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    for (const el of document.querySelectorAll('select, input[type="text"], input[type="hidden"]')) {
      const id = norm(el.id);
      const name = norm(el.name);
      const val = el.value || '';
      if (!val) continue;
      if (id.includes('district') || name.includes('district')) out.district = val;
      else if (id.includes('tehsil') || name.includes('tehsil')) out.tehsil = val;
      else if ((id.includes('school') || name.includes('school')) && (id.includes('name') || name.includes('school'))) out.school_name = val;
    }
    const statusSet = new Set();
    for (const el of document.querySelectorAll('input[type="checkbox"]')) {
      if (!el.checked) continue;
      const v = el.value || '';
      const text = (el.closest('label') || el.parentElement || {}).innerText || '';
      if (/elicense|verification|approval|dra|pending|expired|registered|provisional/i.test(v + ' ' + text)) statusSet.add(v);
    }
    for (const el of document.querySelectorAll('[data-status].active, [data-status][aria-pressed="true"], [data-status].selected')) {
      if (el.getAttribute('data-status')) statusSet.add(el.getAttribute('data-status'));
    }
    out.status = Array.from(statusSet);
    return out;
  };

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || !msg.type) return false;
    (async () => {
      try {
        if (msg.type === 'DOM_SNAPSHOT_REQUEST') {
          sendResponse({ ok: true, snapshots: scrapeDom() });
        } else if (msg.type === 'GET_FILTERS') {
          sendResponse({ ok: true, filters: getFilters() });
        } else if (msg.type === 'PROBE_TOOLTIPS') {
          const result = await probeTooltips(Number(msg.start) || 0, Number(msg.count) || 50);
          sendResponse({ ok: true, result });
        } else if (msg.type === 'UI_NEXT') {
          sendResponse({ ok: true, result: await uiNext() });
        } else {
          sendResponse({ ok: false, error: 'Unknown message' });
        }
      } catch (err) {
        sendResponse({ ok: false, error: String(err && err.message || err) });
      }
    })();
    return true;
  });
})();
