/* =============================================================================
 * trends.js  -  Trends per line: multi-pen chart from the tag historian, roll / batch search
 *
 * Perspective: view "Screens/Trends"  params: lineId (+ optional set, roll, margin)
 *   Whole screen  ->  Power Chart: pens = tag history paths below [default]BFL/{lineId},
 *   Browse Tags panel (pen picker), realtime / historical mode (live / pause), X-Trace (cursor),
 *   mouse-wheel zoom and drag pan, axes on the left or right side, CSV export from the More menu.
 *   Pen sets: Dropdown + DB table `trend_penset` (relative paths), applied to props.pens by script.
 *   "Roll quality" pen set: one Power Chart plot per value (props.plots, relativeWeight), D-92.
 *   Roll / batch search: Named Query Rolls/Search (bfl.roll_log) run by the Search button only;
 *   a hit sets session.custom.lineId and props.config startDate / endDate (IGNITION-MAPPING.md 8c).
 *   Custom range: two DateTime inputs -> props.config.startDate / endDate (historical mode).
 *   Statistics: system.historian.queryAggregatedPoints (Minimum, Average, Maximum, StdDev).
 * All values come from HMI.History (1 s raw for 1 h, 30 s averages for 24 h; before the start
 * of recording a seeded simulation model, marked "simulated history").
 * Pen colours: fixed categorical order (8 slots, validated on the dark surface); a pen keeps
 * its colour while it is on the chart; slots 9 to 18 (roll quality, many extruders) repeat the
 * colours with a dotted line.
 * ========================================================================== */
