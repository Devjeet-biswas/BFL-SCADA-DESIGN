/* =============================================================================
 * conveyor.js  -  Vacuum conveyor screen (one conveying station per extruder)
 *
 * Perspective: view "Screens/Conveyor"  params: lineId, station ('A'..'K')
 *   Station tabs     Flex Repeater of Templates/ConveyingStationTab (one per installed
 *                    station, Installed-flag transform); doubles as the line summary row
 *   Figure           Coordinate container (percent mode, aspectRatio 1360:600) with a
 *                    Drawing for the static piping and Embedded views per hopper
 *                    (Templates/ConveyingHopper, Flex Repeater over the installed components)
 *   Component cards  Flex Repeater of Templates/ConveyingCompCard
 *   Side column      Vacuum system, Filter / dust collector / cleaning, Timing and limits
 * Every animation is a CSS class switched by a state tag (IGNITION-MAPPING.md 10.5):
 *   vacuum band class on the figure (v0..v3) -> chevron and dash speed, pump .run -> spin,
 *   flap .open -> rotate with transition = FlapTravel_s, hopper level -> scaleY with a
 *   1 s transition, .filling -> pellets, .pulse -> air burst, valve .pos-N -> rotate.
 * The sequence runs in the PLC (sim-conveying.js here); the HMI shows and commands.
 * ========================================================================== */
