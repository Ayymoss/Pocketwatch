/* YouTube tab watcher: the gentle toolbar-badge nudge (spec 2) and tab open/close logging (spec 8, tabs). */
(function (root) {
  const { store, log, gather } = root.WL;
  const U = root.WL.url;
  const open = new Map(); // tabId -> { videoId, openedAt }
  let timer = null, shown = null; // null until read back from storage.session (the page may have slept)

  function remember(tab) {
    const p = tab.url && !U.isMusicUrl(tab.url) && U.parseVideoUrl(tab.url);
    if (!p) { open.delete(tab.id); return; }
    const cur = open.get(tab.id);
    if (!cur) open.set(tab.id, { videoId: p.id, openedAt: Date.now() });
    else if (cur.videoId !== p.id) cur.videoId = p.id; // same tab, next video: keep the tab's age
  }

  /** Badge = number of YouTube video tabs, only when there are more than the threshold. */
  async function refresh() {
    const settings = await store.getSettings();
    const n = settings.badgeThreshold ? (await gather.videoTabs()).length : 0;
    const show = settings.badgeThreshold > 0 && n > settings.badgeThreshold;
    if (shown === null) { const o = await browser.storage.session.get('badgeShown'); shown = !!o.badgeShown; }
    await browser.action.setBadgeText({ text: show ? String(n) : '' });
    if (show) {
      await browser.action.setBadgeBackgroundColor({ color: '#6b6b73' });
      await browser.action.setTitle({ title: `Pocketwatch: ${n} YouTube video tabs open. Click to gather the background ones.` });
      if (!shown) log.feature('tab_badge_nudge', 'exposed', 'background', { tabs: n });
    } else await browser.action.setTitle({ title: 'Pocketwatch' });
    shown = show;
    await browser.storage.session.set({ badgeShown: show ? n : 0 });
  }
  const soon = () => { clearTimeout(timer); timer = setTimeout(() => refresh().catch(() => {}), 800); };

  // Listeners are registered every time this event page loads (not only on browser start), so they survive suspension.
  let seeded = null;
  function seed() {
    if (!seeded) seeded = gather.videoTabs().then((ts) => { for (const t of ts) if (!open.has(t.id)) open.set(t.id, { videoId: U.parseVideoUrl(t.url).id, openedAt: null }); }).catch(() => {});
    return seeded;
  }
  browser.tabs.onUpdated.addListener((id, info, tab) => { if (info.url || info.status === 'complete') { remember(tab); soon(); } });
  browser.tabs.onCreated.addListener(soon);
  browser.tabs.onRemoved.addListener(async (id) => {
    await seed();
    {
      const t = open.get(id);
      open.delete(id);
      soon();
      if (!t) return;
      const rec = await store.get(t.videoId);
      log.record({ type: 'tab_closed', videoId: t.videoId, tabId: id, data: { ageMs: t.openedAt ? Date.now() - t.openedAt : null, inLibrary: !!rec, status: rec ? rec.status : null } });
    }
  });
  browser.storage.onChanged.addListener((c, area) => { if (area === 'local' && c.settings) soon(); });
  seed();

  async function init() { await seed(); soon(); }

  root.WL.tabs = { init, refresh };
})(globalThis);
