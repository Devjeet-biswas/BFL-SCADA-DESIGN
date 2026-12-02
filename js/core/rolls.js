/* =============================================================================
 * rolls.js  -  Roll log (stand-in for the PostgreSQL table bfl.roll_log) and roll events
 *
 * One record per roll the winder produces:
 *   { id, line, rollNo, batch, order, product, recipe, start, end, length_m, station, user, simulated }
 *   end = null while the roll is being wound.
 * Writer (Ignition: gateway tag change script on Winder/RollChange_Count, IGNITION-MAPPING.md 8c):
 *   on each roll change the running record is closed (end time, Winder/LastRoll_m) and a new one
 *   is opened with the next roll number and a batch number built from Order/BatchFormat; the
 *   gateway writes Winder/Roll_No and Winder/Batch_No for the HMI.
 * Search (Ignition: Named Query Rolls/Search, run only when the user presses Search):
 *   partial match on the stored batch_no and roll_no fields, newest first. The batch text is
 *   never parsed: line, date and times come from the record.
 * Events in a time window (Ignition: alarm journal + roll_log + recipe_log + history of
 *   Conveying/Cleaning): roll changes, recipe changes, alarms, filter cleaning cycles.
 * Past records come from the simulation (sim-archive.js); live records from the writer below.
 * Records are kept in memory (7 days); the HTML reference does not persist them.
 * ========================================================================== */
