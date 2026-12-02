/* =============================================================================
 * dosing.js  -  Gravimetric dosing / blending screen
 *
 * Perspective: view "Screens/Dosing"  params: lineId
 *   Summary bar      Labels bound to line totals
 *   Extruder cards   Flex Repeater of Templates/DosingCard (one per installed extruder,
 *                    by layer); inside, a repeater of Templates/DosingComponentRow
 *                    (one per installed component, up to 7)
 *   Side column      Material consumption (aggregated by material name with a
 *                    script transform), hopper watch list
 * Published W&H facts used: continuous gravimetric metering and throughput control,
 * up to 7 components per extruder, vacuum feeders (RESEARCH.md S12).
 * Hopper filling states come from the vacuum conveying tags (Extruder X/Conveying/CompN).
 * ========================================================================== */
(function (g) {
  'use strict';
  var HMI = g.HMI, T = HMI.Tags, UI = HMI.UI, TPL = HMI.Templates, el = UI.el, S = UI.svg;

  var SHADES = ['#8fa9c4', '#c9d3dd', '#6f8aa5', '#b7a27a', '#9fb88f', '#a58fb8', '#7a7a7a'];

  function cv(C) { return C.replace('/Dosing/', '/Conveying/'); }      // matching vacuum conveying component
  /** Hopper state from the conveying tags. Sensor signals: S2 on = hopper empty, S1 on = hopper full,
   *  both off between the two levels and during a fill; the request stays latched through the fill. */
  function fillTxt(C) {
    var K = cv(C), f = T.value(K + '/Failed') || T.value(K + '/FlapFault'), st = T.value(K + '/State');
    var empty = !!T.value(K + '/S2_Empty'), full = !!T.value(K + '/S1_Full'), req = !!T.value(K + '/Request');
    var text = f ? 'conveying fault' : st === 2 ? 'conveying' : st === 5 ? 'conveying off' + (empty ? ' · empty (S2)' : '')
      : req ? 'requested' + (empty ? ' · empty (S2)' : '') : empty ? 'empty (S2)' : full ? 'full (S1)' : '';
    return { fault: f, filling: st === 2, empty: empty, req: req, watch: req || empty || st === 2 || f, text: text };
  }
  function cvPaths(C) { var K = cv(C); return [K + '/State', K + '/Failed', K + '/FlapFault', K + '/S1_Full', K + '/S2_Empty', K + '/Request']; }

  function comps(E) {
    var n = T.value(E + '/Config/ComponentCount'), out = [];
    for (var c = 1; c <= n; c++) out.push(E + '/Dosing/Comp' + c);
    return out;
  }

  function summary(ctx, ids) {
    var p = ctx.p;
    var tot = el('span', { cls: 'num' }), nComp = el('span', { cls: 'num' }), refill = el('span', { cls: 'num' }), faults = el('span', { cls: 'num' });
    var paths = [];
    ids.forEach(function (id) { comps(p('Extruder' + id)).forEach(function (C) { paths.push.apply(paths, cvPaths(C)); paths.push(C + '/Level_Pct'); }); paths.push(p('Extruder' + id + '/Dosing/Total_PV')); });
    ctx.watch(paths, function () {
      var t = 0, n = 0, r = 0, f = 0;
      ids.forEach(function (id) {
        var E = p('Extruder' + id);
        t += T.value(E + '/Dosing/Total_PV', 0);
        comps(E).forEach(function (C) { n++; var x = fillTxt(C); if (x.filling) r++; if (x.fault) f++; });
      });
      tot.textContent = t.toFixed(1) + ' kg/h'; nComp.textContent = n; refill.textContent = r;
      faults.textContent = f; faults.style.color = f ? 'var(--c-alm-high)' : '';
    });
    var item = function (k, v) { return el('div', { cls: 'sum-item' }, [el('span', { cls: 'k', text: k }), el('span', { cls: 'v' }, v)]); };
    return el('div', { cls: 'card sumbar' }, [
      item('Line output', UI.val(ctx, p('Status/Output_PV'))),
      item('Output setpoint', UI.sp(ctx, p('Status/Output_SP'))),
      item('Dosed total', tot),
      item('Extruders', el('span', { text: String(ids.length) })),
      item('Components', nComp),
      item('Conveying now', refill),
      item('Conveying faults', faults),
      el('div', { cls: 'sum-note dim', text: 'Changing the output setpoint scales every extruder throughput; layer ratios stay the same. Ratio setpoints need Shift lead.' })
    ]);
  }

  /* ------------------------------------------------------- dosing card -- */
  function card(ctx, id) {
    var E = ctx.p('Extruder' + id);
    var grav = function () { return T.value(E + '/Drive/Mode') === 1; };
    var c = el('div', { cls: 'card dcard' });
    c.appendChild(el('div', { cls: 'card-h' }, [
      el('span', { cls: 'clickable', style: { fontSize: '20px' }, text: id, onclick: function () { HMI.Faceplates.extruder(E); } }),
      el('span', { cls: 'sub', text: 'L' + T.value(E + '/Config/Layer') + ' · ' + TPL.extTag(E) }),
      el('span', { cls: 'right dthr' }, [UI.modeChip(ctx, E + '/Drive/Mode', { 0: 'man', 1: 'auto' }), ' ',
        el('span', { cls: 'big' }, UI.val(ctx, E + '/Throughput_PV')), ' SP ',
        UI.sp(ctx, E + '/Throughput_SP', { readOnly: function () { return !grav(); }, readOnlyPaths: [E + '/Drive/Mode'], readOnlyMsg: 'Throughput setpoint applies in Gravimetric mode.' })])
    ]));
    var b = el('div', { cls: 'card-b' });
    c.appendChild(b);
    var tbl = el('div', { cls: 'dtbl' });
    ['', 'Component  ·  hopper level', 'Ratio SP', 'Actual  ·  flow'].forEach(function (h, i) { tbl.appendChild(el('div', { cls: 'dh' + (i > 1 ? ' r' : ''), text: h })); });
    var cs = comps(E);
    cs.forEach(function (C, i) {
      var lvlTxt = el('span', { cls: 'num' }), st = el('span', { cls: 'dst', title: 'Open the vacuum conveyor', onclick: function () { HMI.App.navigate('conveyor', { station: id }); } });
      ctx.watch([C + '/Level_Pct'].concat(cvPaths(C)), function () {
        lvlTxt.textContent = T.value(C + '/Level_Pct') + ' %';
        var x = fillTxt(C);
        st.textContent = x.text;
        st.className = 'dst clickable' + (x.fault ? ' fault' : x.filling ? ' refill' : x.empty || x.req ? ' req' : '');
      });
      tbl.appendChild(el('div', { cls: 'dhop' }, TPL.hopper(ctx, C, 24, 32)));
      tbl.appendChild(el('div', { cls: 'dmat' }, [
        el('div', { cls: 'dname' }, [el('i', { cls: 'sw', style: { background: SHADES[i % SHADES.length] } }), UI.val(ctx, C + '/Material', { unit: false })]),
        el('div', { cls: 'dlvl' }, [UI.bar(ctx, C + '/Level_Pct', 100, 'ok'), el('div', { cls: 'dlvl-t' }, [lvlTxt, st])])
      ]));
      tbl.appendChild(el('div', { cls: 'r' }, UI.sp(ctx, C + '/Ratio_SP')));
      tbl.appendChild(el('div', { cls: 'r dact' }, [el('div', null, UI.val(ctx, C + '/Ratio_PV')), el('div', { cls: 'dim' }, UI.val(ctx, C + '/Flow_PV'))]));
    });
    b.appendChild(tbl);

    // composition bar from ratio setpoints + sum check
    var comp = el('div', { cls: 'dcomp' }), sum = el('div', { cls: 'dsum' });
    ctx.watch(cs.map(function (C) { return C + '/Ratio_SP'; }), function () {
      UI.clear(comp);
      var s = 0;
      cs.forEach(function (C, i) {
        var r = T.value(C + '/Ratio_SP', 0); s += r;
        comp.appendChild(el('i', { style: { width: Math.max(0, r) + '%', background: SHADES[i % SHADES.length] }, title: T.value(C + '/Material') + ' ' + r + ' %' }));
      });
      var ok = Math.abs(s - 100) < 0.05;
      sum.textContent = 'Σ ratios ' + s.toFixed(1) + ' %' + (ok ? '' : '  (must be 100 %)');
      sum.className = 'dsum' + (ok ? '' : ' bad');
      c.classList.toggle('ratio-bad', !ok);
    });
    b.appendChild(el('div', { cls: 'dfoot' }, [comp, sum]));
    return c;
  }

  TPL.dosingCard = card;   // also used by Popups/Dosing

  /* -------------------------------------------------------- side cards -- */
  function consumption(ctx, ids) {
    var cardEl = el('div', { cls: 'card' });
    cardEl.appendChild(el('div', { cls: 'card-h' }, ['Material consumption', el('span', { cls: 'right', text: 'current rate' })]));
    var body = el('div', { cls: 'card-b' });
    cardEl.appendChild(body);
    ctx.every(1500, function () {
      var agg = {}, total = 0;
      ids.forEach(function (id) {
        comps(ctx.p('Extruder' + id)).forEach(function (C) {
          var m = T.value(C + '/Material'), f = T.value(C + '/Flow_PV', 0);
          agg[m] = (agg[m] || 0) + f; total += f;
        });
      });
      var rows = Object.keys(agg).map(function (k) { return [k, agg[k]]; }).sort(function (a, b) { return b[1] - a[1]; });
      UI.clear(body);
      var t = el('table', { cls: 'tbl' });
      t.appendChild(el('tr', null, [el('th', { text: 'Material' }), el('th', { cls: 'r', text: 'kg/h' }), el('th', { cls: 'r', text: 'Share' })]));
      rows.forEach(function (r) {
        t.appendChild(el('tr', null, [el('td', { text: r[0] }), el('td', { cls: 'r num', text: r[1].toFixed(1) }), el('td', { cls: 'r num', text: total ? (r[1] / total * 100).toFixed(1) + ' %' : '-' })]));
      });
      t.appendChild(el('tr', null, [el('td', { text: 'Total', style: { fontWeight: '600' } }), el('td', { cls: 'r num', text: total.toFixed(1) }), el('td', { cls: 'r', text: '' })]));
      body.appendChild(t);
    });
    return cardEl;
  }

  function hopperWatch(ctx, ids) {
    var cardEl = el('div', { cls: 'card' });
    cardEl.appendChild(el('div', { cls: 'card-h' }, ['Hopper watch', el('span', { cls: 'right', text: 'empty signal (S2), request, conveying or fault' })]));
    var body = el('div', { cls: 'card-b' });
    cardEl.appendChild(body);
    ctx.every(1000, function () {
      UI.clear(body);
      var n = 0;
      ids.forEach(function (id) {
        var E = ctx.p('Extruder' + id);
        comps(E).forEach(function (C, i) {
          var l = T.value(C + '/Level_Pct'), x = fillTxt(C), f = x.fault;
          if (!x.watch) return;
          n++;
          body.appendChild(el('div', { cls: 'hw clickable' + (f ? ' fault' : x.empty ? ' low' : ''), onclick: function () { HMI.App.navigate('conveyor', { station: id }); } }, [
            el('b', { text: id + ' · ' + (i + 1) }), el('span', { cls: 'hm', text: T.value(C + '/Material') }),
            el('span', { cls: 'num', text: l + ' %' }), el('span', { cls: 'dim', text: x.text || 'low' })
          ]));
        });
      });
      if (!n) body.appendChild(el('div', { cls: 'dim', text: 'No empty signal, no request, no conveying in progress.' }));
    });
    return cardEl;
  }

  /* -------------------------------------------------------------- screen -- */
  HMI.Screens.register({
    id: 'dosing',
    title: 'Gravimetric dosing',
    nav: { label: 'Dosing', icon: 'dosing' },
    view: 'Screens/Dosing',
    render: function (view, ctx, params) {
      var ids = TPL.extruders(ctx.root);
      var wrap = el('div', { cls: 'scr' });
      wrap.appendChild(summary(ctx, ids));
      var main = el('div', { cls: 'dos' });
      var grid = el('div', { cls: 'dgrid' });
      // up to 3 extruders: one column each; more: as many 340 px columns as fit (Flex Repeater wrap)
      grid.style.gridTemplateColumns = ids.length <= 3 ? 'repeat(' + ids.length + ', minmax(0, 1fr))' : 'repeat(auto-fill, minmax(340px, 1fr))';
      ids.forEach(function (id) {
        var cEl = card(ctx, id);
        if (params.focus === id) { cEl.classList.add('focus'); setTimeout(function () { cEl.scrollIntoView({ block: 'nearest' }); }, 0); }
        grid.appendChild(cEl);
      });
      main.appendChild(grid);
      main.appendChild(el('div', { cls: 'dside' }, [consumption(ctx, ids), hopperWatch(ctx, ids)]));
      wrap.appendChild(main);
      view.appendChild(wrap);
    },
    footer: function (ctx) {
      var ids = TPL.extruders(ctx.root);
      var keys = TPL.lineKeys(ctx);
      keys.unshift(UI.fkey(ctx, { label: 'All gravimetric', title: 'Set every extruder of this line to gravimetric throughput control',
        action: function () {
          for (var i = 0; i < ids.length; i++) { if (!UI.writeTag(ctx.p('Extruder' + ids[i] + '/Drive/Mode'), 1)) return; }
          UI.toast('All extruders in gravimetric mode');
        }, state: function () { return { text: 'throughput control' }; } }));
      return { tabs: [{ label: 'Gravimetric dosing', active: true }], keys: keys };
    }
  });
})(window);
