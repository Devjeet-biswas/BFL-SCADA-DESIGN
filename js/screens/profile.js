/* =============================================================================
 * profile.js  -  Thickness screen (profile graph and profile control)
 *
 * Perspective: view "Screens/Profile"  params: lineId, tab ('profile'|'polar'|'history'),
 *              units ('dev'|'abs')
 *   Profile  bar chart of Gauge/Profile_um over the circumference (deviation % or µm),
 *            limit band, mean / setpoint lines, and the air ring segment outputs
 *            aligned underneath (actuators)
 *   Polar    Templates/ProfileRing (polar deviation + segment ring), large
 *   History  waterfall of the last profile scans (array history, 5 s) and trends of
 *            mean, min, max and 2σ (Tag History)
 *   Side     statistics and profile / thickness control
 * Published facts: OPTIFIL thickness profile control; PROCONTROL TS profile screen shows
 * circumferential deviation bars, 2σ before/after (RESEARCH.md S1, S2, S12, image 11).
 * ========================================================================== */
(function (g) {
  'use strict';
  var HMI = g.HMI, T = HMI.Tags, UI = HMI.UI, TPL = HMI.Templates, SYM = HMI.Symbols, el = UI.el, S = UI.svg;
  var TABS = [{ id: 'profile', label: 'Profile' }, { id: 'polar', label: 'Polar' }, { id: 'history', label: 'History' }];
  
  function stats(a) {
    var n = a.length, sum = 0, mn = Infinity, mx = -Infinity;
    a.forEach(function (x) { sum += x; mn = Math.min(mn, x); mx = Math.max(mx, x); });
    return { n: n, mean: n ? sum / n : 0, min: mn, max: mx };
  }

  /* ------------------------------------------------------- profile chart -- */
  // drawn at real pixel size; the actuator strip uses the same left/right margins so bars line up
  var PL = 56, PR = 12;

  function profileChart(ctx, units) {
    var p = ctx.p;
    var svg = S('svg', { cls: 'main' });
    var size;
    var draw = function () {
      var sz = size(), W = sz.w, H = sz.h, top = 10, bot = 28, ph = H - top - bot, PW = W - PL - PR;
      UI.clear(svg);
      var axis = S('g', null, svg), bars = S('g', null, svg), lines = S('g', null, svg);
      for (var d = 0; d <= 360; d += 45) {
        var x = PL + PW * d / 360;
        S('line', { x1: x, x2: x, y1: top, y2: top + ph, stroke: '#363636' }, axis);
        S('text', { x: x, y: H - 8, 'text-anchor': d === 0 ? 'start' : d === 360 ? 'end' : 'middle', cls: 'svg-lbl', text: d + '°' }, axis);
      }
      var a = T.value(p('Gauge/Profile_um')) || [], st = stats(a), lim = T.value(p('Gauge/TwoSigma_Limit'), 6), sp = T.value(p('Gauge/Thickness_SP'), 0);
      var abs = units === 'abs';
      var base = abs ? st.mean : 0, span = abs ? Math.max(st.mean * 0.12, 1) : 10;
      var lo = base - span, hi = base + span;
      var Y = function (v) { return top + (1 - (Math.max(lo, Math.min(hi, v)) - lo) / (hi - lo)) * ph; };
      for (var i = 0; i <= 4; i++) {
        var v = lo + (hi - lo) * i / 4;
        S('line', { x1: PL, x2: PL + PW, y1: Y(v), y2: Y(v), stroke: '#363636' }, axis);
        S('text', { cls: 'svg-lbl', x: PL - 6, y: Y(v) + 4, 'text-anchor': 'end', text: (abs ? v.toFixed(1) : (v > 0 ? '+' : '') + v.toFixed(0) + ' %') }, axis);
      }
      if (!a.length || !st.mean) { S('text', { x: W / 2, y: H / 2, 'text-anchor': 'middle', cls: 'svg-lbl', text: 'No film: profile not available' }, lines); return; }
      var bw = PW / a.length;
      a.forEach(function (um, k) {
        var dev = (um - st.mean) / st.mean * 100, val = abs ? um : dev;
        var y0 = Y(base), y1 = Y(val), out = Math.abs(dev) > lim;
        S('rect', { x: PL + k * bw + 0.6, width: Math.max(1, bw - 1.2), y: Math.min(y0, y1), height: Math.max(0.5, Math.abs(y1 - y0)),
          fill: out ? 'var(--c-alm-medium)' : '#6aa86a' }, bars);
      });
      var limHi = abs ? st.mean * (1 + lim / 100) : lim, limLo = abs ? st.mean * (1 - lim / 100) : -lim;
      [limHi, limLo].forEach(function (lv) { S('line', { x1: PL, x2: PL + PW, y1: Y(lv), y2: Y(lv), stroke: 'var(--c-limit)', 'stroke-dasharray': '6 4', 'stroke-width': 1.5 }, lines); });
      S('line', { x1: PL, x2: PL + PW, y1: Y(base), y2: Y(base), stroke: 'var(--c-pv-line)', 'stroke-width': 1.5 }, lines);
      if (abs && sp) S('line', { x1: PL, x2: PL + PW, y1: Y(sp), y2: Y(sp), stroke: 'var(--c-sp-line)', 'stroke-dasharray': '10 5', 'stroke-width': 1.5 }, lines);
      var iMin = a.indexOf(st.min), iMax = a.indexOf(st.max);
      [[iMax, st.max, '▼ max '], [iMin, st.min, '▲ min ']].forEach(function (m) {
        var mx = PL + (m[0] + 0.5) * bw, my = Y(abs ? m[1] : (m[1] - st.mean) / st.mean * 100);
        S('text', { x: Math.min(PL + PW - 100, Math.max(PL + 4, mx - 20)), y: m[2].charAt(0) === '▼' ? Math.max(top + 12, my - 6) : Math.min(top + ph - 4, my + 16),
          cls: 'svg-val-s', text: m[2] + m[1].toFixed(1) + ' µm' }, lines);
      });
    };
    size = UI.autoSize(ctx, svg, draw, [1000, 360]);
    ctx.watch([p('Gauge/Profile_um'), p('Gauge/TwoSigma_Limit'), p('Gauge/Thickness_SP')], draw);
    return svg;
  }

  function actuatorStrip(ctx) {
    var p = ctx.p;
    var svg = S('svg', null), size;
    var draw = function () {
      var sz = size(), W = sz.w, H = sz.h, PW = W - PL - PR, mid = H / 2, sc = (H - 12) / 100;
      UI.clear(svg);
      S('text', { x: PL - 6, y: 12, 'text-anchor': 'end', cls: 'svg-lbl', style: 'font-size:10px', text: '100 %' }, svg);
      S('text', { x: PL - 6, y: H - 2, 'text-anchor': 'end', cls: 'svg-lbl', style: 'font-size:10px', text: '0 %' }, svg);
      S('line', { x1: PL, x2: PL + PW, y1: mid, y2: mid, stroke: '#555', 'stroke-dasharray': '3 3' }, svg);
      var a = T.value(p('Cooling/Segment_Out_Pct')) || [], bw = PW / Math.max(1, a.length);
      a.forEach(function (v, i) {
        var y = H - 6 - v * sc;
        S('rect', { x: PL + i * bw + 1, width: Math.max(1, bw - 2), y: Math.min(y, mid), height: Math.abs(mid - y) || 0.5, fill: v >= 50 ? 'rgba(88,166,224,0.85)' : 'rgba(240,180,60,0.85)' }, svg);
      });
    };
    size = UI.autoSize(ctx, svg, draw, [1000, 90]);
    ctx.watch([p('Cooling/Segment_Out_Pct')], draw);
    return svg;
  }

  /* ---------------------------------------------------------- side cards -- */
  function statsCard(ctx) {
    var p = ctx.p;
    var card = el('div', { cls: 'card' }, el('div', { cls: 'card-h', text: 'Statistics' }));
    var kv = el('div', { cls: 'card-b kv cool-kv' });
    var row = function (k, v) { kv.appendChild(el('span', { cls: 'k', text: k })); kv.appendChild(el('span', { cls: 'v' }, v)); };
    row('Mean thickness', el('span', { style: { fontSize: '22px' } }, UI.val(ctx, p('Gauge/Thickness_PV'))));
    row('Thickness setpoint', UI.sp(ctx, p('Gauge/Thickness_SP')));
    row('Profile 2σ', el('span', { style: { fontSize: '20px' } }, UI.val(ctx, p('Gauge/TwoSigma_Pct'))));
    row('2σ limit', UI.sp(ctx, p('Gauge/TwoSigma_Limit')));
    row('Minimum', UI.val(ctx, p('Gauge/Min_um')));
    row('Maximum', UI.val(ctx, p('Gauge/Max_um')));
    var rng = el('span', { cls: 'num' });
    ctx.watch([p('Gauge/Min_um'), p('Gauge/Max_um')], function () { rng.textContent = (T.value(p('Gauge/Max_um')) - T.value(p('Gauge/Min_um'))).toFixed(1) + ' µm'; });
    row('Range (max - min)', rng);
    row('Sectors', UI.val(ctx, p('Config/ProfileSectors'), { unit: false }));
    row('Film density', UI.val(ctx, p('Gauge/Density_kgm3')));
    card.appendChild(kv);
    return card;
  }

  function controlCard(ctx) {
    var p = ctx.p, auto = function () { return T.value(p('HaulOff/Mode')) === 1; };
    var card = el('div', { cls: 'card' }, el('div', { cls: 'card-h', text: 'Control' }));
    var kv = el('div', { cls: 'card-b kv cool-kv' });
    var row = function (k, v) { kv.appendChild(el('span', { cls: 'k', text: k })); kv.appendChild(el('span', { cls: 'v' }, v)); };
    row('Profile control', UI.seg(ctx, p('Gauge/ProfileCtrl_Mode'), [{ v: 0, label: 'Off' }, { v: 1, label: 'Auto' }],
      { confirm: function (v) { return v === 0 ? 'Switch profile control off? The air ring segments return to neutral and the profile will drift.' : null; }, confirmTitle: 'Profile control off' }));
    row('Thickness control (haul-off)', UI.seg(ctx, p('HaulOff/Mode'), [{ v: 0, label: 'Manual' }, { v: 1, label: 'Auto' }]));
    row('Haul-off speed', el('span', null, [UI.val(ctx, p('HaulOff/Speed_PV')), '  ', UI.sp(ctx, p('HaulOff/Speed_SP'),
      { readOnly: auto, readOnlyPaths: [p('HaulOff/Mode')], readOnlyMsg: 'Speed is set by thickness control (AUTO).' })]));
    row('Line output', UI.val(ctx, p('Status/Output_PV')));
    row('Layflat width', UI.val(ctx, p('Bubble/Layflat_PV')));
    card.appendChild(kv);
    var b = el('div', { cls: 'card-b', style: { paddingTop: 0 } }, el('div', { cls: 'dim', style: { fontSize: '11px', marginBottom: '3px' }, text: 'Profile 2σ, last 10 min' }));
    var sl = UI.sparkline(ctx, p('Gauge/TwoSigma_Pct'), 600, 300, 44, { minSpan: 1 });
    sl.setAttribute('class', 'mspark');
    b.appendChild(sl);
    card.appendChild(b);
    return card;
  }

  /* ---------------------------------------------------------------- tabs -- */
  function profileTab(ctx, params) {
    var units = params.units || 'dev';
    var card = el('div', { cls: 'card pchart' });
    card.appendChild(el('div', { cls: 'card-h' }, ['Thickness profile over the circumference',
      el('span', { cls: 'sub' }, units === 'abs' ? 'absolute, mean (solid) and setpoint (dashed)' : 'deviation from mean; dashed = 2σ limit'),
      el('span', { cls: 'seg seg-switch' }, [
        el('button', { cls: units === 'dev' ? 'sel' : '', text: 'Deviation %', onclick: function () { HMI.App.navigate('profile', { tab: 'profile', units: 'dev' }); } }),
        el('button', { cls: units === 'abs' ? 'sel' : '', text: 'Absolute µm', onclick: function () { HMI.App.navigate('profile', { tab: 'profile', units: 'abs' }); } })
      ])]));
    var b = el('div', { cls: 'card-b', style: { display: 'flex', flexDirection: 'column', flex: '1 1 auto', minHeight: 0 } });
    b.appendChild(profileChart(ctx, units));
    b.appendChild(el('div', { cls: 'dim', style: { fontSize: '11px', margin: '6px 0 0 56px' } }, ['Air ring segment outputs (profile actuators): ',
      el('span', { style: { color: 'rgba(88,166,224,1)' }, text: 'more cooling' }), ' / ', el('span', { style: { color: 'rgba(240,180,60,1)' }, text: 'less cooling' }), ', 50 % = neutral']));
    var strip = actuatorStrip(ctx); strip.setAttribute('style', 'height:90px;flex:0 0 auto');
    b.appendChild(strip);
    card.appendChild(b);
    return card;
  }

  function polarTab(ctx) {
    var card = el('div', { cls: 'card pchart' }, el('div', { cls: 'card-h' }, ['Polar view', el('span', { cls: 'sub', text: 'inner: thickness deviation (±10 %), outer ring: air ring segment outputs' })]));
    var svg = S('svg', { viewBox: '0 0 400 400' });
    SYM.profileRing(ctx, svg, 200, 200, 170);
    card.appendChild(el('div', { cls: 'card-b polar-wrap' }, svg));
    return card;
  }

  function historyTab(ctx) {
    var p = ctx.p;
    var col = el('div', { cls: 'col' });
    // waterfall
    var wfCard = el('div', { cls: 'card trend-box', style: { flex: '1.3 1 0' } },
      el('div', { cls: 'card-h' }, ['Profile history (waterfall)', el('span', { cls: 'sub', text: 'newest at top, one scan every 5 s, 10 min, colour = deviation from mean (±8 %); fills while the page is open' })]));
    var canvas = el('canvas', { width: 720, height: 120 });
    var wfb = el('div', { cls: 'card-b tb wf' }, canvas);
    wfCard.appendChild(wfb);
    wfCard.appendChild(el('div', { cls: 'trend-leg', style: { padding: '0 12px 8px' } }, [el('span', { text: '0°' }), el('span', { style: { flex: 1 } }),
      el('span', { style: { color: 'rgb(240,140,60)' }, text: 'thinner' }), el('span', { style: { color: '#999' }, text: 'mean' }), el('span', { style: { color: 'rgb(80,150,230)' }, text: 'thicker' }), el('span', { style: { flex: 1 } }), el('span', { text: '360°' })]));
    var colour = function (d) {
      var t = Math.max(-1, Math.min(1, d / 8));
      if (t < 0) return [Math.round(60 + 180 * -t), Math.round(60 + 80 * -t), 60];
      return [60, Math.round(60 + 90 * t), Math.round(60 + 170 * t)];
    };
    ctx.every(2500, function () {
      var snaps = HMI.History.arraySnapshots(p('Gauge/Profile_um'));
      var c2 = canvas.getContext('2d');
      c2.fillStyle = '#2a2a2a'; c2.fillRect(0, 0, canvas.width, canvas.height);
      if (!snaps.length) return;
      var n = snaps[0].v.length; canvas.width = n * 10; canvas.height = 120;
      var img = c2.createImageData(n * 10, 120);
      for (var r = 0; r < 120; r++) {
        var sIdx = snaps.length - 1 - r; if (sIdx < 0) break;
        var a = snaps[sIdx].v, st = stats(a);
        for (var i = 0; i < n; i++) {
          var col3 = st.mean ? colour((a[i] - st.mean) / st.mean * 100) : [42, 42, 42];
          for (var k = 0; k < 10; k++) { var o = (r * n * 10 + i * 10 + k) * 4; img.data[o] = col3[0]; img.data[o + 1] = col3[1]; img.data[o + 2] = col3[2]; img.data[o + 3] = 255; }
        }
      }
      c2.putImageData(img, 0, 0);
    });
    col.appendChild(wfCard);
    // trends
    var tr1 = el('div', { cls: 'card trend-box' }, [el('div', { cls: 'card-h' }, ['Mean, minimum and maximum thickness', el('span', { cls: 'sub', text: 'last 15 min' })]),
      el('div', { cls: 'trend-leg', style: { padding: '0 12px' } }, [el('span', null, [el('i', { style: { borderColor: '#f2f2f2' } }), 'mean']), el('span', null, [el('i', { style: { borderColor: '#58a6e0' } }), 'max']),
        el('span', null, [el('i', { style: { borderColor: '#f0b43c' } }), 'min']), el('span', null, [el('i', { style: { borderColor: '#9aa3ad', borderTopStyle: 'dashed' } }), 'setpoint'])])]);
    tr1.appendChild(el('div', { cls: 'card-b tb' }, UI.trend(ctx, [{ path: p('Gauge/Thickness_PV') }, { path: p('Gauge/Max_um'), color: '#58a6e0' }, { path: p('Gauge/Min_um'), color: '#f0b43c' }],
      { seconds: 900, w: 900, h: 180, refPaths: [{ path: p('Gauge/Thickness_SP') }], minSpan: 1 })));
    var tr2 = el('div', { cls: 'card trend-box' }, [el('div', { cls: 'card-h' }, ['Profile 2σ', el('span', { cls: 'sub', text: 'last 15 min; dashed red = limit' })])]);
    tr2.appendChild(el('div', { cls: 'card-b tb' }, UI.trend(ctx, [{ path: p('Gauge/TwoSigma_Pct'), color: '#6aa86a' }],
      { seconds: 900, w: 900, h: 160, min: 0, refPaths: [{ path: p('Gauge/TwoSigma_Limit'), color: 'var(--c-limit)' }], minSpan: 1 })));
    col.appendChild(tr1); col.appendChild(tr2);
    return col;
  }

  /* -------------------------------------------------------------- screen -- */
  HMI.Screens.register({
    id: 'profile',
    title: 'Thickness profile',
    nav: { label: 'Thickness', icon: 'profile' },
    view: 'Screens/Profile',
    render: function (view, ctx, params) {
      var tab = params.tab || 'profile';
      var wrap = el('div', { cls: 'scr' });
      var main = tab === 'polar' ? polarTab(ctx) : tab === 'history' ? historyTab(ctx) : profileTab(ctx, params);
      if (!T.value(ctx.p('Config/Has_Gauge'))) main = el('div', { cls: 'card planned' }, el('div', { cls: 'dim', text: 'This line has no thickness gauge.' }));
      wrap.appendChild(el('div', { cls: 'prof-scr' }, [main, el('div', { cls: 'col' }, [statsCard(ctx), controlCard(ctx)])]));
      view.appendChild(wrap);
    },
    footer: function (ctx, params) {
      var p = ctx.p;
      return {
        tabs: TPL.tabs('profile', TABS, params.tab || 'profile'),
        keys: [TPL.modeKey(ctx, 'Profile ctrl', p('Gauge/ProfileCtrl_Mode'), 'AUTO', 'OFF'),
               TPL.modeKey(ctx, 'Thickness ctrl', p('HaulOff/Mode'), 'AUTO', 'MAN')].concat(TPL.lineKeys(ctx).slice(0, 1))
      };
    }
  });
})(window);
