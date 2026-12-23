/* IndexedDB: the append-only event log, thumbnail blobs and automatic backups.
 * Used by the background script and extension pages (same origin). */
(function (root) {
  const DB_NAME = 'watchlib';
  const DB_VERSION = 1;
  let dbp = null;

  function open() {
    if (dbp) return dbp;
    dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('events')) {
          const s = db.createObjectStore('events', { keyPath: 'id', autoIncrement: true });
          s.createIndex('ts', 'ts');
          s.createIndex('type', 'type');
          s.createIndex('videoId', 'videoId');
        }
        if (!db.objectStoreNames.contains('thumbs')) db.createObjectStore('thumbs', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('backups')) {
          const b = db.createObjectStore('backups', { keyPath: 'id', autoIncrement: true });
          b.createIndex('ts', 'ts');
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => { dbp = null; reject(req.error); };
    });
    return dbp;
  }

  function tx(store, mode, fn) {
    return open().then((db) => new Promise((resolve, reject) => {
      const t = db.transaction(store, mode);
      let result;
      Promise.resolve(fn(t.objectStore(store), (v) => { result = v; })).catch(reject);
      t.oncomplete = () => resolve(result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('transaction aborted'));
    }));
  }

  function req2p(r) { return new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }

  const db = {
    open,
    addEvents(list) {
      if (!list.length) return Promise.resolve();
      return tx('events', 'readwrite', (s) => { for (const e of list) s.add(e); });
    },
    /** Most recent events, newest first. Optional type filter. */
    recentEvents(limit, type) {
      return tx('events', 'readonly', (s, set) => {
        const out = [];
        const src = type ? s.index('type').openCursor(IDBKeyRange.only(type), 'prev') : s.openCursor(null, 'prev');
        src.onsuccess = () => {
          const c = src.result;
          if (c && out.length < limit) { out.push(c.value); c.continue(); } else set(out);
        };
      });
    },
    /** All events in [fromTs, toTs], oldest first, passed to `each`. */
    eachEvent(fromTs, toTs, each) {
      return tx('events', 'readonly', (s) => {
        const range = IDBKeyRange.bound(fromTs || 0, toTs || Number.MAX_SAFE_INTEGER);
        const cur = s.index('ts').openCursor(range);
        cur.onsuccess = () => { const c = cur.result; if (c) { each(c.value); c.continue(); } };
      });
    },
    /** Timestamp of the oldest event recorded here (imported history skipped), or null. */
    firstLocalEventTs() {
      return tx('events', 'readonly', (s, set) => {
        const cur = s.index('ts').openCursor();
        cur.onsuccess = () => { const c = cur.result; if (!c) set(null); else if (c.value.type === 'historical_watch') c.continue(); else set(c.value.ts); };
      });
    },
    /** Count, item total (for batched types) and approximate bytes of one event type. */
    typeStats(type) {
      return tx('events', 'readonly', (s, set) => {
        let count = 0, items = 0, bytes = 0;
        const cur = s.index('type').openCursor(IDBKeyRange.only(type));
        cur.onsuccess = () => { const c = cur.result; if (!c) { set({ count, items, bytes }); return; } count++; items += (c.value.data && c.value.data.n) || 0; bytes += JSON.stringify(c.value).length; c.continue(); };
      });
    },
    countEvents() { return tx('events', 'readonly', (s, set) => req2p(s.count()).then(set)); },
    clearEvents() { return tx('events', 'readwrite', (s) => s.clear()); },
    /** Delete events older than ts. keepImported spares imported history (the automatic prune: it is old by nature). */
    deleteEventsBefore(ts, keepImported) {
      return tx('events', 'readwrite', (s, set) => {
        let n = 0;
        const cur = s.index('ts').openCursor(IDBKeyRange.upperBound(ts, true));
        cur.onsuccess = () => {
          const c = cur.result;
          if (!c) return set(n);
          if (!(keepImported && c.value.data && c.value.data.imported)) { c.delete(); n++; }
          c.continue();
        };
      });
    },
    /** Replace one stored event's data fields. */
    patchEventData(id, patch) {
      return tx('events', 'readwrite', (s) => { const r = s.get(id); r.onsuccess = () => { const e = r.result; if (e) s.put(Object.assign({}, e, { data: Object.assign({}, e.data, patch) })); }; });
    },
    /** Delete events by their ids. Returns how many went. */
    deleteEventIds(ids) {
      if (!ids.length) return Promise.resolve(0);
      return tx('events', 'readwrite', (s, set) => { for (const id of ids) s.delete(id); set(ids.length); });
    },
    /** Delete imported YouTube Music plays (no longer kept). Returns how many went. */
    deleteMusicHistory() {
      return tx('events', 'readwrite', (s, set) => {
        let n = 0;
        const cur = s.index('type').openCursor(IDBKeyRange.only('historical_watch'));
        cur.onsuccess = () => {
          const c = cur.result;
          if (!c) return set(n);
          if (c.value.data && c.value.data.product === 'music') { c.delete(); n++; }
          c.continue();
        };
      });
    },
    /** "videoId@second" for every historical_watch event already in the log (Takeout de-duplication). */
    historicalKeys() {
      return tx('events', 'readonly', (s, set) => {
        const out = [];
        const cur = s.index('type').openCursor(IDBKeyRange.only('historical_watch'));
        cur.onsuccess = () => { const c = cur.result; if (c) { out.push(c.value.videoId + '@' + Math.floor(c.value.ts / 1000)); c.continue(); } else set(out); };
      });
    },
    /** Every event of one type (type index), oldest first. */
    eventsByType(type) {
      return tx('events', 'readonly', (s, set) => {
        const out = [];
        const cur = s.index('type').openCursor(IDBKeyRange.only(type));
        cur.onsuccess = () => { const c = cur.result; if (c) { out.push(c.value); c.continue(); } else set(out); };
      });
    },
    /** Timestamps of one video's events of a type (videoId index). */
    /** Events of the given types for each video id, in one transaction: { id: [event, …] }. */
    eventsForVideos(ids, types) {
      return tx('events', 'readonly', (s, set) => {
        const out = {}; let left = ids.length;
        if (!left) { set(out); return; }
        const idx = s.index('videoId');
        for (const id of ids) {
          const list = out[id] = [];
          const cur = idx.openCursor(IDBKeyRange.only(id));
          cur.onsuccess = () => { const c = cur.result; if (c) { if (types.includes(c.value.type)) list.push(c.value); c.continue(); } else if (--left === 0) set(out); };
        }
      });
    },
    videoEventTimes(videoId, type) {
      return tx('events', 'readonly', (s, set) => {
        const out = [];
        const cur = s.index('videoId').openCursor(IDBKeyRange.only(videoId));
        cur.onsuccess = () => { const c = cur.result; if (c) { if (c.value.type === type) out.push(c.value.ts); c.continue(); } else set(out); };
      });
    },
    putThumb(id, blob) { return tx('thumbs', 'readwrite', (s) => s.put({ id, blob, ts: Date.now() })); },
    getThumb(id) { return tx('thumbs', 'readonly', (s, set) => req2p(s.get(id)).then((v) => set(v ? v.blob : null))); },
    deleteThumb(id) { return tx('thumbs', 'readwrite', (s) => s.delete(id)); },
    countThumbs() { return tx('thumbs', 'readonly', (s, set) => req2p(s.count()).then(set)); },
    addBackup(b) { return tx('backups', 'readwrite', (s, set) => req2p(s.add(b)).then(set)); },
    listBackups() {
      return tx('backups', 'readonly', (s, set) => {
        const out = [];
        const cur = s.openCursor(null, 'prev');
        cur.onsuccess = () => {
          const c = cur.result;
          if (c) { const v = c.value; out.push({ id: v.id, ts: v.ts, reason: v.reason, count: v.count }); c.continue(); } else set(out);
        };
      });
    },
    getBackup(id) { return tx('backups', 'readonly', (s, set) => req2p(s.get(id)).then(set)); },
    pruneBackups(keep) {
      return tx('backups', 'readwrite', (s) => {
        let i = 0;
        const cur = s.openCursor(null, 'prev');
        cur.onsuccess = () => { const c = cur.result; if (c) { if (++i > keep) c.delete(); c.continue(); } };
      });
    },
  };

  root.WL = root.WL || {};
  root.WL.db = db;
})(globalThis);
