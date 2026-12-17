/* Library record model: the full data model, status transitions, completion rules, merge. Pure. */
(function (root, factory) {
  const sponsor = (typeof require === 'function') ? require('./sponsor.js') : root.WL.sponsor;
  const api = factory(sponsor);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.WL = root.WL || {}; root.WL.model = api; }
})(globalThis, function (sponsor) {
  const SCHEMA_VERSION = 1;
  const STATUS = { QUEUED: 'queued', IN_PROGRESS: 'in_progress', COMPLETED: 'completed', ARCHIVED: 'archived' };
  /** For merging: higher means "more advanced". Archived ranks with queued. */
  const RANK = { queued: 0, archived: 0, in_progress: 1, completed: 2 };
  const INDEX_CODE = { queued: 'q', in_progress: 'i', completed: 'c', archived: 'a' };

  /** A fresh record with every field of the full spec, so later features never need a migration. */
  function newRecord(id, now) {
    now = now || Date.now();
    return {
      id,
      url: 'https://www.youtube.com/watch?v=' + id,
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
   * Apply a progress report. p = { positionSec, watchedDelta, durationSec, ended, ranges, authoritative, noAutoComplete }.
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
      if (p.authoritative || pos >= (r.positionSec || 0)) r.positionSec = pos;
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
      else if (!p.noAutoComplete && isCompleteAt(r.positionSec, r.durationSec, segments, settings)) {
        r.status = STATUS.COMPLETED;
        reason = r.positionSec >= completionThreshold(r.durationSec, settings) ? 'threshold' : 'only_outro_left';
      } else if (!p.noAutoComplete && allChaptersWatched(r, settings.sbCategories)) {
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
      // "not watched": forget which chapters were seen, or completion-by-chapters would come straight back
      if (action === 'uncomplete') r.watchedRanges = [];
      r.status = statusFromProgress(r, settings);
    } else throw new Error('unknown action ' + action);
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
    isCompleteAt, statusFromProgress, applyProgress, manual, lastActivity, archiveDue, fadingInDays, chapterProgress, allChaptersWatched, mergeRecords, remaining, progressPct, indexEntry, migrate,
  };
});
