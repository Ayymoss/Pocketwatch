/* "Hide watched" on a channel's Videos and Live tabs, next to Latest / Popular / Oldest. Cards are only marked here;
 * CSS hides the marked ones while the switch is on, so turning it off shows them again at once. */
(function (root) {
  const { url: U } = root.WL;
  const { first, all } = root.WLSel;
  const C = root.WLC;
  const W = root.WLWatched;
  const onTab = () => C.surface() === 'channel' && /\/(videos|streams)\/?$/.test(location.pathname);
  let btn = null;

  function button() {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'wl-hide-watched';
    b.addEventListener('click', C.guard('hide_watched', async (ev) => {
      ev.stopPropagation();
      const on = !C.getSettings().hideWatched;
      C.feature('hide_watched', 'used', { on });
      await C.send({ type: 'setSetting', key: 'hideWatched', value: on, surface: 'channel' }); // redrawn when the setting arrives
    }));
    return b;
  }

  function update() {
    const grid = onTab() ? first(document, 'channelGrid') : null;
    const bar = grid && first(grid, 'channelSortBar');
    if (!bar) { // no row of buttons (a small channel, another tab): nothing to switch it off with, so hide nothing
      if (btn) btn.remove();
      for (const g of all(document, 'channelGrid')) g.removeAttribute('data-wl-hide-watched');
      return;
    }
    const on = !!C.getSettings().hideWatched;
    let n = 0;
    for (const card of all(grid, 'channelCard')) {
      const a = card.querySelector('a[href*="/watch?v="]');
      const id = a && U.videoIdFrom(a.getAttribute('href'), location.origin);
      if (id) W.want(id);
      const watched = !!id && W.isWatched(id); // YouTube reuses cards for other videos: always decide afresh
      if (card.hasAttribute('data-wl-watched') !== watched) card.toggleAttribute('data-wl-watched', watched);
      if (watched) n++;
    }
    if (grid.hasAttribute('data-wl-hide-watched') !== on) grid.toggleAttribute('data-wl-hide-watched', on);
    if (!btn) btn = button();
    if (btn.parentElement !== bar || bar.lastElementChild !== btn) { bar.append(btn); C.feature('hide_watched', 'exposed'); }
    const label = on && n ? `Hide watched · ${n} hidden` : 'Hide watched';
    if (btn.textContent !== label) btn.textContent = label;
    if (btn.getAttribute('aria-pressed') !== String(on)) btn.setAttribute('aria-pressed', String(on));
  }

  const safely = C.guard('channel_filter', update);
  root.WLScan.onScan({ enabled: () => onTab() || !!(btn && btn.isConnected), each() {}, done: safely });
  W.onChange(safely);
  C.onIndex(safely);
})(globalThis);
