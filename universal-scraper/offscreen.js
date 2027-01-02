/* Universal Scraper — offscreen export page.
 * Builds the .xlsx file. An offscreen document can only use the runtime API
 * (no storage), so the service worker sends the rows in pages:
 *   BUILD_BEGIN -> BUILD_ROWS (many times) -> BUILD_END (returns the file).
 */
(function () {
  'use strict';
  const C = self.UScraper;
  let session = null;

  const fail = (sendResponse, e) => sendResponse({ ok: false, error: String((e && e.message) || e) });

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || msg.target !== 'offscreen') return false;
    try {
      switch (msg.type) {
        case 'BUILD_BEGIN':
          session = { recipe: msg.recipe, headers: msg.headers || [], rows: [] };
          sendResponse({ ok: true });
          return false;
        case 'BUILD_ROWS':
          if (!session) throw new Error('No export in progress.');
          for (const r of msg.rows || []) session.rows.push(r);
          sendResponse({ ok: true, total: session.rows.length });
          return false;
        case 'BUILD_END': {
          if (!session) throw new Error('No export in progress.');
          const s = session;
          session = null;
          if (s.rows.length !== msg.count) {
            throw new Error('Expected ' + msg.count + ' rows but received ' + s.rows.length + '.');
          }
          const b64 = XLSX.write(C.buildWorkbook(XLSX, s.recipe, s.headers, s.rows), { bookType: 'xlsx', type: 'base64' });
          const safe = (s.recipe.name || 'export').replace(/[^\w.-]+/g, '_').slice(0, 60);
          sendResponse({
            ok: true,
            rows: s.rows.length,
            filename: 'uscraper/' + safe + '_' + new Date().toISOString().slice(0, 10) + '.xlsx',
            dataUrl: 'data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,' + b64
          });
          return false;
        }
        default:
          return false;
      }
    } catch (e) {
      session = null;
      fail(sendResponse, e);
      return false;
    }
  });
})();
