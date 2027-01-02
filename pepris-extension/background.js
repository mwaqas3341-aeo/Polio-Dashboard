/* PEPRIS Exporter — Manifest V3 service worker.
 * Chunked local storage (scales to 70,000+ rows), filter-aware request
 * builder, durable job state, and the offscreen collector lifecycle.
 */
importScripts('shared.js');
const S = self.PeprisShared;

const META_KEY = 'peprisExporterMeta';
const JOB_KEY = 'peprisExporterJob';
const OFFSCREEN_URL = 'offscreen.html';
const WATCHDOG = 'pepris-job-watchdog';
const CHUNK_SIZE = 500;
let suppressBroadcast = 0;

const chunkKey = (i) => `peprisExporterRows_${i}`;
const defaultMeta = () => ({
  chunkCount: 0,
  rowCount: 0,
  config: { ...S.DEFAULT_CONFIG, delayMs: 100 },
  requests: [],
  listRequest: null
});
const defaultJob = () => ({
  status: 'idle',
  request: null,
  filterLabel: '',
  strategy: 'start',
  cursorStart: 0,
  cursorPage: 1,
  perPage: 100,
  expectedTotal: null,
  pagesDone: 0,
  fetchedRows: 0,
  consecutiveEmpty: 0,
  failCount: 0,
  keepExistingData: false,
  reason: '',
  trace: [],
  startedAt: null,
  updatedAt: null,
  uiClicks: 0
});

let metaCache = null;
let rowsCache = null;
let rowIndex = null; // Map<key, index>
let jobCache = null;
let creatingOffscreen = null;

const loadAll = async () => {
  if (rowsCache) return;
  const stored = await chrome.storage.local.get(META_KEY);
  metaCache = { ...defaultMeta(), ...(stored[META_KEY] || {}) };
  metaCache.config = { ...S.DEFAULT_CONFIG, ...(metaCache.config || {}) };
  const keys = Array.from({ length: Number(metaCache.chunkCount) || 0 }, (_, i) => chunkKey(i));
  const chunks = keys.length ? await chrome.storage.local.get(keys) : {};
  rowsCache = [];
  rowIndex = new Map();
  for (let i = 0; i < keys.length; i++) {
    for (const r of (chunks[chunkKey(i)] || [])) {
      if (!rowIndex.has(String(r.key))) {
        rowIndex.set(String(r.key), rowsCache.length);
        rowsCache.push(r);
      }
    }
  }
  metaCache.rowCount = rowsCache.length;
  metaCache.chunkCount = Math.ceil(rowsCache.length / CHUNK_SIZE);
};
const saveMeta = async () => {
  if (!metaCache) return;
  metaCache.requests = (metaCache.requests || []).slice(0, 120);
  metaCache.rowCount = rowsCache.length;
  metaCache.chunkCount = Math.ceil(rowsCache.length / CHUNK_SIZE);
  await chrome.storage.local.set({ [META_KEY]: metaCache });
};
const loadJob = async () => {
  if (jobCache) return jobCache;
  const stored = await chrome.storage.local.get(JOB_KEY);
  jobCache = { ...defaultJob(), ...(stored[JOB_KEY] || {}) };
  return jobCache;
};
let pendingJobWrite = null;
let jobWriteScheduled = false;
const saveJob = async () => {
  if (!jobCache) return;
  pendingJobWrite = JSON.stringify(jobCache);
  if (jobWriteScheduled) return;
  jobWriteScheduled = true;
  await new Promise((r) => setTimeout(r, 0));
  jobWriteScheduled = false;
  const payload = pendingJobWrite;
  pendingJobWrite = null;
  if (payload) await chrome.storage.local.set({ [JOB_KEY]: JSON.parse(payload) });
};
// Pause/resume/cancel paths must not lose the latest checkpoint.
const flushJobNow = () => {
  const payload = pendingJobWrite;
  pendingJobWrite = null;
  if (payload) return chrome.storage.local.set({ [JOB_KEY]: JSON.parse(payload) });
  return Promise.resolve();
};
chrome.storage.onChanged.addListener((changes) => {
  if (!jobCache || !changes[JOB_KEY]) return;
  const next = changes[JOB_KEY].newValue;
  if (next && pendingJobWrite && JSON.stringify(next) === pendingJobWrite) return;
  jobCache = next;
});

