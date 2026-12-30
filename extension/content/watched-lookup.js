/* "Have I watched this?" for any video on the page: the library first, else the activity log, asked from the
 * background in batches (lib/watched.js has the rule). Shared by the thumbnail icons and the channel filter. */
(function (root) {
  const C = root.WLC;
  const known = new Map(); // id -> { ts, source, pct, partial } or null (never watched)
  const pending = new Set();
  const listeners = new Set();
  let timer = null;

  /** What the log says about a video that isn't in the library; undefined until known. */
  function get(id) { return known.get(id); }

  /** Ask about a video, if that's needed. onChange listeners hear when the answer is in. */
  function want(id) {
    if (known.has(id) || pending.has(id) || C.stateOf(id)) return;
    pending.add(id);
    if (!timer) timer = setTimeout(C.guard('watched_lookup', lookup), 250);
  }
  async function lookup() {
    timer = null;
    const ids = [...pending].slice(0, 200);
    const res = await C.send({ type: 'watchedIn', ids }).catch(() => null);
    for (const id of ids) pending.delete(id);
    if (known.size > 5000) known.clear();
    for (const id of ids) known.set(id, (res && res[id]) || null);
    if (pending.size && !timer) timer = setTimeout(C.guard('watched_lookup', lookup), 250);
    for (const fn of listeners) fn();
  }

  /** Finished: exactly the videos that get the green tick. Partly watched ones aren't. */
  function isWatched(id) {
    const st = C.stateOf(id);
    if (st) return st.status === 'completed';
    const h = known.get(id);
    return !!h && !h.partial;
  }

  document.addEventListener('yt-navigate-finish', () => {
    for (const [k, v] of known) if (!v || v.partial) known.delete(k); // may have been watched (further) since then
  });

  root.WLWatched = { get, want, isWatched, onChange: (fn) => listeners.add(fn) };
})(globalThis);
