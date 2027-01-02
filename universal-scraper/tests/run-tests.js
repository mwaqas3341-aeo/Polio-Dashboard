/* Universal Scraper — end-to-end tests.
 * Runs the real background.js, core.js and detect.js against a simulated
 * paginated site in jsdom, with a small mock of the Chrome extension APIs.
 *
 * Setup (outside the repo):  cd /tmp/ut && npm i jsdom@24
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
const PER_PAGE = 120; // 600 rows total; registration numbers repeat (i % 50)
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
    '<tbody>' + (opts.stuck ? rows.join('') : rows.join('')) + '</tbody></table>' +
    '<ul class="pagination"><li class="paginate_button previous"><a href="#">Previous</a></li>' +
    '<li class="paginate_button next' + (last ? ' disabled' : '') + '"><a href="#">Next</a></li></ul>';
}

function makeTab(id, url) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: url || 'https://site.example/list', runScripts: 'outside-only' });
  const tab = { id, url: url || 'https://site.example/list', dom, page: 0, opts: { loggedIn: true, stuck: false } };
  const render = () => {
    dom.window.document.body.innerHTML = siteHtml(tab.page, tab.opts);
    const a = dom.window.document.querySelector('li.next a');
    a.addEventListener('click', (e) => {
      e.preventDefault();
      if (tab.opts.stuck) return;
      if (tab.page < PAGES - 1) setTimeout(() => { tab.page++; render(); }, 30);
    });
  };
  tab.render = render;
  render();
  return tab;
}

// ---- Mock Chrome -----------------------------------------------------------
const store = {};
const tabs = {};
const downloads = [];
let onMessage = null;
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
  tabs: { get: async (id) => { if (!tabs[id]) throw new Error('No tab'); return { id, url: tabs[id].url }; } },
  scripting: {
    executeScript: async ({ target, files, func, args }) => {
      const tab = tabs[target.tabId];
      if (!tab) throw new Error('No tab');
      // Run inside the fake page: its window and document are the globals the helper expects.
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
    lastError: undefined,
    onMessage: { addListener: (fn) => { onMessage = fn; } },
    onStartup: { addListener: () => {} }
  },
  alarms: { create: () => {}, onAlarm: { addListener: () => {} } },
  downloads: { download: async (opts) => { downloads.push(opts); return 1; } }
};
global.chrome = chrome;
global.self = globalThis;
// The Excel library runs in the popup only; load it here the same way the popup does.
vm.runInThisContext(read('lib/xlsx.full.min.js'), { filename: 'lib/xlsx.full.min.js' });
global.XLSX = global.XLSX || global.self.XLSX;
// The worker imports core.js as an ES module; here core is loaded as a classic script
// and the import line is dropped. Everything else runs unchanged.
vm.runInThisContext(read('core.js'), { filename: 'core.js' });
vm.runInThisContext(read('background.js').replace(/^import '\.\/core\.js';/m, ''), { filename: 'background.js' });

const send = (msg) => new Promise((resolve) => {
  const maybe = onMessage(msg, {}, resolve);
  assert.strictEqual(maybe, true, 'listener must keep the channel open');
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

// ---- Tests -----------------------------------------------------------------
const results = [];
async function test(name, fn) {
  try { await fn(); results.push(['PASS', name]); console.log('PASS', name); }
  catch (e) { results.push(['FAIL', name, e.message]); console.log('FAIL', name, '\n   ', e.message); }
}

(async () => {
  const core = global.self.UScraper;
  assert.ok(core && core.buildExportBytes, 'core loaded');

  await test('validateRecipe rejects empty name/selector and bad regex', async () => {
    assert.strictEqual(core.validateRecipe({ name: '', tableSelector: '' }).ok, false);
    assert.strictEqual(core.validateRecipe({ name: 'x', tableSelector: '#t', loginUrlPattern: '([' }).ok, false);
    assert.strictEqual(core.validateRecipe({ name: 'x', tableSelector: '#t', delayMs: 1500 }).ok, true);
  });

  await test('rowKey keeps duplicate cell text at different positions', async () => {
    const a = core.rowKey(1, 0, ['School A', 'REG-1']);
    const b = core.rowKey(1, 1, ['School A', 'REG-1']);
    assert.notStrictEqual(a, b);
    assert.strictEqual(core.rowKey(1, 0, ['School A', 'REG-1']), a, 'same position must give same key (dedupe on re-read)');
  });

  const tab = makeTab(1, 'https://site.example/list');
  tabs[1] = tab;

  // Detect: the helper finds the table and its headers.
  await test('detect finds the visible table with headers and a selector', async () => {
    const res = await send({ type: 'DETECT', tabId: 1 });
    assert.ok(res.ok, res.error);
    assert.strictEqual(res.tables.length, 1);
    assert.strictEqual(res.tables[0].selector, '#t');
    assert.deepStrictEqual(res.tables[0].headers, ['#', 'School', 'Registration', 'Status']);
    assert.strictEqual(res.tables[0].rowCount, PER_PAGE);
  });

  const saved = await send({ type: 'SAVE_RECIPE', recipe: { name: 'Test site', tableSelector: '#t', delayMs: 0, headers: [] } });
  assert.ok(saved.ok, saved.error);
  const RID = saved.recipe.id;

  await test('full run walks every page, keeps duplicates, stops at last page', async () => {
    const r = await send({ type: 'START', recipeId: RID, tabId: 1, keepExisting: false });
    assert.ok(r.ok, r.error);
    await waitFor(async () => (await jobNow()).status !== 'running', 30000, 'job to finish');
    const job = await jobNow();
    assert.strictEqual(job.status, 'done', job.reason);
    assert.strictEqual(job.reason, 'Reached the last page.');
    assert.strictEqual(await countNow(RID), TOTAL, 'every row captured');
    const dupRegs = (await send({ type: 'STATE', recipeId: RID })).count;
    assert.strictEqual(dupRegs, TOTAL);
  });

  await test('export (popup path) writes an xlsx with header + all rows, duplicate regs kept', async () => {
    const meta = await send({ type: 'EXPORT_META', recipeId: RID });
    assert.ok(meta.ok, meta.error);
    assert.strictEqual(meta.count, TOTAL);
    const rows = [];
    for (let from = 0; from < meta.count; from += 250) {
      const part = await send({ type: 'EXPORT_CHUNK', recipeId: RID, from, to: Math.min(meta.count, from + 250) });
      assert.ok(part.ok);
      rows.push(...part.rows);
    }
    assert.strictEqual(rows.length, TOTAL, 'paged reads return every row once');
    const bytes = core.buildExportBytes(global.XLSX, meta.recipe, meta.headers, rows);
    const wb = global.XLSX.read(Buffer.from(bytes), { type: 'buffer' });
    const ws = wb.Sheets[wb.SheetNames[0]];
    const aoa = global.XLSX.utils.sheet_to_json(ws, { header: 1 });
    assert.strictEqual(aoa.length, TOTAL + 1);
    assert.deepStrictEqual(aoa[0].slice(0, 4), ['#', 'School', 'Registration', 'Status']);
    assert.deepStrictEqual(aoa[0].slice(4), ['Page', 'Links', 'Tooltips']);
    assert.strictEqual(aoa[1][2], 'REG-0');
    assert.strictEqual(aoa[51][2], 'REG-0', 'row 52 repeats registration REG-0 and is kept');
    assert.strictEqual(aoa[1][6], 'Valid till 31 March, 2027', 'tooltip column exported');
  });

  await test('login page pauses the job; resume after login completes it', async () => {
    await send({ type: 'CLEAR', recipeId: RID });
    tab.page = 0; tab.render();
    tab.url = 'https://site.example/login';
    await send({ type: 'SAVE_RECIPE', recipe: { id: RID, name: 'Test site', tableSelector: '#t', delayMs: 0, loginUrlPattern: 'login', headers: [] } });
    await send({ type: 'START', recipeId: RID, tabId: 1, keepExisting: false });
    await waitFor(async () => (await jobNow()).status === 'waiting_login', 5000, 'waiting_login');
    assert.strictEqual(await countNow(RID), 0, 'nothing collected while on the login page');
    tab.url = 'https://site.example/list';
    await send({ type: 'RESUME', tabId: 1 });
    await waitFor(async () => (await jobNow()).status !== 'running', 30000, 'finish after resume');
    assert.strictEqual((await jobNow()).status, 'done');
    assert.strictEqual(await countNow(RID), TOTAL);
  });

  await test('login marker missing pauses; adding it resumes', async () => {
    await send({ type: 'CLEAR', recipeId: RID });
    tab.opts.loggedIn = false;
    tab.page = 0;
    tab.render();
    await send({ type: 'SAVE_RECIPE', recipe: { id: RID, name: 'Test site', tableSelector: '#t', delayMs: 0, loginCheckSelector: '#logout', headers: [] } });
    await send({ type: 'START', recipeId: RID, tabId: 1, keepExisting: false });
    await waitFor(async () => (await jobNow()).status === 'waiting_login', 5000, 'waiting_login (marker)');
    tab.opts.loggedIn = true;
    tab.render();
    await send({ type: 'RESUME', tabId: 1 });
    await waitFor(async () => (await jobNow()).status !== 'running', 30000, 'finish');
    assert.strictEqual((await jobNow()).status, 'done');
    assert.strictEqual(await countNow(RID), TOTAL);
  });

  await test('closing the site tab pauses with a clear reason', async () => {
    await send({ type: 'CLEAR', recipeId: RID });
    tabs[2] = makeTab(2, 'https://site.example/list');
    tab.page = 0; tab.render();
    await send({ type: 'SAVE_RECIPE', recipe: { id: RID, name: 'Test site', tableSelector: '#t', delayMs: 0, headers: [] } });
    await send({ type: 'START', recipeId: RID, tabId: 2, keepExisting: false });
    delete tabs[2];
    await waitFor(async () => (await jobNow()).status !== 'running', 10000, 'pause on tab close');
    const job = await jobNow();
    assert.strictEqual(job.status, 'paused');
    assert.match(job.reason, /tab was closed/);
  });

  await test('re-run with "keep rows" does not duplicate rows (re-read dedupes)', async () => {
    await send({ type: 'CLEAR', recipeId: RID });
    tabs[1] = tab;
    tab.page = 0; tab.render();
    await send({ type: 'SAVE_RECIPE', recipe: { id: RID, name: 'Test site', tableSelector: '#t', delayMs: 0, headers: [] } });
    await send({ type: 'START', recipeId: RID, tabId: 1, keepExisting: false });
    await waitFor(async () => (await jobNow()).status !== 'running', 30000, 'first run');
    tab.page = 0; tab.render();
    await send({ type: 'START', recipeId: RID, tabId: 1, keepExisting: true });
    await waitFor(async () => (await jobNow()).status !== 'running', 30000, 'second run');
    assert.strictEqual(await countNow(RID), TOTAL, 'second pass adds nothing');
  });

  await test('a Next click that does not change the table ends the job cleanly', async () => {
    await send({ type: 'CLEAR', recipeId: RID });
    tab.page = 0; tab.opts.stuck = true; tab.render();
    await send({ type: 'SAVE_RECIPE', recipe: { id: RID, name: 'Test site', tableSelector: '#t', delayMs: 0, headers: [] } });
    await send({ type: 'START', recipeId: RID, tabId: 1, keepExisting: false });
    await waitFor(async () => (await jobNow()).status !== 'running', 40000, 'stuck detection');
    const job = await jobNow();
    assert.strictEqual(job.status, 'done');
    assert.match(job.reason, /did not change/);
    assert.strictEqual(await countNow(RID), PER_PAGE, 'first page kept');
    tab.opts.stuck = false; tab.page = 0; tab.render();
  });

  await test('selector that matches nothing errors after retries', async () => {
    await send({ type: 'CLEAR', recipeId: RID });
    await send({ type: 'SAVE_RECIPE', recipe: { id: RID, name: 'Test site', tableSelector: '#nope', delayMs: 0, headers: [] } });
    await send({ type: 'START', recipeId: RID, tabId: 1, keepExisting: false });
    await waitFor(async () => (await jobNow()).status !== 'running', 30000, 'error');
    const job = await jobNow();
    assert.strictEqual(job.status, 'error');
    assert.match(job.reason, /table not found/);
  });

  await test('worker no longer imports the Excel library at runtime', async () => {
    const src = read('background.js');
    assert.ok(!/importScripts\(/.test(src), 'no importScripts in worker');
    assert.ok(!/XLSX/.test(src), 'no Excel library reference in worker');
  });

  const failed = results.filter((r) => r[0] === 'FAIL');
  console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed');
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
