/* Google Takeout parsing and import planning (spec 11.2). Pure: no browser APIs.
 * Accepts YouTube watch history (HTML and JSON), playlist CSVs (incl. Watch later), and recognises
 * search history / subscriptions / playlist index files so they can be reported as not imported. */
(function (root, factory) {
  const url = (typeof require === 'function') ? require('./url.js') : root.WL.url;
  const api = factory(url);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.WL = root.WL || {}; root.WL.takeout = api; }
})(globalThis, function (U) {
  const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11 };
  // Offsets in minutes for the zone abbreviations Takeout prints (it uses the account's zone).
  const ZONES = {
    GMT: 0, UTC: 0, UT: 0, Z: 0, WET: 0, BST: 60, IST: 60, WEST: 60, CET: 60, CEST: 120, EET: 120, EEST: 180,
    MSK: 180, EST: -300, EDT: -240, CST: -360, CDT: -300, MST: -420, MDT: -360, PST: -480, PDT: -420,
    AKST: -540, AKDT: -480, HST: -600, AEST: 600, AEDT: 660, ACST: 570, ACDT: 630, AWST: 480, NZST: 720, NZDT: 780, JST: 540, KST: 540, SGT: 480,
  };

  function zoneOffset(z) {
    if (!z) return null;
    z = z.toUpperCase();
    if (z in ZONES) return ZONES[z];
    const m = /^(?:GMT|UTC)?([+-])(\d{1,2})(?::?(\d\d))?$/.exec(z);
    if (m) return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] || 0));
    return null;
  }

  /**
   * Takeout's HTML dates follow the account language, e.g. "17 Dec 2026, 09:55:38 GMT" (en-GB) or
   * "Dec 17, 2026, 9:55:38 AM GMT" (en-US). Returns { ts, zoneKnown } or null.
   */
  function parseDate(str) {
    if (!str) return null;
    const s = String(str).replace(/[   ]/g, ' ').replace(/,/g, ' ').replace(/\s+/g, ' ').trim();
    if (/^\d{4}-\d\d-\d\dT/.test(s)) { const t = Date.parse(s); return isFinite(t) ? { ts: t, zoneKnown: true } : null; }
    const T = '(\\d{1,2}):(\\d\\d)(?::(\\d\\d))?(?: ?([AaPp])\\.? ?[Mm]\\.?)?(?: (\\S+))?$';
    let d, mon, y, rest;
    let m = new RegExp('^(\\d{1,2}) ([A-Za-z]{3,})\\.? (\\d{4}) ' + T).exec(s);
    if (m) { d = m[1]; mon = m[2]; y = m[3]; rest = m.slice(4); }
    else {
      m = new RegExp('^([A-Za-z]{3,})\\.? (\\d{1,2}) (\\d{4}) ' + T).exec(s);
      if (!m) return null;
      mon = m[1]; d = m[2]; y = m[3]; rest = m.slice(4);
    }
    const mi = MONTHS[mon.slice(0, 4).toLowerCase()] != null ? MONTHS[mon.slice(0, 4).toLowerCase()] : MONTHS[mon.slice(0, 3).toLowerCase()];
    if (mi == null) return null;
    let [hh, mm, ss, ap, zone] = rest;
    hh = Number(hh);
    if (ap) { ap = ap.toLowerCase(); if (ap === 'p' && hh < 12) hh += 12; if (ap === 'a' && hh === 12) hh = 0; }
    const off = zoneOffset(zone);
    const ts = Date.UTC(Number(y), mi, Number(d), hh, Number(mm), Number(ss || 0)) - (off || 0) * 60000;
    return isFinite(ts) ? { ts, zoneKnown: off != null } : null;
  }

  const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', emsp: ' ', ensp: ' ', thinsp: ' ' };
  function decode(s) {
    return String(s || '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e) => {
      if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return isFinite(n) ? String.fromCodePoint(n) : all; }
      const v = ENTITIES[e.toLowerCase()]; return v != null ? v : all;
    });
  }
  const stripTags = (s) => decode(String(s || '').replace(/<[^>]*>/g, '')).replace(/[  ]/g, ' ').trim();

  function channelIdFrom(href) {
    const m = /\/channel\/(UC[\w-]{22})/.exec(href || '');
    return m ? m[1] : null;
  }

  /** One watch entry. title is null when Takeout only had the URL (deleted/private videos). */
  function makeWatch(o) {
    const p = U.parseVideoUrl(o.href);
    if (!p || !p.id) return null;
    let title = o.title ? o.title.trim() : null;
    if (title && (/^https?:\/\//.test(title) || title === p.id)) title = null;
    return {
      id: p.id, ts: o.ts, title, channel: o.channel || null, channelId: channelIdFrom(o.channelHref),
      product: o.product === 'YouTube Music' || /music\.youtube\.com/.test(o.href) ? 'music' : 'youtube',
    };
  }

  /** Watch history, HTML format. Returns { watches, skipped: {posts, ads, other, badDate}, zoneUnknown }. */
  function parseWatchHistoryHtml(html) {
    const out = { watches: [], skipped: { posts: 0, ads: 0, other: 0, badDate: 0 }, zoneUnknown: 0, format: 'html' };
    const cells = String(html).split('class="outer-cell');
    for (let i = 1; i < cells.length; i++) {
      const c = cells[i];
      const prodM = /mdl-typography--title">([\s\S]*?)<br/.exec(c);
      const product = prodM ? stripTags(prodM[1]) : null;
      const bodyM = /mdl-typography--body-1">([\s\S]*?)<\/div>/.exec(c);
      if (!bodyM) { out.skipped.other++; continue; }
      const body = bodyM[1];
      const capM = /mdl-typography--caption">([\s\S]*?)<\/div>/.exec(c);
      if (capM && /From Google Ads/i.test(capM[1])) { out.skipped.ads++; continue; }
      const anchors = [];
      body.replace(/<a href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g, (_, h, t) => { anchors.push({ href: decode(h), text: stripTags(t) }); return ''; });
      const parts = body.split(/<br\s*\/?>/).map(stripTags).filter(Boolean);
      const date = parseDate(parts[parts.length - 1]);
      if (!anchors.length || !/\/watch\?|youtu\.be\//.test(anchors[0].href)) {
        if (/\/post\/|a post/.test(body)) out.skipped.posts++; else out.skipped.other++;
        continue;
      }
      if (!date) { out.skipped.badDate++; continue; }
      if (!date.zoneKnown) out.zoneUnknown++;
      const ch = anchors[1] && /\/channel\/|\/@|\/c\/|\/user\//.test(anchors[1].href) ? anchors[1] : null;
      const w = makeWatch({ href: anchors[0].href, title: anchors[0].text, channel: ch && ch.text, channelHref: ch && ch.href, ts: date.ts, product });
      if (w) out.watches.push(w); else out.skipped.other++;
    }
    return out;
  }

  /** Watch history, JSON format: [{header, title: "Watched …", titleUrl, subtitles:[{name,url}], time, details}]. */
  function parseWatchHistoryJson(data) {
    const out = { watches: [], skipped: { posts: 0, ads: 0, other: 0, badDate: 0 }, zoneUnknown: 0, format: 'json' };
    const arr = Array.isArray(data) ? data : [];
    for (const e of arr) {
      if (!e || typeof e !== 'object') { out.skipped.other++; continue; }
      if ((e.details || []).some((d) => d && /From Google Ads/i.test(d.name || ''))) { out.skipped.ads++; continue; }
      if (!e.titleUrl || !/\/watch\?|youtu\.be\//.test(e.titleUrl)) { if (/\/post\/|a post/i.test((e.titleUrl || '') + (e.title || ''))) out.skipped.posts++; else out.skipped.other++; continue; }
      const ts = Date.parse(e.time);
      if (!isFinite(ts)) { out.skipped.badDate++; continue; }
      const sub = (e.subtitles || [])[0] || {};
      const title = String(e.title || '').replace(/^(Watched|Played|Viewed)\s+/, '');
      const w = makeWatch({ href: e.titleUrl, title, channel: sub.name, channelHref: sub.url, ts, product: e.header });
      if (w) out.watches.push(w); else out.skipped.other++;
    }
    return out;
  }

  /** Minimal CSV (quoted fields, "" escapes, CRLF). Returns array of rows. */
  function parseCsv(text) {
    const rows = []; let row = []; let f = ''; let q = false;
    const s = String(text).replace(/^﻿/, '');
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (q) { if (ch === '"') { if (s[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += ch; continue; }
      if (ch === '"') q = true;
      else if (ch === ',') { row.push(f); f = ''; }
      else if (ch === '\n' || ch === '\r') { if (ch === '\r' && s[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
      else f += ch;
    }
    if (f !== '' || row.length) { row.push(f); rows.push(row); }
    return rows.filter((r) => r.some((x) => x.trim() !== ''));
  }

  function playlistNameFromFile(name) {
    return String(name || 'Playlist').replace(/^.*[\\/]/, '').replace(/\.csv$/i, '').replace(/-videos$/i, '').replace(/^Watch later$/i, 'Watch later').trim() || 'Playlist';
  }

  /** Playlist CSV (current "Video ID,Playlist Video Creation Timestamp" or older header-block format). */
  function parsePlaylistCsv(text, fileName) {
    const rows = parseCsv(text);
    const hi = rows.findIndex((r) => r.some((x) => /^video id$/i.test(x.trim())));
    if (hi < 0) return null;
    const head = rows[hi].map((x) => x.trim().toLowerCase());
    const iId = head.indexOf('video id');
    const iTs = head.findIndex((x) => /timestamp|time added|added/.test(x));
    const items = [];
    for (const r of rows.slice(hi + 1)) {
      const id = (r[iId] || '').trim();
      if (!U.isValidId(id)) continue;
      const t = iTs >= 0 ? Date.parse((r[iTs] || '').trim().replace(/^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) UTC$/, '$1T$2Z')) : NaN;
      items.push({ id, addedTs: isFinite(t) ? t : null });
    }
    return { name: playlistNameFromFile(fileName), items };
  }

  /** What kind of Takeout file is this? 'watch_html' | 'watch_json' | 'search' | 'playlist' | 'playlist_index' | 'subscriptions' | 'unknown' */
  function detect(fileName, head) {
    const n = String(fileName || '').toLowerCase();
    const h = String(head || '').slice(0, 4000);
    if (/search-history/.test(n)) return 'search';
    if (/watch-history\.json$/.test(n)) return 'watch_json';
    if (/watch-history\.html?$/.test(n)) return 'watch_html';
    if (/\.csv$/.test(n)) {
      if (/subscriptions/.test(n) || /^channel id,/im.test(h)) return 'subscriptions';
      if (/video id/i.test(h)) return 'playlist';
      if (/playlist id/i.test(h)) return 'playlist_index';
      return 'unknown';
    }
    if (/\.json$/.test(n) && /"titleUrl"/.test(h)) return /Searched for/.test(h) ? 'search' : 'watch_json';
    if (/\.html?$/.test(n) && /outer-cell/.test(h)) return /Searched for/.test(h) && !/Watched/.test(h) ? 'search' : 'watch_html';
    return 'unknown';
  }

  /** Keys for de-duplication across re-imports. */
  const watchKey = (w) => w.id + '@' + Math.floor(w.ts / 1000);

  /** Watches whose key is not in `logged` (an array or Set of watchKey strings). */
  function notLogged(watches, logged) {
    const have = logged instanceof Set ? logged : new Set(logged || []);
    return watches.filter((w) => !have.has(watchKey(w)));
  }

  /** Remove exact duplicates (same video, same second) inside one file set. Sorted newest first. */
  function dedupe(watches) {
    const seen = new Set(); const out = [];
    for (const w of watches.slice().sort((a, b) => b.ts - a.ts)) { const k = watchKey(w); if (!seen.has(k)) { seen.add(k); out.push(w); } }
    return out;
  }

  const HERE_WINDOW_MS = 2 * 3600000;

  /**
   * Review list: library videos (not completed/archived) watched somewhere after I saved them.
   * YouTube history also records watching in this browser, so a history entry within 2 h of one of my
   * local watch sessions (watch_start events, localStarts = { id: [ts…] }) counts as "here".
   * suggest=true pre-ticks "mark completed":
   *  - queued: watched elsewhere after saving
   *  - in progress: the same, but only when local sessions are on record to tell the two apart
   *    (otherwise my own partial watching here could look like "elsewhere")
   */
  function planHistory(records, watches, localStarts) {
    localStarts = localStarts || {};
    const byId = new Map();
    for (const w of watches) { const a = byId.get(w.id); if (a) a.push(w); else byId.set(w.id, [w]); }
    const out = [];
    for (const r of records) {
      if (!r || r.status === 'completed' || r.status === 'archived') continue;
      const ws = byId.get(r.id);
      if (!ws) continue;
      const after = ws.filter((w) => w.ts > (r.addedAt || 0) + 60000);
      if (!after.length) continue;
      // my watch sessions here: logged watch_start events, plus the record's own last watch (the log
      // may be gone, e.g. a temporary add-on restarted, while the record survived via export/import)
      const local = (localStarts[r.id] || []).concat(r.lastWatchedAt ? [r.lastWatchedAt] : []);
      const elsewhere = after.filter((w) => !local.some((t) => Math.abs(w.ts - t) < HERE_WINDOW_MS));
      const latest = (elsewhere.length ? elsewhere : after).reduce((a, b) => (b.ts > a.ts ? b : a));
      let reason = elsewhere.length ? 'watched_elsewhere' : 'probably_this_browser';
      let suggest = !!elsewhere.length;
      if (suggest && r.status === 'in_progress' && !local.length) { suggest = false; reason = 'in_progress_unsure'; }
      out.push({
        id: r.id, status: r.status, positionSec: r.positionSec || 0, durationSec: r.durationSec || null,
        title: r.originalTitle || r.domTitle || latest.title || r.id, channel: r.channel || latest.channel || null,
        count: after.length, elsewhereCount: elsewhere.length, lastTs: latest.ts, suggest, reason,
      });
    }
    return out.sort((a, b) => b.lastTs - a.lastTs);
  }

  /** Per-video facts for every library video seen in history (for the record's watchedElsewhere field). */
  function historyFacts(records, watches) {
    const ids = new Set(records.map((r) => r.id));
    const facts = {};
    for (const w of watches) {
      if (!ids.has(w.id)) continue;
      const f = facts[w.id] || (facts[w.id] = { count: 0, firstTs: w.ts, lastTs: w.ts });
      f.count++; f.firstTs = Math.min(f.firstTs, w.ts); f.lastTs = Math.max(f.lastTs, w.ts);
    }
    return facts;
  }

  return {
    parseDate, decode, parseWatchHistoryHtml, parseWatchHistoryJson, parseCsv, parsePlaylistCsv, playlistNameFromFile,
    detect, watchKey, notLogged, dedupe, planHistory, historyFacts,
  };
});
