/* Gather YouTube tabs: save every open YouTube video tab (all windows, tab groups included)
 * with its playback position, then close them only after the user confirms. */
(function (root) {
  const { url: U, library, log } = root.WL;
  const PATTERNS = ['*://*.youtube.com/watch*', '*://*.youtube.com/shorts/*', '*://*.youtube.com/live/*', '*://youtu.be/*'];
  const CONCURRENCY = 6;

  /** Runs inside each tab (isolated content-script world). Must be self-contained. */
  function probe() {
    const v = document.querySelector('video');
    let pr = null;
    try {
      const mp = document.getElementById('movie_player');
      const w = mp && mp.wrappedJSObject;
      const raw = w && w.getPlayerResponse && w.getPlayerResponse();
      if (raw) pr = JSON.parse(window.wrappedJSObject.JSON.stringify(raw));
    } catch (e) { pr = null; }
    let adShowing = false;
    try { adShowing = !!document.querySelector('#movie_player.ad-showing'); } catch (e) { /* ignore */ }
    return {
      currentTime: v && !adShowing ? v.currentTime : null,
      duration: v && !adShowing && isFinite(v.duration) ? v.duration : null,
      pr: pr ? { videoDetails: pr.videoDetails, microformat: pr.microformat, playabilityStatus: pr.playabilityStatus } : null,
      href: location.href,
    };
  }

  async function videoTabs() {
    const tabs = await browser.tabs.query({ url: PATTERNS });
    return tabs.filter((t) => U.parseVideoUrl(t.url) && !U.isMusicUrl(t.url));
  }

  async function countTabs() {
    const [video, all] = await Promise.all([videoTabs(), browser.tabs.query({ url: ['*://*.youtube.com/*'] })]);
    return { videoTabs: video.length, youtubeTabs: all.length };
  }

  async function saveOne(tab) {
    let parsed = U.parseVideoUrl(tab.url);
    // A &t= in the tab URL is a bookmark I made by hand: never lose it. The saved position is the
    // furthest of the URL's &t= and the player's current time (when the tab is loaded).
    let pos = parsed.startSec || 0;
    let livePos = null;
    let pageMeta = null;
    let probed = false;
    if (!tab.discarded && tab.status === 'complete') {
      try {
        const [res] = await browser.scripting.executeScript({ target: { tabId: tab.id }, func: probe });
        const r = res && res.result;
        if (r) {
          probed = true;
          const live = U.parseVideoUrl(r.href);
          if (live && live.id !== parsed.id) { parsed = live; pos = live.startSec || 0; }
          if (r.currentTime != null && r.currentTime > 0) { livePos = r.currentTime; pos = Math.max(pos, r.currentTime); }
          if (r.pr) pageMeta = root.WL.parse.playerResponseToMeta(r.pr, parsed.id);
        }
      } catch (e) { /* unloaded or restricted: fall back to &t= */ }
    }
    const { created, record } = await library.add({
      id: parsed.id, positionSec: pos, source: 'gather_tabs', surface: 'background', tabId: tab.id,
      context: { gathered: true, tabUrl: tab.url, urlStartSec: parsed.startSec || 0, livePositionSec: livePos != null ? Math.round(livePos) : null },
      pageMeta,
      // unloaded tabs: the tab title is the only name we have until the metadata queue catches up
      page: !pageMeta && tab.title && !/^(YouTube|https?:)/.test(tab.title) ? { domTitle: tab.title.replace(/^\(\d+\)\s*/, '').replace(/\s+-\s+YouTube$/, '') } : null,
    });
    return { tabId: tab.id, id: parsed.id, created, status: record.status, probed };
  }

  /** Save every video tab except the active one (unless includeActive). Returns a summary; closes nothing. */
  async function gather(opts) {
    opts = opts || {};
    const t0 = Date.now();
    const tabs = await videoTabs();
    const [active] = await browser.tabs.query({ active: true, lastFocusedWindow: true });
    const targets = tabs.filter((t) => opts.includeActive || !(active && t.id === active.id));
    await library.backup('before_gather');
    const results = [];
    const failed = [];
    let i = 0;
    async function worker() {
      while (i < targets.length) {
        const tab = targets[i++];
        try { results.push(await saveOne(tab)); }
        catch (e) { failed.push({ tabId: tab.id, url: tab.url, error: String(e.message || e) }); }
      }
    }
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, targets.length) }, worker));
    const summary = {
      found: tabs.length, targeted: targets.length,
      saved: results.filter((r) => r.created).length,
      already: results.filter((r) => !r.created).length,
      inProgress: results.filter((r) => r.status === 'in_progress').length,
      failed: failed.length,
      probed: results.filter((r) => r.probed).length,
      includeActive: !!opts.includeActive,
      ms: Date.now() - t0,
    };
    const closable = results.map((r) => r.tabId);
    await browser.storage.session.set({ gatherClosable: closable });
    await log.record({ type: 'gather_run', surface: opts.surface, data: summary });
    return Object.assign({ closable, failures: failed.slice(0, 20) }, summary);
  }

  /** Close tabs from the last gather run. Only tabs whose save succeeded are ever closed. */
  async function closeGathered(tabIds, surface) {
    const { gatherClosable } = await browser.storage.session.get('gatherClosable');
    const allowed = new Set(gatherClosable || []);
    let ids = (tabIds || []).filter((id) => allowed.has(id));
    // Only close a tab that still shows a video that is saved (it may have navigated since Gather).
    const checks = await Promise.all(ids.map(async (id) => {
      try {
        const t = await browser.tabs.get(id);
        const p = U.parseVideoUrl(t.url);
        return p && (await root.WL.store.get(p.id)) ? id : null;
      } catch (e) { return null; }
    }));
    ids = checks.filter((id) => id != null);
    const { playerTabId } = await browser.storage.session.get('playerTabId');
    if (ids.length) await browser.tabs.remove(ids);
    if (ids.includes(playerTabId)) await browser.storage.session.remove('playerTabId');
    await browser.storage.session.set({ gatherClosable: [...allowed].filter((id) => !ids.includes(id)) });
    await log.record({ type: 'gather_closed', surface, data: { count: ids.length, requested: (tabIds || []).length } });
    return ids.length;
  }

  root.WL.gather = { gather, closeGathered, countTabs, videoTabs, probe, PATTERNS };
})(globalThis);
