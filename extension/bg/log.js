/* Behaviour log + extension telemetry ingest. Batches writes into IndexedDB.
 * Every event: { id, ts, type, schemaVersion, sessionId, tabId, surface, videoId?, data, group }. */
(function (root) {
  const { events: EV, settings: S, db, store } = root.WL;
  const SESSION_GAP_MS = 30 * 60 * 1000;
  const FLUSH_MS = 3000;
  let buffer = [];
  let flushTimer = null;
  let state = null; // { sessionId, lastActivity }
  let versions = null;

  function uuid() { return crypto.randomUUID(); }

  async function getVersions() {
    if (!versions) {
      const bi = browser.runtime.getBrowserInfo ? await browser.runtime.getBrowserInfo() : {};
      const pi = await browser.runtime.getPlatformInfo();
      versions = { extVersion: browser.runtime.getManifest().version, browser: bi.name, browserVersion: bi.version, os: pi.os };
    }
    return versions;
  }

  async function loadState() {
    if (!state) {
      const { logState } = await browser.storage.local.get('logState');
      state = logState || { sessionId: null, lastActivity: 0 };
    }
    return state;
  }

  /** Session id for an event at `ts`; starts a new session after 30 min of inactivity. */
  async function sessionFor(ts) {
    const st = await loadState();
    if (!st.sessionId || ts - st.lastActivity > SESSION_GAP_MS) {
      st.sessionId = uuid();
      st.lastActivity = ts;
      const v = await getVersions();
      enqueue({ ts, type: 'session_start', sessionId: st.sessionId, tabId: null, surface: 'background', data: v });
    }
    st.lastActivity = Math.max(st.lastActivity, ts);
    browser.storage.local.set({ logState: st }).catch(() => {});
    return st.sessionId;
  }

  function enqueue(e) {
    buffer.push(e);
    if (!flushTimer) flushTimer = setTimeout(flush, FLUSH_MS);
  }

  async function allowed(type, settings) {
    if (settings.logPaused) return false;
    const info = EV.info(type);
    if (!info) return false;
    const key = S.GROUP_SETTING[info.group];
    return key ? settings[key] !== false : true;
  }

  /**
   * Record one event. raw = { type, ts?, tabId?, surface?, videoId?, data? }.
   * Unknown types are dropped and reported as an error event.
   */
  async function record(raw) {
    const info = EV.info(raw.type);
    if (!info) { console.warn('[WL] unknown event type', raw.type); return; }
    const settings = await store.getSettings();
    if (!(await allowed(raw.type, settings))) return;
    const ts = raw.ts || Date.now();
    const data = Object.assign({}, raw.data || {});
    if (raw.type === 'search_performed' && !settings.logSearches) delete data.query;
    const e = {
      ts, type: raw.type, schemaVersion: info.v, group: info.group,
      sessionId: await sessionFor(ts),
      tabId: raw.tabId != null ? raw.tabId : null,
      surface: raw.surface || 'background',
      data,
    };
    if (raw.videoId) e.videoId = raw.videoId;
    enqueue(e);
  }

  async function flush() {
    clearTimeout(flushTimer); flushTimer = null;
    if (!buffer.length) return;
    const batch = buffer; buffer = [];
    try {
      await db.addEvents(batch);
    } catch (err) {
      // can't log the failure into the store that failed: keep a counter instead
      const { health } = await browser.storage.local.get('health');
      const h = health || {};
      h.idbWriteFailures = (h.idbWriteFailures || 0) + 1;
      h.lastIdbError = String(err && err.message || err).slice(0, 300);
      h.lastIdbErrorAt = Date.now();
      await browser.storage.local.set({ health: h });
      if (batch.length < 5000) buffer = batch.concat(buffer); // retry later
      flushTimer = setTimeout(flush, 30000);
    }
  }

  function feature(id, kind, surface, data, tabId) {
    if (!root.WL.features.isRegistered(id)) console.warn('[WL] unregistered feature', id);
    return record({ type: kind === 'exposed' ? 'feature_exposed' : 'feature_used', surface, tabId, data: Object.assign({ featureId: id }, data || {}) });
  }

  function error(where, err, surface) {
    const e = err || {};
    return record({ type: 'error', surface: surface || 'background', data: {
      where, message: String(e.message || e).slice(0, 500), stack: String(e.stack || '').split('\n').slice(0, 12).join('\n'),
    } });
  }

  /** Apply "keep last N months". */
  async function prune() {
    const s = await store.getSettings();
    if (!s.logKeepMonths) return 0;
    const cutoff = Date.now() - s.logKeepMonths * 30.44 * 86400000;
    return db.deleteEventsBefore(cutoff, true);
  }

  root.WL.log = { record, flush, feature, error, prune, getVersions };
  root.WL.bgError = (where, err) => error(where, err);
})(globalThis);
