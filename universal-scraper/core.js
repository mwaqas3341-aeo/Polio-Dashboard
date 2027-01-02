/* Universal Scraper — shared core (no Chrome APIs).
 * Loaded by the service worker (ES module import), the popup (<script>), and the test harness.
 * Exposes self.UScraper.
 */
(function (root) {
  'use strict';

  const CHUNK_SIZE = 500;
  const norm = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();

  function validateRecipe(r) {
    const errors = [];
    if (!r || !norm(r.name)) errors.push('Recipe name is required.');
    if (!r || !norm(r.tableSelector)) errors.push('Table selector is required (use "Detect tables").');
    if (r && r.loginUrlPattern) {
      try { new RegExp(r.loginUrlPattern, 'i'); } catch (e) { errors.push('Login URL pattern is not a valid regular expression.'); }
    }
    if (r && r.delayMs !== undefined && r.delayMs !== '') {
      const d = Number(r.delayMs);
      if (!(d >= 0 && d <= 60000)) errors.push('Delay must be between 0 and 60000 ms.');
    }
    return { ok: errors.length === 0, errors };
  }

  // Position-based key: page + row position + cell text. Genuine duplicates
  // (same registration number, same name) stay, because they sit at different
  // positions. Re-reading the same page after a resume produces the same keys,
  // so nothing is stored twice.
  function rowKey(page, index, cells) {
    return page + '|' + index + '|' + cells.map(norm).join('\u241f');
  }

  // Make header names unique for Excel: "Name", "Name (2)", ...
  function uniqueHeaders(headers, width) {
    const seen = new Map();
    const out = [];
    for (let i = 0; i < width; i++) {
      let h = norm(headers[i]) || ('Column ' + (i + 1));
      const n = (seen.get(h) || 0) + 1;
      seen.set(h, n);
      out.push(n === 1 ? h : h + ' (' + n + ')');
    }
    return out;
  }

  // Turn stored rows into an array-of-arrays for one sheet.
  function toSheetRows(headers, rows) {
    const width = Math.max(headers.length, ...rows.map((r) => r.c.length), 1);
    const head = uniqueHeaders(headers, width).concat(['Page', 'Links', 'Tooltips']);
    const out = [head];
    for (const r of rows) {
      const cells = r.c.slice();
      while (cells.length < width) cells.push('');
      out.push(cells.concat([r.p, (r.l || []).join(' '), (r.t || []).join(' | ')]));
    }
    return out;
  }

  function buildWorkbook(XLSX, recipe, headers, rows) {
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet(toSheetRows(headers || [], rows));
    const name = norm(recipe && recipe.name).replace(/[\\/?*\[\]:]/g, ' ').slice(0, 31) || 'Data';
    XLSX.utils.book_append_sheet(wb, ws, name);
    return wb;
  }

  // Returns the .xlsx file bytes. Runs in the popup (an extension page), not in
  // the service worker, which cannot import the Excel library after startup.
  function buildExportBytes(XLSX, recipe, headers, rows) {
    return XLSX.write(buildWorkbook(XLSX, recipe, headers, rows), { bookType: 'xlsx', type: 'array' });
  }

  const chunkKey = (id, i) => 'rows:' + id + ':' + i;
  const metaKey = (id) => 'ds:' + id;

  root.UScraper = { CHUNK_SIZE, norm, validateRecipe, rowKey, uniqueHeaders, toSheetRows, buildWorkbook, buildExportBytes, chunkKey, metaKey };
})(typeof self !== 'undefined' ? self : globalThis);
