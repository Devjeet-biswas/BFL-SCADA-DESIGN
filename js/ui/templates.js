/* =============================================================================
 * templates.js  -  Reusable view templates (Perspective: Templates/* views)
 *
 * Templates/DriveRow      param path = 'BFL/Line02/ExtruderA'
 * Templates/ZoneCell      param path = '.../Zone3'
 * Templates/Hopper        param path = '.../Dosing/Comp1' (or a list: shows the lowest level)
 * Templates/LineKeys      function keys shared by several screens
 * All templates read and write tags only.
 * ========================================================================== */
(function (g) {
  'use strict';
  var HMI = g.HMI, T = HMI.Tags, UI = HMI.UI, el = UI.el, S = UI.svg;
  var TPL = HMI.Templates = {};
  var uid = 0;

  /** Extruder ids of the line, sorted by layer (repeater instances). */
  TPL.extruders = function (root) {
    return HMI.Schema.installedExtruders(root).sort(function (a, b) {
      return T.value(root + '/Extruder' + a + '/Config/Layer') - T.value(root + '/Extruder' + b + '/Config/Layer');
    });
  };
  TPL.extTag = function (E) { return 'E' + T.value(E + '/Config/ScrewDia_mm') + '.' + T.value(E + '/Config/LD') + 'D'; };

  /* -------------------------------------------------------- drive row --- */
  /** PROCONTROL-style drive row: name, On/Off, speed bar (actual black, setpoint red),
   *  value, coarse/fine steps. opts.wide adds mode, throughput, melt and load columns. */
  TPL.driveRow = function (ctx, E, opts) {
    opts = opts || {};
    var id = E.slice(-1);
    var maxRpm = T.value(E + '/Config/MaxRpm') || 100;
    var grav = function () { return T.value(E + '/Drive/Mode') === 1; };

    var pvMark = el('div', { cls: 'pv' }), spMark = el('div', { cls: 'spm' });
    var rbar = el('div', { cls: 'rbar' }, [
      el('div', { cls: 'lbls' }, [el('span', { text: '0' }), el('span', { text: 'screw speed' }), el('span', { text: maxRpm + ' rpm' })]),
      el('div', { cls: 'track' }), spMark, pvMark
    ]);
    ctx.watch([E + '/Drive/Speed_PV', E + '/Drive/Speed_SP'], function () {
      pvMark.style.left = Math.min(100, T.value(E + '/Drive/Speed_PV') / maxRpm * 100) + '%';
      spMark.style.left = Math.min(100, T.value(E + '/Drive/Speed_SP') / maxRpm * 100) + '%';
    });
    var rval = el('div', { cls: 'rval' });
    ctx.watch([E + '/Drive/Speed_PV', E + '/Drive/Running'], function () {
      UI.clear(rval);
      if (!T.value(E + '/Drive/Running')) { rval.appendChild(document.createTextNode('Off')); return; }
      rval.appendChild(document.createTextNode(T.format(E + '/Drive/Speed_PV')));
      rval.appendChild(el('small', { text: 'rpm' }));
    });
    var step = function (dir, big) {
      var p = grav() ? E + '/Throughput_SP' : E + '/Drive/Speed_SP';
      var inc = grav() ? (big ? 10 : 1) : (big ? 5 : 0.5);
      var maxV = T.value(grav() ? E + '/Config/MaxOutput_kgh' : E + '/Config/MaxRpm');
      UI.writeTag(p, Math.max(0, Math.min(maxV, Math.round((T.value(p) + dir * inc) * 10) / 10)));
    };
    var stepLbl = el('div', { cls: 'rname steplbl' });
    ctx.on(E + '/Drive/Mode', function (t) { stepLbl.textContent = t.value === 1 ? 'steps kg/h' : 'steps rpm'; });
    var dot = el('span', { cls: 'dotl' });
    ctx.watch([E + '/Drive/Running', E + '/Drive/Fault', E + '/Drive/Ready', E + '/Drive/StartBlocked'], function () {
      dot.className = 'dotl ' + (T.value(E + '/Drive/Fault') ? 'crit' : T.value(E + '/Drive/Running') ? 'ok' :
        T.value(E + '/Drive/StartBlocked') ? 'warn' : T.value(E + '/Drive/Ready') ? 'ready' : '');
    });

    var name = el('div', { cls: 'rname dname' }, [
      el('div', null, [dot, ' ', el('b', { text: (opts.wide ? '' : 'Extruder ') + id, style: { fontSize: opts.wide ? '20px' : '' } })]),
      opts.wide ? el('div', { cls: 'sub', text: 'L' + T.value(E + '/Config/Layer') + ' · ' + TPL.extTag(E) }) : null
    ]);
    if (opts.wide) { name.style.cursor = 'pointer'; name.addEventListener('click', function () { HMI.Faceplates.extruder(E); }); }

    var kids = [
      name,
      UI.seg(ctx, E + '/Drive/Run_Cmd', [{ v: true, label: 'On' }, { v: false, label: 'Off' }],
        { confirm: function (v) { return v ? null : 'Stop the screw drive of Extruder ' + id + '? The layer will be missing from the film.'; }, confirmTitle: 'Stop extruder' })
    ];
    if (opts.wide) kids.push(UI.seg(ctx, E + '/Drive/Mode', [{ v: 0, label: 'Man' }, { v: 1, label: 'Grav' }]));
    kids.push(rbar, rval, el('div', { cls: 'steps' }, [
      el('button', { text: '– –', title: 'coarse down', onclick: function () { step(-1, true); } }),
      el('button', { text: '–', title: 'fine down', onclick: function () { step(-1, false); } }),
      el('button', { text: '+', title: 'fine up', onclick: function () { step(1, false); } }),
      el('button', { text: '+ +', title: 'coarse up', onclick: function () { step(1, true); } })
    ]), stepLbl);
    if (opts.wide) {
      kids.push(
        el('div', { cls: 'rcol' }, [el('div', { cls: 'rv' }, UI.val(ctx, E + '/Throughput_PV')),
          el('div', null, ['SP ', UI.sp(ctx, E + '/Throughput_SP', { readOnly: function () { return !grav(); }, readOnlyPaths: [E + '/Drive/Mode'],
            readOnlyMsg: 'Throughput setpoint applies in Gravimetric mode.' })])]),
        el('div', { cls: 'rcol' }, [el('div', { cls: 'rv' }, UI.val(ctx, E + '/Melt/Pressure_PV')), el('div', { cls: 'rs' }, UI.val(ctx, E + '/Melt/Temp_PV'))]),
        el('div', { cls: 'rcol load' }, [el('div', { cls: 'rs' }, ['Load ', UI.val(ctx, E + '/Drive/Load_Pct')]), UI.bar(ctx, E + '/Drive/Load_Pct', 100, 'ok')])
      );
    }
    var row = el('div', { cls: 'fp-row' + (opts.wide ? ' wide' : '') }, kids);
    ctx.on(E + '/Drive/Fault', function (t) { row.classList.toggle('trip', !!t.value); });
    return row;
  };

  /* -------------------------------------------------------- zone cell --- */
  /** Temperature cell: actual (large), setpoint (small); tint by deviation; click opens zone popup. */
  TPL.zoneCell = function (ctx, Z, label) {
    var pv = el('div', { cls: 'zpv num' }), sp = el('div', { cls: 'zsp num' }), md = el('span', { cls: 'zmode' });
    var cell = el('div', { cls: 'zcell', title: label, onclick: function () { HMI.Faceplates.zone(Z, label); } }, [pv, el('div', { cls: 'zrow' }, [sp, md])]);
    ctx.watch([Z + '/Temp_PV', Z + '/Temp_SP', Z + '/Mode', Z + '/TC_Fault', Z + '/Output_Pct'], function () {
      var t = T.get(Z + '/Temp_PV'), s = T.value(Z + '/Temp_SP'), m = T.value(Z + '/Mode'), f = T.value(Z + '/TC_Fault');
      pv.textContent = t.quality === 'Good' ? t.value.toFixed(1) : '####';
      sp.textContent = 'SP ' + s.toFixed(0);
      md.textContent = m === 2 ? '' : m === 1 ? 'MAN ' + T.value(Z + '/Output_Pct') + '%' : 'OFF';
      md.className = 'zmode' + (m === 1 ? ' man' : m === 0 ? ' off' : '');
      var d = t.value - s, cls = 'zcell';
      if (f) cls += ' fault';
      else if (m === 0) cls += ' off';
      else if (d > 15) cls += ' hot';
      else if (d < -12) cls += ' cold';
      else if (Math.abs(d) > 5) cls += ' dev';
      cell.className = cls;
    });
    return cell;
  };

  /* ----------------------------------------------------------- hopper --- */
  /** Small hopper symbol with fill level; amber fill while sensor 2 signals empty, amber dashed outline while a
   *  request is latched, arrow while the vacuum conveying fills it, red outline on a conveying fault.
   *  Level from Dosing/CompN, sensor signals and state from the matching Conveying/CompN (same index). */
  TPL.hopper = function (ctx, C, w, h) {
    var list = Array.isArray(C) ? C : [C];      // several components: shows the lowest level, any refill, any fault
    w = w || 30; h = h || 40;
    var id = 'hclip' + (++uid);
    var s = S('svg', { viewBox: '0 0 30 40', width: w, height: h, cls: 'hopper' });
    var shape = 'M3 2 H27 V20 L19 32 V38 H11 V32 L3 20 Z';
    var cp = S('clipPath', { id: id }, S('defs', null, s));
    S('path', { d: shape }, cp);
    var fill = S('rect', { x: 0, width: 30, y: 38, height: 0, 'clip-path': 'url(#' + id + ')', fill: '#8a99a8' }, s);
    var outline = S('path', { d: shape, fill: 'none', stroke: 'var(--c-equip)', 'stroke-width': 1.5 }, s);
    var arrow = S('path', { d: 'M15 -6 V5 M11 1 L15 5 L19 1', stroke: 'var(--c-info)', 'stroke-width': 2, fill: 'none' }, s);
    s.setAttribute('style', 'overflow:visible');
    var paths = [];
    var cv = function (c) { return c.replace('/Dosing/', '/Conveying/'); };
    list.forEach(function (c) { paths.push(c + '/Level_Pct', cv(c) + '/State', cv(c) + '/Failed', cv(c) + '/FlapFault', cv(c) + '/S2_Empty', cv(c) + '/Request'); });
    ctx.watch(paths, function () {
      var lvl = 100, refill = false, fault = false, empty = false, req = false;
      list.forEach(function (c) {
        lvl = Math.min(lvl, T.value(c + '/Level_Pct', 0));
        refill = refill || T.value(cv(c) + '/State') === 2; fault = fault || T.value(cv(c) + '/Failed') || T.value(cv(c) + '/FlapFault');
        empty = empty || !!T.value(cv(c) + '/S2_Empty'); req = req || !!T.value(cv(c) + '/Request');
      });
      var top = 38 - 36 * lvl / 100;
      fill.setAttribute('y', top); fill.setAttribute('height', 38 - top);
      fill.setAttribute('fill', lvl < 3 ? 'var(--c-alm-high)' : empty ? 'var(--c-alm-medium)' : '#8a99a8');
      arrow.style.display = refill ? '' : 'none';
      var waiting = req && !refill && !fault;
      outline.setAttribute('stroke', fault ? 'var(--c-alm-high)' : waiting ? 'var(--c-alm-medium)' : 'var(--c-equip)');
      outline.setAttribute('stroke-width', fault ? 2.5 : 1.5);
      outline.setAttribute('stroke-dasharray', waiting ? '4 3' : '');
    });
    return s;
  };

  /* -------------------------------------------------------- line keys --- */
  /** Heating, Line start, Ramp stop, Fault reset (same keys on several screens). */
  TPL.lineKeys = function (ctx) {
    var p = ctx.p, st = function () { return T.value(p('Status/State')); };
    return [
      UI.fkey(ctx, { label: 'Heating', path: p('Status/Heating_Cmd'),
        action: function () {
          if (T.value(p('Status/Heating_Cmd'))) UI.confirm('Heating off', 'Switch off all heating zones? Running extruders will ramp down.', function () { UI.writeTag(p('Status/Heating_Cmd'), false); });
          else UI.writeTag(p('Status/Heating_Cmd'), true);
        },
        state: function () { var on = T.value(p('Status/Heating_Cmd')); return { text: on ? 'ON' : 'OFF', cls: on ? 'on' : '' }; } }),
      UI.fkey(ctx, { label: 'Line start', path: p('Status/Start_Cmd'), value: true, watch: [p('Status/State')],
        confirm: 'Start all installed extruders and ramp the line to the current setpoints?',
        enabled: function () { return st() === 2; },
        state: function () { return { text: st() === 2 ? 'ready' : T.format(p('Status/State')).toLowerCase() }; } }),
      UI.fkey(ctx, { label: 'Ramp stop', path: p('Status/RampStop_Cmd'), value: true, watch: [p('Status/State')],
        confirm: 'Ramp all extruders down to zero? Production will stop.',
        enabled: function () { return st() === 3 || st() === 4; },
        state: function () { return { text: '', cls: st() === 3 || st() === 4 ? 'warn' : '' }; } }),
      UI.fkey(ctx, { label: 'Fault reset', path: p('Status/Reset_Cmd'), value: true, watch: [p('Status/State')],
        enabled: function () { return st() === 6; }, state: function () { return { text: st() === 6 ? 'fault active' : '' }; } })
    ];
  };

  /** AUTO/MAN toggle key for a mode tag (0/1). */
  TPL.modeKey = function (ctx, label, path, onTxt, offTxt) {
    return UI.fkey(ctx, { label: label, path: path, action: function () { UI.writeTag(path, T.value(path) === 1 ? 0 : 1); },
      state: function () { var on = T.value(path) === 1; return { text: on ? onTxt : offTxt, cls: on ? 'on' : 'man' }; } });
  };

  /** Footer tab list for screens with sub-pages. */
  TPL.tabs = function (screenId, list, active) {
    return list.map(function (t) {
      return { label: t.label, active: t.id === active, onclick: function () { HMI.App.navigate(screenId, { tab: t.id }); } };
    });
  };
})(window);
