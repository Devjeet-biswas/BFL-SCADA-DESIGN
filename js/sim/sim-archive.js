/* =============================================================================
 * sim-archive.js  -  Seeded process model for past data (simulation only)
 *
 * Stands in for 7 days of historian data and roll log records that a real line would have.
 * Everything is a function of absolute time and a seed per line, so the same window always
 * gives the same curves (D-91). Not ported to Ignition: there the historian, the alarm journal
 * and bfl.roll_log hold real data.
 *
 * Per line a production timeline is generated from a fixed anchor (1 Jan 2026, local time):
 *   rolls     duration = roll length setpoint / line speed (about one roll per hour), +-3 %;
 *             rolls of the +10 um recipe run slower and are shorter in the same time
 *   orders    6 to 19 rolls; each order runs one of the line's two seed recipes (production
 *             recipe or its +10 um variant); the running order uses the live recipe
 *   stops     60 % chance of a 20 to 70 min stop at an order change, 3.5 % chance of a 15 to
 *             90 min unplanned stop before a roll; a roll always ends before a stop (Q34)
 *   live roll started "roll length / speed" ago; a line that is off at start stopped at
 *             18:00 the day before
 * Values: nominal (setpoint, else the live value rounded) + slow seeded variation and noise;
 * flows and speeds ramp up for 8 min after a stop and are 0 while stopped; thickness, bubble
 * and frost line are missing while stopped; temperatures stay (heating on). Hopper levels,
 * vacuum, filter dP and cleaning cycles follow seeded saw-tooth patterns while running.
 * Close to the start of recording the model is blended into the live values (15 min).
 * Nominals that come from live values are kept in browser storage at the first start, per line and
 * machine profile, so every later start gives the same curves.
 * ========================================================================== */
