/* CSV export of the library (and, later, log event types). Pure. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.WL = root.WL || {}; root.WL.csv = api; }
})(globalThis, function () {
  function cell(v) {
    if (v == null) return '';
    if (Array.isArray(v)) v = v.join('; ');
    else if (typeof v === 'object') v = JSON.stringify(v);
    const s = String(v);
    // quote when needed; neutralise spreadsheet formulas (=, +, -, @ at the start)
    const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? "'" + s : s;
    return /[",\n\r]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
  }
  function toCsv(rows, cols) {
    const head = cols.map((c) => cell(c.label || c.key)).join(',');
    const body = rows.map((r) => cols.map((c) => cell(c.get ? c.get(r) : r[c.key])).join(','));
    return [head].concat(body).join('\r\n') + '\r\n';
  }
  const iso = (t) => (t ? new Date(t).toISOString() : '');
  const LIBRARY_COLS = [
    { key: 'id' }, { key: 'url' }, { key: 'status' },
    { key: 'title', get: (r) => r.originalTitle || r.domTitle || '' }, { key: 'dearrowTitle' },
    { key: 'channel' }, { key: 'channelId' }, { key: 'durationSec' }, { key: 'positionSec' }, { key: 'watchedSec' },
    { key: 'effectiveDurationSec', get: (r) => (r.sponsor && r.sponsor.effectiveDurationSec) || '' },
    { key: 'addedAt', get: (r) => iso(r.addedAt) }, { key: 'lastWatchedAt', get: (r) => iso(r.lastWatchedAt) },
    { key: 'completedAt', get: (r) => iso(r.completedAt) }, { key: 'archivedAt', get: (r) => iso(r.archivedAt) },
    { key: 'uploadDate' }, { key: 'tags' }, { key: 'note' },
    { key: 'availability', get: (r) => (r.availability && r.availability.state) || '' },
    { key: 'addedFrom', get: (r) => (r.addedContext && (r.addedContext.surface || r.addedContext.source)) || '' },
  ];
  function libraryCsv(records) { return toCsv(records, LIBRARY_COLS); }
  /** One event type: envelope columns + every data key seen. */
  function eventsCsv(events) {
    const keys = [];
    for (const e of events) for (const k of Object.keys(e.data || {})) if (!keys.includes(k)) keys.push(k);
    const cols = [{ key: 'ts', get: (e) => iso(e.ts) }, { key: 'type' }, { key: 'schemaVersion' }, { key: 'sessionId' }, { key: 'tabId' }, { key: 'surface' }, { key: 'videoId' }]
      .concat(keys.map((k) => ({ key: 'data.' + k, get: (e) => (e.data || {})[k] })));
    return toCsv(events, cols);
  }
  return { toCsv, libraryCsv, eventsCsv, cell };
});
