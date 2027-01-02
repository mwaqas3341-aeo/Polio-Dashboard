/* Universal Table Scraper — end-to-end tests (automatic mode).
 * Runs the real background.js, core.js, detect.js and offscreen.js against a
 * simulated paginated site in jsdom, with a small mock of the Chrome APIs.
 *
 * Setup (outside the repo):  cd /tmp/ut && npm init -y && npm i jsdom@24
 * Run:                       NODE_PATH=/tmp/ut/node_modules node universal-scraper/tests/run-tests.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');
const { JSDOM } = require('jsdom');

const ROOT = path.resolve(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

// ---- Fake site -------------------------------------------------------------
const PAGES = 5;
const PER_PAGE = 120; // 600 rows; registration numbers repeat (i % 50)
const TOTAL = PAGES * PER_PAGE;

function siteHtml(page, opts) {
  const rows = [];
  for (let k = 0; k < PER_PAGE; k++) {
    const i = page * PER_PAGE + k;
    rows.push('<tr><td>' + (i + 1) + '</td><td>School ' + i + '</td><td>REG-' + (i % 50) +
      '</td><td><span title="Valid till 31 March, 2027">e-License</span></td></tr>');
  }
  const last = page === PAGES - 1;
  return (opts.loggedIn ? '<div id="logout">Logout</div>' : '') +
    '<table id="t"><thead><tr><th>#</th><th>School</th><th>Registration</th><th>Status</th></tr></thead>' +
    '<tbody>' + rows.join('') + '</tbody></table>' +
    '<table id="small"><tbody><tr><td>a</td></tr></tbody></table>' +
    '<ul class="pagination"><li class="paginate_button previous"><a href="#">Previous</a></li>' +
    '<li class="paginate_button next' + (last ? ' disabled' : '') + '"><a href="#">Next</a></li></ul>';
}

function makeTab(id, url) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: url || 'https://site.example/list', runScripts: 'outside-only' });
  const tab = { id, url: url || 'https://site.example/list', title: 'Site list', dom, page: 0, opts: { loggedIn: true, stuck: false } };
  tab.render = () => {
    dom.window.document.body.innerHTML = siteHtml(tab.page, tab.opts);
    const a = dom.window.document.querySelector('li.next a');
    a.addEventListener('click', (e) => {
      e.preventDefault();
      if (tab.opts.stuck) return;
      if (tab.page < PAGES - 1) setTimeout(() => { tab.page++; tab.render(); }, 30);
    });
  };
  tab.render();
  return tab;
}

// ---- Mock Chrome -----------------------------------------------------------
const store = {};
const tabs = {};
let nextTabId = 100;
const downloads = [];
const listeners = [];
let offscreenLoaded = false;

const chrome = {
  storage: {
    local: {
      get: async (keys) => {
        const out = {};
        const list = keys == null ? Object.keys(store) : (Array.isArray(keys) ? keys : [keys]);
        for (const k of list) if (k in store) out[k] = JSON.parse(JSON.stringify(store[k]));
        return out;
      },
      set: async (obj) => { for (const k of Object.keys(obj)) store[k] = JSON.parse(JSON.stringify(obj[k])); },
      remove: async (keys) => { for (const k of [].concat(keys)) delete store[k]; }
    }
  },
  tabs: {
    get: async (id) => { if (!tabs[id]) throw new Error('No tab'); return { id, url: tabs[id].url, title: tabs[id].title }; },
    create: async ({ url }) => {
      const id = ++nextTabId;
      tabs[id] = makeTab(id, url);
      return { id, url };
    }
  },
  scripting: {
    executeScript: async ({ target, files, func, args }) => {
      const tab = tabs[target.tabId];
      if (!tab) throw new Error('No tab');
      global.window = tab.dom.window;
      global.document = tab.dom.window.document;
      if (files) {
        tab.dom.window.eval(read(files[0]));
        return [{ result: undefined }];
      }
      const result = func.apply(null, args || []);
      return [{ result: JSON.parse(JSON.stringify(result === undefined ? null : result)) }];
    }
  },
  runtime: {
    onMessage: { addListener: (fn) => { listeners.push(fn); } },
    onStartup: { addListener: () => {} },
    // Delivers to every extension page except the sender. First response wins.
    sendMessage: (msg, cb) => new Promise((resolve) => {
      let done = false;
      const reply = (res) => { if (!done) { done = true; resolve(res); if (cb) cb(res); } };
      for (const l of listeners) l(msg, {}, reply);
      if (!listeners.length) reply(undefined);
    })
  },
  alarms: { create: () => {}, onAlarm: { addListener: () => {} } },
  downloads: { download: async (opts) => { downloads.push(opts); return 1; } },
  offscreen: {
    createDocument: async () => {
      if (offscreenLoaded) throw new Error('Only a single offscreen document may be created.');
      offscreenLoaded = true;
      // Real offscreen documents expose only chrome.runtime (no storage, no tabs).
      // Run them in their own sandbox with exactly that, so storage access fails as it does in Chrome.
      const offChrome = { runtime: chrome.runtime };
      const sandbox = { chrome: offChrome, self: {}, console, Buffer, TextEncoder, TextDecoder, URL };
      vm.createContext(sandbox);
      vm.runInContext(read('lib/xlsx.full.min.js'), sandbox, { filename: 'lib/xlsx.full.min.js' });
      vm.runInContext(read('core.js'), sandbox, { filename: 'core.js' });
      vm.runInContext(read('offscreen.js'), sandbox, { filename: 'offscreen.js' });
    }
  }
};
global.chrome = chrome;
global.self = globalThis;
global.__uscraperLoginPollMs = 50; // fast login polling for tests

// The Excel library is loaded by the offscreen page. Load it here too, for the tests' own checks.
vm.runInThisContext(read('lib/xlsx.full.min.js'), { filename: 'lib/xlsx.full.min.js' });
global.XLSX = global.XLSX || global.self.XLSX;
vm.runInThisContext(read('core.js'), { filename: 'core.js' });
// The worker imports core.js as an ES module; here the import line is dropped instead.
vm.runInThisContext(read('background.js').replace(/^import '\.\/core\.js';/m, ''), { filename: 'background.js' });
offscreenLoaded = false; // the first export will load it, as Chrome does

// Tab 1: the site tab the user has open.
tabs[1] = makeTab(1, 'https://site.example/list');

const send = (msg) => new Promise((resolve) => {
  const maybe = listeners[0](msg, {}, resolve);
  assert.strictEqual(maybe, true, 'background must keep the channel open');
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(pred, timeoutMs, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (await pred()) return;
    await sleep(100);
  }
  throw new Error('Timed out waiting for: ' + label);
}
const jobNow = async () => (await send({ type: 'STATE' })).job;
const countNow = async (id) => (await send({ type: 'STATE', recipeId: id })).count;
const recipeNow = async (id) => (await send({ type: 'STATE' })).recipes.find((r) => r.id === id);
const finished = async () => (await jobNow()).status !== 'running' && (await jobNow()).status !== 'waiting_login';

// ---- Tests -----------------------------------------------------------------
const results = [];
async function test(name, fn) {
  try { await fn(); results.push(['PASS', name]); console.log('PASS', name); }
  catch (e) { results.push(['FAIL', name, e.message]); console.log('FAIL', name, '\n   ', e.message); }
}

(async () => {
  const core = global.self.UScraper;

  await test('validateRecipe rejects empty name / bad regex / bad delay', async () => {
    assert.strictEqual(core.validateRecipe({ name: '', tableSelector: '#t' }).ok, false);
    assert.strictEqual(core.validateRecipe({ name: 'x', tableSelector: '#t', loginUrlPattern: '([' }).ok, false);
    assert.strictEqual(core.validateRecipe({ name: 'x', tableSelector: '#t', delayMs: -1 }).ok, false);
    assert.strictEqual(core.validateRecipe({ name: 'x', tableSelector: '#t', delayMs: 1500 }).ok, true);
  });

  await test('rowKey keeps duplicate cell text at different positions', async () => {
    const a = core.rowKey(1, 0, ['School A', 'REG-1']);
    assert.notStrictEqual(a, core.rowKey(1, 1, ['School A', 'REG-1']));
    assert.strictEqual(core.rowKey(1, 0, ['School A', 'REG-1']), a, 'same position gives the same key');
  });

  await test('detect lists tables with headers (the helper still works)', async () => {
    const res = await send({ type: 'DETECT', tabId: 1 });
    assert.ok(res.ok, res.error);
    assert.ok(res.tables.find((t) => t.selector === '#t'));
    assert.deepStrictEqual(res.tables.find((t) => t.selector === '#t').headers, ['#', 'School', 'Registration', 'Status']);
  });

  await test('AUTOMATIC: Start with no table chosen finds the largest table, walks every page, saves Excel by itself', async () => {
    downloads.length = 0;
    const saved = await send({ type: 'SAVE_RECIPE', recipe: { name: 'Auto site', delayMs: 0, headers: [] } });
    assert.ok(saved.ok, saved.error);
    const RID = saved.recipe.id;
    const r = await send({ type: 'START', recipeId: RID, tabId: 1, keepExisting: false });
    assert.ok(r.ok, r.error);
    await waitFor(finished, 30000, 'job to finish');
    const job = await jobNow();
    assert.strictEqual(job.status, 'done', job.reason);
    assert.strictEqual(job.reason, 'Reached the last page.');
    assert.strictEqual(await countNow(RID), TOTAL);
    assert.strictEqual((await recipeNow(RID)).tableSelector, '#t', 'largest table was picked');
    // Automatic Excel save
    await waitFor(async () => downloads.length === 1, 5000, 'automatic export download');
    assert.match(downloads[0].filename, /^uscraper\/Auto_site_/);
    assert.ok(downloads[0].url.startsWith('data:application/vnd.openxmlformats'));
    const job2 = await jobNow();
    assert.match(job2.exported, /^uscraper\/Auto_site_/);
  });

  // Reuse the saved recipe for the remaining tests.
  const RID = (await send({ type: 'STATE' })).recipes.find((r) => r.name === 'Auto site').id;

  await test('Save Excel now (manual button) writes a readable xlsx with every row and duplicates kept', async () => {
    downloads.length = 0;
    const res = await send({ type: 'EXPORT', recipeId: RID });
    assert.ok(res.ok, res.error);
    assert.strictEqual(downloads.length, 1);
    const b64 = downloads[0].url.split(',')[1];
    const wb = global.XLSX.read(b64, { type: 'base64' });
    const aoa = global.XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 });
    assert.strictEqual(aoa.length, TOTAL + 1);
    assert.deepStrictEqual(aoa[0].slice(0, 4), ['#', 'School', 'Registration', 'Status']);
    assert.deepStrictEqual(aoa[0].slice(4), ['Page', 'Links', 'Tooltips']);
    assert.strictEqual(aoa[1][2], 'REG-0');
    assert.strictEqual(aoa[51][2], 'REG-0', 'row 52 repeats REG-0 and is kept');
    assert.strictEqual(aoa[1][6], 'Valid till 31 March, 2027');
  });

  await test('AUTOMATIC: login page pauses, then continues by itself once logged in (no Resume press)', async () => {
    await send({ type: 'CLEAR', recipeId: RID });
    tabs[1].page = 0; tabs[1].render();
    await send({ type: 'SAVE_RECIPE', recipe: { id: RID, name: 'Auto site', tableSelector: '#t', delayMs: 0, loginUrlPattern: 'login', headers: [] } });
    tabs[1].url = 'https://site.example/login';
    await send({ type: 'START', recipeId: RID, tabId: 1, keepExisting: false });
    await waitFor(async () => (await jobNow()).status === 'waiting_login', 5000, 'waiting_login');
    assert.strictEqual(await countNow(RID), 0, 'nothing collected on the login page');
    await sleep(300);
    assert.strictEqual((await jobNow()).status, 'waiting_login', 'still waiting while not logged in');
    tabs[1].url = 'https://site.example/list';
    await waitFor(finished, 30000, 'finish by itself');
    assert.strictEqual((await jobNow()).status, 'done');
    assert.strictEqual(await countNow(RID), TOTAL);
  });

  await test('AUTOMATIC: login marker missing waits; continues when it appears', async () => {
    await send({ type: 'CLEAR', recipeId: RID });
    tabs[1].opts.loggedIn = false; tabs[1].page = 0; tabs[1].render();
    await send({ type: 'SAVE_RECIPE', recipe: { id: RID, name: 'Auto site', tableSelector: '#t', delayMs: 0, loginCheckSelector: '#logout', headers: [] } });
    tabs[1].url = 'https://site.example/list';
    await send({ type: 'START', recipeId: RID, tabId: 1, keepExisting: false });
    await waitFor(async () => (await jobNow()).status === 'waiting_login', 5000, 'waiting_login (marker)');
    tabs[1].opts.loggedIn = true; tabs[1].render();
    await waitFor(finished, 30000, 'finish by itself');
    assert.strictEqual((await jobNow()).status, 'done');
    assert.strictEqual(await countNow(RID), TOTAL);
  });

  await test('AUTOMATIC: closed site tab is reopened and collection continues', async () => {
    await send({ type: 'CLEAR', recipeId: RID });
    tabs[1].opts.loggedIn = true; tabs[1].page = 0; tabs[1].render();
    await send({ type: 'SAVE_RECIPE', recipe: { id: RID, name: 'Auto site', tableSelector: '#t', delayMs: 0, headers: [] } });
    await send({ type: 'START', recipeId: RID, tabId: 1, keepExisting: false });
    delete tabs[1];
    try {
      await waitFor(finished, 30000, 'finish after reopen');
      const job = await jobNow();
      assert.strictEqual(job.status, 'done', job.reason);
      assert.strictEqual(await countNow(RID), TOTAL, 'all rows collected after the tab was reopened');
    } finally {
      tabs[1] = makeTab(1, 'https://site.example/list');
    }
  });

  await test('re-run with "keep rows" does not duplicate rows', async () => {
    await send({ type: 'CLEAR', recipeId: RID });
    tabs[1].page = 0; tabs[1].render();
    await send({ type: 'SAVE_RECIPE', recipe: { id: RID, name: 'Auto site', tableSelector: '#t', delayMs: 0, headers: [] } });
    await send({ type: 'START', recipeId: RID, tabId: 1, keepExisting: false });
    await waitFor(finished, 30000, 'first run');
    tabs[1].page = 0; tabs[1].render();
    await send({ type: 'START', recipeId: RID, tabId: 1, keepExisting: true });
    await waitFor(finished, 30000, 'second run');
    assert.strictEqual(await countNow(RID), TOTAL);
  });

  await test('a Next click that does not change the table ends the job cleanly', async () => {
    await send({ type: 'CLEAR', recipeId: RID });
    tabs[1].page = 0; tabs[1].opts.stuck = true; tabs[1].render();
    await send({ type: 'SAVE_RECIPE', recipe: { id: RID, name: 'Auto site', tableSelector: '#t', delayMs: 0, headers: [] } });
    await send({ type: 'START', recipeId: RID, tabId: 1, keepExisting: false });
    await waitFor(finished, 40000, 'stuck detection');
    const job = await jobNow();
    assert.strictEqual(job.status, 'done');
    assert.match(job.reason, /did not change/);
    assert.strictEqual(await countNow(RID), PER_PAGE);
    tabs[1].opts.stuck = false; tabs[1].page = 0; tabs[1].render();
  });

  await test('a selector that matches nothing errors after retries, with a clear message', async () => {
    await send({ type: 'CLEAR', recipeId: RID });
    await send({ type: 'SAVE_RECIPE', recipe: { id: RID, name: 'Auto site', tableSelector: '#nope', delayMs: 0, headers: [] } });
    await send({ type: 'START', recipeId: RID, tabId: 1, keepExisting: false });
    await waitFor(finished, 30000, 'error');
    const job = await jobNow();
    assert.strictEqual(job.status, 'error');
    assert.match(job.reason, /table not found/);
  });

  await test('offscreen page never touches chrome.storage (it only has runtime)', async () => {
    assert.ok(!/chrome\.storage/.test(read('offscreen.js')));
  });

  await test('worker does not reference the Excel library (export happens in the offscreen page)', async () => {
    const src = read('background.js');
    assert.ok(!/importScripts\(/.test(src));
    assert.ok(!/XLSX/.test(src));
  });

  const failed = results.filter((r) => r[0] === 'FAIL');
  console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed');
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