(function (g) {
  'use strict';
  var HMI = g.HMI, T = HMI.Tags;
  var KEEP_MS = 7 * 86400000;
  var recs = [];                      // all lines, oldest first
  var byId = Object.create(null);
  var seq = 1;
  var cleanLive = [];                 // live filter cleaning starts {line, ts, station}
  var listeners = [];

  function p2(n) { return (n < 10 ? '0' : '') + n; }
  function lineNo(line) { var m = /(\d+)$/.exec(line); return m ? m[1] : line; }
  function dayKey(ts) { var d = new Date(ts); return d.getFullYear() + p2(d.getMonth() + 1) + p2(d.getDate()); }
  function notify() { listeners.forEach(function (cb) { try { cb(); } catch (e) { /* ignore */ } }); }

  /** Batch number from a format: {LL} line number, {YYYY} {MM} {DD} roll start date, {SSS} daily sequence, {RRRR} roll number. */
  function format(fmt, line, ts, daySeq, rollNo) {
    var d = new Date(ts), pad = function (n, w) { n = String(n); while (n.length < w) n = '0' + n; return n; };
    return String(fmt || HMI.Schema.BATCH_FORMAT).replace(/\{(L+|Y{4}|MM|DD|S+|R+)\}/g, function (m, k) {
      if (k.charAt(0) === 'L') return pad(lineNo(line), k.length);
      if (k === 'YYYY') return String(d.getFullYear());
      if (k === 'MM') return p2(d.getMonth() + 1);
      if (k === 'DD') return p2(d.getDate());
      if (k.charAt(0) === 'S') return pad(daySeq, k.length);
      return pad(rollNo, k.length);
    });
  }
  /** Next daily sequence number of a line (rolls started on the same calendar day + 1). */
  function daySeqOf(line, ts) {
    var k = dayKey(ts), n = 0;
    recs.forEach(function (r) { if (r.line === line && dayKey(r.start) === k) n++; });
    return n + 1;
  }
  function add(r) {
    r.id = r.id || 'K' + (seq++);
    recs.push(r); byId[r.id] = r;
    return r;
  }
  function prune() {
    var min = Date.now() - KEEP_MS - 86400000;
    if (recs.length && recs[0].end && recs[0].end < min) {
      recs = recs.filter(function (r) { if (r.end && r.end < min) { delete byId[r.id]; return false; } return true; });
    }
    cleanLive = cleanLive.filter(function (c) { return c.ts >= min; });
  }

  var Rolls = {
    KEEP_MS: KEEP_MS,
    format: format,
    onChange: function (cb) { listeners.push(cb); return function () { var i = listeners.indexOf(cb); if (i >= 0) listeners.splice(i, 1); }; },

    /** Insert past records (simulation prefill only). Records must be sorted by start. */
    seed: function (list) { list.forEach(function (r) { r.simulated = true; add(r); }); recs.sort(function (a, b) { return a.start - b.start; }); notify(); },

    get: function (id) { return byId[id] || null; },
    /** Running roll of a line (end = null), else null. */
    current: function (line) { for (var i = recs.length - 1; i >= 0; i--) if (recs[i].line === line && recs[i].end === null) return recs[i]; return null; },
    list: function (line, t0, t1) {
      return recs.filter(function (r) { return (!line || r.line === line) && (r.end === null ? Date.now() : r.end) >= t0 && r.start <= t1; });
    },
    count: function () { return recs.length; },

    /** Search by roll or batch number: partial, case-insensitive, on the stored fields only. Newest first. */
    search: function (text, limit) {
      var q = String(text || '').trim().toLowerCase();
      if (!q) return [];
      var out = recs.filter(function (r) { return r.batch.toLowerCase().indexOf(q) >= 0 || String(r.rollNo).indexOf(q) >= 0; });
      out.sort(function (a, b) { return b.start - a.start; });
      return out.slice(0, limit || 200);
    },

    /** Events of a line between t0 and t1, oldest first: {ts, type, text, prio?}.
     *  type: roll (roll change), recipe (recipe change), alarm (activation), cleaning (filter cleaning start). */
    events: function (line, t0, t1) {
      var out = [], root = HMI.Site.root + '/' + line;
      var mine = recs.filter(function (r) { return r.line === line; });
      mine.forEach(function (r, i) {
        if (r.start >= t0 && r.start <= t1) {
          out.push({ ts: r.start, type: 'roll', text: 'Roll change: roll ' + r.rollNo + ' (' + r.batch + ') started on station ' + r.station });
          var prev = mine[i - 1];
          if (prev && prev.recipe !== r.recipe) out.push({ ts: r.start, type: 'recipe', text: 'Recipe change: ' + prev.recipe + ' to ' + r.recipe });
        }
        if (r.end && r.end >= t0 && r.end <= t1 && !(mine[i + 1] && mine[i + 1].start === r.end)) out.push({ ts: r.end, type: 'roll', text: 'Roll ' + r.rollNo + ' ended (' + Math.round(r.length_m) + ' m)' });
      });
      if (HMI.Recipes) HMI.Recipes.log(line).forEach(function (e) {
        if (/Loaded/.test(e.action) && e.ts >= t0 && e.ts <= t1) out.push({ ts: e.ts, type: 'recipe', text: 'Recipe loaded: ' + e.recipe + ' (' + e.user + ')' });
      });
      HMI.Alarms.journal({ line: line, from: t0, to: t1, events: ['Active'] }).forEach(function (e) {
        out.push({ ts: e.ts, type: 'alarm', prio: e.priority, text: e.priority + ' alarm: ' + e.display + ': ' + e.label });
      });
      var live = HMI.History.liveSince ? HMI.History.liveSince() : 0;
      if (HMI.History.archiveEvents && t0 < live) HMI.History.archiveEvents(root, t0, Math.min(t1, live)).forEach(function (e) { out.push(e); });
      cleanLive.forEach(function (c) { if (c.line === line && c.ts >= t0 && c.ts <= t1) out.push({ ts: c.ts, type: 'cleaning', text: 'Filter cleaning, station ' + c.station }); });
      out.sort(function (a, b) { return a.ts - b.ts; });
      return out;
    },

    /* ------------------------------------------------ gateway roll-change script stand-in -- */
    /** Watch the roll-change counter of each line (Ignition: gateway tag change event). */
    attach: function (roots) {
      roots.forEach(function (root) {
        var line = root.split('/').pop();
        if (!T.value(root + '/Order/BatchFormat')) T.set(root + '/Order/BatchFormat', HMI.Schema.BATCH_FORMAT);
        var cur = Rolls.current(line);
        if (cur) { T.set(root + '/Winder/Roll_No', cur.rollNo); T.set(root + '/Winder/Batch_No', cur.batch); }
        var last = T.value(root + '/Winder/RollChange_Count', 0);
        T.subscribe(root + '/Winder/RollChange_Count', function (t) {
          if (!(t.value > last)) { last = t.value; return; }
          last = t.value;
          Rolls.rollChange(root, Date.now());
        });
        // filter cleaning starts per station (Ignition: history of Conveying/Cleaning, on change)
        HMI.Schema.EXTRUDER_IDS.forEach(function (id) {
          var P = root + '/Extruder' + id + '/Conveying/Cleaning', was = !!T.value(P);
          T.subscribe(P, function (t) { if (t.value && !was) cleanLive.push({ line: line, ts: Date.now(), station: id }); was = !!t.value; });
        });
      });
    },

    /** Close the running roll of a line and open the next one. */
    rollChange: function (root, ts) {
      var line = root.split('/').pop(), cur = Rolls.current(line);
      var lastNo = cur ? cur.rollNo : 0;
      if (!cur) { recs.forEach(function (r) { if (r.line === line) lastNo = Math.max(lastNo, r.rollNo); }); }
      if (cur) { cur.end = ts; cur.length_m = T.value(root + '/Winder/LastRoll_m', 0); }
      var no = lastNo + 1, ds = daySeqOf(line, ts);
      var r = add({ line: line, rollNo: no, batch: format(T.value(root + '/Order/BatchFormat'), line, ts, ds, no),
        order: T.value(root + '/Order/OrderNo'), product: T.value(root + '/Order/Product'), recipe: T.value(root + '/Order/Recipe'),
        start: ts, end: null, length_m: 0, station: T.value(root + '/Winder/ActiveStation', 1), user: HMI.Security.user().display, simulated: false });
      T.set(root + '/Winder/Roll_No', r.rollNo); T.set(root + '/Winder/Batch_No', r.batch);
      prune(); notify();
      return r;
    },
    /** Length of a roll: stored length, or the live roll length while it is wound. */
    lengthOf: function (r) { return r.end === null ? T.value(HMI.Site.root + '/' + r.line + '/Winder/RollLength_PV', 0) : r.length_m; }
  };

  HMI.Rolls = Rolls;
})(window);
