/* Parsing YouTube page data, oEmbed and DeArrow responses. Pure. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.WL = root.WL || {}; root.WL.parse = api; }
})(globalThis, function () {
  /** Find `marker` in text and parse the balanced JSON object that follows it. Returns object or null. */
  function extractJsonAfter(text, marker) {
    if (!text) return null;
    let i = text.indexOf(marker);
    if (i < 0) return null;
    i = text.indexOf('{', i + marker.length);
    if (i < 0) return null;
    let depth = 0, inStr = false, esc = false;
    for (let j = i; j < text.length; j++) {
      const c = text[j];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
      } else if (c === '"') inStr = true;
      else if (c === '{') depth++;
      else if (c === '}') {
        depth--;
        if (depth === 0) {
          try { return JSON.parse(text.slice(i, j + 1)); } catch (e) { return null; }
        }
      }
    }
    return null;
  }

  function extractPlayerResponse(html) {
    return extractJsonAfter(html, 'var ytInitialPlayerResponse = ') || extractJsonAfter(html, 'ytInitialPlayerResponse = ');
  }
  function extractInitialData(html) {
    return extractJsonAfter(html, 'var ytInitialData = ') || extractJsonAfter(html, 'ytInitialData = ');
  }

  /** Map playabilityStatus to availability. */
  function availabilityFrom(ps) {
    if (!ps || !ps.status || ps.status === 'OK' || ps.status === 'LIVE_STREAM_OFFLINE') return { state: 'available', reason: null };
    const reasonText = [ps.reason, ps.errorScreen && JSON.stringify(ps.errorScreen).slice(0, 400)].filter(Boolean).join(' ').toLowerCase();
    let reason = 'unknown';
    if (/private/.test(reasonText)) reason = 'private';
    else if (/terminated/.test(reasonText)) reason = 'account_terminated';
    else if (/country|region/.test(reasonText)) reason = 'region_blocked';
    else if (/removed|deleted|unavailable|does not exist|no longer/.test(reasonText)) reason = 'deleted';
    else if (ps.status === 'LOGIN_REQUIRED') return { state: 'available', reason: null, note: 'login_required' };
    else if (ps.status === 'AGE_CHECK_REQUIRED' || ps.status === 'CONTENT_CHECK_REQUIRED') return { state: 'available', reason: null, note: 'age_check' };
    return { state: 'unavailable', reason, detail: ps.reason || ps.status };
  }

  /** Fields from ytInitialPlayerResponse. `expectId` guards against stale SPA data. */
  function playerResponseToMeta(pr, expectId) {
    if (!pr || !pr.videoDetails) return pr && pr.playabilityStatus ? { availability: availabilityFrom(pr.playabilityStatus) } : null;
    const vd = pr.videoDetails;
    if (expectId && vd.videoId && vd.videoId !== expectId) return null;
    const mf = (pr.microformat && pr.microformat.playerMicroformatRenderer) || {};
    const desc = vd.shortDescription || '';
    const meta = {
      originalTitle: vd.title || null,
      channel: vd.author || mf.ownerChannelName || null,
      channelId: vd.channelId || mf.externalChannelId || null,
      channelUrl: mf.ownerProfileUrl || (vd.channelId ? 'https://www.youtube.com/channel/' + vd.channelId : null),
      durationSec: Number(vd.lengthSeconds) || null,
      uploadDate: mf.uploadDate || mf.publishDate || null,
      description: desc,
      tags: Array.isArray(vd.keywords) ? vd.keywords.slice(0, 50) : [],
      viewCount: vd.viewCount != null ? Number(vd.viewCount) : null,
      isLive: !!vd.isLiveContent,
      isLiveNow: !!(vd.isLive || (mf.liveBroadcastDetails && mf.liveBroadcastDetails.isLiveNow)),
      category: mf.category || null,
      availability: availabilityFrom(pr.playabilityStatus),
      chapters: parseDescriptionChapters(desc),
    };
    return meta;
  }

  /** Chapters from ytInitialData (searches for chapterRenderer objects). */
  function findChapters(data) {
    const out = [];
    const seen = new Set();
    (function walk(o, depth) {
      if (!o || typeof o !== 'object' || depth > 40 || out.length > 300) return;
      if (o.chapterRenderer) {
        const c = o.chapterRenderer;
        const title = (c.title && (c.title.simpleText || (c.title.runs || []).map((r) => r.text).join(''))) || '';
        const startSec = Math.round((c.timeRangeStartMillis || 0) / 1000);
        const key = startSec + '|' + title;
        if (!seen.has(key)) { seen.add(key); out.push({ title, startSec }); }
        return;
      }
      for (const k in o) walk(o[k], depth + 1);
    })(data, 0);
    out.sort((a, b) => a.startSec - b.startSec);
    return out;
  }

  /** Chapters from description timestamps, using YouTube's rules: first at 0:00, at least 3, ascending. */
  function parseDescriptionChapters(desc) {
    if (!desc) return [];
    const lines = String(desc).split(/\r?\n/);
    const out = [];
    const re = /^\s*(?:[-–•▶︎►*]\s*)?\(?((?:\d{1,2}:)?\d{1,2}:\d{2})\)?\s*(?:[-–—:|]\s*)?(.+?)\s*$/;
    const re2 = /^\s*(.+?)\s*[-–—:|]?\s*\(?((?:\d{1,2}:)?\d{1,2}:\d{2})\)?\s*$/;
    for (const line of lines) {
      let m = line.match(re);
      let ts, title;
      if (m) { ts = m[1]; title = m[2]; }
      else if ((m = line.match(re2))) { ts = m[2]; title = m[1]; }
      else continue;
      const sec = ts.split(':').reduce((a, p) => a * 60 + Number(p), 0);
      out.push({ title: title.trim(), startSec: sec });
    }
    if (out.length < 3 || out[0].startSec !== 0) return [];
    for (let i = 1; i < out.length; i++) if (out[i].startSec <= out[i - 1].startSec) return [];
    return out;
  }

  function oembedToMeta(json) {
    if (!json || typeof json !== 'object') return null;
    return {
      originalTitle: json.title || null,
      channel: json.author_name || null,
      channelUrl: json.author_url || null,
    };
  }

  /** DeArrow: apply its title display rules: drop a leading '>' (means "keep as typed"), skip `original` titles. */
  function cleanDeArrowTitle(t) {
    if (!t) return null;
    let s = String(t).trim();
    if (s.startsWith('>')) s = s.slice(1).trim();
    return s || null;
  }

  /** Pick the title DeArrow would show from a /api/branding/{prefix} response. */
  function brandingToTitle(json, videoId) {
    const entry = json && json[videoId];
    if (!entry || !Array.isArray(entry.titles)) return null;
    const t = entry.titles.find((x) => !x.original && (x.locked || (x.votes || 0) >= 0));
    return t ? cleanDeArrowTitle(t.title) : null;
  }

  /** Return YouTube Dislike /votes response → stored shape (null if unusable). */
  function rydToVotes(json) {
    if (!json || typeof json.likes !== 'number' || typeof json.dislikes !== 'number') return null;
    const total = json.likes + json.dislikes;
    return { likes: json.likes, dislikes: json.dislikes, ratio: total ? json.likes / total : null, fetchedAt: Date.now() };
  }

  /** Weekly availability check: decide from the oEmbed status, and the watch page's playability when that's unclear. */
  function availabilityFromOembed(status) {
    if (status === 200) return { state: 'available', reason: null };
    if (status === 429 || status >= 500 || !status) return undefined; // transient: try again later
    return null; // 401/403/404…: private, deleted, terminated, region-blocked or just not embeddable: ask the watch page
  }

  return {
    rydToVotes, availabilityFromOembed,
    extractJsonAfter, extractPlayerResponse, extractInitialData, availabilityFrom, playerResponseToMeta,
    findChapters, parseDescriptionChapters, oembedToMeta, cleanDeArrowTitle, brandingToTitle,
  };
});
