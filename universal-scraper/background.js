/* Universal Table Scraper — service worker (v0.2.0, automatic mode).
 * Runs the whole job without manual steps once it starts:
 *  - finds the table itself when no selector is saved,
 *  - reopens the site tab if it was closed,
 *  - waits for login and continues automatically once the page shows it is logged in,
 *  - walks every page, saving rows after each page,
 *  - builds and downloads the Excel file when the job finishes.
 * State is saved after every page, so a job survives service-worker restarts.
 */
import './core.js';

const C = self.UScraper;
const MAX_PAGES = 5000;
const ALARM = 'uscraper-tick';
const DEFAULT_DELAY = 1500;
// Polling interval while waiting for login. Tests override it.
const LOGIN_POLL_MS = self.__uscraperLoginPollMs || 3000;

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
const putRecipe = async (recipe) => {
  const recipes = await getRecipes();
  const i = recipes.findIndex((r) => r.id === recipe.id);
  if (i >= 0) recipes[i] = recipe; else recipes.push(recipe);
  await chrome.storage.local.set({ recipes });
  return recipe;
};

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

async function countRows(id) {
  return ((await chrome.storage.local.get(C.metaKey(id)))[C.metaKey(id)] || { count: 0 }).count;
}

async function clearDataset(id) {
  const n = Math.ceil((await countRows(id)) / C.CHUNK_SIZE);
  const keys = [C.metaKey(id)];
  for (let i = 0; i < n; i++) keys.push(C.chunkKey(id, i));
  await chrome.storage.local.remove(keys);
  if (ds.id === id) ds = { id: null, count: 0, tailIdx: 0, tail: [], keys: new Set() };
}

// ---- Page access -----------------------------------------------------------

async function ensureInjected(tabId) {
  await chrome.scripting.executeScript({ target: { tabId }, files: ['detect.js'] });
}

async function runInTab(tabId, func, args) {
  // The helper must exist in this page first (a freshly opened tab does not have it yet).
  await ensureInjected(tabId);
  const out = await chrome.scripting.executeScript({ target: { tabId }, func, args: args || [] });
  return out && out[0] ? out[0].result : undefined;
}

async function getTab(tabId) {
  if (tabId == null) return null;
  try { return await chrome.tabs.get(tabId); } catch (_) { return null; }
}

