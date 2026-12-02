/* =============================================================================
 * winder.js  -  Haul-off & Winder screen
 *
 * Perspective: view "Screens/HaulOffWinder"  params: lineId
 *   Summary bar          Labels
 *   Haul-off card        speed control mode, speed, nip, nip pressure       (Templates/HaulOffPanel)
 *   Oscillation/frame    oscillation, air turning bars, layflat guides, side gusset
 *   Treater card         corona treater (only if Config/Has_Treater)
 *   Figure (front view)  SVG drawing: bubble, collapsing frame, guides, gusset boards, nip,
 *                        oscillation dial, air turning bars, treater, contact roller,
 *                        winding stations 1/2; every part opens a faceplate popup
 *   Winder card          winding mode, roll length vs target, roll diameter, tension, taper,
 *                        contact pressure or gap
 *   Roll change card     step indicator (Winder/Seq_Step), automatic change, manual change
 *   Core and counter     core data, magazine, roll counters, last roll
 * Published facts: MULTINIP oscillating haul-off with carbon fiber rollers and two
 * air turning bars; FILMATIC S/T/N winder data (RESEARCH.md S3). Sequence steps,
 * taper, gap/contact modes and all values are assumptions (generic two-station winder).
 * ========================================================================== */
(function (g) {
  'use strict';
  var HMI = g.HMI, T = HMI.Tags, UI = HMI.UI, TPL = HMI.Templates, SYM = HMI.Symbols, el = UI.el, S = UI.svg;

  function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }
  function item(k, v) { return el('div', { cls: 'sum-item' }, [el('span', { cls: 'k', text: k }), el('span', { cls: 'v' }, v)]); }
  function kvRow(kv, k, v) { kv.appendChild(el('span', { cls: 'k', text: k })); kv.appendChild(el('span', { cls: 'v' }, v)); }
  function pair(ctx, pv, sp, opts) { return el('span', null, [UI.val(ctx, pv), '  ', UI.sp(ctx, sp, opts)]); }
  function onOff(ctx, path, offTxt, onTxt, confirm) {
    return UI.seg(ctx, path, [{ v: false, label: offTxt || 'Off' }, { v: true, label: onTxt || 'On' }], confirm ? { confirm: confirm } : null);
  }
  var STEPS = ['Winding', 'Accelerate new core', 'Move to transfer position', 'Cut and transfer', 'Wind-on new core', 'Unload full roll', 'Load new core'];

  /* ------------------------------------------------------- shared panels -- */
  // Each panel is used in a card on the screen and in the faceplate popup of the figure part.
  function haulOffKv(ctx) {
    var p = ctx.p, auto = function () { return T.value(p('HaulOff/Mode')) === 1; };
    var kv = el('div', { cls: 'kv cool-kv' });
    kvRow(kv, 'Speed control', UI.seg(ctx, p('HaulOff/Mode'), [{ v: 0, label: 'Manual speed' }, { v: 1, label: 'Auto thickness' }]));
    kvRow(kv, 'Haul-off speed', pair(ctx, p('HaulOff/Speed_PV'), p('HaulOff/Speed_SP'), { readOnly: auto, readOnlyPaths: [p('HaulOff/Mode')],
      readOnlyMsg: 'Speed is set by thickness control (AUTO). Switch to Manual speed to enter it.' }));
    kvRow(kv, 'Thickness', pair(ctx, p('Gauge/Thickness_PV'), p('Gauge/Thickness_SP')));
    kvRow(kv, 'Nip', onOff(ctx, p('HaulOff/Nip_Cmd'), 'Open', 'Close', function (v) {
      return !v && T.value(p('Status/State')) >= 3 ? 'Open the nip while the line is running? The bubble will lose its air and collapse.' : null;
    }));
    kvRow(kv, 'Nip pressure', pair(ctx, p('HaulOff/NipPressure_PV'), p('HaulOff/NipPressure_SP')));
    kvRow(kv, 'Haul-off speed reserve', UI.val(ctx, p('Status/Reserve_HaulOff_Pct')));
    return kv;
  }
  function frameKv(ctx) {
    var p = ctx.p, kv = el('div', { cls: 'kv cool-kv' });
    var gAuto = function () { return T.value(p('HaulOff/Guide_Mode')) === 1; };
    if (T.value(p('Config/Has_Oscillation'))) {
      kvRow(kv, 'Oscillation', onOff(ctx, p('HaulOff/Oscillation_On')));
      kvRow(kv, 'Angle / cycle time', el('span', null, [UI.val(ctx, p('HaulOff/Osc_Angle_PV')), '  ', UI.sp(ctx, p('HaulOff/Osc_Cycle_SP'))]));
    }
    kvRow(kv, 'Air turning bars', onOff(ctx, p('HaulOff/TurnBarAir_On')));
    kvRow(kv, 'Layflat guides', UI.seg(ctx, p('HaulOff/Guide_Mode'), [{ v: 0, label: 'Manual' }, { v: 1, label: 'Follow layflat' }]));
    kvRow(kv, 'Guide width', pair(ctx, p('HaulOff/GuideWidth_PV'), p('HaulOff/GuideWidth_SP'), { readOnly: gAuto, readOnlyPaths: [p('HaulOff/Guide_Mode')],
      readOnlyMsg: 'Guides follow the layflat setpoint. Switch to Manual to enter a width.' }));
    kvRow(kv, 'Layflat width', pair(ctx, p('Bubble/Layflat_PV'), p('Bubble/Layflat_SP')));
    if (T.value(p('Config/Has_Gusset'))) {
      kvRow(kv, 'Side gusset boards', onOff(ctx, p('HaulOff/Gusset_On'), 'Out', 'In'));
      kvRow(kv, 'Gusset depth', pair(ctx, p('HaulOff/GussetDepth_PV'), p('HaulOff/GussetDepth_SP')));
    }
    return kv;
  }
  function treaterKv(ctx) {
    var p = ctx.p, kv = el('div', { cls: 'kv cool-kv' });
    if (!T.value(p('Config/Has_Treater'))) { kv.appendChild(el('span', { cls: 'dim', text: 'This line has no corona treater.' })); return kv; }
    kvRow(kv, 'Treater', onOff(ctx, p('Treater/On_Cmd')));
    kvRow(kv, 'Treated side', UI.seg(ctx, p('Treater/Sides'), [{ v: 1, label: 'Outside' }, { v: 2, label: 'Inside' }, { v: 3, label: 'Both' }]));
    kvRow(kv, 'Power', pair(ctx, p('Treater/Power_PV'), p('Treater/Power_SP')));
    kvRow(kv, 'Treatment density', UI.val(ctx, p('Treater/Density_PV')));
    var ex = el('span');
    ctx.on(p('Treater/Exhaust_OK'), function (t) { ex.textContent = t.value ? 'running' : 'FAULT'; ex.style.color = t.value ? 'var(--c-ok)' : 'var(--c-alm-high)'; });
    kvRow(kv, 'Ozone exhaust', ex);
    return kv;
  }
  function winderKv(ctx) {
    var p = ctx.p, kv = el('div', { cls: 'kv cool-kv' });
    var mode = function () { return T.value(p('Winder/WindMode')); };
    kvRow(kv, 'Winding mode', UI.seg(ctx, p('Winder/WindMode'), [{ v: 0, label: 'Contact' }, { v: 1, label: 'Gap' }, { v: 2, label: 'Center' }]));
    kvRow(kv, 'Web tension', pair(ctx, p('Winder/Tension_PV'), p('Winder/Tension_SP')));
    kvRow(kv, 'Taper / tension at Ø', el('span', null, [UI.sp(ctx, p('Winder/Taper_Pct')), '  ', UI.val(ctx, p('Winder/TensionEff_SP'))]));
    kvRow(kv, 'Contact pressure', pair(ctx, p('Winder/Contact_PV'), p('Winder/Contact_Pct'), { readOnly: function () { return mode() !== 0; },
      readOnlyPaths: [p('Winder/WindMode')], readOnlyMsg: 'Contact pressure applies in Contact mode only.' }));
    kvRow(kv, 'Winding gap', pair(ctx, p('Winder/Gap_PV'), p('Winder/Gap_SP'), { readOnly: function () { return mode() !== 1; },
      readOnlyPaths: [p('Winder/WindMode')], readOnlyMsg: 'The gap applies in Gap mode only.' }));
    return kv;
  }
  function progress(ctx, label, pv, max, fmt) {
    var txt = el('span', { cls: 'num' }), bar = UI.bar(ctx, pv, max, 'ok');
    ctx.watch([pv, max], function () { txt.textContent = fmt(T.value(pv, 0), T.value(max, 0)); });
    return el('div', { cls: 'wprog' }, [el('div', { cls: 'wprog-h' }, [el('span', { cls: 'k', text: label }), txt]), bar]);
  }
  function rollKv(ctx) {
    var p = ctx.p, b = el('div');
    var n0 = function (x) { return Math.round(x).toLocaleString('en-US'); };
    b.appendChild(progress(ctx, 'Roll length / target', p('Winder/RollLength_PV'), p('Winder/RollLength_SP'), function (v, m) { return n0(v) + ' / ' + n0(m) + ' m'; }));
    b.appendChild(progress(ctx, 'Roll diameter / max', p('Winder/RollDia_PV'), p('Config/WinderMaxDia_mm'), function (v, m) { return n0(v) + ' / ' + n0(m) + ' mm'; }));
    var kv = el('div', { cls: 'kv cool-kv', style: { marginTop: '6px' } });
    kvRow(kv, 'Roll length setpoint', UI.sp(ctx, p('Winder/RollLength_SP')));
    kvRow(kv, 'Roll weight (calculated)', UI.val(ctx, p('Winder/RollWeight_PV')));
    kvRow(kv, 'Roll / batch', el('span', null, [UI.val(ctx, p('Winder/Roll_No'), { unit: false }), '  ', UI.batchLink(ctx)]));
    b.appendChild(kv);
    return b;
  }
  function stationKv(ctx, n) {
    var p = ctx.p, P = p('Winder/Station' + n), kv = el('div', { cls: 'kv cool-kv' });
    kvRow(kv, 'State', UI.val(ctx, P + '/State'));
    kvRow(kv, 'Roll length', UI.val(ctx, P + '/RollLength_PV'));
    kvRow(kv, 'Roll diameter', UI.val(ctx, P + '/RollDia_PV'));
    var act = el('span');
    ctx.on(p('Winder/ActiveStation'), function (t) { act.textContent = t.value === n ? 'yes' : 'no'; });
    kvRow(kv, 'Active station', act);
    return kv;
  }
  function stepper(ctx) {
    var p = ctx.p, list = el('div', { cls: 'wsteps' });
    var rows = STEPS.map(function (s, i) {
      var r = el('div', { cls: 'wstep' }, [el('span', { cls: 'n', text: String(i) }), el('span', { cls: 't', text: s })]);
      list.appendChild(r); return r;
    });
    ctx.on(p('Winder/Seq_Step'), function (t) {
      var k = t.value;
      rows.forEach(function (r, i) {
        r.className = 'wstep' + (i === k ? ' active' : k > 0 && i > 0 && i < k ? ' done' : '');
      });
    });
    return list;
  }
  function sequenceBody(ctx) {
    var p = ctx.p, b = el('div');
    var head = el('div', { cls: 'wseq-h' });
    var stepT = el('span', { cls: 'num' });
    ctx.on(p('Winder/Seq_Step'), function (t) { stepT.textContent = t.value ? 'Step ' + t.value + ' of 6' : 'No change running'; });
    head.appendChild(stepT);
    var ttc = el('span', { cls: 'dim' });
    ctx.watch([p('Winder/TimeToChange_s'), p('Winder/Seq_Auto'), p('Winder/Seq_Step')], function () {
      var s = T.value(p('Winder/TimeToChange_s'), 0);
      ttc.textContent = T.value(p('Winder/Seq_Step')) ? '' : (T.value(p('Winder/Seq_Auto')) ? 'next change in ' : 'target reached in ') +
        Math.floor(s / 60) + ' min ' + ('0' + (s % 60)).slice(-2) + ' s';
    });
    head.appendChild(ttc);
    b.appendChild(head);
    b.appendChild(stepper(ctx));
    var kv = el('div', { cls: 'kv cool-kv', style: { marginTop: '8px' } });
    kvRow(kv, 'Automatic change at length', onOff(ctx, p('Winder/Seq_Auto')));
    var btn = el('button', { cls: 'btn', text: 'Roll change now', onclick: function () {
      if (!HMI.Security.canWrite(1)) { UI.toast('Requires user level 1 (Operator)', true); return; }
      if (T.value(p('Winder/Seq_Step'))) { UI.toast('A roll change is already running', true); return; }
      UI.confirm('Roll change', 'Start a roll change now? The current roll is cut at ' + Math.round(T.value(p('Winder/RollLength_PV'))) + ' m.', function () { UI.writeTag(p('Winder/RollChange_Cmd'), true); }, 'Start roll change');
    } });
    kvRow(kv, 'Manual roll change', btn);
    b.appendChild(kv);
    return b;
  }
  function coreKv(ctx) {
    var p = ctx.p, kv = el('div', { cls: 'kv cool-kv' });
    kvRow(kv, 'Core ID / OD', el('span', null, [UI.sp(ctx, p('Winder/CoreID_mm')), ' ', UI.sp(ctx, p('Winder/CoreOD_mm'))]));
    kvRow(kv, 'Core length', UI.sp(ctx, p('Winder/CoreLength_mm')));
    kvRow(kv, 'Core type', UI.val(ctx, p('Winder/CoreType'), { unit: false }));
    var mag = el('button', { cls: 'btn', text: 'Magazine refilled', style: { height: '30px', padding: '0 10px', fontSize: '12px' }, onclick: function () {
      UI.confirm('Core magazine', 'Confirm that the core magazine is full (12 cores)?', function () { UI.writeTag(p('Winder/CoreMagazine'), 12); });
    } });
    kvRow(kv, 'Cores in magazine', el('span', null, [UI.val(ctx, p('Winder/CoreMagazine')), ' ', mag]));
    return kv;
  }
  function counterKv(ctx) {
    var p = ctx.p, kv = el('div', { cls: 'kv cool-kv' });
    kvRow(kv, 'Rolls this order', UI.val(ctx, p('Order/Rolls')));
    var rst = el('button', { cls: 'btn', text: 'Reset', style: { height: '30px', padding: '0 10px', fontSize: '12px' }, onclick: function () {
      if (!HMI.Security.canWrite(2)) { UI.toast('Requires user level 2 (Shift lead)', true); return; }
      UI.confirm('Roll counter', 'Reset the roll counter to 0? The order roll count is not changed.', function () { UI.writeTag(p('Winder/CounterReset_Cmd'), true); }, 'Reset');
    } });
    kvRow(kv, 'Roll counter', el('span', null, [UI.val(ctx, p('Winder/RollCounter')), ' ', rst]));
    kvRow(kv, 'Last roll length', UI.val(ctx, p('Winder/LastRoll_m')));
    kvRow(kv, 'Last roll Ø / weight', el('span', null, [UI.val(ctx, p('Winder/LastRoll_Dia_mm')), '  ', UI.val(ctx, p('Winder/LastRoll_kg'))]));
    return kv;
  }

  /* --------------------------------------------------- faceplate popups -- */
  function trendBox(ctx, pv, sp, label) {
    return el('div', { cls: 'wpop-trend' }, [el('div', { cls: 'dim', style: { fontSize: '11px' }, text: label + ', last 10 min' }),
      UI.trend(ctx, [{ path: pv }], { seconds: 600, refPaths: sp ? [{ path: sp }] : [], minSpan: 2, h: 130 })]);
  }
  function faceplate(title, view, build) {
    UI.popup({ title: title, cls: 'wpop', body: function (b, ctx) { b.setAttribute('data-view', view); build(b, ctx); } });
  }
  var POP = {
    haulOff: function () { faceplate('Haul-off and nip', 'Popups/HaulOff', function (b, ctx) { b.appendChild(haulOffKv(ctx)); b.appendChild(trendBox(ctx, ctx.p('HaulOff/Speed_PV'), ctx.p('HaulOff/Speed_SP'), 'Haul-off speed')); }); },
    frame: function () { faceplate('Oscillation, frame and guides', 'Popups/HaulOffFrame', function (b, ctx) { b.appendChild(frameKv(ctx)); b.appendChild(trendBox(ctx, ctx.p('Bubble/Layflat_PV'), ctx.p('Bubble/Layflat_SP'), 'Layflat width')); }); },
    treater: function () { faceplate('Corona treater', 'Popups/Treater', function (b, ctx) { b.appendChild(treaterKv(ctx)); if (T.value(ctx.p('Config/Has_Treater'))) b.appendChild(trendBox(ctx, ctx.p('Treater/Power_PV'), ctx.p('Treater/Power_SP'), 'Treater power')); }); },
    contact: function () { faceplate('Winder: tension and contact roller', 'Popups/WinderTension', function (b, ctx) { b.appendChild(winderKv(ctx)); b.appendChild(trendBox(ctx, ctx.p('Winder/Tension_PV'), ctx.p('Winder/TensionEff_SP'), 'Web tension')); }); },
    station: function (n) { faceplate('Winding station ' + n, 'Popups/WinderStation', function (b, ctx) { b.appendChild(stationKv(ctx, n)); b.appendChild(el('div', { cls: 'wpop-sep' })); b.appendChild(rollKv(ctx)); }); },
    sequence: function () { faceplate('Roll change', 'Popups/RollChange', function (b, ctx) { b.appendChild(sequenceBody(ctx)); }); }
  };

  /* ------------------------------------------------------------- figure -- */
  function figureCard(ctx) {
    var p = ctx.p;
    var card = el('div', { cls: 'card cfig' }, el('div', { cls: 'card-h' }, ['Haul-off, treater and winder', el('span', { cls: 'right', text: 'front view, schematic · tap a part' })]));
    var W = 600, H = 640, CX = 190;
    var svg = S('svg', { viewBox: '0 0 ' + W + ' ' + H, preserveAspectRatio: 'xMidYMid meet', cls: 'cfig-svg' });
    card.appendChild(svg);
    var maxLF = T.value(p('Config/MaxLayflat_mm'), 3000), K = 300 / maxLF;     // px per mm across the nip
    var hasOsc = T.value(p('Config/Has_Oscillation')), hasGus = T.value(p('Config/Has_Gusset')), hasTr = T.value(p('Config/Has_Treater'));
    var Y_NIP = 150, Y_FRAME = 340, Y_AR = 600;
    var TX = 566;                                   // film path x on the right side

    // static film path: nip -> turning bars -> treater -> spreader
    S('path', { d: 'M' + CX + ' ' + (Y_NIP - 10) + ' V46 H' + TX + ' V300', cls: 'film' }, svg);

    /* oscillating haul-off + air turning bars (click -> frame popup) */
    var og = S('g', { cls: 'svg-hit', onclick: POP.frame }, svg);
    SYM.hit(og, 14, 10, 150, 108);
    S('rect', { x: CX - 26, y: 38, width: 52, height: 14, rx: 7, cls: 'eq' }, og);
    S('rect', { x: TX - 26, y: 38, width: 52, height: 14, rx: 7, cls: 'eq' }, og);
    var airDots = S('g', null, og);
    ctx.on(p('HaulOff/TurnBarAir_On'), function (t) {
      UI.clear(airDots);
      if (!t.value) return;
      [CX, TX].forEach(function (x) { for (var i = -2; i <= 2; i++) S('circle', { cx: x + i * 8, cy: 58, r: 1.6, fill: 'var(--c-info)' }, airDots); });
    });
    SYM.label(og, 24, 30, hasOsc ? 'OSCILLATION' : 'TURNING BARS', 'svg-hdr');
    if (hasOsc) {
      var DX = 60, DY = 78, DR = 26;
      S('circle', { cx: DX, cy: DY, r: DR, fill: 'none', stroke: 'var(--c-equip)', 'stroke-width': 1.5 }, og);
      S('line', { x1: DX, y1: DY - DR - 3, x2: DX, y2: DY - DR + 4, stroke: 'var(--c-equip)' }, og);
      var needle = S('line', { x1: DX, y1: DY, x2: DX, y2: DY - DR + 3, stroke: 'var(--c-pv-line)', 'stroke-width': 2.5, 'stroke-linecap': 'round' }, og);
      S('circle', { cx: DX, cy: DY, r: 3, fill: 'var(--c-pv-line)' }, og);
      ctx.on(p('HaulOff/Osc_Angle_PV'), function (t) { needle.setAttribute('transform', 'rotate(' + (t.value || 0) + ' ' + DX + ' ' + DY + ')'); });
      SYM.val(ctx, og, 96, 74, p('HaulOff/Osc_Angle_PV'), 'svg-val-s');
      var oscT = SYM.label(og, 96, 96, '');
      ctx.on(p('HaulOff/Oscillation_On'), function (t) { oscT.textContent = t.value ? 'on' : 'off'; oscT.setAttribute('fill', t.value ? 'var(--c-auto)' : 'var(--c-manual)'); });
    } else {
      SYM.label(og, 24, 74, 'fixed haul-off');
    }

    /* bubble, collapsing frame, guides, gusset (dynamic) */
    var fg = S('g', { cls: 'svg-hit', onclick: POP.frame }, svg);
    SYM.hit(fg, CX - 160, Y_NIP + 22, 320, Y_AR - Y_NIP - 22);
    var dyn = S('g', null, fg);
    var drawFrame = function () {
      UI.clear(dyn);
      var lf = T.value(p('Bubble/Layflat_PV'), 0), lfs = T.value(p('Bubble/Layflat_SP'), 0);
      var up = lf > 50, half = clamp((up ? lf : lfs) * K / 2, 20, 150);
      var bubR = half * 2 / Math.PI;                       // tube circumference = 2 x layflat
      var gw = clamp(T.value(p('HaulOff/GuideWidth_PV'), 0) * K / 2, 20, 158);
      var gd = hasGus ? T.value(p('HaulOff/GussetDepth_PV'), 0) * K : 0;
      // collapsing frame slats (front view: widens from bubble diameter to layflat width)
      S('path', { d: 'M' + (CX - bubR - 10) + ' ' + Y_FRAME + ' L' + (CX - half - 10) + ' ' + (Y_NIP + 30) + ' M' + (CX + bubR + 10) + ' ' + Y_FRAME + ' L' + (CX + half + 10) + ' ' + (Y_NIP + 30), cls: 'eq-line' }, dyn);
      for (var k = 1; k < 5; k++) {
        var f = k / 5, yy = Y_FRAME - (Y_FRAME - Y_NIP - 30) * f, xx = bubR + (half - bubR) * f + 10;
        S('line', { x1: CX - xx, y1: yy, x2: CX - xx + 10, y2: yy, cls: 'eq-line' }, dyn);
        S('line', { x1: CX + xx, y1: yy, x2: CX + xx - 10, y2: yy, cls: 'eq-line' }, dyn);
      }
      if (up) {
        var stroke = T.value(p('Bubble/Break')) ? 'var(--c-alm-critical)' : 'var(--c-film)';
        S('path', { d: 'M' + (CX - bubR) + ' ' + Y_AR + ' V' + Y_FRAME + ' L' + (CX - half + gd) + ' ' + (Y_NIP + 12) + ' H' + (CX + half - gd) + ' L' + (CX + bubR) + ' ' + Y_FRAME + ' V' + Y_AR,
          fill: 'rgba(201,214,226,0.06)', stroke: stroke, 'stroke-width': 2 }, dyn);
      } else {
        SYM.label(dyn, CX, 470, 'no bubble', 'svg-lbl', 'middle');
      }
      // layflat guides just below the nip, at the film edges
      [-1, 1].forEach(function (sg) {
        S('rect', { x: CX + sg * gw - (sg < 0 ? 8 : 0), y: Y_NIP + 22, width: 8, height: 44, rx: 2, fill: 'var(--c-equip-fill)', stroke: 'var(--c-info)', 'stroke-width': 1.5 }, dyn);
      });
      if (hasGus) {
        var on = T.value(p('HaulOff/Gusset_On'));
        [-1, 1].forEach(function (sg) {
          var x0 = CX + sg * (half + 30), x1 = CX + sg * (half + 30 - 26 - gd);
          S('path', { d: 'M' + x0 + ' 236 L' + x1 + ' 258 L' + x0 + ' 280 Z', fill: on ? 'rgba(88,166,224,0.25)' : 'none', stroke: 'var(--c-equip)', 'stroke-width': 1.5 }, dyn);
        });
      }
    };
    ctx.watch([p('Bubble/Layflat_PV'), p('Bubble/Layflat_SP'), p('HaulOff/GuideWidth_PV'), p('HaulOff/GussetDepth_PV'), p('HaulOff/Gusset_On'), p('Bubble/Break')], drawFrame);
    SYM.label(fg, 24, 380, 'GUIDES', 'svg-hdr');
    SYM.mode(ctx, fg, 24, 402, p('HaulOff/Guide_Mode'), ['MAN', 'FOLLOW']);
    SYM.val(ctx, fg, 24, 424, p('HaulOff/GuideWidth_PV'), 'svg-val-s');
    SYM.label(fg, 24, 470, 'LAYFLAT', 'svg-hdr');
    SYM.val(ctx, fg, 24, 494, p('Bubble/Layflat_PV'));
    SYM.sp(ctx, fg, 24, 524, 100, p('Bubble/Layflat_SP'));
    if (hasGus) {
      SYM.label(fg, 24, 560, 'GUSSET', 'svg-hdr');
      SYM.val(ctx, fg, 24, 582, p('HaulOff/GussetDepth_PV'), 'svg-val-s');
    }

    /* nip rolls (click -> haul-off popup) */
    var ng = S('g', { cls: 'svg-hit', onclick: POP.haulOff }, svg);
    SYM.hit(ng, CX - 164, Y_NIP - 30, 328, 50);
    S('rect', { x: CX - 156, y: Y_NIP - 22, width: 312, height: 14, rx: 7, cls: 'eq' }, ng);
    S('rect', { x: CX - 156, y: Y_NIP - 6, width: 312, height: 14, rx: 7, cls: 'eq' }, ng);
    var nipFilm = S('rect', { y: Y_NIP - 6, height: 14, fill: 'rgba(201,214,226,0.35)' }, ng);
    var nipLbl = S('text', { x: CX, y: Y_NIP + 4, cls: 'svg-lbl', 'text-anchor': 'middle' }, ng);
    ctx.watch([p('Bubble/Layflat_PV'), p('HaulOff/NipClosed')], function () {
      var half = clamp(T.value(p('Bubble/Layflat_PV'), 0) * K / 2, 0, 156);
      nipFilm.setAttribute('x', CX - half); nipFilm.setAttribute('width', 2 * half);
      nipLbl.textContent = T.value(p('HaulOff/NipClosed')) ? 'NIP CLOSED' : 'NIP OPEN';
      nipLbl.setAttribute('fill', T.value(p('HaulOff/NipClosed')) ? 'var(--c-text)' : 'var(--c-manual)');
    });
    var hg = S('g', { cls: 'svg-hit', onclick: POP.haulOff }, svg);
    SYM.hit(hg, 200, 62, 200, 60);
    SYM.label(hg, 214, 86, 'HAUL-OFF', 'svg-hdr');
    SYM.val(ctx, hg, 292, 86, p('HaulOff/Speed_PV'), 'svg-val-s');
    SYM.mode(ctx, hg, 214, 110, p('HaulOff/Mode'), ['MAN SPEED', 'AUTO THICKNESS']);

    /* corona treater (click -> treater popup) */
    var tg = S('g', { cls: 'svg-hit', onclick: POP.treater }, svg);
    SYM.hit(tg, 410, 120, 186, 96);
    if (hasTr) {
      S('rect', { x: TX - 30, y: 136, width: 60, height: 64, rx: 3, cls: 'eq' }, tg);
      var arc = S('g', null, tg);
      ctx.on(p('Treater/Power_PV'), function (t) {
        UI.clear(arc);
        if (t.value > 0.1) for (var i = 0; i < 3; i++) S('path', { d: 'M' + (TX - 22) + ' ' + (150 + i * 16) + ' l6 -5 l6 5 l6 -5', fill: 'none', stroke: 'var(--c-info)', 'stroke-width': 1.5 }, arc);
      });
      SYM.label(tg, TX - 40, 150, 'CORONA', 'svg-hdr', 'end');
      SYM.val(ctx, tg, TX - 40, 172, p('Treater/Power_PV'), 'svg-val-s', 'end');
      SYM.val(ctx, tg, TX - 40, 194, p('Treater/Density_PV'), 'svg-lbl', 'end');
    } else {
      SYM.label(tg, TX - 12, 172, 'no treater', 'svg-lbl', 'end');
    }
    S('circle', { cx: TX, cy: 300, r: 10, cls: 'eq' }, svg);           // spreader roll

    /* winder: stations + contact roller (dynamic) */
    var S1 = 400, S2 = 520, SY = 516, RMAX = 58;
    var maxDia = T.value(p('Config/WinderMaxDia_mm'), 1500);
    var rOf = function (d) { return 6 + (RMAX - 6) * clamp(d / maxDia, 0, 1); };
    var wdyn = S('g', null, svg);
    var cg = S('g', { cls: 'svg-hit', onclick: POP.contact }, svg);
    var cHit = SYM.hit(cg, 0, 0, 56, 52);
    var cRoll = S('circle', { r: 12, cls: 'eq' }, cg);
    var st1 = S('g', { cls: 'svg-hit', onclick: function () { POP.station(1); } }, svg);
    var st2 = S('g', { cls: 'svg-hit', onclick: function () { POP.station(2); } }, svg);
    SYM.hit(st1, S1 - 60, SY - 64, 120, 128); SYM.hit(st2, S2 - 60, SY - 64, 120, 128);
    var r1 = S('g', null, st1), r2 = S('g', null, st2);
    svg.appendChild(cg);          // contact roller above the stations: its 40 px area wins (D-60)
    var drawWinder = function () {
      UI.clear(wdyn); UI.clear(r1); UI.clear(r2);
      var act = T.value(p('Winder/ActiveStation'), 1), step = T.value(p('Winder/Seq_Step'), 0);
      [[1, S1, r1], [2, S2, r2]].forEach(function (s) {
        var P = p('Winder/Station' + s[0]), state = T.value(P + '/State'), d = T.value(P + '/RollDia_PV', 0);
        var r = state === 0 ? 0 : rOf(d);
        S('circle', { cx: s[1], cy: SY, r: 5, cls: 'eq' }, s[2]);
        if (r) S('circle', { cx: s[1], cy: SY, r: r, fill: state === 3 ? 'rgba(201,214,226,0.22)' : 'rgba(201,214,226,0.12)',
          stroke: state === 3 ? 'var(--c-film)' : 'var(--c-equip)', 'stroke-width': 1.5, 'stroke-dasharray': state === 2 ? '4 3' : null }, s[2]);
        SYM.label(s[2], s[1], SY + 82, 'STATION ' + s[0], 'svg-hdr', 'middle');
        var stT = SYM.label(s[2], s[1], SY + 102, T.format(P + '/State'), 'svg-lbl', 'middle');
        if (state === 3) stT.setAttribute('fill', 'var(--c-auto)');
      });
      var ax = act === 2 ? S2 : S1, ra = rOf(T.value(p('Winder/RollDia_PV'), 0));
      var cx = ax, cy = SY - ra - 13;
      cRoll.setAttribute('cx', cx); cRoll.setAttribute('cy', cy);
      cHit.setAttribute('x', cx - 28); cHit.setAttribute('y', cy - 26);
      S('path', { d: 'M' + TX + ' 310 L' + (cx - 12) + ' ' + cy + ' A12 12 0 0 0 ' + cx + ' ' + (cy + 12), fill: 'none', cls: 'film' }, wdyn);
      if (step === 3) S('line', { x1: (S1 + S2) / 2, y1: SY - 70, x2: (S1 + S2) / 2, y2: SY + 20, stroke: 'var(--c-alm-high)', 'stroke-width': 3 }, wdyn);
      if (step === 3) SYM.label(wdyn, (S1 + S2) / 2, SY - 76, 'CUT', 'svg-hdr', 'middle').setAttribute('fill', 'var(--c-alm-high)');
    };
    ctx.watch([p('Winder/ActiveStation'), p('Winder/RollDia_PV'), p('Winder/Seq_Step'), p('Winder/Station1/State'), p('Winder/Station2/State'),
      p('Winder/Station1/RollDia_PV'), p('Winder/Station2/RollDia_PV')], drawWinder);

    /* winder labels (click -> contact / tension popup) */
    var wl = S('g', { cls: 'svg-hit', onclick: POP.contact }, svg);
    SYM.hit(wl, 300, 330, 120, 112);
    SYM.label(wl, 310, 352, 'WINDER', 'svg-hdr');
    SYM.val(ctx, wl, 310, 376, p('Winder/Speed_PV'), 'svg-val-s');
    SYM.label(wl, 310, 400, 'Tension');
    SYM.val(ctx, wl, 310, 422, p('Winder/Tension_PV'), 'svg-val-s');

    /* roll change step text (click -> roll change popup) */
    var sg = S('g', { cls: 'svg-hit', onclick: POP.sequence }, svg);
    SYM.hit(sg, 346, 226, 196, 50);
    SYM.label(sg, 356, 244, 'ROLL CHANGE', 'svg-hdr');
    var stepTxt = SYM.label(sg, 356, 264, '', 'svg-lbl');
    ctx.on(p('Winder/Seq_Step'), function (t) {
      stepTxt.textContent = t.value ? 'Step ' + t.value + ': ' + STEPS[t.value] : 'winding, no change running';
      stepTxt.setAttribute('fill', t.value ? 'var(--c-manual)' : 'var(--c-text-dim)');
    });
    return card;
  }

  /* ------------------------------------------------------------ summary -- */
  function summary(ctx) {
    var p = ctx.p;
    var len = el('span', { cls: 'num' });
    ctx.watch([p('Winder/RollLength_PV'), p('Winder/RollLength_SP')], function () {
      len.textContent = Math.round(T.value(p('Winder/RollLength_PV'), 0)).toLocaleString('en-US') + ' / ' + Math.round(T.value(p('Winder/RollLength_SP'), 0)).toLocaleString('en-US') + ' m';
    });
    return el('div', { cls: 'card sumbar' }, [
      item('Line state', UI.val(ctx, p('Status/State'))),
      item('Haul-off speed', UI.val(ctx, p('HaulOff/Speed_PV'))),
      item('Speed control', UI.val(ctx, p('HaulOff/Mode'))),
      item('Layflat', UI.val(ctx, p('Bubble/Layflat_PV'))),
      item('Winder speed', UI.val(ctx, p('Winder/Speed_PV'))),
      item('Active station', UI.val(ctx, p('Winder/ActiveStation'))),
      item('Roll length / target', len),
      item('Web tension', UI.val(ctx, p('Winder/Tension_PV'))),
      item('Rolls (order)', UI.val(ctx, p('Order/Rolls'))),
      item('Batch (current roll)', UI.batchLink(ctx))
    ]);
  }

  function card(title, right, body, onclick) {
    var c = el('div', { cls: 'card' + (onclick ? ' clickable' : '') }, el('div', { cls: 'card-h' }, [title, el('span', { cls: 'right' }, right || [])]));
    c.appendChild(el('div', { cls: 'card-b' }, body));
    return c;
  }

  /* -------------------------------------------------------------- screen -- */
  HMI.Screens.register({
    id: 'winder',
    title: 'Haul-off, treater and winder',
    nav: { label: 'Haul-off & Winder', icon: 'winder' },
    view: 'Screens/HaulOffWinder',
    render: function (view, ctx) {
      var p = ctx.p;
      var wrap = el('div', { cls: 'scr' });
      wrap.appendChild(summary(ctx));
      wrap.appendChild(el('div', { cls: 'cool wnd' }, [
        el('div', { cls: 'col' }, [
          card('Haul-off', [UI.modeChip(ctx, p('HaulOff/Mode'))], haulOffKv(ctx)),
          card('Oscillation, frame and guides', [], frameKv(ctx)),
          card('Corona treater', [], treaterKv(ctx))
        ]),
        el('div', { cls: 'col' }, figureCard(ctx)),
        el('div', { cls: 'col' }, [
          card('Winder', [UI.val(ctx, p('Config/WinderType'), { unit: false, cls: 'dim' })], [rollKv(ctx), el('div', { cls: 'wpop-sep' }), winderKv(ctx)]),
          card('Roll change', [], sequenceBody(ctx)),
          card('Cores and roll counter', [], [coreKv(ctx), el('div', { cls: 'wpop-sep' }), counterKv(ctx)])
        ])
      ]));
      view.appendChild(wrap);
    },
    footer: function (ctx) {
      var p = ctx.p;
      var keys = [
        TPL.modeKey(ctx, 'Thickness ctrl', p('HaulOff/Mode'), 'AUTO', 'MAN'),
        UI.fkey(ctx, { label: 'Nip', path: p('HaulOff/Nip_Cmd'), watch: [p('HaulOff/NipClosed')],
          action: function () {
            if (T.value(p('HaulOff/Nip_Cmd'))) UI.confirm('Open nip', 'Open the nip rolls? While the line runs the bubble will collapse.', function () { UI.writeTag(p('HaulOff/Nip_Cmd'), false); }, 'Open nip');
            else UI.writeTag(p('HaulOff/Nip_Cmd'), true);
          },
          state: function () { var c = T.value(p('HaulOff/NipClosed')); return { text: c ? 'closed' : 'open', cls: c ? 'on' : 'man' }; } }),
        UI.fkey(ctx, { label: 'Oscillation', path: p('HaulOff/Oscillation_On'),
          enabled: function () { return !!T.value(p('Config/Has_Oscillation')); },
          state: function () { var on = T.value(p('HaulOff/Oscillation_On')); return { text: on ? 'ON' : 'OFF', cls: on ? 'on' : '' }; } }),
        UI.fkey(ctx, { label: 'Auto change', path: p('Winder/Seq_Auto'),
          state: function () { var on = T.value(p('Winder/Seq_Auto')); return { text: on ? 'at length' : 'manual', cls: on ? 'on' : 'man' }; } }),
        UI.fkey(ctx, { label: 'Roll change', path: p('Winder/RollChange_Cmd'), watch: [p('Winder/Seq_Step')],
          enabled: function () { return T.value(p('Winder/Seq_Step')) === 0; },
          confirm: 'Start a roll change now?', value: true,
          state: function () { var s = T.value(p('Winder/Seq_Step')); return { text: s ? 'step ' + s + '/6' : 'ready', cls: s ? 'warn' : '' }; } })
      ];
      return { tabs: [{ label: 'Haul-off & Winder', active: true }], keys: keys };
    }
  });
})(window);
