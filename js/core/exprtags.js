/* =============================================================================
 * exprtags.js  -  Expression tags (equivalent of Ignition expression tags on the gateway)
 *
 * Tags whose UDT member has `expr` are computed here, once per line, from the
 * Ignition expression text itself (the same string that goes into the tag JSON).
 * Supported subset of the Ignition expression language:
 *   numbers, "strings", {[.]Member} and {[.]../Folder/Member} tag references,
 *   + - * /, unary -, ! && ||, < <= > >= = == !=, ( ), if(c, a, b), round(x [, decimals]), // comments.
 *   "+" adds numbers and otherwise concatenates as text (Ignition rule). Floating point
 *   values are printed like Java (446.0), integers without decimals.
 * Execution: exec 'TagGroupRate' -> evaluated each cycle of the tag group (BFL_Geometry_1s = 1000 ms);
 *            exec 'EventDriven'  -> evaluated when a referenced tag changes.
 * A tag only notifies subscribers when its value changes (as in Ignition).
 * ========================================================================== */
(function (g) {
  'use strict';
  var HMI = g.HMI, T = HMI.Tags;
  var GROUPS = { BFL_Geometry_1s: 1000 };

  /* ------------------------------------------------------------ values -- */
  function V(t, v) { return { t: t, v: v }; }
  function num(x) { return x.t === 'b' ? (x.v ? 1 : 0) : x.t === 's' ? Number(x.v) : x.v; }
  function truthy(x) { return x.t === 'b' ? x.v : x.t === 's' ? x.v !== '' && x.v !== 'false' : x.v !== 0; }
  function str(x) {
    if (x.t === 's') return x.v;
    if (x.t === 'b') return x.v ? 'true' : 'false';
    if (x.t === 'f') return Number.isInteger(x.v) ? x.v.toFixed(1) : String(x.v);
    return String(x.v);
  }
  function fromTag(t) {
    if (!t) return V('s', '');
    switch (t.dataType) {
      case 'Boolean': return V('b', !!t.value);
      case 'Int4': return V('i', t.value);
      case 'String': return V('s', t.value);
      default: return V('f', Number(t.value));
    }
  }
  function toTag(dataType, x) {
    if (dataType === 'String') return str(x);
    if (dataType === 'Boolean') return truthy(x);
    return num(x);
  }

  /* ----------------------------------------------------------- compile -- */
  /** Compile an expression; base = instance path (for [.]), returns {fn, refs}. */
  function compile(src, base) {
    var s = src.replace(/\/\/[^\n]*/g, ''), i = 0, refs = [];
    function ws() { while (i < s.length && /\s/.test(s[i])) i++; }
    function peek(t) { ws(); return s.substr(i, t.length) === t; }
    function eat(t) { if (peek(t)) { i += t.length; return true; } return false; }
    function expect(t) { if (!eat(t)) throw new Error('Expected ' + t + ' at ' + i + ' in ' + src.slice(0, 60)); }
    function resolve(p) {
      if (p.indexOf('[.]') !== 0) throw new Error('Only relative [.] references are supported: ' + p);
      var parts = base.split('/'), segs = p.slice(3).split('/');
      while (segs[0] === '..') { parts.pop(); segs.shift(); }
      return parts.concat(segs).join('/');
    }
    function primary() {
      ws();
      var c = s[i], m;
      if (c === '(') { i++; var e = orE(); expect(')'); return e; }
      if (c === '"' || c === "'") {
        var q = c, j = ++i, out = '';
        while (s[i] !== q) { if (i >= s.length) throw new Error('Unterminated string'); i++; }
        out = s.slice(j, i); i++;
        return function () { return V('s', out); };
      }
      if (c === '{') {
        var k = s.indexOf('}', i), path = resolve(s.slice(i + 1, k).trim()); i = k + 1;
        if (refs.indexOf(path) < 0) refs.push(path);
        return function () { return fromTag(T.get(path)); };
      }
      if ((m = /^\d+(\.\d+)?/.exec(s.slice(i)))) {
        i += m[0].length; var val = Number(m[0]), tt = m[1] ? 'f' : 'i';
        return function () { return V(tt, val); };
      }
      if ((m = /^[A-Za-z_]\w*/.exec(s.slice(i)))) {
        var name = m[0]; i += name.length; expect('(');
        var args = [];
        if (!eat(')')) { do { args.push(orE()); } while (eat(',')); expect(')'); }
        if (name === 'if') return function () { return truthy(args[0]()) ? args[1]() : args[2](); };
        if (name === 'round') return function () {
          var x = num(args[0]());
          if (args.length < 2) return V('i', Math.round(x));
          var d = num(args[1]()), f = Math.pow(10, d);
          return V('f', Math.round(x * f) / f);
        };
        throw new Error('Function not supported here: ' + name);
      }
      throw new Error('Unexpected "' + c + '" at ' + i);
    }
    function unary() {
      if (eat('!')) { var a = unary(); return function () { return V('b', !truthy(a())); }; }
      ws();
      if (s[i] === '-' && !/\d/.test(s[i + 1] || '') ) { i++; var b = unary(); return function () { var x = b(); return V(x.t === 'i' ? 'i' : 'f', -num(x)); }; }
      if (s[i] === '-') { i++; var c = unary(); return function () { var x = c(); return V(x.t, -num(x)); }; }
      return primary();
    }
    function mul() {
      var l = unary();
      for (;;) {
        if (eat('*')) { var r = unary(), a = l; l = (function (a, r) { return function () { var x = a(), y = r(); return V(x.t === 'i' && y.t === 'i' ? 'i' : 'f', num(x) * num(y)); }; })(a, r); }
        else if (peek('/') && !peek('//')) { i++; var r2 = unary(), a2 = l; l = (function (a, r) { return function () { return V('f', num(a()) / num(r())); }; })(a2, r2); }
        else return l;
      }
    }
    function add() {
      var l = mul();
      for (;;) {
        if (eat('+')) {
          var r = mul(), a = l;
          l = (function (a, r) { return function () {
            var x = a(), y = r();
            if (x.t !== 's' && y.t !== 's') return V(x.t === 'i' && y.t === 'i' ? 'i' : 'f', num(x) + num(y));
            return V('s', str(x) + str(y));
          }; })(a, r);
        } else if (peek('-')) {
          i++; var r3 = mul(), a3 = l;
          l = (function (a, r) { return function () { var x = a(), y = r(); return V(x.t === 'i' && y.t === 'i' ? 'i' : 'f', num(x) - num(y)); }; })(a3, r3);
        } else return l;
      }
    }
    function cmp() {
      var l = add(), ops = ['<=', '>=', '!=', '==', '<', '>', '='];
      for (var k = 0; k < ops.length; k++) {
        if (eat(ops[k])) {
          var op = ops[k], r = add();
          return function () {
            var x = l(), y = r();
            var a = x.t === 's' || y.t === 's' ? str(x) : num(x), b = x.t === 's' || y.t === 's' ? str(y) : num(y);
            switch (op) { case '<': return V('b', a < b); case '>': return V('b', a > b); case '<=': return V('b', a <= b); case '>=': return V('b', a >= b);
              case '!=': return V('b', a !== b); default: return V('b', a === b); }
          };
        }
      }
      return l;
    }
    function andE() { var l = cmp(); while (eat('&&')) { var r = cmp(), a = l; l = (function (a, r) { return function () { return V('b', truthy(a()) && truthy(r())); }; })(a, r); } return l; }
    function orE() { var l = andE(); while (eat('||')) { var r = andE(), a = l; l = (function (a, r) { return function () { return V('b', truthy(a()) || truthy(r())); }; })(a, r); } return l; }
    var fn = orE(); ws();
    if (i < s.length) throw new Error('Unexpected text at ' + i + ': ' + s.slice(i, i + 20));
    return { fn: fn, refs: refs };
  }

  /* ------------------------------------------------------------ engine -- */
  var items = [];          // {path, dataType, fn, refs, exec, group}
  function evalItem(it) {
    try { T.set(it.path, toTag(it.dataType, it.fn())); }
    catch (e) { T.set(it.path, T.value(it.path), 'Bad'); if (!it.err) { it.err = true; console.warn('Expression tag ' + it.path + ': ' + e.message); } }
  }

  HMI.Expr = {
    compile: compile,
    /** Evaluate an expression string once (used by tests and docs). */
    evaluate: function (src, base) { var c = compile(src, base); return str(c.fn()); },

    /** Register every expression tag below root (once per line). */
    register: function (root) {
      T.list(root).forEach(function (path) {
        var t = T.get(path);
        if (!t.expr || items.some(function (x) { return x.path === path; })) return;
        var base = path.split('/').slice(0, -1).join('/');
        var c = compile(t.expr, base);
        var it = { path: path, dataType: t.dataType, fn: c.fn, refs: c.refs, exec: t.exec || 'EventDriven', group: t.tagGroup };
        items.push(it);
        if (it.exec === 'EventDriven') {
          var pending = false;
          c.refs.forEach(function (r) {
            T.subscribe(r, function () { if (pending) return; pending = true; g.setTimeout(function () { pending = false; evalItem(it); }, 0); });
          });
        }
        evalItem(it);
      });
    },
    start: function () {
      Object.keys(GROUPS).forEach(function (gname) {
        g.setInterval(function () { items.forEach(function (it) { if (it.exec === 'TagGroupRate' && it.group === gname) evalItem(it); }); }, GROUPS[gname]);
      });
    },
    TAG_GROUPS: GROUPS
  };
})(window);