// Pick the largest visible table on the page (used when no selector is saved).
async function autoPickTable(tabId) {
  await ensureInjected(tabId);
  const tables = (await runInTab(tabId, () => window.__uscraper.detectTables())) || [];
  tables.sort((a, b) => b.rowCount - a.rowCount);
  return tables[0] || null;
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

// Login check for the current tab. Returns '' when ready, otherwise the reason.
async function loginProblem(tab, recipe) {
  if (recipe.loginUrlPattern && new RegExp(recipe.loginUrlPattern, 'i').test(tab.url || '')) {
    return 'Log in on the site. Collection continues automatically after login.';
  }
  if (recipe.loginCheckSelector) {
    await ensureInjected(tab.id);
    const present = await runInTab(tab.id, (sel) => !!document.querySelector(sel), [recipe.loginCheckSelector]);
    if (!present) return 'Log in on the site (login marker not found). Collection continues automatically after login.';
  }
  return '';
}

// Reopen the saved start page in a background tab if the user closed it.
async function reopenTab(recipe) {
  if (!recipe.startUrl) return null;
  const tab = await chrome.tabs.create({ url: recipe.startUrl, active: false });
  await setJob({ tabId: tab.id, reason: 'Site tab was closed, so it was reopened. Log in there if asked.' });
  return tab;
}

// ---- Collection loop -------------------------------------------------------

// Waits (without any button press) until the site is ready. Returns the ready
// tab, or null if the job was paused or stopped meanwhile.
async function waitUntilReady(recipe) {
  let announced = false;
  while (true) {
    const job = await getJob();
    if (!job || (job.status !== 'running' && job.status !== 'waiting_login')) return null;
    let tab = await getTab(job.tabId);
    if (!tab) {
      tab = await reopenTab(recipe);
      if (!tab) { await setJob({ status: 'paused', reason: 'The site tab was closed. Open the site again to continue.' }); return null; }
      announced = false;
    }
    const problem = await loginProblem(tab, recipe);
    if (!problem) {
      if (job.status === 'waiting_login') await setJob({ status: 'running', reason: 'Logged in. Continuing.' });
      return tab;
    }
    if (!announced || job.status !== 'waiting_login') {
      await setJob({ status: 'waiting_login', reason: problem });
      announced = true;
    }
    await sleep(LOGIN_POLL_MS);
  }
}

async function step(recipe) {
  let job = await getJob();
  const tab = await waitUntilReady(recipe);
  if (!tab) return true;
  job = await getJob();
  if (job.status !== 'running') return true;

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
  let finishedId = null;
  try {
    while (true) {
      const job = await getJob();
      if (!job || (job.status !== 'running' && job.status !== 'waiting_login')) break;
      const recipe = await getRecipe(job.recipeId);
      if (!recipe) { await setJob({ status: 'error', reason: 'Recipe not found.' }); break; }
      if (await step(recipe)) break;
    }
    const job = await getJob();
    if (job && job.status === 'done') finishedId = job.recipeId;
  } catch (e) {
    await setJob({ status: 'error', reason: String((e && e.message) || e) });
  } finally {
    loopActive = false;
  }
  // Finished successfully: save the Excel file automatically.
  if (finishedId) {
    const r = await exportRecipe(finishedId).catch((e) => ({ ok: false, error: String(e && e.message || e) }));
    await setJob({ exported: r.ok ? r.filename : null, exportError: r.ok ? '' : r.error });
  }
}

// ---- Export: the offscreen page builds the .xlsx (it can load the Excel library) ----

const OFFSCREEN_URL = 'offscreen.html';
let creatingOffscreen = null;
async function ensureOffscreen() {
  if (creatingOffscreen) return creatingOffscreen;
  creatingOffscreen = chrome.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: ['BLOBS'],
    justification: 'Build the Excel file for the collected rows'
  }).catch((e) => {
    if (!/already exists|single offscreen/i.test(String((e && e.message) || e))) throw e;
  });
  try { await creatingOffscreen; } finally { creatingOffscreen = null; }
}

const PAGE_ROWS = 2000;
let exportChain = Promise.resolve();

// One export at a time (automatic and manual exports can overlap).
function exportRecipe(recipeId) {
  const run = exportChain.then(() => doExport(recipeId));
  exportChain = run.catch(() => {});
  return run;
}

async function doExport(recipeId) {
  const recipe = await getRecipe(recipeId);
  if (!recipe) return { ok: false, error: 'Recipe not found.' };
  const count = await countRows(recipeId);
  if (!count) return { ok: false, error: 'No rows collected for this recipe yet.' };
  const job = await getJob();
  const headers = job && job.recipeId === recipeId && job.headers && job.headers.length ? job.headers : (recipe.headers || []);
  const send = (msg) => chrome.runtime.sendMessage(Object.assign({ target: 'offscreen' }, msg));

  await ensureOffscreen();
  const begin = await send({ type: 'BUILD_BEGIN', recipe, headers });
  if (!begin || !begin.ok) return { ok: false, error: (begin && begin.error) || 'Excel page did not start.' };
  for (let from = 0; from < count; from += PAGE_ROWS) {
    const rows = await readRange(recipeId, from, Math.min(count, from + PAGE_ROWS));
    const part = await send({ type: 'BUILD_ROWS', rows });
    if (!part || !part.ok) return { ok: false, error: (part && part.error) || 'Excel page lost its data.' };
  }
  const built = await send({ type: 'BUILD_END', count });
  if (!built || !built.ok) return { ok: false, error: (built && built.error) || 'Excel build failed.' };
  await chrome.downloads.download({ url: built.dataUrl, filename: built.filename, saveAs: false });
  return { ok: true, filename: built.filename, rows: built.rows };
}