const mergeRows = async (rows, source) => {
  const dirty = new Set();
  let added = 0;
  for (const row of rows || []) {
    if (!row || !row.school) continue;
    const key = String(row.key);
    delete row.raw;
    const idx = rowIndex.get(key);
    if (idx === undefined) {
      const pos = rowsCache.length;
      rowIndex.set(key, pos);
      rowsCache.push({ ...row, source: row.source || source });
      dirty.add(Math.floor(pos / CHUNK_SIZE));
      added += 1;
    } else {
      const existing = rowsCache[idx];
      let changed = false;
      for (const field of ['status', 'tooltip', 'validity', 'emis', 'validTill']) {
        if (!existing[field] && row[field]) { existing[field] = row[field]; changed = true; }
      }
      if (changed) dirty.add(Math.floor(idx / CHUNK_SIZE));
    }
  }
  if (dirty.size) {
    const writes = {};
    for (const idx of dirty) writes[chunkKey(idx)] = rowsCache.slice(idx * CHUNK_SIZE, (idx + 1) * CHUNK_SIZE);
    await chrome.storage.local.set(writes);
    await saveMeta();
  }
  return added;
};

const isListRequest = (rec) => !!(
  rec && rec.hasJson && /get_parent_corner_schools_listing|parent_corner.*list/i.test(rec.url || '')
);
const findTemplate = () => (metaCache.requests || []).find(isListRequest) || metaCache.listRequest;

const tabForDomain = async () => {
  const tabs = await chrome.tabs.query({ url: ['https://pepris.pesrp.edu.pk/*', 'https://pepris.punjab.gov.pk/*'] });
  return tabs[0] || null;
};
const sendToTab = async (tabId, message) => {
  try { return await chrome.tabs.sendMessage(tabId, message); }
  catch (err) { throw new Error('Open https://pepris.pesrp.edu.pk/parent_corner in a tab first. (' + (err && err.message || err) + ')'); }
};

const ensureOffscreen = async () => {
  const contexts = chrome.runtime.getContexts
    ? await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] }) : [];
  if (contexts.some((c) => (c.documentUrl || '').endsWith(OFFSCREEN_URL))) return;
  if (creatingOffscreen) return creatingOffscreen;
  creatingOffscreen = chrome.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: [chrome.offscreen.Reason.DOM_SCRAPING],
    justification: 'Durable PEPRIS pagination that continues when tabs are switched or minimized'
  }).catch((e) => {
    if (!/already exists|unique/i.test(String(e && e.message || e))) throw e;
  });
  try { await creatingOffscreen; } finally { creatingOffscreen = null; }
};
const closeOffscreen = async () => {
  try { await chrome.offscreen.closeDocument(); } catch (_) { /* ignore */ }
};
const wakeCollector = async () => {
  await ensureOffscreen();
  chrome.runtime.sendMessage({ type: 'WAKE_UP' }, () => { void chrome.runtime.lastError; });
};

// Build a fresh 100-row/start=0 request from the site's own DataTables call,
// substituting the currently selected filter values from the page.
const buildInitialRequest = (template, filters) => {
  const sp = new URLSearchParams(template.body || '');
  if (filters) {
    let cur = {};
    try { cur = JSON.parse(sp.get('post_params') || '{}'); } catch (_) { cur = {}; }
    const merged = { ...cur };
    if (filters.district !== undefined && filters.district !== '') merged.district = filters.district;
    if (filters.tehsil !== undefined) merged.tehsil = filters.tehsil;
    if (filters.school_name !== undefined) merged.school_name = filters.school_name;
    if (filters.status && filters.status.length) merged.status = filters.status;
    sp.set('post_params', JSON.stringify(merged));
  }
  sp.set('start', '0');
  sp.set('length', '100');
  sp.set('draw', '1');
  return { url: template.url, method: template.method || 'POST', body: sp.toString() };
};

const getCurrentFilters = async () => {
  const tab = await tabForDomain();
  if (!tab) return null;
  try {
    const res = await sendToTab(tab.id, { type: 'GET_FILTERS' });
    return res && res.filters ? res.filters : null;
  } catch (_) { return null; }
};

const statusNames = {
  valid_elicense: 'Valid eLicense', expired_elicense: 'Expired',
  pending_verification: 'Pending Verification', approval_pending: 'CEO Approval Pending',
  pending_dra_registration: 'Pending DRA Registration'
};

