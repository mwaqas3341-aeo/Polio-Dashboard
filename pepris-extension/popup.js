/* PEPRIS Exporter — popup controller (thin UI; all work happens in background/offscreen) */
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  let state = { rowCount: 0, requests: [], listRequest: null, config: { delayMs: 100, concurrency: 4 }, job: {} };
  let stopped = false;

  const send = (msg) => new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(msg, (res) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      if (!res || res.ok === false) return reject(new Error((res && res.error) || 'Extension error'));
      resolve(res);
    });
  });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const status = (text) => { $('status').textContent = text; };
  const log = (text) => {
    const div = document.createElement('div');
    div.className = 'line';
    div.textContent = `[${new Date().toLocaleTimeString()}] ${text}`;
    $('log').appendChild(div);
    $('log').scrollTop = $('log').scrollHeight;
  };

  const fmt = (n) => Number(n || 0).toLocaleString();

  const renderJob = () => {
    const j = state.job || {};
    const captured = j.fetchedRows !== undefined && j.fetchedRows > 0 ? j.fetchedRows : state.rowCount;
    const expected = j.expectedTotal || 0;
    const running = j.status === 'running';
    const done = j.status === 'done' || j.status === 'paused' || j.status === 'error';
    $('btn-collect').textContent = (j.status === 'paused' || j.status === 'error')
      ? 'Resume fetching' : 'Fetch all (current filter)';
    $('btn-collect').disabled = running;
    $('btn-pause').hidden = !running;
    $('btn-tooltips').disabled = running;
    $('progress').hidden = !(running || done);
    if (running || done) {
      $('bar-fill').style.width = (expected ? Math.min(100, Math.round((captured / expected) * 100)) : 0) + '%';
      const pct = expected ? ` (${Math.min(100, Math.round((captured / expected) * 100))}%)` : '';
      $('progress-text').textContent =
        `${j.status.toUpperCase()} · ${fmt(captured)}${expected ? ' / ' + fmt(expected) : ''} rows${pct} · ${fmt(j.pagesDone)} pages` +
        `${j.filterLabel ? ' · ' + j.filterLabel : ''}${j.reason ? ' · ' + j.reason : ''}`;
    }
  };

  const render = () => {
    $('count').textContent = `${fmt(state.rowCount)} school${state.rowCount === 1 ? '' : 's'}`;
    $('req-count').textContent = String(state.requests.length);
    $('cfg-delay').value = state.config.delayMs || 100;
    if ($('cfg-concurrency')) $('cfg-concurrency').value = state.config.concurrency || 4;
    $('cfg-keep').checked = !!state.config.keepExistingData;
    const box = $('requests');
    box.innerHTML = '';
    if (!state.requests.length) box.innerHTML = '<div class="line">No requests captured yet. Load the Parents Corner table.</div>';
    for (const r of state.requests.slice(0, 40)) {
      const row = document.createElement('div');
      row.className = 'req';
      const tags = [r.method, `HTTP ${r.status || '?'}`, r.hasJson ? 'JSON' : ''].filter(Boolean).join(' · ');
      row.innerHTML = `<div><span class="m">${r.method || 'GET'}</span>${r.url.replace(/^https:\/\//, '').slice(0, 100)}</div><small>${tags}</small>`;
      box.appendChild(row);
    }
    renderJob();
  };

  const reloadState = async () => {
    state = await send({ type: 'GET_STATE' });
    render();
  };

  $('btn-save').onclick = async () => {
    await send({ type: 'SAVE_CONFIG', payload: {
      delayMs: Math.max(100, Number($('cfg-delay').value) || 100),
      concurrency: Math.max(1, Math.min(8, Number($('cfg-concurrency') && $('cfg-concurrency').value) || 4)),
      keepExistingData: !!$('cfg-keep').checked
    } });
    status('Settings saved');
    await reloadState();
  };

  $('btn-refresh').onclick = async () => {
    try {
      status('Reading the visible table…');
      await send({ type: 'DOM_SNAPSHOT_REQUEST' });
      status('Visible table captured.');
      await reloadState();
    } catch (e) { status('Error: ' + e.message); }
  };

  $('btn-clear').onclick = async () => {
    if (!confirm('Clear all captured schools, job progress and detected requests?')) return;
    await send({ type: 'CLEAR_DATA' });
    $('log').innerHTML = '';
    await reloadState();
    status('Data cleared');
  };

  $('btn-collect').onclick = async () => {
    try {
      const resuming = state.job && (state.job.status === 'paused' || state.job.status === 'error');
      if (resuming) {
        await send({ type: 'RESUME_JOB' });
        status('Fetching resumed in the background — safe to switch or minimize tabs.');
      } else {
        await send({ type: 'START_JOB' });
        status('Fetching all pages for the selected filter in the background…');
      }
      await reloadState();
    } catch (e) { status('Could not start: ' + e.message); }
  };

  $('btn-pause').onclick = async () => {
    await send({ type: 'PAUSE_JOB' });
    status('Paused — progress saved, resume anytime.');
    await reloadState();
  };

  $('btn-diag').onclick = async () => {
    const text = JSON.stringify({ job: state.job, rowCount: state.rowCount, requests: state.requests.slice(0, 10) }, null, 2);
    try {
      await navigator.clipboard.writeText(text);
      status('Diagnostics copied to clipboard');
    } catch (_) {
      log('Diagnostics: ' + text.slice(0, 2000));
      status('Clipboard unavailable — see Activity log');
    }
  };

  $('btn-tooltips').onclick = async () => {
    stopped = false;
    const btn = $('btn-tooltips');
    btn.disabled = true;
    try {
      let start = 0, totalRows = 0, found = 0, batches = 0;
      while (!stopped && batches < 100) {
        const res = await send({ type: 'PROBE_TOOLTIPS', start, count: 50 });
        const r = res.result || {};
        totalRows = r.totalRows || totalRows;
        const merged = await send({ type: 'TOOLTIP_RESULTS', payload: { results: r.results || [] } });
        found += merged.updated || 0;
        batches += 1;
        status(`Reading hover tooltips: ${Math.min(r.nextStart || start, totalRows)} / ${totalRows} rows (${found} found)…`);
        if (!r.nextStart || r.nextStart <= start || r.nextStart >= totalRows) break;
        start = r.nextStart;
        await sleep(150);
      }
      log(`Tooltips: ${found} captured across ${totalRows} row(s)`);
      status(`Done — ${found} tooltip(s) captured.`);
      await reloadState();
    } catch (e) {
      status('Tooltip read failed: ' + e.message);
      log('Tooltip error: ' + e.message);
    } finally {
      btn.disabled = false;
      renderJob();
    }
  };

  $('btn-excel').onclick = async () => {
    if (!state.rowCount) { status('No schools captured yet.'); return; }
    try {
      status('Building Excel file…');
      const res = await send({ type: 'EXPORT_EXCEL' });
      status(`Exported ${fmt(res.rows)} schools → ${res.filename}`);
      log(`Excel saved: ${res.filename} (${res.rows} rows)`);
    } catch (e) { status('Excel export failed: ' + e.message); }
  };

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (changes.peprisExporterJob || changes.peprisExporterMeta)) reloadState();
  });

  reloadState().then(() => {
    status(state.job && state.job.status === 'running'
      ? 'Fetching is running in the background.'
      : 'Open Parents Corner, choose your filter, then click "Fetch all (current filter)".');
  }).catch((e) => { status('Error: ' + e.message); });
})();
