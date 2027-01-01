/* PEPRIS Exporter — isolated-world content script.
 * Relays observed network events, scrapes visible table rows (including button
 * text and tooltip attributes), replays the DataTables request for all pages,
 * and probes hover tooltips on status / e-license buttons.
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

  // Relay network events from hook.js (MAIN world)
  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data || event.data.__peprisExt !== true) return;
    if (event.data.kind === 'network') {
      chrome.runtime.sendMessage({ type: 'NETWORK_EVENT', payload: event.data.payload }, () => {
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
    const text = (tr.innerText || '').replace(/\s+/g, ' ');
    const num = text.match(/\b\d{8,10}\b/);
    return num ? num[0] : text.slice(0, 100);
  };

  // Scrape the currently rendered table (fallback & to pick up buttons/tooltips)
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

  const sendSnapshot = () => {
    try {
      const payload = scrapeDom();
      if (payload.length) {
        chrome.runtime.sendMessage({ type: 'DOM_SNAPSHOT', payload }, () => { void chrome.runtime.lastError; });
      }
    } catch (_) { /* ignore */ }
  };
  setTimeout(sendSnapshot, 1200);
  document.addEventListener('click', () => setTimeout(sendSnapshot, 700), true);

  // Probe hover tooltips (Bootstrap title/data-original-title/tooltip plugin)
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
      // Fall back to all cells' buttons if no explicit tooltip attribute was found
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

  // Build a replayable DataTables request from a captured network event
  const applyStartLength = (url, body, start, length) => {
    const setParams = (params) => {
      if (params.has('start') || params.has('length') || params.has('draw')) {
        params.set('start', String(start));
        params.set('length', String(length));
        params.set('draw', String(Math.floor(Date.now() / 100)));
      } else {
        params.set('start', String(start));
        params.set('length', String(length));
        params.set('page', String(Math.floor(start / length) + 1));
      }
      return params;
    };
    let outUrl = url;
    let outBody = body;
    try {
      const u = new URL(url, location.origin);
      u.search = setParams(u.searchParams).toString();
      outUrl = u.toString();
    } catch (_) { /* ignore */ }
    if (body && /start=|length=|draw=/.test(body)) {
      const sp = new URLSearchParams(body);
      sp.set('start', String(start));
      sp.set('length', String(length));
      sp.set('draw', String(Math.floor(Date.now() / 100)));
      outBody = sp.toString();
    }
    return { url: outUrl, body: outBody };
  };

  const collectAllPages = async (request, delayMs, sendProgress) => {
    const length = 500;
    let start = 0;
    let pages = 0;
    const maxPages = 400;
    let total = null;
    const seen = new Set();
    while (pages < maxPages) {
      const req = applyStartLength(request.url, request.body, start, length);
      const res = await fetch(req.url, {
        method: request.method || 'GET',
        credentials: 'include',
        headers: request.method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' } : undefined,
        body: request.method === 'POST' ? req.body : undefined
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} on ${req.url}`);
      const text = await res.text();
      const parsed = S.extractRows(text);
      if (!parsed || !parsed.rows.length) break;
      const fresh = parsed.rows.filter((r) => !seen.has(String(r.key)));
      fresh.forEach((r) => seen.add(String(r.key)));
      await new Promise((resolve) => chrome.runtime.sendMessage(
        { type: 'ADD_ROWS', payload: { rows: fresh, source: 'pagination', url: req.url } },
        () => { void chrome.runtime.lastError; resolve(); }
      ));
      if (total === null && (parsed.recordsTotal || parsed.recordsFiltered)) {
        total = parsed.recordsFiltered || parsed.recordsTotal;
      }
      if (sendProgress) sendProgress({ pages: pages + 1, rows: seen.size, total });
      start += parsed.rows.length;
      pages += 1;
      if (parsed.rows.length < length) break;
      if (total && start >= total) break;
      await new Promise((r) => setTimeout(r, Math.max(200, Number(delayMs) || 500)));
    }
    return { pages, rows: seen.size, total };
  };

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || !msg.type) return false;
    (async () => {
      try {
        if (msg.type === 'DOM_SNAPSHOT_REQUEST') {
          sendResponse({ ok: true, snapshots: scrapeDom() });
        } else if (msg.type === 'COLLECT_ALL') {
          const result = await collectAllPages(msg.request, msg.delayMs, (p) => {
            chrome.runtime.sendMessage({ type: 'PROGRESS', payload: p }, () => { void chrome.runtime.lastError; });
          });
          sendResponse({ ok: true, result });
        } else if (msg.type === 'PROBE_TOOLTIPS') {
          const result = await probeTooltips(Number(msg.start) || 0, Number(msg.count) || 50);
          sendResponse({ ok: true, result });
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
