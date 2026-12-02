/* =============================================================================
 * faceplates.js  -  Equipment faceplates (Perspective popup views with a path param)
 *
 * Popups/Extruder  param: path = 'BFL/ExtruderA'
 * The top row copies the PROCONTROL drive row seen on the VAREX II panel:
 * name, On/Off, speed bar with actual (black) and setpoint (red) marks,
 * value, and coarse/fine step buttons (-- - + ++).
 * ========================================================================== */
(function (g) {
  'use strict';
  var HMI = g.HMI, T = HMI.Tags, UI = HMI.UI, el = UI.el;
  var FP = HMI.Faceplates = {};

  FP.extruder = function (E) {
    var id = E.slice(-1);
    UI.popup({
      title: 'Extruder ' + id, cls: 'fp',
      body: function (b, ctx) {
        var cfg = function (m) { return T.value(E + '/Config/' + m); };
        b.appendChild(el('div', { cls: 'dim', style: { marginBottom: '10px', fontSize: '12px' },
          text: 'Layer ' + cfg('Layer') + '  ·  Screw Ø' + cfg('ScrewDia_mm') + ' mm, ' + cfg('LD') + ' D  ·  Motor ' + cfg('Motor_kW') +
            ' kW  ·  Max ' + cfg('MaxRpm') + ' rpm / ' + cfg('MaxOutput_kgh') + ' kg/h  ·  ' + cfg('Material') }));

        /* ---- PROCONTROL-style drive row (Templates/DriveRow) ---- */
        b.appendChild(HMI.Templates.driveRow(ctx, E));

        var grav = function () { return T.value(E + '/Drive/Mode') === 1; };
        b.appendChild(el('div', { cls: 'fp-row' }, [
          el('div', { cls: 'rname', text: 'Control' }),
          UI.seg(ctx, E + '/Drive/Mode', [{ v: 0, label: 'Manual rpm' }, { v: 1, label: 'Gravimetric' }]),
          el('div', { style: { flex: 1 } }),
          el('span', { cls: 'rname', text: 'Speed SP' }),
          UI.sp(ctx, E + '/Drive/Speed_SP', { readOnly: grav, readOnlyPaths: [E + '/Drive/Mode'], readOnlyMsg: 'Speed is set by gravimetric control. Switch to Manual rpm to enter it.' }),
          el('span', { cls: 'rname', text: 'Throughput SP' }),
          UI.sp(ctx, E + '/Throughput_SP', { readOnly: function () { return !grav(); }, readOnlyPaths: [E + '/Drive/Mode'], readOnlyMsg: 'Throughput setpoint applies in Gravimetric mode.' }),
          el('span', { cls: 'rval', style: { fontSize: '20px', minWidth: '120px' } }, UI.val(ctx, E + '/Throughput_PV'))
        ]));

        /* ---- columns ---- */
        var left = el('div'), right = el('div');
        b.appendChild(el('div', { cls: 'fp-cols' }, [left, right]));

        var kv = el('div', { cls: 'kv', style: { marginBottom: '10px' } });
        [['Melt pressure', E + '/Melt/Pressure_PV'], ['Melt temperature', E + '/Melt/Temp_PV'], ['Screen pack pressure rise', E + '/Melt/FilterDP_PV'],
         ['Motor load', E + '/Drive/Load_Pct'], ['Motor power', E + '/Drive/Power_kW'], ['Grooved feed temperature', E + '/FeedTemp_PV']].forEach(function (r) {
          kv.appendChild(el('span', { cls: 'k', text: r[0] })); kv.appendChild(el('span', { cls: 'v' }, UI.val(ctx, r[1])));
        });
        kv.appendChild(el('span', { cls: 'k', text: 'Pressure limit (PLC)' })); kv.appendChild(el('span', { cls: 'v' }, UI.val(ctx, E + '/Melt/Pressure_Max')));
        left.appendChild(el('div', { cls: 'card-h', style: { padding: '0 0 6px' }, text: 'Drive and melt' }));
        left.appendChild(kv);

        left.appendChild(el('div', { cls: 'card-h', style: { padding: '6px 0' }, text: 'Barrel zones' }));
        var zt = el('table', { cls: 'tbl' });
        zt.appendChild(el('tr', null, [el('th', { text: 'Zone' }), el('th', { cls: 'r', text: 'Actual' }), el('th', { cls: 'r', text: 'Setpoint' }), el('th', { cls: 'r', text: 'Out' }), el('th', { text: 'Mode' })]));
        for (var z = 1; z <= cfg('ZoneCount'); z++) {
          var Z = E + '/Zone' + z;
          zt.appendChild(el('tr', null, [
            el('td', { text: String(z) }),
            el('td', { cls: 'r' }, UI.val(ctx, Z + '/Temp_PV')),
            el('td', { cls: 'r' }, UI.sp(ctx, Z + '/Temp_SP')),
            el('td', { cls: 'r' }, UI.val(ctx, Z + '/Output_Pct')),
            el('td', null, UI.seg(ctx, Z + '/Mode', [{ v: 0, label: 'Off' }, { v: 1, label: 'Man' }, { v: 2, label: 'Auto' }]))
          ]));
        }
        left.appendChild(zt);

        right.appendChild(el('div', { cls: 'card-h', style: { padding: '0 0 6px' } }, ['Gravimetric dosing', el('span', { cls: 'right' }, ['Total ', UI.val(ctx, E + '/Dosing/Total_PV')])]));
        var dt = el('table', { cls: 'tbl' });
        dt.appendChild(el('tr', null, [el('th', { text: 'Component' }), el('th', { cls: 'r', text: 'Ratio SP' }), el('th', { cls: 'r', text: 'Actual' }), el('th', { cls: 'r', text: 'Flow' }), el('th', { text: 'Hopper' })]));
        for (var c = 1; c <= cfg('ComponentCount'); c++) {
          var C = E + '/Dosing/Comp' + c;
          var lvl = el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } }, [
            el('div', { style: { flex: 1, minWidth: '60px' } }, UI.bar(ctx, C + '/Level_Pct', 100, 'ok')), UI.val(ctx, C + '/Level_Pct')]);
          dt.appendChild(el('tr', null, [
            el('td', null, UI.val(ctx, C + '/Material', { unit: false })),
            el('td', { cls: 'r' }, UI.sp(ctx, C + '/Ratio_SP')),
            el('td', { cls: 'r' }, UI.val(ctx, C + '/Ratio_PV')),
            el('td', { cls: 'r' }, UI.val(ctx, C + '/Flow_PV')),
            el('td', null, lvl)
          ]));
        }
        right.appendChild(dt);
        var ratioSum = el('div', { cls: 'dim', style: { fontSize: '12px', marginTop: '6px' } });
        var cps = []; for (var k = 1; k <= cfg('ComponentCount'); k++) cps.push(E + '/Dosing/Comp' + k + '/Ratio_SP');
        ctx.watch(cps, function () {
          var s = cps.reduce(function (a, p) { return a + T.value(p, 0); }, 0);
          ratioSum.textContent = 'Sum of ratios: ' + s.toFixed(1) + ' %' + (Math.abs(s - 100) > 0.05 ? '  (must be 100 %)' : '');
          ratioSum.style.color = Math.abs(s - 100) > 0.05 ? 'var(--c-alm-medium)' : '';
        });
        right.appendChild(ratioSum);
      }
    });
  };

  /** Popups/Dosing  param: path = '.../ExtruderA' (same content as the Dosing screen card). */
  FP.dosing = function (E) {
    var id = E.slice(-1);
    UI.popup({
      title: 'Extruder ' + id + ' · gravimetric dosing', cls: 'dp',
      body: function (b, ctx) { b.appendChild(HMI.Templates.dosingCard(ctx, id)); },
      footer: function (f, ctx, api) {
        f.appendChild(el('button', { cls: 'btn', text: 'Extruder faceplate', onclick: function () { api.close(); FP.extruder(E); } }));
        f.appendChild(el('button', { cls: 'btn primary', text: 'Open Dosing screen', onclick: function () { api.close(); HMI.App.navigate('dosing', { focus: id }); } }));
      }
    });
  };

  /** Popups/HeaterZone  param: path = '.../ExtruderA/Zone3' (also used for die zones). */
  FP.zone = function (Z, label) {
    UI.popup({
      title: label || Z.split('/').slice(-2).join(' / '), cls: 'zp',
      body: function (b, ctx) {
        var kv = el('div', { cls: 'kv', style: { minWidth: '360px' } });
        var row = function (k, v) { kv.appendChild(el('span', { cls: 'k', text: k })); kv.appendChild(el('span', { cls: 'v' }, v)); };
        var manual = function () { return T.value(Z + '/Mode') !== 1; };
        row('Actual temperature', el('span', { style: { fontSize: '24px' } }, UI.val(ctx, Z + '/Temp_PV')));
        row('Setpoint', UI.sp(ctx, Z + '/Temp_SP'));
        row('Mode', UI.seg(ctx, Z + '/Mode', [{ v: 0, label: 'Off' }, { v: 1, label: 'Manual' }, { v: 2, label: 'Auto' }],
          { confirm: function (v) { return v === 0 ? 'Switch this heating zone off?' : null; }, confirmTitle: 'Zone off' }));
        row('Heating output', UI.val(ctx, Z + '/Output_Pct'));
        row('Manual output', UI.sp(ctx, Z + '/ManualOut_SP', { readOnly: manual, readOnlyPaths: [Z + '/Mode'], readOnlyMsg: 'Manual output applies in Manual mode.' }));
        var tc = el('span');
        ctx.on(Z + '/TC_Fault', function (t) { tc.textContent = t.value ? 'FAULT' : 'OK'; tc.style.color = t.value ? 'var(--c-alm-high)' : 'var(--c-ok)'; });
        row('Thermocouple', tc);
        b.appendChild(kv);
        b.appendChild(el('div', { cls: 'dim', style: { fontSize: '12px', margin: '12px 0 4px' }, text: 'Last 15 minutes' }));
        var sl = UI.sparkline(ctx, Z + '/Temp_PV', 900, 360, 70, { minSpan: 4 });
        sl.setAttribute('style', 'width:100%;height:70px;background:#262626;border-radius:4px');
        b.appendChild(sl);
      }
    });
  };
})(window);
