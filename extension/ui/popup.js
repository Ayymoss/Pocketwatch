(async function () {
  const t0 = performance.now();
  const { send, el, feature, log, thumbSrc, title, remainingText } = UI;
  const port = browser.runtime.connect({ name: 'popup' });
  const acted = () => port.postMessage({ acted: true });

  feature('popup', 'exposed');
  const [records, settings, seriesOv] = await Promise.all([send({ type: 'list' }), send({ type: 'settings' }), send({ type: 'seriesState' })]);
  send({ type: 'ytSync', trigger: 'ui' }).catch(() => {}); // pick up what I watched on other devices
  const built = WL.series.build(records, seriesOv);
  const nextInSeries = WL.series.nextInSeriesFn(built, records);
  const cw = records.filter((r) => r.status === 'in_progress').sort((a, b) => (b.lastWatchedAt || b.addedAt) - (a.lastWatchedAt || a.addedAt)).slice(0, 3);
  const box = document.getElementById('cw');
  if (!cw.length) box.append(el('p', { class: 'small', text: 'Nothing in progress.' }));
  else feature('popup_continue', 'exposed');
  for (const r of cw) {
    const img = el('img', { alt: '' });
    thumbSrc(r.id).then((s) => { img.src = s; });
    const pct = WL.model.progressPct(r);
    const b = el('button', { class: 'cw-item', title: r.originalTitle || '' },
      el('span', { class: 'thumb' }, img, el('span', { class: 'prog' }, el('i', { style: `width:${pct}%` }))),
      el('span', {}, el('span', { class: 't', text: title(r, settings) }), el('span', { class: 'small', text: [r.channel, remainingText(r, settings)].filter(Boolean).join(' · ') })));
    b.addEventListener('click', async () => {
      acted();
      feature('popup_continue', 'used'); feature('item_play', 'used', { via: 'popup' });
      await send({ type: 'open', id: r.id, surface: 'extension_popup' });
      window.close();
    });
    box.append(b);
  }

  UI.pickPanel(document.getElementById('pick-slot'), { getRecords: () => records, getSettings: () => settings, limit: 3, onAct: acted, nextInSeries, getSeries: () => built });
  const gslot = document.getElementById('gather-slot');
  const ps = await send({ type: 'popupState' });
  if (ps.badgeShown) {
    // opened from the tab-count badge: lead with the offer to gather
    gslot.append(el('p', { class: 'small nudge', text: `${ps.badgeShown} YouTube video tabs are open. Gather the background ones into the library?` }));
    gslot.parentNode.insertBefore(gslot, document.getElementById('continue'));
    feature('tab_badge_nudge', 'used');
  }
  UI.gatherPanel(gslot, { onAct: acted });

  document.getElementById('open-library').addEventListener('click', async () => {
    acted(); feature('library_page', 'used', { via: 'popup' });
    await send({ type: 'openLibrary' }); window.close();
  });
  document.getElementById('open-sidebar').addEventListener('click', async () => {
    acted(); feature('sidebar', 'used', { via: 'popup' });
    await browser.sidebarAction.open(); window.close();
  });
  const pause = document.getElementById('pause-log');
  pause.checked = !!settings.logPaused;
  feature('popup_pause_logging', 'exposed');
  pause.addEventListener('change', async () => {
    acted();
    if (!pause.checked) await send({ type: 'setSetting', key: 'logPaused', value: false, surface: 'extension_popup' });
    feature('popup_pause_logging', 'used', { paused: pause.checked });
    if (pause.checked) await send({ type: 'setSetting', key: 'logPaused', value: true, surface: 'extension_popup' });
  });
  log('timing', { name: 'popup_open', ms: Math.round(performance.now() - t0), n: records.length });
})();
