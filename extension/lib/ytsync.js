/* YouTube watch-history sync: read what I watched on other devices from my own YouTube history and
 * reconcile it with the library. Pure: parsing youtube.com/feed/history data, day labels, and how one
 * remote watch changes one record. The background (bg/ytsync.js) fetches, stores and logs.
 *
 * Rules (agreed design):
 *  - progress only moves forward; a completed video is never un-completed by another device
 *  - at completePct (default 90%) or more watched elsewhere → completed, "watched on another device"
 *  - each record remembers the last remote reading (rec.remote); a reading acts only if it is newer
 *    (a later day) or further (higher %) than that, so Undo / "Not watched" / a reset stay put
 *  - remote progress never adds watch time or watched ranges here and never touches lastWatchedAt
 */
(function (root, factory) {
  const model = (typeof require === 'function') ? require('./model.js') : root.WL.model;
  const url = (typeof require === 'function') ? require('./url.js') : root.WL.url;
  const sources = (typeof require === 'function') ? require('./sources.js') : root.WL.sources;
  const api = factory(model, sources, url);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.WL = root.WL || {}; root.WL.ytsync = api; }
})(globalThis, function (model, sources, url) {
  const DAY = 86400000;
  const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

  /** Text of a YouTube text object: "x", {simpleText}, {content}, {runs:[{text}]}. */
  function textOf(t) {
    if (!t) return '';
    if (typeof t === 'string') return t;
    if (typeof t.simpleText === 'string') return t.simpleText;
    if (typeof t.content === 'string') return t.content;
    if (Array.isArray(t.runs)) return t.runs.map((r) => (r && r.text) || '').join('');
    return '';
  }

  function midnight(ts) { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime(); }
  function daysBefore(ts, n) { const d = new Date(midnight(ts)); d.setDate(d.getDate() - n); return d.getTime(); }

  /** Local midnight of a history section label ("Today", "Yesterday", "Monday", "Dec 3", "3 Dec 2025"), or null. */
  function dayFromLabel(label, now) {
    const s = String(label || '').trim().toLowerCase().replace(/[.,]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!s) return null;
    if (s === 'today') return midnight(now);
    if (s === 'yesterday') return daysBefore(now, 1);
    const wd = WEEKDAYS.indexOf(s);
    if (wd >= 0) {
      for (let n = 1; n <= 7; n++) { const d = daysBefore(now, n); if (new Date(d).getDay() === wd) return d; }
      return null;
    }
    const m = s.match(/^([a-z]+) (\d{1,2})(?: (\d{4}))?$/) || s.match(/^(\d{1,2}) ([a-z]+)(?: (\d{4}))?$/);
    if (!m) return null;
    const [mon, day] = /^\d/.test(m[1]) ? [m[2], m[1]] : [m[1], m[2]];
    const mi = MONTHS.indexOf(mon.slice(0, 3));
    if (mi < 0) return null;
    const today = new Date(midnight(now));
    let y = m[3] ? +m[3] : today.getFullYear();
    let d = new Date(y, mi, +day).getTime();
    if (!m[3] && d > today.getTime()) d = new Date(y - 1, mi, +day).getTime();
    return d;
  }

  /** First number under a key matching re anywhere inside obj (depth-limited). */
  function findNumber(obj, re, depth) {
    if (!obj || typeof obj !== 'object' || (depth || 0) > 12) return null;
    for (const k of Object.keys(obj)) {
      const v = obj[k];
      if (typeof v === 'number' && re.test(k)) return v;
    }
    for (const k of Object.keys(obj)) {
      const v = obj[k];
      if (v && typeof v === 'object') { const r = findNumber(v, re, (depth || 0) + 1); if (r != null) return r; }
    }
    return null;
  }

  function findClock(obj, depth) {
    if (!obj || typeof obj !== 'object' || (depth || 0) > 12) return null;
    for (const k of Object.keys(obj)) {
      const v = obj[k];
      if (typeof v === 'string' && /^\d{1,2}(:\d{2}){1,2}$/.test(v.trim())) return v.trim();
      if (v && typeof v === 'object') { const r = findClock(v, (depth || 0) + 1); if (r) return r; }
    }
    return null;
  }

  function clockToSec(s) {
    if (!s) return null;
    const p = s.split(':').map(Number);
    return p.reduce((a, b) => a * 60 + b, 0) || null;
  }

  const PCT_RE = /^(percentDurationWatched|startPercent|percent\w*|\w*Percent)$/;

  /** One history item from a renderer, or null. Shorts are left out (no progress, not library material). */
  function itemFrom(key, o) {
    if (!o || typeof o !== 'object') return null;
    let id = null, title = '', channel = '', dur = null;
    if (key === 'videoRenderer' || key === 'compactVideoRenderer' || key === 'gridVideoRenderer') {
      id = o.videoId;
      title = textOf(o.title);
      channel = textOf(o.ownerText || o.longBylineText || o.shortBylineText);
      dur = clockToSec(textOf(o.lengthText)) || clockToSec(findClock(o.thumbnailOverlays));
    } else if (key === 'lockupViewModel') {
      if (o.contentType && !/VIDEO/.test(o.contentType)) return null;
      id = o.contentId;
      const md = o.metadata && o.metadata.lockupMetadataViewModel;
      title = md ? textOf(md.title) : '';
      try {
        const rows = md.metadata.contentMetadataViewModel.metadataRows;
        channel = textOf(rows[0].metadataParts[0].text);
      } catch (e) { /* no channel */ }
      dur = clockToSec(findClock(o.contentImage));
    } else return null;
    if (!url.isValidId(id)) return null;
    let pct = findNumber(o, PCT_RE);
    if (pct != null) pct = Math.max(0, Math.min(100, Math.round(pct)));
    return { id, pct, title: title.slice(0, 300) || null, channel: channel.slice(0, 200) || null, durationSec: dur };
  }

  const ITEM_KEYS = ['videoRenderer', 'compactVideoRenderer', 'gridVideoRenderer', 'lockupViewModel'];

  function collectItems(node, out, depth) {
    if (!node || typeof node !== 'object' || depth > 40) return;
    if (Array.isArray(node)) { for (const x of node) collectItems(x, out, depth + 1); return; }
    for (const k of Object.keys(node)) {
      if (ITEM_KEYS.includes(k)) { const it = itemFrom(k, node[k]); if (it) out.push(it); continue; }
      collectItems(node[k], out, depth + 1);
    }
  }

  /** Every video id mentioned under node, whatever kind of card it's on. */
  function collectIds(node, out, depth) {
    if (!node || typeof node !== 'object' || depth > 40) return;
    for (const k of Object.keys(node)) {
      const v = node[k];
      if ((k === 'videoId' || k === 'contentId') && url.isValidId(v)) out.add(v);
      else collectIds(v, out, depth + 1);
    }
  }

  function findAll(node, key, out, depth) {
    if (!node || typeof node !== 'object' || depth > 40) return out;
    if (Array.isArray(node)) { for (const x of node) findAll(x, key, out, depth + 1); return out; }
    for (const k of Object.keys(node)) {
      if (k === key) out.push(node[k]);
      else findAll(node[k], key, out, depth + 1);
    }
    return out;
  }

  function sectionLabel(sec) {
    const h = sec && sec.header;
    if (!h) return null;
    for (const k of Object.keys(h)) {
      const t = h[k] && (textOf(h[k].title) || textOf(h[k].text));
      if (t) return t;
    }
    return null;
  }

  /**
   * Parse ytInitialData of youtube.com/feed/history.
   * Returns { items: [{ id, pct, day, dayLabel, title, channel, durationSec }] newest first, hasMore,
   *   list: [{ day, ids }] every video id under each day, Shorts and unknown kinds of card included }.
   * One entry per video per day (YouTube lists a video once per day, under its latest watch).
   */
  function parseHistory(data, now) {
    now = now || Date.now();
    const items = [];
    const byDay = new Map();
    let unread = false; // a heading we can't place: then the list is no proof of what's missing
    const sections = findAll(data, 'itemSectionRenderer', [], 0);
    const seen = new Set();
    const push = (it, label) => {
      const day = dayFromLabel(label, now);
      const key = it.id + '@' + (day == null ? '?' : day);
      if (seen.has(key)) return;
      seen.add(key);
      items.push(Object.assign(it, { day, dayLabel: label || null }));
    };
    // only items under a day heading: anything else on the page is not history
    for (const sec of sections) {
      const label = sectionLabel(sec);
      if (dayFromLabel(label, now) == null) { if (label) unread = true; continue; }
      const found = [];
      collectItems(sec.contents, found, 0);
      for (const it of found) push(it, label);
      const day = dayFromLabel(label, now);
      if (!byDay.has(day)) byDay.set(day, new Set());
      collectIds(sec.contents, byDay.get(day), 0);
    }
    const list = unread ? [] : [...byDay].sort((a, b) => b[0] - a[0]).map(([day, ids]) => ({ day, ids: [...ids] }));
    const hasMore = findAll(data, 'continuationItemRenderer', [], 0).length > 0;
    return { items, hasMore, list };
  }

  /** Is the history page signed in? From the page's ytcfg. true / false / null (unknown). */
  function signedIn(html) {
    if (/"LOGGED_IN"\s*:\s*true/.test(html)) return true;
    if (/"LOGGED_IN"\s*:\s*false/.test(html)) return false;
    return null;
  }

  /** The signed-in account's id on the page (DATASYNC_ID), to notice an account switch. */
  function accountOf(html) {
    const m = String(html || '').match(/"DATASYNC_ID"\s*:\s*"([^"]+)"/);
    return m ? m[1].split('||')[0] || m[1] : null;
  }

  /**
   * Apply one remote reading to a library record.
   * item = { pct, day, durationSec }. Returns null (nothing to do) or { record, kind } where kind is
   * 'completed' | 'progress' | 'seen' (only the remote memo changed).
   */
  function applyRemote(rec, item, settings, now, source) {
    if (!rec || item.pct == null) return null;
    now = now || Date.now();
    // day: the history-page day of the watch; null for a thumbnail's progress bar (no date)
    const day = item.day == null ? null : item.day;
    const memo = rec.remote || null;
    // act only on something new: a later day, or further than the last reading. A dateless reading is
    // never "newer", so a bar YouTube keeps showing can't undo an Undo or a "Not watched" day after day.
    if (memo && !((day != null && day > (memo.day || 0)) || item.pct > (memo.pct || 0))) return null;
    const r = Object.assign({}, rec, { remote: { pct: item.pct, day: day != null ? day : (memo && memo.day) || null, source: source || sources.HISTORY.YOUTUBE_HISTORY, at: now } });
    if (!r.durationSec && item.durationSec) r.durationSec = item.durationSec;
    if (rec.status === 'completed') return { record: r, kind: 'seen' };
    const dur = r.durationSec || 0;
    // the reading is this browser's own watch (YouTube shows where I left off here): nothing to change.
    // This also keeps an undone "Marked complete" undone.
    if (dur && rec.lastPositionSec != null && (rec.lastWatchedAt || 0) >= (day || 0) && Math.abs(100 * rec.lastPositionSec / dur - item.pct) <= 2) {
      return { record: r, kind: 'seen' };
    }
    const pos = dur ? Math.round(dur * item.pct / 100) : null;
    const segments = r.sponsor && r.sponsor.segments;
    const complete = model.isFinished({ pct: item.pct, durationSec: dur, segments }, settings);
    if (complete) {
      r.status = 'completed'; r.completedAt = now; r.completedElsewhere = true; r.archivedAt = null;
      if (pos != null && pos > (r.positionSec || 0)) r.positionSec = pos;
      return { record: r, kind: 'completed' };
    }
    // YouTube's percentage is coarse (1% of a 3-hour video is ~2 min): only move on a clear gain
    const margin = Math.max(30, dur * 0.02);
    if (pos != null && pos > (r.positionSec || 0) + margin) {
      r.positionSec = pos;
      const next = model.statusFromProgress(r, settings);
      if (r.status === 'queued' || r.status === 'archived') { r.status = next; if (next !== 'archived') r.archivedAt = null; }
      return { record: r, kind: 'progress' };
    }
    return { record: r, kind: 'seen' };
  }

  /** Did the history page skip something since the last sync? (one page didn't reach it) */
  function hasGap(items, hasMore, lastOkAt) {
    if (!hasMore || !lastOkAt || !items.length) return false;
    const days = items.map((i) => i.day).filter((d) => d != null);
    if (!days.length) return false;
    return Math.min.apply(null, days) > midnight(lastOkAt);
  }

  /**
   * Which synced history entries does YouTube's own list contradict? (They were logged from something on
   * the page that wasn't the history list.) list = [{ day, ids }] newest first, as YouTube shows it;
   * more = the list goes on past the last day. events = historical_watch events.
   * An entry for day D is false when D is fully shown and the video isn't listed on D or any later day
   * (YouTube lists a video once, under its latest watch, so an earlier real watch shows under a later day).
   * listAt = when the list was loaded: entries logged after that are newer than the list, so not judged.
   * Returns the event ids to delete, or [] when the list can't be judged.
   */
  function contradicted(list, more, events, now, listAt) {
    const until = listAt == null ? now : Math.min(now, listAt);
    if (!list.length || list.some((s) => s.day == null)) return [];
    for (let i = 1; i < list.length; i++) if (!(list[i].day < list[i - 1].day)) return [];
    const oldest = list[list.length - 1].day;
    const from = more ? oldest + DAY : oldest; // the last day shown may continue on the next page
    const byDay = new Map(list.map((s) => [s.day, new Set(s.ids)]));
    const out = [];
    for (const e of events) {
      if (!e || e.type !== 'historical_watch' || !e.data || e.data.source !== sources.HISTORY.YOUTUBE_HISTORY || e.surface !== 'youtube_history') continue;
      const d = midnight(e.ts);
      if (d < from || e.ts > until) continue;
      if (byDay.has(d) && byDay.get(d).has(e.videoId)) continue;
      if (list.some((s) => s.day > d && byDay.get(s.day).has(e.videoId))) continue;
      out.push(e.id);
    }
    return out;
  }

  /** Timestamp to log a remote watch at: now for today, else midday of that day. */
  function watchTs(day, now) {
    if (day == null || day >= midnight(now)) return now;
    return day + DAY / 2;
  }

  return { textOf, midnight, dayFromLabel, parseHistory, contradicted, itemFrom, signedIn, accountOf, applyRemote, hasGap, watchTs, DAY };
});
