/* PEPRIS Exporter — popup controller */
(() => {
  'use strict';
  const S = self.PeprisShared;
  const $ = (id) => document.getElementById(id);
  let state = { schools: [], requests: [], config: { ...S.DEFAULT_CONFIG } };
  let selectedListRequest = null;
  let listPinned = false;
  let stopped = false;
  let lastDiagnostics = null;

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
  const showProgress = (done, total, label, extra) => {
    $('progress').hidden = false;
    $('bar-fill').style.width = (total ? Math.round((done / total) * 100) : 0) + '%';
    $('progress-text').textContent = `${label}: ${done} / ${total}${extra ? ' · ' + extra : ''}`;
  };

  const render = () => {
    $('count').textContent = `${state.schools.length} school${state.schools.length === 1 ? '' : 's'}`;
    $('req-count').textContent = String(state.requests.length);
    $('cfg-delay').value = state.config.delayMs || 500;

    const box = $('requests');
    box.innerHTML = '';
    if (!state.requests.length) {
      box.innerHTML = '<div class="line">No requests captured yet. Load the Parents Corner table.</div>';
    }
    for (const r of state.requests.slice(0, 60)) {
      const row = document.createElement('div');
      row.className = 'req';
      const tags = [r.method, `HTTP ${r.status || '?'}`, r.hasJson ? 'JSON' : '', r.contentType || '']
        .filter(Boolean).join(' · ');
      row.innerHTML = `<div><span class="m">${r.method || 'GET'}</span>${r.url.replace(/^https:\/\//, '').slice(0, 110)}</div><small>${tags}</small>`;
      const tools = document.createElement('div');
      tools.className = 'tools';
      const bList = document.createElement('button');
      bList.textContent = 'Use as list';
      bList.onclick = () => { selectedListRequest = r; listPinned = true; status('List endpoint pinned'); log('List endpoint: ' + r.url); };
      tools.appendChild(bList);
      row.appendChild(tools);
      box.appendChild(row);
    }
  };

  const reloadState = async () => {
    state = await send({ type: 'GET_STATE' });
    if (!listPinned) {
      // Always use the most recent filtered list request (requests are newest-first)
      selectedListRequest = state.requests.find((r) => r.hasJson && /(start|length|draw|page|district|filter|search)/i.test(r.url + ' ' + r.body))
        || state.requests.find((r) => r.hasJson) || null;
    }
    render();
  };

  const setBusy = (busy) => {
    for (const id of ['btn-refresh', 'btn-collect', 'btn-tooltips', 'btn-excel']) $(id).disabled = busy;
    $('btn-stop').hidden = !busy;
    stopped = false;
  };

  $('btn-save').onclick = async () => {
    await send({ type: 'SAVE_CONFIG', payload: { delayMs: Math.max(200, Number($('cfg-delay').value) || 500) } });
    status('Settings saved');
    await reloadState();
  };

  $('btn-refresh').onclick = async () => {
    try {
      status('Reading the visible table…');
      const res = await send({ type: 'DOM_SNAPSHOT_REQUEST' });
      status(`Visible table read (${(res.snapshots || []).length} table(s)).`);
      await reloadState();
    } catch (e) { status('Error: ' + e.message); }
  };

  $('btn-clear').onclick = async () => {
    if (!confirm('Clear all captured schools and detected requests?')) return;
    await send({ type: 'CLEAR_DATA' });
    selectedListRequest = null;
    listPinned = false;
    $('log').innerHTML = '';
    await reloadState();
    status('Data cleared');
  };

  $('btn-stop').onclick = () => {
    stopped = true;
    send({ type: 'STOP_COLLECT' }).catch(() => {});
    status('Stopping…');
  };

  $('btn-diag').onclick = async () => {
    const text = JSON.stringify(lastDiagnostics || { note: 'No collection run yet', schools: state.schools.length, requests: state.requests.slice(0, 10) }, null, 2);
    try {
      await navigator.clipboard.writeText(text);
      status('Diagnostics copied to clipboard');
    } catch (_) {
      log('Diagnostics: ' + text.slice(0, 2000));
      status('Clipboard unavailable — see Activity log');
    }
  };

  $('btn-collect').onclick = async () => {
    const req = selectedListRequest || state.requests.find((r) => r.hasJson);
    if (!req) {
      status('No list request detected yet. Open Parents Corner so the school table loads, then try again.');
      return;
    }
    setBusy(true);
    try {
      status(`Collecting all pages from ${req.url.slice(0, 90)}…`);
      const res = await send({ type: 'COLLECT_ALL', request: { url: req.url, method: req.method, body: req.body } });
      const r = res.result || {};
      lastDiagnostics = { request: req, result: r, capturedTotal: null };
      await reloadState();
      lastDiagnostics.capturedTotal = state.schools.length;
      const short = r.incomplete ? ` — partial (${r.reason || 'stopped early'})` : '';
      status(`Captured ${state.schools.length} rows (${r.rows} new in ${r.pages} API pages, ${r.style} paging)${short}.`);
      log(`Collect: ${r.rows} new / ${r.pages} pages / total=${r.total} / ${r.style} / ${r.reason || 'done'}`);
      if (r.ui) log(`UI fallback: show entries=${r.ui.pageSizeLabel || 'unchanged'}, next clicks=${r.ui.clicks}`);
      for (const t of (r.trace || []).slice(-12)) {
        log(`  p${t.p} ${t.style}=${t.start} len=${t.size} rows=${t.rows} new=${t.new} total=${t.total} first=${t.first}`);
      }
    } catch (e) {
      status('Collection failed: ' + e.message);
      log('Collection error: ' + e.message);
    } finally { setBusy(false); $('progress').hidden = true; }
  };

  $('btn-tooltips').onclick = async () => {
    setBusy(true);
    try {
      let start = 0, totalRows = 0, found = 0, batches = 0;
      while (!stopped && batches < 100) {
        const res = await send({ type: 'PROBE_TOOLTIPS', start, count: 50 });
        const r = res.result || {};
        totalRows = r.totalRows || totalRows;
        const merged = await send({ type: 'TOOLTIP_RESULTS', payload: { results: r.results || [] } });
        found += merged.updated || 0;
        batches += 1;
        showProgress(Math.min(r.nextStart || start, totalRows), totalRows, 'Tooltips');
        status(`Reading hover tooltips: ${Math.min(r.nextStart || start, totalRows)} / ${totalRows} rows (${found} found)…`);
        if (!r.nextStart || r.nextStart <= start || r.nextStart >= totalRows) break;
        start = r.nextStart;
        await sleep(Math.max(200, Number(state.config.delayMs) || 500));
      }
      log(`Tooltips: ${found} captured across ${totalRows} row(s)`);
      status(`Done — ${found} tooltip(s) captured (validity / expiry).`);
      await reloadState();
    } catch (e) {
      status('Tooltip read failed: ' + e.message);
      log('Tooltip error: ' + e.message);
    } finally {
      setBusy(false);
      $('progress').hidden = true;
    }
  };

  const COLUMNS = [
    ['School name', 'school'], ['Level', 'level'], ['Gender', 'gender'],
    ['Registration No', 'registration'], ['eLicense Valid Till', 'validTill'],
    ['Validity / Expiry (tooltip)', 'validity'], ['Tooltip text', 'tooltip'],
    ['Status', 'status'], ['District', 'district'], ['Tehsil', 'tehsil'],
    ['Address', 'address'], ['Source', 'source']
  ];

  $('btn-excel').onclick = async () => {
    if (!state.schools.length) { status('No schools captured yet.'); return; }
    const aoa = [COLUMNS.map(([h]) => h)];
    for (const s of state.schools) aoa.push(COLUMNS.map(([, k]) => s[k] || ''));
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = COLUMNS.map(([h]) => ({ wch: Math.min(60, Math.max(13, h.length + 4)) }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Private Schools');
    const b64 = XLSX.write(wb, { bookType: 'xlsx', type: 'base64' });
    const filename = `PEPRIS_Parents_Corner_${new Date().toISOString().slice(0, 10)}.xlsx`;
    try {
      await send({ type: 'DOWNLOAD_FILE', filename, mime: 'data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,' + b64 });
      status(`Exported ${state.schools.length} schools → ${filename}`);
      log('Excel saved: ' + filename);
    } catch (e) { status('Excel export failed: ' + e.message); }
  };

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === 'PROGRESS') {
      const p = msg.payload || {};
      showProgress(p.rows || 0, p.total || 0, p.uiClicks ? 'Next clicks' : 'Pages',
        p.uiClicks ? `${p.uiClicks}` : `${p.pages || 0}`);
    }
  });

  reloadState().then(() => {
    status(state.schools.length
      ? 'Ready — captured schools are saved locally.'
      : 'Open Parents Corner and wait for the table to load, then Refresh data.');
  }).catch((e) => { status('Error: ' + e.message); });
})();