(function (g) {
  'use strict';
  var HMI = g.HMI, T = HMI.Tags, SIM = g.SIM = g.SIM || {};
  var MIN = 60000, H = 3600000, DAY = 86400000;
  var lines = {};                    // root -> model state

  function hash(str) { var h = 2166136261; for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
  function rng(seed) { return function () { seed |= 0; seed = seed + 0x6D2B79F5 | 0; var t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
  function noise(seed, t) { var x = Math.sin(seed * 0.0001 + t * 12.9898) * 43758.5453; return (x - Math.floor(x)) * 2 - 1; }
  function frac(x) { return x - Math.floor(x); }
  function anchor(now) { var a = new Date(2026, 0, 1).getTime(); return a < now - 8 * DAY ? a : now - 30 * DAY; }
  function lineNum(line) { var m = /(\d+)$/.exec(line); return m ? Number(m[1]) : 1; }

  /** Amplitude of the slow variation (engineering units). */
  function amp(path, cur, unit) {
    var a = Math.abs(cur);
    if (/_SP$|_Limit$|Installed$|_Cmd$/.test(path)) return 0;
    if (/TwoSigma_Pct$/.test(path)) return 0.45;
    if (/Stability_Pct$/.test(path)) return 3;
    if (/FLH_PV$/.test(path)) return 14;
    if (/Layflat_PV$/.test(path)) return 2.5;
    if (/Thickness_PV$/.test(path)) return Math.max(0.2, a * 0.008);
    if (/Min_um$|Max_um$/.test(path)) return a * 0.015;
    switch (unit) {
      case '°C': return 0.5;
      case 'bar': return a * 0.012;
      case 'kg/h': return a * 0.008;
      case 'rpm': return a * 0.006;
      case '%': return 1.2;
      case 'm/min': return a * 0.004;
      case 'N': return a * 0.025;
      case 'kW': return a * 0.015;
      default: return a * 0.01;
    }
  }

  /* ---------------------------------------------------------------- timeline -- */
  function build(root, now) {
    var line = root.split('/').pop(), v = function (p, d) { return T.value(root + '/' + p, d); };
    var r = rng(hash(line + '/timeline'));
    var running = v('Status/State') === 4;
    // nominal speed from the machine profile (not the live setpoint, which the thickness control trims),
    // so the timeline is the same after every reload
    var prof = SIM.Profiles && SIM.Engine ? SIM.Profiles[SIM.Engine.profileId(root)] : null, spdH;
    if (prof) {
      var tot = prof.extruders.reduce(function (a, e) { return a + e.throughput; }, 0);
      spdH = Math.round(tot / (prof.line.density * 2 * prof.recipe.layflat / 1000 * prof.recipe.thickness * 1e-6) / 60 * 10) / 10;
    } else spdH = Math.round(v('HaulOff/Speed_SP', 60));
    var spd = spdH * 1.01, len = prof ? prof.recipe.rollLength : v('Winder/RollLength_SP', 3000) || 3000;
    var th = prof ? prof.recipe.thickness : v('Gauge/Thickness_SP', 40) || 40;
    var spd1 = spd * 0.95 * th / (th + 10);                                 // +10 um variant: same layflat, 95 % output
    var liveStart = running ? now - v('Winder/RollLength_PV', 0) / Math.max(1, v('Winder/Speed_PV', spd)) * MIN : null;
    var endProd = running ? liveStart : new Date(new Date(now).setHours(0, 0, 0, 0)).getTime() - 6 * H;
    var segs = [], t = anchor(now), o = 0, left = 6 + Math.floor(r() * 14), k = 0;
    var keepFrom = now - 8 * DAY;
    var variantOf = function (oi) { return hash(line + '/order' + oi) % 2; };
    var push = function (sg) { if (sg.t1 > keepFrom) segs.push(sg); };
    var rollsByDay = {};
    while (t < endProd) {
      var stop = 0;
      if (left <= 0) { o++; left = 6 + Math.floor(r() * 14); if (r() < 0.6) stop = (20 + r() * 50) * MIN; }
      else if (r() < 0.035) stop = (15 + r() * 75) * MIN;
      var rr = r(), ru = r();
      if (stop) { push({ kind: 'stop', t0: t, t1: Math.min(t + stop, endProd) }); t += stop; if (t >= endProd) break; }
      var vr = variantOf(o), sp = vr ? spd1 : spd, dur = len / spd * MIN * (0.97 + 0.06 * rr);   // same roll time; thicker film gives a shorter roll
      var t1 = Math.min(t + dur, endProd);
      var dk = new Date(t).toDateString(); rollsByDay[dk] = (rollsByDay[dk] || 0) + 1;
      push({ kind: 'roll', t0: t, t1: t1, o: o, k: k, daySeq: rollsByDay[dk], variant: vr, speed: sp, user: ru < 0.7 ? 'Operator' : 'Shift lead' });
      k++; left--; t = t1;
    }
    var oCur = o;
    if (running) {
      var dk2 = new Date(liveStart).toDateString(); rollsByDay[dk2] = (rollsByDay[dk2] || 0) + 1;
      segs.push({ kind: 'roll', t0: liveStart, t1: Infinity, o: oCur, k: k, daySeq: rollsByDay[dk2], variant: 0, speed: spd, live: true, user: HMI.Security.user().display });
      segs.forEach(function (sg) { if (sg.kind === 'roll' && sg.o === oCur) { sg.variant = 0; sg.speed = spd; } });   // running order = live recipe
    } else segs.push({ kind: 'stop', t0: endProd, t1: Infinity, final: true });
    return { line: line, segs: segs, oCur: oCur, running: running, spd: spd, spdH: spdH, len: len, th: th };
  }

  function segAt(m, t) {
    var a = m.segs, lo = 0, hi = a.length - 1;
    if (!a.length || t < a[0].t0) return null;
    while (lo < hi) { var mid = (lo + hi + 1) >> 1; if (a[mid].t0 <= t) lo = mid; else hi = mid - 1; }
    return a[lo].t1 > t ? a[lo] : null;
  }

  /* ------------------------------------------------------------------ values -- */
  function nominalOf(m, path) {
    var c = m.cache[path];
    if (c) return c;
    var tag = T.get(path), cur = Number(tag.value) || 0, rel = path.split('/').slice(2).join('/');
    var sp = /_PV$/.test(path) && T.exists(path.replace(/_PV$/, '_SP')) ? T.value(path.replace(/_PV$/, '_SP')) : null;
    var nom = cur;
    if (/HaulOff\/Speed_PV$/.test(path)) nom = m.spdH;
    else if (/Winder\/Speed_PV$/.test(path)) nom = m.spdH * 1.01;
    else if (sp != null && /Thickness_PV$|Layflat_PV$|FLH_PV$|HaulOff\/Speed_PV$|Output_PV$|Throughput_PV$|Temp_PV$|Blower_PV$|AirTemp_PV$/.test(path)) nom = sp;
    else if (/Melt\/Temp_PV$/.test(path)) { var E = path.replace(/\/Melt\/Temp_PV$/, ''), mx = 0; for (var z = 1; z <= 8; z++) if (T.value(E + '/Zone' + z + '/Installed')) mx = Math.max(mx, T.value(E + '/Zone' + z + '/Temp_SP', 0)); nom = mx + 12; }
    else if (!m.running) {
      var R = path.split('/').slice(0, 2).join('/');
      if (/Melt\/Pressure_PV$|Die\/Pressure_PV$/.test(path)) nom = 220;
      else if (/TwoSigma_Pct$/.test(path)) nom = 3.5;
      else if (/Stability_Pct$/.test(path)) nom = 85;
      else if (/Min_um$/.test(path)) nom = T.value(R + '/Gauge/Thickness_SP', 40) * 0.95;
      else if (/Max_um$/.test(path)) nom = T.value(R + '/Gauge/Thickness_SP', 40) * 1.05;
      else if (/Drive\/Speed_PV$/.test(path)) nom = T.value(path.replace(/_PV$/, '_SP'), 0);
      else if (/Winder\/Speed_PV$/.test(path)) nom = T.value(R + '/HaulOff/Speed_SP', 0) * 1.01;
      else if (/Dosing\/Comp\d+\/Flow_PV$/.test(path)) { var D = path.replace(/\/Dosing\/Comp\d+\/Flow_PV$/, ''); nom = T.value(D + '/Throughput_SP', 0) * T.value(path.replace('Flow_PV', 'Ratio_SP'), 0) / 100; }
      else if (/Dosing\/Total_PV$/.test(path)) nom = T.value(path.replace('/Dosing/Total_PV', '/Throughput_SP'), 0);
      else if (/Status\/Output_PV$/.test(path)) nom = T.value(R + '/Status/Output_SP', 0);
    } else {
      var q = Math.max(Math.pow(10, -(tag.decimals || 0)), cur ? 5 * Math.pow(10, Math.floor(Math.log10(Math.abs(cur))) - 2) : 1);   // fixed grid: a reload gives the same nominal
      nom = Math.round(cur / q) * q;
    }
    if (m.saved[path] !== undefined) nom = m.saved[path];      // nominal kept from the first start in this browser
    else m.saved[path] = nom;
    var r = rng(hash(path));
    c = m.cache[path] = { nom: nom, a: amp(path, nom, tag.engUnit), seed: hash(path), ph: [r() * 6.28, r() * 6.28, r() * 6.28, r()],
      p1: (5 + r() * 4) * MIN, p2: (15 + r() * 6) * MIN, cur: cur, unit: tag.engUnit, isBool: tag.dataType === 'Boolean' };
    return c;
  }

  var SPEEDLIKE = /HaulOff\/Speed_PV$|Winder\/Speed_PV$|Status\/Output_PV$|Throughput_PV$|Drive\/Speed_PV$|Dosing\/Comp\d+\/Flow_PV$|Dosing\/Total_PV$|Drive\/Load_Pct$|Power_kW$/;
  var BUBBLE = /\/Gauge\/|\/Bubble\/(?!Break)|Cooling\/FLH_PV$|Layflat/;
  var PRESS = /Pressure_PV$|FilterDP_PV$/;

  function modelValue(m, path, t) {
    var c = nominalOf(m, path), sg = segAt(m, t), run = sg && sg.kind === 'roll';
    if (/Status\/State$/.test(path)) return run ? 4 : sg && sg.final ? 0 : 2;
    if (/Winder\/Roll_No$/.test(path)) return run ? lineNum(m.line) * 100000 + sg.k : NaN;
    if (/Winder\/RollLength_PV$/.test(path)) return run ? Math.round((t - sg.t0) / MIN * sg.speed) : 0;
    if (c.isBool && !/Conveying\/Cleaning$/.test(path)) return c.cur ? 1 : 0;
    // vacuum conveying patterns (only while running)
    if (/Dosing\/Comp\d+\/Level_Pct$/.test(path)) {
      if (!run) return 60;
      var ph = frac(t / c.p1 + c.ph[3]), fr = 40000 / c.p1;
      return Math.round(ph < fr ? 30 + 55 * ph / fr : 85 - 55 * (ph - fr) / (1 - fr));
    }
    if (/Conveying\/Vacuum_mbar$/.test(path)) { if (!run) return 0; var pv = frac(t / (2 * MIN) + c.ph[1] / 6.28); return pv < 0.45 ? Math.round(310 + 20 * noise(c.seed, t / 1000)) : 0; }
    if (/Conveying\/Filter_dP$/.test(path) || /Conveying\/Cleaning$/.test(path) || /Conveying\/DustLevel_Pct$/.test(path)) {
      var cp = cleanPeriod(path), pc = frac(t / cp.p + cp.ph);
      if (/Cleaning$/.test(path)) return run && pc * cp.p < 12000 ? 1 : 0;
      if (/Filter_dP$/.test(path)) return Math.round(9 + 36 * pc);
      return Math.round((20 + 30 * frac(t / (3 * DAY) + c.ph[3])) * 10) / 10;
    }
    var base = c.nom, d = sg && sg.variant ? 1 : 0;
    if (d) {
      if (/Gauge\/(Thickness_PV|Thickness_SP|Min_um|Max_um)$/.test(path)) base += 10;
      else if (/HaulOff\/Speed_(PV|SP)$|Winder\/Speed_PV$/.test(path)) base *= 0.95 * m.th / (m.th + 10);
      else if (/Output_(PV|SP)$|Throughput_(PV|SP)$|Drive\/Speed_(PV|SP)$|Flow_PV$|Dosing\/Total_PV$|Power_kW$/.test(path)) base *= 0.95;
    }
    if (!run) {
      if (SPEEDLIKE.test(path)) return 0;
      if (BUBBLE.test(path)) return NaN;
      if (PRESS.test(path)) return Math.max(0, base * 0.03);
    }
    var ramp = run ? Math.min(1, 0.4 + 0.6 * (t - sg.t0) / (8 * MIN)) : 1;
    var prevStop = run && sg.t0 > 0 ? segAt(m, sg.t0 - 1) : null;
    if (!(prevStop && prevStop.kind === 'stop')) ramp = 1;                  // only after a stop
    var s = t / 1000;
    var vv = c.a * (0.15 * Math.sin(s / 420 * 6.28 + c.ph[0]) + 0.55 * Math.sin(s / 2820 * 6.28 + c.ph[1]) + 0.6 * Math.sin(s / 19080 * 6.28 + c.ph[2]))
      + c.a * 0.12 * noise(c.seed, s);
    var x = base + vv;
    if (SPEEDLIKE.test(path)) x *= ramp;
    if (ramp < 1 && (/TwoSigma_Pct$/.test(path))) x *= 1 + 0.8 * (1 - ramp);  // profile settles after a start
    return c.nom >= 0 ? Math.max(0, x) : x;
  }

  function cleanPeriod(path) {
    var st = path.replace(/\/(Filter_dP|Cleaning|DustLevel_Pct)$/, ''), r = rng(hash(st + '/clean'));
    return { p: (15 + r() * 6) * MIN, ph: r() };
  }

  /** Value of a historized path at time t, blended into the live value close to the start of recording. */
  function value(path, t) {
    var root = path.split('/').slice(0, 2).join('/'), m = lines[root];
    if (!m) return NaN;
    var x = modelValue(m, path, t);
    if (x !== x) return x;
    var c = m.cache[path];
    if (c && !c.isBool && m.running && !/State$|Roll_No$|RollLength_PV$|Level_Pct$|Vacuum_mbar$|Filter_dP$|Cleaning$/.test(path)) {
      if (m.blend[path] === undefined) { var x0 = modelValue(m, path, m.t0); m.blend[path] = x0 === x0 ? c.cur - x0 : 0; }
      x += m.blend[path] * Math.exp(-(m.t0 - t) / (15 * MIN));
    }
    return x;
  }

  SIM.Archive = {
    /** Build the timelines (after the simulated lines and recipes exist). Returns the roll records to seed. */
    init: function (roots, now) {
      var records = [];
      roots.forEach(function (root) {
        var m = build(root, now);
        m.cache = Object.create(null); m.blend = Object.create(null); m.t0 = now;
        m.key = 'bfl.sim.nominal.' + m.line + '.' + (SIM.Engine ? SIM.Engine.profileId(root) : '');
        try { m.saved = JSON.parse(g.localStorage.getItem(m.key) || '{}') || {}; } catch (e) { m.saved = {}; }
        lines[root] = m;
        var line = m.line, v = function (p) { return T.value(root + '/' + p); };
        var recipeA = v('Order/Recipe'), productA = v('Order/Product'), orderA = v('Order/OrderNo');
        var other = HMI.Recipes ? HMI.Recipes.list(line).filter(function (rc) { return rc.name !== recipeA && HMI.Recipes.compatible(root, rc).ok; })[0] : null;
        var fmt = v('Order/BatchFormat') || HMI.Schema.BATCH_FORMAT;
        m.segs.forEach(function (sg) {
          if (sg.kind !== 'roll' || (sg.t1 !== Infinity && sg.t1 < now - HMI.Rolls.KEEP_MS)) return;
          var vB = sg.variant && other, no = lineNum(line) * 100000 + sg.k;
          records.push({ line: line, rollNo: no, batch: HMI.Rolls.format(fmt, line, sg.t0, sg.daySeq, no),
            order: sg.o === m.oCur ? orderA : 'ORD-' + (lineNum(line) * 10000 + sg.o), product: vB ? other.product : productA, recipe: vB ? other.name : recipeA,
            start: sg.t0, end: sg.live ? null : sg.t1, length_m: Math.round((Math.min(sg.t1, now) - sg.t0) / MIN * sg.speed), station: sg.k % 2 + 1, user: sg.user });
        });
      });
      return records;
    },
    value: value,
    /** Keep the nominal values so later starts give the same curves (browser storage; simulation only). */
    persist: function () { Object.keys(lines).forEach(function (r) { try { g.localStorage.setItem(lines[r].key, JSON.stringify(lines[r].saved)); } catch (e) { /* no storage */ } }); },
    /** History provider for HMI.History.setArchive: samples every stepS seconds, and cleaning events. */
    provider: {
      values: function (path, t0, t1, stepS) {
        var out = { t: [], v: [] }, st = stepS * 1000, a = Math.ceil(t0 / st) * st;
        for (var t = a; t <= t1; t += st) { out.t.push(t); out.v.push(value(path, t)); }
        return out;
      },
      events: function (root, t0, t1) {
        var m = lines[root], out = [];
        if (!m) return out;
        HMI.Schema.EXTRUDER_IDS.forEach(function (id) {
          var P = root + '/Extruder' + id + '/Conveying/Cleaning';
          if (!T.value(root + '/Extruder' + id + '/Conveying/Installed')) return;
          var cp = cleanPeriod(P);
          for (var n = Math.ceil(t0 / cp.p - cp.ph); (n + cp.ph) * cp.p <= t1; n++) {
            var ts = (n + cp.ph) * cp.p, sg = segAt(m, ts);
            if (ts >= t0 && sg && sg.kind === 'roll') out.push({ ts: ts, type: 'cleaning', text: 'Filter cleaning, station ' + id });
          }
        });
        return out;
      }
    },
    /** Production state at t (testing): 'roll' | 'stop' | null. */
    stateAt: function (root, t) { var s = lines[root] && segAt(lines[root], t); return s ? s.kind : null; }
  };
})(window);