const startJob = async () => {
  const filters = await getCurrentFilters();
  const template = findTemplate();
  if (!template) throw new Error('Open Parents Corner and let the school table load once first.');
  const req = buildInitialRequest(template, filters);
  const job = await loadJob();
  const filterLabel = filters
    ? `District ${filters.district || 'All'}${filters.tehsil ? ' / ' + filters.tehsil : ''} · ${(filters.status || []).map((s) => statusNames[s] || s).join(', ') || 'All statuses'}`
    : 'Current filter';
  Object.assign(job, defaultJob(), {
    status: 'running',
    request: req,
    filterLabel,
    perPage: 100,
    keepExistingData: !!metaCache.config.keepExistingData,
    startedAt: Date.now(),
    updatedAt: Date.now()
  });
  if (!job.keepExistingData) {
    const oldChunks = Array.from({ length: metaCache.chunkCount || 0 }, (_, i) => chunkKey(i));
    rowsCache = [];
    rowIndex = new Map();
    await chrome.storage.local.remove(oldChunks);
    await saveMeta();
  }
  job.fetchedRows = 0;
  await saveJob();
  await setSnapshotSuppression(true);
  await wakeCollector();
  return job;
};

// Tell the page's content script to stop re-scraping the visible table while
// the background collector is running (the badge count comes from ADD_ROWS).
const setSnapshotSuppression = async (value) => {
  suppressBroadcast += value ? 1 : -1;
  if (suppressBroadcast < 0) suppressBroadcast = 0;
  const tabs = await chrome.tabs.query({ url: ['https://pepris.pesrp.edu.pk/*', 'https://pepris.punjab.gov.pk/*'] });
  const want = suppressBroadcast > 0;
  for (const tab of tabs) {
    try { await chrome.tabs.sendMessage(tab.id, { type: 'SNAPSHOT_SUPPRESS', payload: { value: want } }); } catch (_) { /* tab has no content script */ }
  }
  if (!want) for (const tab of tabs) {
    try { await chrome.tabs.sendMessage(tab.id, { type: 'DOM_SNAPSHOT_REQUEST' }); } catch (_) { /* ignore */ }
  }
};

// --- DOM row normalization (button labels + tooltip attributes) -------------
const domRowToSchool = (snap, r) => {
  const headers = snap.headers || [];
  const obj = {};
  r.cells.forEach((c, i) => { obj[headers[i] || `col_${i}`] = c.text; });
  const school = S.normalizeRow(obj, headers);
  school.key = r.key || school.key;
  school.source = 'dom';
  const buttonLabels = [];
  let tooltip = '';
  const looksLikeStatus = /e[\s-]?licen[cs]e|expired|provisional|pending|registered|valid|approved|renew/i;
  const looksLikeDate = /\d{1,2}\s+[a-z]+\s*,?\s*\d{4}|\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|valid|expir|till/i;
  for (const c of r.cells) {
    for (const a of [c.attrs, ...c.buttons.map((b) => b.attrs)]) {
      const candidate = [a.originalTitle, a.title, a.content, a.ariaLabel].find((v) => v && v.trim());
      if (candidate && looksLikeDate.test(candidate) && !tooltip) tooltip = candidate.trim();
    }
    for (const b of c.buttons) {
      if (b.text && looksLikeStatus.test(b.text)) buttonLabels.push(b.text.trim());
    }
  }
  if (buttonLabels.length && !school.status) school.status = buttonLabels.join(' | ');
  if (tooltip) {
    school.tooltip = tooltip;
    const date = tooltip.match(/\d{1,2}\s+[A-Za-z]+\s*,?\s*\d{4}|\d{1,2}[/-]\d{1,2}[/-]\d{2,4}/);
    if (date) school.validity = date[0];
  }
  return school;
};