// ---- Start helpers ---------------------------------------------------------

async function startJob(msg) {
  let recipe = await getRecipe(msg.recipeId);
  if (!recipe) return { ok: false, error: 'Save the recipe first.' };
  const tab = await getTab(msg.tabId);
  if (!tab) return { ok: false, error: 'Open the site tab first.' };

  if (!recipe.startUrl) recipe.startUrl = tab.url;
  if (!recipe.tableSelector) {
    const best = await autoPickTable(tab.id);
    if (!best) return { ok: false, error: 'No table found on this page. Open the page with the table, then Start again.' };
    recipe.tableSelector = best.selector;
    recipe.headers = best.headers;
  }
  if (!recipe.name) {
    recipe.name = (new URL(tab.url).hostname + ' ' + (tab.title || '')).trim().slice(0, 60);
  }
  recipe = await putRecipe(recipe);

  if (!msg.keepExisting) await clearDataset(recipe.id);
  await openDataset(recipe.id);
  await setJob({
    recipeId: recipe.id, status: 'running', tabId: tab.id, page: 1, misses: 0,
    rowsAdded: 0, headers: [], reason: 'Starting…', startedAt: Date.now(),
    exported: null, exportError: ''
  });
  runLoop();
  return { ok: true, recipe };
}

// ---- Messages --------------------------------------------------------------

async function handle(msg) {
  switch (msg.type) {
    case 'STATE': {
      const recipes = await getRecipes();
      const job = await getJob();
      const id = msg.recipeId || (job && job.recipeId);
      const count = id ? await countRows(id) : 0;
      return { ok: true, recipes, job, count };
    }
    case 'DETECT': {
      await ensureInjected(msg.tabId);
      const tables = await runInTab(msg.tabId, () => window.__uscraper.detectTables());
      return { ok: true, tables: tables || [] };
    }
    case 'SAVE_RECIPE': {
      const v = C.validateRecipe(Object.assign({ tableSelector: 'auto' }, msg.recipe));
      if (!v.ok) return { ok: false, error: v.errors.join(' ') };
      const r = await putRecipe(Object.assign({}, msg.recipe, { id: msg.recipe.id || ('r' + Date.now().toString(36)) }));
      return { ok: true, recipe: r };
    }
    case 'DELETE_RECIPE': {
      await chrome.storage.local.set({ recipes: (await getRecipes()).filter((r) => r.id !== msg.recipeId) });
      await clearDataset(msg.recipeId);
      return { ok: true };
    }
    case 'START':
      return startJob(msg);
    case 'RESUME': {
      const job = await getJob();
      if (!job) return { ok: false, error: 'Nothing to resume.' };
      const tab = (msg.tabId && await getTab(msg.tabId)) || await getTab(job.tabId);
      await setJob({ status: 'running', tabId: tab ? tab.id : job.tabId, misses: 0, reason: 'Resuming…' });
      runLoop();
      return { ok: true };
    }
    case 'PAUSE':
      await setJob({ status: 'paused', reason: 'Paused by you.' });
      return { ok: true };
    case 'EXPORT':
      return exportRecipe(msg.recipeId);
    case 'CLEAR':
      await clearDataset(msg.recipeId);
      return { ok: true };
    default:
      return { ok: false, error: 'Unknown message' };
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target === 'offscreen') return false; // offscreen page answers those
  handle(msg).then(sendResponse, (e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
  return true;
});

// Wake-up: if the worker restarted while a job was running, continue it.
chrome.alarms.create(ALARM, { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name !== ALARM) return;
  getJob().then((job) => { if (job && (job.status === 'running' || job.status === 'waiting_login')) runLoop(); });
});
chrome.runtime.onStartup.addListener(() => {
  getJob().then((job) => { if (job && (job.status === 'running' || job.status === 'waiting_login')) runLoop(); });
});
