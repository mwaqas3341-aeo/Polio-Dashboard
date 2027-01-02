/* Universal Table Scraper — popup controller. */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  let recipes = [];
  let chosenHeaders = [];
  let activeRecipeId = null;

  const send = (msg) => new Promise((resolve) => chrome.runtime.sendMessage(msg, (res) => {
    if (chrome.runtime.lastError) return resolve({ ok: false, error: chrome.runtime.lastError.message });
    resolve(res || { ok: false, error: 'No response' });
  }));

  const activeTab = async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0];

  function setStatus(text, kind) {
    const el = $('status');
    el.textContent = text;
    el.className = 'status' + (kind ? ' ' + kind : '');
  }

  // Ask for access to one site at a time, from a user click.
  async function ensureSiteAccess(tab) {
    if (!tab || !/^https?:/.test(tab.url || '')) throw new Error('Open the website in this tab first.');
    const origin = new URL(tab.url).origin + '/*';
    const granted = await chrome.permissions.request({ origins: [origin] });
    if (!granted) throw new Error('Site access was not granted. Click Start again and allow it.');
    return origin;
  }

  function formRecipe() {
    return {
      id: activeRecipeId || undefined,
      name: $('name').value.trim(),
      tableSelector: $('tableSelector').value.trim(),
      nextSelector: $('nextSelector').value.trim(),
      loginCheckSelector: $('loginCheckSelector').value.trim(),
      loginUrlPattern: $('loginUrlPattern').value.trim(),
      delayMs: $('delayMs').value === '' ? 1500 : Number($('delayMs').value),
      headers: chosenHeaders
    };
  }

  function fillForm(r) {
    activeRecipeId = r ? r.id : null;
    $('name').value = r ? r.name || '' : '';
    $('tableSelector').value = r ? r.tableSelector || '' : '';
    $('nextSelector').value = r ? r.nextSelector || '' : '';
    $('loginCheckSelector').value = r ? r.loginCheckSelector || '' : '';
    $('loginUrlPattern').value = r ? r.loginUrlPattern || '' : '';
    $('delayMs').value = r && r.delayMs !== undefined ? r.delayMs : 1500;
    chosenHeaders = r ? r.headers || [] : [];
  }

  function renderRecipes(selectedId) {
    const sel = $('recipe-select');
    sel.innerHTML = '';
    const blank = document.createElement('option');
    blank.value = ''; blank.textContent = '— new recipe —';
    sel.appendChild(blank);
    for (const r of recipes) {
      const o = document.createElement('option');
      o.value = r.id; o.textContent = r.name;
      sel.appendChild(o);
    }
    sel.value = selectedId || '';
  }

  async function refresh() {
    const res = await send({ type: 'STATE', recipeId: activeRecipeId });
    if (!res.ok) return;
    recipes = res.recipes;
    if (activeRecipeId && !recipes.find((r) => r.id === activeRecipeId)) activeRecipeId = null;
    renderRecipes(activeRecipeId);
    const job = res.job;
    $('count').textContent = res.count ? res.count.toLocaleString() + ' rows collected for the selected recipe' : '';
    if (job && job.status) {
      const page = job.page ? ' · page ' + job.page : '';
      const label = { running: 'Collecting', paused: 'Paused', waiting_login: 'Waiting for login', done: 'Finished', error: 'Error' }[job.status] || job.status;
      const kind = job.status === 'error' ? 'err' : (job.status === 'waiting_login' || job.status === 'paused' ? 'warn' : '');
      setStatus(label + page + (job.reason ? ' — ' + job.reason : ''), kind);
    }
  }

  $('detect').addEventListener('click', async () => {
    try {
      const tab = await activeTab();
      await ensureSiteAccess(tab);
      setStatus('Looking for tables…');
      const res = await send({ type: 'DETECT', tabId: tab.id });
      const box = $('candidates');
      box.innerHTML = '';
      if (!res.ok || !res.tables.length) {
        setStatus(res.error || 'No visible tables found. Log in, open the list page, then try again.', 'warn');
        return;
      }
      res.tables.forEach((t, i) => {
        const label = document.createElement('label');
        label.className = 'cand';
        const input = document.createElement('input');
        input.type = 'radio'; input.name = 'cand'; input.value = i;
        input.addEventListener('change', () => {
          $('tableSelector').value = t.selector;
          chosenHeaders = t.headers;
        });
        label.appendChild(input);
        label.appendChild(document.createTextNode(' Table ' + (i + 1) + ' · ' + t.rowCount + ' rows'));
        const small = document.createElement('small');
        small.textContent = (t.headers.join(' | ') || '(no headers)').slice(0, 160);
        label.appendChild(small);
        const prev = document.createElement('small');
        prev.textContent = t.preview.join('  /  ').slice(0, 160);
        label.appendChild(prev);
        box.appendChild(label);
      });
      setStatus('Pick the table that holds your data.');
    } catch (e) {
      setStatus(String(e.message || e), 'err');
    }
  });

  $('recipe-select').addEventListener('change', () => {
    const id = $('recipe-select').value;
    fillForm(recipes.find((r) => r.id === id) || null);
    refresh();
  });

  $('recipe-delete').addEventListener('click', async () => {
    if (!activeRecipeId) return;
    if (!confirm('Delete this recipe and its collected rows?')) return;
    await send({ type: 'DELETE_RECIPE', recipeId: activeRecipeId });
    fillForm(null);
    refresh();
  });

  $('save').addEventListener('click', async () => {
    const res = await send({ type: 'SAVE_RECIPE', recipe: formRecipe() });
    if (!res.ok) return setStatus(res.error, 'err');
    activeRecipeId = res.recipe.id;
    setStatus('Recipe saved.');
    refresh();
  });

  $('start').addEventListener('click', async () => {
    try {
      const tab = await activeTab();
      await ensureSiteAccess(tab);
      const saved = await send({ type: 'SAVE_RECIPE', recipe: formRecipe() });
      if (!saved.ok) return setStatus(saved.error, 'err');
      activeRecipeId = saved.recipe.id;
      const res = await send({ type: 'START', recipeId: saved.recipe.id, tabId: tab.id, keepExisting: $('keepExisting').checked });
      if (!res.ok) return setStatus(res.error, 'err');
      setStatus('Started. You can switch tabs or close this popup.');
      refresh();
    } catch (e) {
      setStatus(String(e.message || e), 'err');
    }
  });

  $('pause').addEventListener('click', async () => { await send({ type: 'PAUSE' }); refresh(); });

  $('resume').addEventListener('click', async () => {
    const tab = await activeTab();
    const res = await send({ type: 'RESUME', tabId: tab && tab.id });
    if (!res.ok) return setStatus(res.error, 'err');
    refresh();
  });

  $('export').addEventListener('click', async () => {
    if (!activeRecipeId) return setStatus('Select a recipe first.', 'warn');
    try {
      setStatus('Preparing export…');
      const meta = await send({ type: 'EXPORT_META', recipeId: activeRecipeId });
      if (!meta.ok) return setStatus(meta.error, 'warn');
      if (!meta.count) return setStatus('No rows collected for this recipe yet.', 'warn');
      const rows = [];
      const PAGE = 5000;
      for (let from = 0; from < meta.count; from += PAGE) {
        const to = Math.min(meta.count, from + PAGE);
        const part = await send({ type: 'EXPORT_CHUNK', recipeId: activeRecipeId, from, to });
        if (!part.ok) return setStatus(part.error, 'err');
        for (const r of part.rows) rows.push(r);
        setStatus('Reading rows ' + to.toLocaleString() + ' / ' + meta.count.toLocaleString() + '…');
      }
      setStatus('Building Excel…');
      const bytes = UScraper.buildExportBytes(XLSX, meta.recipe, meta.headers, rows);
      const blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const url = URL.createObjectURL(blob);
      const safe = (meta.recipe.name || 'export').replace(/[^\w.-]+/g, '_').slice(0, 60);
      const filename = 'uscraper_' + safe + '_' + new Date().toISOString().slice(0, 10) + '.xlsx';
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      setStatus('Saved ' + rows.length.toLocaleString() + ' rows as ' + filename + ' (check your Downloads).');
    } catch (e) {
      setStatus('Export failed: ' + String((e && e.message) || e), 'err');
    }
  });

  $('clear').addEventListener('click', async () => {
    if (!activeRecipeId) return setStatus('Select a recipe first.', 'warn');
    if (!confirm('Delete all collected rows for this recipe?')) return;
    await send({ type: 'CLEAR', recipeId: activeRecipeId });
    refresh();
  });

  (async () => {
    await refresh();
    setInterval(refresh, 2000);
  })();
})();
