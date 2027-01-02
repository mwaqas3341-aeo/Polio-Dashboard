/* Universal Scraper — service worker.
 * Runs the collection loop for the active recipe. Each page is one step:
 * read the table, store new rows (deduped by position), click Next, wait for
 * the table to change, then continue. State is saved after every page, so the
 * job survives tab switching, popup closing, and service-worker restarts.
 */
import './core.js';

const C = self.UScraper;
const MAX_PAGES = 5000;
const ALARM = 'uscraper-tick';
const DEFAULT_DELAY = 1500;

let loopActive = false;
let ds = { id: null, count: 0, tailIdx: 0, tail: [], keys: new Set() };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const getJob = async () => (await chrome.storage.local.get('job')).job || null;
const setJob = async (patch) => {
  const job = Object.assign((await getJob()) || {}, patch, { updatedAt: Date.now() });
  await chrome.storage.local.set({ job });
  return job;
};
const getRecipes = async () => (await chrome.storage.local.get('recipes')).recipes || [];
const getRecipe = async (id) => (await getRecipes()).find((r) => r.id === id) || null;

// ---- Dataset storage (chunked, with an in-memory key index) -----------------

async function openDataset(id) {
  if (ds.id === id) return;
  const meta = (await chrome.storage.local.get(C.metaKey(id)))[C.metaKey(id)] || { count: 0 };
  ds = { id, count: meta.count || 0, tailIdx: 0, tail: [], keys: new Set() };
  if (ds.count > 0) {
    ds.tailIdx = Math.floor((ds.count - 1) / C.CHUNK_SIZE);
    for (let i = 0; i <= ds.tailIdx; i++) {
      const rows = (await chrome.storage.local.get(C.chunkKey(id, i)))[C.chunkKey(id, i)] || [];
      for (const r of rows) ds.keys.add(r.k);
      if (i === ds.tailIdx) ds.tail = rows;
    }
  }
}

async function appendRows(id, rows) {
  await openDataset(id);
  let added = 0;
  for (const r of rows) {
    if (ds.keys.has(r.k)) continue;
    ds.keys.add(r.k);
    const ci = Math.floor(ds.count / C.CHUNK_SIZE);
    if (ci !== ds.tailIdx) {
      // Flush the finished chunk before moving on, so its last rows are saved.
      await chrome.storage.local.set({ [C.chunkKey(id, ds.tailIdx)]: ds.tail });
      ds.tailIdx = ci;
      ds.tail = [];
    }
    ds.tail.push(r);
    ds.count++;
    added++;
  }
  if (added) {
    await chrome.storage.local.set({
      [C.chunkKey(id, ds.tailIdx)]: ds.tail,
      [C.metaKey(id)]: { count: ds.count }
    });
  }
  return added;
}

async function readAllRows(id) {
  const meta = (await chrome.storage.local.get(C.metaKey(id)))[C.metaKey(id)] || { count: 0 };
  const rows = [];
  const n = Math.ceil(meta.count / C.CHUNK_SIZE);
  for (let i = 0; i < n; i++) {
    const part = (await chrome.storage.local.get(C.chunkKey(id, i)))[C.chunkKey(id, i)] || [];
    for (const r of part) rows.push(r);
  }
  return rows;
}

async function clearDataset(id) {
  const meta = (await chrome.storage.local.get(C.metaKey(id)))[C.metaKey(id)] || { count: 0 };
  const n = Math.ceil(meta.count / C.CHUNK_SIZE);
  const keys = [C.metaKey(id)];
  for (let i = 0; i < n; i++) keys.push(C.chunkKey(id, i));
  if (keys.length) await chrome.storage.local.remove(keys);
  if (ds.id === id) ds = { id: null, count: 0, tailIdx: 0, tail: [], keys: new Set() };
}

// ---- Page access -----------------------------------------------------------

async function ensureInjected(tabId) {
  await chrome.scripting.executeScript({ target: { tabId }, files: ['detect.js'] });
}

async function runInTab(tabId, func, args) {
  const out = await chrome.scripting.executeScript({ target: { tabId }, func, args: args || [] });
  return out && out[0] ? out[0].result : undefined;
}

async function getTab(tabId) {
  try { return await chrome.tabs.get(tabId); } catch (_) { return null; }
}

