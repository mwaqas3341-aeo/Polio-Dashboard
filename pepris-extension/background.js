/* PEPRIS Exporter — Manifest V3 service worker.
 * Owns captured rows, the durable collection job, and the offscreen collector
 * that keeps running when tabs are switched or minimized.
 */
importScripts('shared.js');
const S = self.PeprisShared;

const STATE_KEY = 'peprisExporterState';
const JOB_KEY = 'peprisExporterJob';
const OFFSCREEN_URL = 'offscreen.html';
const WATCHDOG = 'pepris-job-watchdog';

const defaultState = () => ({
  schools: [],
  requests: [],
  listRequest: null,
  config: { ...S.DEFAULT_CONFIG }
});
const defaultJob = () => ({
  status: 'idle',
  request: null,
  strategy: 'start',
  cursorStart: 0,
  cursorPage: 1,
  perPage: 100,
  expectedTotal: null,
  pagesDone: 0,
  fetchedRows: 0,
  consecutiveEmpty: 0,
  failCount: 0,
  reason: '',
  trace: [],
  startedAt: null,
  updatedAt: null,
  uiClicks: 0
});

let stateCache = null;
let jobCache = null;
let creatingOffscreen = null;

const loadState = async () => {
  if (stateCache) return stateCache;
  const stored = await chrome.storage.local.get(STATE_KEY);
  stateCache = { ...defaultState(), ...(stored[STATE_KEY] || {}) };
  stateCache.config = { ...S.DEFAULT_CONFIG, ...(stateCache.config || {}) };
  return stateCache;
};
const saveState = async () => {
  if (!stateCache) return;
  stateCache.requests = (stateCache.requests || []).slice(0, 150);
  await chrome.storage.local.set({ [STATE_KEY]: stateCache });
};
const loadJob = async () => {
  if (jobCache) return jobCache;
  const stored = await chrome.storage.local.get(JOB_KEY);
  jobCache = { ...defaultJob(), ...(stored[JOB_KEY] || {}) };
  return jobCache;
};
const saveJob = async () => {
  if (!jobCache) return;
  await chrome.storage.local.set({ [JOB_KEY]: jobCache });
};

const mergeRows = (state, rows, source) => {
  let added = 0;
  const byKey = new Map(state.schools.map((s) => [String(s.key), s]));
  for (const row of rows || []) {
    if (!row || !row.school) continue;
    const key = String(row.key);
    const existing = byKey.get(key);
    const merged = { ...(existing || {}), ...row };
    delete merged.raw;
    if (source && !merged.source) merged.source = source;
    for (const field of ['emis', 'status', 'tooltip', 'validity']) {
      if (existing && existing[field] && !merged[field]) merged[field] = existing[field];
    }
    if (!byKey.has(key)) added += 1;
    byKey.set(key, merged);
  }
  state.schools = Array.from(byKey.values());
  return added;
};

const isListRequest = (rec) => !!(
  rec && rec.hasJson && /(start|length|draw|page|per_page|district|filter|search|list|school)/i.test((rec.url || '') + ' ' + (rec.body || ''))
);

const tabForDomain = async () => {
  const tabs = await chrome.tabs.query({ url: ['https://pepris.pesrp.edu.pk/*', 'https://pepris.punjab.gov.pk/*'] });
  return tabs[0] || null;
};
const sendToTab = async (tabId, message) => {
  try { return await chrome.tabs.sendMessage(tabId, message); }
  catch (err) { throw new Error('Open https://pepris.pesrp.edu.pk/parent_corner in a tab first. (' + (err && err.message || err) + ')'); }
};

