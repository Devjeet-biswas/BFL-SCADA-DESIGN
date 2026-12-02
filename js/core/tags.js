/* =============================================================================
 * tags.js  -  Tag provider (equivalent of an Ignition tag provider, e.g. [default])
 *
 * Every value in the HMI lives here, addressed by an Ignition-style path:
 *     BFL/ExtruderA/Zone1/Temp_PV
 * Screens only read, write and subscribe. They never keep process state.
 * The simulation (the "PLC") writes process values with Tags.set().
 * Operators write through Tags.write(), which checks writability, security
 * level and range, exactly like a Perspective component writing a tag.
 * ========================================================================== */
(function (g) {
  'use strict';
  var HMI = g.HMI = g.HMI || {};

  var tags = Object.create(null);        // path -> tag record
  var subs = Object.create(null);        // path -> [callback]
  var prefixSubs = [];                   // [{prefix, cb}]
  var batchDepth = 0;
  var pending = Object.create(null);

  var DEFAULTS = { Boolean: false, Int4: 0, Float4: 0, Float8: 0, String: '', Float4Array: [], DateTime: 0 };
  var NUMERIC = { Int4: 1, Float4: 1, Float8: 1 };

  function coerce(dt, v) {
    switch (dt) {
      case 'Boolean': return v === true || v === 1 || v === 'true' || v === '1';
      case 'Int4': { var n = Math.round(Number(v)); return isFinite(n) ? n : 0; }
      case 'Float4':
      case 'Float8': { var f = Number(v); return isFinite(f) ? f : 0; }
      case 'String': return v == null ? '' : String(v);
      case 'Float4Array': return Array.isArray(v) ? v.slice() : [];
      case 'DateTime': return Number(v) || 0;
    }
    return v;
  }

  function safeCall(cb, t) {
    try { cb(t); } catch (e) { if (g.console) console.error('[Tags] subscriber error on ' + t.path, e); }
  }

  function fire(path) {
    var t = tags[path];
    if (!t) return;
    var list = subs[path];
    if (list) { list = list.slice(); for (var i = 0; i < list.length; i++) safeCall(list[i], t); }
    for (var j = 0; j < prefixSubs.length; j++) {
      if (path.indexOf(prefixSubs[j].prefix) === 0) safeCall(prefixSubs[j].cb, t);
    }
  }

  function notify(path) {
    if (batchDepth > 0) pending[path] = true; else fire(path);
  }

  var Tags = {
    /** Create (or replace) a memory/OPC-like tag. def: see udts.js member definitions. */
    define: function (path, def) {
      def = def || {};
      var dt = def.dataType || 'Float4';
      var t = {
        path: path,
        name: path.split('/').pop(),
        dataType: dt,
        value: coerce(dt, def.value !== undefined ? def.value : DEFAULTS[dt]),
        quality: 'Good',
        ts: Date.now(),
        engUnit: def.engUnit || '',
        decimals: def.decimals != null ? def.decimals : (dt === 'Int4' ? 0 : 1),
        min: def.min, max: def.max, maxRef: def.maxRef || null,
        writable: !!def.writable,
        writeLevel: def.writeLevel || 1,
        label: def.label || path.split('/').pop(),
        doc: def.doc || '',
        enumLabels: def.enumLabels || null,
        history: !!def.history,
        alarms: def.alarms || null,
        udt: def.udt || null,
        member: def.member || null,
        expr: def.expr || null, exec: def.exec || null, tagGroup: def.tagGroup || null   // expression tags (exprtags.js)
      };
      tags[path] = t;
      return t;
    },

    exists: function (path) { return !!tags[path]; },
    get: function (path) { return tags[path] || null; },

    /** Ignition system.tag.readBlocking equivalent for one path. */
    read: function (path) {
      var t = tags[path];
      return t ? { value: t.value, quality: t.quality, ts: t.ts } : { value: null, quality: 'Bad_NotFound', ts: 0 };
    },

    value: function (path, fallback) {
      var t = tags[path];
      return t ? t.value : fallback;
    },

    /** Device-side write (PLC / simulation). No security or range checks. */
    set: function (path, v, quality) {
      var t = tags[path];
      if (!t) return false;
      var nv = coerce(t.dataType, v);
      var q = quality || 'Good';
      var arrayChanged = t.dataType === 'Float4Array';
      if (!arrayChanged && nv === t.value && q === t.quality) return true;
      t.value = nv; t.quality = q; t.ts = Date.now();
      notify(path);
      return true;
    },

    /** Operator write. Returns {ok, msg}. */
    write: function (path, v) {
      var t = tags[path];
      if (!t) return { ok: false, msg: 'Tag not found: ' + path };
      if (!t.writable) return { ok: false, msg: t.label + ' is read-only' };
      var sec = HMI.Security;
      if (sec && !sec.canWrite(t.writeLevel)) {
        return { ok: false, msg: 'Requires user level ' + t.writeLevel + ' (' + sec.levelName(t.writeLevel) + ')' };
      }
      var nv = coerce(t.dataType, v);
      if (NUMERIC[t.dataType]) {
        var max = t.max;
        if (t.maxRef && tags[t.maxRef]) max = tags[t.maxRef].value;
        if ((typeof t.min === 'number' && nv < t.min) || (typeof max === 'number' && nv > max)) {
          return { ok: false, msg: 'Out of range: ' + t.min + ' to ' + Tags.fmtNum(max, t.decimals) + ' ' + t.engUnit };
        }
      }
      var old = t.value;
      Tags.set(path, nv);
      if (sec) sec.audit('Write', path, old, nv);
      return { ok: true };
    },

    /** Subscribe to one tag. Returns an unsubscribe function. */
    subscribe: function (path, cb) {
      (subs[path] || (subs[path] = [])).push(cb);
      return function () {
        var l = subs[path]; if (!l) return;
        var i = l.indexOf(cb); if (i >= 0) l.splice(i, 1);
      };
    },

    /** Subscription statistics (performance estimate, IGNITION-MAPPING.md section 10). */
    stats: function () {
      var paths = 0, cbs = 0;
      for (var k in subs) { if (subs[k].length) { paths++; cbs += subs[k].length; } }
      return { paths: paths, callbacks: cbs, prefixSubs: prefixSubs.length };
    },

    subscribePrefix: function (prefix, cb) {
      var e = { prefix: prefix, cb: cb };
      prefixSubs.push(e);
      return function () { var i = prefixSubs.indexOf(e); if (i >= 0) prefixSubs.splice(i, 1); };
    },

    /** Group many device writes; each changed tag notifies once at the end. */
    batch: function (fn) {
      batchDepth++;
      try { fn(); } finally {
        batchDepth--;
        if (batchDepth === 0) {
          var p = pending; pending = Object.create(null);
          for (var k in p) fire(k);
        }
      }
    },

    /** All tag paths under a folder (system.tag.browse, recursive). */
    list: function (prefix) {
      var out = [], pre = prefix ? prefix + '/' : '';
      for (var k in tags) if (!prefix || k.indexOf(pre) === 0) out.push(k);
      return out;
    },

    /** Immediate children (folders and tags) of a path. */
    browse: function (path) {
      var pre = path ? path + '/' : '', seen = {}, out = [];
      for (var k in tags) {
        if (k.indexOf(pre) !== 0) continue;
        var rest = k.substring(pre.length), name = rest.split('/')[0];
        if (!seen[name]) { seen[name] = 1; out.push({ name: name, isFolder: rest.indexOf('/') >= 0 }); }
      }
      return out;
    },

    count: function () { return Object.keys(tags).length; },

    fmtNum: function (v, decimals) {
      if (typeof v !== 'number' || !isFinite(v)) return '--';
      return v.toFixed(decimals == null ? 1 : decimals);
    },

    /** Format a tag value the way a Perspective label with a format string would. */
    format: function (path, withUnit) {
      var t = tags[path];
      if (!t) return '?';
      if (t.quality !== 'Good') return '####';
      var v = t.value;
      if (t.enumLabels && t.enumLabels[v] != null) return t.enumLabels[v];
      if (t.dataType === 'Boolean') return v ? 'On' : 'Off';
      if (NUMERIC[t.dataType]) {
        var s = Tags.fmtNum(v, t.decimals);
        return withUnit && t.engUnit ? s + ' ' + t.engUnit : s;
      }
      return String(v);
    }
  };

  HMI.Tags = Tags;
})(window);
