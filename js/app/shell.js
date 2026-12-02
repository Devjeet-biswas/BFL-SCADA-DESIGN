/* =============================================================================
 * shell.js  -  App shell: header, order bar, alarm banner, view, footer, router
 *
 * Perspective mapping: a page with docked views
 *   top dock    -> Docks/Header, Docks/OrderBar, Docks/AlarmBanner
 *   bottom dock -> Docks/FunctionBar (content provided by the active view)
 *   center      -> the active screen view, routed by URL (#/Line02/overview)
 *   line selector -> session.custom.lineId; every view gets param lineId
 * ========================================================================== */
(function (g) {
  'use strict';
  var HMI = g.HMI, T = HMI.Tags, UI = HMI.UI, A = HMI.Alarms;
  var el = UI.el;

  var screens = [];            // registration order = navigation order
  var byId = Object.create(null);
  var current = null;          // {screen, ctx, footerCtx}
  var SITE = 'BFL';            // site folder; one UDT instance per line below it
  var ROOT = null;             // e.g. 'BFL/Line02' (= SITE + '/' + lineId)
  var LINE = null;             // e.g. 'Line02'
  var shellCtx = null;
  var LINE_KEY = 'bfl.hmi.line';
  var viewState = {};          // screen id -> params (Perspective: session.custom)

  var Screens = HMI.Screens = {
    register: function (s) { screens.push(s); byId[s.id] = s; },
    get: function (id) { return byId[id]; },
    all: function () { return screens.slice(); }
  };

  var STATE_LAMP = { 0: 'off', 1: 'heat', 2: 'ready', 3: 'ok', 4: 'ok', 5: 'heat', 6: 'fault' };

  /* ------------------------------------------------------------ header -- */
  function buildHeader(hdr, ctx) {
    var brand = el('div', { cls: 'hcell brand', title: 'Select line', onclick: function (e) { e.stopPropagation(); lineMenu(brand); } }, [
      el('div', { cls: 'brand-mark' }, UI.icon('brand')),
      el('div', null, [
        el('div', { cls: 'brand-name' }, [UI.val(ctx, ROOT + '/Config/LineId', { unit: false }), el('span', { cls: 'chev', text: '▾' })]),
        el('div', { cls: 'brand-sub' }, UI.val(ctx, ROOT + '/Config/MachineNo', { unit: false }))
      ])
    ]);
    hdr.appendChild(brand);

    var nav = el('div', { cls: 'nav' });
    screens.forEach(function (s) {
      if (!s.nav) return;
      var b = el('button', { cls: 'navbtn', 'data-id': s.id, title: s.title, onclick: function () { App.navigate(s.id); } },
        [UI.icon(s.nav.icon), el('span', { text: s.nav.label })]);
      nav.appendChild(b);
    });
    hdr.appendChild(nav);

    hdr.appendChild(el('button', { cls: 'hcell hbtn', title: 'Help', onclick: HMI.Popups.help }, el('div', { cls: 'help-ico', text: '?' })));

    var spd = el('div', { cls: 'hcell hspeed', title: 'Line speed (haul-off)' }, [
      el('div', { cls: 'v num' }, UI.val(ctx, ROOT + '/HaulOff/Speed_PV', { unit: false })),
      el('div', { cls: 'u', text: 'm/min' })
    ]);
    hdr.appendChild(spd);

    // mini thickness profile (PROCONTROL shows a profile trace in the header)
    var sv = UI.svg('svg', { viewBox: '0 0 134 34', preserveAspectRatio: 'none' });
    UI.svg('line', { x1: 0, x2: 134, y1: 17, y2: 17, stroke: '#666', 'stroke-dasharray': '2 2' }, sv);
    var pl = UI.svg('polyline', { fill: 'none', stroke: '#f2f2f2', 'stroke-width': 1.3 }, sv);
    ctx.on(ROOT + '/Gauge/Profile_um', function (t) {
      var a = t.value || [], n = a.length, sum = 0;
      a.forEach(function (x) { sum += x; });
      var mean = n ? sum / n : 0, pts = [];
      a.forEach(function (x, i) {
        var dev = mean ? (x - mean) / mean * 100 : 0;
        pts.push((i / Math.max(1, n - 1) * 134).toFixed(1) + ',' + (17 - Math.max(-16, Math.min(16, dev * 2.2))).toFixed(1));
      });
      pl.setAttribute('points', pts.join(' '));
    });
    hdr.appendChild(el('div', { cls: 'hcell hspark', title: 'Thickness profile (deviation)', onclick: function () { App.navigate('profile'); } }, sv));

    var lamp = el('div', { cls: 'lamp off' });
    var stTxt = el('div', { cls: 't' });
    ctx.on(ROOT + '/Status/State', function (t) { lamp.className = 'lamp ' + (STATE_LAMP[t.value] || 'off'); stTxt.textContent = T.format(t.path); });
    hdr.appendChild(el('div', { cls: 'hcell hstate', title: 'Line state' }, [lamp, stTxt]));

    var almIco = UI.icon('bell'), almCnt = el('span', { cls: 'cnt num', text: '0' });
    var alm = el('div', { cls: 'hcell halarm', title: 'Active alarms', onclick: HMI.Popups.alarms }, [almIco, almCnt]);
    var updAlm = function () {
      var c = A.counts(ROOT);
      almCnt.textContent = c.active;
      alm.classList.toggle('has', c.active > 0);
      alm.classList.toggle('unack', c.unacked > 0);
    };
    ctx.add(A.onChange(updAlm)); updAlm();
    hdr.appendChild(alm);

    var un = el('div', { cls: 'n' }), ul = el('div', { cls: 'l' });
    var updUser = function () { var u = HMI.Security.user(); un.textContent = u.display; ul.textContent = 'Level ' + u.level; };
    ctx.add(HMI.Security.onChange(updUser)); updUser();
    hdr.appendChild(el('div', { cls: 'hcell huser', title: 'Log in / change user', onclick: HMI.Popups.login }, [un, ul]));

    var cd = el('div', { cls: 'd' }), ct = el('div', { cls: 't num' });
    ctx.every(1000, function () { var s = UI.time(Date.now(), true).split(' '); cd.textContent = s[0]; ct.textContent = s[1]; });
    hdr.appendChild(el('div', { cls: 'hcell hclock' }, [cd, ct]));
  }

  /* --------------------------------------------------------- order bar -- */
  /** Current roll's batch number; click opens Trends with that roll loaded (Perspective: link on Winder/Batch_No). */
  function batchLink(ctx, cls) {
    var a = el('span', { cls: cls || 'obar-link', title: 'Open Trends with the current roll' });
    ctx.on(ROOT + '/Winder/Batch_No', function (t) { a.textContent = t.value || '-'; });
    a.addEventListener('click', function () {
      var r = HMI.Rolls && HMI.Rolls.current(LINE);
      if (!r) { UI.toast('No roll is being wound on ' + LINE, true); return; }
      App.navigate('trends', { roll: r.id, margin: 5 });
    });
    return a;
  }
  HMI.UI.batchLink = batchLink;
  function buildOrderBar(bar, ctx) {
    var dot = el('span', { cls: 'dot' });
    ctx.on(ROOT + '/Status/State', function (t) { dot.className = 'dot' + (t.value === 4 ? '' : ' off'); });
    bar.appendChild(el('span', null, [dot, 'Order: ', el('b', null, UI.val(ctx, ROOT + '/Order/OrderNo', { unit: false })),
      '  ·  Product: ', el('b', null, UI.val(ctx, ROOT + '/Order/Product', { unit: false })),
      '  ·  Recipe: ', el('span', { cls: 'obar-link', title: 'Open the recipe (Recipes screen)', onclick: function () {
        var rec = HMI.Recipes && HMI.Recipes.byName(T.value(ROOT + '/Order/Recipe'), LINE);
        App.navigate('recipes', { tab: 'view', sel: rec ? rec.id : null });
      } }, UI.val(ctx, ROOT + '/Order/Recipe', { unit: false })),
      '  ·  Batch: ', batchLink(ctx)]));
    var prog = el('span', { cls: 'dim' });
    ctx.watch([ROOT + '/Order/Produced_m', ROOT + '/Order/Target_m', ROOT + '/Order/Rolls'], function () {
      var p = T.value(ROOT + '/Order/Produced_m', 0), tg = T.value(ROOT + '/Order/Target_m', 0);
      prog.textContent = 'Produced ' + Math.round(p).toLocaleString('en-US') + ' / ' + Math.round(tg).toLocaleString('en-US') + ' m  (' +
        (tg ? Math.min(100, p / tg * 100).toFixed(0) : 0) + ' %)  ·  Rolls ' + T.value(ROOT + '/Order/Rolls', 0);
    });
    bar.appendChild(prog);
    bar.appendChild(el('span', { cls: 'grow' }));
    var cfg = el('span', { cls: 'dim' });
    ctx.watch([ROOT + '/Config/Revision'], function () {
      cfg.textContent = T.value(ROOT + '/Config/LineName') + '  ·  ' + T.value(ROOT + '/Config/ExtruderCount') + ' extruders  ·  Die Ø' +
        T.value(ROOT + '/Config/DieDiameter_mm') + ' mm';
    });
    bar.appendChild(cfg);
    bar.appendChild(el('span', { style: { color: '#9ad', fontSize: '11px', border: '1px dashed #4a6a8a', padding: '1px 6px', borderRadius: '3px' }, text: 'SIMULATED DATA' }));
  }

  /* ------------------------------------------------------ alarm banner -- */
  function buildBanner(b, ctx) {
    var prio = el('div', { cls: 'prio' }), txt = el('div', { cls: 'txt' }), ts = el('div', { cls: 'ts' }), more = el('div', { cls: 'more' });
    var ack = el('button', { cls: 'btn', text: 'Acknowledge', style: { height: '26px', padding: '0 10px', fontSize: '12px' },
      onclick: function (e) { e.stopPropagation(); var c = A.counts(ROOT); if (c.top) A.acknowledge(c.top.id); } });
    var horn = el('button', { cls: 'btn', text: 'Silence horn', style: { height: '26px', padding: '0 10px', fontSize: '12px' },
      onclick: function (e) { e.stopPropagation(); A.silenceHorn(ROOT); } });
    [prio, txt, ts, more, ack, horn].forEach(function (x) { b.appendChild(x); });
    b.addEventListener('click', HMI.Popups.alarms);
    var upd = function () {
      var c = A.counts(ROOT), top = c.top;
      b.className = top ? (top.acked ? '' : 'unack') : 'none';
      if (!top) {
        prio.className = 'prio'; prio.textContent = 'No alarms'; txt.textContent = ''; ts.textContent = ''; more.textContent = '';
        ack.classList.add('hidden'); horn.classList.add('hidden'); return;
      }
      prio.className = 'prio prio-' + top.priority; prio.textContent = top.priority;
      txt.textContent = top.display + ': ' + top.label + (top.active ? '' : '  (cleared)');
      ts.textContent = UI.time(top.activeTs);
      more.textContent = c.shown > 1 ? '+' + (c.shown - 1) + ' more' : '';
      ack.classList.toggle('hidden', top.acked);
      horn.classList.toggle('hidden', !A.hornActive(ROOT));
    };
    ctx.add(A.onChange(upd)); upd();
  }

  /* ------------------------------------------------------------ footer -- */
  function buildFooter(screen, params) {
    var f = document.getElementById('footer');
    UI.clear(f);
    if (current && current.footerCtx) current.footerCtx.dispose();
    var fctx = UI.context(ROOT);
    var tabs = el('div', { cls: 'tabs' }), keys = el('div', { cls: 'keys' });
    f.appendChild(tabs); f.appendChild(keys);
    var def = screen.footer ? screen.footer(fctx, params || {}) : { tabs: [{ label: screen.title, active: true }], keys: [] };
    (def.tabs || []).forEach(function (t) {
      tabs.appendChild(el('button', { cls: 'tab' + (t.active ? ' active' : ''), text: t.label, onclick: t.onclick || null }));
    });
    (def.keys || []).forEach(function (k) { keys.appendChild(k); });
    return fctx;
  }

  /** Function key bound to a tag (toggle or command). */
  HMI.UI.fkey = function (ctx, o) {
    var lbl = el('span', { text: o.label }), st = el('small');
    var b = el('button', { cls: 'fkey', title: o.title || o.label }, [lbl, st]);
    b.addEventListener('click', function () {
      if (o.enabled && !o.enabled()) return;
      var go = function () { o.action ? o.action() : UI.writeTag(o.path, o.value != null ? o.value : !T.value(o.path)); };
      if (o.confirm) UI.confirm(o.label, o.confirm, go); else go();
    });
    var paths = (o.watch || []).concat(o.path ? [o.path] : []);
    ctx.watch(paths, function () {
      var s = o.state ? o.state() : {};
      st.textContent = s.text || '';
      b.className = 'fkey' + (s.cls ? ' ' + s.cls : '');
      b.disabled = o.enabled ? !o.enabled() : false;
    });
    return b;
  };

  /* ----------------------------------------------------- line selector -- */
  /** Dropdown of all lines found in the tag tree (browse of the site folder). */
  function lineMenu(anchor) {
    var old = document.getElementById('linemenu');
    if (old) { old.parentNode.removeChild(old); return; }
    var r = anchor.getBoundingClientRect();
    var menu = el('div', { id: 'linemenu', style: { left: r.left + 'px', top: r.bottom + 'px' } });
    var mctx = UI.context(ROOT);
    var close = function () { mctx.dispose(); if (menu.parentNode) menu.parentNode.removeChild(menu); document.removeEventListener('mousedown', outside, true); };
    var outside = function (e) { if (!menu.contains(e.target) && !anchor.contains(e.target)) close(); };
    App.lines().forEach(function (id) {
      var R = SITE + '/' + id;
      var lamp = el('span', { cls: 'lamp sm' }), st = el('span', { cls: 'st' }), alm = el('span', { cls: 'alm' });
      mctx.on(R + '/Status/State', function (t) { lamp.className = 'lamp sm ' + (STATE_LAMP[t.value] || 'off'); st.textContent = T.format(t.path); });
      var updA = function () { var c = A.counts(R); alm.textContent = c.active ? c.active + ' alarm' + (c.active > 1 ? 's' : '') : ''; alm.classList.toggle('unack', c.unacked > 0); };
      mctx.add(A.onChange(updA)); updA();
      var item = el('div', { cls: 'lm-item' + (id === LINE ? ' sel' : ''), onclick: function () { close(); App.setLine(id); } }, [
        lamp,
        el('div', { cls: 'lm-main' }, [
          el('div', { cls: 'lm-name' }, [UI.val(mctx, R + '/Config/LineId', { unit: false }), el('span', { cls: 'dim' }, [' · ', UI.val(mctx, R + '/Config/ExtruderCount', { unit: false }), ' extruders'])]),
          el('div', { cls: 'lm-sub' }, UI.val(mctx, R + '/Order/Product', { unit: false }))
        ]),
        el('div', { cls: 'lm-right' }, [st, alm])
      ]);
      menu.appendChild(item);
    });
    document.body.appendChild(menu);
    document.addEventListener('mousedown', outside, true);
  }

  function buildShell() {
    if (shellCtx) shellCtx.dispose();
    ['hdr', 'orderbar', 'banner'].forEach(function (id) { UI.clear(document.getElementById(id)); });
    var b = document.getElementById('banner'); b.className = 'none';
    var nb = b.cloneNode(false); b.parentNode.replaceChild(nb, b);   // drop old listeners
    shellCtx = UI.context(ROOT);
    buildHeader(document.getElementById('hdr'), shellCtx);
    buildOrderBar(document.getElementById('orderbar'), shellCtx);
    buildBanner(nb, shellCtx);
  }

  function parseHash() {
    var m = /^#\/(Line\d+)\/([\w-]+)/.exec(location.hash || '');
    return m ? { line: m[1], screen: m[2] } : { line: null, screen: (location.hash || '').replace('#/', '') };
  }

  /* ------------------------------------------------------------ router -- */
  var App = HMI.App = {
    site: SITE,
    /** Tag root of the selected line, e.g. 'BFL/Line02'. */
    root: function () { return ROOT; },
    lineId: function () { return LINE; },
    /** Lines present in the tag tree (system.tag.browse of the site folder). */
    lines: function () {
      return T.browse(SITE).filter(function (c) { return c.isFolder && /^Line\d+$/.test(c.name); })
        .map(function (c) { return c.name; }).sort();
    },
    setLine: function (id, screenId, params) {
      var lines = App.lines();
      if (lines.indexOf(id) < 0) id = lines[0];
      LINE = id; ROOT = SITE + '/' + id;
      try { g.localStorage.setItem(LINE_KEY, id); } catch (e) { /* ignore */ }
      UI.closeAllPopups();
      buildShell();
      App.navigate(screenId || (current ? current.screen.id : 'overview'), params);
      if (App.onLineChange) App.onLineChange(id);
    },
    savedLine: function () { try { return g.localStorage.getItem(LINE_KEY); } catch (e) { return null; } },
    navigate: function (id, params) {
      var s = byId[id] || byId.overview;
      // view state (selected sub-tab) is remembered per screen for the session
      if (params) viewState[s.id] = params; else params = viewState[s.id];
      var h = '#/' + LINE + '/' + s.id;
      if (location.hash !== h) history.replaceState(null, '', h);
      App.show(s, params);
    },
    show: function (s, params) {
      var view = document.getElementById('view');
      if (current && current.ctx) current.ctx.dispose();
      UI.clear(view);
      var ctx = UI.context(ROOT);
      ctx.lineId = LINE;
      s.render(view, ctx, params || {});
      var fctx = buildFooter(s, params);
      current = { screen: s, ctx: ctx, footerCtx: fctx, params: params };
      Array.prototype.forEach.call(document.querySelectorAll('.navbtn'), function (b) {
        b.classList.toggle('active', b.getAttribute('data-id') === s.id);
      });
    },
    /** Re-render the active view, e.g. after the line configuration changed. */
    refresh: function () { if (current) App.show(current.screen, current.params); },
    current: function () { return current && current.screen.id; },

    /** Start the UI on the line from the URL, else the remembered line, else the first line. */
    start: function () {
      var h = parseHash();
      App.setLine(h.line || App.savedLine() || App.lines()[0], h.screen || 'overview');
      g.addEventListener('hashchange', function () {
        var p = parseHash();
        if (p.line && p.line !== LINE) App.setLine(p.line, p.screen);
        else if (!current || p.screen !== current.screen.id) App.navigate(p.screen);
      });
      document.addEventListener('keydown', function (e) { if (e.key === 'Escape') UI.closeTopPopup(); });
    }
  };
})(window);
