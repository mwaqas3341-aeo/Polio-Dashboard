/* PEPRIS Exporter — popup controller */
(() => {
  'use strict';
  const S = self.PeprisShared;
  const $ = (id) => document.getElementById(id);
  let state = { schools: [], requests: [], listRequest: null, config: { ...S.DEFAULT_CONFIG }, job: {} };
  let selectedListRequest = null;
  let listPinned = false;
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

  const renderJob = () => {
    const j = state.job || {};
    const captured = state.schools.length;
    const expected = j.expectedTotal || 0;
    const running = j.status === 'running';
    $('btn-collect').textContent = (j.status === 'paused' || j.status === 'error') ? 'Resume collection' : 'Start collection';
    $('btn-collect').disabled = running;
    $('btn-pause').hidden = !running;
    $('btn-tooltips').disabled = running;
    if (running || j.status === 'paused' || j.status === 'done' || j.status === 'error') {
      $('progress').hidden = false;
      $('bar-fill').style.width = (expected ? Math.round((captured / expected) * 100) : 0) + '%';
      $('progress-text').textContent = `${j.status.toUpperCase()} · ${j.fetchedRows || captured}${expected ? ' / ' + expected : ''} rows · ${j.pagesDone || 0} pages · ${j.strategy || ''}${j.reason ? ' · ' + j.reason : ''}`;
    } else {
      $('progress').hidden = true;
    }
  };

  const render = () => {
    $('count').textContent = `${state.schools.length} school${state.schools.length === 1 ? '' : 's'}`;
    $('req-count').textContent = String(state.requests.length);
    $('cfg-delay').value = state.config.delayMs || 400;
    $('cfg-keep').checked = !!state.config.keepExistingData;
    const box = $('requests');
    box.innerHTML = '';
    if (!state.requests.length) {
      box.innerHTML = '<div class="line">No requests captured yet. Load the Parents Corner table.</div>';
    }
    for (const r of state.requests.slice(0, 60)) {
      const row = document.createElement('div');
      row.className = 'req';
      const tags = [r.method, `HTTP ${r.status || '?'}`, r.hasJson ? 'JSON' : '', r.contentType || ''].filter(Boolean).join(' · ');
      row.innerHTML = `<div><span class="m">${r.method || 'GET'}</span>${r.url.replace(/^https:\/\//, '').slice(0, 110)}</div><small>${tags}</small>`;
      const tools = document.createElement('div');
      tools.className = 'tools';
      const bList = document.createElement('button');
      bList.textContent = selectedListRequest && selectedListRequest.url === r.url ? 'List (selected)' : 'Use as list';
      bList.onclick = async () => {
        selectedListRequest = r;
        listPinned = true;
        await send({ type: 'SET_LIST_REQUEST', payload: r });
        status('List endpoint pinned');
        log('Pinned list: ' + r.url);
        render();
      };
      tools.appendChild(bList);
      row.appendChild(tools);
      box.appendChild(row);
    }
    renderJob();
  };

  const reloadState = async () => {
    state = await send({ type: 'GET_STATE' });
    if (!listPinned) {
      selectedListRequest = state.listRequest || state.requests.find((r) => r.hasJson) || null;
    }
    render();
  };

  $('btn-save').onclick = async () => {
    await send({ type: 'SAVE_CONFIG', payload: {
      delayMs: Math.max(200, Number($('cfg-delay').value) || 400),
      keepExistingData: !!$('cfg-keep').checked
    } });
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
    if (!confirm('Clear all captured schools, job progress and detected requests?')) return;
    await send({ type: 'CLEAR_DATA' });
    selectedListRequest = null;
    listPinned = false;
    $('log').innerHTML = '';
    await reloadState();
    status('Data cleared');
  };

  $('btn-collect').onclick = async () => {
    try {
      const resuming = state.job && (state.job.status === 'paused' || state.job.status === 'error');
      if (resuming) {
        await send({ type: 'RESUME_JOB' });
        status('Collection resumed in the background — you can close this popup or switch tabs.');
      } else {
        const req = selectedListRequest || state.listRequest || state.requests.find((r) => r.hasJson);
        if (!req) { status('Open Parents Corner and apply your district filter first.'); return; }
        await send({ type: 'START_JOB', request: { url: req.url, method: req.method, body: req.body } });
        status('Collection started in the background — safe to switch or minimize tabs.');
      }
      log(resuming ? 'Job resumed' : 'Job started from ' + (selectedListRequest || state.listRequest || {}).url);
      await reloadState();
    } catch (e) { status('Could not start: ' + e.message); }
  };

  $('btn-pause').onclick = async () => {
    await send({ type: 'PAUSE_JOB' });
    status('Collection paused — progress is saved.');
    await reloadState();
  };

  $('btn-diag').onclick = async () => {
    const text = JSON.stringify({
      job: state.job, capturedTotal: state.schools.length,
      listRequest: selectedListRequest || state.listRequest,
      recentRequests: state.requests.slice(0, 10)
    }, null, 2);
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
    const origBtn = $('btn-tooltips');
    origBtn.disabled = true;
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
      status(`Done — ${found} tooltip(s) captured (validity / expiry).`);
      await reloadState();
    } catch (e) {
      status('Tooltip read failed: ' + e.message);
      log('Tooltip error: ' + e.message);
    } finally {
      origBtn.disabled = false;
      renderJob();
    }
  };

  const STATUS_LABELS = {
    valid_elicense: 'Valid eLicense',
    expired_elicense: 'Expired',
    pending_verification: 'Pending Verification',
    approval_pending: 'CEO Approval Pending',
    pending_dra_registration: 'Pending DRA Registration'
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
    for (const s of state.schools) {
      aoa.push(COLUMNS.map(([, k]) => k === 'status' ? (STATUS_LABELS[s.status] || s.status || '') : (s[k] || '')));
    }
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

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.peprisExporterJob) return;
    reloadState();
  });

  reloadState().then(() => {
    status(state.job && state.job.status === 'running'
      ? 'Collection is running in the background.'
      : (state.schools.length ? 'Ready — captured schools are saved locally.' : 'Open Parents Corner, apply your filter, then Start collection.'));
  }).catch((e) => { status('Error: ' + e.message); });
})();
