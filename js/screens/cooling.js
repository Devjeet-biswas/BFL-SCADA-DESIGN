/* =============================================================================
 * cooling.js  -  Die & Cooling screen
 *
 * Perspective: view "Screens/DieCooling"  params: lineId
 *   Summary bar        Labels
 *   Die heating        Flex Repeater of Templates/ZoneCell over installed die zones
 *                      (Config/DieZoneCount, Die/ZoneN/Installed); click -> Popups/HeaterZone
 *   Bubble figure      SVG (die, air ring, IBC supply/exhaust, frost line actual/setpoint,
 *                      cage, collapsing frame) with bound labels and setpoint fields
 *   Air ring           blower, air temperature, lip gap, frost line control
 *   IBC / width        width control mode, layflat, IBC supply and exhaust
 *   Air ring segments  Templates/ProfileRing: segment actuator outputs around the
 *                      circumference + polar thickness deviation; click -> Screens/Profile
 * Published facts: ARCTIS air ring (dual lip), ARCTIS II motorized, encoder controlled and
 * recipe integrated; IBC in die scope; frost line control (RESEARCH.md S2, S12, S27).
 * Segment count (36), lip gap and the segment model are assumptions.
 * ========================================================================== */
(function (g) {
  'use strict';
  var HMI = g.HMI, T = HMI.Tags, UI = HMI.UI, TPL = HMI.Templates, SYM = HMI.Symbols, el = UI.el, S = UI.svg;

  function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }
  function item(k, v) { return el('div', { cls: 'sum-item' }, [el('span', { cls: 'k', text: k }), el('span', { cls: 'v' }, v)]); }
  function kvRow(kv, k, v) { kv.appendChild(el('span', { cls: 'k', text: k })); kv.appendChild(el('span', { cls: 'v' }, v)); }

  function summary(ctx) {
    var p = ctx.p;
    var die = el('span', { cls: 'num' });
    ctx.watch([p('Config/DieDiameter_mm'), p('Config/LayerCount')], function () {
      die.textContent = 'Ø' + T.value(p('Config/DieDiameter_mm')) + ' mm · ' + T.value(p('Config/LayerCount')) + ' layers';
    });
    return el('div', { cls: 'card sumbar' }, [
      item('Line state', UI.val(ctx, p('Status/State'))),
      item('Die', die),
      item('Die pressure', UI.val(ctx, p('Die/Pressure_PV'))),
      item('Die mean temp.', UI.val(ctx, p('Die/Temp_PV'))),
      item('Frost line', UI.val(ctx, p('Cooling/FLH_PV'))),
      item('Layflat', UI.val(ctx, p('Bubble/Layflat_PV'))),
      item('Blow-up ratio', UI.val(ctx, p('Bubble/BUR_PV'))),
      item('Cooling load', UI.val(ctx, p('Status/CoolingLoad_Pct'))),
      item('Bubble stability', UI.val(ctx, p('Bubble/Stability_Pct')))
    ]);
  }

  /* ---------------------------------------------------------- die zones -- */
  function dieCard(ctx) {
    var p = ctx.p, n = T.value(p('Config/DieZoneCount'));
    var card = el('div', { cls: 'card' }, el('div', { cls: 'card-h' }, ['Die heating', el('span', { cls: 'right' }, [String(n) + ' zones'])]));
    var b = el('div', { cls: 'card-b' });
    var grid = el('div', { cls: 'diegrid' });
    for (var z = 1; z <= n; z++) {
      var Z = p('Die/Zone' + z);
      if (!T.value(Z + '/Installed')) continue;
      grid.appendChild(el('div', { cls: 'diecell' }, [el('div', { cls: 'zh', text: 'Zone ' + z }), TPL.zoneCell(ctx, Z, 'Die · Zone ' + z)]));
    }
    b.appendChild(grid);
    var kv = el('div', { cls: 'kv', style: { marginTop: '10px' } });
    kvRow(kv, 'Die inlet pressure', UI.val(ctx, p('Die/Pressure_PV')));
    kvRow(kv, 'Die mean temperature', UI.val(ctx, p('Die/Temp_PV')));
    b.appendChild(kv);
    b.appendChild(el('div', { cls: 'dim', style: { fontSize: '11px', margin: '10px 0 3px' }, text: 'Die pressure, last 10 min' }));
    var sl = UI.sparkline(ctx, p('Die/Pressure_PV'), 600, 300, 50, { minSpan: 10 });
    sl.setAttribute('class', 'mspark');
    b.appendChild(sl);
    b.appendChild(el('div', { cls: 'dim', style: { fontSize: '11px', marginTop: '8px' }, text: 'Tap a zone to change setpoint or mode (Shift lead).' }));
    card.appendChild(b);
    return card;
  }

  /* ------------------------------------------------------ bubble figure -- */
  function figureCard(ctx) {
    var p = ctx.p;
    var card = el('div', { cls: 'card cfig' }, el('div', { cls: 'card-h' }, ['Bubble and cooling', el('span', { cls: 'right', text: 'solid = actual, dashed = setpoint' })]));
    var svg = S('svg', { viewBox: '0 0 520 640', preserveAspectRatio: 'xMidYMid meet', cls: 'cfig-svg' });
    card.appendChild(svg);
    var CX = 200, R0 = 40, Y_AR = 540, Y_CAGE = 190, Y_NIP = 52;
    var hasIBC = T.value(p('Config/Has_IBC')), hasCage = T.value(p('Config/Has_Cage'));
    // die and air ring (static)
    S('rect', { x: CX - 62, y: 558, width: 124, height: 44, rx: 3, cls: 'eq' }, svg);
    S('line', { x1: CX - 62, y1: 580, x2: CX + 62, y2: 580, cls: 'eq-line' }, svg);
    SYM.label(svg, CX, 596, 'DIE', 'svg-lbl', 'middle');
    S('rect', { x: CX - 104, y: Y_AR, width: 208, height: 18, rx: 9, cls: 'eq' }, svg);
    S('path', { d: 'M' + (CX - 104) + ' ' + (Y_AR + 9) + ' H' + (CX - 150) + ' V610', cls: 'eq-line' }, svg);
    SYM.label(svg, CX - 154, 626, 'cooling air', 'svg-lbl');
    var dyn = S('g', null, svg);
    var flY = function (mm) { return clamp(Y_AR - mm * 0.16, Y_CAGE + 30, Y_AR - 12); };
    var flhG = S('g', null, svg);
    var draw = function () {
      UI.clear(dyn);
      var bur = T.value(p('Bubble/BUR_PV')), lf = T.value(p('Bubble/Layflat_PV'));
      var up = lf > 50 && bur > 0.3, r0 = R0 * 0.75, rB = up ? clamp(R0 * 0.62 * bur, r0 + 6, 150) : r0;
      var yf = up ? flY(T.value(p('Cooling/FLH_PV'))) : Y_AR - 40, ys = flY(T.value(p('Cooling/FLH_SP')));
      var stab = T.value(p('Bubble/Stability_Pct')), brk = T.value(p('Bubble/Break'));
      var fw = Math.max(rB, 60);
      S('path', { d: 'M' + (CX - fw - 14) + ' ' + Y_CAGE + ' L' + (CX - 18) + ' ' + (Y_NIP + 6) + ' M' + (CX + fw + 14) + ' ' + Y_CAGE + ' L' + (CX + 18) + ' ' + (Y_NIP + 6), cls: 'eq-line' }, dyn);
      S('circle', { cx: CX - 10, cy: Y_NIP - 4, r: 9, cls: 'eq' }, dyn);
      S('circle', { cx: CX + 10, cy: Y_NIP - 4, r: 9, cls: 'eq' }, dyn);
      if (!up) {
        S('path', { d: 'M' + (CX - r0) + ' ' + Y_AR + ' V' + Y_CAGE + ' M' + (CX + r0) + ' ' + Y_AR + ' V' + Y_CAGE, stroke: '#666', 'stroke-dasharray': '4 4', fill: 'none' }, dyn);
        var t0 = SYM.label(dyn, CX, 360, brk ? 'BUBBLE BREAK' : 'no bubble', brk ? 'svg-hdr' : 'svg-lbl', 'middle');
        if (brk) t0.setAttribute('fill', 'var(--c-alm-critical)');
        flhG.setAttribute('visibility', 'hidden');
        return;
      }
      flhG.setAttribute('visibility', 'visible');
      var neck = function (sg) { return (CX + sg * r0) + ' ' + Y_AR + ' C' + (CX + sg * r0) + ' ' + (yf + (Y_AR - yf) * 0.45) + ' ' + (CX + sg * rB) + ' ' + (yf + (Y_AR - yf) * 0.2) + ' ' + (CX + sg * rB) + ' ' + yf; };
      var stroke = brk ? 'var(--c-alm-critical)' : stab < 45 ? 'var(--c-alm-medium)' : 'var(--c-film)';
      S('path', { d: 'M' + neck(-1) + ' L' + (CX - rB) + ' ' + Y_CAGE + ' L' + (CX - 6) + ' ' + (Y_NIP + 6) + ' L' + (CX + 6) + ' ' + (Y_NIP + 6) + ' L' + (CX + rB) + ' ' + Y_CAGE +
        ' L' + (CX + rB) + ' ' + yf + ' C' + (CX + rB) + ' ' + (yf + (Y_AR - yf) * 0.2) + ' ' + (CX + r0) + ' ' + (yf + (Y_AR - yf) * 0.45) + ' ' + (CX + r0) + ' ' + Y_AR + ' Z',
        fill: 'rgba(201,214,226,0.06)', stroke: stroke, 'stroke-width': 2 }, dyn);
      S('path', { d: 'M' + neck(-1) + ' L' + (CX + rB) + ' ' + yf + ' C' + (CX + rB) + ' ' + (yf + (Y_AR - yf) * 0.2) + ' ' + (CX + r0) + ' ' + (yf + (Y_AR - yf) * 0.45) + ' ' + (CX + r0) + ' ' + Y_AR + ' Z',
        fill: 'rgba(240,180,60,0.07)' }, dyn);
      S('line', { x1: CX - rB, x2: CX + rB, y1: yf, y2: yf, stroke: 'var(--c-pv-line)', 'stroke-width': 2.5 }, dyn);
      S('line', { x1: CX - rB - 14, x2: CX + rB + 14, y1: ys, y2: ys, stroke: 'var(--c-sp-line)', 'stroke-width': 1.5, 'stroke-dasharray': '6 4' }, dyn);
      if (hasIBC) {
        S('rect', { x: CX - 12, y: 400, width: 6, height: Y_AR - 400, fill: '#555', stroke: 'var(--c-equip)' }, dyn);
        S('path', { d: 'M' + (CX - 16) + ' 404 L' + (CX - 9) + ' 390 L' + (CX - 2) + ' 404 Z', fill: 'var(--c-info)' }, dyn);
        S('rect', { x: CX + 6, y: 300, width: 6, height: Y_AR - 300, fill: '#555', stroke: 'var(--c-equip)' }, dyn);
        S('path', { d: 'M' + (CX + 2) + ' 296 L' + (CX + 9) + ' 310 L' + (CX + 16) + ' 296 Z', fill: 'var(--c-alm-medium)' }, dyn);
      }
      if (hasCage) {
        for (var y = Y_CAGE + 8; y <= Y_CAGE + 96; y += 22) {
          S('line', { x1: CX - rB - 24, x2: CX - rB - 3, y1: y, y2: y, cls: 'eq-line' }, dyn);
          S('circle', { cx: CX - rB - 3, cy: y, r: 3, cls: 'eq' }, dyn);
          S('line', { x1: CX + rB + 3, x2: CX + rB + 24, y1: y, y2: y, cls: 'eq-line' }, dyn);
          S('circle', { cx: CX + rB + 3, cy: y, r: 3, cls: 'eq' }, dyn);
        }
      }
      flhG.setAttribute('transform', 'translate(0,' + (yf - 420) + ')');
    };
    ctx.watch([p('Bubble/BUR_PV'), p('Bubble/Layflat_PV'), p('Cooling/FLH_PV'), p('Cooling/FLH_SP'), p('Bubble/Stability_Pct'), p('Bubble/Break')], draw);

    var X = 372;
    // frost line label follows the line
    SYM.label(flhG, X, 404, 'FROST LINE', 'svg-hdr');
    SYM.mode(ctx, flhG, X + 90, 404, p('Cooling/FLH_Mode'));
    SYM.val(ctx, flhG, X, 428, p('Cooling/FLH_PV'));
    SYM.sp(ctx, flhG, X, 456, 100, p('Cooling/FLH_SP'));
    // layflat / width
    SYM.label(svg, X, 120, 'LAYFLAT', 'svg-hdr');
    SYM.mode(ctx, svg, X + 72, 120, p('Bubble/WidthCtrl_Mode'));
    SYM.val(ctx, svg, X, 144, p('Bubble/Layflat_PV'));
    SYM.sp(ctx, svg, X, 172, 100, p('Bubble/Layflat_SP'));
    SYM.label(svg, X, 198, 'BUR'); SYM.val(ctx, svg, X + 60, 198, p('Bubble/BUR_PV'), 'svg-val-s');
    SYM.label(svg, X, 220, 'Stability'); SYM.val(ctx, svg, X + 60, 220, p('Bubble/Stability_Pct'), 'svg-val-s');
    // IBC
    if (hasIBC) {
      SYM.label(svg, 16, 330, 'IBC exhaust', 'svg-lbl'); SYM.val(ctx, svg, 16, 350, p('Cooling/IBC_Out_PV'), 'svg-val-s');
      SYM.label(svg, 16, 440, 'IBC supply', 'svg-lbl'); SYM.val(ctx, svg, 16, 460, p('Cooling/IBC_In_PV'), 'svg-val-s');
    }
    // air ring
    SYM.label(svg, X, 548, 'AIR RING', 'svg-hdr');
    SYM.label(svg, X, 572, 'Blower'); SYM.val(ctx, svg, X + 74, 572, p('Cooling/Blower_PV'), 'svg-val-s');
    SYM.label(svg, X, 594, 'Air temp.'); SYM.val(ctx, svg, X + 74, 594, p('Cooling/AirTemp_PV'), 'svg-val-s');
    SYM.label(svg, X, 616, 'Lip gap'); SYM.val(ctx, svg, X + 74, 616, p('Cooling/LipGap_PV'), 'svg-val-s');
    return card;
  }

  /* --------------------------------------------------------- right side -- */
  function airRingCard(ctx) {
    var p = ctx.p, flAuto = function () { return T.value(p('Cooling/FLH_Mode')) === 1; };
    var card = el('div', { cls: 'card' }, el('div', { cls: 'card-h' }, ['Air ring and frost line', el('span', { cls: 'right' }, UI.modeChip(ctx, p('Cooling/FLH_Mode')))]));
    var kv = el('div', { cls: 'card-b kv cool-kv' });
    kvRow(kv, 'Frost line control', UI.seg(ctx, p('Cooling/FLH_Mode'), [{ v: 0, label: 'Manual' }, { v: 1, label: 'Auto' }]));
    kvRow(kv, 'Frost line height', el('span', null, [UI.val(ctx, p('Cooling/FLH_PV')), '  ', UI.sp(ctx, p('Cooling/FLH_SP'))]));
    kvRow(kv, 'Blower', el('span', null, [UI.val(ctx, p('Cooling/Blower_PV')), '  ', UI.sp(ctx, p('Cooling/Blower_SP'),
      { readOnly: flAuto, readOnlyPaths: [p('Cooling/FLH_Mode')], readOnlyMsg: 'Blower is set by frost line control (AUTO).' })]));
    kvRow(kv, 'Cooling air temperature', el('span', null, [UI.val(ctx, p('Cooling/AirTemp_PV')), '  ', UI.sp(ctx, p('Cooling/AirTemp_SP'))]));
    kvRow(kv, 'Lip gap (motorized)', el('span', null, [UI.val(ctx, p('Cooling/LipGap_PV')), '  ', UI.sp(ctx, p('Cooling/LipGap_SP'))]));
    kvRow(kv, 'Cooling load', UI.val(ctx, p('Status/CoolingLoad_Pct')));
    kvRow(kv, 'Blower reserve', UI.val(ctx, p('Status/Reserve_Cooling_Pct')));
    card.appendChild(kv);
    var b = el('div', { cls: 'card-b', style: { paddingTop: 0 } }, [el('div', { cls: 'dim', style: { fontSize: '11px', marginBottom: '3px' }, text: 'Frost line height, last 10 min' })]);
    var sl = UI.sparkline(ctx, p('Cooling/FLH_PV'), 600, 300, 44, { minSpan: 40 });
    sl.setAttribute('class', 'mspark');
    b.appendChild(sl);
    card.appendChild(b);
    return card;
  }

  function ibcCard(ctx) {
    var p = ctx.p, auto = function () { return T.value(p('Bubble/WidthCtrl_Mode')) === 1; };
    var hasIBC = T.value(p('Config/Has_IBC'));
    var card = el('div', { cls: 'card' }, el('div', { cls: 'card-h' }, ['IBC and width control', el('span', { cls: 'right' }, UI.modeChip(ctx, p('Bubble/WidthCtrl_Mode')))]));
    var kv = el('div', { cls: 'card-b kv cool-kv' });
    if (!hasIBC) { kv.appendChild(el('span', { cls: 'dim', text: 'This line has no internal bubble cooling.' })); card.appendChild(kv); return card; }
    var ro = { readOnly: auto, readOnlyPaths: [p('Bubble/WidthCtrl_Mode')], readOnlyMsg: 'Set by width control (AUTO).' };
    kvRow(kv, 'Width control', UI.seg(ctx, p('Bubble/WidthCtrl_Mode'), [{ v: 0, label: 'Manual' }, { v: 1, label: 'Auto' }]));
    kvRow(kv, 'Layflat width', el('span', null, [UI.val(ctx, p('Bubble/Layflat_PV')), '  ', UI.sp(ctx, p('Bubble/Layflat_SP'))]));
    kvRow(kv, 'IBC supply blower', el('span', null, [UI.val(ctx, p('Cooling/IBC_In_PV')), '  ', UI.sp(ctx, p('Cooling/IBC_In_SP'), ro)]));
    kvRow(kv, 'IBC exhaust blower', el('span', null, [UI.val(ctx, p('Cooling/IBC_Out_PV')), '  ', UI.sp(ctx, p('Cooling/IBC_Out_SP'), ro)]));
    kvRow(kv, 'Blow-up ratio', UI.val(ctx, p('Bubble/BUR_PV')));
    card.appendChild(kv);
    return card;
  }

  function segmentsCard(ctx) {
    var p = ctx.p;
    var card = el('div', { cls: 'card clickable', title: 'Open the thickness profile', onclick: function () { HMI.App.navigate('profile'); } },
      el('div', { cls: 'card-h' }, ['Air ring segments', el('span', { cls: 'right' }, ['profile control ', UI.modeChip(ctx, p('Gauge/ProfileCtrl_Mode'), { 0: 'off', 1: 'auto' })])]));
    var svg = S('svg', { viewBox: '0 0 300 300', cls: 'ring-svg' });
    SYM.profileRing(ctx, svg, 150, 150, 120);
    var stat = el('div', { cls: 'dim ring-stat' });
    ctx.watch([p('Cooling/Segment_Out_Pct')], function () {
      var a = T.value(p('Cooling/Segment_Out_Pct')) || [];
      if (!a.length) return;
      stat.textContent = a.length + ' segments · output min ' + Math.min.apply(null, a).toFixed(0) + ' % · max ' + Math.max.apply(null, a).toFixed(0) + ' %';
    });
    card.appendChild(el('div', { cls: 'card-b' }, [svg, stat,
      el('div', { cls: 'ring-legend dim' }, [el('span', null, [el('i', { style: { background: 'rgba(88,166,224,0.9)' } }), 'more cooling']),
        el('span', null, [el('i', { style: { background: 'rgba(240,180,60,0.9)' } }), 'less cooling']),
        el('span', null, [el('i', { style: { background: '#6aa86a' } }), 'thickness deviation (inner)'])])]));
    return card;
  }

  /* -------------------------------------------------------------- screen -- */
  HMI.Screens.register({
    id: 'cooling',
    title: 'Die & Cooling',
    nav: { label: 'Die & Cooling', icon: 'cooling' },
    view: 'Screens/DieCooling',
    render: function (view, ctx) {
      var wrap = el('div', { cls: 'scr' });
      wrap.appendChild(summary(ctx));
      wrap.appendChild(el('div', { cls: 'cool' }, [
        el('div', { cls: 'col' }, [dieCard(ctx), segmentsCard(ctx)]),
        el('div', { cls: 'col' }, figureCard(ctx)),
        el('div', { cls: 'col' }, [airRingCard(ctx), ibcCard(ctx)])
      ]));
      view.appendChild(wrap);
    },
    footer: function (ctx) {
      var p = ctx.p;
      var keys = [
        UI.fkey(ctx, { label: 'All die zones AUTO', confirm: 'Set all die heating zones of this line to Auto?',
          action: function () {
            for (var z = 1; z <= T.value(p('Config/DieZoneCount')); z++) { if (!UI.writeTag(p('Die/Zone' + z + '/Mode'), 2)) return; }
            UI.toast('All die zones set to Auto');
          }, state: function () { return { text: 'level 2' }; } }),
        TPL.modeKey(ctx, 'Frost line ctrl', p('Cooling/FLH_Mode'), 'AUTO', 'MAN'),
        TPL.modeKey(ctx, 'Width ctrl', p('Bubble/WidthCtrl_Mode'), 'AUTO', 'MAN'),
        TPL.modeKey(ctx, 'Profile ctrl', p('Gauge/ProfileCtrl_Mode'), 'AUTO', 'OFF')
      ].concat(TPL.lineKeys(ctx).slice(0, 1));
      return { tabs: [{ label: 'Die & Cooling', active: true }], keys: keys };
    }
  });
})(window);
