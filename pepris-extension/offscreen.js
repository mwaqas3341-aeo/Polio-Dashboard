/* PEPRIS Exporter — durable offscreen collector.
 * Runs independently of tab visibility / minimization and checkpoints its
 * cursor in chrome.storage.local after every page so a suspended browser can
 * resume without duplicating rows.
 */
(() => {
  'use strict';
  const S = self.PeprisShared;
  let looping = false;

  const send = (msg) => new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(msg, (res) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      if (!res || res.ok === false) return reject(new Error((res && res.error) || 'Extension error'));
      resolve(res);
    });
  });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const detectPaging = (request) => {
    const raw = String(request.url || '') + ' ' + String(request.body || '');
    const hasStart = /(?:^|[?&"'])start(?:['"]?\s*[:=])/i.test(raw);
    const hasPage = /(?:^|[?&"'])page(?:[_-]?(?:no|num|number))?(?:['"]?\s*[:=])/i.test(raw);
    const pageMatch = raw.match(/[?&"']page(?:[_-]?(?:no|num|number))?['"]?\s*[:=]\s*(\d+)/i);
    return {
      style: hasPage && !hasStart ? 'page' : 'start',
      pageOneBased: pageMatch ? Number(pageMatch[1]) > 0 : true
    };
  };

  // Modify only the paging params; preserve district filter, search and tokens.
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

  const fetchWithTimeout = async (req, method, timeoutMs = 25000) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(req.url, {
        method: method || 'GET',
        credentials: 'include',
        headers: method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' } : undefined,
        body: method === 'POST' ? req.body : undefined,
        signal: ctrl.signal
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return await res.text();
    } finally {
      clearTimeout(timer);
    }
  };

  const runUiFallback = async (delayMs, expected) => {
    let clicks = 0;
    let stagnant = 0;
    let lastCaptured = -1;
    while (clicks < 2000) {
      const s = await send({ type: 'JOB_GET' });
      if (!s.job || s.job.status !== 'running') return { done: false, stopped: true, clicks };
      if (expected && ((s.job.fetchedRows || 0) >= expected || (!s.job.keepExistingData && s.capturedTotal >= expected))) {
        return { done: true, stopped: false, clicks };
      }
      let res;
      try { res = await send({ type: 'UI_NEXT' }); } catch (e) { return { done: false, stopped: false, reason: e.message, clicks }; }
      const r = (res && res.result) || {};
      if (!r.ok) return { done: false, stopped: false, reason: r.reason || 'UI unavailable', clicks };
      clicks += 1;
      if (r.changed) {
        stagnant = 0;
        const after = await send({ type: 'JOB_GET' });
        if (after.capturedTotal > lastCaptured) lastCaptured = after.capturedTotal;
      } else if (r.label) {
        // first call only set "Show entries", no click yet
        continue;
      } else {
        stagnant += 1;
        if (stagnant >= 2) return { done: false, stopped: false, reason: 'no further pages', clicks };
      }
      await sleep(Math.max(100, delayMs));
    }
    return { done: false, stopped: false, reason: 'UI click limit', clicks };
  };

  const run = async () => {
    if (looping) return;
    looping = true;
    try {
      let state = await send({ type: 'JOB_GET' });
      let job = state.job;
      if (!job || job.status !== 'running' || !job.request) return;
      const delay = Math.max(100, Number(state.config.delayMs) || 100);
      let perPage = Math.min(100, Math.max(10, Number(job.perPage) || 100));
      const baseRequest = job.request;
      const detected = detectPaging(baseRequest);

      while (true) {
        state = await send({ type: 'JOB_GET' });
        job = state.job;
        if (!job || job.status !== 'running') break;
        const expected = job.expectedTotal;
        if (expected && ((job.fetchedRows || 0) >= expected || (!job.keepExistingData && state.capturedTotal >= expected))) {
          await send({ type: 'JOB_FINISH', payload: { status: 'done', reason: 'reached reported total' } });
          break;
        }
        if (job.pagesDone >= 20000) {
          await send({ type: 'JOB_FINISH', payload: { status: 'done', reason: 'page limit reached' } });
          break;
        }

        const pagedState = {
          style: job.strategy || detected.style,
          start: job.cursorStart,
          page: job.cursorPage,
          pageOneBased: detected.pageOneBased,
          pageSize: perPage
        };
        const req = buildPagedRequest(baseRequest, pagedState);
        let parsed = null;
        let rows = [];
        let err = '';
        try {
          parsed = S.extractRows(await fetchWithTimeout(req, baseRequest.method));
          rows = parsed ? parsed.rows : [];
        } catch (e) { err = String(e && e.message || e); }

        let fresh = 0;
        if (rows.length) {
          const added = await send({ type: 'ADD_ROWS', payload: { rows, source: 'background-pagination' } });
          fresh = added.added || 0;
        }
        const reported = parsed && (parsed.recordsFiltered ?? parsed.recordsTotal);
        const newExpected = (reported !== null && reported !== undefined) ? Number(reported) : expected;
        const consecutiveEmpty = fresh === 0 ? (job.consecutiveEmpty || 0) + 1 : 0;
        let strategy = job.strategy || detected.style;
        let cursorStart = job.cursorStart + (strategy === 'start' ? (rows.length || perPage) : 0);
        let cursorPage = job.cursorPage + (strategy === 'page' ? 1 : 0);
        const failCount = err ? (job.failCount || 0) + 1 : 0;
        let status = 'running';
        let reason = '';
        let useUi = false;

        if (err) {
          reason = 'Fetch error: ' + err;
          if (failCount >= 4) status = 'error';
        } else if (fresh > 0) {
          reason = '';
        } else if (consecutiveEmpty === 1 && strategy === 'start') {
          strategy = 'page';
          cursorPage = detected.pageOneBased ? 2 : 1;
          reason = 'switched to page=N';
        } else if (consecutiveEmpty === 1 && strategy === 'page') {
          strategy = 'start';
          cursorStart = perPage;
          reason = 'switched to start/length';
        } else if (consecutiveEmpty >= 2 && perPage > 10 && strategy === 'start') {
          // Some servers cap offset/limit at high offsets — retry with a smaller page size
          perPage = perPage >= 100 ? 50 : (perPage >= 50 ? 25 : 10);
          cursorStart = job.cursorStart;
          consecutiveEmpty = 0;
          reason = `reduced page size to ${perPage}`;
        } else if (consecutiveEmpty >= 2) {
          useUi = true;
          reason = 'API replay stalled; using table Next';
        }

        if (!useUi && rows.length && rows.length < perPage) perPage = rows.length;

        const traceEntry = {
          p: (job.pagesDone || 0) + 1, style: strategy,
          cursor: strategy === 'start' ? job.cursorStart : job.cursorPage,
          size: perPage, rows: rows.length, new: fresh, total: newExpected,
          first: rows[0] ? rows[0].key : '', err
        };
        await send({
          type: 'JOB_CHECKPOINT',
          payload: {
            strategy, cursorStart, cursorPage, perPage, expectedTotal: newExpected,
            pagesDone: (job.pagesDone || 0) + 1, consecutiveEmpty, failCount, reason,
            trace: [...(job.trace || []).slice(-59), traceEntry], updatedAt: Date.now()
          }
        });

        if (status === 'error') {
          await send({ type: 'JOB_FINISH', payload: { status, reason } });
          break;
        }
        if (useUi) {
          const ui = await runUiFallback(delay, newExpected);
          await send({
            type: 'JOB_FINISH',
            payload: {
              status: ui.done ? 'done' : (ui.stopped ? 'paused' : 'done'),
              reason: `${reason} (${ui.clicks} Next click(s), ${ui.reason || 'finished'})`,
              uiClicks: ui.clicks
            }
          });
          break;
        }
        await send({ type: 'PING' });
        await sleep(Math.max(100, delay));
      }
    } catch (e) {
      try { await send({ type: 'JOB_FINISH', payload: { status: 'error', reason: String(e && e.message || e) } }); } catch (_) { /* ignore */ }
    } finally {
      looping = false;
    }
  };

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg && msg.type === 'WAKE_UP') {
      sendResponse({ ok: true });
      run();
      return false;
    }
    return false;
  });

  // Auto-start on creation if a job is already marked running
  setTimeout(run, 150);
})();
