/* PEPRIS Exporter — shared normalization helpers (usable in service worker,
 * content scripts and popup via importScripts / <script>).
 */
(() => {
  'use strict';

  const KEYS = {
    school: /school.?name|institution.?name|school|name/i,
    owner: /owner|principal|proprietor|person/i,
    level: /level|school.?type|category/i,
    gender: /gender|sex/i,
    registration: /reg(istration)?\.?\s*(no|num|number)|regno|registration|license\.?no/i,
    validTill: /valid|expir|till|license.?date/i,
    district: /district/i,
    tehsil: /tehsil|taluka/i,
    address: /address/i,
    status: /status|state|approval|provisional|category/i,
    emis: /emis/i,
    id: /^id$|application.?id|app.?id|school.?id|form.?id/i,
    certUrl: /public_elicense|certificate.?url|license.?url|elicense.?url/i
  };

  const find = (obj, regex) => {
    const key = Object.keys(obj).find((k) => regex.test(String(k).replace(/[^a-z0-9_ ]/gi, ' ')));
    if (key === undefined) return '';
    const v = obj[key];
    return v === null || v === undefined ? '' : String(v).trim();
  };

  const POSITIONAL = ['#', 'School name', 'School Level', 'School Gender', 'Registration Number',
    'eLicense Valid Till', 'District', 'Tehsil', 'Address'];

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
    // Object text can contain HTML (e.g. action buttons with links)
    const blob = Object.values(obj).map((v) => (v == null ? '' : String(v))).join(' ');
    const link = blob.match(/https?:\/\/[^"'\s<>]*public_elicense\/[a-zA-Z0-9_-]+|public_elicense\/[a-zA-Z0-9_-]+/);
    if (link && !out.certUrl) out.certUrl = link[0];
    // Keep raw fields for debugging / extra columns
    out.raw = obj;
    out.key = out.registration || out.emis || out.id || `${out.school}|${out.district}`;
    return out;
  };

  const isSchoolObject = (obj) => {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
    const keys = Object.keys(obj).map((k) => String(k));
    const hasSchool = keys.some((k) => /school|name|institution/i.test(k));
    const hasDetail = keys.some((k) => /reg|district|license|valid|tehsil|emis|status/i.test(k));
    return hasSchool && hasDetail;
  };

  const extractRows = (text) => {
    if (!text) return null;
    let parsed;
    try { parsed = JSON.parse(text); } catch (_) { return null; }
    const candidates = [];
    if (Array.isArray(parsed)) candidates.push(parsed);
    if (parsed && typeof parsed === 'object') {
      for (const key of ['data', 'rows', 'result', 'results', 'schools', 'records', 'items']) {
        if (Array.isArray(parsed[key])) candidates.push(parsed[key]);
      }
      // Some CodeIgniter controllers return {aaData: [...]}
      if (Array.isArray(parsed.aaData)) candidates.push(parsed.aaData);
    }
    for (const arr of candidates) {
      if (arr.length && (isSchoolObject(arr[0]) || (Array.isArray(arr[0]) && arr[0].length >= 4))) {
        return {
          rows: arr.map((r) => normalizeRow(r)),
          recordsTotal: Number(parsed && (parsed.recordsTotal || parsed.total)) || null,
          recordsFiltered: Number(parsed && (parsed.recordsFiltered || parsed.filtered)) || null
        };
      }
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
    delayMs: 500
  };

  self.PeprisShared = { normalizeRow, isSchoolObject, extractRows, sanitizeFilename, DEFAULT_CONFIG };
})();
