/* =============================================================================
 * extruders.js  -  Extruders screen
 *
 * Perspective: view "Screens/Extruders"  params: lineId, tab ('drives'|'temps'|'melt')
 *   Drives       Flex Repeater of Templates/DriveRow (PROCONTROL start-up page style)
 *   Temperatures matrix: rows = installed extruders (by layer), columns = barrel zones;
 *                each cell = Templates/ZoneCell, click opens Popups/HeaterZone
 *   Melt & load  Flex Repeater of Templates/ExtruderMeltCard
 * Only installed extruders and zones are shown (read from the line configuration).
 * ========================================================================== */
(function (g) {
  'use strict';
  var HMI = g.HMI, T = HMI.Tags, UI = HMI.UI, TPL = HMI.Templates, el = UI.el;

  var TABS = [{ id: 'drives', label: 'Drives' }, { id: 'temps', label: 'Temperatures' }, { id: 'melt', label: 'Melt & load' }];

  function summary(ctx, ids) {
    var p = ctx.p;
    var run = el('span', { cls: 'num' }), pow = el('span', { cls: 'num' });
    var paths = [];
    ids.forEach(function (id) { paths.push(p('Extruder' + id + '/Drive/Running'), p('Extruder' + id + '/Drive/Power_kW')); });
    ctx.watch(paths, function () {
      var n = 0, kw = 0;
      ids.forEach(function (id) { if (T.value(p('Extruder' + id + '/Drive/Running'))) n++; kw += T.value(p('Extruder' + id + '/Drive/Power_kW'), 0); });
      run.textContent = n + ' / ' + ids.length; pow.textContent = Math.round(kw) + ' kW';
    });
    var item = function (k, v) { return el('div', { cls: 'sum-item' }, [el('span', { cls: 'k', text: k }), el('span', { cls: 'v' }, v)]); };
    return el('div', { cls: 'card sumbar' }, [
      item('Line state', UI.val(ctx, p('Status/State'))),
      item('Line output', UI.val(ctx, p('Status/Output_PV'))),
      item('Output setpoint', UI.sp(ctx, p('Status/Output_SP'))),
      item('Extruders running', run),
      item('Drive power', pow),
      item('Heating', UI.val(ctx, p('Status/Heating_Cmd'))),
      el('div', { cls: 'sum-note dim', text: 'Tap an extruder name for its faceplate. Step buttons change rpm in Manual and kg/h in Gravimetric mode.' })
    ]);
  }

  /* ------------------------------------------------------------- drives -- */
  function drives(view, ctx, ids) {
    var list = el('div', { cls: 'drv-list' + (ids.length > 8 ? ' compact' : '') });
    list.appendChild(el('div', { cls: 'drv-head' }, ['Extruder', 'Drive', 'Mode', 'Screw speed (actual ▮ black, setpoint ▮ red)', '', 'Steps', '', 'Throughput', 'Melt P / T', 'Load']
      .map(function (h) { return el('span', { text: h }); })));
    ids.forEach(function (id) { list.appendChild(TPL.driveRow(ctx, ctx.p('Extruder' + id), { wide: true })); });
    view.appendChild(list);
  }

  /* -------------------------------------------------------------- temps -- */
  function temps(view, ctx, ids) {
    var p = ctx.p;
    var maxZ = 0;
    ids.forEach(function (id) { maxZ = Math.max(maxZ, T.value(p('Extruder' + id + '/Config/ZoneCount'))); });
    var grid = el('div', { cls: 'zgrid card' });
    grid.style.gridTemplateColumns = '170px 90px repeat(' + maxZ + ', minmax(84px, 1fr)) 110px 100px';
    var head = ['Extruder', 'Feed'];
    for (var z = 1; z <= maxZ; z++) head.push('Zone ' + z + (z === 1 ? ' (feed)' : z === maxZ ? ' (head)' : ''));
    head.push('Melt temp.', 'Melt press.');
    head.forEach(function (h) { grid.appendChild(el('div', { cls: 'zh', text: h })); });
    ids.forEach(function (id) {
      var E = p('Extruder' + id), nz = T.value(E + '/Config/ZoneCount');
      grid.appendChild(el('div', { cls: 'zname', onclick: function () { HMI.Faceplates.extruder(E); } }, [
        el('b', { text: id }), el('span', { cls: 'dim', text: '  L' + T.value(E + '/Config/Layer') + ' · ' + TPL.extTag(E) }),
        el('div', { cls: 'dim', style: { fontSize: '11px' }, text: T.value(E + '/Dosing/Comp1/Material') })
      ]));
      grid.appendChild(el('div', { cls: 'zcell ro' }, [el('div', { cls: 'zpv num' }, UI.val(ctx, E + '/FeedTemp_PV', { unit: false })), el('div', { cls: 'zsp', text: 'grooved feed' })]));
      for (var k = 1; k <= maxZ; k++) {
        grid.appendChild(k <= nz ? TPL.zoneCell(ctx, E + '/Zone' + k, 'Extruder ' + id + ' · Zone ' + k) : el('div', { cls: 'zcell none', text: '–' }));
      }
      grid.appendChild(el('div', { cls: 'zcell ro' }, [el('div', { cls: 'zpv num' }, UI.val(ctx, E + '/Melt/Temp_PV', { unit: false })), el('div', { cls: 'zsp', text: '°C' })]));
      grid.appendChild(el('div', { cls: 'zcell ro' }, [el('div', { cls: 'zpv num' }, UI.val(ctx, E + '/Melt/Pressure_PV', { unit: false })), el('div', { cls: 'zsp', text: 'bar' })]));
    });
    view.appendChild(grid);
    view.appendChild(el('div', { cls: 'zlegend dim' }, [
      el('span', null, [el('i', { cls: 'sw' }), 'within ±5 °C']), el('span', null, [el('i', { cls: 'sw dev' }), '±5 to 12 °C']),
      el('span', null, [el('i', { cls: 'sw cold' }), 'heating up (more than 12 °C below)']), el('span', null, [el('i', { cls: 'sw hot' }), 'more than 15 °C above']),
      el('span', null, [el('i', { cls: 'sw fault' }), 'thermocouple fault']), el('span', { text: 'Large = actual, small = setpoint. Tap a zone to change setpoint or mode (Shift lead).' })
    ]));
  }

  /* --------------------------------------------------------------- melt -- */
  function meltCard(ctx, id) {
    var E = ctx.p('Extruder' + id);
    var pmax = E + '/Melt/Pressure_Max';
    var card = el('div', { cls: 'card mcard' });
    card.appendChild(el('div', { cls: 'card-h clickable', onclick: function () { HMI.Faceplates.extruder(E); } }, [
      el('span', { style: { fontSize: '18px' }, text: id }), el('span', { cls: 'sub', text: 'L' + T.value(E + '/Config/Layer') + ' · ' + TPL.extTag(E) + ' · ' + T.value(E + '/Config/Material') }),
      el('span', { cls: 'right' }, UI.modeChip(ctx, E + '/Drive/Mode', { 0: 'man', 1: 'auto' }))
    ]));
    var b = el('div', { cls: 'card-b' });
    card.appendChild(b);
    var big = function (k, path, extra) {
      return el('div', { cls: 'mrow' }, [el('div', { cls: 'k', text: k }), el('div', { cls: 'v' }, UI.val(ctx, path)), extra || null]);
    };
    // pressure with scale to trip limit and high-alarm mark
    var pb = UI.bar(ctx, E + '/Melt/Pressure_PV', pmax, 'ok');
    var mark = el('b', { cls: 'mark' });
    pb.appendChild(mark);
    ctx.watch([E + '/Melt/Pressure_PV', pmax], function () {
      var v = T.value(E + '/Melt/Pressure_PV'), m = T.value(pmax);
      mark.style.left = ((m - 60) / m * 100) + '%';
      pb.className = 'bar ' + (v > m - 60 ? 'crit' : v > m - 120 ? 'warn' : 'ok');
    });
    b.appendChild(big('Melt pressure', E + '/Melt/Pressure_PV'));
    b.appendChild(pb);
    b.appendChild(el('div', { cls: 'mscale dim' }, [el('span', { text: '0' }), el('span', null, ['limit ', UI.val(ctx, pmax)])]));
    b.appendChild(big('Melt temperature', E + '/Melt/Temp_PV'));
    b.appendChild(big('Screen pack pressure rise', E + '/Melt/FilterDP_PV'));
    b.appendChild(UI.bar(ctx, E + '/Melt/FilterDP_PV', 140, 'warn'));
    b.appendChild(big('Motor load', E + '/Drive/Load_Pct'));
    b.appendChild(UI.bar(ctx, E + '/Drive/Load_Pct', 100, 'ok'));
    b.appendChild(big('Motor power', E + '/Drive/Power_kW'));
    b.appendChild(big('Throughput', E + '/Throughput_PV'));
    b.appendChild(el('div', { cls: 'k dim', style: { fontSize: '11px', marginTop: '8px' }, text: 'Melt pressure, last 10 min' }));
    var sl = UI.sparkline(ctx, E + '/Melt/Pressure_PV', 600, 260, 46, { minSpan: 10 });
    sl.setAttribute('class', 'mspark');
    b.appendChild(sl);
    return card;
  }
  function melt(view, ctx, ids) {
    var grid = el('div', { cls: 'mgrid' });
    grid.style.gridTemplateColumns = 'repeat(' + Math.min(ids.length, 6) + ', minmax(0, 1fr))';
    ids.forEach(function (id) { grid.appendChild(meltCard(ctx, id)); });
    view.appendChild(grid);
  }

  /* -------------------------------------------------------------- screen -- */
  HMI.Screens.register({
    id: 'extruders',
    title: 'Extruders',
    nav: { label: 'Extruders', icon: 'extruder' },
    view: 'Screens/Extruders',
    render: function (view, ctx, params) {
      var ids = TPL.extruders(ctx.root);
      var tab = params.tab || 'drives';
      var wrap = el('div', { cls: 'scr' });
      wrap.appendChild(summary(ctx, ids));
      var body = el('div', { cls: 'scr-body' });
      wrap.appendChild(body);
      ({ drives: drives, temps: temps, melt: melt })[tab](body, ctx, ids);
      view.appendChild(wrap);
    },
    footer: function (ctx, params) {
      var tab = params.tab || 'drives', p = ctx.p;
      var keys = TPL.lineKeys(ctx);
      var ids = TPL.extruders(ctx.root);
      if (tab === 'temps') {
        keys.unshift(UI.fkey(ctx, { label: 'All zones AUTO', title: 'Set every installed barrel zone of this line to Auto',
          confirm: 'Set all barrel heating zones of this line to Auto?',
          action: function () {
            for (var i = 0; i < ids.length; i++) {
              var E = p('Extruder' + ids[i]);
              for (var z = 1; z <= T.value(E + '/Config/ZoneCount'); z++) { if (!UI.writeTag(E + '/Zone' + z + '/Mode', 2)) return; }
            }
            UI.toast('All zones set to Auto');
          }, state: function () { return { text: 'level 2' }; } }));
      } else {
        keys.unshift(UI.fkey(ctx, { label: 'All gravimetric', title: 'Set every running extruder to gravimetric throughput control',
          action: function () {
            for (var i = 0; i < ids.length; i++) { if (!UI.writeTag(p('Extruder' + ids[i] + '/Drive/Mode'), 1)) return; }
            UI.toast('All extruders in gravimetric mode');
          }, state: function () { return { text: 'drive mode' }; } }));
      }
      return { tabs: TPL.tabs('extruders', TABS, tab), keys: keys };
    }
  });
})(window);