(function (g) {
  'use strict';
  var HMI = g.HMI, T = HMI.Tags, UI = HMI.UI, TPL = HMI.Templates, el = UI.el, S = UI.svg;
  var NAMES = ['', 'P', 'SC1', 'SC2', 'SC3', 'SC4', 'SC5', 'SC6'];
  var CST = { 0: 'IDLE', 1: 'REQUEST', 2: 'FILLING', 3: 'FULL', 4: 'FAILED', 5: 'OFF' };
  var CCLS = { 0: 'idle', 1: 'request', 2: 'filling', 3: 'full', 4: 'failed', 5: 'off' };
  var STEPS = ['Flaps open', 'Pump on', 'Conveying', 'Full', 'Vent', 'Flaps close'];
  var VALVE = { 0: 'SUCTION', 1: 'MOVING', 2: 'CLEANING' };
  var selected = {};                         // per line: last selected station (session memory)

  function stations(ctx) { return TPL.extruders(ctx.root).filter(function (id) { return T.value(ctx.p('Extruder' + id + '/Conveying/Installed')); }); }
  function compsOf(B) { var out = []; for (var c = 1; c <= 7; c++) if (T.value(B + 'Comp' + c + '/Installed')) out.push(c); return out; }
  function ord(n) { return n + (n === 1 ? 'st' : n === 2 ? 'nd' : n === 3 ? 'rd' : 'th'); }
  function mmss(s) { s = Math.max(0, Math.round(s)); return Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2); }
  function vacBand(v) { return v < 40 ? 'v0' : v < 200 ? 'v1' : v < 300 ? 'v2' : 'v3'; }

  /** Station summary used by the tabs (and the Overview later): text and dot colour. */
  function stationInfo(B) {
    var st = T.value(B + 'State'), act = T.value(B + 'ActiveComp');
    var alarms = HMI.Alarms.status(B.slice(0, -1)).filter(function (a) { return a.active; });
    var txt = st === 1 ? 'conveying ' + NAMES[act] : st === 2 ? 'filter cleaning' : st === 3 ? 'pump fault' : st === 4 ? 'manual' : st === 5 ? 'pause' : 'idle';
    var dot = alarms.length || st === 3 ? 'red' : st === 2 || st === 4 ? 'amber' : 'green';
    return { text: txt, dot: dot, alarms: alarms.length };
  }

  /* ------------------------------------------------------------ popups -- */
  function kvRows(ctx, rows) {
    var kv = el('div', { cls: 'kv' });
    rows.forEach(function (r) { kv.appendChild(el('span', { cls: 'k', text: r[0] })); kv.appendChild(el('span', { cls: 'v' }, r[1])); });
    return kv;
  }
  function trendBox(ctx, series, label, opts) {
    return el('div', { cls: 'wpop-trend' }, [el('div', { cls: 'dim', style: { fontSize: '11px' }, text: label + ', last 10 min' }),
      UI.trend(ctx, series, Object.assign({ seconds: 600, minSpan: 2, h: 130 }, opts || {}))]);
  }
  function popup(title, view, build) {
    UI.popup({ title: title, cls: 'wpop cvpop', body: function (b, ctx) { b.setAttribute('data-view', view); build(b, ctx); } });
  }
  function cmdBtn(label, path, level, confirm) {
    return el('button', { cls: 'btn', text: label, onclick: function () {
      if (!HMI.Security.canWrite(level)) { UI.toast(label + ' needs ' + HMI.Security.levelName(level) + ' or higher', true); return; }
      var go = function () { if (UI.writeTag(path, true)) UI.toast(label + ': sent'); };
      if (confirm) UI.confirm(label, confirm, go); else go();
    } });
  }

  var POP = {
    comp: function (E, B, ci) {
      var C = B + 'Comp' + ci, D = E + 'Dosing/Comp' + ci;
      popup('Station ' + E.slice(-2, -1) + ' · ' + NAMES[ci] + ' · ' + T.value(D + '/Material'), 'Popups/ConveyingComponent', function (b, ctx) {
        var stTxt = UI.val(ctx, C + '/State', { fmt: function (v) { return CST[v] || '-'; } });
        var flap = function (p) { return UI.val(ctx, p, { fmt: function (v) { return v >= 100 ? 'open' : v <= 0 ? 'closed' : 'moving ' + v + ' %'; } }); };
        var sens = function (p, on, off) { return UI.val(ctx, p, { fmt: function (v) { return v ? on : off; } }); };
        b.appendChild(el('div', { cls: 'cv-prow' }, [el('div', { cls: 'cv-rname', text: 'Mode' }),
          UI.seg(ctx, C + '/Mode', [{ v: 0, label: 'Off' }, { v: 1, label: 'Auto' }], { confirm: function (v) { return v === 0 ? 'Switch conveying of ' + NAMES[ci] + ' off? It leaves the queue and its hopper is no longer refilled.' : null; }, confirmTitle: 'Conveying off' }),
          el('span', { cls: 'dim', style: { fontSize: '12px' }, text: ci === 1 ? 'Primary: Shift lead (level 2)' : 'Secondary: Operator (level 1)' })]));
        b.appendChild(kvRows(ctx, [
          ['State', stTxt], ['Hopper level', UI.val(ctx, D + '/Level_Pct')],
          ['Sensor 1 (full)', sens(C + '/S1_Full', 'on: hopper full', 'off')], ['Sensor 2 (empty)', sens(C + '/S2_Empty', 'on: hopper empty', 'off')],
          ['Request', sens(C + '/Request', 'latched', 'none')],
          ['Header flap', flap(C + '/HeaderFlap_Pos')], ['Hopper flap', flap(C + '/HopperFlap_Pos')],
          ['Cycle', UI.val(ctx, C + '/Cycle', { fmt: function (v) { return v ? v + ' of ' + T.value(B + 'RetryCycles') : '-'; } })],
          ['Fill time (running)', UI.val(ctx, C + '/FillTime_s')], ['Last fill', UI.val(ctx, C + '/LastFill_s')],
          ['Queue position', UI.val(ctx, C + '/QueuePos', { fmt: function (v) { return v ? ord(v) : '-'; } })],
          ['Retry after failure in', UI.val(ctx, C + '/RetryIn_s', { fmt: function (v) { return v > 0 ? mmss(v) : '-'; } })],
          ['Alarms', UI.val(ctx, C + '/Failed', { fmt: function () { var f = T.value(C + '/Failed'), ff = T.value(C + '/FlapFault'); return f && ff ? 'failed cycles, flap fault' : f ? 'failed cycles' : ff ? 'flap fault' : 'none'; } })]
        ]));
        var man = el('div', { cls: 'cv-prow' }, [el('div', { cls: 'cv-rname', text: 'Flaps (manual mode)' }),
          UI.seg(ctx, C + '/Flap_Man_Cmd', [{ v: false, label: 'Closed' }, { v: true, label: 'Open' }]),
          el('span', { cls: 'dim', style: { fontSize: '12px' }, text: 'Process engineer (level 3); acts only with the station in manual mode' })]);
        b.appendChild(man);
        b.appendChild(el('div', { cls: 'cv-prow' }, [cmdBtn('Reset conveying faults', B + 'Reset_Cmd', 1),
          el('button', { cls: 'btn', text: 'Dosing', onclick: function () { UI.closeAllPopups(); HMI.App.navigate('dosing', { focus: E.slice(-2, -1) }); } })]));
        b.appendChild(trendBox(ctx, [{ path: D + '/Level_Pct', color: '#3987e5' }], 'Hopper level (%)', { min: 0, max: 100 }));
      });
    },
    vacuum: function (E, B) {
      popup('Station ' + E.slice(-2, -1) + ' · vacuum and pump', 'Popups/ConveyingVacuum', function (b, ctx) {
        b.appendChild(kvRows(ctx, [
          ['Station state', UI.val(ctx, B + 'State')], ['Step', UI.val(ctx, B + 'Step')],
          ['Vacuum', UI.val(ctx, B + 'Vacuum_mbar')], ['Pump', UI.val(ctx, B + 'Pump_Run', { fmt: function (v) { return v ? 'running' : 'stopped'; } })],
          ['Pump current', UI.val(ctx, B + 'Pump_Current_A')], ['Low vacuum alarm below', UI.sp(ctx, B + 'VacLow_SP')]
        ]));
        b.appendChild(el('div', { cls: 'cv-prow' }, [el('div', { cls: 'cv-rname', text: 'Manual control' }),
          UI.seg(ctx, B + 'Man_Mode', [{ v: false, label: 'Sequence' }, { v: true, label: 'Manual' }], { confirm: function (v) { return v ? 'Stop the automatic sequence and control pump, valve and flaps by hand?' : null; }, confirmTitle: 'Manual control' }),
          el('span', { cls: 'dim', style: { fontSize: '12px' }, text: 'level 3' })]));
        b.appendChild(el('div', { cls: 'cv-prow' }, [el('div', { cls: 'cv-rname', text: 'Pump (manual)' }),
          UI.seg(ctx, B + 'Pump_Man_Cmd', [{ v: false, label: 'Off' }, { v: true, label: 'On' }]),
          cmdBtn('Reset pump fault', B + 'Reset_Cmd', 1)]));
        b.appendChild(trendBox(ctx, [{ path: B + 'Vacuum_mbar', color: '#3987e5' }], 'Vacuum (mbar)', { min: 0, refPaths: [{ path: B + 'VacLow_SP', color: 'var(--c-limit)' }] }));
      });
    },
    filter: function (E, B) {
      popup('Station ' + E.slice(-2, -1) + ' · filter and dust collector', 'Popups/ConveyingFilter', function (b, ctx) {
        b.appendChild(kvRows(ctx, [
          ['Filter dP', UI.val(ctx, B + 'Filter_dP')], ['Clean at filter dP', UI.sp(ctx, B + 'CleanDP_SP')], ['Filter dirty alarm at', UI.sp(ctx, B + 'FilterAlarm_dP')],
          ['Cycles since cleaning', UI.val(ctx, B + 'Cycles', { fmt: function (v) { return v + ' / ' + T.value(B + 'CleanEvery'); } })],
          ['Dust collector', UI.val(ctx, B + 'DustLevel_Pct')], ['Dust collector alarm at', UI.sp(ctx, B + 'DustAlarm_Pct')],
          ['Last cleaning', UI.val(ctx, B + 'LastClean')]
        ]));
        b.appendChild(el('div', { cls: 'cv-prow' }, [
          cmdBtn('Start cleaning', B + 'Clean_Cmd', 2, 'Start filter and pump cleaning now? Conveying pauses until it is finished.'),
          cmdBtn('Dust collector emptied', B + 'DustEmptied_Cmd', 2, 'Confirm that the dust collector has been emptied? The level is set to zero.')]));
        b.appendChild(trendBox(ctx, [{ path: B + 'Filter_dP', color: '#3987e5' }, { path: B + 'DustLevel_Pct', color: '#c98500' }], 'Filter dP (mbar, blue) and dust collector (%, amber)', { min: 0 }));
      });
    },
    valve: function (E, B) {
      popup('Station ' + E.slice(-2, -1) + ' · 3-way valve and cleaning', 'Popups/ConveyingValve', function (b, ctx) {
        b.appendChild(kvRows(ctx, [
          ['3-way valve', UI.val(ctx, B + 'Valve3_Pos')], ['Cleaning', UI.val(ctx, B + 'Cleaning', { fmt: function (v) { return v ? 'running, pulse ' + (T.value(B + 'CleanPulse') || '-') : 'not running'; } })],
          ['Automatic cleaning', UI.seg(ctx, B + 'Clean_Auto', [{ v: false, label: 'Off' }, { v: true, label: 'Auto' }])],
          ['Clean every', UI.sp(ctx, B + 'CleanEvery', { fmt: null })], ['Cleaning pulses', UI.sp(ctx, B + 'CleanPulses')], ['Pulse length', UI.sp(ctx, B + 'CleanPulse_s')]
        ]));
        b.appendChild(el('div', { cls: 'cv-prow' }, [el('div', { cls: 'cv-rname', text: 'Valve (manual)' }),
          UI.seg(ctx, B + 'Valve3_Man_Cmd', [{ v: false, label: 'Suction' }, { v: true, label: 'Cleaning' }]),
          el('span', { cls: 'dim', style: { fontSize: '12px' }, text: 'level 3, station in manual mode' })]));
        b.appendChild(trendBox(ctx, [{ path: B + 'Filter_dP', color: '#3987e5' }], 'Filter dP (mbar); falls after each cleaning', { min: 0, refPaths: [{ path: B + 'CleanDP_SP' }] }));
      });
    },
    params: function (E, B) {
      popup('Station ' + E.slice(-2, -1) + ' · all conveying parameters', 'Popups/ConveyingParameters', function (b, ctx) {
        b.appendChild(el('div', { cls: 'dim', style: { fontSize: '12px', marginBottom: '8px', maxWidth: '560px' }, text: 'All values are assumed defaults until confirmed (QUESTIONS-FOR-BOSS.md). Changes need Process engineer (level 3). The PLC runs the sequence with these values.' }));
        var list = ['FillTimeout_s', 'RetryCycles', 'FlapToPump_s', 'VentClose_s', 'Pause_s', 'FlapTravel_s', 'RetryAfter_min', 'CleanEvery', 'CleanDP_SP', 'CleanPulses', 'CleanPulse_s', 'FilterAlarm_dP', 'DustAlarm_Pct', 'VacLow_SP'];
        var rows = list.map(function (k) { return [T.get(B + k).label.replace(' [A]', ''), UI.sp(ctx, B + k)]; });
        rows.push(['Primary interrupts a running secondary fill', UI.seg(ctx, B + 'PrimaryInterrupt', [{ v: false, label: 'No' }, { v: true, label: 'Yes' }])]);
        rows.push(['Secondary order', UI.seg(ctx, B + 'SecOrder', [{ v: 0, label: 'Oldest first' }, { v: 1, label: 'Component order' }])]);
        var kv = kvRows(ctx, rows); kv.classList.add('cv-params');
        b.appendChild(kv);
      });
    }
  };

  /* ------------------------------------------------------------ figure -- */
  var W = 1360, H = 600, Y_HDR = 80, Y_TOP = 184, Y_CB = 380, Y_CO = 470, Y_BOT = 520, Y_S1 = 214, Y_S2 = 352;
  function levelY(l) {      // piecewise: sensor 2 at 30 %, sensor 1 at 85 % (simulation sensor heights)
    l = Math.max(0, Math.min(100, l));
    return l <= 30 ? Y_BOT - (Y_BOT - Y_S2) * l / 30 : l <= 85 ? Y_S2 - (Y_S2 - Y_S1) * (l - 30) / 55 : Y_S1 - (Y_S1 - Y_TOP) * (l - 85) / 15;
  }

  function flapSym(parent, x, y, label) {
    var gF = S('g', { cls: 'cv-flap', transform: 'translate(' + x + ',' + y + ')' }, parent);
    S('circle', { r: 10, cls: 'cv-flap-c' }, gF);
    var bar = S('line', { x1: -7, y1: 0, x2: 7, y2: 0, cls: 'cv-flap-b' }, gF);
    if (label) S('text', { x: 16, y: 4, cls: 'cv-lbl', text: label }, gF);
    return { g: gF, bar: bar };
  }

  function figure(ctx, E, B, comps, eid) {
    var svg = S('svg', { viewBox: '0 0 ' + W + ' ' + H, preserveAspectRatio: 'xMidYMid meet', cls: 'cv-svg v0' });
    var defs = S('defs', null, svg);
    var pat = S('pattern', { id: 'cvHatch', width: 8, height: 8, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' }, defs);
    S('rect', { width: 8, height: 8, fill: '#2c2c2c' }, pat); S('line', { x1: 0, y1: 0, x2: 0, y2: 8, stroke: '#555', 'stroke-width': 3 }, pat);
    var hdrClip = S('clipPath', { id: 'cvHdrClip' }, defs); S('rect', { x: 30, y: Y_HDR - 6, width: 1165, height: 12 }, hdrClip);

    var n = comps.length, slot = Math.min(185, 1110 / Math.max(1, n)), hw = Math.min(136, slot - 56);
    var X0 = 30, lastX = X0 + slot * n;

    /* ---- vacuum header with moving chevrons ---- */
    var hg = S('g', { cls: 'svg-hit', onclick: function () { POP.vacuum(E, B); } }, svg);
    S('rect', { x: 30, y: 42, width: 1160, height: 52, cls: 'hit' }, hg);
    S('text', { x: 40, y: 62, cls: 'cv-cap', text: 'VACUUM HEADER' }, hg);
    S('rect', { x: 30, y: Y_HDR - 6, width: 1165, height: 12, rx: 3, cls: 'cv-pipe-v' }, hg);
    var chev = S('g', { 'clip-path': 'url(#cvHdrClip)' }, hg);
    var cg = S('g', { cls: 'cv-chev' }, chev);
    for (var x = -50; x < 1250; x += 50) S('path', { d: 'M' + x + ' ' + (Y_HDR - 4) + ' l5 4 l-5 4', cls: 'cv-chev-p' }, cg);
    var pill = S('g', { cls: 'svg-hit', onclick: function (ev) { ev.stopPropagation(); POP.vacuum(E, B); } }, svg);
    S('rect', { x: 956, y: 12, width: 208, height: 54, cls: 'hit' }, pill);        // 40 px touch area at 1600x900 (D-60)
    S('rect', { x: 960, y: 22, width: 200, height: 34, rx: 17, cls: 'cv-pill' }, pill);
    var pillT = S('text', { x: 1060, y: 44, 'text-anchor': 'middle', cls: 'cv-pill-t' }, pill);

    /* ---- hoppers ---- */
    var H_ = {};
    comps.forEach(function (ci, i) {
      var C = B + 'Comp' + ci, D = E + 'Dosing/Comp' + ci;
      var cx = X0 + slot * (i + 0.5), xl = cx - hw / 2, xr = cx + hw / 2;
      var hg2 = S('g', { cls: 'cv-hop idle svg-hit', onclick: function () { POP.comp(E, B, ci); } }, svg);
      S('rect', { x: cx - slot / 2 + 4, y: 92, width: slot - 8, height: Y_BOT - 86, cls: 'hit' }, hg2);
      // drop line from the header with header flap and hopper flap
      S('line', { x1: cx, y1: Y_HDR + 6, x2: cx, y2: Y_TOP - 6, cls: 'cv-drop' }, hg2);
      var flow = S('line', { x1: cx, y1: Y_TOP - 8, x2: cx, y2: Y_HDR + 6, cls: 'cv-flow' }, hg2);
      var fH = flapSym(hg2, cx, 112, i === 0 ? 'header flap' : null), fP = flapSym(hg2, cx, 150, i === 0 ? 'hopper flap' : null);
      // resin source line with pellets
      var rx = xl + 24;
      S('text', { x: xl - 2, y: 142, cls: 'cv-lbl', text: 'resin in' }, hg2);
      S('line', { x1: rx, y1: 150, x2: rx, y2: Y_TOP - 6, cls: 'cv-resin' }, hg2);
      var pel = S('g', { cls: 'cv-pellets' }, hg2);
      for (var k = 0; k < 3; k++) S('circle', { cx: rx, cy: 150, r: 2.4, style: 'animation-delay:' + (k * 0.27).toFixed(2) + 's' }, pel);
      // hopper shell, level and sensors
      var shape = 'M' + xl + ' ' + Y_TOP + ' H' + xr + ' V' + Y_CB + ' L' + (cx + 14) + ' ' + Y_CO + ' V' + Y_BOT + ' H' + (cx - 14) + ' V' + Y_CO + ' L' + xl + ' ' + Y_CB + ' Z';
      var cpId = 'cvClip' + eid + ci;
      S('path', { d: shape }, S('clipPath', { id: cpId }, defs));
      S('rect', { x: xl - 4, y: Y_TOP - 6, width: hw + 8, height: 6, rx: 1, cls: 'cv-rim' }, hg2);
      S('path', { d: shape, cls: 'cv-body' }, hg2);
      var lvl = S('rect', { x: xl, y: Y_TOP, width: hw, height: Y_BOT - Y_TOP, cls: 'cv-level' }, S('g', { 'clip-path': 'url(#' + cpId + ')' }, hg2));   // clip on the parent: the scaled rect must not scale its clip
      var fall = S('g', { cls: 'cv-fall', 'clip-path': 'url(#' + cpId + ')' }, hg2);
      [[0.2, 0], [0.45, 0.35], [0.7, 0.15], [0.33, 0.6], [0.58, 0.8], [0.82, 0.5]].forEach(function (q) { S('circle', { cx: xl + hw * q[0], cy: Y_TOP + 8, r: 2.6, style: 'animation-delay:' + q[1] + 's' }, fall); });
      var hatch = S('path', { d: shape, fill: 'url(#cvHatch)', cls: 'cv-hatch', 'clip-path': 'url(#' + cpId + ')' }, hg2);
      var shell = S('path', { d: shape, cls: 'cv-shell' }, hg2);
      S('text', { x: xl + 8, y: Y_TOP + 18, cls: 'cv-hname', text: NAMES[ci] }, hg2);
      var offG = S('g', { cls: 'cv-off' }, hg2);
      S('rect', { x: cx - 26, y: 300, width: 52, height: 24, rx: 4 }, offG); S('text', { x: cx, y: 317, 'text-anchor': 'middle', text: 'OFF' }, offG);
      var warn = S('g', { cls: 'cv-warn', transform: 'translate(' + cx + ',310)' }, hg2);
      S('path', { d: 'M0 -16 L15 12 H-15 Z' }, warn); S('text', { x: 0, y: 8, 'text-anchor': 'middle', text: '!' }, warn);
      var lamp = function (y, txt) {      // sensor signal lamp: S1 green = full, S2 amber = empty; both off between and while filling
        S('rect', { x: xr - 1, y: y - 5, width: 7, height: 10, cls: 'cv-port' }, hg2);
        var c = S('circle', { cx: xr + 14, cy: y, r: 5.5, cls: 'cv-lamp ' + txt.toLowerCase() }, hg2);
        S('text', { x: xr + 22, y: y + 4, cls: 'cv-lbl cv-sl', text: txt }, hg2);
        return c;
      };
      var s1 = lamp(Y_S1, 'S1'), s2 = lamp(Y_S2, 'S2');
      H_[ci] = { g: hg2, lvl: lvl, s1: s1, s2: s2, fH: fH, fP: fP, flow: flow };
      ctx.watch([C + '/State', C + '/S1_Full', C + '/S2_Empty', C + '/HopperFlap_Pos', C + '/HeaderFlap_Pos', C + '/Failed', C + '/FlapFault', C + '/Mode', D + '/Level_Pct', B + 'Step', B + 'ActiveComp', B + 'FlapTravel_s'], function () {
        var st = T.value(C + '/State'), f = T.value(C + '/Failed') || T.value(C + '/FlapFault');
        var cls = st === 5 ? 'off' : st === 4 || f && st !== 2 ? 'failed' : CCLS[st] || 'idle';
        var conveying = T.value(B + 'ActiveComp') === ci && T.value(B + 'Step') === 3;
        hg2.setAttribute('class', 'cv-hop svg-hit ' + cls + (conveying ? ' conveying' : '') + (f ? ' fault' : ''));
        var l = T.value(D + '/Level_Pct', 0);
        lvl.style.transform = 'scaleY(' + ((Y_BOT - levelY(l)) / (Y_BOT - Y_TOP)).toFixed(3) + ')';
        s1.classList.toggle('on', !!T.value(C + '/S1_Full')); s2.classList.toggle('on', !!T.value(C + '/S2_Empty'));
        var tr = T.value(B + 'FlapTravel_s', 1.5) + 's';
        [[fH, C + '/HeaderFlap_Pos'], [fP, C + '/HopperFlap_Pos']].forEach(function (q) {
          var pos = T.value(q[1], 0);
          q[0].g.setAttribute('class', 'cv-flap' + (pos >= 100 ? ' open' : pos > 0 ? ' moving open' : ''));
          q[0].bar.style.transitionDuration = tr;
        });
      });
    });

    /* ---- feed bar to the extruder ---- */
    var fb = S('g', { cls: 'cv-feed svg-hit', onclick: function () { HMI.App.navigate('dosing', { focus: eid }); } }, svg);
    S('rect', { x: X0, y: 521, width: Math.max(260, lastX - X0) + 20, height: 49, cls: 'hit' }, fb);    // 40 px at 1600x900 (D-60)
    S('rect', { x: X0, y: 524, width: Math.max(260, lastX - X0), height: 36, rx: 4, cls: 'cv-feedbar' }, fb);
    var feedLine = S('line', { x1: X0 + 12, y1: 538, x2: Math.max(260, lastX - X0) + X0 - 14, y2: 538, cls: 'cv-feedline' }, fb);
    S('path', { d: 'M' + (Math.max(260, lastX - X0) + X0 + 2) + ' 533 l14 9 l-14 9 Z', cls: 'cv-arrow' }, fb);
    S('text', { x: Math.max(260, lastX - X0) + X0 - 12, y: 554, 'text-anchor': 'end', cls: 'cv-lbl', text: 'to Extruder ' + eid + ' feed throat' }, fb);
    ctx.on(E + 'Drive/Running', function (t) { feedLine.classList.toggle('run', !!t.value); });

    /* ---- filter and dust collector ---- */
    var fg = S('g', { cls: 'cv-filter svg-hit', onclick: function () { POP.filter(E, B); } }, svg);
    S('rect', { x: 1188, y: 24, width: 96, height: 300, cls: 'hit' }, fg);
    S('text', { x: 1236, y: 34, 'text-anchor': 'middle', cls: 'cv-cap', text: 'FILTER' }, fg);
    S('rect', { x: 1195, y: 42, width: 82, height: 172, rx: 8, cls: 'cv-vessel' }, fg);
    S('rect', { x: 1214, y: 60, width: 44, height: 140, rx: 3, cls: 'cv-cart' }, fg);
    for (var py = 70; py < 196; py += 10) S('line', { x1: 1216, y1: py, x2: 1256, y2: py, cls: 'cv-pleat' }, fg);
    var burst = S('g', { cls: 'cv-burst' }, fg);
    [0, 1, 2].forEach(function (k) { S('path', { d: 'M1220 ' + (90 + k * 34) + ' q16 -14 32 0', style: 'animation-delay:' + (k * 0.15) + 's' }, burst); });
    S('path', { d: 'M1205 226 H1267 L1252 286 H1220 Z', cls: 'cv-dust' }, fg);
    var dustClip = S('clipPath', { id: 'cvDustClip' + eid }, defs); S('path', { d: 'M1205 226 H1267 L1252 286 H1220 Z' }, dustClip);
    var dust = S('rect', { x: 1200, y: 226, width: 72, height: 60, cls: 'cv-dustlvl' }, S('g', { 'clip-path': 'url(#cvDustClip' + eid + ')' }, fg));
    S('line', { x1: 1236, y1: 214, x2: 1236, y2: 226, cls: 'cv-drop' }, fg);
    S('text', { x: 1236, y: 302, 'text-anchor': 'middle', cls: 'cv-cap', text: 'DUST COLLECTOR' }, fg);
    var dustT = S('text', { x: 1236, y: 318, 'text-anchor': 'middle', cls: 'cv-lbl' }, fg);

    /* ---- pump line, pump, 3-way valve, exhaust ---- */
    var pumpPipe = 'M1277 70 H1322 V340';
    S('path', { d: pumpPipe, cls: 'cv-pipe-l' }, svg);
    S('path', { d: pumpPipe, cls: 'cv-flow pump-flow' }, svg);
    var cleanPath = 'M1334 514 H1350 V12 H1236 V42';
    S('path', { d: cleanPath, cls: 'cv-cleanpath' }, svg);
    var cleanFlow = S('path', { d: cleanPath, cls: 'cv-cleanflow' }, svg);
    var pg = S('g', { cls: 'cv-pump svg-hit', onclick: function () { POP.vacuum(E, B); } }, svg);
    S('rect', { x: 1200, y: 330, width: 156, height: 84, cls: 'hit' }, pg);
    S('circle', { cx: 1322, cy: 372, r: 30, cls: 'cv-pumpc' }, pg);
    var bl = S('g', { cls: 'cv-blades-r' }, pg);           // CSS places it at the pump centre and spins it
    [0, 120, 240].forEach(function (a) { S('path', { d: 'M0 0 C 6 -8, 16 -10, 20 -4', transform: 'rotate(' + a + ')' }, bl); });
    S('circle', { cx: 0, cy: 0, r: 3 }, bl);
    S('text', { x: 1284, y: 364, 'text-anchor': 'end', cls: 'cv-cap', text: 'VACUUM PUMP' }, pg);
    var pumpT = S('text', { x: 1284, y: 381, 'text-anchor': 'end', cls: 'cv-state' }, pg);
    S('line', { x1: 1322, y1: 402, x2: 1322, y2: 500, cls: 'cv-pipe-l' }, svg);
    var vg = S('g', { cls: 'cv-valve svg-hit', onclick: function () { POP.valve(E, B); } }, svg);
    S('rect', { x: 1200, y: 486, width: 156, height: 112, cls: 'hit' }, vg);
    S('path', { d: 'M1322 500 L1336 514 L1322 528 L1308 514 Z', cls: 'cv-vbody' }, vg);
    var vIn = S('g', { cls: 'cv-vin' }, vg);                 // CSS places it in the valve body and turns it
    S('line', { x1: 0, y1: -9, x2: 0, y2: 9 }, vIn);
    S('text', { x: 1300, y: 510, 'text-anchor': 'end', cls: 'cv-cap', text: '3-WAY VALVE' }, vg);
    var valveT = S('text', { x: 1300, y: 526, 'text-anchor': 'end', cls: 'cv-state' }, vg);
    S('line', { x1: 1322, y1: 528, x2: 1322, y2: 566, cls: 'cv-pipe-l' }, vg);
    S('path', { d: 'M1316 562 l6 10 l6 -10', cls: 'cv-exh' }, vg);
    S('text', { x: 1322, y: 592, 'text-anchor': 'middle', cls: 'cv-cap', text: 'EXHAUST' }, vg);

    /* ---- station-level state classes ---- */
    ctx.watch([B + 'Vacuum_mbar', B + 'Pump_Run', B + 'Pump_Current_A', B + 'PumpFault', B + 'Valve3_Pos', B + 'Cleaning', B + 'CleanPulse', B + 'DustLevel_Pct', B + 'DustAlarm_Pct'], function () {
      var vac = T.value(B + 'Vacuum_mbar', 0), run = T.value(B + 'Pump_Run'), vp = T.value(B + 'Valve3_Pos'), pulse = T.value(B + 'CleanPulse');
      svg.setAttribute('class', 'cv-svg ' + vacBand(vac) + (run ? ' pump-run' : '') + (T.value(B + 'Cleaning') ? ' cleaning' : '') + (pulse ? ' pulse' : ''));
      pillT.textContent = 'VACUUM ' + vac + ' mbar';
      var pf = T.value(B + 'PumpFault');
      pumpT.textContent = pf ? 'TRIPPED' : run ? 'RUN · ' + T.value(B + 'Pump_Current_A', 0).toFixed(1) + ' A' : 'STOP';
      pumpT.setAttribute('class', 'cv-state' + (pf ? ' bad' : run ? '' : ' off'));
      pg.classList.toggle('fault', !!pf);
      valveT.textContent = VALVE[vp] || '-';
      vg.setAttribute('class', 'cv-valve svg-hit pos-' + vp);
      var d = T.value(B + 'DustLevel_Pct', 0), lim = T.value(B + 'DustAlarm_Pct', 90);
      dust.style.transform = 'scaleY(' + (Math.max(0, Math.min(100, d)) / 100).toFixed(3) + ')';
      dust.classList.toggle('alarm', d >= lim);
      dustT.textContent = Math.round(d) + ' %';
    });
    void cleanFlow;
    return svg;
  }

  /** Who switched a component off: last write in the audit log (Ignition: audit log query). */
  function offBy(path) {
    var log = HMI.Security.auditLog ? HMI.Security.auditLog() : [];
    for (var i = 0; i < log.length; i++) if (log[i].path === path) return 'Switched off · ' + log[i].user + ' L' + levelOf(log[i].user);
    return 'Switched off · not in the queue';
  }
  function levelOf(display) { var u = HMI.Security.users().filter(function (x) { return x.display === display; })[0]; return u ? u.level : '?'; }

  /* ------------------------------------------------------ comp cards ---- */
  function compCards(ctx, E, B, comps) {
    var row = el('div', { cls: 'cv-cards' });
    row.style.gridTemplateColumns = 'repeat(' + comps.length + ', minmax(0, 1fr))';
    comps.forEach(function (ci) {
      var C = B + 'Comp' + ci, D = E + 'Dosing/Comp' + ci;
      var chip = UI.modeChip(ctx, C + '/Mode', { 0: 'off', 1: 'auto' });
      var big = el('div', { cls: 'cv-cst' }), det = el('div', { cls: 'cv-cdet' }), bar = el('i'), barW = el('div', { cls: 'cv-cbar' }, bar);
      var card = el('div', { cls: 'cv-card', onclick: function () { POP.comp(E, B, ci); } }, [
        el('div', { cls: 'cv-ch' }, [el('b', { text: NAMES[ci] }), chip]),
        el('div', { cls: 'cv-cmat', text: (ci === 1 ? 'PRIMARY · ' : '') + T.value(D + '/Material') }),
        big, det, barW]);
      ctx.watch([C + '/State', C + '/Cycle', C + '/FillTime_s', C + '/LastFill_s', C + '/QueuePos', C + '/RetryIn_s', C + '/Failed', C + '/FlapFault', C + '/Mode', D + '/Level_Pct', B + 'ActiveComp', B + 'FillTimeout_s', B + 'RetryCycles'], function () {
        var st = T.value(C + '/State'), fail = T.value(C + '/Failed'), ff = T.value(C + '/FlapFault');
        var N = T.value(B + 'RetryCycles', 3), to = T.value(B + 'FillTimeout_s', 60);
        var cls = st === 5 ? 'off' : (st === 4 || fail || ff) && st !== 2 && st !== 1 ? 'failed' : CCLS[st];
        var txt = CST[st], d = '', showBar = false;
        if (st === 2) {
          var ft = T.value(C + '/FillTime_s', 0);
          d = 'Cycle ' + T.value(C + '/Cycle') + ' of ' + N + ' · ' + ft + ' s / ' + to + ' s';
          bar.style.width = Math.min(100, ft / to * 100) + '%'; showBar = true;
        } else if (st === 1) {
          var qp = T.value(C + '/QueuePos'), act = T.value(B + 'ActiveComp');
          d = 'Queue: ' + (qp ? ord(qp) : '-') + (act ? ' after ' + NAMES[act] : '') + (T.value(C + '/Cycle') > 1 ? ' · retry ' + T.value(C + '/Cycle') + ' of ' + N : '');
        } else if (st === 4 || ((fail || ff) && st !== 5)) {
          txt = ff ? 'FLAP FAULT' : 'FAILED ' + N + '/' + N;
          var rt = T.value(C + '/RetryIn_s', 0);
          d = ff ? 'Skipped · reset after repair' : rt > 0 ? 'Skipped · retry in ' + mmss(rt) : 'Alarm until reset';
          if (st === 3) d = 'Refilled · alarm until reset';
        } else if (st === 3) d = 'Last fill ' + T.value(C + '/LastFill_s') + ' s';
        else if (st === 5) d = offBy(C + '/Mode');
        else d = 'Level ' + T.value(D + '/Level_Pct') + ' %';
        big.textContent = txt; det.textContent = d;
        barW.style.visibility = showBar ? 'visible' : 'hidden';
        card.className = 'cv-card ' + cls;
      });
      row.appendChild(card);
    });
    return row;
  }

  /* ------------------------------------------------------- side cards --- */
  function vacuumCard(ctx, E, B, eid) {
    var c = el('div', { cls: 'card cv-side' });
    c.appendChild(el('div', { cls: 'card-h cv-sh' }, ['Station ' + eid + ' · Vacuum system']));
    var stT = el('span', { cls: 'cv-big' }), q = el('span'), pump = el('span'), vac = el('span', { cls: 'num' });
    var vbar = el('div', { cls: 'cv-mbar' }, [el('i'), el('b', { cls: 'mk' })]);
    var kv = el('div', { cls: 'kv cv-kv' }, [
      el('span', { cls: 'k', text: 'State' }), el('span', { cls: 'v' }, stT),
      el('span', { cls: 'k', text: 'Queue (waiting)' }), el('span', { cls: 'v' }, q),
      el('span', { cls: 'k', text: 'Pump' }), el('span', { cls: 'v' }, pump),
      el('span', { cls: 'k', text: 'Vacuum' }), el('span', { cls: 'v cv-vrow' }, [vac, vbar])]);
    c.appendChild(el('div', { cls: 'card-b' }, kv));
    var steps = el('div', { cls: 'cv-steps' });
    var dots = STEPS.map(function (s) { var d = el('div', { cls: 'cv-step' }, [el('i'), el('span', { text: s })]); steps.appendChild(d); return d; });
    c.appendChild(steps);
    ctx.watch([B + 'State', B + 'ActiveComp', B + 'QueueText', B + 'Pump_Run', B + 'Pump_Current_A', B + 'PumpFault', B + 'Vacuum_mbar', B + 'VacLow_SP', B + 'Step', B + 'Cleaning'], function () {
      var st = T.value(B + 'State'), act = T.value(B + 'ActiveComp');
      stT.textContent = st === 1 ? 'Conveying ' + NAMES[act] : T.format(B + 'State');
      stT.className = 'cv-big ' + (st === 1 ? 'ok' : st === 3 ? 'bad' : st === 2 || st === 4 ? 'warn' : '');
      q.textContent = T.value(B + 'QueueText') || 'none';
      var pf = T.value(B + 'PumpFault'), run = T.value(B + 'Pump_Run');
      pump.innerHTML = '';
      pump.appendChild(el('i', { cls: 'cv-dot ' + (pf ? 'red' : run ? 'green' : 'grey') }));
      pump.appendChild(document.createTextNode(pf ? ' TRIPPED' : run ? ' RUN ' + T.value(B + 'Pump_Current_A', 0).toFixed(1) + ' A' : ' STOP'));
      var v = T.value(B + 'Vacuum_mbar', 0), lo = T.value(B + 'VacLow_SP', 150);
      vac.textContent = v + ' mbar';
      vbar.firstChild.style.width = Math.min(100, v / 500 * 100) + '%';
      vbar.lastChild.style.left = Math.min(100, lo / 500 * 100) + '%';
      vbar.title = 'Scale 0 to 500 mbar; red mark = low vacuum alarm';
      var stp = T.value(B + 'Step', 0);
      dots.forEach(function (d, i) { d.className = 'cv-step' + (stp && i + 1 < stp ? ' done' : stp === i + 1 ? ' cur' : ''); });
    });
    return c;
  }

  function filterCard(ctx, E, B) {
    var c = el('div', { cls: 'card cv-side' });
    c.appendChild(el('div', { cls: 'card-h cv-sh' }, ['Filter, dust collector & cleaning']));
    var mk = function () { return el('div', { cls: 'cv-mbar' }, [el('i'), el('b', { cls: 'mk' })]); };
    var dpT = el('span', { cls: 'num' }), dpB = mk(), cyT = el('span', { cls: 'num' }), cyB = mk(), duT = el('span', { cls: 'num' }), duB = mk();
    duB.classList.add('dust');
    var valveChip = el('span', { cls: 'cv-chip' });
    var autoChip = el('span', { cls: 'cv-chip clickable', title: 'Automatic cleaning on / off (level 3)', onclick: function () { UI.writeTag(B + 'Clean_Auto', !T.value(B + 'Clean_Auto')); } });
    var row = function (k, a, b2) { return [el('span', { cls: 'k', text: k }), el('span', { cls: 'v cv-vrow' }, [a, b2])]; };
    var kv = el('div', { cls: 'kv cv-kv' }, [].concat(
      row('Filter dP', dpT, dpB), row('Cycles since cleaning', cyT, cyB), row('Dust collector', duT, duB),
      [el('span', { cls: 'k', text: '3-way valve' }), el('span', { cls: 'v cv-vrow' }, [valveChip, el('span', { cls: 'k', text: 'Cleaning' }), autoChip])],
      [el('span', { cls: 'k', text: 'Last cleaning' }), el('span', { cls: 'v' }, UI.val(ctx, B + 'LastClean'))]));
    c.appendChild(el('div', { cls: 'card-b' }, kv));
    c.appendChild(el('div', { cls: 'cv-btns' }, [
      cmdBtn('Start cleaning', B + 'Clean_Cmd', 2, 'Start filter and pump cleaning now? Conveying pauses until it is finished.'),
      cmdBtn('Dust collector emptied', B + 'DustEmptied_Cmd', 2, 'Confirm that the dust collector has been emptied? The level is set to zero.')]));
    var set = function (b, v, max, m) { b.firstChild.style.width = Math.max(0, Math.min(100, v / max * 100)) + '%'; b.lastChild.style.left = Math.min(100, m / max * 100) + '%'; };
    ctx.watch([B + 'Filter_dP', B + 'CleanDP_SP', B + 'Cycles', B + 'CleanEvery', B + 'DustLevel_Pct', B + 'DustAlarm_Pct', B + 'Valve3_Pos', B + 'Clean_Auto', B + 'Cleaning', B + 'CleanPulse', B + 'CleanPulses'], function () {
      var dp = T.value(B + 'Filter_dP', 0), dsp = T.value(B + 'CleanDP_SP', 55), cy = T.value(B + 'Cycles', 0), ce = T.value(B + 'CleanEvery', 10);
      var du = T.value(B + 'DustLevel_Pct', 0), dl = T.value(B + 'DustAlarm_Pct', 90);
      dpT.textContent = dp + ' mbar'; set(dpB, dp, 100, dsp); dpB.title = 'Scale 0 to 100 mbar; mark = clean at filter dP';
      cyT.textContent = cy + ' / ' + ce; set(cyB, cy, ce, ce); cyB.lastChild.style.display = 'none';
      duT.textContent = Math.round(du) + ' %'; set(duB, du, 100, dl); duB.classList.toggle('alarm', du >= dl); duB.title = 'Red mark = dust collector alarm';
      var vp = T.value(B + 'Valve3_Pos');
      valveChip.textContent = T.value(B + 'Cleaning') && T.value(B + 'CleanPulse') ? 'PULSE ' + T.value(B + 'CleanPulse') + '/' + T.value(B + 'CleanPulses') : VALVE[vp];
      valveChip.className = 'cv-chip ' + (vp === 0 ? 'ok' : 'warn');
      var au = T.value(B + 'Clean_Auto');
      autoChip.textContent = au ? 'AUTO' : 'OFF'; autoChip.className = 'cv-chip clickable ' + (au ? 'ok' : 'off');
    });
    return c;
  }

  function timingCard(ctx, E, B) {
    var c = el('div', { cls: 'card cv-side cv-timing' });
    c.appendChild(el('div', { cls: 'card-h cv-sh' }, ['Timing and limits', el('span', { cls: 'right', text: 'assumed defaults · adjustable (level 3)' })]));
    var rows = [['Fill time-out', 'FillTimeout_s'], ['Retry cycles before alarm', 'RetryCycles'], ['Flaps open to pump start', 'FlapToPump_s'],
      ['Pump stop to flaps closed (vent)', 'VentClose_s'], ['Pause between cycles', 'Pause_s'], ['Retry after failure', 'RetryAfter_min'],
      ['Clean every (cycles)', 'CleanEvery'], ['Clean at filter dP', 'CleanDP_SP'], ['Cleaning pulses', ['CleanPulses', 'CleanPulse_s']], ['Dust collector alarm', 'DustAlarm_Pct']];
    var kv = el('div', { cls: 'kv cv-tkv' });
    rows.forEach(function (r) {
      kv.appendChild(el('span', { cls: 'k', text: r[0] }));
      kv.appendChild(el('span', { cls: 'v' }, Array.isArray(r[1]) ? [UI.sp(ctx, B + r[1][0], { unit: false }), el('span', { cls: 'dim', text: ' x ' }), UI.sp(ctx, B + r[1][1])] : UI.sp(ctx, B + r[1])));
    });
    var body = el('div', { cls: 'card-b cv-tbody' }, kv);
    body.appendChild(el('button', { cls: 'btn cv-more', text: 'All parameters', onclick: function () { POP.params(E, B); } }));
    c.appendChild(body);
    return c;
  }

  /* ------------------------------------------------------------ screen -- */
  HMI.Screens.register({
    id: 'conveyor',
    title: 'Vacuum conveyor',
    nav: { label: 'Vacuum conveyor', icon: 'conveyor' },
    view: 'Screens/Conveyor',
    render: function (view, ctx, params) {
      var ids = stations(ctx), line = ctx.root;
      var wrap = el('div', { cls: 'scr cv' });
      if (!ids.length) { wrap.appendChild(el('div', { cls: 'card', style: { padding: '20px' }, text: 'No vacuum conveying station installed on this line.' })); view.appendChild(wrap); return; }
      var eid = params.station && ids.indexOf(params.station) >= 0 ? params.station : selected[line] && ids.indexOf(selected[line]) >= 0 ? selected[line] : ids[0];
      selected[line] = eid;
      var E = ctx.p('Extruder' + eid) + '/', B = E + 'Conveying/';
      var comps = compsOf(B);

      var main = el('div', { cls: 'card cv-main' });
      /* station tabs = line summary */
      var tabs = el('div', { cls: 'cv-tabs' + (ids.length > 7 ? ' many' : '') });
      var tabEls = ids.map(function (id) {
        var dot = el('i', { cls: 'cv-dot' }), txt = el('span', { cls: 'cv-tt' });
        var t = el('button', { cls: 'cv-tab' + (id === eid ? ' sel' : ''), title: 'Station ' + id, onclick: function () { HMI.App.navigate('conveyor', { station: id }); } }, [el('b', { text: id }), dot, txt]);
        tabs.appendChild(t);
        return { id: id, dot: dot, txt: txt };
      });
      tabs.appendChild(el('span', { cls: 'cv-tcap', text: 'Station ' + eid + ' · vacuum conveying · ' + comps.length + ' component' + (comps.length === 1 ? '' : 's') }));
      ctx.every(1000, function () {
        tabEls.forEach(function (t) {
          var info = stationInfo(ctx.p('Extruder' + t.id) + '/Conveying/');
          t.dot.className = 'cv-dot ' + info.dot; t.txt.textContent = info.text;
        });
      });
      main.appendChild(tabs);
      var fig = el('div', { cls: 'cv-fig' });
      fig.appendChild(figure(ctx, E, B, comps, eid));
      main.appendChild(fig);
      main.appendChild(compCards(ctx, E, B, comps));

      var side = el('div', { cls: 'cv-sidecol' }, [vacuumCard(ctx, E, B, eid), filterCard(ctx, E, B), timingCard(ctx, E, B)]);
      wrap.appendChild(el('div', { cls: 'cv-grid' }, [main, side]));
      view.appendChild(wrap);
    },
    footer: function (ctx) {
      var p = ctx.p;
      return {
        tabs: [{ label: 'Vacuum conveyor', active: true }],
        keys: TPL.lineKeys(ctx).concat([
          TPL.modeKey(ctx, 'Thickness ctrl', p('HaulOff/Mode'), 'AUTO', 'MAN'),
          TPL.modeKey(ctx, 'Width ctrl', p('Bubble/WidthCtrl_Mode'), 'AUTO', 'MAN'),
          TPL.modeKey(ctx, 'Frost line ctrl', p('Cooling/FLH_Mode'), 'AUTO', 'MAN'),
          TPL.modeKey(ctx, 'Profile ctrl', p('Gauge/ProfileCtrl_Mode'), 'AUTO', 'OFF')
        ])
      };
    }
  });
  HMI.Conveyor = { stationInfo: stationInfo, names: NAMES };
})(window);
