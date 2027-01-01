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
  // Also capture rows whenever DataTables redraws a tbody (pagination / filtering)
  let snapTimer = null;
  const scheduleSnapshot = () => {
    clearTimeout(snapTimer);
    snapTimer = setTimeout(sendSnapshot, 300);
  };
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
  document.addEventListener('click', () => setTimeout(() => { observeTables(); sendSnapshot(); }, 700), true);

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

  // Detect whether the captured list endpoint pages via start/length or page=N
  const detectPaging = (request) => {
    const raw = String(request.url || '') + ' ' + String(request.body || '');
    const hasStart = /(?:^|[?&"'])start(?:['"]?\s*[:=])/i.test(raw);
    const hasPage = /(?:^|[?&"'])page(?:[_-]?(?:no|num|number))?(?:['"]?\s*[:=])/i.test(raw);
    const pageMatch = raw.match(/[?&"']page(?:[_-]?(?:no|num|number))?['"]?\s*[:=]\s*(\d+)/i);
    return {
      style: hasPage && !hasStart ? 'page' : 'start',
      pageOneBased: pageMatch ? Number(pageMatch[1]) > 0 : true,
      initialPage: pageMatch ? Number(pageMatch[1]) : null
    };
  };

  // Replay a captured request with new paging params while preserving all
  // existing filter parameters (district, tehsil, search, columns, etc.).
  const buildPagedRequest = (request, state) => {
    const u = new URL(request.url, location.origin);
    const q = u.searchParams;
    let body = String(request.body || '');
    let json = null;
    if (body.trim().startsWith('{')) {
      try { json = JSON.parse(body); } catch (_) { json = null; }
    }
    const b = json ? null : new URLSearchParams(body);
    const setParam = (name, value, onlyIfPresent) => {
      const inQ = q.has(name);
      const inB = !!(b && b.has(name));
      const inJ = !!(json && Object.prototype.hasOwnProperty.call(json, name));
      if (!inQ && !inB && !inJ) {
        if (onlyIfPresent) return;
        q.set(name, String(value));
        return;
      }
      if (inQ) q.set(name, String(value));
      if (inB) b.set(name, String(value));
      if (inJ) json[name] = typeof json[name] === 'number' ? Number(value) : String(value);
    };

    if (state.style === 'page') {
      q.delete('start'); if (b) b.delete('start'); if (json) delete json.start;
      setParam('page', state.page);
      setParam('per_page', String(state.pageSize), true);
      setParam('length', String(state.pageSize), true);
      setParam('limit', String(state.pageSize), true);
    } else {
      q.delete('page'); if (b) b.delete('page'); if (json) delete json.page;
      setParam('start', state.start);
      setParam('length', state.pageSize);
      if (q.has('draw') || (b && b.has('draw')) || (json && 'draw' in json)) {
        setParam('draw', Math.floor(Date.now() / 100));
      }
    }
    if (json) body = JSON.stringify(json);
    else if (b) body = b.toString();
    u.search = q.toString();
    return { url: u.toString(), body };
  };

  let collectAbort = false;

  // Fallback: drive the page's own "Next" control so the site generates the
  // correct filtered requests itself, regardless of its AJAX parameter names.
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

  const snapshotNow = () => new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage({ type: 'DOM_SNAPSHOT', payload: scrapeDom() }, () => { void chrome.runtime.lastError; resolve(); });
    } catch (_) { resolve(); }
  });

  const collectViaUi = async (delayMs, report) => {
    const pageSizeLabel = setLargestPageLength();
    await sleep(500);
    let clicks = 0;
    let stagnant = 0;
    let last = rowFingerprint();
    const maxClicks = 1500;
    while (clicks < maxClicks && !collectAbort) {
      const btn = nextPageButton();
      if (!btn) break;
      btn.click();
      let changed = false;
      for (let i = 0; i < 25; i++) {
        await sleep(80);
        const now = rowFingerprint();
        if (now !== last) { changed = true; last = now; break; }
      }
      if (!changed) {
        stagnant += 1;
        if (stagnant >= 2) break;
      } else {
        stagnant = 0;
      }
      await snapshotNow();
      clicks += 1;
      if (report) report({ uiClicks: clicks });
      await sleep(Math.max(120, Number(delayMs) || 500));
    }
    return { pageSizeLabel, clicks, stagnant };
  };

  const collectAllPages = async (request, delayMs, sendProgress) => {
    collectAbort = false;
    const detected = detectPaging(request);
    const state = {
      style: detected.style,
      start: 0,
      page: detected.initialPage !== null ? detected.initialPage : (detected.pageOneBased ? 1 : 0),
      pageOneBased: detected.pageOneBased,
      pageSize: 500
    };
    const seen = new Set();
    const trace = [];
    let pages = 0;
    let total = null;
    let emptyStreak = 0;
    let switchedToPage = false;
    let reason = '';
    const maxPages = 2000;

    while (pages < maxPages && !collectAbort) {
      const req = buildPagedRequest(request, state);
      const res = await fetch(req.url, {
        method: request.method || 'GET',
        credentials: 'include',
        headers: request.method === 'POST'
          ? { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' }
          : undefined,
        body: request.method === 'POST' ? req.body : undefined
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} on ${req.url}`);
      const parsed = S.extractRows(await res.text());
      const rows = parsed ? parsed.rows : [];
      const fresh = rows.filter((r) => !seen.has(String(r.key)));
      fresh.forEach((r) => seen.add(String(r.key)));

      if (fresh.length) {
        emptyStreak = 0;
        await new Promise((resolve) => chrome.runtime.sendMessage(
          { type: 'ADD_ROWS', payload: { rows: fresh, source: 'pagination', url: req.url } },
          () => { void chrome.runtime.lastError; resolve(); }
        ));
      } else {
        emptyStreak += 1;
      }
      const reportedTotal = parsed && (parsed.recordsFiltered ?? parsed.recordsTotal);
      if (reportedTotal !== null && reportedTotal !== undefined) total = Number(reportedTotal);
      if (trace.length < 60) {
        trace.push({
          p: pages + 1, style: state.style,
          start: state.style === 'start' ? state.start : state.page,
          size: state.pageSize, rows: rows.length, new: fresh.length,
          total, first: rows[0] ? rows[0].key : ''
        });
      }
      if (rows.length && rows.length < state.pageSize) state.pageSize = rows.length;
      pages += 1;
      if (sendProgress) sendProgress({ pages, rows: seen.size, total });

      if (total !== null && seen.size >= total) { reason = 'reached reported total'; break; }
      if (emptyStreak >= 2) { reason = 'server returned duplicate/empty pages'; break; }
      if (pages >= maxPages) { reason = 'page limit reached'; break; }

      // Some servers ignore `start` but honour `page=N` — try that once
      if (emptyStreak === 1 && state.style === 'start' && !switchedToPage) {
        switchedToPage = true;
        state.style = 'page';
        state.page = detected.pageOneBased ? 2 : 1;
      } else if (state.style === 'page') {
        state.page += 1;
      } else {
        state.start += rows.length || state.pageSize;
      }
      await new Promise((r) => setTimeout(r, Math.max(200, Number(delayMs) || 500)));
    }

    const incomplete = total !== null ? seen.size < total : emptyStreak >= 2;
    let ui = null;
    if (incomplete && !collectAbort) {
      ui = await collectViaUi(delayMs, (p) => {
        if (sendProgress) sendProgress({ pages, rows: seen.size, total, uiClicks: p.uiClicks });
      });
      reason = (reason ? reason + '; ' : '') + `UI fallback: ${ui.clicks} next click(s)`;
    }
    return { pages, rows: seen.size, total, style: detected.style, incomplete, reason, trace, ui };
  };

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || !msg.type) return false;
    (async () => {
      try {
        if (msg.type === 'DOM_SNAPSHOT_REQUEST') {
          sendResponse({ ok: true, snapshots: scrapeDom() });
        } else if (msg.type === 'STOP_COLLECT') {
          collectAbort = true;
          sendResponse({ ok: true });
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
