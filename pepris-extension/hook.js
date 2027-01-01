/* PEPRIS Exporter — page-world network observer.
 * Runs in the MAIN world so it can observe the page's own fetch/XHR calls,
 * including DataTables JSON and certificate PDF downloads. It only observes
 * and clones responses; it never modifies requests or responses.
 */
(() => {
  'use strict';
  const MAX_CAPTURE = 5 * 1024 * 1024; // 5 MB per response
  const emit = (payload) => {
    try {
      window.postMessage({ __peprisExt: true, kind: 'network', payload }, '*');
    } catch (_) { /* ignore */ }
  };

  const toBase64 = (buffer) => {
    const bytes = new Uint8Array(buffer);
    let out = '';
    const step = 0x8000;
    for (let i = 0; i < bytes.length; i += step) {
      out += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
    }
    return btoa(out);
  };

  const isPdf = (buffer) => {
    const b = new Uint8Array(buffer, 0, Math.min(5, buffer.byteLength));
    return b.length >= 4 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46;
  };

  const looksJson = (text) => {
    const s = text.trimStart();
    return (s.startsWith('{') || s.startsWith('[')) && s.length < MAX_CAPTURE;
  };

  // --- fetch ---------------------------------------------------------------
  const originalFetch = window.fetch;
  if (typeof originalFetch === 'function') {
    window.fetch = function (...args) {
      const input = args[0];
      const init = args[1] || {};
      const url = typeof input === 'string' ? input : (input && input.url) || String(input);
      const method = (init.method || (input && input.method) || 'GET').toUpperCase();
      let body = init.body || null;
      if (body && typeof body !== 'string') body = '[binary]';

      return originalFetch.apply(this, args).then((res) => {
        try {
          const ct = res.headers.get('content-type') || '';
          const clone = res.clone();
          const base = { url, method, body, status: res.status, contentType: ct };
          if (ct.toLowerCase().includes('pdf')) {
            clone.arrayBuffer().then((buf) => {
              emit({ ...base, size: buf.byteLength, pdf: buf.byteLength <= MAX_CAPTURE ? toBase64(buf) : null });
            }).catch(() => emit(base));
          } else if (/json|javascript/i.test(ct)) {
            clone.text().then((txt) => {
              emit({ ...base, size: txt.length, text: txt.length <= MAX_CAPTURE ? txt : null });
            }).catch(() => emit(base));
          } else {
            emit(base);
          }
        } catch (_) { /* ignore */ }
        return res;
      });
    };
  }

  // --- XMLHttpRequest ------------------------------------------------------
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__peprisMeta = { method: String(method).toUpperCase(), url: String(url) };
    return origOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (body) {
    const meta = this.__peprisMeta || { method: 'GET', url: '' };
    const reqBody = typeof body === 'string' ? body : null;
    this.addEventListener('load', function () {
      try {
        const ct = this.getResponseHeader('content-type') || '';
        const resp = this.response;
        const base = { ...meta, body: reqBody, status: this.status, contentType: ct };
        const done = (extra) => emit({ ...base, ...extra });

        if (resp instanceof ArrayBuffer) {
          const pdfFound = isPdf(resp);
          done({ size: resp.byteLength, pdf: pdfFound && resp.byteLength <= MAX_CAPTURE ? toBase64(resp) : null });
        } else if (typeof Blob !== 'undefined' && resp instanceof Blob) {
          done({ size: resp.size });
          if ((ct + resp.type).toLowerCase().includes('pdf') && resp.size <= MAX_CAPTURE) {
            resp.arrayBuffer().then((buf) => {
              if (isPdf(buf)) done({ size: buf.byteLength, pdf: toBase64(buf) });
            }).catch(() => {});
          }
        } else if (typeof resp === 'string') {
          done({ size: resp.length, text: looksJson(resp) ? resp : null });
        } else if (resp && typeof resp === 'object') {
          const txt = JSON.stringify(resp);
          done({ size: txt.length, text: txt.length <= MAX_CAPTURE ? txt : null });
        } else {
          done({});
        }
      } catch (_) { /* ignore */ }
    });
    return origSend.call(this, body);
  };
})();
