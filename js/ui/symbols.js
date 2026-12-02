/* =============================================================================
 * symbols.js  -  Process symbols drawn inside the overview figure (SVG)
 *
 * Templates/ExtruderSymbol   params: lineId, extruderId
 *   motor + gearbox, barrel with zone segments and screw, status lamp, letter,
 *   key values (rpm, kg/h, melt bar / °C, AUTO/MAN); click -> Popups/Extruder
 * Templates/DosingSymbol     params: lineId, extruderId
 *   hopper(s) with fill level, low / refilling / fault indication;
 *   click -> Popups/Dosing (with a jump to Screens/Dosing)
 * Melt lines are routed from each barrel head to the layer stub at the die.
 *
 * Layout (viewBox units, figure is 1200 x 760):
 *   symbol row y 562..752, one slot per installed extruder, sorted by layer,
 *   slot width = min(220, 1160 / n), centred. n >= 9 uses the compact variant
 *   (smaller text, one combined hopper when components do not fit).
 * Symbols read and write tags only; the row is generated from Installed flags.
 * ========================================================================== */
(function (g) {
  'use strict';
  var HMI = g.HMI, T = HMI.Tags, UI = HMI.UI, S = UI.svg;
  var SYM = HMI.Symbols = {};

  var Y_TOP = 562, Y_BAR = 624, BAR_H = 24;

  function hit(parent, x, y, w, h) { return S('rect', { cls: 'hit', x: x, y: y, width: w, height: h, rx: 6 }, parent); }
  SYM.hit = hit;

  /* ---- small SVG binding helpers shared by figure screens ---- */
  SYM.label = function (parent, x, y, text, cls, anchor) {
    return S('text', { x: x, y: y, cls: cls || 'svg-lbl', 'text-anchor': anchor || 'start', text: text }, parent);
  };
  /** Value text bound to a tag (format + unit). */
  SYM.val = function (ctx, parent, x, y, path, cls, anchor, style) {
    var t = S('text', { x: x, y: y, cls: cls || 'svg-val', 'text-anchor': anchor || 'start', style: style || null }, parent);
    ctx.on(path, function (tg) { t.textContent = T.format(path, false) + (tg.engUnit ? ' ' + tg.engUnit : ''); });
    return t;
  };
  /** Setpoint field (opens keypad); dashed and refused while readOnly() is true. */
  SYM.sp = function (ctx, parent, x, y, w, path, opts) {
    opts = opts || {};
    var gEl = S('g', { cls: 'svg-sp' }, parent);
    S('rect', { x: x - 2, y: y - 4.5 - 24, width: w + 4, height: 48, cls: 'hitx' }, gEl);   // 40 px touch area (D-60)
    var r = S('rect', { x: x, y: y - 15, width: w, height: 21, rx: 3 }, gEl);
    var t = S('text', { x: x + w - 5, y: y, cls: 'svg-val-s', 'text-anchor': 'end' }, gEl);
    var upd = function () {
      var tg = T.get(path), ro = opts.readOnly && opts.readOnly();
      t.textContent = T.format(path, false) + (tg.engUnit ? ' ' + tg.engUnit : '');
      r.setAttribute('stroke-dasharray', ro ? '3 2' : '');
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
  };
  SYM.mode = function (ctx, parent, x, y, path, labels, anchor) {
    var t = S('text', { x: x, y: y, 'text-anchor': anchor || 'start' }, parent);
    ctx.on(path, function (tg) {
      var auto = tg.value === 1;
      t.setAttribute('class', auto ? 'svg-mode-auto' : 'svg-mode-man');
      t.textContent = labels ? labels[auto ? 1 : 0] : auto ? 'AUTO' : 'MAN';
    });
    return t;
  };

  /** Ring of air ring segments (outer) with the polar thickness deviation (inner). */
  SYM.profileRing = function (ctx, parent, cx, cy, R, opts) {
    opts = opts || {};
    var p = ctx.p, gRing = S('g', null, parent), gPol = S('g', null, parent);
    var rIn = R * 0.68, rOut = R;
    var arc = function (a0, a1, r0, r1) {
      var c = function (a, r) { return [cx + r * Math.sin(a), cy - r * Math.cos(a)]; };
      var p1 = c(a0, r1), p2 = c(a1, r1), p3 = c(a1, r0), p4 = c(a0, r0);
      return 'M' + p1.join(' ') + ' A' + r1 + ' ' + r1 + ' 0 0 1 ' + p2.join(' ') + ' L' + p3.join(' ') + ' A' + r0 + ' ' + r0 + ' 0 0 0 ' + p4.join(' ') + ' Z';
    };
    var segEls = [];
    ctx.watch([p('Cooling/Segment_Out_Pct')], function () {
      var a = T.value(p('Cooling/Segment_Out_Pct')) || [], n = a.length;
      if (segEls.length !== n) {
        UI.clear(gRing); segEls = [];
        for (var i = 0; i < n; i++) segEls.push(S('path', { d: arc(2 * Math.PI * i / n + 0.01, 2 * Math.PI * (i + 1) / n - 0.01, rIn, rOut) }, gRing));
      }
      a.forEach(function (v, i) {
        var d = (v - 50) / 50;             // +: more cooling, -: less cooling
        var col = d >= 0 ? 'rgba(88,166,224,' + (0.15 + 0.85 * Math.min(1, d * 2.5)) + ')' : 'rgba(240,180,60,' + (0.15 + 0.85 * Math.min(1, -d * 2.5)) + ')';
        segEls[i].setAttribute('fill', col);
        segEls[i].setAttribute('stroke', '#2a2a2a');
      });
    });
    S('circle', { cx: cx, cy: cy, r: rIn * 0.62, fill: 'none', stroke: '#777', 'stroke-dasharray': '3 3' }, parent);
    var poly = S('polygon', { fill: 'rgba(106,168,106,0.25)', stroke: '#6aa86a', 'stroke-width': 1.5 }, gPol);
    ctx.watch([p('Gauge/Profile_um')], function () {
      var a = T.value(p('Gauge/Profile_um')) || [], n = a.length, sum = 0;
      a.forEach(function (x) { sum += x; });
      var mean = n ? sum / n : 0, pts = [];
      a.forEach(function (x, i) {
        var dev = mean ? (x - mean) / mean * 100 : 0, r = rIn * 0.62 + Math.max(-10, Math.min(10, dev)) * rIn * 0.035;
        var ang = 2 * Math.PI * i / n;
        pts.push((cx + r * Math.sin(ang)).toFixed(1) + ',' + (cy - r * Math.cos(ang)).toFixed(1));
      });
      poly.setAttribute('points', pts.join(' '));
    });
    [0, 90, 180, 270].forEach(function (deg) {
      var a = deg * Math.PI / 180, r = rOut + 12;
      SYM.label(parent, cx + r * Math.sin(a), cy - r * Math.cos(a) + 4, deg + '°', 'svg-lbl', 'middle');
    });
  };

  /** Draw the extruder + dosing row and the melt lines. opts: {CX, dieY, dieHalfW}. */
  SYM.extruderRow = function (svg, ctx, ids, opts) {
    var p = ctx.p, n = ids.length;
    if (!n) return;
    var compact = n >= 9;
    var slot = Math.min(220, 1160 / n), start = 20 + (1160 - slot * n) / 2;
    var meltG = S('g', null, svg);
    var heads = [];

    ids.forEach(function (id, i) {
      var E = p('Extruder' + id);
      var bx = start + i * slot + 5, bw = slot - 10;
      var mw = compact ? 16 : 24;                              // motor + gearbox width
      var barX = bx + mw + 4, barW = bw - mw - 12;             // barrel
      var headX = barX + barW + 4;

      /* ---------- dosing block (hoppers) on top of the feed end ---------- */
      var nc = T.value(E + '/Config/ComponentCount');
      var comps = []; for (var c = 1; c <= nc; c++) comps.push(E + '/Dosing/Comp' + c);
      var hw = compact ? 22 : 26, hh = compact ? 30 : 36;
      var room = Math.max(hw, barW - 26);
      var each = nc * (hw + 2) <= room;                        // one hopper per component if they fit
      var groups = each ? comps.map(function (C) { return [C]; }) : [comps];
      var dosW = groups.length * (hw + 2) - 2;
      var dosX = barX + 2;
      var dg = S('g', { cls: 'svg-hit', onclick: function (e) { e.stopPropagation(); HMI.Faceplates.dosing(E); } }, svg);
      hit(dg, bx, Y_TOP - 2, Math.max(dosW + (barX - bx) + 8, 46), 52);
      groups.forEach(function (grp, k) {
        var hs = HMI.Templates.hopper(ctx, grp.length === 1 ? grp[0] : grp, hw, hh);
        hs.setAttribute('x', dosX + k * (hw + 2)); hs.setAttribute('y', Y_TOP + 6);
        dg.appendChild(hs);
      });
      if (!each) {
        S('text', { x: dosX + hw + 4, y: Y_TOP + 24, cls: 'svg-lbl', style: 'font-size:11px', text: '×' + nc }, dg);
      }
      S('line', { x1: dosX + hw / 2, x2: dosX + hw / 2, y1: Y_TOP + 6 + hh, y2: Y_BAR, stroke: 'var(--c-equip)', 'stroke-width': 3 }, dg);

      /* ---------- extruder body ---------- */
      var eg = S('g', { cls: 'svg-hit', onclick: function () { HMI.Faceplates.extruder(E); } }, svg);
      hit(eg, bx, Y_BAR - 8, bw, 752 - (Y_BAR - 8));
      S('rect', { x: bx, y: Y_BAR - 4, width: mw, height: BAR_H + 8, rx: 3, cls: 'eq' }, eg);         // motor
      S('line', { x1: bx + mw * 0.55, x2: bx + mw * 0.55, y1: Y_BAR - 4, y2: Y_BAR + BAR_H + 4, cls: 'eq-line' }, eg); // gearbox split
      var nz = T.value(E + '/Config/ZoneCount'), segW = barW / Math.max(1, nz), segs = [];
      for (var z = 0; z < nz; z++) segs.push(S('rect', { x: barX + z * segW + 0.5, y: Y_BAR + 2, width: segW - 1, height: BAR_H - 4, fill: '#555' }, eg));
      S('rect', { x: barX, y: Y_BAR, width: barW, height: BAR_H, fill: 'none', stroke: 'var(--c-equip)', 'stroke-width': 1.5 }, eg);
      var screw = S('line', { x1: barX + 2, x2: barX + barW - 2, y1: Y_BAR + BAR_H / 2, y2: Y_BAR + BAR_H / 2, stroke: '#777', 'stroke-width': 2, 'stroke-dasharray': '4 3' }, eg);
      S('rect', { x: barX + barW, y: Y_BAR + 4, width: 6, height: BAR_H - 8, cls: 'eq' }, eg);          // head / adapter

      var zp = [];
      for (var k2 = 1; k2 <= nz; k2++) zp.push(E + '/Zone' + k2 + '/Temp_PV', E + '/Zone' + k2 + '/Temp_SP', E + '/Zone' + k2 + '/TC_Fault');
      ctx.watch(zp, function () {
        for (var k3 = 1; k3 <= nz; k3++) {
          var pv = T.value(E + '/Zone' + k3 + '/Temp_PV'), sp = T.value(E + '/Zone' + k3 + '/Temp_SP');
          segs[k3 - 1].setAttribute('fill', T.value(E + '/Zone' + k3 + '/TC_Fault') ? 'var(--c-alm-high)' :
            Math.abs(pv - sp) <= 12 ? '#666' : pv < sp ? '#8a6a2a' : 'var(--c-alm-medium)');
        }
      });

      // letter, lamp, layer, mode chip
      var fs = compact ? 14 : 16, y1 = Y_BAR + BAR_H + 26, lh = compact ? 20 : 22;
      S('text', { x: bx + 2, y: y1, cls: 'svg-hdr', style: 'font-size:' + (compact ? 18 : 22) + 'px', text: id }, eg);
      var lamp = S('circle', { cx: bx + (compact ? 20 : 26), cy: y1 - 6, r: 5, fill: '#5e5e5e' }, eg);
      if (!compact) S('text', { x: bx + 36, y: y1, cls: 'svg-lbl', text: 'L' + T.value(E + '/Config/Layer') }, eg);
      var chip = S('text', { x: bx + bw, y: y1, 'text-anchor': 'end' }, eg);
      ctx.on(E + '/Drive/Mode', function (t) {
        chip.setAttribute('class', t.value === 1 ? 'svg-mode-auto' : 'svg-mode-man');
        chip.textContent = compact ? (t.value === 1 ? 'A' : 'M') : (t.value === 1 ? 'AUTO' : 'MAN');
      });
      ctx.watch([E + '/Drive/Running', E + '/Drive/Fault', E + '/Drive/Ready', E + '/Drive/StartBlocked'], function () {
        var trip = T.value(E + '/Drive/Fault'), run = T.value(E + '/Drive/Running');
        lamp.setAttribute('fill', trip ? 'var(--c-alm-critical)' : run ? 'var(--c-ok)' : T.value(E + '/Drive/StartBlocked') ? 'var(--c-alm-medium)' :
          T.value(E + '/Drive/Ready') ? 'var(--c-info)' : '#5e5e5e');
        lamp.setAttribute('class', trip ? 'blink' : '');
        screw.setAttribute('stroke', run ? 'var(--c-ok)' : '#777');
      });

      // key values
      var line = function (y, path, dec, unit, extraPath, extraUnit) {
        var t = S('text', { x: bx + 2, y: y, cls: 'svg-val-s', style: 'font-size:' + fs + 'px' }, eg);
        var upd = function () {
          var a = T.get(path), b = extraPath ? T.get(extraPath) : null;
          var s = a.quality === 'Good' ? a.value.toFixed(dec) : '###';
          UI.clear(t);
          t.appendChild(document.createTextNode(s));
          S('tspan', { cls: 'svg-unit', text: ' ' + unit }, t);
          if (b) {
            t.appendChild(document.createTextNode('  ' + (b.quality === 'Good' ? b.value.toFixed(0) : '###')));
            S('tspan', { cls: 'svg-unit', text: ' ' + extraUnit }, t);
          }
        };
        ctx.on(path, upd); if (extraPath) ctx.on(extraPath, upd);
      };
      line(y1 + lh, E + '/Throughput_PV', compact ? 0 : 1, 'kg/h');
      line(y1 + 2 * lh, E + '/Drive/Speed_PV', compact ? 0 : 1, 'rpm');
      line(y1 + 3 * lh, E + '/Melt/Pressure_PV', 0, 'bar', E + '/Melt/Temp_PV', '°C');

      heads.push({ x: headX, id: id, cls: T.value(E + '/Config/Material'), i: i });
    });

    /* ---------- melt lines: barrel head -> layer stub at the die ---------- */
    var CX = opts.CX, dieY = opts.dieY, half = opts.dieHalfW;
    var stubs = heads.map(function (h, i) { return CX - half + 2 * half * (i + 0.5) / n; });
    var left = [], right = [];
    heads.forEach(function (h, i) { (h.x < stubs[i] - 1 ? left : h.x > stubs[i] + 1 ? right : left).push(i); });
    left.sort(function (a, b) { return heads[a].x - heads[b].x; });        // outermost first
    right.sort(function (a, b) { return heads[b].x - heads[a].x; });
    var top = dieY + 6, span = Y_TOP - 10 - top;
    var route = function (list) {
      var gap = Math.min(9, span / Math.max(1, list.length));
      list.forEach(function (i, k) {
        var h = heads[i], y = top + k * gap, sx = stubs[i];
        S('polyline', { points: [h.x, Y_BAR + 4, h.x, y, sx, y, sx, dieY].join(' '), fill: 'none',
          stroke: UI.materialClass(h.cls), 'stroke-width': n > 8 ? 2.5 : 3, 'stroke-linejoin': 'round' }, meltG);
      });
    };
    route(left); route(right);
  };
})(window);