// --- Excel export in the service worker (avoids shipping 70k rows to popup) -
const exportExcel = async () => {
  importScripts('lib/xlsx.full.min.js');
  const headers = ['School name', 'Level', 'Gender', 'Registration No', 'eLicense Valid Till',
    'Validity / Expiry (tooltip)', 'Tooltip text', 'Status', 'District', 'Tehsil', 'Address', 'Source'];
  const fields = ['school', 'level', 'gender', 'registration', 'validTill', 'validity', 'tooltip', 'status', 'district', 'tehsil', 'address', 'source'];
  const aoa = [headers];
  for (const row of rowsCache) {
    aoa.push(fields.map((f) => f === 'status' ? (statusNames[row.status] || row.status || '') : (row[f] || '')));
  }
  const ws = XLSX.utils.aoa_to_sheet(aoa, { dense: true });
  ws['!cols'] = headers.map((h) => ({ wch: Math.min(60, Math.max(13, h.length + 4)) }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Private Schools');
  const b64 = XLSX.write(wb, { bookType: 'xlsx', type: 'base64' });
  const filename = `PEPRIS_Parents_Corner_${new Date().toISOString().slice(0, 10)}.xlsx`;
  await chrome.downloads.download({
    url: 'data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,' + b64,
    filename, saveAs: false, conflictAction: 'uniquify'
  });
  return { filename, rows: rowsCache.length };
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return false;
  (async () => {
    try {
      await loadAll();
      const job = await loadJob();
      switch (msg.type) {
        case 'NETWORK_EVENT': {
          const p = msg.payload || {};
          const rec = {
            url: p.url || '', method: p.method || 'GET', body: p.body || '',
            status: p.status, contentType: p.contentType || '', size: p.size || 0,
            hasJson: !!p.text, hasPdf: !!p.pdf, time: Date.now()
          };
          const idx = metaCache.requests.findIndex((r) => r.url === rec.url && r.method === rec.method && r.body === rec.body);
          if (idx >= 0) metaCache.requests[idx] = { ...metaCache.requests[idx], ...rec };
          else metaCache.requests.unshift(rec);
          if (isListRequest(rec)) metaCache.listRequest = { url: rec.url, method: rec.method, body: rec.body };
          const parsed = S.extractRows(p.text);
          const added = parsed ? await mergeRows(parsed.rows, 'json') : 0;
          await saveMeta();
          sendResponse({ ok: true, added, total: rowsCache.length });
          break;
        }
        case 'ADD_ROWS': {
          const source = (msg.payload && msg.payload.source) || 'json';
          const added = await mergeRows(msg.payload && msg.payload.rows, source);
          if (source === 'background-pagination' && job.status === 'running') {
            job.fetchedRows = (job.fetchedRows || 0) + added;
            await saveJob();
          }
          sendResponse({ ok: true, added, total: rowsCache.length, fetchedRows: job.fetchedRows });
          break;
        }
        case 'JOB_FLUSH': {
          await flushJobNow();
          sendResponse({ ok: true });
          break;
        }
        case 'DOM_SNAPSHOT': {
          let added = 0;
          for (const snap of msg.payload || []) {
            added += await mergeRows((snap.rows || []).map((r) => domRowToSchool(snap, r)), 'dom');
          }
          sendResponse({ ok: true, added, total: rowsCache.length });
          break;
        }
        case 'TOOLTIP_RESULTS': {
          let updated = 0;
          const dirty = new Set();
          for (const item of (msg.payload && msg.payload.results) || []) {
            const idx = rowIndex.get(String(item.key));
            if (idx === undefined) continue;
            const s = rowsCache[idx];
            s.tooltip = item.text;
            const date = item.text.match(/\d{1,2}\s+[A-Za-z]+\s*,?\s*\d{4}|\d{1,2}[/-]\d{1,2}[/-]\d{2,4}/);
            if (date) s.validity = date[0];
            if (/expired/i.test(item.text) && !s.status) s.status = 'expired_elicense';
            else if (/provisional/i.test(item.text) && !s.status) s.status = 'pending_verification';
            else if (/pending/i.test(item.text) && !s.status) s.status = 'approval_pending';
            dirty.add(Math.floor(idx / CHUNK_SIZE));
            updated += 1;
          }
          if (dirty.size) {
            const writes = {};
            for (const idx of dirty) writes[chunkKey(idx)] = rowsCache.slice(idx * CHUNK_SIZE, (idx + 1) * CHUNK_SIZE);
            await chrome.storage.local.set(writes);
          }
          sendResponse({ ok: true, updated, total: rowsCache.length });
          break;
        }
        case 'GET_STATE': {
          sendResponse({ ok: true, rowCount: rowsCache.length, requests: metaCache.requests,
            listRequest: metaCache.listRequest, config: metaCache.config, job });
          break;
        }
        case 'SAVE_CONFIG': {
          metaCache.config = { ...metaCache.config, ...(msg.payload || {}) };
          await saveMeta();
          sendResponse({ ok: true, config: metaCache.config });
          break;
        }
        case 'CLEAR_DATA': {
          const keepConfig = metaCache.config;
          const oldChunks = Array.from({ length: metaCache.chunkCount || 0 }, (_, i) => chunkKey(i));
          await chrome.storage.local.remove(oldChunks);
          metaCache = defaultMeta();
          metaCache.config = keepConfig;
          rowsCache = [];
          rowIndex = new Map();
          Object.assign(job, defaultJob());
          suppressBroadcast = 0;
          await saveMeta(); await saveJob();
          await closeOffscreen();
          await setSnapshotSuppression(false);
          sendResponse({ ok: true });
          break;
        }
        case 'JOB_GET':
        case 'GET_JOB': {
          sendResponse({ ok: true, job, capturedTotal: rowsCache.length, config: metaCache.config });
          break;
        }
        case 'START_JOB': {
          const j = await startJob();
          sendResponse({ ok: true, job: j });
          break;
        }
        case 'PAUSE_JOB': {
          job.status = 'paused';
          job.reason = 'Paused by user';
          job.updatedAt = Date.now();
          await flushJobNow();
          await closeOffscreen();
          await setSnapshotSuppression(false);
          sendResponse({ ok: true, job });
          break;
        }
        case 'RESUME_JOB': {
          if (job.status !== 'running') {
            job.status = 'running';
            job.reason = '';
            job.updatedAt = Date.now();
            await flushJobNow();
            await wakeCollector();
          }
          sendResponse({ ok: true, job });
          break;
        }
        case 'JOB_CHECKPOINT': {
          if (job.status === 'running') {
            const payload = msg.payload || {};
            // Guard against a stale checkpoint clobbering a newer cursor
            // (e.g. an old resumed worker finishing after a fresh start).
            if (payload.cursorStart !== undefined && job.strategy === 'start' &&
                payload.cursorStart < (job.cursorStart || 0) && (job.pagesDone || 0) > 0) {
              payload.cursorStart = job.cursorStart;
            }
            if (payload.pagesDone !== undefined && payload.pagesDone < (job.pagesDone || 0)) {
              payload.pagesDone = job.pagesDone;
            }
            Object.assign(job, payload, { updatedAt: Date.now() });
          }
          await saveJob();
          sendResponse({ ok: true });
          break;
        }
        case 'JOB_FINISH': {
          Object.assign(job, msg.payload || {}, { updatedAt: Date.now() });
          await flushJobNow();
          await closeOffscreen();
          if (job.status !== 'running') await setSnapshotSuppression(false);
          sendResponse({ ok: true, job });
          break;
        }
        case 'EXPORT_EXCEL': {
          const res = await exportExcel();
          sendResponse({ ok: true, ...res });
          break;
        }
        case 'UI_NEXT': {
          const tab = await tabForDomain();
          if (!tab) throw new Error('Open a PEPRIS tab first.');
          sendResponse(await sendToTab(tab.id, { type: 'UI_NEXT' }));
          break;
        }
        case 'DOM_SNAPSHOT_REQUEST': {
          const tab = await tabForDomain();
          if (!tab) throw new Error('Open a PEPRIS tab first.');
          sendResponse(await sendToTab(tab.id, { type: 'DOM_SNAPSHOT_REQUEST' }));
          break;
        }
        case 'PROBE_TOOLTIPS': {
          const tab = await tabForDomain();
          if (!tab) throw new Error('Open a PEPRIS tab first.');
          sendResponse(await sendToTab(tab.id, { type: 'PROBE_TOOLTIPS', start: msg.start, count: msg.count }));
          break;
        }
        case 'PING': {
          sendResponse({ ok: true });
          break;
        }
        default:
          sendResponse({ ok: false, error: 'Unknown message type: ' + msg.type });
      }
    } catch (err) {
      sendResponse({ ok: false, error: String(err && err.message || err) });
    }
  })();
  return true;
});

chrome.alarms.create(WATCHDOG, { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== WATCHDOG) return;
  const job = await loadJob();
  if (job.status !== 'running') return;
  if (!job.updatedAt || Date.now() - job.updatedAt > 90 * 1000) {
    job.reason = 'Auto-resumed after suspension';
    job.updatedAt = Date.now();
    await saveJob();
    await wakeCollector();
  }
});
chrome.runtime.onStartup.addListener(async () => {
  const job = await loadJob();
  if (job.status === 'running') await wakeCollector();
});
