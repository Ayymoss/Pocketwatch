/* Background metadata queue: fills gaps from the watch page (ytInitialPlayerResponse/ytInitialData),
 * oEmbed as fallback, snapshot thumbnail, SponsorBlock segments and DeArrow titles.
 * Rate-limited, persisted in storage (survives event-page suspension), never blocks saving. */
(function (root) {
  const { parse, model, sponsor, store, log, db, url: U } = root.WL;
  const GAP_MS = 2500;           // between YouTube fetches
  const MAX_ATTEMPTS = 5;
  let running = false;
  let backoffUntil = 0;

  async function loadQueue() { const { metaQueue } = await browser.storage.local.get('metaQueue'); return metaQueue || []; }
  async function saveQueue(q) { await browser.storage.local.set({ metaQueue: q }); }
  // Every read-modify-write of the queue goes through this chain, so concurrent enqueues (Gather runs
  // several saves at once) and the runner never overwrite each other.
  let qLock = Promise.resolve();
  function withQueue(fn) {
    const p = qLock.then(async () => { const q = await loadQueue(); const out = await fn(q); await saveQueue(q); return out; });
    qLock = p.catch(() => {});
    return p;
  }

  /** Queue work for a video. tasks: 'meta' | 'thumb' | 'sponsor' | 'branding'. */
  async function enqueue(id, tasks) {
    await withQueue((q) => {
      let item = q.find((x) => x.id === id);
      if (!item) { item = { id, tasks: [], attempts: 0, nextAt: 0 }; q.push(item); }
      for (const t of tasks) if (!item.tasks.includes(t)) item.tasks.push(t);
    });
    kick();
  }

  function kick() { if (!running) run().catch((e) => log.error('meta_run', e)); }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function run() {
    running = true;
    try {
      for (;;) {
        if (Date.now() < backoffUntil) return;
        const q = await loadQueue();
        const now = Date.now();
        const item = q.find((x) => x.nextAt <= now);
        if (!item) return;
        if (!(await store.get(item.id))) {
          // removed from the library meanwhile: drop it without spending a fetch slot
          await withQueue((q2) => { const i = q2.findIndex((x) => x.id === item.id); if (i >= 0) q2.splice(i, 1); });
          continue;
        }
        const remaining = [];
        for (const task of item.tasks) {
          let ok = false;
          try { ok = await doTask(item.id, task); } catch (e) { ok = false; await log.error('meta_task_' + task, e); }
          if (!ok) remaining.push(task);
        }
        await withQueue((q2) => {
          const idx = q2.findIndex((x) => x.id === item.id);
          if (idx < 0) return;
          // keep tasks added while we were working
          const added = q2[idx].tasks.filter((t) => !item.tasks.includes(t));
          const left = remaining.concat(added);
          if (!left.length || q2[idx].attempts + 1 >= MAX_ATTEMPTS && !added.length) q2.splice(idx, 1);
          else { q2[idx].tasks = left; q2[idx].attempts = remaining.length ? q2[idx].attempts + 1 : q2[idx].attempts; q2[idx].nextAt = Date.now() + (remaining.length ? 60000 * Math.pow(3, q2[idx].attempts) : 0); }
        });
        await sleep(GAP_MS);
      }
    } finally { running = false; }
  }

  async function doTask(id, task) {
    const rec = await store.get(id);
    if (!rec) return true; // removed meanwhile
    const settings = await store.getSettings();
    if (task === 'meta') return fetchMeta(id, rec);
    if (task === 'thumb') return fetchThumb(id);
    if (task === 'sponsor') return settings.intSponsorBlock ? fetchSponsor(id, settings) : true;
    if (task === 'branding') return settings.intDeArrow ? fetchBranding(id) : true;
    if (task === 'ryd') return settings.intRYD && (await rydAllowed()) ? fetchRYD(id) : true;
    return true;
  }

  async function timedFetch(url, opts) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 20000);
    try { return await fetch(url, Object.assign({ signal: ctl.signal }, opts || {})); } finally { clearTimeout(t); }
  }

  function handleRateLimit(res) {
    if (res.status === 429 || res.status === 503) { backoffUntil = Date.now() + 10 * 60000; return true; }
    return false;
  }

  /** Watch page → player response + chapters. Falls back to oEmbed for title/channel. */
  async function fetchMeta(id, rec) {
    const t0 = Date.now();
    let meta = null, source = null, status = 0, chapters = [];
    try {
      const res = await timedFetch(U.canonicalUrl(id) + '&hl=en', { credentials: 'include' });
      status = res.status;
      if (handleRateLimit(res)) throw new Error('rate limited');
      if (res.ok) {
        const html = await res.text();
        meta = parse.playerResponseToMeta(parse.extractPlayerResponse(html), id);
        const initial = parse.extractInitialData(html);
        if (initial) chapters = parse.findChapters(initial);
        if (meta) source = 'watch_page';
      }
    } catch (e) {
      if (!e || e.message !== 'rate limited') log.error('meta_watch_page', e); // fall through to oEmbed
    }
    if (!meta || !meta.originalTitle) {
      try {
        const res = await timedFetch(U.oembedUrl(id));
        status = status || res.status;
        if (res.ok) {
          meta = Object.assign({}, meta || {}, parse.oembedToMeta(await res.json()));
          source = source ? source + '+oembed' : 'oembed';
        } else if ((res.status === 401 || res.status === 403 || res.status === 404) && !(meta && meta.availability)) {
          meta = Object.assign({}, meta || {}, { availability: { state: 'unavailable', reason: res.status === 401 ? 'private' : 'deleted', detail: 'oembed ' + res.status } });
        }
      } catch (e) { /* ignore */ }
    }
    // oEmbed only knows the title and channel: use those now, but the job isn't done until the watch page has
    // answered (length, chapters, description), or the video is known to be gone
    const gone = !!(meta && meta.availability && meta.availability.state === 'unavailable');
    const ok = gone || !!(meta && meta.originalTitle && source.startsWith('watch_page'));
    await log.record({ type: 'metadata_fetch', videoId: id, data: { ok, source, status, ms: Date.now() - t0 } });
    if (!meta) return false;
    if (chapters.length) meta.chapters = chapters;
    const settings = await store.getSettings();
    await store.update(id, (cur) => {
      if (!cur) return null;
      const m = Object.assign({}, meta);
      if (m.availability && m.availability.state === 'unavailable' && cur.availability.state !== 'unavailable') m.availability.since = Date.now();
      if (m.availability) m.availability.checkedAt = Date.now();
      let r = model.applyMeta(cur, m);
      r.meta = Object.assign({}, cur.meta, ok ? { fetchedAt: Date.now(), source } : { source });
      // duration may only be known now: re-check whether the saved position means "started"
      if (r.status === 'queued' && r.positionSec) r.status = model.statusFromProgress(r, settings);
      // complete the snapshot with what only the page has
      r.snapshot = Object.assign({}, cur.snapshot || {}, {
        originalTitle: r.originalTitle, channel: r.channel, channelId: r.channelId,
        description: (cur.snapshot && cur.snapshot.description) || meta.description || null,
        uploadDate: r.uploadDate, tags: (cur.snapshot && cur.snapshot.tags && cur.snapshot.tags.length ? cur.snapshot.tags : meta.tags) || [],
        chapters: r.chapters, viewCount: meta.viewCount != null ? meta.viewCount : (cur.snapshot && cur.snapshot.viewCount),
        capturedAt: (cur.snapshot && cur.snapshot.capturedAt) || Date.now(),
      });
      r.updatedAt = Date.now();
      return r;
    });
    return ok;
  }

  async function fetchThumb(id) {
    try {
      const res = await timedFetch('https://i.ytimg.com/vi/' + id + '/mqdefault.jpg');
      if (!res.ok) return res.status === 404;
      const blob = await res.blob();
      await db.putThumb(id, blob);
      await store.update(id, (cur) => cur ? Object.assign({}, cur, { snapshot: Object.assign({}, cur.snapshot || {}, { hasThumb: true, thumbBytes: blob.size }) }) : null);
      return true;
    } catch (e) { return false; }
  }

  async function hashPrefix(id) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(id));
    return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 4);
  }

  async function fetchSponsor(id, settings) {
    const t0 = Date.now();
    const prefix = await hashPrefix(id);
    const cats = encodeURIComponent(JSON.stringify(root.WL.settings.SB_CATEGORIES));
    let res;
    try { res = await timedFetch(`https://sponsor.ajay.app/api/skipSegments/${prefix}?categories=${cats}`); }
    catch (e) { await log.record({ type: 'integration_fetch', videoId: id, data: { service: 'sponsorblock', ok: false, error: 'network' } }); return false; }
    await log.record({ type: 'integration_fetch', videoId: id, data: { service: 'sponsorblock', ok: res.ok || res.status === 404, status: res.status, ms: Date.now() - t0 } });
    if (res.status === 429) { backoffUntil = Date.now() + 10 * 60000; return false; }
    let segments = [];
    if (res.ok) segments = sponsor.segmentsFromApi(await res.json(), id);
    else if (res.status !== 404) return false;
    await store.update(id, (cur) => {
      if (!cur) return null;
      return Object.assign({}, cur, { sponsor: {
        segments, fetchedAt: Date.now(), categories: settings.sbCategories,
        effectiveDurationSec: cur.durationSec ? sponsor.effectiveDuration(cur.durationSec, segments, settings.sbCategories) : null,
      }, updatedAt: Date.now() });
    });
    return true;
  }

  async function fetchBranding(id) {
    const t0 = Date.now();
    const prefix = await hashPrefix(id);
    let res;
    try { res = await timedFetch(`https://sponsor.ajay.app/api/branding/${prefix}`); }
    catch (e) { await log.record({ type: 'integration_fetch', videoId: id, data: { service: 'dearrow', ok: false, error: 'network' } }); return false; }
    await log.record({ type: 'integration_fetch', videoId: id, data: { service: 'dearrow', ok: res.ok || res.status === 404, status: res.status, ms: Date.now() - t0 } });
    if (res.status === 404) return true;
    if (!res.ok) return false;
    const title = parse.brandingToTitle(await res.json(), id);
    if (title) {
      await store.update(id, (cur) => cur ? Object.assign({}, cur, {
        dearrowTitle: title,
        snapshot: Object.assign({}, cur.snapshot || {}, { dearrowTitle: title }),
        updatedAt: Date.now(),
      }) : null);
    }
    return true;
  }

  /** Return YouTube Dislike votes (plain video id, as that API requires; refreshed monthly). */
  async function fetchRYD(id) {
    const t0 = Date.now();
    let res;
    try { res = await timedFetch('https://returnyoutubedislikeapi.com/votes?videoId=' + encodeURIComponent(id)); }
    catch (e) { await log.record({ type: 'integration_fetch', videoId: id, data: { service: 'ryd', ok: false, error: 'network' } }); return false; }
    await log.record({ type: 'integration_fetch', videoId: id, data: { service: 'ryd', ok: res.ok || res.status === 404, status: res.status, ms: Date.now() - t0 } });
    if (res.status === 429) { backoffUntil = Date.now() + 10 * 60000; return false; }
    if (res.status === 404 || res.status === 400) { await store.update(id, (cur) => cur ? Object.assign({}, cur, { ryd: { likes: null, dislikes: null, ratio: null, fetchedAt: Date.now() } }) : null); return true; }
    if (!res.ok) return false;
    const votes = parse.rydToVotes(await res.json());
    if (votes) await store.update(id, (cur) => cur ? Object.assign({}, cur, { ryd: votes }) : null);
    return true;
  }

  /** Integration refresh: Return YouTube Dislike monthly, for a few videos per run (daily alarm). */
  const RYD_ORIGIN = 'https://returnyoutubedislikeapi.com/*';
  async function rydAllowed() { try { return await browser.permissions.contains({ origins: [RYD_ORIGIN] }); } catch (e) { return false; } }
  async function refreshIntegrations(limit) {
    const settings = await store.getSettings();
    if (!settings.intRYD || !(await rydAllowed())) return 0;
    const now = Date.now();
    let n = 0;
    for (const r of Object.values(await store.all())) {
      if (r.availability && r.availability.state === 'unavailable') continue;
      if (r.ryd && r.ryd.fetchedAt && now - r.ryd.fetchedAt < 30 * 86400000) continue;
      await enqueue(r.id, ['ryd']);
      if (++n >= (limit || 100)) break;
    }
    return n;
  }

  /**
   * Weekly availability check (spec 11.3): oEmbed first (light), the watch page only when oEmbed says "gone",
   * to tell deleted / private / region-blocked / terminated apart. Rate-limited; resumes next run.
   */
  let checking = false;
  async function checkAvailability(opts) {
    if (checking) return null;
    checking = true;
    const t0 = Date.now();
    const out = { checked: 0, unavailable: 0, changed: 0 };
    let due = [];
    try {
      const now = Date.now(), limit = (opts && opts.limit) || 150;
      due = Object.values(await store.all())
        .filter((r) => !r.availability || !r.availability.checkedAt || now - r.availability.checkedAt > 7 * 86400000)
        .sort((a, b) => ((a.availability && a.availability.checkedAt) || 0) - ((b.availability && b.availability.checkedAt) || 0))
        .slice(0, limit);
      for (const r of due) {
        if (Date.now() < backoffUntil) break;
        let av;
        try {
          const res = await timedFetch(U.oembedUrl(r.id));
          if (handleRateLimit(res)) break;
          av = parse.availabilityFromOembed(res.status);
          if (av === null) {
            const page = await timedFetch(U.canonicalUrl(r.id) + '&hl=en', { credentials: 'include' });
            if (handleRateLimit(page)) break;
            const pr = page.ok ? parse.extractPlayerResponse(await page.text()) : null;
            // no verdict from the page (consent wall, layout change, network): retry next run, never guess "deleted"
            av = pr && pr.playabilityStatus ? parse.availabilityFrom(pr.playabilityStatus) : undefined;
          }
        } catch (e) { av = undefined; }
        if (!av) { await sleep(GAP_MS); continue; }
        out.checked++;
        let from = null;
        await store.update(r.id, (cur) => {
          if (!cur) return null;
          from = (cur.availability && cur.availability.state) || 'available';
          const a = Object.assign({}, cur.availability, av, { checkedAt: Date.now() });
          if (av.state === 'unavailable' && from !== 'unavailable') a.since = Date.now();
          if (av.state === 'available') { a.since = null; a.reason = null; a.detail = null; }
          return Object.assign({}, cur, { availability: a });
        });
        if (av.state === 'unavailable') out.unavailable++;
        if (from && from !== av.state) {
          out.changed++;
          await log.record({ type: 'availability_changed', videoId: r.id, data: { from, to: av.state, reason: av.reason || null } });
        }
        await sleep(GAP_MS);
      }
    } finally { checking = false; }
    if (due.length) await log.record({ type: 'availability_check', data: Object.assign({ ms: Date.now() - t0, due: due.length }, out) });
    return out;
  }

  /** SponsorBlock segments for the watch page, from cache or fetched now. Refreshes young videos more often. */
  async function segmentsFor(id) {
    const settings = await store.getSettings();
    if (!settings.intSponsorBlock) return [];
    const rec = await store.get(id);
    const cached = rec && rec.sponsor;
    const age = cached ? Date.now() - cached.fetchedAt : Infinity;
    const uploadAge = rec && rec.uploadDate ? Date.now() - Date.parse(rec.uploadDate) : Infinity;
    const maxAge = uploadAge < 21 * 86400000 ? 2 * 86400000 : 60 * 86400000;
    if (cached && age < maxAge) return cached.segments;
    if (rec) { await fetchSponsor(id, settings); const r2 = await store.get(id); return (r2 && r2.sponsor && r2.sponsor.segments) || []; }
    // not in library: fetch without storing
    try {
      const prefix = await hashPrefix(id);
      const res = await timedFetch(`https://sponsor.ajay.app/api/skipSegments/${prefix}`);
      return res.ok ? sponsor.segmentsFromApi(await res.json(), id) : [];
    } catch (e) { return []; }
  }

  /** Safety net: anything in the library whose metadata never arrived (lost work, failed attempts,
   * the add-on stopped mid-queue) is queued again. Runs from the meta_kick alarm, at most every 6 hours per video. */
  async function sweep() {
    const all = await store.all();
    const q = await loadQueue();
    const queued = new Set(q.map((x) => x.id));
    const now = Date.now();
    let n = 0;
    for (const r of Object.values(all)) {
      // (records from before this was understood can say fetched with only oEmbed's answer)
      if (queued.has(r.id) || (r.meta && r.meta.fetchedAt && r.meta.source !== 'oembed')) continue;
      if (r.originalTitle && r.durationSec) continue; // page metadata at add time was complete
      if (r.availability && r.availability.state === 'unavailable') continue;
      if (r.meta && r.meta.sweptAt && now - r.meta.sweptAt < 6 * 3600000) continue;
      await store.update(r.id, (cur) => cur ? Object.assign({}, cur, { meta: Object.assign({}, cur.meta, { sweptAt: now }) }) : null);
      await enqueue(r.id, ['meta', 'thumb', 'sponsor', 'branding', 'ryd']);
      if (++n >= 50) break;
    }
    if (!n) kick();
    return n;
  }

  root.WL.meta = { enqueue, kick, sweep, segmentsFor, hashPrefix, refreshIntegrations, checkAvailability, timedFetch };
})(globalThis);