(function (g) {
  'use strict';
  var HMI = g.HMI, T = HMI.Tags, UI = HMI.UI, H = HMI.History, el = UI.el, S = UI.svg;

  var COLORS = ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#008300', '#9085e9', '#e66767'];
  var MAX_PENS = 8, MAX_STRIP_PENS = 18, MAX_STRIPS = 8;
  var RANGES = [['10m', 600, '10 min'], ['1h', 3600, '1 h'], ['8h', 28800, '8 h'], ['24h', 86400, '24 h']];
  var MARGINS = [0, 5, 10];
  var SEARCH_LEVEL = 1;
  var SETS_KEY = 'bfl.trend.sets';
  var EV_COLOR = { roll: '#ececec', recipe: '#c792ea', cleaning: '#58a6e0' };
  var ST = {};                 // view state per line (Perspective: view custom properties)

  function lid(ctx) { return ctx.lineId || HMI.App.lineId(); }
  function root(ctx) { return ctx.root || HMI.App.root(); }
  function rel(path) { return path.split('/').slice(2).join('/'); }
  function color(slot) { return COLORS[slot % COLORS.length]; }
  function dash(p) { return isSP(p.path) ? '6 4' : p.slot >= COLORS.length ? '2 3' : null; }
  function p2(n) { return (n < 10 ? '0' : '') + n; }
  function dtLocal(t) { var d = new Date(t); return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()) + 'T' + p2(d.getHours()) + ':' + p2(d.getMinutes()); }
  function dmy(t) { var d = new Date(t); return p2(d.getDate()) + '.' + p2(d.getMonth() + 1) + '.' + String(d.getFullYear()).slice(2) + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes()); }
  function dur(ms) { var m = Math.round(ms / 60000); return Math.floor(m / 60) + ' h ' + p2(m % 60) + ' min'; }

  /* --------------------------------------------------------- naming -- */
  function groupOf(r) {
    var m = /^Extruder(\w)\/(.*)$/.exec(r);
    if (m) return /^Dosing\//.test(m[2]) ? 'Dosing ' + m[1] : /^Conveying\//.test(m[2]) ? 'Conveying ' + m[1] : 'Extruder ' + m[1];
    var top = r.split('/')[0];
    return { Status: 'Line', Die: 'Die', Cooling: 'Cooling', Bubble: 'Bubble', Gauge: 'Thickness', HaulOff: 'Haul-off', Treater: 'Treater', Winder: 'Winder' }[top] || top;
  }
  function nameOf(path) {
    var r = rel(path), t = T.get(path), m;
    if ((m = /Zone(\d+)\/Temp_PV$/.exec(r))) return (/^Die/.test(r) ? 'Die zone ' : 'Zone ') + m[1] + ' temperature';
    if ((m = /Comp(\d+)\/Flow_PV$/.exec(r))) return 'Comp ' + m[1] + ' flow (' + (T.value(path.replace('Flow_PV', 'Material')) || '') + ')';
    if ((m = /Dosing\/Comp(\d+)\/Level_Pct$/.exec(r))) return 'Comp ' + m[1] + ' hopper level (' + (T.value(path.replace('Level_Pct', 'Material')) || '') + ')';
    return t ? t.label : r;
  }
  function penLabel(path) { var gname = groupOf(rel(path)); return (gname === 'Line' ? '' : gname + ' · ') + nameOf(path); }
  function unitOf(path) { var t = T.get(path); return t && t.engUnit || ''; }
  function isSP(path) { return /_SP$/.test(path); }

  /* ------------------------------------------------------- pen sets -- */
  function builtinSets(r) {
    var ext = HMI.Schema.installedExtruders(r);
    var p = function (x) { return r + '/' + x; };
    var cap = function (list) { return list.slice(0, MAX_PENS); };
    return [
      { id: 'roll', name: 'Roll quality (one plot per value)', layout: 'strips', pens: [
        { path: p('Gauge/Thickness_PV'), plot: 0 }, { path: p('Gauge/TwoSigma_Pct'), plot: 1 }, { path: p('Bubble/Layflat_PV'), plot: 2 },
        { path: p('HaulOff/Speed_PV'), plot: 3 }, { path: p('Status/Output_PV'), plot: 4 }, { path: p('Cooling/FLH_PV'), plot: 5 }]
        .concat(ext.map(function (id) { return { path: p('Extruder' + id + '/Melt/Temp_PV'), plot: 6 }; })) },
      { id: 'temps', name: 'Extruder temperatures (melt)', pens: cap(ext.map(function (id) { return { path: p('Extruder' + id + '/Melt/Temp_PV'), axis: 'L' }; })) },
      { id: 'press', name: 'Pressures (melt and die)', pens: cap([{ path: p('Die/Pressure_PV'), axis: 'L' }].concat(ext.map(function (id) { return { path: p('Extruder' + id + '/Melt/Pressure_PV'), axis: 'L' }; }))) },
      { id: 'thick', name: 'Thickness and profile', pens: [{ path: p('Gauge/Thickness_PV'), axis: 'L' }, { path: p('Gauge/Thickness_SP'), axis: 'L' },
        { path: p('Gauge/Min_um'), axis: 'L' }, { path: p('Gauge/Max_um'), axis: 'L' }, { path: p('Gauge/TwoSigma_Pct'), axis: 'R' }] },
      { id: 'output', name: 'Output and line speed', pens: [{ path: p('Status/Output_PV'), axis: 'L' }, { path: p('Status/Output_SP'), axis: 'L' },
        { path: p('HaulOff/Speed_PV'), axis: 'R' }, { path: p('HaulOff/Speed_SP'), axis: 'R' }] }
    ];
  }
  function userSets() { try { return JSON.parse(g.localStorage.getItem(SETS_KEY) || '{}') || {}; } catch (e) { return {}; } }
  function saveUserSets(o) { try { g.localStorage.setItem(SETS_KEY, JSON.stringify(o)); return true; } catch (e) { return false; } }

  function state(ctx) {
    var id = lid(ctx);
    if (!ST[id]) {
      ST[id] = { pens: [], layout: 'axes', range: '1h', span: 3600000, end: null, custom: null, roll: null, margin: 5, open: {}, filter: '', setId: '', q: '', msg: '' };
      applySet(ctx, ST[id], builtinSets(root(ctx))[3]);
    }
    return ST[id];
  }
  function applySet(ctx, st, set) {
    st.pens = []; st.layout = set.layout || 'axes';
    set.pens.forEach(function (p) { if (H.isHistorized(p.path)) addPen(st, p.path, p.axis, p.plot); });
    st.setId = set.id;
  }
  function maxPens(st) { return st.layout === 'strips' ? MAX_STRIP_PENS : MAX_PENS; }
  function addPen(st, path, axis, plot) {
    if (st.pens.some(function (p) { return p.path === path; })) return true;
    if (st.pens.length >= maxPens(st)) return false;
    var used = st.pens.map(function (p) { return p.slot; }), slot = 0;
    while (used.indexOf(slot) >= 0) slot++;
    if (st.layout === 'strips') {
      if (plot == null) {
        var plots = st.pens.map(function (p) { return p.plot; });
        plot = plots.length ? Math.max.apply(null, plots) + 1 : 0;
        if (plot >= MAX_STRIPS) return false;
      }
      st.pens.push({ path: path, axis: 'L', plot: plot, slot: slot });
      return true;
    }
    if (!axis) {   // first unit -> left, second unit -> right, others follow a pen with the same unit
      var u = unitOf(path), same = st.pens.filter(function (p) { return unitOf(p.path) === u; })[0];
      axis = same ? same.axis : !st.pens.length ? 'L' : st.pens.some(function (p) { return p.axis === 'R'; }) ? 'L' : 'R';
    }
    st.pens.push({ path: path, axis: axis, plot: 0, slot: slot });
    return true;
  }

  /* --------------------------------------------------------- window -- */
  /** Time window shown: custom / roll window, else the range ending now (live) or at st.end (paused). */
  function windowOf(st) {
    var now = Date.now();
    if (st.custom) return { t0: st.custom.t0, t1: st.custom.t1 === null ? now : st.custom.t1, live: st.custom.t1 === null };
    var t1 = st.end || now, t0 = t1 - st.span, min = H.oldest();
    if (t0 < min) { t0 = min; t1 = t0 + st.span; }
    return { t0: t0, t1: t1, live: st.end === null };
  }
  function rollWindow(st) {
    var r = st.roll && HMI.Rolls.get(st.roll);
    return r ? { t0: r.start, t1: r.end === null ? Date.now() : r.end, rec: r } : null;
  }
  /** Show a roll: window = roll start - margin to roll end + margin (running roll: to now, live). */
  function setRollWindow(st, r) {
    var m = st.margin * 60000;
    st.roll = r.id;
    st.custom = { t0: r.start - m, t1: r.end === null ? null : Math.min(Date.now(), r.end + m) };
  }

  /* --------------------------------------------------------- scales -- */
  function nice(lo, hi, n) {
    if (!(hi > lo)) { var c = isFinite(lo) ? lo : 0; lo = c - 1; hi = c + 1; }
    var raw = (hi - lo) / n, mag = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / mag;
    var step = (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * mag;
    var a = Math.floor(lo / step) * step, b = Math.ceil(hi / step) * step, ticks = [];
    for (var x = a; x <= b + step / 2; x += step) ticks.push(Math.round(x / step) * step);
    return { lo: a, hi: b, ticks: ticks, step: step };
  }
  function timeTicks(t0, t1, px) {
    var span = (t1 - t0) / 1000, steps = [10, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400];
    var want = span / Math.max(2, px / 110), step = steps[steps.length - 1];
    for (var i = 0; i < steps.length; i++) if (steps[i] >= want) { step = steps[i]; break; }
    var out = [], d = new Date(t0), off = d.getTimezoneOffset() * 60000;
    var first = Math.ceil((t0 - off) / (step * 1000)) * step * 1000 + off;
    for (var t = first; t <= t1; t += step * 1000) out.push(t);
    return { ticks: out, step: step };
  }
  function hm(t, sec) { var d = new Date(t); return p2(d.getHours()) + ':' + p2(d.getMinutes()) + (sec ? ':' + p2(d.getSeconds()) : ''); }
  function tickLabel(t, step) { var d = new Date(t); return step >= 86400 || (d.getHours() === 0 && d.getMinutes() === 0 && step >= 3600) ? p2(d.getDate()) + '.' + p2(d.getMonth() + 1) + '.' : hm(t, step < 60); }
  function dec(path, v) { var t = T.get(path); var d = t && t.decimals != null ? t.decimals : 1; return Math.abs(v) >= 1000 ? 0 : d; }

  /** Min/max decimation to about `n` buckets (keeps peaks). */
  function decimate(d, t0, t1, n) {
    if (d.t.length <= n * 2) return d;
    var out = { t: [], v: [] }, bw = (t1 - t0) / n, b = -1, mn = null, mx = null;
    var flush = function () { if (mn) { if (mn.t < mx.t) { out.t.push(mn.t, mx.t); out.v.push(mn.v, mx.v); } else { out.t.push(mx.t, mn.t); out.v.push(mx.v, mn.v); } } };
    for (var i = 0; i < d.t.length; i++) {
      var k = Math.floor((d.t[i] - t0) / bw), v = d.v[i];
      if (k !== b) { flush(); b = k; mn = mx = null; }
      if (v !== v) continue;
      if (!mn || v < mn.v) mn = { t: d.t[i], v: v };
      if (!mx || v > mx.v) mx = { t: d.t[i], v: v };
    }
    flush();
    return out;
  }
  function valueAt(d, t) {
    if (!d.t.length) return NaN;
    var lo = 0, hi = d.t.length - 1;
    if (t <= d.t[0]) return d.v[0];
    if (t >= d.t[hi]) return d.v[hi];
    while (hi - lo > 1) { var m = (lo + hi) >> 1; if (d.t[m] <= t) lo = m; else hi = m; }
    return t - d.t[lo] < d.t[hi] - t ? d.v[lo] : d.v[hi];
  }
  /** Min, average, max and standard deviation of the samples between a and b (Ignition: queryAggregatedPoints). */
  function stats(d, a, b) {
    var n = 0, sum = 0, sq = 0, mn = Infinity, mx = -Infinity;
    for (var i = 0; i < d.t.length; i++) {
      var v = d.v[i]; if (v !== v || d.t[i] < a || d.t[i] > b) continue;
      n++; sum += v; sq += v * v; if (v < mn) mn = v; if (v > mx) mx = v;
    }
    var avg = n ? sum / n : NaN;
    return { n: n, min: n ? mn : NaN, avg: avg, max: n ? mx : NaN, sd: n > 1 ? Math.sqrt(Math.max(0, sq / n - avg * avg)) : NaN };
  }

  /* ---------------------------------------------------------- chart -- */
  function chartCard(ctx, st, rerenderLegend) {
    var card = el('div', { cls: 'card tr-chart' });
    var svg = S('svg', { cls: 'tr-svg' });
    var plot = el('div', { cls: 'tr-plot' }, svg);
    card.appendChild(plot);
    var W = 800, Hh = 400, M = { l: 60, r: 60, t: 24, b: 28 };
    var data = [], view = { t0: 0, t1: 0 }, drag = null, key = '', events = [], cache = null;
    var size = UI.autoSize(ctx, svg, function () { draw(); }, [900, 420]);
    var LANE = 18;

    function load(force) {
      var w = windowOf(st);
      var k = Math.round(w.t0 / 1000) + '|' + Math.round(w.t1 / 1000) + '|' + st.pens.map(function (p) { return p.path; }).join(',');
      if (!force && k === key) return;
      key = k; view = { t0: w.t0, t1: w.t1, live: w.live };
      data = st.pens.map(function (p) { return H.queryRange(p.path, w.t0, w.t1); });
      events = HMI.Rolls.events(lid(ctx), w.t0, w.t1);
      cache = null;
    }
    function x(t) { return M.l + (t - view.t0) / (view.t1 - view.t0) * (W - M.l - M.r); }
    function tAt(px) { return view.t0 + (px - M.l) / (W - M.l - M.r) * (view.t1 - view.t0); }

    function draw(force) {
      var sz = size(); W = sz.w; Hh = sz.h;
      var strips = st.layout === 'strips';
      var hasR = !strips && st.pens.some(function (p) { return p.axis === 'R'; }), hasL = strips || st.pens.some(function (p) { return p.axis === 'L'; });
      M.l = hasL || !hasR ? 62 : 14; M.r = hasR ? 62 : 14; M.t = 6 + LANE;
      load(force);
      UI.clear(svg);
      var pw = W - M.l - M.r, ph = Hh - M.t - M.b;
      // plot areas: one in the axes layout, one per strip in the strips layout (Power Chart props.plots)
      var plots = [];
      if (strips) {
        var ids = []; st.pens.forEach(function (p) { if (ids.indexOf(p.plot) < 0) ids.push(p.plot); });
        ids.sort(function (a, b) { return a - b; });
        var gap = 6, hgt = (ph - gap * (Math.max(1, ids.length) - 1)) / Math.max(1, ids.length);
        ids.forEach(function (id, i) { plots.push({ id: id, top: M.t + i * (hgt + gap), h: hgt }); });
        if (!plots.length) plots.push({ id: 0, top: M.t, h: ph });
      } else plots.push({ id: 0, top: M.t, h: ph });
      var scaleKey = function (p) { return strips ? 'P' + p.plot : p.axis; };
      var scales = {};
      plots.forEach(function (pl) {
        (strips ? ['P' + pl.id] : ['L', 'R']).forEach(function (sk) {
          var lo = Infinity, hi = -Infinity, units = [], names = [];
          st.pens.forEach(function (p, i) {
            if (scaleKey(p) !== sk) return;
            var u = unitOf(p.path); if (units.indexOf(u) < 0) units.push(u);
            names.push(nameOf(p.path));
            data[i].v.forEach(function (v) { if (v === v) { if (v < lo) lo = v; if (v > hi) hi = v; } });
          });
          if (!units.length) return;
          if (!isFinite(lo)) { lo = 0; hi = 1; }
          var pad = (hi - lo) * 0.08 || Math.max(Math.abs(hi) * 0.02, 0.5);
          var s = nice(lo >= 0 ? Math.max(0, lo - pad) : lo - pad, hi + pad, Math.max(2, Math.floor(pl.h / (strips ? 26 : 60))));
          s.units = units; s.pl = pl;
          s.label = strips ? (names.length > 2 ? groupLabel(names) : names.join(', ')) : units.join(', ');
          s.y = function (v) { return pl.top + pl.h - (v - s.lo) / (s.hi - s.lo) * pl.h; };
          scales[sk] = s;
        });
      });
      // roll window shading (under everything) and simulated-history marker
      var rw = rollWindow(st);
      plots.forEach(function (pl) {
        S('rect', { x: M.l, y: pl.top, width: pw, height: pl.h, fill: '#262626', stroke: '#454545' }, svg);
        if (rw && rw.t1 > view.t0 && rw.t0 < view.t1) {
          var a = Math.max(M.l, x(rw.t0)), b = Math.min(M.l + pw, x(rw.t1));
          S('rect', { x: a, y: pl.top, width: Math.max(0, b - a), height: pl.h, cls: 'tr-rollband' }, svg);
        }
      });
      var live = H.liveSince();
      if (H.hasArchive() && view.t0 < live) {
        var xs = Math.min(M.l + pw, x(live));
        S('rect', { x: M.l, y: M.t - LANE + 2, width: Math.max(0, xs - M.l), height: 3, cls: 'tr-simbar' }, svg);
        var sl = S('text', { x: M.l + 4, y: Hh - 3, cls: 'tr-simtxt' }, svg); sl.textContent = 'Simulated history (seeded model) before ' + hm(live);
        if (xs < M.l + pw) S('line', { x1: xs, x2: xs, y1: M.t, y2: M.t + ph, cls: 'tr-simline' }, svg);
      }
      // grid and axes
      plots.forEach(function (pl) {
        var sk = strips ? 'P' + pl.id : scales.L ? 'L' : 'R', s = scales[sk];
        if (s) s.ticks.forEach(function (v) { var y = s.y(v); if (y < pl.top - 0.5 || y > pl.top + pl.h + 0.5) return; S('line', { x1: M.l, x2: M.l + pw, y1: y, y2: y, stroke: '#3a3a3a' }, svg); });
      });
      var tt = timeTicks(view.t0, view.t1, pw);
      tt.ticks.forEach(function (t) {
        var xx = x(t);
        plots.forEach(function (pl) { S('line', { x1: xx, x2: xx, y1: pl.top, y2: pl.top + pl.h, stroke: '#3a3a3a' }, svg); });
        var lbl = S('text', { x: xx, y: Hh - 15, 'text-anchor': 'middle', cls: 'tr-tick' }, svg); lbl.textContent = tickLabel(t, tt.step);
      });
      Object.keys(scales).forEach(function (sk) {
        var s = scales[sk], side = sk === 'R' ? 'R' : 'L';
        var ax = side === 'L' ? M.l - 6 : M.l + pw + 6;
        var ticks = strips ? [s.ticks[0], s.ticks[s.ticks.length - 1]] : s.ticks;
        ticks.forEach(function (v) {
          var y = s.y(v); if (y < s.pl.top - 0.5 || y > s.pl.top + s.pl.h + 0.5) return;
          var tx = S('text', { x: ax, y: y + (strips ? (v === s.ticks[0] ? -1 : 9) : 4), 'text-anchor': side === 'L' ? 'end' : 'start', cls: 'tr-tick' }, svg);
          tx.textContent = T.fmtNum(v, s.step < 1 ? (s.step < 0.1 ? 2 : 1) : 0);
        });
        if (strips) { var nt = S('text', { x: M.l + 6, y: s.pl.top + 12, cls: 'tr-unit tr-strip' }, svg); nt.textContent = s.label + (s.units[0] ? ' (' + s.units.join(', ') + ')' : ''); }
        else { var ut = S('text', { x: side === 'L' ? 6 : W - 6, y: M.t - 6, 'text-anchor': side === 'L' ? 'start' : 'end', cls: 'tr-unit' }, svg); ut.textContent = s.units.join(', '); }
      });
      // pens
      var defs = S('defs', null, svg);
      st.pens.forEach(function (p, i) {
        var s = scales[scaleKey(p)]; if (!s) return;
        var cid = 'trclip' + lid(ctx) + '_' + s.pl.id;
        if (!svg.querySelector('#' + cid)) S('rect', { x: M.l, y: s.pl.top, width: pw, height: s.pl.h }, S('clipPath', { id: cid }, defs));
        var gp = S('g', { 'clip-path': 'url(#' + cid + ')' }, svg);
        var d = decimate(data[i], view.t0, view.t1, Math.max(50, Math.round(pw))), pts = '', seg = [];
        for (var k = 0; k < d.t.length; k++) {
          var v = d.v[k];
          if (v !== v) { if (pts) { seg.push(pts); pts = ''; } continue; }
          pts += (pts ? ' ' : '') + x(d.t[k]).toFixed(1) + ',' + s.y(v).toFixed(1);
        }
        if (pts) seg.push(pts);
        seg.forEach(function (pp) {
          S('polyline', { points: pp, fill: 'none', stroke: color(p.slot), 'stroke-width': strips ? 1.6 : 2, 'stroke-linejoin': 'round', 'stroke-dasharray': dash(p) }, gp);
        });
      });
      // events: lane above the plots, roll and recipe changes as lines through all plots
      var lane = S('g', { cls: 'tr-lane' }, svg);
      events.forEach(function (e) {
        if (e.ts < view.t0 || e.ts > view.t1) return;
        var ex = x(e.ts), col = e.type === 'alarm' ? 'var(--c-alm-' + String(e.prio || 'low').toLowerCase() + ')' : EV_COLOR[e.type];
        if (e.type === 'roll' || e.type === 'recipe') plots.forEach(function (pl) { S('line', { x1: ex, x2: ex, y1: pl.top, y2: pl.top + pl.h, stroke: col, 'stroke-width': 1, 'stroke-dasharray': e.type === 'roll' ? '4 3' : '2 2', opacity: 0.75 }, svg); });
        var mk = e.type === 'alarm' ? S('path', { d: 'M' + ex + ' ' + (M.t - 4) + ' l-5 -9 h10 z', fill: col }, lane)
          : e.type === 'recipe' ? S('path', { d: 'M' + ex + ' ' + (M.t - 14) + ' l5 5 l-5 5 l-5 -5 z', fill: col }, lane)
          : e.type === 'roll' ? S('rect', { x: ex - 1.5, y: M.t - 15, width: 3, height: 12, fill: col }, lane)
          : S('line', { x1: ex, x2: ex, y1: M.t - 12, y2: M.t - 3, stroke: col, 'stroke-width': 2 }, lane);
        var ti = S('title', null, mk); ti.textContent = dmy(e.ts) + '  ' + e.text;
      });
      // cursor (X-Trace)
      if (st.cursor && st.cursor >= view.t0 && st.cursor <= view.t1) {
        var cx = x(st.cursor);
        S('line', { x1: cx, x2: cx, y1: M.t, y2: M.t + ph, stroke: '#ececec', 'stroke-width': 1 }, svg);
        var ct = S('text', { x: Math.min(Math.max(cx, M.l + 40), M.l + pw - 40), y: M.t - 6, 'text-anchor': 'middle', cls: 'tr-cur' }, svg);
        ct.textContent = hm(st.cursor, true);
        st.pens.forEach(function (p, i) {
          var s = scales[scaleKey(p)], v = valueAt(data[i], st.cursor); if (!s || v !== v) return;
          S('circle', { cx: cx, cy: s.y(v), r: 4, fill: color(p.slot), stroke: '#262626', 'stroke-width': 2 }, svg);
        });
      }
      if (drag && Math.abs(drag.x1 - drag.x0) > 3) {
        S('rect', { x: Math.min(drag.x0, drag.x1), y: M.t, width: Math.abs(drag.x1 - drag.x0), height: ph, fill: 'rgba(88,166,224,0.18)', stroke: 'var(--c-info)' }, svg);
      }
      if (!st.pens.length) { var e2 = S('text', { x: M.l + pw / 2, y: M.t + ph / 2, 'text-anchor': 'middle', cls: 'tr-unit' }, svg); e2.textContent = 'Add pens from the tag list or pick a pen set'; }
      if (!cache) {      // statistics: over the roll window when a roll is shown, else over the visible window
        var a2 = rw ? Math.max(rw.t0, view.t0) : view.t0, b2 = rw ? Math.min(rw.t1, view.t1) : view.t1;
        cache = { stats: data.map(function (d) { return stats(d, a2, b2); }), over: rw ? 'roll' : 'window', a: a2, b: b2 };
      }
      rerenderLegend(data, view, cache);
    }
    function groupLabel(names) { return names.length + ' pens: ' + names[0].replace(/ \(.*$/, '') + (/(melt|temperature)/i.test(names[0]) ? 's' : ''); }

    // interaction: cursor, drag-to-zoom, wheel zoom
    function px(ev) { var r = svg.getBoundingClientRect(); return (ev.clientX - r.left) * (W / r.width); }
    svg.addEventListener('mousedown', function (ev) { var p = px(ev); if (p < M.l || p > W - M.r) return; drag = { x0: p, x1: p }; });
    svg.addEventListener('mousemove', function (ev) {
      var p = px(ev);
      if (drag) { drag.x1 = Math.max(M.l, Math.min(W - M.r, p)); }
      if (p >= M.l && p <= W - M.r) st.cursor = tAt(p);
      draw();
    });
    g.addEventListener('mouseup', onUp);
    ctx.add(function () { g.removeEventListener('mouseup', onUp); });
    function onUp() {
      if (!drag) return;
      var a = Math.min(drag.x0, drag.x1), b = Math.max(drag.x0, drag.x1);
      drag = null;
      if (b - a > 10) setWindow(tAt(a), tAt(b));
      draw();
    }
    svg.addEventListener('wheel', function (ev) {
      ev.preventDefault();
      var tc = st.cursor || (view.t0 + view.t1) / 2, k = ev.deltaY > 0 ? 1.5 : 1 / 1.5;
      zoomAround(tc, k);
    }, { passive: false });

    function setWindow(t0, t1) {           // any zoom or pan: paused at a fixed window
      var min = H.oldest(), now = Date.now();
      var span = Math.min(H.hasArchive() ? H.ARCHIVE_SPAN_S * 1000 : H.LONG_SPAN_S * 1000, Math.max(60000, t1 - t0));
      t1 = Math.min(now, Math.max(t1, min + span)); t0 = t1 - span;
      st.custom = null; st.span = span; st.end = t1 >= now - 1000 ? null : t1;
      api.changed(); draw();
    }
    function zoomAround(tc, k) {
      var span = (view.t1 - view.t0) * k, f = (tc - view.t0) / (view.t1 - view.t0 || 1);
      setWindow(tc - f * span, tc + (1 - f) * span);
    }

    var api = {
      el: card, draw: draw, data: function () { return { data: data, view: view, stats: cache, events: events }; },
      changed: function () {},
      zoom: function (k) { zoomAround((view.t0 + view.t1) / 2, k); },
      pan: function (dir) { var sp = view.t1 - view.t0; setWindow(view.t0 + dir * sp / 2, view.t1 + dir * sp / 2); },
      events: function () { return events; }
    };
    // live refresh (live range or a running roll)
    var last = 0;
    ctx.every(1000, function () {
      var w = windowOf(st);
      if (!w.live) return;
      var every = w.t1 - w.t0 <= 3600000 ? 1000 : 5000;
      if (Date.now() - last >= every) { last = Date.now(); draw(); }
    });
    return api;
  }

  /* ---------------------------------------------------------- legend -- */
  function legend(ctx, st, onChange) {
    var box = el('div', { cls: 'card tr-legend' });
    var tb = el('table', { cls: 'tbl tr-ltbl' });
    box.appendChild(tb);
    return {
      el: box,
      render: function (data, view, sc) {
        UI.clear(tb);
        var strips = st.layout === 'strips';
        var over = sc && sc.over === 'roll' ? ' (roll)' : '';
        tb.appendChild(el('tr', null, ['', 'Pen', strips ? 'Plot' : 'Axis', st.cursor ? 'At ' + hm(st.cursor, true) : 'Current', 'Min' + over, 'Avg' + over, 'Max' + over, 'Std dev' + over, 'Unit', '']
          .map(function (h, i) { return el('th', { cls: i >= 3 && i <= 7 ? 'r' : '', text: h }); })));
        st.pens.forEach(function (p, i) {
          var d = data[i] || { t: [], v: [] }, s = sc && sc.stats[i] || {};
          var cur = st.cursor ? valueAt(d, st.cursor) : T.value(p.path);
          var f = function (v) { return v === v && v != null && isFinite(v) ? T.fmtNum(v, dec(p.path, v)) : '–'; };
          var fs = function (v) { return v === v && v != null && isFinite(v) ? T.fmtNum(v, Math.min(3, dec(p.path, v) + 1)) : '–'; };
          tb.appendChild(el('tr', null, [
            el('td', null, el('i', { cls: 'tr-sw' + (isSP(p.path) ? ' sp' : p.slot >= COLORS.length ? ' dot' : ''), style: { borderColor: color(p.slot), background: isSP(p.path) || p.slot >= COLORS.length ? 'transparent' : color(p.slot) } })),
            el('td', { text: penLabel(p.path), title: rel(p.path) }),
            strips ? el('td', { cls: 'dim', text: String(p.plot + 1) }) :
              el('td', null, el('span', { cls: 'seg tr-ax' }, ['L', 'R'].map(function (sd) {
                return el('button', { cls: p.axis === sd ? 'sel' : '', text: sd, onclick: function () { p.axis = sd; onChange(); } });
              }))),
            el('td', { cls: 'r num', text: f(cur) }), el('td', { cls: 'r num dim', text: f(s.min) }), el('td', { cls: 'r num dim', text: f(s.avg) }),
            el('td', { cls: 'r num dim', text: f(s.max) }), el('td', { cls: 'r num dim', text: fs(s.sd) }), el('td', { cls: 'dim', text: unitOf(p.path) }),
            el('td', null, el('button', { cls: 'btn tr-x', text: '×', title: 'Remove pen', onclick: function () { st.pens.splice(i, 1); st.setId = ''; onChange(true); } }))
          ]));
        });
        if (!st.pens.length) tb.appendChild(el('tr', null, el('td', { colspan: 10, cls: 'dim', text: 'No pens.' })));
      }
    };
  }

  /* ---------------------------------------------------------- picker -- */
  function picker(ctx, st, onChange) {
    var r = root(ctx);
    var box = el('div', { cls: 'card tr-pick' });
    var capTxt = el('span', { cls: 'right' });
    box.appendChild(el('div', { cls: 'card-h' }, ['Tags', capTxt]));
    var search = el('input', { cls: 'inp tr-search', placeholder: 'Filter tags', value: st.filter || '' });
    box.appendChild(el('div', { cls: 'tr-sbox' }, search));
    var list = el('div', { cls: 'tr-tree' });
    box.appendChild(list);
    var groups = {}, order = [];
    H.paths(r).forEach(function (p) {
      var gname = groupOf(rel(p));
      if (!groups[gname]) { groups[gname] = []; order.push(gname); }
      groups[gname].push(p);
    });
    var draw = function () {
      capTxt.textContent = 'max ' + maxPens(st) + ' pens';
      UI.clear(list);
      var f = (st.filter || '').toLowerCase();
      order.forEach(function (gname) {
        var items = groups[gname].filter(function (p) { return !f || (gname + ' ' + nameOf(p) + ' ' + rel(p)).toLowerCase().indexOf(f) >= 0; });
        if (!items.length) return;
        var open = f ? true : !!st.open[gname];
        var on = st.pens.filter(function (pp) { return groupOf(rel(pp.path)) === gname; }).length;
        list.appendChild(el('div', { cls: 'tr-grp' + (open ? ' open' : ''), onclick: function () { st.open[gname] = !st.open[gname]; draw(); } },
          [el('span', { cls: 'car', text: open ? '▾' : '▸' }), gname, el('span', { cls: 'dim', text: on ? ' · ' + on + ' on chart' : '' })]));
        if (!open) return;
        items.forEach(function (p) {
          var pen = st.pens.filter(function (pp) { return pp.path === p; })[0];
          list.appendChild(el('div', { cls: 'tr-item' + (pen ? ' on' : ''), title: rel(p), onclick: function () {
            if (pen) st.pens.splice(st.pens.indexOf(pen), 1);
            else if (!addPen(st, p)) { UI.toast('Maximum ' + maxPens(st) + ' pens' + (st.layout === 'strips' ? ' or ' + MAX_STRIPS + ' plots' : '') + '. Remove one first.', true); return; }
            st.setId = ''; onChange(true); draw();
          } }, [el('i', { cls: 'tr-sw', style: pen ? { background: color(pen.slot), borderColor: color(pen.slot) } : {} }), nameOf(p), el('span', { cls: 'dim', text: ' ' + unitOf(p) })]));
        });
      });
    };
    search.addEventListener('input', function () { st.filter = search.value; draw(); });
    draw();
    return { el: box, draw: draw };
  }

  /* ----------------------------------------------------------- export -- */
  function exportCsv(ctx, st, chart) {
    if (!st.pens.length) { UI.toast('No pens to export', true); return; }
    var d = chart.data(), view = d.view, cols = d.data, sc = d.stats;
    var times = {}, idx = [];
    cols.forEach(function (c) { c.t.forEach(function (t) { var k = Math.round(t / 1000); if (!times[k]) { times[k] = 1; idx.push(k); } }); });
    idx.sort(function (a, b) { return a - b; });
    var maps = cols.map(function (c) { var m = {}; c.t.forEach(function (t, i) { m[Math.round(t / 1000)] = c.v[i]; }); return m; });
    var iso = function (t) { var x = new Date(t * 1000);
      return x.getFullYear() + '-' + p2(x.getMonth() + 1) + '-' + p2(x.getDate()) + ' ' + p2(x.getHours()) + ':' + p2(x.getMinutes()) + ':' + p2(x.getSeconds()); };
    var q = function (s) { return '"' + String(s == null ? '' : s).replace(/"/g, '""') + '"'; };
    var num = function (v, i) { return v === v && v != null && isFinite(v) ? v.toFixed(dec(st.pens[i].path, v) + 1) : ''; };
    var lines = [];
    // header rows: roll information, window and data source, statistics; then the samples
    var rw = rollWindow(st), r = rw && rw.rec;
    lines.push([q('BFL trend export'), q('Line'), q(lid(ctx)), q('Exported'), q(iso(Math.round(Date.now() / 1000)))].join(','));
    if (r) {
      [['Batch', r.batch], ['Roll', r.rollNo], ['Order', r.order], ['Product', r.product], ['Recipe', r.recipe],
        ['Roll start', iso(Math.round(r.start / 1000))], ['Roll end', r.end === null ? 'running' : iso(Math.round(r.end / 1000))],
        ['Duration', dur((r.end === null ? Date.now() : r.end) - r.start)], ['Length m', Math.round(HMI.Rolls.lengthOf(r))], ['Winder station', r.station], ['User', r.user]]
        .forEach(function (kv) { lines.push(q(kv[0]) + ',' + q(kv[1])); });
    }
    lines.push(q('Window start') + ',' + q(iso(Math.round(view.t0 / 1000))));
    lines.push(q('Window end') + ',' + q(iso(Math.round(view.t1 / 1000))));
    if (r) lines.push(q('Margin min') + ',' + q(st.margin));
    if (H.hasArchive() && view.t0 < H.liveSince()) lines.push(q('Data source') + ',' + q('Simulated history (seeded model) before ' + iso(Math.round(H.liveSince() / 1000))));
    lines.push('');
    lines.push([q('Statistic' + (sc && sc.over === 'roll' ? ' (roll window)' : ' (window)'))].concat(st.pens.map(function (p) { return q(rel(p.path)); })).join(','));
    [['Min', 'min'], ['Average', 'avg'], ['Max', 'max'], ['Std dev', 'sd'], ['Samples', 'n']].forEach(function (row) {
      lines.push([q(row[0])].concat(st.pens.map(function (p, i) { var v = sc && sc.stats[i] ? sc.stats[i][row[1]] : NaN; return row[1] === 'n' ? String(v) : num(v, i); })).join(','));
    });
    lines.push('');
    lines.push(['Time'].concat(st.pens.map(function (p) { return q(rel(p.path) + (unitOf(p.path) ? ' [' + unitOf(p.path) + ']' : '')); })).join(','));
    idx.forEach(function (k) { lines.push([iso(k)].concat(maps.map(function (m, i) { return num(m[k], i); })).join(',')); });
    var name = 'BFL_' + lid(ctx) + '_' + (r ? r.batch : 'trend_' + iso(Math.round(view.t0 / 1000)).replace(/[-: ]/g, '').slice(0, 12)) + '.csv';
    api.lastCsv = lines.join('\r\n') + '\r\n';
    try {
      var blob = new Blob([api.lastCsv], { type: 'text/csv' });
      var a = el('a', { href: URL.createObjectURL(blob), download: name });
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
      UI.toast('Exported ' + idx.length + ' rows to ' + name);
    } catch (e) { UI.toast('Export failed: ' + e.message, true); }
  }
  var api = HMI.Trends = { lastCsv: '' };

  function saveSetDialog(ctx, st, done) {
    if (!st.pens.length) { UI.toast('No pens to save', true); return; }
    var inp, msg;
    UI.popup({
      title: 'Save pen set', cls: 'rc-dlg', modal: true,
      body: function (b) {
        inp = el('input', { cls: 'inp', maxlength: 40, placeholder: 'e.g. Extruder B barrel' });
        b.appendChild(el('div', { cls: 'rc-form' }, [el('label', { text: 'Name' }), inp]));
        b.appendChild(el('div', { cls: 'dim', style: { marginTop: '8px' }, text: st.pens.length + ' pens. Sets store line-relative paths and work on every line where the tags are installed.' }));
        msg = el('div', { cls: 'kp-msg' }); b.appendChild(msg);
        setTimeout(function () { try { inp.focus(); } catch (e) { /* ignore */ } }, 0);
      },
      footer: function (f, pctx, papi) {
        f.appendChild(el('button', { cls: 'btn', text: 'Cancel', onclick: papi.close }));
        f.appendChild(el('button', { cls: 'btn primary', text: 'Save', onclick: function () {
          var n = inp.value.trim();
          if (n.length < 2) { msg.textContent = 'Enter a name'; return; }
          var sets = userSets();
          sets[n] = { layout: st.layout, pens: st.pens.map(function (p) { return { rel: rel(p.path), axis: p.axis, plot: p.plot }; }) };
          if (!saveUserSets(sets)) { msg.textContent = 'Browser storage is not available'; return; }
          st.setId = 'u:' + n; papi.close(); UI.toast('Pen set "' + n + '" saved'); done();
        } }));
      }
    });
  }

  /* ------------------------------------------------- roll / batch search -- */
  /** Run the search (Ignition: Named Query Rolls/Search). Level 1 and up. */
  function runSearch(ctx, st, text, show) {
    if (!HMI.Security.canWrite(SEARCH_LEVEL)) { st.msg = 'Roll search needs ' + HMI.Security.levelName(SEARCH_LEVEL) + ' (level ' + SEARCH_LEVEL + ') or higher. Log in first.'; show(); return; }
    var q = String(text || '').trim();
    st.q = q;
    if (q.length < 2) { st.msg = 'Enter at least 2 characters of a roll or batch number.'; show(); return; }
    var hits = HMI.Rolls.search(q, 200);
    if (!hits.length) { st.msg = 'No roll or batch matches "' + q + '" in the last 7 days.'; show(); return; }
    st.msg = '';
    if (hits.length === 1) { openRoll(ctx, st, hits[0]); return; }
    pickList(ctx, st, q, hits);
    show();
  }
  function pickList(ctx, st, q, hits) {
    UI.popup({
      title: hits.length + (hits.length >= 200 ? '+' : '') + ' rolls match "' + q + '"', cls: 'tr-pickdlg',
      body: function (b, pctx, papi) {
        b.appendChild(el('div', { cls: 'dim', style: { fontSize: '12px', marginBottom: '6px' }, text: 'Newest first. Pick a roll to load it in Trends.' }));
        var wrap = el('div', { cls: 'tr-picklist' });
        var tb = el('table', { cls: 'tbl tr-picktbl' });
        tb.appendChild(el('tr', null, ['Batch', 'Roll', 'Line', 'Start', 'End', 'Product'].map(function (h) { return el('th', { text: h }); })));
        hits.forEach(function (r) {
          tb.appendChild(el('tr', { cls: 'rl-row clickable', onclick: function () { papi.close(); openRoll(ctx, st, r); } }, [
            el('td', { cls: 'num', text: r.batch }), el('td', { cls: 'num', text: String(r.rollNo) }), el('td', { text: r.line }),
            el('td', { cls: 'num', text: dmy(r.start) }), el('td', { cls: 'num', text: r.end === null ? 'running' : dmy(r.end) }), el('td', { text: r.product })]));
        });
        wrap.appendChild(tb); b.appendChild(wrap);
      }
    });
  }
  /** Load a roll: switch to its line, set the roll window and the Roll quality pen set. */
  function openRoll(ctx, st, r) {
    var prm = { roll: r.id, margin: st.margin };
    if (r.line !== lid(ctx)) { HMI.App.setLine(r.line, 'trends', prm); return; }
    HMI.App.navigate('trends', prm);
  }

  function eventsDialog(ctx, st, chart) {
    var evs = chart.events(), rw = rollWindow(st);
    UI.popup({
      title: 'Events ' + (rw ? 'during roll ' + rw.rec.rollNo + ' (' + rw.rec.batch + ')' : 'in the window'), cls: 'tr-pickdlg',
      body: function (b) {
        var inRoll = rw ? evs.filter(function (e) { return e.ts >= rw.t0 && e.ts <= rw.t1; }) : evs;
        var cnt = {}; inRoll.forEach(function (e) { cnt[e.type] = (cnt[e.type] || 0) + 1; });
        b.appendChild(el('div', { cls: 'dim', style: { fontSize: '12px', marginBottom: '6px' }, text: (rw ? 'Inside the roll window: ' : 'In the window: ') +
          ['alarm', 'recipe', 'cleaning', 'roll'].map(function (k) { return (cnt[k] || 0) + ' ' + { alarm: 'alarms', recipe: 'recipe changes', cleaning: 'cleaning cycles', roll: 'roll changes' }[k]; }).join(', ') +
          (rw && evs.length > inRoll.length ? '. Events in the margins are listed dimmed.' : '') }));
        var wrap = el('div', { cls: 'tr-picklist' }), tb = el('table', { cls: 'tbl tr-picktbl' });
        tb.appendChild(el('tr', null, ['Time', 'Type', 'Event'].map(function (h) { return el('th', { text: h }); })));
        evs.forEach(function (e) {
          var inside = !rw || (e.ts >= rw.t0 && e.ts <= rw.t1);
          tb.appendChild(el('tr', { cls: inside ? '' : 'dim' }, [el('td', { cls: 'num', text: dmy(e.ts) }),
            el('td', null, [el('i', { cls: 'tr-evdot', style: { background: e.type === 'alarm' ? 'var(--c-alm-' + String(e.prio || 'low').toLowerCase() + ')' : EV_COLOR[e.type] } }), ' ' + e.type]), el('td', { text: e.text })]));
        });
        if (!evs.length) tb.appendChild(el('tr', null, el('td', { colspan: 3, cls: 'dim', text: 'No events.' })));
        wrap.appendChild(tb); b.appendChild(wrap);
      }
    });
  }

  /* ----------------------------------------------------------- screen -- */
  HMI.Screens.register({
    id: 'trends',
    title: 'Trends',
    nav: { label: 'Trends', icon: 'trends' },
    view: 'Screens/Trends',
    render: function (view, ctx, prm) {
      var st = state(ctx), r = root(ctx);
      if (prm.set) { var bs = builtinSets(r).filter(function (s) { return s.id === prm.set; })[0]; if (bs) applySet(ctx, st, bs); }
      if (prm.roll) {
        var rec = HMI.Rolls.get(prm.roll);
        if (rec && rec.line === lid(ctx)) {
          if (prm.margin != null) st.margin = prm.margin;
          setRollWindow(st, rec);
          applySet(ctx, st, builtinSets(r)[0]);
          st.msg = '';
        }
        prm.roll = null;                      // loaded once; later visits keep the view state
      }
      var wrap = el('div', { cls: 'scr tr' });

      // toolbar 1: pen sets, ranges, zoom, live, export
      var bar = el('div', { cls: 'card tr-bar' });
      var setSel = el('select', { cls: 'inp tr-set' });
      var fillSets = function () {
        UI.clear(setSel);
        setSel.appendChild(el('option', { value: '', text: st.setId ? '' : 'Custom pens' }));
        var og1 = el('optgroup', { label: 'Standard sets' });
        builtinSets(r).forEach(function (s) { og1.appendChild(el('option', { value: s.id, text: s.name })); });
        setSel.appendChild(og1);
        var us = userSets(), names = Object.keys(us);
        if (names.length) {
          var og2 = el('optgroup', { label: 'Saved sets' });
          names.forEach(function (n) { og2.appendChild(el('option', { value: 'u:' + n, text: n })); });
          setSel.appendChild(og2);
        }
        setSel.value = st.setId || '';
      };
      setSel.addEventListener('change', function () {
        var v = setSel.value; if (!v) return;
        if (v.indexOf('u:') === 0) {
          var us = userSets()[v.slice(2)] || [];
          var def = Array.isArray(us) ? { pens: us } : us;      // older saved sets are plain pen lists
          applySet(ctx, st, { id: v, layout: def.layout, pens: def.pens.map(function (p) { return { path: r + '/' + p.rel, axis: p.axis, plot: p.plot }; }) });
        } else applySet(ctx, st, builtinSets(r).filter(function (s) { return s.id === v; })[0]);
        refresh(true);
      });
      var rangeSeg = el('span', { cls: 'seg' });
      var liveBtn = el('button', { cls: 'btn tr-live' });
      var info = el('span', { cls: 'tr-info dim' });
      var tbtn = function (txt, title, fn) { return el('button', { cls: 'btn tr-b', text: txt, title: title, onclick: fn }); };
      bar.appendChild(el('span', { cls: 'k dim', text: 'Pen set' })); bar.appendChild(setSel);
      bar.appendChild(tbtn('Save set', 'Save the current pens as a pen set', function () { saveSetDialog(ctx, st, function () { fillSets(); }); }));
      bar.appendChild(tbtn('Delete set', 'Delete the selected saved set', function () {
        if (st.setId.indexOf('u:') !== 0) { UI.toast('Select a saved set to delete', true); return; }
        var n = st.setId.slice(2);
        UI.confirm('Delete pen set', 'Delete the saved pen set "' + n + '"?', function () { var us = userSets(); delete us[n]; saveUserSets(us); st.setId = ''; fillSets(); }, 'Delete');
      }));
      bar.appendChild(el('span', { cls: 'tr-sep' }));
      bar.appendChild(rangeSeg);
      bar.appendChild(tbtn('◀', 'Back half a range', function () { chart.pan(-1); }));
      bar.appendChild(tbtn('▶', 'Forward half a range', function () { chart.pan(1); }));
      bar.appendChild(tbtn('Zoom in', 'Zoom in (or drag across the chart, or mouse wheel)', function () { chart.zoom(1 / 2); }));
      bar.appendChild(tbtn('Zoom out', 'Zoom out', function () { chart.zoom(2); }));
      bar.appendChild(liveBtn);
      bar.appendChild(tbtn('Export CSV', 'Export the visible data of all pens to CSV (with roll information and statistics)', function () { exportCsv(ctx, st, chart); }));
      wrap.appendChild(bar);

      // toolbar 2: roll / batch search and custom time range
      var bar2 = el('div', { cls: 'card tr-bar tr-bar2' });
      var qIn = el('input', { cls: 'inp tr-q', placeholder: 'Roll or batch number', value: st.q || '', title: 'Part of a batch or roll number, e.g. 20261114 or L02-2026' });
      var msg = el('span', { cls: 'tr-msg' });
      var showMsg = function () { msg.textContent = st.msg || ''; msg.style.display = st.msg ? '' : 'none'; };
      var doSearch = function () { runSearch(ctx, st, qIn.value, showMsg); };
      qIn.addEventListener('keydown', function (e) { if (e.key === 'Enter') doSearch(); });
      var marginSeg = el('span', { cls: 'seg tr-margin', title: 'Time shown before and after the roll' });
      var fillMargin = function () {
        UI.clear(marginSeg);
        MARGINS.forEach(function (m) {
          marginSeg.appendChild(el('button', { cls: st.margin === m ? 'sel' : '', text: m + ' min', onclick: function () {
            st.margin = m; fillMargin();
            var rr = rollWindow(st); if (rr) { setRollWindow(st, rr.rec); refresh(); }
          } }));
        });
      };
      fillMargin();
      var fromIn = el('input', { cls: 'inp tr-dt', type: 'datetime-local', title: 'Start of a custom time range (last 7 days)' });
      var toIn = el('input', { cls: 'inp tr-dt', type: 'datetime-local', title: 'End of a custom time range' });
      var applyRange = function () {
        var a = fromIn.value ? new Date(fromIn.value).getTime() : NaN, b = toIn.value ? new Date(toIn.value).getTime() : NaN, now = Date.now();
        if (!(a === a) || !(b === b)) { st.msg = 'Enter a start and an end time.'; showMsg(); return; }
        if (b <= a) { st.msg = 'The end must be after the start.'; showMsg(); return; }
        if (a < H.oldest() - 60000) { st.msg = 'History goes back 7 days (to ' + dmy(H.oldest()) + ').'; showMsg(); return; }
        if (b > now + 60000) b = now;
        st.msg = ''; showMsg();
        st.custom = { t0: a, t1: b >= now - 60000 ? null : b };
        refresh();
      };
      bar2.appendChild(el('span', { cls: 'k dim', text: 'Roll' }));
      bar2.appendChild(qIn);
      bar2.appendChild(tbtn('Search', 'Find a roll by batch or roll number (Operator, level 1)', doSearch));
      bar2.appendChild(el('span', { cls: 'k dim', text: 'Margin' }));
      bar2.appendChild(marginSeg);
      bar2.appendChild(el('span', { cls: 'tr-sep' }));
      bar2.appendChild(el('span', { cls: 'k dim', text: 'From' })); bar2.appendChild(fromIn);
      bar2.appendChild(el('span', { cls: 'k dim', text: 'To' })); bar2.appendChild(toIn);
      bar2.appendChild(tbtn('Apply', 'Show the custom time range', applyRange));
      bar2.appendChild(msg);
      bar2.appendChild(info);
      wrap.appendChild(bar2);

      var main = el('div', { cls: 'tr-main' });
      var right = el('div', { cls: 'tr-right' });
      var leg = legend(ctx, st, function (pensChanged) { refresh(pensChanged); });
      var chart = chartCard(ctx, st, function (d, v, sc) { leg.render(d, v, sc); });
      var pk = picker(ctx, st, function () { refresh(true); });

      // roll information bar (shown while a roll is loaded)
      var rollBar = el('div', { cls: 'tr-roll' });
      var drawRollBar = function () {
        UI.clear(rollBar);
        var rw = rollWindow(st);
        rollBar.style.display = rw ? '' : 'none';
        if (!rw) return;
        var x = rw.rec, kv = function (k, v, cls) { return el('span', { cls: 'tr-kv' }, [el('span', { cls: 'k', text: k }), el('b', { cls: cls || '', text: String(v) })]); };
        var evs = chart.events().filter(function (e) { return e.ts >= rw.t0 && e.ts <= rw.t1; });
        var n = function (t) { return evs.filter(function (e) { return e.type === t; }).length; };
        [kv('Batch', x.batch, 'num'), kv('Roll', x.rollNo, 'num'), kv('Line', x.line), kv('Order', x.order), kv('Product', x.product), kv('Recipe', x.recipe),
          kv('Start', dmy(x.start), 'num'), kv('End', x.end === null ? 'running (live)' : dmy(x.end), x.end === null ? 'num ok' : 'num'),
          kv('Duration', dur(rw.t1 - rw.t0)), kv('Length', Math.round(HMI.Rolls.lengthOf(x)).toLocaleString('en-US') + ' m', 'num'), kv('Station', x.station)]
          .forEach(function (e) { rollBar.appendChild(e); });
        rollBar.appendChild(el('button', { cls: 'btn tr-b', text: 'Events ' + evs.length, title: n('alarm') + ' alarms, ' + n('recipe') + ' recipe changes, ' + n('cleaning') + ' cleaning cycles, ' + n('roll') + ' roll changes in the roll window',
          onclick: function () { eventsDialog(ctx, st, chart); } }));
        rollBar.appendChild(el('button', { cls: 'btn tr-b', text: 'Close roll', title: 'Remove the roll window, keep the time range', onclick: function () { st.roll = null; refresh(); } }));
      };
      right.appendChild(rollBar);
      right.appendChild(chart.el); right.appendChild(leg.el);
      main.appendChild(pk.el); main.appendChild(right);
      wrap.appendChild(main);

      function updBar() {
        UI.clear(rangeSeg);
        RANGES.forEach(function (rg) {
          var on = !st.custom && st.span === rg[1] * 1000;
          rangeSeg.appendChild(el('button', { cls: on ? 'sel' : '', text: rg[2], onclick: function () { st.span = rg[1] * 1000; st.end = null; st.custom = null; refresh(); } }));
        });
        var w = windowOf(st), live = w.live;
        liveBtn.textContent = live ? 'Live' : 'Paused';
        liveBtn.className = 'btn tr-live ' + (live ? 'on' : 'off');
        liveBtn.title = live ? 'Pause (freeze the time axis)' : 'Back to live';
        var span = w.t1 - w.t0, sim = H.hasArchive() && w.t0 < H.liveSince();
        info.textContent = (live ? 'live · ' : 'paused · ') + dmy(w.t0) + ' to ' + dmy(w.t1) + (sim ? ' · simulated history before ' + hm(H.liveSince()) : span > 3600000 ? ' · 30 s averages' : ' · 1 s samples');
        info.classList.toggle('sim', !!sim);
        if (document.activeElement !== fromIn && document.activeElement !== toIn) { fromIn.value = dtLocal(w.t0); toIn.value = dtLocal(w.t1); }
        var oldest = dtLocal(H.oldest()), newest = dtLocal(Date.now());
        fromIn.min = toIn.min = oldest; fromIn.max = toIn.max = newest;
      }
      liveBtn.addEventListener('click', function () {
        var w = windowOf(st);
        if (w.live) { st.span = w.t1 - w.t0; st.end = w.t1; st.custom = null; }
        else { st.custom = null; st.end = null; if (st.span > 86400000) st.span = 3600000; }
        refresh();
      });
      chart.changed = function () { updBar(); };
      function refresh(pensChanged) { updBar(); showMsg(); if (pensChanged) { pk.draw(); fillSets(); } chart.draw(true); drawRollBar(); }
      fillSets(); updBar(); showMsg();
      ctx.every(5000, function () { updBar(); if (rollWindow(st)) drawRollBar(); });
      view.appendChild(wrap);
      setTimeout(function () { chart.draw(true); drawRollBar(); }, 0);
    },
    footer: function (ctx) {
      var r = root(ctx);
      var tabs = builtinSets(r).map(function (s) { return { label: s.name.split(' (')[0], active: false, onclick: function () { HMI.App.navigate('trends', { set: s.id }); } }; });
      return { tabs: tabs, keys: [] };
    }
  });
})(window);
