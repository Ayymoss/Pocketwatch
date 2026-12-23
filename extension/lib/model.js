/* Library record model: the full data model, status transitions, completion rules, merge. Pure. */
(function (root, factory) {
  const sponsor = (typeof require === 'function') ? require('./sponsor.js') : root.WL.sponsor;
  const url = (typeof require === 'function') ? require('./url.js') : root.WL.url;
  const api = factory(sponsor, url);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.WL = root.WL || {}; root.WL.model = api; }
})(globalThis, function (sponsor, url) {
  const SCHEMA_VERSION = 2;
  const STATUS = { QUEUED: 'queued', IN_PROGRESS: 'in_progress', COMPLETED: 'completed', ARCHIVED: 'archived' };
  /** For merging: higher means "more advanced". Archived ranks with queued. */
  const RANK = { queued: 0, archived: 0, in_progress: 1, completed: 2 };
  const INDEX_CODE = { queued: 'q', in_progress: 'i', completed: 'c', archived: 'a' };

  /** A fresh record with every field of the full spec, so later features never need a migration. */
  function newRecord(id, now) {
    now = now || Date.now();
    return {
      id,
      url: url.canonicalUrl(id),
      channel: null, channelId: null, channelUrl: null,
      durationSec: null, uploadDate: null,
      originalTitle: null,      // creator's title: player response or oEmbed only, never the DOM
      dearrowTitle: null,       // DeArrow crowdsourced title
      domTitle: null,           // provisional title read from the page at add time (may be DeArrow's); display fallback only
      snapshot: null,           // { originalTitle, dearrowTitle, channel, channelId, description, uploadDate, tags, chapters, viewCount, capturedAt, hasThumb }
      chapters: [],             // [{ title, startSec }]
      sponsor: null,            // { segments, fetchedAt, effectiveDurationSec, categories }
      ryd: null,                // { likes, dislikes, fetchedAt }
      availability: { state: 'available', reason: null, since: null, checkedAt: null },
      seriesId: null, seriesIndex: null,
      addedContext: null,       // { surface, source, fromVideoId, fromVideoTitle, query, referrer, playlist }
      addedAt: now, lastWatchedAt: null, completedAt: null, archivedAt: null, touchedAt: null,
      positionSec: 0, watchedSec: 0,
      watchedRanges: [],        // merged [start,end] media ranges, for chapter progress later
      status: STATUS.QUEUED,
      tags: [], note: '',
      meta: { fetchedAt: null, attempts: 0, source: null },
      updatedAt: now,
    };
  }

  /** Fill gaps in a record with fetched/page metadata. Never overwrites with empty values. */
  function applyMeta(rec, meta) {
    const r = Object.assign({}, rec);
    const fill = (k) => { if (meta[k] != null && meta[k] !== '') r[k] = meta[k]; };
    ['channel', 'channelId', 'channelUrl', 'uploadDate', 'originalTitle', 'dearrowTitle'].forEach(fill);
    if (meta.durationSec > 0) r.durationSec = meta.durationSec;
    if (meta.chapters && meta.chapters.length) r.chapters = meta.chapters;
    if (meta.domTitle && !r.domTitle) r.domTitle = meta.domTitle;
    if (!r.channel && meta.domChannel) r.channel = meta.domChannel;
    if (!r.durationSec && meta.domDurationSec > 0) r.durationSec = meta.domDurationSec;
    if (meta.availability) r.availability = Object.assign({}, r.availability, meta.availability);
    return r;
  }

  /** Display title: DeArrow (if enabled) > original > provisional page title. */
  function displayTitle(rec, preferDeArrow) {
    if (preferDeArrow !== false && rec.dearrowTitle) return rec.dearrowTitle;
    return rec.originalTitle || rec.domTitle || rec.dearrowTitle || rec.id;
  }

  function startedThreshold(durationSec, settings) {
    const min = settings && settings.startedMinSec != null ? settings.startedMinSec : 60;
    return Math.max(min, (durationSec || 0) * 0.02);
  }

  /** Position at which a video counts as finished: the later of pct% and (duration - tail). */
  function completionThreshold(durationSec, settings) {
    if (!durationSec) return Infinity;
    const pct = (settings && settings.completePct != null ? settings.completePct : 90) / 100;
    const tail = settings && settings.completeTailSec != null ? settings.completeTailSec : 120;
    return Math.max(durationSec * pct, durationSec - tail);
  }

  function isCompleteAt(positionSec, durationSec, segments, settings) {
    if (!durationSec) return false;
    if (positionSec >= completionThreshold(durationSec, settings)) return true;
    return sponsor.onlyTailRemains(positionSec, durationSec, segments || []);
  }

  /**
   * "Have I finished it?" The one rule, for any reading of a video:
   *  - a position measured by the player (positionSec with durationSec): isCompleteAt
   *  - a percentage, which is all YouTube's own history gives: completePct is enough, whatever the length
   * An unknown reading is not finished.
   */
  function isFinished(reading, settings) {
    const { positionSec, pct, durationSec, segments } = reading;
    if (positionSec != null && durationSec) return isCompleteAt(positionSec, durationSec, segments, settings);
    if (pct == null) return false;
    const done = settings && settings.completePct != null ? settings.completePct : 90;
    return pct >= done || isCompleteAt(Math.round((durationSec || 0) * pct / 100), durationSec, segments, settings);
  }

  /** Can be watched now: waiting or started, and still on YouTube. */
  function isWatchable(rec) {
    return (rec.status === STATUS.QUEUED || rec.status === STATUS.IN_PROGRESS) && !(rec.availability && rec.availability.state === 'unavailable');
  }

  /** Where to start playing: a little before the saved position; from the top once finished. */
  function resumeAt(rec, settings) {
    if (!rec || rec.status === STATUS.COMPLETED) return 0;
    const rewind = settings && settings.resumeRewindSec != null ? settings.resumeRewindSec : 5;
    return Math.max(0, (rec.positionSec || 0) - rewind);
  }

  /** Tags as stored: trimmed, lower-case, no commas (the separator when typing), unique, at most 40 characters and 30 tags. */
  function normaliseTags(tags) {
    const out = [];
    for (const t of Array.isArray(tags) ? tags : []) {
      if (typeof t !== 'string' && typeof t !== 'number') continue;
      const x = String(t).replace(/,/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 40).trim();
      if (x && !out.includes(x)) out.push(x);
    }
    return out.slice(0, 30);
  }

  /**
   * Per-chapter progress (spec 11.1), from the watched ranges. Time inside SponsorBlock segments I skip counts
   * as covered; a chapter that is mostly such segments is `skippable` and never blocks completion.
   */
  function chapterProgress(rec, categories) {
    const ch = rec.chapters || [];
    if (ch.length < 2 || !rec.durationSec) return [];
    const watched = (rec.watchedRanges || []).map((x) => ({ start: x[0], end: x[1] }));
    const skips = ((rec.sponsor && rec.sponsor.segments) || []).filter((s) => !categories || categories.includes(s.category));
    return ch.map((c, i) => {
      const start = c.startSec, end = Math.max(start + 1, (ch[i + 1] && ch[i + 1].startSec) || rec.durationSec);
      const len = end - start;
      const skipSec = sponsor.coveredSec(skips, null, start, end);
      const covered = sponsor.coveredSec(watched.concat(skips), null, start, end);
      const fraction = Math.min(1, covered / len);
      return { index: i, title: c.title, startSec: start, endSec: end, fraction, watched: fraction >= 0.9, skippable: skipSec / len >= 0.8 };
    });
  }
  /** Complete by chapters: every chapter watched, apart from ones that are almost all skippable segments. */
  function allChaptersWatched(rec, categories) {
    const cp = chapterProgress(rec, categories);
    return cp.length >= 2 && cp.every((c) => c.watched || c.skippable);
  }

  /** Status a record's progress implies (doesn't demote completed). */
  function statusFromProgress(rec, settings) {
    if (rec.status === STATUS.COMPLETED) return STATUS.COMPLETED;
    const thr = startedThreshold(rec.durationSec, settings);
    if ((rec.positionSec || 0) > thr || (rec.watchedSec || 0) > thr) return STATUS.IN_PROGRESS;
    return rec.status === STATUS.ARCHIVED ? STATUS.ARCHIVED : STATUS.QUEUED;
  }

  function addRange(ranges, from, to) {
    if (!(to > from)) return ranges || [];
    return sponsor.mergeIntervals([...(ranges || []), [Math.round(from), Math.round(to)]]);
  }

  /**
   * Apply a progress report. p = { positionSec, basePositionSec, watchedDelta, durationSec, ended, ranges, authoritative, noAutoComplete, live }.
   * Returns { record, transition } where transition is null or { from, to, reason }.
   */
  function applyProgress(rec, p, settings, now) {
    now = now || Date.now();
    const r = Object.assign({}, rec);
    const from = r.status;
    if (p.durationSec > 0 && !r.durationSec) r.durationSec = p.durationSec;
    if (p.positionSec != null && isFinite(p.positionSec)) {
      const pos = Math.max(0, Math.round(p.positionSec));
      r.lastPositionSec = pos;
      // Never move the bookmark backwards unless this watch session has earned it: it resumed from the
      // saved spot, or I seeked or chose where to watch from. Otherwise a stray visit (opening the
      // video fresh on YouTube, a gathered tab closing at an older spot) would wipe my place.
      // And only from the bookmark it knew about (basePositionSec): if another tab, a sync or a reset
      // has moved it since, that is newer than this session's claim.
      const current = p.basePositionSec == null || Math.round(p.basePositionSec) === (r.positionSec || 0);
      if ((p.authoritative && current) || pos >= (r.positionSec || 0)) r.positionSec = pos;
    }
    if (p.watchedDelta > 0) r.watchedSec = Math.round((r.watchedSec || 0) + p.watchedDelta);
    if (p.ranges) for (const iv of p.ranges) r.watchedRanges = addRange(r.watchedRanges, iv[0], iv[1]);
    r.lastWatchedAt = now;
    r.updatedAt = now;
    const segments = r.sponsor && r.sponsor.segments;
    let reason = null;
    if (from !== STATUS.COMPLETED) {
      // noAutoComplete: the user just undid an automatic completion in this watch session
      if (p.ended && !p.noAutoComplete) { r.status = STATUS.COMPLETED; reason = 'ended'; }
      else if (!p.noAutoComplete && !p.live && isCompleteAt(r.positionSec, r.durationSec, segments, settings)) {
        r.status = STATUS.COMPLETED;
        reason = r.positionSec >= completionThreshold(r.durationSec, settings) ? 'threshold' : 'only_outro_left';
      } else if (!p.noAutoComplete && !p.live && allChaptersWatched(r, settings.sbCategories)) {
        r.status = STATUS.COMPLETED; reason = 'all_chapters';
      } else {
        const next = statusFromProgress(r, settings);
        // progress only ever promotes (queued → in progress); it never demotes
        if (next !== from && !(from === STATUS.IN_PROGRESS && next === STATUS.QUEUED)) { r.status = next; reason = 'progress'; }
      }
      if (r.status === STATUS.COMPLETED) r.completedAt = now;
      if (from === STATUS.ARCHIVED && r.status !== STATUS.ARCHIVED) r.archivedAt = null;
    }
    return { record: r, transition: r.status !== from ? { from, to: r.status, reason } : null };
  }

  /** When I last did anything with this video (archive clock): added, watched (here or elsewhere), or any
   * manual action (status, tag, note) via touchedAt. Not updatedAt: background metadata fetches bump that. */
  function lastActivity(rec) {
    return Math.max(rec.addedAt || 0, rec.lastWatchedAt || 0, rec.touchedAt || 0, (rec.watchedElsewhere && rec.watchedElsewhere.lastTs) || 0);
  }

  /** Should automatic archiving move this record? Returns idle days if due, else 0. Only queued / in progress. */
  function archiveDue(rec, settings, now) {
    now = now || Date.now();
    const days = rec.status === STATUS.QUEUED ? settings.archiveQueuedDays : rec.status === STATUS.IN_PROGRESS ? settings.archiveInProgressDays : 0;
    if (!days) return 0;
    const idle = (now - lastActivity(rec)) / 86400000;
    return idle >= days ? Math.floor(idle) : 0;
  }

  /** Days until automatic archiving, when within `within` days (default 14); otherwise null. */
  function fadingInDays(rec, settings, now, within) {
    now = now || Date.now(); within = within == null ? 14 : within;
    const days = rec.status === STATUS.QUEUED ? settings.archiveQueuedDays : rec.status === STATUS.IN_PROGRESS ? settings.archiveInProgressDays : 0;
    if (!days) return null;
    const left = days - (now - lastActivity(rec)) / 86400000;
    return left > 0 && left <= within ? Math.ceil(left) : null;
  }

  /** Manual status change ('complete' | 'reset' | 'archive' | 'restore'). */
  function manual(rec, action, settings, now) {
    now = now || Date.now();
    const r = Object.assign({}, rec, { updatedAt: now, touchedAt: now }); // any manual action restarts the archive clock
    if (action === 'complete') { r.status = STATUS.COMPLETED; r.completedAt = now; }
    else if (action === 'reset') { r.positionSec = 0; r.watchedRanges = []; r.status = STATUS.QUEUED; r.completedAt = null; }
    else if (action === 'archive') { r.status = STATUS.ARCHIVED; r.archivedAt = now; }
    else if (action === 'restore' || action === 'uncomplete') {
      r.status = STATUS.QUEUED; r.archivedAt = null; r.completedAt = null;
      // "not watched": forget which chapters were seen, and a position at the end, or it would be
      // completed again by the first second of watching
      if (action === 'uncomplete') {
        r.watchedRanges = []; r.completedElsewhere = false;
        if (isFinished({ positionSec: r.positionSec, durationSec: r.durationSec, segments: r.sponsor && r.sponsor.segments }, settings)) r.positionSec = 0;
      }
      r.status = statusFromProgress(r, settings);
    } else throw new Error('unknown action ' + action);
    return r;
  }

  /** What a status change can alter: kept so Undo puts back exactly what was there. */
  const UNDO_FIELDS = ['status', 'positionSec', 'watchedRanges', 'completedAt', 'completedElsewhere', 'archivedAt'];
  function undoState(rec) {
    return Object.fromEntries(UNDO_FIELDS.map((k) => [k, rec[k] === undefined ? null : rec[k]]));
  }
  function applyUndo(rec, before, now) {
    now = now || Date.now();
    const r = Object.assign({}, rec, { updatedAt: now, touchedAt: now });
    const clean = sanitiseRecord(Object.assign({}, before, { id: rec.id })); // it came back in a message: check the types
    for (const k of UNDO_FIELDS) if (before && k in before) r[k] = clean[k] === undefined ? null : clean[k];
    return r;
  }

  // ---------- records from outside (imports, backups) ----------
  const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  const NUMBERS = ['durationSec', 'seriesIndex', 'addedAt', 'lastWatchedAt', 'completedAt', 'archivedAt', 'touchedAt', 'positionSec', 'lastPositionSec', 'watchedSec', 'updatedAt'];
  const STRINGS = ['channel', 'channelId', 'uploadDate', 'originalTitle', 'dearrowTitle', 'domTitle', 'seriesId', 'note'];
  /** Copy of o keeping only the listed fields that have the right type. */
  function typed(o, spec) {
    const out = {};
    if (!isObj(o)) return out;
    for (const type of ['number', 'string', 'boolean']) for (const k of spec[type] || []) if (typeof o[k] === type && (type !== 'number' || isFinite(o[k]))) out[k] = o[k];
    return out;
  }
  function cleanChapters(list) {
    return (Array.isArray(list) ? list : []).filter((c) => isObj(c) && isFinite(c.startSec) && c.startSec != null).map((c) => ({ title: String(c.title || ''), startSec: Number(c.startSec) }));
  }
  const strings = (list) => (Array.isArray(list) ? list.filter((x) => typeof x === 'string') : []);

  /**
   * A record from a file, made safe to store: every field has the type the rest of the code expects, the url
   * is rebuilt from the id, and anything malformed falls back to its default. null when there is no id.
   */
  function sanitiseRecord(raw) {
    if (!isObj(raw) || !url.isValidId(raw.id)) return null;
    const r = newRecord(raw.id, typeof raw.addedAt === 'number' && isFinite(raw.addedAt) ? raw.addedAt : undefined);
    Object.assign(r, typed(raw, { number: NUMBERS, string: STRINGS, boolean: ['completedElsewhere'] }));
    for (const k of ['positionSec', 'watchedSec']) r[k] = Math.max(0, r[k]);
    if (typeof raw.channelUrl === 'string' && /^https?:\/\/(www\.)?youtube\.com\//.test(raw.channelUrl)) r.channelUrl = raw.channelUrl;
    if (Object.values(STATUS).includes(raw.status)) r.status = raw.status;
    r.tags = normaliseTags(raw.tags);
    r.chapters = cleanChapters(raw.chapters);
    r.watchedRanges = sponsor.mergeIntervals((Array.isArray(raw.watchedRanges) ? raw.watchedRanges : []).filter((x) => Array.isArray(x) && x.length === 2 && x.every((n) => typeof n === 'number' && isFinite(n))));
    r.availability = Object.assign({}, r.availability, typed(raw.availability, { string: ['reason', 'detail', 'note'], number: ['since', 'checkedAt'] }),
      { state: isObj(raw.availability) && raw.availability.state === 'unavailable' ? 'unavailable' : 'available' });
    r.meta = Object.assign({}, r.meta, typed(raw.meta, { number: ['fetchedAt', 'attempts', 'sweptAt'], string: ['source'] }));
    if (isObj(raw.snapshot)) {
      const s = raw.snapshot;
      r.snapshot = Object.assign({ originalTitle: null, dearrowTitle: null, channel: null, description: null, uploadDate: null },
        typed(s, { string: ['originalTitle', 'dearrowTitle', 'domTitle', 'channel', 'channelId', 'description', 'uploadDate'], number: ['viewCount', 'capturedAt', 'thumbBytes'], boolean: ['hasThumb'] }),
        { tags: strings(s.tags), chapters: cleanChapters(s.chapters) });
    }
    if (isObj(raw.sponsor)) {
      const seg = (Array.isArray(raw.sponsor.segments) ? raw.sponsor.segments : []).filter((s) => isObj(s) && typeof s.category === 'string' && typeof s.start === 'number' && typeof s.end === 'number' && s.end > s.start);
      r.sponsor = Object.assign({ fetchedAt: 0, effectiveDurationSec: null }, typed(raw.sponsor, { number: ['fetchedAt', 'effectiveDurationSec'] }), { segments: seg, categories: strings(raw.sponsor.categories) });
    }
    if (isObj(raw.ryd)) r.ryd = Object.assign({ likes: null, dislikes: null, ratio: null, fetchedAt: null }, typed(raw.ryd, { number: ['likes', 'dislikes', 'ratio', 'fetchedAt'] }));
    if (isObj(raw.addedContext)) {
      r.addedContext = typed(raw.addedContext, {
        string: ['surface', 'source', 'fromVideoId', 'fromVideoTitle', 'query', 'referrer', 'playlist', 'series', 'bookmarkFolder', 'tabUrl'],
        number: ['urlStartSec', 'livePositionSec', 'playlistAddedTs'], boolean: ['gathered', 'searched', 'fromHistory'],
      });
    }
    if (isObj(raw.watchedElsewhere)) r.watchedElsewhere = typed(raw.watchedElsewhere, { number: ['count', 'firstTs', 'lastTs', 'importedAt'] });
    if (isObj(raw.remote)) r.remote = typed(raw.remote, { number: ['pct', 'day', 'at'], string: ['source'] });
    return r;
  }

  /** Merge two records of the same video (import, re-add): furthest position, most advanced status, union of data. */
  function mergeRecords(a, b) {
    if (!a) return b; if (!b) return a;
    const newer = (b.updatedAt || 0) > (a.updatedAt || 0) ? b : a;
    const older = newer === a ? b : a;
    const r = Object.assign({}, older, newer);
    for (const k of Object.keys(r)) if ((newer[k] == null || newer[k] === '') && older[k] != null) r[k] = older[k];
    r.positionSec = Math.max(a.positionSec || 0, b.positionSec || 0);
    r.watchedSec = Math.max(a.watchedSec || 0, b.watchedSec || 0);
    r.watchedRanges = sponsor.mergeIntervals([...(a.watchedRanges || []), ...(b.watchedRanges || [])]);
    r.status = (RANK[a.status] || 0) >= (RANK[b.status] || 0) ? a.status : b.status;
    if (RANK[a.status] === RANK[b.status] && a.status !== b.status) {
      r.status = (a.status === 'archived' && b.status === 'archived') ? 'archived' : 'queued';
    }
    r.addedAt = Math.min(a.addedAt || Infinity, b.addedAt || Infinity);
    if (!isFinite(r.addedAt)) r.addedAt = Date.now();
    r.tags = Array.from(new Set([...(a.tags || []), ...(b.tags || [])]));
    r.note = [a.note, b.note].filter(Boolean).filter((v, i, arr) => arr.indexOf(v) === i).join('\n');
    r.addedContext = a.addedContext || b.addedContext;
    r.snapshot = a.snapshot || b.snapshot;
    if (r.status === 'completed') r.completedAt = r.completedAt || Math.max(a.completedAt || 0, b.completedAt || 0) || null;
    return r;
  }

  /** Remaining seconds, effective (minus skipped SponsorBlock categories) when known. */
  function remaining(rec, categories) {
    if (!rec.durationSec) return null;
    const segs = rec.sponsor && rec.sponsor.segments;
    return sponsor.effectiveRemaining(rec.status === 'completed' ? 0 : rec.positionSec, rec.durationSec, segs, categories);
  }

  function progressPct(rec) {
    if (rec.status === 'completed') return 100;
    if (!rec.durationSec) return 0;
    return Math.min(100, Math.round(100 * (rec.positionSec || 0) / rec.durationSec));
  }

  /** Compact entry for the content-script index: [statusCode, pct]. */
  function indexEntry(rec) {
    const e = [INDEX_CODE[rec.status] || 'q', progressPct(rec)];
    // chapter strip for the thumbnail tooltip: one character per chapter, 1 = watched (max 60)
    const cp = rec.status === 'queued' ? [] : chapterProgress(rec);
    if (cp.length) e.push(cp.slice(0, 60).map((c) => (c.watched || rec.status === 'completed' ? '1' : '0')).join(''));
    return e;
  }

  /** Schema migrations: { [fromVersion]: (data) => data }. data = { records: {id: rec}, settings }. */
  const MIGRATIONS = {
    // 0 -> 1: initial schema. Fill any field missing from older/imported records.
    0: (data) => {
      for (const id of Object.keys(data.records)) data.records[id] = Object.assign(newRecord(id, data.records[id].addedAt), data.records[id]);
      return data;
    },
    // 1 -> 2: tags always stored the way they are typed and matched (Takeout playlist names weren't)
    1: (data) => {
      for (const id of Object.keys(data.records)) data.records[id] = Object.assign({}, data.records[id], { tags: normaliseTags(data.records[id].tags) });
      return data;
    },
  };

  function migrate(data, fromVersion) {
    let v = fromVersion || 0;
    while (v < SCHEMA_VERSION) {
      const step = MIGRATIONS[v];
      if (!step) throw new Error('No migration from schema ' + v);
      data = step(data);
      v++;
    }
    return data;
  }

  return {
    SCHEMA_VERSION, STATUS, RANK, newRecord, applyMeta, displayTitle, startedThreshold, completionThreshold,
    isCompleteAt, isFinished, isWatchable, resumeAt, normaliseTags, undoState, applyUndo, sanitiseRecord, statusFromProgress, applyProgress, manual, lastActivity, archiveDue, fadingInDays, chapterProgress, allChaptersWatched, mergeRecords, remaining, progressPct, indexEntry, migrate,
  };
});