const ensureOffscreen = async () => {
  let contexts = [];
  if (chrome.runtime.getContexts) {
    contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  }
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

const startJob = async (request) => {
  const state = await loadState();
  const req = request || state.listRequest;
  if (!req) throw new Error('No list request captured yet. Open Parents Corner and apply your filter first.');
  const job = await loadJob();
  Object.assign(job, defaultJob(), {
    status: 'running',
    request: { url: req.url, method: req.method || 'GET', body: req.body || '' },
    perPage: 100,
    keepExistingData: !!state.config.keepExistingData,
    startedAt: Date.now(),
    updatedAt: Date.now()
  });
  // Start clean for the active filter unless the user opted to keep prior data
  if (!state.config.keepExistingData) {
    state.schools = [];
    await saveState();
  }
  job.fetchedRows = 0;
  await saveJob();
  await wakeCollector();
  return job;
};

// --- DOM row normalization (button labels + tooltip attributes) -------------
const domRowToSchool = (snap, r) => {
  const headers = snap.headers || [];
  const obj = {};
  r.cells.forEach((c, i) => { obj[headers[i] || `col_${i}`] = c.text; });
  let text = Object.values(obj).map((v) => (v == null ? '' : String(v))).join(' ');
  for (const c of r.cells) for (const b of c.buttons) if (b.href) text += ' ' + b.href;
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
      if (b.text && looksLikeStatus.test(b.text)) {
        buttonLabels.push(b.text.trim());
        for (const a of [b.attrs]) {
          const candidate = [a.originalTitle, a.title, a.content, a.ariaLabel].find((v) => v && v.trim());
          if (candidate && !tooltip) tooltip = candidate.trim();
        }
      }
    }
  }
  if (buttonLabels.length && !school.status) school.status = buttonLabels.join(' | ');
  if (tooltip) school.tooltip = tooltip;
  if (!school.validTill && tooltip) {
    const date = tooltip.match(/\d{1,2}\s+[A-Za-z]+\s*,?\s*\d{4}|\d{1,2}[/-]\d{1,2}[/-]\d{2,4}/);
    if (date) school.validity = date[0];
  }
  return school;
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return false;
  (async () => {
    try {
      const state = await loadState();
      const job = await loadJob();
      switch (msg.type) {
        case 'NETWORK_EVENT': {
          const p = msg.payload || {};
          const rec = {
            url: p.url || '', method: p.method || 'GET', body: p.body || '',
            status: p.status, contentType: p.contentType || '', size: p.size || 0,
            hasJson: !!p.text, hasPdf: !!p.pdf, time: Date.now()
          };
          const idx = state.requests.findIndex((r) => r.url === rec.url && r.method === rec.method && r.body === rec.body);
          if (idx >= 0) state.requests[idx] = { ...state.requests[idx], ...rec };
          else state.requests.unshift(rec);
          if (isListRequest(rec)) state.listRequest = { url: rec.url, method: rec.method, body: rec.body };
          const parsed = S.extractRows(p.text);
          const added = parsed ? mergeRows(state, parsed.rows, 'json') : 0;
          await saveState();
          sendResponse({ ok: true, added, total: state.schools.length });
          break;
        }
        case 'ADD_ROWS': {
          const source = (msg.payload && msg.payload.source) || 'json';
          const added = mergeRows(state, msg.payload && msg.payload.rows, source);
          await saveState();
          if (source === 'background-pagination' && job.status === 'running') {
            job.fetchedRows = (job.fetchedRows || 0) + added;
            await saveJob();
          }
          sendResponse({ ok: true, added, total: state.schools.length, fetchedRows: job.fetchedRows });
          break;
        }
        case 'DOM_SNAPSHOT': {
          let added = 0;
          for (const snap of msg.payload || []) {
            added += mergeRows(state, (snap.rows || []).map((r) => domRowToSchool(snap, r)), 'dom');
          }
          await saveState();
          sendResponse({ ok: true, added, total: state.schools.length });
          break;
        }
        case 'TOOLTIP_RESULTS': {
          let updated = 0;
          const byKey = new Map(state.schools.map((s, i) => [String(s.key), i]));
          for (const item of (msg.payload && msg.payload.results) || []) {
            const idx = byKey.has(String(item.key)) ? byKey.get(String(item.key))
              : (Number.isInteger(item.index) && state.schools[item.index] ? item.index : -1);
            if (idx < 0) continue;
            const s = state.schools[idx];
            s.tooltip = item.text;
            const date = item.text.match(/\d{1,2}\s+[A-Za-z]+\s*,?\s*\d{4}|\d{1,2}[/-]\d{1,2}[/-]\d{2,4}/);
            if (date) s.validity = date[0];
            if (/expired/i.test(item.text) && !s.status) s.status = 'Expired';
            else if (/provisional/i.test(item.text) && !s.status) s.status = 'Provisional';
            else if (/pending/i.test(item.text) && !s.status) s.status = 'CEO Approval Pending';
            updated += 1;
          }
          await saveState();
          sendResponse({ ok: true, updated, total: state.schools.length });
          break;
        }
        case 'GET_STATE': {
          sendResponse({ ok: true, schools: state.schools, requests: state.requests,
            listRequest: state.listRequest, config: state.config, job });
          break;
        }
        case 'SAVE_CONFIG': {
          state.config = { ...state.config, ...(msg.payload || {}) };
          await saveState();
          sendResponse({ ok: true, config: state.config });
          break;
        }
        case 'SET_LIST_REQUEST': {
          const r = msg.payload;
          if (r && r.url) state.listRequest = { url: r.url, method: r.method || 'GET', body: r.body || '' };
          await saveState();
          sendResponse({ ok: true, listRequest: state.listRequest });
          break;
        }
        case 'CLEAR_DATA': {
          const keepConfig = state.config;
          stateCache = defaultState();
          stateCache.config = keepConfig;
          Object.assign(job, defaultJob());
          await saveState(); await saveJob();
          await closeOffscreen();
          sendResponse({ ok: true });
          break;
        }
        case 'JOB_GET':
        case 'GET_JOB': {
          sendResponse({ ok: true, job, capturedTotal: state.schools.length, config: state.config });
          break;
        }
        case 'START_JOB': {
          const j = await startJob(msg.request);
          sendResponse({ ok: true, job: j });
          break;
        }
        case 'PAUSE_JOB': {
          job.status = 'paused';
          job.reason = 'Paused by user';
          job.updatedAt = Date.now();
          await saveJob();
          await closeOffscreen();
          sendResponse({ ok: true, job });
          break;
        }
        case 'RESUME_JOB': {
          if (job.status !== 'running') {
            job.status = 'running';
            job.reason = '';
            job.updatedAt = Date.now();
            await saveJob();
            await wakeCollector();
          }
          sendResponse({ ok: true, job });
          break;
        }
        case 'JOB_CHECKPOINT': {
          if (job.status === 'running') Object.assign(job, msg.payload || {}, { updatedAt: Date.now() });
          await saveJob();
          sendResponse({ ok: true });
          break;
        }
        case 'JOB_FINISH': {
          Object.assign(job, msg.payload || {}, { updatedAt: Date.now() });
          await saveJob();
          await closeOffscreen();
          sendResponse({ ok: true, job });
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
        case 'DOWNLOAD_FILE': {
          await chrome.downloads.download({ url: msg.mime, filename: msg.filename, saveAs: false, conflictAction: 'uniquify' });
          sendResponse({ ok: true });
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
