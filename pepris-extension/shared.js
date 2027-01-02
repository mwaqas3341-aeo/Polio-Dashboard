/* PEPRIS Exporter — shared normalization helpers (usable in service worker,
 * content scripts and popup via importScripts / <script>).
 */
(() => {
  'use strict';

  const KEYS = {
    school: /institute.?name|school.?name|institution.?name|schoolname|^school$|^name$/i,
    owner: /owner|principal|proprietor/i,
    level: /level|school.?type|category/i,
    gender: /gender|sex/i,
    registration: /registration.?number|reg.?no|regno|registration|license.?no/i,
    validTill: /registration_valid_till|valid.?till|valid|expir|till|license.?date/i,
    district: /district/i,
    tehsil: /tehsil|taluka/i,
    address: /address/i,
    status: /status|state|approval|provisional/i,
    emis: /emis/i,
    id: /^id$|institute.?id|application.?id|app.?id|school.?id|form.?id/i,
    certUrl: /public_elicense|certificate.?url|license.?url|elicense.?url/i
  };

  const find = (obj, regex) => {
    const key = Object.keys(obj).find((k) => regex.test(String(k).replace(/[^a-z0-9_ ]/gi, ' ')));
    if (key === undefined) return '';
    const v = obj[key];
    return v === null || v === undefined ? '' : String(v).trim();
  };

  // Matches the actual DataTables column order on PEPRIS Parents Corner
  const POSITIONAL = ['#', 'School name', 'School Level', 'School Gender', 'Registration Number',
    'eLicense Valid Till', 'District', 'Tehsil', 'Address', 'Action'];

  const STATUS_RE = /valid[_\s-]?elicense|expired|provisional|pending[_\s-]?verification|approval[_\s-]?pending|pending[_\s-]?dra|ceo\s*approval|e[\s-]?licen[cs]e|registered/i;
  const DATE_RE = /\d{1,2}\s+[A-Za-z]+\s*,?\s*\d{4}|\d{1,2}[/-]\d{1,2}[/-]\d{2,4}/;
  const TOOLTIP_RE = /valid|expir|till|date/i;

  const scanHtml = (value) => {
    const s = String(value == null ? '' : value);
    if (!s.includes('<')) return { text: '', attrs: [] };
    const attrs = [];
    for (const m of s.matchAll(/\b(?:title|data-original-title|data-content|aria-label)\s*=\s*["']([^"']+)["']/gi)) {
      attrs.push(m[1].trim());
    }
    const text = s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    return { text, attrs };
  };

  const normalizeRow = (raw, headers) => {
    const cols = headers && headers.length ? headers : POSITIONAL;
    const obj = Array.isArray(raw)
      ? Object.fromEntries(cols.map((h, i) => [h || `col_${i}`, raw[i]]))
      : (raw && typeof raw === 'object' ? raw : {});
    const out = {};
    for (const [field, regex] of Object.entries(KEYS)) {
      if (field === 'owner') continue;
      out[field] = find(obj, regex);
    }
    const blob = Object.values(obj).map((v) => (v == null ? '' : String(v))).join(' ');
    const link = blob.match(/https?:\/\/[^"'\s<>]*public_elicense\/[a-zA-Z0-9_-]+|public_elicense\/[a-zA-Z0-9_-]+/);
    if (link && !out.certUrl) out.certUrl = link[0];

    // Status / expiry tooltip is often rendered as HTML in the Action column
    let statusText = '';
    let tooltipText = '';
    for (const v of Object.values(obj)) {
      if (v == null || !String(v).includes('<')) continue;
      const { text, attrs } = scanHtml(v);
      if (text && STATUS_RE.test(text) && !statusText) statusText = text;
      for (const a of attrs) {
        if (TOOLTIP_RE.test(a) && !tooltipText) tooltipText = a;
        else if (STATUS_RE.test(a) && !statusText) statusText = a;
      }
    }
    if (statusText && !out.status) out.status = statusText;
    if (tooltipText) {
      out.tooltip = tooltipText;
      const date = tooltipText.match(DATE_RE);
      if (date && !out.validity) out.validity = date[0];
    }

    out.raw = obj;
    // Composite key avoids collisions when registration_number is blank or duplicated
    const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
    out.key = [out.id, out.school, out.registration, out.district, out.tehsil, out.address]
      .map(norm).filter(Boolean).join('|');
    if (!out.key) out.key = norm(blob).slice(0, 240);
    return out;
  };

  const isSchoolObject = (obj) => {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
    const keys = Object.keys(obj).map((k) => String(k));
    const values = Object.values(obj).map((v) => (v == null ? '' : String(v)));
    const hasSchool = keys.some((k) => /school|name|institution/i.test(k)) ||
      values.some((v) => /\b(school|academy|college|institute|educat|public|model)\b/i.test(v));
    const hasDetail = keys.some((k) => /reg|district|license|valid|tehsil|emis|status/i.test(k)) ||
      values.some((v) => /\b\d{7,10}\b/.test(v));
    return hasSchool && hasDetail;
  };

  const findTotals = (obj) => {
    if (!obj || typeof obj !== 'object') return {};
    const total = obj.recordsTotal ?? obj.iTotalRecords ?? obj.totalRecords ?? obj.total ?? obj.count;
    const filtered = obj.recordsFiltered ?? obj.iTotalDisplayRecords ?? obj.filtered;
    return {
      recordsTotal: Number.isFinite(Number(total)) ? Number(total) : null,
      recordsFiltered: Number.isFinite(Number(filtered)) ? Number(filtered) : null
    };
  };

  const collectCandidateArrays = (node, depth, out) => {
    if (!node || typeof node !== 'object' || depth > 4) return;
    if (Array.isArray(node)) {
      if (node.length && (isSchoolObject(node[0]) || (Array.isArray(node[0]) && node[0].length >= 4))) out.push(node);
      return;
    }
    for (const v of Object.values(node)) {
      if (Array.isArray(v)) collectCandidateArrays(v, depth + 1, out);
      else if (v && typeof v === 'object') collectCandidateArrays(v, depth + 1, out);
    }
  };

  const extractRows = (text) => {
    if (!text) return null;
    let parsed;
    try { parsed = JSON.parse(text); } catch (_) { return null; }
    const candidates = [];
    collectCandidateArrays(parsed, 0, candidates);
    // Prefer the largest school array (some responses include lookup lists too)
    candidates.sort((a, b) => b.length - a.length);
    if (candidates.length) {
      return { rows: candidates[0].map((r) => normalizeRow(r)), ...findTotals(parsed) };
    }
    return null;
  };

  const sanitizeFilename = (value) => String(value || '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/[. ]+$/, '')
    .trim()
    .slice(0, 120);

  const DEFAULT_CONFIG = {
    delayMs: 100,
    concurrency: 4
  };

  self.PeprisShared = { normalizeRow, isSchoolObject, extractRows, sanitizeFilename, DEFAULT_CONFIG };
})();
