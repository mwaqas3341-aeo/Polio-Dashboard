/* PEPRIS Exporter — Manifest V3 service worker.
 * Stores captured rows / discovered endpoints locally, and writes the Excel
 * file through chrome.downloads.
 */
importScripts('shared.js');
const S = self.PeprisShared;

const STATE_KEY = 'peprisExporterState';
const defaultState = () => ({
  schools: [],
  requests: [],
  config: { ...S.DEFAULT_CONFIG },
  job: { running: false, done: 0, total: 0, failed: 0, errors: [] }
});

let cache = null;
const load = async () => {
  if (cache) return cache;
  const stored = await chrome.storage.local.get(STATE_KEY);
  cache = { ...defaultState(), ...(stored[STATE_KEY] || {}) };
  cache.config = { ...S.DEFAULT_CONFIG, ...(cache.config || {}) };
  return cache;
};
const save = async () => {
  if (!cache) return;
  cache.requests = (cache.requests || []).slice(0, 150);
  await chrome.storage.local.set({ [STATE_KEY]: cache });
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

const tabForDomain = async () => {
  const tabs = await chrome.tabs.query({ url: ['https://pepris.pesrp.edu.pk/*', 'https://pepris.punjab.gov.pk/*'] });
  return tabs[0] || null;
};

const sendToTab = async (tabId, message) => {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch (err) {
    throw new Error('Open https://pepris.pesrp.edu.pk/parent_corner in a tab first. (' + (err && err.message || err) + ')');
  }
};

// Extract status button label and tooltip/validity text from a scraped DOM row
const domRowToSchool = (snap, r) => {
  const headers = snap.headers || [];
  const obj = {};
  r.cells.forEach((c, i) => { obj[headers[i] || `col_${i}`] = c.text; });
  let text = Object.values(obj).map((v) => (v == null ? '' : String(v))).join(' ');
  for (const c of r.cells) {
    for (const b of c.buttons) {
      if (b.href) text += ' ' + b.href;
    }
  }
  const school = S.normalizeRow(obj, headers);
  school.key = r.key || school.key;
  school.source = 'dom';

  // Status / action button text (e.g. "e License", "Expired", "CEO Approval Pending")
  const buttonLabels = [];
  let tooltip = '';
  const looksLikeStatus = /e[\s-]?licen[cs]e|expired|provisional|pending|registered|valid|approved|renew/i;
  const looksLikeDate = /\d{1,2}\s+[a-z]+\s*,?\s*\d{4}|\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|valid|expir|till/i;
  for (const c of r.cells) {
    const all = [c.attrs, ...c.buttons.map((b) => b.attrs)];
    for (const a of all) {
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
  // Prefer the tooltip's validity/expiry date when the table column is empty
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
      const state = await load();
      switch (msg.type) {
        case 'NETWORK_EVENT': {
          const p = msg.payload || {};
          const url = p.url || '';
          const body = p.body || '';
          const idx = state.requests.findIndex((r) => r.url === url && r.method === p.method && r.body === body);
          const rec = {
            url, method: p.method || 'GET', body, status: p.status,
            contentType: p.contentType || '', size: p.size || 0,
            hasJson: !!p.text, hasPdf: !!p.pdf, time: Date.now()
          };
          if (idx >= 0) state.requests[idx] = { ...state.requests[idx], ...rec };
          else state.requests.unshift(rec);
          const parsed = S.extractRows(p.text);
          let added = 0;
          if (parsed) added = mergeRows(state, parsed.rows, 'json');
          await save();
          sendResponse({ ok: true, added, total: state.schools.length });
          break;
        }
        case 'ADD_ROWS': {
          const added = mergeRows(state, msg.payload && msg.payload.rows, (msg.payload && msg.payload.source) || 'json');
          await save();
          sendResponse({ ok: true, added, total: state.schools.length });
          break;
        }
        case 'DOM_SNAPSHOT': {
          let added = 0;
          for (const snap of msg.payload || []) {
            const rows = (snap.rows || []).map((r) => domRowToSchool(snap, r));
            added += mergeRows(state, rows, 'dom');
          }
          await save();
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
          await save();
          sendResponse({ ok: true, updated, total: state.schools.length });
          break;
        }
        case 'GET_STATE': {
          sendResponse({
            ok: true,
            schools: state.schools,
            requests: state.requests,
            config: state.config,
            job: state.job
          });
          break;
        }
        case 'SAVE_CONFIG': {
          state.config = { ...state.config, ...(msg.payload || {}) };
          await save();
          sendResponse({ ok: true, config: state.config });
          break;
        }
        case 'SET_JOB': {
          state.job = { ...state.job, ...(msg.payload || {}) };
          await save();
          sendResponse({ ok: true });
          break;
        }
        case 'CLEAR_DATA': {
          const keepConfig = state.config;
          cache = defaultState();
          cache.config = keepConfig;
          await save();
          sendResponse({ ok: true });
          break;
        }
        case 'DOM_SNAPSHOT_REQUEST': {
          const tab = await tabForDomain();
          if (!tab) throw new Error('Open a PEPRIS tab first.');
          sendResponse(await sendToTab(tab.id, { type: 'DOM_SNAPSHOT_REQUEST' }));
          break;
        }
        case 'COLLECT_ALL': {
          const tab = await tabForDomain();
          if (!tab) throw new Error('Open https://pepris.pesrp.edu.pk/parent_corner first.');
          sendResponse(await sendToTab(tab.id, {
            type: 'COLLECT_ALL', request: msg.request, delayMs: state.config.delayMs
          }));
          break;
        }
        case 'PROBE_TOOLTIPS': {
          const tab = await tabForDomain();
          if (!tab) throw new Error('Open a PEPRIS tab first.');
          sendResponse(await sendToTab(tab.id, {
            type: 'PROBE_TOOLTIPS', start: msg.start, count: msg.count
          }));
          break;
        }
        case 'STOP_COLLECT': {
          const tab = await tabForDomain();
          if (tab) await sendToTab(tab.id, { type: 'STOP_COLLECT' }).catch(() => {});
          sendResponse({ ok: true });
          break;
        }
        case 'DOWNLOAD_FILE': {
          await chrome.downloads.download({ url: msg.mime, filename: msg.filename, saveAs: false, conflictAction: 'uniquify' });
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
