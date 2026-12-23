/* YouTube history sync, page side (see bg/ytsync.js): sends how far YouTube says I am, from the red bars on
 * thumbnails and from the history page, and the history list as shown so false entries can be dropped.
 * Works whether or not the thumbnail icons are on. */
(function (root) {
  const { url: U } = root.WL;
  const { first, closest, all } = root.WLSel;
  const { READING } = root.WL.sources;
  const C = root.WLC;
  const { onScan, cardInfo } = root.WLScan;
  const enabled = () => C.getSettings().ytHistorySync !== false;

  /** When the list on screen was loaded: "Today" on it means that day, and it knows nothing later. YouTube may
   * leave a page open for days, or refill it, so this is when its newest entry was first seen on top. */
  let listTop = null, listTopAt = 0;
  function listSeenAt(page) {
    const sec = first(page, 'historySection');
    const t = sec && first(sec, 'historySectionTitle');
    const a = sec && sec.querySelector('a[href*="/watch"], a[href*="/shorts/"]');
    const top = (t ? t.textContent.trim() : '') + '|' + (a ? U.videoIdFrom(a.getAttribute('href'), location.origin) : '');
    if (top !== listTop) { listTop = top; listTopAt = Date.now(); }
    return listTopAt;
  }

  // ---------- readings: how far YouTube says I am ----------
  const sentReading = new Map(); // id(@day) -> pct last sent
  const pendingReading = { [READING.HISTORY_PAGE]: new Map(), [READING.THUMBNAIL]: new Map() };
  let readingTimer = null;
  function harvest(a, host, id) {
    const onHistory = C.surface() === 'history';
    if (!id) return;
    const card = closest(a, 'card') || host;
    const bar = first(card, 'resumeBar');
    const w = bar && bar.style && bar.style.width;
    const pct = w && /%$/.test(w) ? Math.round(parseFloat(w)) : null;
    let key, item, source;
    if (onHistory) {
      // only entries of the history list itself, under a day heading. Anything else on the page (the home
      // feed or a watch page still on screen during navigation, a hidden page YouTube keeps) is not history.
      const page = closest(a, 'historyPage');
      if (!page || page.hidden) return;
      const listAt = listSeenAt(page);
      const sec = closest(a, 'historySection');
      const t = sec && page.contains(sec) && first(sec, 'historySectionTitle');
      const dayLabel = t ? (t.textContent || '').trim().slice(0, 40) : null;
      if (!dayLabel) return;
      key = id + '@' + dayLabel;
      if (sentReading.has(key) && sentReading.get(key) === pct) return;
      const info = cardInfo(a, host);
      source = READING.HISTORY_PAGE;
      item = { id, pct, dayLabel, listAt, title: info.domTitle, channel: info.domChannel, durationSec: info.domDurationSec };
    } else {
      // elsewhere only library videos that YouTube says are further along than I have them
      const st = C.stateOf(id);
      if (pct == null || !st || st.status === 'completed' || pct <= (st.pct || 0) + 1) return;
      key = id;
      if (sentReading.get(key) === pct) return;
      source = READING.THUMBNAIL;
      item = { id, pct };
    }
    pendingReading[source].set(key, { item, surface: C.surface() });
    if (!readingTimer) readingTimer = setTimeout(C.guard('send_readings', sendReadings), 3000);
  }
  function sendReadings() {
    readingTimer = null;
    for (const source of Object.values(READING)) {
      const bucket = pendingReading[source];
      if (!bucket.size) continue;
      const items = [], keys = [];
      let surf = C.surface();
      for (const [k, entry] of bucket) { items.push(entry.item); keys.push([k, entry.item.pct]); surf = entry.surface; }
      bucket.clear();
      for (const [k, p] of keys) sentReading.set(k, p);
      C.send({ type: 'ytItems', source, items, surface: surf }).catch(() => {});
    }
  }

  // ---------- history page: the list as shown, so false entries logged earlier can be dropped ----------
  let sectionsTimer = null, sectionsSent = '';
  function queueSections() {
    if (sectionsTimer || C.surface() !== 'history') return;
    sectionsTimer = setTimeout(C.guard('history_sections', sendSections), 3000);
  }
  /** The unfiltered list only: no search, and the first chip ("All") selected. false if unsure. */
  function unfilteredHistory(page) {
    const q = new URLSearchParams(location.search);
    for (const k of q.keys()) if (k !== 'hl') return false;
    const chips = all(page, 'historyChip');
    if (!chips.length) return false;
    const sel = (c) => c.hasAttribute('selected') || closest(c, 'chipSelected') === c || !!first(c, 'chipSelected');
    return sel(chips[0]) && !chips.slice(1).some(sel);
  }
  function sendSections() {
    sectionsTimer = null;
    if (C.surface() !== 'history' || C.getSettings().ytHistorySync === false) return;
    const page = first(document, 'historyPage');
    if (!page || page.hidden || !unfilteredHistory(page)) return;
    const sections = [];
    for (const sec of all(page, 'historySection')) {
      const t = first(sec, 'historySectionTitle');
      const label = t ? (t.textContent || '').trim().slice(0, 40) : '';
      if (!label) return; // a list we can't read: don't judge it
      const ids = new Set();
      for (const a of sec.querySelectorAll('a[href]')) { const id = U.videoIdFrom(a.getAttribute('href'), location.origin); if (id) ids.add(id); }
      sections.push({ label, ids: [...ids] });
    }
    if (!sections.length) return;
    const more = !!first(page, 'moreItems');
    const sig = JSON.stringify([sections, more]);
    if (sig === sectionsSent) return;
    sectionsSent = sig;
    C.send({ type: 'historyList', sections, more, listAt: listSeenAt(page) }).catch(() => {});
  }

  onScan({ enabled, each: harvest, done: queueSections });
})(globalThis);