async function waitForChange(tabId, tableSelector, oldSig, timeoutMs) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    await sleep(500);
    const sig = await runInTab(tabId, (sel) => window.__uscraper.signatureOf(sel), [tableSelector]);
    if (sig && sig !== oldSig) return true;
  }
  return false;
}

// ---- Collection loop -------------------------------------------------------

async function step(recipe) {
  let job = await getJob();
  const tab = await getTab(job.tabId);
  if (!tab) {
    await setJob({ status: 'paused', reason: 'The site tab was closed. Open the site again, then press Resume.' });
    return true;
  }
  if (recipe.loginUrlPattern && new RegExp(recipe.loginUrlPattern, 'i').test(tab.url || '')) {
    await setJob({ status: 'waiting_login', reason: 'Log in on the site, then press Resume.' });
    return true;
  }
  await ensureInjected(tab.id);
  if (recipe.loginCheckSelector) {
    const present = await runInTab(tab.id, (sel) => !!document.querySelector(sel), [recipe.loginCheckSelector]);
    if (!present) {
      await setJob({ status: 'waiting_login', reason: 'Log in on the site (login marker not found), then press Resume.' });
      return true;
    }
  }

  const res = await runInTab(tab.id, (t, n) => window.__uscraper.readAndAdvance(t, n),
    [recipe.tableSelector, recipe.nextSelector || null]);

  if (!res || !res.ok) {
    const misses = (job.misses || 0) + 1;
    if (misses >= 5) {
      await setJob({ status: 'error', misses, reason: (res && res.reason) || 'Could not read the table.' });
      return true;
    }
    await setJob({ misses, reason: 'Waiting for the table to load (' + misses + '/5)…' });
    await sleep(2000);
    return false;
  }
  if (!res.rows.length) {
    // Usually a "Processing…" placeholder. Retry a few times before giving up.
    const misses = (job.misses || 0) + 1;
    if (misses >= 5) {
      await setJob({ status: 'done', misses, reason: 'Page ' + job.page + ' has no rows; stopping.' });
      return true;
    }
    await setJob({ misses, reason: 'Page ' + job.page + ' is empty so far; retrying (' + misses + '/5)…' });
    await sleep(2000);
    return false;
  }

  const added = await appendRows(job.recipeId, res.rows.map((r, i) => ({
    k: C.rowKey(job.page, i, r.cells), c: r.cells, l: r.links, t: r.tips, p: job.page
  })));
  const headers = res.headers.length ? res.headers : (job.headers || []);
  job = await setJob({ misses: 0, rowsAdded: (job.rowsAdded || 0) + added, headers, reason: '' });

  if (!res.clicked) {
    await setJob({ status: 'done', reason: res.nextState === 'disabled' ? 'Reached the last page.' : 'No Next button found; only this page was read.' });
    return true;
  }
  if (job.page >= MAX_PAGES) {
    await setJob({ status: 'done', reason: 'Stopped at the ' + MAX_PAGES + '-page safety limit.' });
    return true;
  }
  const changed = await waitForChange(tab.id, recipe.tableSelector, res.sig, 20000);
  if (!changed) {
    await setJob({ status: 'done', reason: 'Next was clicked but the table did not change (last page?).' });
    return true;
  }
  await setJob({ page: job.page + 1 });
  const delay = recipe.delayMs === undefined || recipe.delayMs === '' ? DEFAULT_DELAY : Number(recipe.delayMs);
  await sleep(delay);
  return false;
}

async function runLoop() {
  if (loopActive) return;
  loopActive = true;
  try {
    while (true) {
      const job = await getJob();
      if (!job || job.status !== 'running') break;
      const recipe = await getRecipe(job.recipeId);
      if (!recipe) { await setJob({ status: 'error', reason: 'Recipe not found.' }); break; }
      if (await step(recipe)) break;
    }
  } catch (e) {
    await setJob({ status: 'error', reason: String((e && e.message) || e) });
  } finally {
    loopActive = false;
  }
}

// ---- Export (the popup builds the file; the worker only serves rows) --------

