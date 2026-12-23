/* Settings tab: every option from the schema, data safety, logging controls and the recent-events viewer. */
(function (root) {
  const { send, el, feature, SURFACE, download, toast } = root.UI;
  const { SCHEMA } = root.WL.settings;

  function control(s, value, onChange) {
    if (s.type === 'bool') {
      const i = el('input', { type: 'checkbox', id: 'opt-' + s.key });
      i.checked = !!value;
      i.addEventListener('change', () => onChange(i.checked));
      return i;
    }
    if (s.type === 'number') {
      const i = el('input', { type: 'number', id: 'opt-' + s.key, min: s.min, max: s.max, value: String(value) });
      i.addEventListener('change', () => onChange(Number(i.value)));
      return i;
    }
    if (s.type === 'select') {
      const sel = el('select', { id: 'opt-' + s.key }, s.options.map((o) => el('option', { value: o, text: o })));
      sel.value = value;
      sel.addEventListener('change', () => onChange(sel.value));
      return sel;
    }
    if (s.type === 'multi') {
      const box = el('div', { class: 'multi' });
      for (const o of s.options) {
        const cb = el('input', { type: 'checkbox', value: o });
        cb.checked = (value || []).includes(o);
        cb.addEventListener('change', () => onChange([...box.querySelectorAll('input:checked')].map((x) => x.value)));
        box.append(el('label', {}, cb, ' ' + o));
      }
      return box;
    }
    return el('span', { text: String(value) });
  }

  /** Paste any text containing YouTube links; each becomes a library entry (a &t= is the start position). */
  function pasteSection() {
    const box = el('div', { class: 'paste' }, el('h3', { class: 'sub', text: 'Add from a list of links' }));
    const ta = el('textarea', { rows: '4', placeholder: 'Paste YouTube links, one per line or mixed with other text…', 'aria-label': 'YouTube links' });
    const out = el('span', { class: 'small' });
    const go = el('button', { class: 'btn', text: 'Add to library' });
    ta.addEventListener('input', () => { const n = WL.url.extractVideoUrls(ta.value).length; out.textContent = n ? `${n} video${n > 1 ? 's' : ''} found` : ''; });
    go.addEventListener('click', async () => {
      const items = WL.url.extractVideoUrls(ta.value).map((p) => ({ id: p.id, startSec: p.startSec || 0 }));
      if (!items.length) { out.textContent = 'No YouTube video links found.'; return; }
      feature('import_paste', 'used', { n: items.length });
      go.disabled = true;
      const r = await send({ type: 'importUrls', items, source: 'paste', surface: SURFACE });
      go.disabled = false; ta.value = '';
      out.textContent = `Added ${r.added}${r.already ? `, ${r.already} already in the library` : ''}.`;
    });
    feature('import_paste', 'exposed');
    box.append(ta, el('div', { class: 'row' }, go, out));
    return box;
  }

  /** Import every YouTube video in a bookmarks folder (asks for the optional bookmarks permission). */
  function bookmarksSection() {
    const box = el('div', {}, el('h3', { class: 'sub', text: 'Add from a bookmarks folder' }));
    const btn = el('button', { class: 'btn', text: 'Choose a bookmarks folder…' });
    const slot = el('div', {});
    btn.addEventListener('click', async () => {
      if (!(await browser.permissions.request({ permissions: ['bookmarks'] }))) return;
      feature('import_bookmarks', 'used', { step: 'open' });
      const tree = await browser.bookmarks.getTree();
      const folders = [];
      const countVideos = (n) => (n.url ? (WL.url.parseVideoUrl(n.url) ? 1 : 0) : (n.children || []).reduce((a, c) => a + countVideos(c), 0));
      (function walk(n, path) {
        for (const c of n.children || []) {
          if (c.url) continue;
          const p = path ? path + ' / ' + (c.title || '(untitled)') : (c.title || '(untitled)');
          const v = countVideos(c);
          if (v) folders.push({ id: c.id, path: p, videos: v, node: c });
          walk(c, p);
        }
      })(tree[0], '');
      slot.textContent = '';
      if (!folders.length) { slot.append(el('p', { class: 'small', text: 'No bookmark folders contain YouTube videos.' })); return; }
      const sel = el('select', {}, folders.map((f, i) => el('option', { value: String(i), text: `${f.path} (${f.videos})` })));
      const go = el('button', { class: 'btn', text: 'Add these videos' });
      const out = el('span', { class: 'small' });
      go.addEventListener('click', async () => {
        const f = folders[Number(sel.value)];
        const items = [], seen = new Set();
        (function collect(n) { for (const c of n.children || []) { if (c.url) { const p = WL.url.parseVideoUrl(c.url); if (p && !seen.has(p.id)) { seen.add(p.id); items.push({ id: p.id, startSec: p.startSec || 0, title: c.title || null }); } } else collect(c); } })(f.node);
        feature('import_bookmarks', 'used', { step: 'import', n: items.length });
        go.disabled = true;
        const r = await send({ type: 'importUrls', items, source: 'bookmarks', surface: SURFACE, context: { bookmarkFolder: f.path } });
        go.disabled = false;
        out.textContent = `Added ${r.added}${r.already ? `, ${r.already} already in the library` : ''}. The bookmarks themselves are untouched.`;
      });
      slot.append(el('div', { class: 'row' }, sel, go, out));
    });
    feature('import_bookmarks', 'exposed');
    box.append(el('div', { class: 'row' }, btn), slot);
    return box;
  }

  /** Log export: JSON Lines (optionally gzip) or CSV for one event type, over a date range. The JSONL file's
   * first line carries the library and EVENTS.md so the export can be understood on its own. */
  function exportSection() {
    const box = el('div', { class: 'log-export' }, el('h3', { class: 'sub', text: 'Export the log' }));
    const iso = (t) => new Date(t - new Date(t).getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    const from = el('input', { type: 'date', 'aria-label': 'From' }), to = el('input', { type: 'date', 'aria-label': 'To', value: iso(Date.now()) });
    const fmt = el('select', { 'aria-label': 'Format' },
      el('option', { value: 'jsonl', text: 'JSON Lines' }), el('option', { value: 'jsonl.gz', text: 'JSON Lines, gzip' }), el('option', { value: 'csv', text: 'CSV (one event type)' }));
    const typeSel = el('select', { 'aria-label': 'Event type', hidden: '' }, Object.keys(root.WL.events.TYPES).map((t) => el('option', { value: t, text: t })));
    fmt.addEventListener('change', () => { typeSel.hidden = fmt.value !== 'csv'; });
    const go = el('button', { class: 'btn', text: 'Export' });
    const out = el('span', { class: 'small' });
    go.addEventListener('click', async () => {
      const f = from.value ? new Date(from.value + 'T00:00:00').getTime() : 0;
      const t = to.value ? new Date(to.value + 'T23:59:59.999').getTime() : Date.now();
      go.disabled = true; out.textContent = 'Reading…';
      try {
        await send({ type: 'logStats' }); // flushes pending writes first
        const events = [];
        await WL.db.eachEvent(f, t, (e) => { if (fmt.value !== 'csv' || e.type === typeSel.value) events.push(e); });
        const stamp = `${from.value || 'start'}_to_${to.value || iso(Date.now())}`;
        if (fmt.value === 'csv') {
          download(`pocketwatch-log-${typeSel.value}-${stamp}.csv`, WL.csv.eventsCsv(events), 'text/csv');
        } else {
          const [lib, doc] = await Promise.all([send({ type: 'exportData', surface: SURFACE }), fetch(browser.runtime.getURL('EVENTS.md')).then((r) => r.text())]);
          const header = { pocketwatchLogExport: { version: browser.runtime.getManifest().version, exportedAt: new Date().toISOString(), from: f ? new Date(f).toISOString() : null, to: new Date(t).toISOString(), events: events.length, eventsDoc: doc, library: lib } };
          const text = [JSON.stringify(header)].concat(events.map((e) => JSON.stringify(e))).join('\n') + '\n';
          if (fmt.value === 'jsonl.gz') {
            const gz = await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).blob();
            download(`pocketwatch-log-${stamp}.jsonl.gz`, gz, 'application/gzip');
          } else download(`pocketwatch-log-${stamp}.jsonl`, text, 'application/x-ndjson');
        }
        feature('log_export', 'used', { format: fmt.value, events: events.length });
        UI.log('export_done', { kind: 'log_' + fmt.value.replace('.', '_'), count: events.length });
        out.textContent = `${events.length.toLocaleString()} events exported.`;
      } catch (e) { out.textContent = 'Export failed: ' + (e && e.message || e); }
      go.disabled = false;
    });
    feature('log_export', 'exposed');
    box.append(el('div', { class: 'row small' }, 'From', from, 'to', to, fmt, typeSel, go, out),
      el('p', { class: 'small', text: 'JSON Lines: one event per line; the first line holds the library and EVENTS.md (what every field means). Nothing leaves this machine except this file.' }));
    return box;
  }

  /** Below the integration options: site access, history sync status and the availability check. */
  function integrationTools(section, settings) {
    // Return YouTube Dislike's site access can be missing after an update (or revoked in about:addons)
    if (settings.intRYD) browser.permissions.contains({ origins: ['https://returnyoutubedislikeapi.com/*'] }).then((ok) => {
      if (ok) return;
      const b = el('button', { class: 'btn small', text: 'Allow access to returnyoutubedislikeapi.com' });
      b.addEventListener('click', async () => { if (await browser.permissions.request({ origins: ['https://returnyoutubedislikeapi.com/*'] })) b.replaceWith(el('p', { class: 'small', text: 'Access granted. Votes arrive over the next day.' })); });
      section.append(el('p', { class: 'small warn', text: 'Return YouTube Dislike is on, but Firefox has not granted access to its site yet.' }), b);
    });
    // YouTube history sync: status and Sync now
    const ysOut = el('span', { class: 'small' });
    const ysBtn = el('button', { class: 'btn small', text: 'Sync from YouTube history now' });
    const ysText = (st) => {
      if (!st || !st.enabled) return 'Off.';
      const r = st.result || {};
      const when = r.at ? new Date(r.at).toLocaleString() : 'not yet';
      const msg = { ok: `read ${r.items} videos, ${r.updated || 0} library videos updated, ${r.history || 0} watches added to history`,
        signed_out: 'not signed in to YouTube in this Firefox', other_account: 'a different YouTube account is signed in (see the library)',
        empty: 'your YouTube history page was empty (is watch history paused?)', parse_failed: 'couldn\'t read the history page', consent: 'YouTube is asking about cookies: open YouTube once and answer it', network: 'offline' }[r.state] || r.state || '';
      return `Last sync: ${when}${msg ? ' · ' + msg : ''}${st.gapSince ? ' · history before ' + WL.format.dateShort(st.gapSince) + ' not reached yet' : ''}`;
    };
    send({ type: 'ytSyncStatus' }).then((st) => { ysOut.textContent = ysText(st); });
    ysBtn.addEventListener('click', async () => {
      feature('youtube_sync', 'used', { manual: true });
      ysBtn.disabled = true; ysOut.textContent = 'Syncing…';
      await send({ type: 'ytSync', trigger: 'manual' });
      ysBtn.disabled = false; ysOut.textContent = ysText(await send({ type: 'ytSyncStatus' }));
    });
    section.append(el('div', { class: 'row' }, ysBtn, ysOut));
    const avBtn = el('button', { class: 'btn small', text: 'Check availability now' });
    avBtn.addEventListener('click', async () => {
      feature('availability_check', 'used', { manual: true });
      avBtn.disabled = true; avBtn.textContent = 'Checking (about 3 s per video)…';
      const r = await send({ type: 'checkAvailability' });
      avBtn.disabled = false;
      avBtn.textContent = r ? `Checked ${r.checked}: ${r.unavailable} unavailable, ${r.changed} changed` : 'A check is already running';
    });
    feature('availability_check', 'exposed');
    section.append(el('div', { class: 'row' }, avBtn), el('p', { class: 'small', text: 'Videos checked in the last 7 days are skipped.' }));
  }

  /** Export, import, Takeout and backups. */
  async function dataSection(data) {
    const dataOpts = [...data.querySelectorAll('.opt')]; dataOpts.forEach((o) => o.remove()); // schema options go under Backups below
    const exp = el('button', { class: 'btn', text: 'Export library (JSON)' });
    exp.addEventListener('click', async () => {
      feature('export_json', 'used');
      const snap = await send({ type: 'exportData', surface: SURFACE });
      download(`watch-library-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(snap, null, 1), 'application/json');
    });
    feature('export_json', 'exposed');
    const imp = el('button', { class: 'btn', text: 'Import library (JSON)…' });
    const file = el('input', { type: 'file', accept: '.json,application/json', hidden: '' });
    imp.addEventListener('click', () => file.click());
    file.addEventListener('change', async () => {
      const f = file.files && file.files[0];
      file.value = '';
      if (!f) return;
      try {
        const parsed = JSON.parse(await f.text());
        feature('import_json', 'used');
        const r = await send({ type: 'importData', data: parsed, surface: SURFACE });
        toast(`Imported: ${r.added} new, ${r.merged} merged with existing${r.skipped ? `, ${r.skipped} skipped` : ''}. A backup was taken first.`, { ms: 5000 });
      } catch (e) { toast('Import failed: ' + (e && e.message || e), { ms: 6000 }); }
    });
    feature('import_json', 'exposed');
    const csvBtn = el('button', { class: 'btn', text: 'Export library (CSV)' });
    csvBtn.addEventListener('click', async () => {
      feature('export_csv', 'used');
      const records = await send({ type: 'list' });
      download(`watch-library-${new Date().toISOString().slice(0, 10)}.csv`, WL.csv.libraryCsv(records), 'text/csv');
      UI.log('export_done', { kind: 'csv', count: records.length });
    });
    feature('export_csv', 'exposed');
    data.append(el('div', { class: 'row' }, exp, csvBtn, imp, file),
      el('p', { class: 'small', text: 'Import merges into the current library: nothing is removed, and the furthest position wins.' }), );
    data.append(pasteSection(), bookmarksSection());
    data.append(takeoutSection());
    data.append(el('h3', { class: 'sub', text: 'Backups' }),
      el('p', { class: 'small', text: 'Taken automatically before Gather tabs, imports, Takeout imports, restores and schema migrations (last 5 kept).' }));
    const backups = await send({ type: 'listBackups' });
    if (backups.length) feature('backup_restore', 'exposed');
    for (const b of backups) {
      const rb = el('button', { class: 'btn small', text: 'Restore' });
      rb.addEventListener('click', async () => {
        if (!confirm(`Replace the current library with the backup from ${new Date(b.ts).toLocaleString()} (${b.count} videos)?\n\nThe current library is backed up first.`)) return;
        feature('backup_restore', 'used');
        const n = await send({ type: 'restoreBackup', id: b.id });
        toast(`Restored ${n} videos.`);
      });
      const dl = el('button', { class: 'btn small', text: 'Save to Downloads', title: 'Save this backup as a JSON file' });
      dl.addEventListener('click', async () => {
        feature('backup_restore', 'used', { action: 'download' });
        const full = await WL.db.getBackup(b.id);
        download(`pocketwatch-backup-${new Date(b.ts).toISOString().slice(0, 10)}-${b.reason}.json`, JSON.stringify(full && full.data), 'application/json');
      });
      data.append(el('div', { class: 'row small' }, `${new Date(b.ts).toLocaleString()} · ${b.reason} · ${b.count} videos `, rb, dl));
    }
    dataOpts.forEach((o) => data.append(o));
    const nowBtn = el('button', { class: 'btn small', text: 'Back up to Downloads now' });
    nowBtn.addEventListener('click', async () => {
      if (!(await browser.permissions.request({ permissions: ['downloads'] }))) return;
      feature('backup_downloads', 'used', { manual: true });
      const n = await send({ type: 'downloadsBackup' });
      nowBtn.textContent = n != null ? `Saved ${n} videos to Downloads/Pocketwatch` : 'Not saved';
    });
    data.append(el('div', { class: 'row' }, nowBtn));
  }

  /** Log size, deleting, exporting and the recent-events viewer. `again` redraws the page. */
  async function logSection(again) {
    const logSec = el('section', {}, el('h2', { text: 'Behaviour log' }));
    const stats = await send({ type: 'logStats' });
    const mb = (n) => n == null ? '?' : (n / 1048576).toFixed(1) + ' MB';
    logSec.append(el('p', { class: 'small', text: `${stats.events.toLocaleString()} events · ${stats.thumbs} thumbnails · ${mb(stats.usage)} used by the extension in total. Nothing leaves this machine unless you export it.` }));
    if (stats.impressions) logSec.append(el('p', { class: 'small', text: `Feed impressions: ${stats.impressions.items.toLocaleString()} thumbnails seen in ${stats.impressions.count.toLocaleString()} batches · about ${mb(stats.impressions.bytes)}.` }));
    if (stats.health && stats.health.idbWriteFailures) logSec.append(el('p', { class: 'warn small', text: `${stats.health.idbWriteFailures} log write failure(s); last: ${stats.health.lastIdbError}` }));
    const delAll = el('button', { class: 'btn danger', text: 'Delete all logs' });
    delAll.addEventListener('click', async () => {
      if (!confirm('Delete the whole behaviour log? This cannot be undone. (The library itself is not affected.)')) return;
      feature('log_delete', 'used', { all: true });
      await send({ type: 'deleteLogs' }); again();
    });
    const days = el('input', { type: 'number', min: 1, value: '90', style: 'width:80px' });
    const delOld = el('button', { class: 'btn', text: 'Delete older than (days)' });
    delOld.addEventListener('click', async () => {
      const d = Number(days.value); if (!(d > 0)) return;
      if (!confirm(`Delete log events older than ${d} days? This cannot be undone.`)) return;
      feature('log_delete', 'used', { days: d });
      const n = await send({ type: 'deleteLogs', beforeTs: Date.now() - d * 86400000 });
      toast(`Deleted ${n} events.`); again();
    });
    logSec.append(el('div', { class: 'row' }, delAll, delOld, days));
    logSec.append(exportSection());

    // recent events viewer
    const typeSel = el('select', {}, el('option', { value: '', text: 'All types' }), Object.keys(root.WL.events.TYPES).map((t) => el('option', { value: t, text: t })));
    const table = el('table', { class: 'events' });
    async function loadEvents() {
      const list = await send({ type: 'recentEvents', limit: 100, eventType: typeSel.value || null });
      table.textContent = '';
      for (const e of list) {
        table.append(el('tr', {}, el('td', { text: new Date(e.ts).toLocaleTimeString() }), el('td', { text: e.type }), el('td', { text: e.surface }),
          el('td', { text: e.videoId || '' }), el('td', { class: 'data', text: JSON.stringify(e.data) })));
      }
      if (!list.length) table.append(el('tr', {}, el('td', { text: 'No events yet.' })));
    }
    typeSel.addEventListener('change', loadEvents);
    const refresh = el('button', { class: 'btn small', text: 'Refresh' });
    refresh.addEventListener('click', loadEvents);
    const details = el('details', {}, el('summary', { text: 'Recent events (what is being recorded)' }), el('div', { class: 'row' }, typeSel, refresh), table);
    details.addEventListener('toggle', () => { if (details.open) { feature('log_viewer', 'used'); loadEvents(); } });
    logSec.append(details);
    return logSec;
  }

  async function render(main, settings, onSaved) {
    main.textContent = '';
    const wrap = el('div', { class: 'settings' });
    main.append(wrap);
    const sections = {};
    for (const s of SCHEMA) {
      if (!sections[s.section]) {
        const sec = el('section', {}, el('h2', { text: s.section }));
        sections[s.section] = sec; wrap.append(sec);
      }
      const opt = el('div', { class: 'opt' });
      const ctl = control(s, settings[s.key], async (v) => {
        // optional permissions must be requested first thing in the click handler
        if (s.key === 'backupToDownloads' && v && !(await browser.permissions.request({ permissions: ['downloads'] }))) { ctl.checked = false; return; }
        if (s.key === 'intRYD' && v && !(await browser.permissions.request({ origins: ['https://returnyoutubedislikeapi.com/*'] }))) { ctl.checked = false; return; }
        await send({ type: 'setSetting', key: s.key, value: v, surface: SURFACE }); await onSaved();
        if (s.key === 'backupToDownloads' && v) feature('backup_downloads', 'used');
      });
      if (s.type === 'multi') opt.append(el('label', { text: s.label }), el('span'), ctl);
      else opt.append(el('label', { for: 'opt-' + s.key, text: s.label }), ctl);
      if (s.help) opt.append(el('div', { class: 'help', text: s.help }));
      sections[s.section].append(opt);
    }
    integrationTools(sections['Integrations'], settings);
    sections['Playback'].append(el('p', { class: 'small', text: 'Keyboard shortcut for Add & close tab: Alt+Shift+W by default. Change it in Firefox: about:addons → ⚙ → Manage Extension Shortcuts.' }));

    await dataSection(sections['Data']);
    wrap.append(sections['Data']);
    wrap.append(await logSection(() => render(main, settings, onSaved)));

    wrap.append(el('section', {}, el('h2', { text: 'Credits' }),
      el('p', { class: 'small' }, 'Segment data from ', el('a', { href: 'https://sponsor.ajay.app', target: '_blank', rel: 'noreferrer', text: 'SponsorBlock' }),
        ' and titles from ', el('a', { href: 'https://dearrow.ajay.app', target: '_blank', rel: 'noreferrer', text: 'DeArrow' }),
        ', community projects by Ajay Ramachandran and contributors (CC BY-NC-SA 4.0 data). Like/dislike counts from ',
        el('a', { href: 'https://returnyoutubedislike.com', target: '_blank', rel: 'noreferrer', text: 'Return YouTube Dislike' }), ' (community project; dislikes are estimates).')));
  }

  // ---------- Google Takeout import ----------
  function takeoutSection() {
    const fmt = root.WL.format;
    const box = el('div', { class: 'takeout' });
    const pick = el('button', { class: 'btn', text: 'Import from Google Takeout…' });
    const input = el('input', { type: 'file', multiple: '', accept: '.html,.htm,.json,.csv', hidden: '' });
    const out = el('div', { class: 'takeout-out' });
    box.append(el('h3', { text: 'Google Takeout' }),
      el('p', { class: 'small', text: 'Unzip your Takeout export and pick watch-history.html (or .json), plus any playlist CSVs (e.g. "Watch later-videos.csv"). Videos you watched on your phone or TV after saving them can be marked completed (you review the list first), and your history appears in Completed, newest first, merged with the videos you finished in the library (also in the behaviour log). Re-import a newer export any time: only new watches are added.' }),
      el('div', { class: 'row' }, pick, input), out);
    feature('takeout_import', 'exposed');
    pick.addEventListener('click', () => input.click());
    input.addEventListener('change', async () => {
      const list = [...(input.files || [])];
      input.value = '';
      if (!list.length) return;
      out.replaceChildren(el('p', { class: 'small', text: `Reading ${list.length} file(s)…` }));
      try {
        const files = [];
        for (const f of list) files.push({ name: f.name, text: await f.text() });
        const a = await root.TakeoutFlow.analyse(files, send);
        renderReview(out, a);
      } catch (e) { out.replaceChildren(el('p', { class: 'warn', text: 'Could not read the Takeout files: ' + (e && e.message || e) })); }
    });
    return box;

    function renderReview(out, a) {
      const lines = [];
      if (a.range) lines.push(`${a.watches.toLocaleString()} YouTube watches (${a.uniqueVideos.toLocaleString()} videos), ${fmt.dateShort(a.range[0])} – ${fmt.dateShort(a.range[1])}.`);
      const already = a.watches - a.fresh.length;
      if (already) lines.push(`${already.toLocaleString()} of these are already in the behaviour log; ${a.fresh.length.toLocaleString()} are new.`);
      const skippedBits = [];
      if (a.musicSkipped) skippedBits.push(`${a.musicSkipped.toLocaleString()} YouTube Music plays`);
      if (a.skipped.posts) skippedBits.push(`${a.skipped.posts.toLocaleString()} community posts`);
      if (a.skipped.ads) skippedBits.push(`${a.skipped.ads} ads`);
      if (a.skipped.other) skippedBits.push(`${a.skipped.other} other entries`);
      if (skippedBits.length) lines.push('Skipped: ' + skippedBits.join(', ') + '.');
      const notUsed = [];
      if (a.counts.search) notUsed.push('search history');
      if (a.counts.subscriptions) notUsed.push('subscriptions');
      if (a.counts.playlist_index) notUsed.push('the playlist index (playlists.csv)');
      if (a.counts.unknown) notUsed.push(`${a.counts.unknown} unrecognised file(s)`);
      if (notUsed.length) lines.push('Not imported: ' + notUsed.join(', ') + '.');
      if (a.zoneUnknown) lines.push(`${a.zoneUnknown} dates had an unknown time zone and were read as UTC.`);
      for (const p of a.playlists) lines.push(`Playlist "${p.name}": ${p.items.length} videos will be added to the library (tagged "${p.name}").`);
      const kids = lines.map((t) => el('p', { class: 'small', text: t }));
      for (const err of a.errors) kids.push(el('p', { class: 'warn small', text: err }));

      const checks = [];
      if (a.plan.length) {
        kids.push(el('h4', { text: `Watched elsewhere after you saved them (${a.plan.length})` }),
          el('p', { class: 'small', text: 'Ticked videos are marked completed. Unticked ones are suggestions only: probably watched in this browser (YouTube history records that too), or partly watched here, where history can\'t tell how far you got.' }));
        const all = el('button', { class: 'btn small', text: 'Tick all' });
        const none = el('button', { class: 'btn small', text: 'Untick all' });
        all.addEventListener('click', () => checks.forEach((c) => { c.checked = true; }));
        none.addEventListener('click', () => checks.forEach((c) => { c.checked = false; }));
        kids.push(el('div', { class: 'row' }, all, none));
        const why = { watched_elsewhere: 'watched elsewhere', probably_this_browser: 'probably this browser', in_progress_unsure: 'partly watched here' };
        const listEl = el('div', { class: 'takeout-list' });
        for (const p of a.plan) {
          const c = el('input', { type: 'checkbox' }); c.checked = p.suggest; c.dataset.id = p.id; checks.push(c);
          const pct = p.durationSec ? ` · ${Math.round(100 * p.positionSec / p.durationSec)}% here` : '';
          listEl.append(el('label', { class: 'takeout-item' }, c,
            el('span', { class: 'ti-title', text: p.title }),
            el('span', { class: 'ti-meta small', text: `${p.channel ? p.channel + ' · ' : ''}${p.status === 'in_progress' ? 'in progress' : 'queued'}${pct} · ${why[p.reason]} · last ${fmt.dateShort(p.lastTs)}${p.count > 1 ? ` · ${p.count}×` : ''}` })));
        }
        kids.push(listEl);
      } else if (a.libraryMatches) {
        kids.push(el('p', { class: 'small', text: `${a.libraryMatches} library videos appear in the history, none watched after you saved them.` }));
      }

      const go = el('button', { class: 'btn primary', text: 'Import' });
      const status = el('p', { class: 'small' });
      go.addEventListener('click', async () => {
        go.disabled = true;
        try {
          const res = await root.TakeoutFlow.run(a, { complete: checks.filter((c) => c.checked).map((c) => c.dataset.id), }, send, (t) => { status.textContent = t; });
          out.replaceChildren(el('p', { text: `Done. ${res.completed} marked completed · ${res.loggingOff ? 'history not added to the log (logging is paused or watching is off; import again later to add it)' : res.backfilled.toLocaleString() + ' watches added to the log'}${res.playlistAdded ? ` · ${res.playlistAdded} playlist videos added` : ''}${res.playlistExisting ? ` (${res.playlistExisting} already saved)` : ''}. A backup was taken first (Settings → Data).` }));
        } catch (e) { status.textContent = 'Import failed: ' + (e && e.message || e); go.disabled = false; }
      });
      kids.push(el('div', { class: 'row' }, go), status);
      out.replaceChildren(...kids);
    }
  }

  root.SettingsView = { render };
})(globalThis);
