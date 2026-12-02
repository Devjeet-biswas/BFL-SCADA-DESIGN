/* =============================================================================
 * alarms.js (screen)  -  Alarms per line: active list, shelved, history, most frequent
 *
 * Perspective: view "Screens/Alarms"  params: lineId, tab, prio, grp, st, hl, hr, hev
 *   Priority summary     Labels bound to system.alarm.queryStatus counts (same query as header and banner)
 *   Active tab           Alarm Status Table, source filter "*{lineId}*", priority and equipment filters,
 *                        acknowledge (row, filtered, all), shelve (popup with reason, level 2)
 *   Shelved tab          Alarm Status Table in shelved mode / system.alarm.getShelvedPaths
 *   History tab          Alarm Journal Table with date range, priority and source filters
 *   Most frequent tab    Named Query on the alarm journal tables (count of activations per source)
 * All data comes from HMI.Alarms (one alarm model); this view only filters and displays it.
 * ========================================================================== */
(function (g) {
  'use strict';
  var HMI = g.HMI, T = HMI.Tags, UI = HMI.UI, A = HMI.Alarms, el = UI.el;

  var RANGES = { '1h': 3600, '8h': 8 * 3600, '24h': 86400, '7d': 7 * 86400 };
  var RANGE_LABEL = { '1h': '1 h', '8h': '8 h', '24h': '24 h', '7d': '7 days' };
  var REASONS = ['Sensor or instrument under maintenance', 'Nuisance alarm during material change', 'Equipment out of service',
                 'Known process condition, being worked on', 'Other (enter below)'];

  function lid(ctx) { return ctx.lineId || HMI.App.lineId(); }
  function root(ctx) { return ctx.root || HMI.App.root(); }
  function go(prm, patch) { var p = {}, k; for (k in prm) p[k] = prm[k]; for (k in patch) p[k] = patch[k]; HMI.App.navigate('alarms', p); }
  function prios(prm) { return prm.prio ? prm.prio.split(',') : A.PRIORITIES.slice(); }
  function dur(ms) {
    if (ms < 0) ms = 0;
    var s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60);
    return h ? h + ' h ' + m + ' min' : m ? m + ' min ' + (s % 60) + ' s' : s + ' s';
  }
  function fmtVL(a, v, lim) {
    if (a.mode === 'Equal' || a.def && a.def.mode === 'Equal') return 'state ON';
    var dec = Math.abs(lim) < 20 ? 1 : 0;
    return (v == null ? '–' : T.fmtNum(v, dec)) + ' / ' + (lim == null ? '–' : T.fmtNum(lim, dec)) + (a.unit ? ' ' + a.unit : '');
  }
  function chip(p) { return el('span', { cls: 'chip prio-' + p, text: p.toUpperCase() }); }

  /** Equipment groups installed on the line (filter list). */
  function groups(r) {
    var out = ['Line'];
    HMI.Schema.installedExtruders(r).forEach(function (id) { out.push('Extruder ' + id); out.push('Dosing ' + id); if (T.value(r + '/Extruder' + id + '/Conveying/Installed')) out.push('Conveying ' + id); });
    out = out.concat(['Die', 'Cooling', 'Bubble', 'Thickness', 'Haul-off']);
    if (T.value(r + '/Config/Has_Treater')) out.push('Treater');
    out.push('Winder');
    return out;
  }

  /* ---------------------------------------------------------- filters -- */
  function prioChips(prm) {
    var sel = prios(prm);
    return el('span', { cls: 'seg al-prio' }, A.PRIORITIES.map(function (p) {
      var on = sel.indexOf(p) >= 0;
      return el('button', { cls: on ? 'sel' : '', onclick: function () {
        var n = on ? sel.filter(function (x) { return x !== p; }) : sel.concat([p]);
        if (!n.length) n = A.PRIORITIES.slice();
        go(prm, { prio: n.length === 4 ? '' : A.PRIORITIES.filter(function (x) { return n.indexOf(x) >= 0; }).join(',') });
      } }, [el('i', { cls: 'al-dot prio-' + p }), p]);
    }));
  }
  function select(opts, value, onchange) {
    var s = el('select', { cls: 'inp al-sel', onchange: function () { onchange(s.value); } });
    opts.forEach(function (o) { var op = el('option', { value: o[0], text: o[1] }); if (o[0] === value) op.selected = true; s.appendChild(op); });
    return s;
  }
  function segParam(prm, key, opts, def) {
    var cur = prm[key] || def;
    return el('span', { cls: 'seg' }, opts.map(function (o) {
      return el('button', { cls: cur === o[0] ? 'sel' : '', text: o[1], onclick: function () { var p = {}; p[key] = o[0]; go(prm, p); } });
    }));
  }

  /* ------------------------------------------------------------ summary -- */
  function summary(ctx) {
    var r = root(ctx);
    var bar = el('div', { cls: 'card sumbar al-sum' });
    var tiles = {};
    A.PRIORITIES.forEach(function (p) {
      var n = el('span', { cls: 'num' }), u = el('span', { cls: 'dim' });
      tiles[p] = { n: n, u: u };
      bar.appendChild(el('div', { cls: 'sum-item al-tile' }, [el('span', { cls: 'k' }, [el('i', { cls: 'al-dot prio-' + p }), p]), el('span', { cls: 'v' }, [n, ' ', u])]));
    });
    var sh = el('span', { cls: 'num' }), unack = el('span', { cls: 'num' });
    bar.appendChild(el('div', { cls: 'sum-item' }, [el('span', { cls: 'k', text: 'Unacknowledged' }), el('span', { cls: 'v' }, unack)]));
    bar.appendChild(el('div', { cls: 'sum-item' }, [el('span', { cls: 'k', text: 'Shelved' }), el('span', { cls: 'v' }, sh)]));
    var hornTxt = el('span'), sil = el('button', { cls: 'btn', text: 'Silence horn', style: { height: '30px', fontSize: '12px', padding: '0 12px' }, onclick: function () { A.silenceHorn(r); } });
    bar.appendChild(el('div', { cls: 'sum-item grow' }, [el('span', { cls: 'k', text: 'Horn' }), el('span', { cls: 'v' }, hornTxt)]));
    bar.appendChild(sil);
    var upd = function () {
      var c = A.counts(r);
      A.PRIORITIES.forEach(function (p) {
        var b = c.byPriority[p];
        tiles[p].n.textContent = b.active + ' active';
        tiles[p].u.textContent = b.unacked ? '· ' + b.unacked + ' unacked' : '';
      });
      unack.textContent = c.unacked; unack.style.color = c.unacked ? 'var(--c-alm-high)' : '';
      sh.textContent = c.shelved;
      var h = A.hornActive(r);
      hornTxt.textContent = h ? 'SOUNDING' : 'silent'; hornTxt.style.color = h ? 'var(--c-alm-critical)' : 'var(--c-text-dim)';
      sil.disabled = !h;
    };
    ctx.add(A.onChange(upd)); upd();
    return bar;
  }

  /* ------------------------------------------------------------- active -- */
  function filteredActive(ctx, prm) {
    var ps = prios(prm), st = prm.st || 'all';
    return A.status(root(ctx)).filter(function (a) {
      if (ps.indexOf(a.priority) < 0) return false;
      if (prm.grp && a.group !== prm.grp) return false;
      if (st === 'unack' && a.acked) return false;
      if (st === 'acked' && !(a.active && a.acked)) return false;
      if (st === 'cleared' && a.active) return false;
      return true;
    });
  }

  function activePane(ctx, prm, view) {
    var r = root(ctx), b = el('div', { cls: 'al-pane' });
    b.appendChild(el('div', { cls: 'al-filters' }, [
      prioChips(prm),
      select([['', 'All equipment']].concat(groups(r).map(function (x) { return [x, x]; })), prm.grp || '', function (v) { go(prm, { grp: v }); }),
      segParam(prm, 'st', [['all', 'All states'], ['unack', 'Unacknowledged'], ['acked', 'Active, acked'], ['cleared', 'Cleared, unacked']], 'all')
    ]));
    var wrap = el('div', { cls: 'al-tbl-wrap' });
    b.appendChild(wrap);
    var draw = function () {
      var list = filteredActive(ctx, prm), now = Date.now();
      var tb = el('table', { cls: 'tbl al-tbl' });
      tb.appendChild(el('tr', null, ['Priority', 'State', 'Active since', 'Duration', 'Equipment', 'Alarm and guidance', 'Value / limit', 'Acknowledged', ''].map(function (h) { return el('th', { text: h }); })));
      if (!list.length) tb.appendChild(el('tr', null, el('td', { colspan: 9, cls: 'dim al-empty', text: A.status(r).length ? 'No alarms match the filter.' : 'No active or unacknowledged alarms on ' + lid(ctx) + '.' })));
      list.forEach(function (a) {
        var acts = el('td', { cls: 'al-act' });
        if (!a.acked) acts.appendChild(el('button', { cls: 'btn', text: 'Ack', onclick: function (e) { e.stopPropagation(); A.acknowledge(a.id); } }));
        if (a.priority !== 'Critical') acts.appendChild(el('button', { cls: 'btn', text: 'Shelve', onclick: function (e) { e.stopPropagation(); shelveDialog(a); } }));
        tb.appendChild(el('tr', { cls: 'al-row ' + (a.acked ? '' : 'unack ') + (a.active ? '' : 'cleared ') + (view.sel === a.id ? 'sel' : ''),
          onclick: function () { view.sel = a.id; draw(); } }, [
          el('td', null, chip(a.priority)),
          el('td', { cls: 'al-state', text: A.stateOf(a) }),
          el('td', { cls: 'nowrap', text: UI.time(a.activeTs, now - a.activeTs > 86400000) }),
          el('td', { cls: 'nowrap', text: a.active ? dur(now - a.activeTs) : 'cleared ' + UI.time(a.clearTs) }),
          el('td', { text: a.display }),
          el('td', null, [el('div', { text: a.label }), el('div', { cls: 'dim al-msg', text: a.message })]),
          el('td', { cls: 'nowrap r', text: fmtVL(a, a.value, a.limit) }),
          el('td', { cls: 'dim', text: a.acked ? a.ackUser + ' ' + UI.time(a.ackTs) : '' }),
          acts
        ]));
      });
      UI.clear(wrap); wrap.appendChild(tb);
      if (view.onCount) view.onCount(list.length);
    };
    ctx.add(A.onChange(draw)); ctx.every(1000, draw);
    return b;
  }

  /* ------------------------------------------------------------ shelved -- */
  function shelvedPane(ctx) {
    var r = root(ctx), b = el('div', { cls: 'al-pane' });
    b.appendChild(el('div', { cls: 'al-filters dim', text: 'Shelved alarms are hidden from the list, the counter, the banner and the horn until the time runs out. Their condition is still evaluated and journaled. Critical alarms cannot be shelved.' }));
    var wrap = el('div', { cls: 'al-tbl-wrap' });
    b.appendChild(wrap);
    var draw = function () {
      var list = A.shelvedList(r), now = Date.now();
      var tb = el('table', { cls: 'tbl al-tbl' });
      tb.appendChild(el('tr', null, ['Priority', 'Equipment', 'Alarm', 'Condition now', 'Shelved by', 'Reason', 'Remaining', ''].map(function (h) { return el('th', { text: h }); })));
      if (!list.length) tb.appendChild(el('tr', null, el('td', { colspan: 8, cls: 'dim al-empty', text: 'No shelved alarms on ' + lid(ctx) + '.' })));
      list.forEach(function (a) {
        tb.appendChild(el('tr', null, [
          el('td', null, chip(a.priority)), el('td', { text: a.display }), el('td', { text: a.label }),
          el('td', { text: a.active ? 'active' : 'normal', style: { color: a.active ? 'var(--c-manual)' : 'var(--c-ok)' } }),
          el('td', { text: a.shelveUser }), el('td', { text: a.shelveReason }),
          el('td', { cls: 'nowrap', text: dur(a.shelvedUntil - now) + ' (until ' + UI.time(a.shelvedUntil) + ')' }),
          el('td', { cls: 'al-act' }, el('button', { cls: 'btn', text: 'Unshelve', onclick: function () { var res = A.unshelve(a.id); UI.toast(res.ok ? 'Alarm unshelved' : res.msg, !res.ok); } }))
        ]));
      });
      UI.clear(wrap); wrap.appendChild(tb);
    };
    ctx.add(A.onChange(draw)); ctx.every(1000, draw);
    return b;
  }

  /* ------------------------------------------------------------ history -- */
  function histFilter(ctx, prm) {
    var hl = prm.hl || lid(ctx), range = prm.hr || '24h', now = Date.now();
    var f = { from: now - RANGES[range] * 1000, to: now };
    if (hl !== 'all') f.line = hl;
    if (prm.prio) f.priorities = prios(prm);
    if (prm.grp) f.group = prm.grp;
    return f;
  }
  function histFilters(ctx, prm, withEvents) {
    var lines = [['all', 'All lines']].concat(HMI.Site.lines.map(function (l) { return [l, l + (l === lid(ctx) ? ' (this line)' : '')]; }));
    var row = [
      select(lines, prm.hl || lid(ctx), function (v) { go(prm, { hl: v }); }),
      prioChips(prm),
      select([['', 'All equipment']].concat(groups(root(ctx)).map(function (x) { return [x, x]; })), prm.grp || '', function (v) { go(prm, { grp: v }); }),
      segParam(prm, 'hr', Object.keys(RANGES).map(function (k) { return [k, RANGE_LABEL[k]]; }), '24h')
    ];
    if (withEvents) row.push(segParam(prm, 'hev', [['all', 'All events'], ['act', 'Activations']], 'all'));
    return el('div', { cls: 'al-filters' }, row);
  }

  function historyPane(ctx, prm) {
    var b = el('div', { cls: 'al-pane' });
    b.appendChild(histFilters(ctx, prm, true));
    var info = el('div', { cls: 'al-info' });
    b.appendChild(info);
    var wrap = el('div', { cls: 'al-tbl-wrap' });
    b.appendChild(wrap);
    var MAX = 400;
    var draw = function () {
      var f = histFilter(ctx, prm);
      if (prm.hev === 'act') f.events = ['Active'];
      var list = A.journal(f);
      var acts = list.filter(function (e) { return e.event === 'Active'; });
      var per = {}; A.PRIORITIES.forEach(function (p) { per[p] = 0; });
      acts.forEach(function (e) { per[e.priority]++; });
      UI.clear(info);
      info.appendChild(el('span', { text: list.length + ' events, ' + acts.length + ' activations in the last ' + RANGE_LABEL[prm.hr || '24h'] + ':' }));
      A.PRIORITIES.forEach(function (p) { info.appendChild(el('span', { cls: 'al-cnt' }, [el('i', { cls: 'al-dot prio-' + p }), p + ' ' + per[p]])); });
      if (list.length > MAX) info.appendChild(el('span', { cls: 'dim', text: '· showing the newest ' + MAX }));
      var tb = el('table', { cls: 'tbl al-tbl' });
      tb.appendChild(el('tr', null, ['Time', 'Event', 'Priority', 'Line', 'Equipment', 'Alarm', 'Value / limit', 'User', 'Note'].map(function (h) { return el('th', { text: h }); })));
      if (!list.length) tb.appendChild(el('tr', null, el('td', { colspan: 9, cls: 'dim al-empty', text: 'No journal entries match the filter.' })));
      list.slice(0, MAX).forEach(function (e) {
        tb.appendChild(el('tr', { cls: 'ev-' + e.event.replace(/\s/g, '') }, [
          el('td', { cls: 'nowrap', text: UI.time(e.ts, true) }), el('td', { cls: 'al-ev', text: e.event }), el('td', null, chip(e.priority)),
          el('td', { text: e.line }), el('td', { text: e.display }), el('td', { text: e.label }),
          el('td', { cls: 'nowrap r', text: e.event === 'Active' ? fmtVL({ mode: e.value === 1 && e.limit === 1 ? 'Equal' : '', unit: e.unit }, e.value, e.limit) : '' }),
          el('td', { text: e.user }), el('td', { cls: 'dim', text: e.note })
        ]));
      });
      UI.clear(wrap); wrap.appendChild(tb);
    };
    draw();
    ctx.add(A.onChange(draw));
    return b;
  }

  /* ------------------------------------------------------- most frequent -- */
  function frequentPane(ctx, prm) {
    var b = el('div', { cls: 'al-pane' });
    b.appendChild(histFilters(ctx, prm, false));
    var body = el('div', { cls: 'al-freq' });
    b.appendChild(body);
    var draw = function () {
      var f = histFilter(ctx, prm), top = A.frequent(f, 10);
      var max = top.length ? top[0].count : 1;
      UI.clear(body);
      var left = el('div', { cls: 'card al-fcard' }, el('div', { cls: 'card-h', text: 'Top 10 alarms (activations, last ' + RANGE_LABEL[prm.hr || '24h'] + ')' }));
      var tb = el('table', { cls: 'tbl al-tbl' });
      tb.appendChild(el('tr', null, ['#', 'Priority', 'Line', 'Equipment', 'Alarm', 'Activations', '', 'Time active', 'Last'].map(function (h) { return el('th', { text: h }); })));
      if (!top.length) tb.appendChild(el('tr', null, el('td', { colspan: 9, cls: 'dim al-empty', text: 'No activations in this range.' })));
      top.forEach(function (r, i) {
        tb.appendChild(el('tr', null, [el('td', { text: String(i + 1) }), el('td', null, chip(r.priority)), el('td', { text: r.line }), el('td', { text: r.display }),
          el('td', { text: r.label }), el('td', { cls: 'r num', text: String(r.count) }),
          el('td', { cls: 'al-barc' }, el('div', { cls: 'al-bar' }, el('i', { style: { width: (r.count / max * 100) + '%' } }))),
          el('td', { cls: 'nowrap', text: r.activeMs ? dur(r.activeMs) : '–' }), el('td', { cls: 'nowrap', text: UI.time(r.last, true) })]));
      });
      left.appendChild(el('div', { cls: 'card-b' }, tb));
      // activations per equipment group
      var per = {}, acts = A.journal(f).filter(function (e) { return e.event === 'Active'; });
      acts.forEach(function (e) { per[e.group] = (per[e.group] || 0) + 1; });
      var keys = Object.keys(per).sort(function (a, c) { return per[c] - per[a]; });
      var gmax = keys.length ? per[keys[0]] : 1;
      var right = el('div', { cls: 'card al-fcard' }, el('div', { cls: 'card-h', text: 'Activations per equipment' }));
      var tb2 = el('table', { cls: 'tbl al-tbl' });
      if (!keys.length) tb2.appendChild(el('tr', null, el('td', { cls: 'dim al-empty', text: 'No activations in this range.' })));
      keys.forEach(function (k) {
        tb2.appendChild(el('tr', null, [el('td', { text: k }), el('td', { cls: 'r num', text: String(per[k]) }),
          el('td', { cls: 'al-barc' }, el('div', { cls: 'al-bar' }, el('i', { style: { width: (per[k] / gmax * 100) + '%' } })))]));
      });
      right.appendChild(el('div', { cls: 'card-b' }, tb2));
      body.appendChild(left); body.appendChild(right);
    };
    draw();
    return b;
  }

  /* ------------------------------------------------------------- dialogs -- */
  function shelveDialog(a) {
    var c = A.canShelve(a);
    if (!c.ok) { UI.toast(c.msg, true); return; }
    var minutes = 30, reasonSel, reasonTxt, msg, durBtns = [];
    UI.popup({
      title: 'Shelve alarm', cls: 'rc-dlg', modal: true,
      body: function (b) {
        b.appendChild(el('div', { cls: 'rc-dlg-t' }, [chip(a.priority), ' ', el('b', { text: a.display }), ': ' + a.label]));
        b.appendChild(el('div', { cls: 'dim', style: { marginBottom: '10px' }, text: 'The alarm is hidden from lists, counter, banner and horn for the selected time. It is still evaluated and journaled.' }));
        var seg = el('span', { cls: 'seg' });
        A.SHELVE_MINUTES.forEach(function (m) {
          var bt = el('button', { cls: m === minutes ? 'sel' : '', text: m < 60 ? m + ' min' : m / 60 + ' h', onclick: function () {
            minutes = m; durBtns.forEach(function (x) { x.classList.toggle('sel', x === bt); });
          } });
          durBtns.push(bt); seg.appendChild(bt);
        });
        reasonSel = el('select', { cls: 'inp' });
        REASONS.forEach(function (r) { reasonSel.appendChild(el('option', { value: r, text: r })); });
        reasonTxt = el('input', { cls: 'inp', maxlength: 120, placeholder: 'details (required for "Other")' });
        b.appendChild(el('div', { cls: 'rc-form' }, [el('label', { text: 'Duration' }), seg, el('label', { text: 'Reason' }), reasonSel, el('label', { text: 'Details' }), reasonTxt]));
        msg = el('div', { cls: 'kp-msg' });
        b.appendChild(msg);
      },
      footer: function (f, pctx, api) {
        f.appendChild(el('button', { cls: 'btn', text: 'Cancel', onclick: api.close }));
        f.appendChild(el('button', { cls: 'btn primary', text: 'Shelve', onclick: function () {
          var r = reasonSel.value, d = reasonTxt.value.trim();
          if (/^Other/.test(r)) { if (d.length < 3) { msg.textContent = 'Enter the reason in Details'; return; } r = d; } else if (d) r = r + ': ' + d;
          var res = A.shelve(a.id, minutes, r);
          if (!res.ok) { msg.textContent = res.msg; return; }
          api.close();
          UI.toast('Alarm shelved for ' + (minutes < 60 ? minutes + ' min' : minutes / 60 + ' h'));
        } }));
      }
    });
  }

  /* -------------------------------------------------------------- screen -- */
  var TABS = [{ id: 'active', label: 'Active alarms' }, { id: 'shelved', label: 'Shelved' }, { id: 'history', label: 'History' }, { id: 'frequent', label: 'Most frequent' }];
  var viewState = { sel: null, count: 0 };

  HMI.Screens.register({
    id: 'alarms',
    title: 'Alarms',
    nav: { label: 'Alarms', icon: 'alarms' },
    view: 'Screens/Alarms',
    render: function (view, ctx, prm) {
      var tab = prm.tab || 'active';
      var wrap = el('div', { cls: 'scr' });
      wrap.appendChild(summary(ctx));
      var card = el('div', { cls: 'card al-main' });
      var t = TABS.filter(function (x) { return x.id === tab; })[0] || TABS[0];
      card.appendChild(el('div', { cls: 'card-h' }, [t.label + '  ·  ' + lid(ctx), el('span', { cls: 'right', text: A.definitions(root(ctx)).length + ' alarms configured on this line (incl. equipment not installed)' })]));
      var body = el('div', { cls: 'card-b al-body' });
      if (tab === 'shelved') body.appendChild(shelvedPane(ctx));
      else if (tab === 'history') body.appendChild(historyPane(ctx, prm));
      else if (tab === 'frequent') body.appendChild(frequentPane(ctx, prm));
      else body.appendChild(activePane(ctx, prm, viewState));
      card.appendChild(body);
      wrap.appendChild(card);
      view.appendChild(wrap);
    },
    footer: function (ctx, prm) {
      var tab = prm.tab || 'active';
      var tabs = TABS.map(function (t) { return { label: t.label, active: t.id === tab, onclick: function () { go(prm, { tab: t.id }); } }; });
      var keys = [];
      if (tab === 'active') {
        keys.push(UI.fkey(ctx, { label: 'Ack selected', title: 'Acknowledge the selected alarm (level 1)',
          action: function () { var a = A.get(viewState.sel); if (!a || a.acked) { UI.toast('Select an unacknowledged alarm in the list', true); return; } A.acknowledge(a.id); },
          state: function () { return { text: 'level 1' }; } }));
        keys.push(UI.fkey(ctx, { label: 'Ack filtered', title: 'Acknowledge all alarms shown with the current filter',
          action: function () {
            var ids = filteredActive(ctx, prm).filter(function (a) { return !a.acked; }).map(function (a) { return a.id; });
            if (!ids.length) { UI.toast('No unacknowledged alarms in the filtered list'); return; }
            UI.confirm('Acknowledge filtered', 'Acknowledge ' + ids.length + ' alarm' + (ids.length > 1 ? 's' : '') + ' shown with the current filter?', function () { var n = A.acknowledgeIds(ids); if (n) UI.toast(n + ' alarms acknowledged'); }, 'Acknowledge');
          }, state: function () { return { text: 'filter' }; } }));
        keys.push(UI.fkey(ctx, { label: 'Ack all', title: 'Acknowledge all alarms of this line',
          action: function () { var n = A.acknowledgeAll(root(ctx)); if (n) UI.toast(n + ' alarms acknowledged'); },
          state: function () { return { text: lid(ctx) }; } }));
        keys.push(UI.fkey(ctx, { label: 'Shelve selected', title: 'Shelve the selected alarm (level 2)',
          action: function () { var a = A.get(viewState.sel); if (!a) { UI.toast('Select an alarm in the list', true); return; } shelveDialog(a); },
          state: function () { return { text: 'level ' + A.SHELVE_LEVEL }; } }));
      }
      keys.push(UI.fkey(ctx, { label: 'Silence horn', action: function () { A.silenceHorn(root(ctx)); },
        state: function () { return { text: A.hornActive(root(ctx)) ? 'sounding' : 'silent', cls: A.hornActive(root(ctx)) ? 'warn' : '' }; }, watch: [root(ctx) + '/Status/Horn'] }));
      return { tabs: tabs, keys: keys };
    }
  });
})(window);
