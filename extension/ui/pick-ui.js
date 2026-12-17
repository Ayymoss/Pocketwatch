/* "I have… 15 min · 30 min · 1 hr · 2 hr+" and "Surprise me", shared by the popup, library page and sidebar.
 * Logic lives in lib/pick.js; this file only draws and logs. */
(function (root) {
  const { el, feature, log, send, thumbSrc, title, SURFACE } = root.UI;
  const { pick, format } = root.WL;
  const RECENT_KEY = 'wl-recent-picks';
  const label = (m) => (m >= 120 ? '2 hr+' : m >= 60 ? m / 60 + ' hr' : m + ' min');

  let speedCache = null;
  /** The speed I usually watch at: median of recent watch sessions' playback rate (1 when unknown or off). */
  async function usualSpeed(settings) {
    if (!settings.speedEstimates) return 1;
    if (speedCache) return speedCache;
    try {
      await send({ type: 'flushLog' });
      const sums = await root.WL.db.eventsByType('watch_summary');
      const rates = sums.filter((e) => e.data && e.data.rate && (e.data.playedSec || 0) > 120).slice(-30).map((e) => e.data.rate);
      speedCache = pick.usualSpeed(rates);
    } catch (e) { speedCache = 1; }
    return speedCache;
  }

  /**
   * opts: { getRecords() -> records, getSettings() -> settings, getFilter() -> { fn, desc } | null,
   *         compact (popup), limit, onAct() }
   */
  function pickPanel(container, opts) {
    const box = el('div', { class: 'pick' });
    const out = el('div', { class: 'pick-out' });
    const buttons = el('div', { class: 'row pick-buttons' }, el('span', { class: 'small', text: 'I have…' }));
    const pfx = SURFACE === 'extension_popup' ? 'popup_' : 'library_';
    for (const m of pick.BUDGETS) {
      buttons.append(el('button', { class: 'chip', text: label(m), onclick: () => { act(); showFit(m); } }));
      feature(pfx + 'time_fit_' + m, 'exposed');
    }
    buttons.append(el('button', { class: 'chip surprise', text: 'Surprise me', title: 'A random pick from the current filter (or everything)', onclick: () => { act(); surprise(false); } }));
    feature('surprise_me', 'exposed');
    buttons.append(el('button', { class: 'chip evening', text: 'Fill my evening', title: 'Build a run of videos for a time budget; plays one after another', onclick: () => { act(); showEvening(); } }));
    feature('evening_build', 'exposed');
    const runBox = el('div', { class: 'run-box', hidden: true });
    box.append(runBox, buttons, out);
    container.append(box);

    // ---------- the current run, if any (popup and sidebar) ----------
    async function drawRun() {
      let run = null;
      try { run = await send({ type: 'eveningState' }); } catch (e) { run = null; }
      runBox.hidden = !run;
      runBox.textContent = '';
      if (!run) return;
      const next = run.titles[run.index + 1];
      runBox.append(el('div', {}, el('strong', { text: 'Evening run' }), el('span', { class: 'small', text: ` · ${run.index + 1} of ${run.items.length} · about ${format.human(run.leftSec)} left` })),
        el('div', { class: 'small', text: `Now: ${run.titles[run.index] || ''}` }),
        next ? el('div', { class: 'small', text: `Next: ${next}` }) : null,
        el('button', { class: 'link', text: 'Stop the run', onclick: async () => { feature('evening_stop', 'used'); await send({ type: 'eveningStop', reason: 'user', surface: SURFACE }); drawRun(); } }));
    }
    drawRun();
    try { browser.storage.onChanged.addListener((c, area) => { if (area === 'session' && c.eveningRun) drawRun(); }); } catch (e) { /* ignore */ }

    // ---------- "Fill my evening" builder ----------
    let ev = null; // { run, budgetMin, mood, edits, rejected: Set }
    async function showEvening() {
      feature('evening_build', 'used');
      out.textContent = '';
      const budget = el('select', { 'aria-label': 'Time budget' }, ...[[60, '1 hr'], [90, '1½ hr'], [120, '2 hr'], [180, '3 hr'], ['until', 'until…']].map(([v, t]) => el('option', { value: String(v), text: t })));
      budget.value = String((ev && ev.budgetChoice) || 120);
      const until = el('input', { type: 'time', value: (ev && ev.until) || '23:00', 'aria-label': 'Until', hidden: budget.value !== 'until' });
      const mood = el('select', { 'aria-label': 'Mood' }, ...Object.entries(root.WL.evening.MOODS).map(([k, m]) => el('option', { value: k, text: m.label })));
      mood.value = (ev && ev.mood) || 'any';
      budget.addEventListener('change', () => { until.hidden = budget.value !== 'until'; });
      const f = filterInfo();
      out.append(el('div', { class: 'pick-h small' }, `Fill my evening${f ? ' · ' + f.desc : ''}`, el('button', { class: 'link', text: 'close', onclick: () => { out.textContent = ''; } })),
        el('div', { class: 'row ev-form' }, budget, until, mood, el('button', { class: 'btn', text: 'Build', onclick: () => build() })));
      const list = el('div', { class: 'ev-list' });
      out.append(list);
      async function build() {
        const settings = opts.getSettings();
        const minutes = budget.value === 'until' ? root.WL.evening.untilBudgetMin(until.value) : Number(budget.value);
        if (!minutes) return;
        const speed = await usualSpeed(settings);
        ev = { budgetChoice: budget.value, until: until.value, mood: mood.value, budgetMin: minutes, speed, edits: 0, rejected: new Set() };
        ev.run = root.WL.evening.build(opts.getRecords(), settings, evOpts());
        log('evening_run', { phase: 'built', n: ev.run.items.length, budgetSec: ev.run.budgetSec, totalSec: ev.run.totalSec, mood: ev.mood, reasons: ev.run.items.map((x) => x.reason), filter: f ? f.desc : null });
        drawList();
      }
      function evOpts() { return { budgetSec: ev.budgetMin * 60, speed: ev.speed, mood: ev.mood, filter: f && f.fn, built: opts.getSeries ? opts.getSeries() : null, exclude: ev.rejected }; }
      function edited(op) { ev.edits++; feature(op === 'swap' ? 'evening_swap' : 'evening_remove', 'used'); log('evening_run', { phase: 'edited', op, n: ev.run.items.length, totalSec: ev.run.totalSec, edits: ev.edits }); drawList(); }
      function drawList() {
        list.textContent = '';
        const recs = new Map(opts.getRecords().map((r) => [r.id, r]));
        const { run } = ev;
        if (!run.items.length) { list.append(el('p', { class: 'small', text: 'Nothing fits that budget here. Try a longer one, or another mood.' })); return; }
        const why = { continue: 'continue', series: 'next part', pick: '', swap: '' };
        run.items.forEach((x, i) => {
          const r = recs.get(x.id);
          list.append(el('div', { class: 'ev-item' },
            el('span', { class: 'ev-n', text: String(i + 1) }),
            el('span', { class: 'ev-t' }, el('span', { class: 't', text: r ? title(r, opts.getSettings()) : x.id }),
              el('span', { class: 'small', text: [r && r.channel, format.human(x.leftSec) + (ev.speed !== 1 ? ` at ${ev.speed}×` : ''), why[x.reason]].filter(Boolean).join(' · ') })),
            el('button', { class: 'link', text: 'swap', 'aria-label': 'Swap item ' + (i + 1), onclick: () => {
              ev.rejected.add(x.id);
              const s = root.WL.evening.swap(run, i, opts.getRecords(), opts.getSettings(), evOpts());
              if (!s) { const m = list.querySelector('.ev-msg') || list.insertBefore(el('p', { class: 'small ev-msg' }), list.firstChild); m.textContent = `Nothing else fits slot ${i + 1}.`; return; }
              ev.run = s; edited('swap');
            } }),
            el('button', { class: 'link', text: 'remove', 'aria-label': 'Remove item ' + (i + 1), onclick: () => { ev.run = root.WL.evening.remove(run, i); edited('remove'); } })));
        });
        list.append(el('div', { class: 'row ev-foot' },
          el('span', { class: 'small', text: `${run.items.length} video${run.items.length > 1 ? 's' : ''} · ${format.human(run.totalSec)} of ${format.human(run.budgetSec)}` }),
          el('button', { class: 'btn primary', text: 'Start', onclick: async () => {
            feature('evening_start', 'used', { n: run.items.length });
            await send({ type: 'eveningStart', items: run.items, budgetSec: run.budgetSec, mood: ev.mood, edits: ev.edits, surface: SURFACE });
            ev = null; out.textContent = ''; drawRun();
            if (SURFACE === 'extension_popup') window.close();
          } })));
      }
      if (ev && ev.run) drawList();
    }

    let rerolls = 0, last = null;
    const act = () => { if (opts.onAct) opts.onAct(); };
    const recent = () => { try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); } catch (e) { return []; } };
    const remember = (id) => localStorage.setItem(RECENT_KEY, JSON.stringify(pick.pushRecent(recent(), id, 20)));
    const filterInfo = () => (opts.getFilter && opts.getFilter()) || null;

    function card(s, rank, ctx, speed) {
      const r = s.rec, settings = opts.getSettings();
      const img = el('img', { alt: '' }); thumbSrc(r.id).then((x) => { img.src = x; });
      const mins = format.human(s.leftSec);
      const timeTxt = speed !== 1 ? `${mins} at ${speed}×` : mins;
      const why = s.reason === 'chapter' ? `Chapter ${s.chapter.index + 1} of ${s.chapter.of}: ${s.chapter.title} · ${timeTxt}`
        : s.reason === 'continue' ? `${timeTxt} left · continue` : s.reason === 'random' ? (s.leftSec ? `${timeTxt}${r.status === 'in_progress' ? ' left' : ''}` : 'length unknown') : timeTxt;
      const b = el('button', { class: 'pick-card', title: r.originalTitle || '' },
        el('span', { class: 'thumb' }, img),
        el('span', {}, el('span', { class: 't', text: title(r, settings) }), el('span', { class: 'small', text: [r.channel, why].filter(Boolean).join(' · ') })));
      b.addEventListener('click', async () => {
        act();
        remember(r.id);
        log('pick_action', { action: 'played', mode: ctx.mode, budgetMin: ctx.budgetMin || null, rank, reason: s.reason, rerolls }, r.id);
        feature('item_play', 'used', { via: 'pick', mode: ctx.mode });
        const startSec = s.chapter ? s.chapter.startSec : undefined;
        await send({ type: 'open', id: r.id, surface: SURFACE, startSec });
        if (SURFACE === 'extension_popup') window.close();
      });
      return b;
    }

    async function showFit(minutes) {
      feature(pfx + 'time_fit_' + minutes, 'used');
      rerolls = 0;
      const settings = opts.getSettings(), f = filterInfo();
      const speed = await usualSpeed(settings);
      const list = pick.timeFit(opts.getRecords(), minutes, settings, { speed, limit: opts.limit || 5, filter: f && f.fn, nextInSeries: opts.nextInSeries });
      const ctx = { mode: 'time_fit', budgetMin: minutes };
      out.textContent = '';
      out.append(el('div', { class: 'pick-h small' }, `Fits in ${label(minutes)}${f ? ' · ' + f.desc : ''}${speed !== 1 ? ` · at your usual ${speed}×` : ''}`,
        el('button', { class: 'link', text: 'close', onclick: () => dismiss(ctx) })));
      if (!list.length) out.append(el('p', { class: 'small', text: 'Nothing fits. Try a longer slot, or Surprise me.' }));
      list.forEach((s, i) => out.append(card(s, i, ctx, speed)));
      last = { ctx, ids: list.map((s) => s.rec.id) };
      log('pick_suggested', { mode: 'time_fit', budgetMin: minutes, ids: last.ids, reasons: list.map((s) => s.reason), filter: f ? f.desc : null, speed });
    }

    async function surprise(isReroll) {
      if (isReroll) {
        rerolls++;
        feature('reroll', 'used', { n: rerolls });
        if (last) log('pick_action', { action: 'rerolled', mode: 'random', rerolls }, last.ids[0]);
        if (rerolls === 3) log('friction', { kind: 'reroll_streak', featureId: 'reroll', count: rerolls });
      } else { rerolls = 0; feature('surprise_me', 'used'); }
      const settings = opts.getSettings(), f = filterInfo();
      const speed = await usualSpeed(settings);
      const pool = f ? opts.getRecords().filter(f.fn) : opts.getRecords();
      const r = pick.surprise(pool, recent(), Math.random, { nextInSeries: opts.nextInSeries });
      out.textContent = '';
      const ctx = { mode: 'random' };
      out.append(el('div', { class: 'pick-h small' }, `Surprise${f ? ' from ' + f.desc : ''}`,
        el('button', { class: 'link', text: 'reroll', onclick: () => { act(); surprise(true); } }),
        el('button', { class: 'link', text: 'close', onclick: () => dismiss(ctx) })));
      feature('reroll', 'exposed');
      if (!r) { out.append(el('p', { class: 'small', text: 'Nothing to pick from here.' })); last = null; return; }
      remember(r.id); // a shown pick counts as recent, so rerolls never bounce between two videos
      const s = { rec: r, leftSec: pick.left(r, settings, speed), reason: 'random' };
      out.append(card(s, 0, ctx, speed));
      last = { ctx, ids: [r.id] };
      log('pick_suggested', { mode: 'random', ids: [r.id], reasons: ['random'], filter: f ? f.desc : null, reroll: isReroll, speed });
    }

    function dismiss(ctx) {
      if (last) log('pick_action', { action: 'dismissed', mode: ctx.mode, budgetMin: ctx.budgetMin || null, rerolls }, last.ids[0] || null);
      last = null; out.textContent = '';
    }
    return { showFit, surprise };
  }

  root.UI.pickPanel = pickPanel;
})(globalThis);
