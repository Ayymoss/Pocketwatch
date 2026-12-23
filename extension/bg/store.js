/* Library storage in browser.storage.local. The background is the only writer.
 * Keys: meta {schemaVersion}, settings {...}, v:<id> record, index {id: [statusCode, pct]}. */
(function (root) {
  const { model, series, settings: S } = root.WL;
  const KEY = (id) => 'v:' + id;
  const locks = new Map();
  let settingsCache = null;
  let indexCache = null;
  let indexWrite = null;

  /** Serialise read-modify-write per video ID. */
  function withLock(id, fn) {
    const prev = locks.get(id) || Promise.resolve();
    const next = prev.then(fn, fn);
    locks.set(id, next.catch(() => {}));
    return next;
  }

  async function getSettings() {
    if (!settingsCache) {
      const { settings } = await browser.storage.local.get('settings');
      settingsCache = S.withDefaults(settings);
    }
    return settingsCache;
  }

  async function setSetting(key, value) {
    const cur = await getSettings();
    const v = S.coerce(key, value);
    const old = cur[key];
    const next = Object.assign({}, cur, { [key]: v });
    settingsCache = next;
    await browser.storage.local.set({ settings: next });
    return { old, value: v };
  }

  async function get(id) {
    const r = await browser.storage.local.get(KEY(id));
    return r[KEY(id)] || null;
  }

  async function all() {
    const everything = await browser.storage.local.get(null);
    const out = [];
    for (const k in everything) if (k.startsWith('v:')) out.push(everything[k]);
    return out;
  }

  async function loadIndex() {
    if (!indexCache) {
      const { index } = await browser.storage.local.get('index');
      indexCache = index || {};
    }
    return indexCache;
  }

  function scheduleIndexWrite() {
    if (indexWrite) return;
    indexWrite = setTimeout(() => {
      indexWrite = null;
      browser.storage.local.set({ index: indexCache }).catch((e) => root.WL.bgError && root.WL.bgError('index_write', e));
    }, 250);
  }

  async function touchIndex(rec, removed) {
    const idx = await loadIndex();
    if (removed) { if (idx[rec.id]) { delete idx[rec.id]; scheduleIndexWrite(); } return; }
    const e = model.indexEntry(rec);
    const cur = idx[rec.id];
    if (!cur || cur[0] !== e[0] || cur[1] !== e[1] || cur[2] !== e[2]) { idx[rec.id] = e; scheduleIndexWrite(); }
  }

  async function put(rec) {
    await browser.storage.local.set({ [KEY(rec.id)]: rec });
    await touchIndex(rec);
    return rec;
  }

  /** update(id, fn): fn(record|null) returns the new record, or null to leave it unchanged. */
  function update(id, fn) {
    return withLock(id, async () => {
      const cur = await get(id);
      const next = await fn(cur);
      if (next && next !== cur) await put(next);
      return next || cur;
    });
  }

  function remove(id) {
    return withLock(id, async () => {
      const cur = await get(id);
      if (!cur) return null;
      await browser.storage.local.remove(KEY(id));
      await touchIndex(cur, true);
      return cur;
    });
  }

  async function rebuildIndex() {
    const recs = await all();
    indexCache = {};
    for (const r of recs) indexCache[r.id] = model.indexEntry(r);
    await browser.storage.local.set({ index: indexCache });
    return recs.length;
  }

  /** Full snapshot for backups/export. */
  async function snapshot() {
    const recs = await all();
    return { schemaVersion: model.SCHEMA_VERSION, exportedAt: Date.now(), settings: await getSettings(), seriesOverrides: await getSeriesOverrides(), records: recs };
  }

  /** My series corrections (lib/series.js). */
  async function getSeriesOverrides() {
    const { seriesOverrides } = await browser.storage.local.get('seriesOverrides');
    return series.cleanOverrides(seriesOverrides);
  }
  /** fn(current) returns the new corrections, or null to leave them. One at a time. */
  function updateSeriesOverrides(fn) {
    return withLock('seriesOverrides', async () => {
      const next = await fn(await getSeriesOverrides());
      if (next) await browser.storage.local.set({ seriesOverrides: next });
      return next;
    });
  }

  /** Records from a file or an older backup → { id: record }, brought up to date and safe to store. */
  function readRecords(data) {
    const clean = {};
    for (const raw of data.records) { const r = model.sanitiseRecord(raw); if (r) clean[r.id] = r; }
    return model.migrate({ records: clean }, data.schemaVersion || 0).records;
  }

  /** Replace the whole library with `data.records` (restore). */
  async function replaceAll(data) {
    const records = readRecords(data);
    const obj = {};
    for (const id in records) obj[KEY(id)] = records[id];
    if (data.seriesOverrides) obj.seriesOverrides = series.cleanOverrides(data.seriesOverrides); // older backups don't have them
    // write first, then drop the rest: a failure halfway never leaves an empty library
    await browser.storage.local.set(obj);
    const everything = await browser.storage.local.get(null);
    await browser.storage.local.remove(Object.keys(everything).filter((k) => k.startsWith('v:') && !(k in obj)));
    if (data.settings) { settingsCache = S.withDefaults(data.settings); await browser.storage.local.set({ settings: settingsCache }); }
    await rebuildIndex();
  }

  /** Run schema migrations once at startup, with a backup first. */
  async function migrateIfNeeded(backupFn) {
    const { meta } = await browser.storage.local.get('meta');
    const from = meta && meta.schemaVersion;
    if (from === model.SCHEMA_VERSION) return false;
    const recs = await all();
    if (from != null || recs.length) await backupFn('schema_migration');
    // one record at a time, read again under its lock: YouTube tabs and syncs may be saving meanwhile
    for (const { id } of recs) await update(id, (cur) => (cur ? model.migrate({ records: { [id]: cur } }, from || 0).records[id] : null));
    await browser.storage.local.set({ meta: { schemaVersion: model.SCHEMA_VERSION, migratedAt: Date.now(), from: from || 0 } });
    await rebuildIndex();
    return true;
  }

  function onSettingsChanged(newValue) { settingsCache = S.withDefaults(newValue); }

  root.WL.store = { getSettings, setSetting, get, all, put, update, remove, rebuildIndex, snapshot, readRecords, getSeriesOverrides, updateSeriesOverrides, replaceAll, migrateIfNeeded, onSettingsChanged, loadIndex };
})(globalThis);
