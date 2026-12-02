/* =============================================================================
 * overview.js  -  Line overview screen
 *
 * Perspective: view "Screens/Overview" (param: lineId = 'Line02')
 *   Process area   -> Coordinate container with SVG drawing + bound labels
 *   Extruder row   -> inside the drawing: Templates/ExtruderSymbol + Templates/DosingSymbol
 *                     per installed extruder (js/ui/symbols.js), built from Installed flags
 *   Side column    -> Output gauge + reserves (EASY2 Run style), KPIs,
 *                     film structure, thickness profile
 * The screen holds no state. Everything is a tag binding or a tag write.
 * ========================================================================== */
(function (g) {
  'use strict';
  var HMI = g.HMI, T = HMI.Tags, UI = HMI.UI, A = HMI.Alarms, el = UI.el, S = UI.svg;

  function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }

  /* ---------------------------------------------------- svg helpers ---- */
  function svgText(ctx, parent, x, y, path, cls, anchor, opts) {
    opts = opts || {};
    var t = S('text', { x: x, y: y, cls: cls || 'svg-val', 'text-anchor': anchor || 'start' }, parent);
    ctx.on(path, function (tg) {
      var s = opts.fmt ? opts.fmt(tg.value) : T.format(path, false);
      t.textContent = s + (opts.unit !== false && tg.engUnit && !opts.fmt ? ' ' + tg.engUnit : '');
    });
    return t;
  }
  function svgLabel(parent, x, y, text, cls, anchor) {
    return S('text', { x: x, y: y, cls: cls || 'svg-lbl', 'text-anchor': anchor || 'start', text: text }, parent);
  }
  /** Setpoint field inside SVG (opens keypad). */
  function svgSp(ctx, parent, x, y, w, path, opts) {
    opts = opts || {};
    var gEl = S('g', { cls: 'svg-sp' }, parent);
    S('rect', { x: x - 2, y: y - 4.5 - 24, width: w + 4, height: 48, cls: 'hitx' }, gEl);   // 40 px touch area (D-60)
    S('rect', { x: x, y: y - 14, width: w, height: 19, rx: 3 }, gEl);
    var t = S('text', { x: x + w - 5, y: y, cls: 'svg-val-s', 'text-anchor': 'end' }, gEl);
    var upd = function () {
      var tg = T.get(path);
      t.textContent = T.format(path, false) + (tg.engUnit ? ' ' + tg.engUnit : '');
      var ro = opts.readOnly && opts.readOnly();
      gEl.querySelector('rect:not(.hitx)').setAttribute('stroke-dasharray', ro ? '3 2' : '');
      t.setAttribute('fill', ro ? 'var(--c-text-dim)' : 'var(--c-text)');
    };
    ctx.on(path, upd);
    (opts.readOnlyPaths || []).forEach(function (p) { ctx.on(p, upd); });
    gEl.addEventListener('click', function (e) {
      e.stopPropagation();
      if (opts.readOnly && opts.readOnly()) { UI.toast(opts.readOnlyMsg || 'Set automatically in AUTO', true); return; }
      UI.keypad(path);
    });
    return gEl;
  }
  function svgMode(ctx, parent, x, y, path, labels) {
    var t = S('text', { x: x, y: y }, parent);
    ctx.on(path, function (tg) {
      var auto = tg.value === 1;
      t.setAttribute('class', auto ? 'svg-mode-auto' : 'svg-mode-man');
      t.textContent = auto ? (labels ? labels[1] : 'AUTO') : (labels ? labels[0] : 'MAN');
    });
    return t;
  }

  /* ---------------------------------------------------- process svg ---- */
  function buildProcess(card, ctx) {
    var R = ctx.root, p = ctx.p;
    var svg = S('svg', { cls: 'proc', viewBox: '0 0 1200 760', preserveAspectRatio: 'xMidYMid meet' });
    card.appendChild(svg);
    var CX = 480, R0 = 40;              // die centre and die radius in px
    var Y_AR = 446, Y_TOP_CAGE = 190, Y_CAGE_END = 280, Y_NIP = 52;
    var ids = HMI.Schema.installedExtruders(R).sort(function (a, b) {
      return T.value(p('Extruder' + a + '/Config/Layer')) - T.value(p('Extruder' + b + '/Config/Layer'));
    });

    /* extruders and dosing as symbols with melt lines to the die (Templates/ExtruderSymbol, Templates/DosingSymbol) */
    HMI.Symbols.extruderRow(svg, ctx, ids, { CX: CX, dieY: 500, dieHalfW: 50 });

    /* die + air ring (click -> die & cooling screen) */
    var dieG = S('g', { cls: 'svg-hit', onclick: function () { HMI.App.navigate('cooling'); } }, svg);
    HMI.Symbols.hit(dieG, CX - 104, 428, 208, 76);
    S('rect', { x: CX - 58, y: 464, width: 116, height: 36, rx: 3, cls: 'eq' }, dieG);
    S('line', { x1: CX - 58, y1: 482, x2: CX + 58, y2: 482, cls: 'eq-line' }, dieG);
    S('rect', { x: CX - 92, y: Y_AR, width: 184, height: 18, rx: 9, cls: 'eq' }, dieG);
    S('path', { d: 'M' + (CX - 92) + ' ' + (Y_AR + 9) + ' H' + (CX - 130) + ' V490', cls: 'eq-line' }, dieG);

    /* bubble, cage, collapsing frame: every shape binds to a gateway expression tag (Bubble/Path_*, Bubble/Geo_*)
     * computed once per line (js/core/exprtags.js, BUBBLE-IN-PERSPECTIVE.md). The view does no geometry. */
    var bubbleG = S('g', { cls: 'svg-hit', onclick: function () { HMI.App.navigate('cooling'); } }, svg);
    var frameG = S('g', null, svg);
    var flhLabelG = S('g', { cls: 'svg-hit', onclick: function () { HMI.App.navigate('cooling'); } }, svg);
    var hasIBC = T.value(p('Config/Has_IBC'));
    var bind = function (elm, attr, path) { ctx.on(path, function (t) { elm.setAttribute(attr, t.value); }); return elm; };
    bind(S('path', { cls: 'eq-line', fill: 'none' }, frameG), 'd', p('Bubble/Path_Frame'));
    S('circle', { cx: CX - 10, cy: Y_NIP - 4, r: 9, cls: 'eq' }, frameG);
    S('circle', { cx: CX + 10, cy: Y_NIP - 4, r: 9, cls: 'eq' }, frameG);
    bind(S('path', { fill: 'rgba(240,180,60,0.06)', stroke: 'none' }, bubbleG), 'd', p('Bubble/Path_Molten'));
    var outline = bind(S('path', { fill: 'rgba(201,214,226,0.06)', 'stroke-width': 2 }, bubbleG), 'd', p('Bubble/Path_Outline'));
    bind(outline, 'stroke', p('Bubble/Geo_Stroke'));
    ctx.on(p('Bubble/Geo_Up'), function (t) { outline.setAttribute('stroke-dasharray', t.value ? '' : '4 4'); outline.setAttribute('fill', t.value ? 'rgba(201,214,226,0.06)' : 'none'); });
    bind(S('path', { stroke: 'var(--c-pv-line)', 'stroke-width': 2.5, fill: 'none' }, bubbleG), 'd', p('Bubble/Path_Frost'));
    bind(S('path', { stroke: 'var(--c-sp-line)', 'stroke-width': 1.5, 'stroke-dasharray': '6 4', fill: 'none' }, bubbleG), 'd', p('Bubble/Path_FrostSp'));
    bind(S('path', { cls: 'eq-line', fill: 'none' }, bubbleG), 'd', p('Bubble/Path_Cage'));
    if (hasIBC) {
      var ibc = S('g', { 'pointer-events': 'none' }, bubbleG);
      S('rect', { x: CX - 3, y: 372, width: 6, height: Y_AR - 372, fill: '#555', stroke: 'var(--c-equip)' }, ibc);
      S('path', { d: 'M' + (CX - 7) + ' 376 L' + CX + ' 364 L' + (CX + 7) + ' 376 Z', fill: 'var(--c-equip)' }, ibc);
      ctx.on(p('Bubble/Geo_Up'), function (t) { ibc.setAttribute('visibility', t.value ? 'visible' : 'hidden'); });
    }
    var empty = svgLabel(bubbleG, CX, 330, '', 'svg-lbl', 'middle');
    ctx.watch([p('Bubble/Geo_Up'), p('Bubble/Break')], function () {
      var up = T.value(p('Bubble/Geo_Up')), brk = T.value(p('Bubble/Break'));
      empty.textContent = up ? '' : brk ? 'BUBBLE BREAK' : 'no bubble';
      empty.setAttribute('class', brk ? 'svg-hdr' : 'svg-lbl');
      empty.setAttribute('fill', brk ? 'var(--c-alm-critical)' : '');
    });
    ctx.on(p('Bubble/Geo_LabelY'), function (t) {   // label group top = Geo_LabelY x 760 (never overlaps the layflat group, D-60)
      flhLabelG.setAttribute('transform', 'translate(0,' + (Math.round(t.value * 760 * 10) / 10 - 332) + ')');
    });
    svg.appendChild(dieG);        // die and air ring above the bubble foot: the die area keeps its full touch target (D-60)

    /* ---- left column: haul-off, thickness, air ring, die ---- */
    var hg = S('g', { cls: 'svg-hit', onclick: function () { HMI.App.navigate('winder'); } }, svg);
    HMI.Symbols.hit(hg, 16, 16, 230, 116);
    svgLabel(hg, 30, 40, 'HAUL-OFF', 'svg-hdr');
    svgMode(ctx, hg, 100, 40, p('HaulOff/Mode'), ['MAN', 'AUTO thickness']);
    svgText(ctx, hg, 30, 72, p('HaulOff/Speed_PV'), 'svg-val', 'start').setAttribute('style', 'font-size:26px');
    svgLabel(hg, 30, 100, 'Setpoint');
    svgSp(ctx, hg, 100, 100, 110, p('HaulOff/Speed_SP'), { readOnly: function () { return T.value(p('HaulOff/Mode')) === 1; },
      readOnlyPaths: [p('HaulOff/Mode')], readOnlyMsg: 'Speed is set by thickness control (AUTO). Switch thickness control to MAN to enter it.' });
    var nipT = svgLabel(hg, 30, 124, '');
    ctx.on(p('HaulOff/NipClosed'), function (t) { nipT.textContent = 'Nip ' + (t.value ? 'closed' : 'open'); });

    var gg = S('g', { cls: 'svg-hit', onclick: function () { HMI.App.navigate('profile'); } }, svg);
    HMI.Symbols.hit(gg, 16, 152, 230, 112);
    svgLabel(gg, 30, 176, 'THICKNESS', 'svg-hdr');
    svgMode(ctx, gg, 118, 176, p('Gauge/ProfileCtrl_Mode'), ['PROFILE OFF', 'PROFILE AUTO']);
    svgText(ctx, gg, 30, 206, p('Gauge/Thickness_PV')).setAttribute('style', 'font-size:22px');
    svgLabel(gg, 30, 232, 'Setpoint');
    svgSp(ctx, gg, 100, 232, 110, p('Gauge/Thickness_SP'));
    svgLabel(gg, 30, 256, 'Profile 2σ');
    svgText(ctx, gg, 100, 256, p('Gauge/TwoSigma_Pct'), 'svg-val-s');
    svgLabel(gg, 160, 256, 'limit');
    svgText(ctx, gg, 196, 256, p('Gauge/TwoSigma_Limit'), 'svg-val-s');

    var ag = S('g', { cls: 'svg-hit', onclick: function () { HMI.App.navigate('cooling'); } }, svg);
    HMI.Symbols.hit(ag, 16, 288, 250, 146);
    svgLabel(ag, 30, 304, 'AIR RING', 'svg-hdr');
    svgMode(ctx, ag, 102, 304, p('Cooling/FLH_Mode'), ['MAN', 'AUTO frost line']);
    svgLabel(ag, 30, 340, 'Blower');
    svgText(ctx, ag, 100, 340, p('Cooling/Blower_PV'), 'svg-val-s');
    svgSp(ctx, ag, 160, 340, 70, p('Cooling/Blower_SP'), { readOnly: function () { return T.value(p('Cooling/FLH_Mode')) === 1; },
      readOnlyPaths: [p('Cooling/FLH_Mode')], readOnlyMsg: 'Blower is set by frost line control (AUTO).' });
    svgLabel(ag, 30, 390, 'Air temp.');
    svgText(ctx, ag, 100, 390, p('Cooling/AirTemp_PV'), 'svg-val-s');
    svgSp(ctx, ag, 160, 390, 70, p('Cooling/AirTemp_SP'));
    if (hasIBC) {
      svgLabel(ag, 30, 426, 'IBC');
      svgText(ctx, ag, 100, 426, p('Cooling/IBC_In_PV'), 'svg-val-s');
      svgMode(ctx, ag, 160, 426, p('Bubble/WidthCtrl_Mode'), ['MAN width', 'AUTO width']);
    }

    var dg = S('g', { cls: 'svg-hit', onclick: function () { HMI.App.navigate('cooling'); } }, svg);
    HMI.Symbols.hit(dg, 16, 436, 230, 96);
    var dieT = svgLabel(dg, 30, 456, '', 'svg-hdr');
    ctx.on(p('Config/DieDiameter_mm'), function (t) { dieT.textContent = 'DIE  Ø' + t.value + ' mm'; });
    svgLabel(dg, 30, 478, 'Temp.');
    svgText(ctx, dg, 100, 478, p('Die/Temp_PV'), 'svg-val-s');
    svgLabel(dg, 30, 500, 'Pressure');
    svgText(ctx, dg, 100, 500, p('Die/Pressure_PV'), 'svg-val-s');
    var lyT = svgLabel(dg, 30, 522, '');
    ctx.on(p('Config/LayerCount'), function (t) { lyT.textContent = t.value + ' layers'; });

    /* ---- right of bubble: layflat (fixed), frost line (follows the line) ---- */
    var fx = 680;
    var lg = S('g', { cls: 'svg-hit', onclick: function () { HMI.App.navigate('cooling'); } }, svg);
    HMI.Symbols.hit(lg, fx - 6, 166, 190, 104);
    svgLabel(lg, fx, 190, 'LAYFLAT', 'svg-hdr');
    svgText(ctx, lg, fx, 214, p('Bubble/Layflat_PV'));
    svgSp(ctx, lg, fx + 92, 214, 84, p('Bubble/Layflat_SP'));
    svgLabel(lg, fx, 238, 'BUR');
    svgText(ctx, lg, fx + 70, 238, p('Bubble/BUR_PV'), 'svg-val-s');
    svgLabel(lg, fx, 260, 'Stability');
    svgText(ctx, lg, fx + 70, 260, p('Bubble/Stability_Pct'), 'svg-val-s');
    HMI.Symbols.hit(flhLabelG, fx - 6, 332, 190, 54);
    svgLabel(flhLabelG, fx, 352, 'FROST LINE', 'svg-hdr');
    svgText(ctx, flhLabelG, fx, 376, p('Cooling/FLH_PV'));
    svgSp(ctx, flhLabelG, fx + 92, 376, 84, p('Cooling/FLH_SP'));

    /* ---- film path, treater, winder (right) ---- */
    var FX = 1050, WX1 = 1010, WX2 = 1120, WY = 450;
    S('path', { d: 'M' + CX + ' ' + (Y_NIP - 13) + ' V20 H' + FX + ' V110', cls: 'film' }, svg);
    S('circle', { cx: CX, cy: 20, r: 5, cls: 'eq' }, svg);
    S('circle', { cx: FX, cy: 20, r: 5, cls: 'eq' }, svg);
    var hasTr = T.value(p('Config/Has_Treater'));
    var tg = S('g', { cls: 'svg-hit', onclick: function () { HMI.App.navigate('winder'); } }, svg);
    HMI.Symbols.hit(tg, FX - 40, 104, 80, 58);
    if (hasTr) {
      S('rect', { x: FX - 34, y: 110, width: 68, height: 46, rx: 3, cls: 'eq' }, tg);
      svgLabel(tg, FX, 129, 'CORONA', 'svg-lbl', 'middle');
      svgText(ctx, tg, FX, 148, p('Treater/Power_PV'), 'svg-val-s', 'middle');
    }
    S('path', { d: 'M' + FX + ' ' + (hasTr ? 156 : 110) + ' V372', cls: 'film' }, svg);
    S('circle', { cx: FX, cy: 372, r: 8, cls: 'eq' }, svg);
    var wg = S('g', { cls: 'svg-hit', onclick: function () { HMI.App.navigate('winder'); } }, svg);
    HMI.Symbols.hit(wg, 880, 166, 300, 334);
    var rollsG = S('g', null, wg);
    ctx.watch([p('Winder/ActiveStation'), p('Winder/RollDia_PV')], function () {
      UI.clear(rollsG);
      var st = T.value(p('Winder/ActiveStation'), 1), dia = T.value(p('Winder/RollDia_PV'), 152);
      var maxDia = T.value(p('Config/WinderMaxDia_mm'), 1500);
      var r = 6 + 44 * clamp(dia / maxDia, 0, 1);
      var ax = st === 1 ? WX1 : WX2, ix = st === 1 ? WX2 : WX1;
      S('line', { x1: FX, y1: 372, x2: ax, y2: WY - r, cls: 'film' }, rollsG);
      S('circle', { cx: ax, cy: WY, r: r, fill: 'rgba(201,214,226,0.22)', stroke: 'var(--c-film)', 'stroke-width': 1.5 }, rollsG);
      S('circle', { cx: ax, cy: WY, r: 5, cls: 'eq' }, rollsG);
      S('circle', { cx: ix, cy: WY, r: 5, cls: 'eq' }, rollsG);
      svgLabel(rollsG, WX1, WY - 56, '1', 'svg-lbl', 'middle');
      svgLabel(rollsG, WX2, WY - 56, '2', 'svg-lbl', 'middle');
    });
    var c1 = 892, c2 = 892;
    svgLabel(wg, c1, 190, 'WINDER', 'svg-hdr');
    svgLabel(wg, c1, 214, 'Roll length');
    svgText(ctx, wg, c1, 236, p('Winder/RollLength_PV'), 'svg-val-s');
    svgSp(ctx, wg, c1, 260, 96, p('Winder/RollLength_SP'));
    svgLabel(wg, c2, 290, 'Tension');
    svgText(ctx, wg, c2, 312, p('Winder/Tension_PV'), 'svg-val-s');
    svgSp(ctx, wg, c2, 336, 96, p('Winder/Tension_SP'));
    svgLabel(wg, c2, 366, 'Roll Ø');
    svgText(ctx, wg, c2, 388, p('Winder/RollDia_PV'), 'svg-val-s');
    svgLabel(wg, c2, 460, 'Active station');
    svgText(ctx, wg, c2, 482, p('Winder/ActiveStation'), 'svg-val-s');
    svgLabel(wg, c2, 412, 'Winder speed');
    svgText(ctx, wg, c2, 434, p('Winder/Speed_PV'), 'svg-val-s');
  }

  /* ------------------------------------------------------ side cards ---- */
  function outputCard(ctx) {
    var p = ctx.p;
    var card = el('div', { cls: 'card' });
    card.appendChild(el('div', { cls: 'card-h' }, ['Output', el('span', { cls: 'right' }, ['SP ', UI.sp(ctx, p('Status/Output_SP'))])]));
    var b = el('div', { cls: 'card-b gauge' });
    card.appendChild(b);
    var svg = S('svg', { viewBox: '28 6 244 142' });
    b.appendChild(svg);
    var cx = 150, cy = 112, r = 92, a0 = 200, a1 = -20;
    var ang = function (f) { return (a0 + (a1 - a0) * f) * Math.PI / 180; };
    var pt = function (f, rr) { return [cx + rr * Math.cos(ang(f)), cy - rr * Math.sin(ang(f))]; };
    var arc = function (f0, f1, rr) {
      var s = pt(f0, rr), e = pt(f1, rr), large = Math.abs(f1 - f0) * 220 > 180 ? 1 : 0;
      return 'M' + s[0].toFixed(1) + ' ' + s[1].toFixed(1) + ' A' + rr + ' ' + rr + ' 0 ' + large + ' 1 ' + e[0].toFixed(1) + ' ' + e[1].toFixed(1);
    };
    S('path', { d: arc(0, 1, r), stroke: '#4a4a4a', 'stroke-width': 12, fill: 'none' }, svg);
    var possible = S('path', { stroke: 'var(--c-ok)', 'stroke-width': 12, fill: 'none', opacity: 0.45 }, svg);
    var reached = S('path', { stroke: 'var(--c-ok)', 'stroke-width': 12, fill: 'none' }, svg);
    var ticksG = S('g', null, svg);
    var spMark = S('line', { stroke: '#fff', 'stroke-width': 3 }, svg);
    var needle = S('line', { stroke: '#f2f2f2', 'stroke-width': 3, 'stroke-linecap': 'round' }, svg);
    S('circle', { cx: cx, cy: cy, r: 6, fill: '#f2f2f2' }, svg);
    var big = S('text', { x: cx, y: cy - 26, 'text-anchor': 'middle', cls: 'svg-val', style: 'font-size:28px' }, svg);
    S('text', { x: cx, y: cy - 8, 'text-anchor': 'middle', cls: 'svg-lbl', text: 'kg/h' }, svg);
    var maxT = 0;
    var draw = function () {
      var max = T.value(p('Config/MaxOutput_kgh'), 1000), pv = T.value(p('Status/Output_PV'), 0), sp = T.value(p('Status/Output_SP'), 0);
      var load = T.value(p('Status/CoolingLoad_Pct'), 0);
      if (max !== maxT) {
        maxT = max; UI.clear(ticksG);
        for (var i = 0; i <= 6; i++) {
          var a = pt(i / 6, r - 14), q = pt(i / 6, r + 7), qq = pt(i / 6, r - 7);
          S('line', { x1: qq[0], y1: qq[1], x2: q[0], y2: q[1], stroke: '#777' }, ticksG);
          S('text', { x: a[0], y: a[1] + 4, 'text-anchor': 'middle', cls: 'svg-lbl', style: 'font-size:10px', text: String(Math.round(max * i / 6)) }, ticksG);
        }
      }
      var f = clamp(pv / max, 0, 1);
      var poss = load > 1 ? clamp(pv / (load / 100) / max, f, 1) : f;
      reached.setAttribute('d', f > 0.001 ? arc(0, f, r) : '');
      possible.setAttribute('d', poss > f + 0.002 ? arc(f, poss, r) : '');
      var n1 = pt(f, r - 22);
      needle.setAttribute('x1', cx); needle.setAttribute('y1', cy); needle.setAttribute('x2', n1[0]); needle.setAttribute('y2', n1[1]);
      var s1 = pt(clamp(sp / max, 0, 1), r - 8), s2 = pt(clamp(sp / max, 0, 1), r + 8);
      spMark.setAttribute('x1', s1[0]); spMark.setAttribute('y1', s1[1]); spMark.setAttribute('x2', s2[0]); spMark.setAttribute('y2', s2[1]);
      big.textContent = Math.round(pv);
    };
    ctx.watch([p('Status/Output_PV'), p('Status/Output_SP'), p('Config/MaxOutput_kgh'), p('Status/CoolingLoad_Pct')], draw);
    b.appendChild(el('div', { cls: 'dim', style: { fontSize: '10px', display: 'flex', gap: '12px', justifyContent: 'center', margin: '-2px 0 6px' } }, [
      el('span', null, [el('span', { cls: 'dotl ok', style: { width: '8px', height: '8px' } }), ' output reached']),
      el('span', null, [el('span', { cls: 'dotl ok', style: { width: '8px', height: '8px', opacity: 0.45 } }), ' possible (cooling limit)']),
      el('span', null, ['▮ setpoint'])
    ]));
    var tbl = el('table', { cls: 'res-table' });
    tbl.appendChild(el('tr', null, [el('th', { text: 'Output reserves' }), el('th', { text: 'Limit' }), el('th', { cls: 'r', text: 'Reserve' })]));
    [['Extruders', 'Screw speed', 'Status/Reserve_Extruder_Pct'], ['Melt', 'Pressure trip', 'Status/Reserve_Pressure_Pct'],
     ['Cooling air', 'Blower capacity', 'Status/Reserve_Cooling_Pct'], ['Haul-off', 'Max speed', 'Status/Reserve_HaulOff_Pct']].forEach(function (r2) {
      var v = el('td', { cls: 'r num' });
      ctx.on(p(r2[2]), function (t) { v.textContent = t.value + ' %'; v.style.color = t.value < 10 ? 'var(--c-alm-medium)' : ''; });
      tbl.appendChild(el('tr', null, [el('td', { text: r2[0] }), el('td', { cls: 'dim', text: r2[1] }), v]));
    });
    b.appendChild(tbl);
    return card;
  }

  function kpiCard(ctx) {
    var p = ctx.p;
    var card = el('div', { cls: 'card' }, el('div', { cls: 'card-h', text: 'Process' }));
    var grid = el('div', { cls: 'card-b kpis' });
    card.appendChild(grid);
    var kpis = [
      { k: 'Line speed', v: 'HaulOff/Speed_PV', s: 'HaulOff/Speed_SP', sl: 'SP ' },
      { k: 'Thickness', v: 'Gauge/Thickness_PV', s: 'Gauge/Thickness_SP', sl: 'SP ' },
      { k: 'Profile 2σ', v: 'Gauge/TwoSigma_Pct', s: 'Gauge/TwoSigma_Limit', sl: 'limit ' },
      { k: 'Layflat width', v: 'Bubble/Layflat_PV', s: 'Bubble/Layflat_SP', sl: 'SP ' },
      { k: 'Frost line height', v: 'Cooling/FLH_PV', s: 'Cooling/FLH_SP', sl: 'SP ' },
      { k: 'Blow-up ratio', v: 'Bubble/BUR_PV', s: 'Config/DieDiameter_mm', sl: 'die Ø ' },
      { k: 'Bubble stability', v: 'Bubble/Stability_Pct', s: 'Status/CoolingLoad_Pct', sl: 'cooling load ' },
      { k: 'Specific energy', v: 'Status/SpecEnergy', s: 'Status/Power_kW', sl: 'line ' },
      { k: 'Die pressure', v: 'Die/Pressure_PV', s: 'Die/Temp_PV', sl: 'die ' }
    ];
    kpis.forEach(function (k) {
      var box = el('div', { cls: 'kpi' }, [
        el('div', { cls: 'k', text: k.k }),
        el('div', { cls: 'v' }, UI.val(ctx, p(k.v))),
        el('div', { cls: 's' }, [k.sl, UI.val(ctx, p(k.s))])
      ]);
      box.setAttribute('data-src', p(k.v));
      grid.appendChild(box);
    });
    var mark = function () {
      var active = {};
      A.status(ctx.root).forEach(function (a) { if (a.active) active[a.source] = true; });
      Array.prototype.forEach.call(grid.children, function (b) { b.classList.toggle('alert', !!active[b.getAttribute('data-src')]); });
    };
    ctx.add(A.onChange(mark)); mark();
    return card;
  }

  function layersCard(ctx, ids) {
    var p = ctx.p;
    var card = el('div', { cls: 'card' });
    var tot = el('span', { cls: 'right' });
    card.appendChild(el('div', { cls: 'card-h' }, ['Film structure', tot]));
    var list = el('div', { cls: 'card-b layers' });
    card.appendChild(list);
    var rows = ids.map(function (id) {
      var E = p('Extruder' + id);
      var sw = el('span', { cls: 'sw', style: { background: UI.materialClass(T.value(E + '/Config/Material')), height: '8px' } });
      var pc = el('span', { cls: 'pc num' });
      var mats = T.value(E + '/Dosing/Comp1/Material');
      var row = el('div', { cls: 'layer' }, [sw, el('span', { cls: 'lb', text: 'L' + T.value(E + '/Config/Layer') + '  ' + id + '  ' + mats }), pc]);
      list.appendChild(row);
      return { E: E, sw: sw, pc: pc };
    });
    ctx.every(1500, function () {
      var total = 0;
      rows.forEach(function (r) { total += T.value(r.E + '/Throughput_PV', 0); });
      var th = T.value(p('Gauge/Thickness_PV'), 0);
      tot.textContent = T.fmtNum(th, 1) + ' µm total';
      var maxH = ids.length > 7 ? 26 : 40;
      list.classList.toggle('dense', ids.length > 7);
      rows.forEach(function (r) {
        var share = total ? T.value(r.E + '/Throughput_PV', 0) / total : 0;
        r.sw.style.height = Math.max(3, Math.round(share * maxH * 2.2)) + 'px';
        r.pc.textContent = (share * 100).toFixed(1) + ' %  ' + (share * th).toFixed(1) + ' µm';
      });
    });
    return card;
  }

  function profileCard(ctx) {
    var p = ctx.p;
    var card = el('div', { cls: 'card clickable', onclick: function () { HMI.App.navigate('profile'); } });
    card.appendChild(el('div', { cls: 'card-h' }, ['Thickness profile', el('span', { cls: 'right' }, ['2σ ', UI.val(ctx, p('Gauge/TwoSigma_Pct'))])]));
    var b = el('div', { cls: 'card-b prof' });
    card.appendChild(b);
    var W = 340, H = 86;
    var svg = S('svg', { viewBox: '0 0 ' + W + ' ' + H, preserveAspectRatio: 'none' });
    b.appendChild(svg);
    var barsG = S('g', null, svg);
    S('line', { x1: 0, x2: W, y1: H / 2, y2: H / 2, stroke: '#777' }, svg);
    var limU = S('line', { x1: 0, x2: W, stroke: 'var(--c-limit)', 'stroke-dasharray': '4 3' }, svg);
    var limL = S('line', { x1: 0, x2: W, stroke: 'var(--c-limit)', 'stroke-dasharray': '4 3' }, svg);
    var scale = H / 2 / 10; // ±10 %
    ctx.watch([p('Gauge/Profile_um'), p('Gauge/TwoSigma_Limit')], function () {
      var a = T.value(p('Gauge/Profile_um')) || [], n = a.length, sum = 0;
      a.forEach(function (x) { sum += x; });
      var mean = n ? sum / n : 0, bw = W / Math.max(1, n);
      UI.clear(barsG);
      a.forEach(function (x, i) {
        var dev = mean ? (x - mean) / mean * 100 : 0, h = clamp(dev, -10, 10) * scale;
        S('rect', { x: i * bw + 0.5, width: Math.max(1, bw - 1), y: h > 0 ? H / 2 - h : H / 2, height: Math.abs(h), fill: '#6aa86a' }, barsG);
      });
      var lim = T.value(p('Gauge/TwoSigma_Limit'), 6) * scale;
      limU.setAttribute('y1', H / 2 - lim); limU.setAttribute('y2', H / 2 - lim);
      limL.setAttribute('y1', H / 2 + lim); limL.setAttribute('y2', H / 2 + lim);
    });
    b.appendChild(el('div', { cls: 'dim', style: { fontSize: '10px', display: 'flex', justifyContent: 'space-between' } },
      [el('span', { text: '0°' }), el('span', { text: 'deviation from mean, ±10 %; dashed = 2σ limit' }), el('span', { text: '360°' })]));
    return card;
  }

  /* ------------------------------------------------------------ screen -- */
  HMI.Screens.register({
    id: 'overview',
    title: 'Line overview',
    nav: { label: 'Overview', icon: 'overview' },
    view: 'Screens/Overview',
    render: function (view, ctx) {
      var R = ctx.root;
      var ids = HMI.Schema.installedExtruders(R).sort(function (a, b) {
        return T.value(ctx.p('Extruder' + a + '/Config/Layer')) - T.value(ctx.p('Extruder' + b + '/Config/Layer'));
      });
      var grid = el('div', { cls: 'ov' });
      var proc = el('div', { cls: 'card ov-process' });
      buildProcess(proc, ctx);
      var side = el('div', { cls: 'ov-side' }, [outputCard(ctx), kpiCard(ctx), layersCard(ctx, ids), profileCard(ctx)]);
      grid.appendChild(proc); grid.appendChild(side);
      view.appendChild(grid);
    },
    footer: function (ctx) {
      var TPL = HMI.Templates, p = ctx.p;
      return {
        tabs: [{ label: 'Line overview', active: true }],
        keys: TPL.lineKeys(ctx).concat([
          TPL.modeKey(ctx, 'Thickness ctrl', p('HaulOff/Mode'), 'AUTO', 'MAN'),
          TPL.modeKey(ctx, 'Width ctrl', p('Bubble/WidthCtrl_Mode'), 'AUTO', 'MAN'),
          TPL.modeKey(ctx, 'Frost line ctrl', p('Cooling/FLH_Mode'), 'AUTO', 'MAN'),
          TPL.modeKey(ctx, 'Profile ctrl', p('Gauge/ProfileCtrl_Mode'), 'AUTO', 'OFF')
        ])
      };
    }
  });
})(window);