async function readRange(id, from, to) {
  const out = [];
  const first = Math.floor(from / C.CHUNK_SIZE);
  const last = Math.floor((to - 1) / C.CHUNK_SIZE);
  for (let ci = first; ci <= last; ci++) {
    const part = (await chrome.storage.local.get(C.chunkKey(id, ci)))[C.chunkKey(id, ci)] || [];
    const base = ci * C.CHUNK_SIZE;
    for (let j = 0; j < part.length; j++) {
      const g = base + j;
      if (g >= from && g < to) out.push(part[j]);
    }
  }
  return out;
}

async function exportMeta(recipeId) {
  const recipe = await getRecipe(recipeId);
  if (!recipe) return { ok: false, error: 'Recipe not found.' };
  const count = ((await chrome.storage.local.get(C.metaKey(recipeId)))[C.metaKey(recipeId)] || { count: 0 }).count;
  const job = await getJob();
  const headers = job && job.recipeId === recipeId ? (job.headers || []) : (recipe.headers || []);
  return { ok: true, recipe, headers, count };
}

// ---- Messages --------------------------------------------------------------

async function handle(msg) {
  switch (msg.type) {
    case 'STATE': {
      const recipes = await getRecipes();
      const job = await getJob();
      let count = 0;
      const id = msg.recipeId || (job && job.recipeId);
      if (id) count = ((await chrome.storage.local.get(C.metaKey(id)))[C.metaKey(id)] || { count: 0 }).count;
      return { ok: true, recipes, job, count };
    }
    case 'DETECT': {
      await ensureInjected(msg.tabId);
      const tables = await runInTab(msg.tabId, () => window.__uscraper.detectTables());
      return { ok: true, tables: tables || [] };
    }
    case 'SAVE_RECIPE': {
      const v = C.validateRecipe(msg.recipe);
      if (!v.ok) return { ok: false, error: v.errors.join(' ') };
      const recipes = await getRecipes();
      const r = Object.assign({}, msg.recipe, { id: msg.recipe.id || ('r' + Date.now().toString(36)) });
      const i = recipes.findIndex((x) => x.id === r.id);
      if (i >= 0) recipes[i] = r; else recipes.push(r);
      await chrome.storage.local.set({ recipes });
      return { ok: true, recipe: r };
    }
    case 'DELETE_RECIPE': {
      const recipes = (await getRecipes()).filter((r) => r.id !== msg.recipeId);
      await chrome.storage.local.set({ recipes });
      await clearDataset(msg.recipeId);
      return { ok: true };
    }
    case 'START': {
      const recipe = await getRecipe(msg.recipeId);
      if (!recipe) return { ok: false, error: 'Save the recipe first.' };
      const tab = await getTab(msg.tabId);
      if (!tab) return { ok: false, error: 'Open the site tab first.' };
      if (!msg.keepExisting) await clearDataset(recipe.id);
      await openDataset(recipe.id);
      await setJob({
        recipeId: recipe.id, status: 'running', tabId: tab.id, page: 1, misses: 0,
        rowsAdded: 0, headers: [], reason: 'Starting…', startedAt: Date.now()
      });
      runLoop();
      return { ok: true };
    }
    case 'RESUME': {
      const job = await getJob();
      if (!job) return { ok: false, error: 'Nothing to resume.' };
      const tab = msg.tabId ? await getTab(msg.tabId) : await getTab(job.tabId);
      if (!tab) return { ok: false, error: 'Open the site tab, then press Resume.' };
      await setJob({ status: 'running', tabId: tab.id, misses: 0, reason: 'Resuming…' });
      runLoop();
      return { ok: true };
    }
    case 'PAUSE': {
      await setJob({ status: 'paused', reason: 'Paused by you.' });
      return { ok: true };
    }
    case 'EXPORT_META':
      return exportMeta(msg.recipeId);
    case 'EXPORT_CHUNK': {
      const rows = await readRange(msg.recipeId, msg.from, msg.to);
      return { ok: true, rows };
    }
    case 'CLEAR': {
      await clearDataset(msg.recipeId);
      return { ok: true };
    }
    default:
      return { ok: false, error: 'Unknown message' };
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handle(msg || {}).then(sendResponse, (e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
  return true;
});

// Wake-up: if the worker was restarted while a job was running, continue it.
chrome.alarms.create(ALARM, { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name !== ALARM) return;
  getJob().then((job) => { if (job && job.status === 'running') runLoop(); });
});
chrome.runtime.onStartup.addListener(() => { getJob().then((job) => { if (job && job.status === 'running') runLoop(); }); });
