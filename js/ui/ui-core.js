/* =============================================================================
 * ui-core.js  -  View-layer building blocks
 *
 * Binding context  -> Perspective property bindings (tag bindings)
 * Widgets          -> Perspective components (Label, Numeric Entry, Multi-State
 *                     Button, Progress Bar, Sparkline/Power Chart...)
 * Popup / Keypad   -> Perspective popups (system.perspective.openPopup)
 * Widgets keep no process state: they read tags and write tags only.
 * ========================================================================== */
(function (g) {
  'use strict';
  var HMI = g.HMI, T = HMI.Tags;
  var UI = HMI.UI = HMI.UI || {};
  var SVGNS = 'http://www.w3.org/2000/svg';

  /* ------------------------------------------------------------ DOM ---- */
  UI.el = function (tag, attrs, children) {
    var e = document.createElement(tag);
    if (attrs) for (var k in attrs) {
      var a = attrs[k];
      if (a == null) continue;
      if (k === 'cls') e.className = a;
      else if (k === 'text') e.textContent = a;
      else if (k === 'html') e.innerHTML = a;
      else if (k === 'style' && typeof a === 'object') { for (var s in a) e.style[s] = a[s]; }
      else if (k.indexOf('on') === 0 && typeof a === 'function') e.addEventListener(k.substring(2), a);
      else e.setAttribute(k, a);
    }
    appendKids(e, children);
    return e;
  };
  function appendKids(e, children) {
    if (children == null) return;
    if (!Array.isArray(children)) children = [children];
    children.forEach(function (c) {
      if (c == null || c === false) return;
      e.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
    });
  }
  UI.svg = function (tag, attrs, parent) {
    var e = document.createElementNS(SVGNS, tag);
    if (attrs) for (var k in attrs) {
      if (attrs[k] == null) continue;
      if (k === 'text') e.textContent = attrs[k];
      else if (k === 'cls') e.setAttribute('class', attrs[k]);
      else if (k.indexOf('on') === 0 && typeof attrs[k] === 'function') e.addEventListener(k.substring(2), attrs[k]);
      else e.setAttribute(k, attrs[k]);
    }
    if (parent) parent.appendChild(e);
    return e;
  };
  UI.clear = function (e) { while (e.firstChild) e.removeChild(e.firstChild); };

  /* -------------------------------------------------- binding context --- */
  /** One context per view instance. dispose() removes every binding. */
  UI.context = function (root) {
    var unsubs = [], raf = null, jobs = [];
    var ctx = {
      root: root,
      p: function (rel) { return root + '/' + rel; },
      /** Bind to a tag: cb(tagRecord) now and on every change. */
      on: function (path, cb) {
        unsubs.push(T.subscribe(path, cb));
        var t = T.get(path); if (t) cb(t);
      },
      /** Run fn (coalesced per animation frame) whenever any of the paths change. */
      watch: function (paths, fn) {
        var job = { fn: fn, queued: false };
        var run = function () {
          if (job.queued) return;
          job.queued = true; jobs.push(job);
          if (!raf) raf = g.requestAnimationFrame(flush);
        };
        paths.forEach(function (p) { unsubs.push(T.subscribe(p, run)); });
        fn();
      },
      every: function (ms, fn) { var id = setInterval(fn, ms); unsubs.push(function () { clearInterval(id); }); fn(); },
      add: function (unsub) { unsubs.push(unsub); },
      dispose: function () { unsubs.forEach(function (u) { try { u(); } catch (e) { /* ignore */ } }); unsubs = []; }
    };
    function flush() { raf = null; var j = jobs; jobs = []; j.forEach(function (x) { x.queued = false; x.fn(); }); }
    return ctx;
  };

  /* -------------------------------------------------------- widgets ----- */
  /** Read-only value label. opts: {unit:true|false, cls, fmt(v,t)} */
  UI.val = function (ctx, path, opts) {
    opts = opts || {};
    var e = UI.el('span', { cls: 'val ' + (opts.cls || '') });
    ctx.on(path, function (t) {
      e.textContent = opts.fmt ? opts.fmt(t.value, t) : T.format(path, false);
      e.classList.toggle('bad', t.quality !== 'Good');
      if (opts.unit !== false && t.engUnit && !opts.fmt) e.appendChild(UI.el('span', { cls: 'unit', text: t.engUnit }));
    });
    return e;
  };

  /** Editable setpoint field: opens the keypad. Shows read-only style when the user may not write. */
  UI.sp = function (ctx, path, opts) {
    opts = opts || {};
    var e = UI.el('span', { cls: 'sp ' + (opts.cls || ''), title: 'Enter value' });
    var refresh = function () {
      var t = T.get(path); if (!t) return;
      e.textContent = T.format(path, false);
      if (opts.unit !== false && t.engUnit) e.appendChild(UI.el('span', { cls: 'unit', text: t.engUnit }));
      var ro = opts.readOnly ? opts.readOnly() : false;
      e.classList.toggle('ro', !!ro);
      e.classList.toggle('denied', !HMI.Security.canWrite(t.writeLevel));
    };
    ctx.on(path, refresh);
    ctx.add(HMI.Security.onChange(refresh));
    if (opts.readOnlyPaths) opts.readOnlyPaths.forEach(function (p) { ctx.on(p, refresh); });
    e.addEventListener('click', function (ev) {
      ev.stopPropagation();
      if (opts.readOnly && opts.readOnly()) { UI.toast(opts.readOnlyMsg || 'Value is set automatically', true); return; }
      UI.keypad(path, opts);
    });
    return e;
  };

  /** Mode chip AUTO / MAN / OFF. map: value -> 'auto'|'man'|'off' */
  UI.modeChip = function (ctx, path, map) {
    var e = UI.el('span', { cls: 'mode' });
    ctx.on(path, function (t) {
      var k = map ? map[t.value] : (t.value === 1 ? 'auto' : 'man');
      e.className = 'mode ' + (k || 'off');
      e.textContent = k === 'auto' ? 'AUTO' : k === 'man' ? 'MAN' : 'OFF';
    });
    return e;
  };

  /** Segmented switch writing a tag. options: [{v, label}] */
  UI.seg = function (ctx, path, options, opts) {
    opts = opts || {};
    var wrap = UI.el('span', { cls: 'seg' });
    var btns = options.map(function (o) {
      var b = UI.el('button', { text: o.label, onclick: function (ev) {
        ev.stopPropagation();
        var go = function () { UI.writeTag(path, o.v); };
        if (opts.confirm && opts.confirm(o.v)) UI.confirm(opts.confirmTitle || 'Confirm', opts.confirm(o.v), go); else go();
      } });
      wrap.appendChild(b); return b;
    });
    ctx.on(path, function (t) { btns.forEach(function (b, i) { b.classList.toggle('sel', t.value === options[i].v); }); });
    return wrap;
  };

  /** Horizontal fill bar. max: number or tag path. */
  UI.bar = function (ctx, path, max, cls) {
    var i = UI.el('i'), e = UI.el('div', { cls: 'bar ' + (cls || '') }, i);
    var upd = function () {
      var m = typeof max === 'string' ? T.value(max, 100) : max;
      var v = T.value(path, 0);
      i.style.width = Math.max(0, Math.min(100, m ? v / m * 100 : 0)) + '%';
    };
    ctx.on(path, upd);
    if (typeof max === 'string') ctx.on(max, upd);
    return e;
  };

  /** Write with feedback (used by all command buttons). */
  UI.writeTag = function (path, value) {
    var r = T.write(path, value);
    if (!r.ok) UI.toast(r.msg, true);
    return r.ok;
  };

  /** Sparkline from tag history. */
  UI.sparkline = function (ctx, path, seconds, w, h, opts) {
    opts = opts || {};
    var s = UI.svg('svg', { viewBox: '0 0 ' + w + ' ' + h, preserveAspectRatio: 'none' });
    var pl = UI.svg('polyline', { fill: 'none', stroke: opts.color || 'var(--c-pv-line)', 'stroke-width': 1.5 }, s);
    ctx.every(2000, function () {
      var d = HMI.History.query(path, seconds), pts = [], mn = Infinity, mx = -Infinity;
      d.v.forEach(function (x) { if (isFinite(x)) { mn = Math.min(mn, x); mx = Math.max(mx, x); } });
      if (mx - mn < (opts.minSpan || 1e-6)) { var c = (mx + mn) / 2; mn = c - (opts.minSpan || 1) / 2; mx = c + (opts.minSpan || 1) / 2; }
      d.v.forEach(function (x, i) {
        if (!isFinite(x)) return;
        pts.push((i / Math.max(1, d.v.length - 1) * w).toFixed(1) + ',' + (h - 2 - (x - mn) / (mx - mn) * (h - 4)).toFixed(1));
      });
      pl.setAttribute('points', pts.join(' '));
    });
    return s;
  };

  /** Redraw an SVG at its real pixel size (no stretched text). Returns size(). */
  UI.autoSize = function (ctx, svg, draw, fallback) {
    var last = '';
    var size = function () {
      var r = svg.getBoundingClientRect(), w = Math.round(r.width) || fallback[0], h = Math.round(r.height) || fallback[1];
      svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
      return { w: w, h: h };
    };
    if (g.ResizeObserver) {
      var ro = new g.ResizeObserver(function () {
        var r = svg.getBoundingClientRect(), k = Math.round(r.width) + 'x' + Math.round(r.height);
        if (k !== last) { last = k; draw(); }
      });
      ro.observe(svg);
      ctx.add(function () { ro.disconnect(); });
    }
    return size;
  };

  /** Trend chart from tag history (Perspective: Power Chart / Time Series Chart).
   *  series: [{path, color, dash, label, scale}], opts: {seconds, min, max, w, h, unit, refPaths:[{path,color,dash,label}]} */
  UI.trend = function (ctx, series, opts) {
    opts = opts || {};
    var L = 48, R = 8, Tp = 8, B = 22, sec = opts.seconds || 900, W, H;
    var svg = UI.svg('svg', { cls: 'trend-svg' });
    var grid = UI.svg('g', null, svg), lines = UI.svg('g', null, svg);
    var size;
    var draw = function () {
      var sz = size(); W = sz.w; H = sz.h;
      UI.clear(grid); UI.clear(lines);
      var data = series.map(function (sr) { return HMI.History.query(sr.path, sec); });
      var refs = (opts.refPaths || []).map(function (r) { return { r: r, v: T.value(r.path) }; });
      var mn = opts.min, mx = opts.max;
      if (mn == null || mx == null) {
        var lo = Infinity, hi = -Infinity;
        data.forEach(function (d) { d.v.forEach(function (x) { if (isFinite(x)) { lo = Math.min(lo, x); hi = Math.max(hi, x); } }); });
        refs.forEach(function (r) { if (isFinite(r.v)) { lo = Math.min(lo, r.v); hi = Math.max(hi, r.v); } });
        if (!isFinite(lo)) { lo = 0; hi = 1; }
        var pad = Math.max((hi - lo) * 0.1, opts.minSpan || 1);
        if (mn == null) mn = lo - pad; if (mx == null) mx = hi + pad;
      }
      var now = Date.now(), t0 = now - sec * 1000;
      var X = function (t) { return L + (t - t0) / (sec * 1000) * (W - L - R); };
      var Y = function (v) { return Tp + (1 - (v - mn) / (mx - mn)) * (H - Tp - B); };
      for (var i = 0; i <= 4; i++) {
        var v = mn + (mx - mn) * i / 4, y = Y(v);
        UI.svg('line', { x1: L, x2: W - R, y1: y, y2: y, stroke: '#3c3c3c' }, grid);
        UI.svg('text', { x: L - 4, y: y + 4, 'text-anchor': 'end', cls: 'svg-lbl', style: 'font-size:10px', text: v.toFixed(Math.abs(mx - mn) < 10 ? 1 : 0) }, grid);
      }
      for (var k = 0; k <= 3; k++) {
        var tt = t0 + sec * 1000 * k / 3;
        UI.svg('text', { x: X(tt), y: H - 6, 'text-anchor': k === 0 ? 'start' : k === 3 ? 'end' : 'middle', cls: 'svg-lbl', style: 'font-size:10px', text: UI.time(tt).slice(0, 5) }, grid);
      }
      refs.forEach(function (r) {
        if (!isFinite(r.v)) return;
        UI.svg('line', { x1: L, x2: W - R, y1: Y(r.v), y2: Y(r.v), stroke: r.r.color || 'var(--c-sp-line)', 'stroke-dasharray': r.r.dash || '6 4', 'stroke-width': 1.5 }, lines);
      });
      data.forEach(function (d, si) {
        var pts = [];
        d.v.forEach(function (x, i) { if (isFinite(x)) pts.push(X(d.t[i]).toFixed(1) + ',' + Y(Math.max(mn, Math.min(mx, x))).toFixed(1)); });
        UI.svg('polyline', { points: pts.join(' '), fill: 'none', stroke: series[si].color || 'var(--c-pv-line)', 'stroke-width': 1.6,
          'stroke-dasharray': series[si].dash || null }, lines);
      });
    };
    size = UI.autoSize(ctx, svg, function () { draw(); }, [opts.w || 600, opts.h || 200]);
    ctx.every(opts.refresh || 2000, draw);
    return svg;
  };

  /* ---------------------------------------------------------- popups ---- */
  var popupRoot = null, stack = [];
  UI.popup = function (o) {
    popupRoot = popupRoot || document.getElementById('popups');
    var ctx = UI.context(o.root || HMI.App.root());
    var shade = UI.el('div', { cls: 'shade' });
    var box = UI.el('div', { cls: 'popup ' + (o.cls || '') });
    var close = function () {
      ctx.dispose();
      if (shade.parentNode) shade.parentNode.removeChild(shade);
      var i = stack.indexOf(api); if (i >= 0) stack.splice(i, 1);
      if (o.onClose) o.onClose();
    };
    var api = { close: close, ctx: ctx, box: box };
    var head = UI.el('div', { cls: 'popup-h' }, [o.title || '', UI.el('button', { cls: 'x', text: '×', onclick: close })]);
    var body = UI.el('div', { cls: 'popup-b' });
    box.appendChild(head); box.appendChild(body);
    o.body(body, ctx, api);
    if (o.footer) { var f = UI.el('div', { cls: 'popup-f' }); o.footer(f, ctx, api); box.appendChild(f); }
    shade.appendChild(box);
    shade.addEventListener('mousedown', function (e) { if (e.target === shade && !o.modal) close(); });
    popupRoot.appendChild(shade);
    stack.push(api);
    return api;
  };
  UI.closeTopPopup = function () { if (stack.length) stack[stack.length - 1].close(); };
  UI.closeAllPopups = function () { while (stack.length) stack[stack.length - 1].close(); };
  UI.popupOpen = function () { return stack.length > 0; };

  UI.confirm = function (title, text, onYes, yesLabel) {
    UI.popup({
      title: title, cls: 'confirm', modal: true,
      body: function (b) { b.appendChild(UI.el('div', { style: { maxWidth: '420px', lineHeight: '1.5' }, text: text })); },
      footer: function (f, ctx, api) {
        f.appendChild(UI.el('button', { cls: 'btn', text: 'Cancel', onclick: api.close }));
        f.appendChild(UI.el('button', { cls: 'btn primary', text: yesLabel || 'Confirm', onclick: function () { api.close(); onYes(); } }));
      }
    });
  };

  var toastTimer = null;
  UI.toast = function (msg, err) {
    var t = document.getElementById('toast');
    t.textContent = msg; t.className = 'show' + (err ? ' err' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.className = ''; }, 2600);
  };

  /* ---------------------------------------------------------- keypad ---- */
  /** Numeric keypad popup for one tag (Perspective popup view "Popups/Keypad"). */
  UI.keypad = function (path, opts) {
    opts = opts || {};
    var t = T.get(path);
    if (!t) return;
    if (!HMI.Security.canWrite(t.writeLevel)) {
      UI.toast('Requires user level ' + t.writeLevel + ' (' + HMI.Security.levelName(t.writeLevel) + ')', true);
      return;
    }
    var entry = '', disp, msg;
    var max = t.maxRef ? T.value(t.maxRef) : t.max;
    var update = function () { disp.textContent = entry === '' ? T.format(path, false) : entry; disp.style.color = entry === '' ? 'var(--c-text-dim)' : ''; };
    var press = function (k) {
      msg.textContent = ''; disp.classList.remove('err');
      if (k === 'C') entry = '';
      else if (k === '←') entry = entry.slice(0, -1);
      else if (k === '±') entry = entry.charAt(0) === '-' ? entry.slice(1) : '-' + entry;
      else if (k === '.') { if (entry.indexOf('.') < 0) entry = (entry || '0') + '.'; }
      else if (entry.length < 10) entry += k;
      update();
    };
    var pop;
    var submit = function () {
      if (entry === '' || entry === '-' || entry === '.') { pop.close(); return; }
      var r = T.write(path, parseFloat(entry));
      if (r.ok) { pop.close(); if (opts.onWrite) opts.onWrite(); }
      else { msg.textContent = r.msg; disp.classList.add('err'); }
    };
    var onKey = function (e) {
      if (/^[0-9]$/.test(e.key)) press(e.key);
      else if (e.key === '.' || e.key === ',') press('.');
      else if (e.key === '-') press('±');
      else if (e.key === 'Backspace') press('←');
      else if (e.key === 'Enter') submit();
      else if (e.key === 'Escape') pop.close();
      else return;
      e.preventDefault(); e.stopPropagation();
    };
    pop = UI.popup({
      title: opts.title || t.label, cls: 'kp', modal: false,
      onClose: function () { document.removeEventListener('keydown', onKey, true); },
      body: function (b) {
        b.appendChild(UI.el('div', { cls: 'kp-info' }, [
          UI.el('span', { cls: 'k', text: 'Tag' }), UI.el('span', { cls: 'faint', text: path }),
          UI.el('span', { cls: 'k', text: 'Actual' }), UI.el('span', { text: T.format(path, true) }),
          UI.el('span', { cls: 'k', text: 'Range' }), UI.el('span', { text: (t.min != null ? t.min : '-') + ' to ' + (max != null ? T.fmtNum(max, t.decimals) : '-') + ' ' + t.engUnit }),
          UI.el('span', { cls: 'k', text: 'Level' }), UI.el('span', { text: HMI.Security.levelName(t.writeLevel) })
        ]));
        disp = UI.el('div', { cls: 'kp-disp' });
        msg = UI.el('div', { cls: 'kp-msg' });
        b.appendChild(disp); b.appendChild(msg);
        var grid = UI.el('div', { cls: 'kp-grid' });
        ['7', '8', '9', '←', '4', '5', '6', 'C', '1', '2', '3', '±', '0', '.'].forEach(function (k) {
          grid.appendChild(UI.el('button', { text: k, onclick: function () { press(k); } }));
        });
        grid.appendChild(UI.el('button', { cls: 'ok wide', text: 'Enter', onclick: submit }));
        b.appendChild(grid);
        update();
      }
    });
    document.addEventListener('keydown', onKey, true);
  };

  /* --------------------------------------------------------- formats ---- */
  UI.fmt = function (v, d) { return T.fmtNum(v, d); };
  UI.time = function (ts, withDate) {
    var d = new Date(ts), p = function (n) { return (n < 10 ? '0' : '') + n; };
    var t = p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
    return withDate ? p(d.getDate()) + '.' + p(d.getMonth() + 1) + '.' + String(d.getFullYear()).slice(2) + ' ' + t : t;
  };
  UI.materialClass = function (cls) {
    return { PE: 'var(--c-mat-pe)', TIE: 'var(--c-mat-tie)', PA: 'var(--c-mat-pa)', EVOH: 'var(--c-mat-evoh)' }[cls] || 'var(--c-mat-other)';
  };
})(window);
