/* Optional "From your library" shelf at the top of the YouTube home feed (spec 6). Off by default. */
(function (root) {
  const C = root.WLC;
  const S = root.WLSel;
  const F = root.WL.format;
  let shelf = null, loading = false, lastPath = null;

  const onHome = () => location.pathname === '/' || location.pathname === '';

  function card(it) {
    const href = 'https://www.youtube.com/watch?v=' + it.id + (it.positionSec > 0 ? '&t=' + Math.floor(it.positionSec) + 's' : '');
    const a = document.createElement('a');
    a.className = 'wl-shelf-card';
    a.href = href;
    a.title = it.title;
    const th = document.createElement('span'); th.className = 'wl-shelf-thumb';
    const img = document.createElement('img'); img.alt = ''; img.loading = 'lazy'; img.src = 'https://i.ytimg.com/vi/' + it.id + '/mqdefault.jpg';
    th.appendChild(img);
    if (it.pct > 0 && it.pct < 100) { const p = document.createElement('span'); p.className = 'wl-shelf-prog'; const i = document.createElement('i'); i.style.width = it.pct + '%'; p.appendChild(i); th.appendChild(p); }
    const t = document.createElement('span'); t.className = 'wl-shelf-t'; t.textContent = it.title;
    const m = document.createElement('span'); m.className = 'wl-shelf-m';
    m.textContent = [it.channel, it.leftSec ? F.human(it.leftSec) + (it.why === 'continue' ? ' left' : '') : null, it.why === 'pick' ? 'random pick' : null].filter(Boolean).join(' · ');
    a.append(th, t, m);
    a.addEventListener('click', () => C.feature('home_shelf', 'used', { why: it.why }));
    return a;
  }

  async function draw() {
    if (!onHome() || loading) return;
    if (!C.getSettings().homeShelf) { remove(); return; }
    const feed = S.first(document, 'homeFeed');
    if (!feed) return;
    if (shelf && shelf.isConnected && feed.previousElementSibling === shelf) return;
    loading = true;
    let items = [];
    try { items = await C.send({ type: 'shelf' }); } catch (e) { items = []; } finally { loading = false; }
    if (!items || !items.length) { remove(); return; }
    remove();
    shelf = document.createElement('section');
    shelf.className = 'wl-shelf';
    shelf.setAttribute('aria-label', 'From your library');
    const h = document.createElement('h2'); h.textContent = 'From your library';
    const row = document.createElement('div'); row.className = 'wl-shelf-row';
    for (const it of items) row.appendChild(card(it));
    shelf.append(h, row);
    feed.parentNode.insertBefore(shelf, feed);
    C.feature('home_shelf', 'exposed', { n: items.length });
  }
  function remove() { if (shelf) { shelf.remove(); shelf = null; } }

  // YouTube rebuilds the home feed on SPA navigation; check now and then while on home
  const tick = C.guard('home_shelf', () => {
    if (location.pathname !== lastPath) { lastPath = location.pathname; if (!onHome()) remove(); }
    if (onHome()) draw();
  });
  document.addEventListener('yt-navigate-finish', tick);
  setInterval(tick, 2500);
  tick();
})(globalThis);
