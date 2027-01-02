/* Universal Scraper — offscreen export page.
 * Builds the .xlsx file for a recipe from the rows stored by the service worker.
 * An offscreen page can load the Excel library; the service worker cannot.
 */
(function () {
  'use strict';
  const C = self.UScraper;
  const PAGE = 2000;

  async function readAll(recipeId, count) {
    const rows = [];
    const chunk = C.CHUNK_SIZE;
    for (let from = 0; from < count; from += PAGE) {
      const to = Math.min(count, from + PAGE);
      const first = Math.floor(from / chunk);
      const last = Math.floor((to - 1) / chunk);
      for (let ci = first; ci <= last; ci++) {
        const key = C.chunkKey(recipeId, ci);
        const part = (await chrome.storage.local.get(key))[key] || [];
        const base = ci * chunk;
        for (let j = 0; j < part.length; j++) {
          const g = base + j;
          if (g >= from && g < to) rows.push(part[j]);
        }
      }
    }
    return rows;
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || msg.target !== 'offscreen' || msg.type !== 'BUILD_EXPORT') return false;
    (async () => {
      try {
        const rows = await readAll(msg.recipeId, msg.count);
        if (rows.length !== msg.count) throw new Error('Stored rows (' + rows.length + ') do not match the count (' + msg.count + ').');
        const b64 = XLSX.write(C.buildWorkbook(XLSX, msg.recipe, msg.headers, rows), { bookType: 'xlsx', type: 'base64' });
        const safe = (msg.recipe.name || 'export').replace(/[^\w.-]+/g, '_').slice(0, 60);
        const filename = 'uscraper/' + safe + '_' + new Date().toISOString().slice(0, 10) + '.xlsx';
        sendResponse({
          ok: true,
          filename,
          dataUrl: 'data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,' + b64
        });
      } catch (e) {
        sendResponse({ ok: false, error: String((e && e.message) || e) });
      }
    })();
    return true;
  });
})();
