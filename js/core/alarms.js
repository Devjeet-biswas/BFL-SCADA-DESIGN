/* =============================================================================
 * alarms.js  -  Alarm pipeline (equivalent of Ignition tag alarms + journal + pipeline)
 *
 * ONE alarm model, used by the simulation, the header counter, the banner, the
 * alarm popup and the Alarms screen. Every alarm is configured on a tag (udts.js):
 *
 *   path      source tag path            BFL/Line05/ExtruderA/Zone3/Temp_PV
 *   name      alarm name                 DevHigh
 *   label     alarm text                 Temperature above setpoint
 *   priority  Critical | High | Medium | Low
 *   mode      AboveSetpoint | BelowSetpoint | Equal
 *   limit     setpoint (fixed or tag + offset), evaluated live
 *   deadband  in engineering units (clear below/above limit -/+ deadband)
 *   delay     on-delay in seconds (Ignition: Active Delay)
 *   message   operator guidance text
 *   group     equipment group (Extruder A, Dosing A, Die, Cooling, Bubble, Thickness, Haul-off, Treater, Winder, Line)
 *   display   equipment instance (Extruder A zone 3)
 *   enabled   conditions (AND)
 *
 * States follow Ignition: Active Unacked, Active Acked, Cleared Unacked, Cleared Acked.
 * Shelving hides an alarm from lists, counters, banner and horn for a time; the
 * condition keeps being evaluated and journaled. Critical alarms cannot be shelved.
 * Horn: per line; set when a High or Critical alarm goes active (tag Status/Horn), reset by Silence.
 * ========================================================================== */
(function (g) {
  'use strict';
  var HMI = g.HMI;
  var T = HMI.Tags;

  var PRIORITY = { Low: 1, Medium: 2, High: 3, Critical: 4 };
  var PRIORITIES = ['Critical', 'High', 'Medium', 'Low'];
  var JOURNAL_MAX = 20000;
  var SHELVE_LEVEL = 2, ACK_LEVEL = 1;

  var alarms = [];               // all configured alarm instances
  var byId = Object.create(null);
  var journal = [];              // newest first
  var listeners = [];
  var horn = Object.create(null); // line root -> bool
  var dirty = false;

  function lineRoot(path) { var p = path.split('/'); return p[0] + '/' + p[1]; }
  function inPrefix(a, prefix) { return !prefix || a.source.indexOf(prefix + '/') === 0; }
  function user() { return HMI.Security ? HMI.Security.user().display : ''; }

  function condOk(c) {
    var v = T.value(c.path);
    if (typeof v === 'boolean') v = v ? 1 : 0;
    switch (c.op) {
      case 'truthy': return !!v;
      case '==': return v === c.val;
      case '!=': return v !== c.val;
      case '>': return v > c.val;
      case '<': return v < c.val;
      case '>=': return v >= c.val;
      case '<=': return v <= c.val;
    }
    return false;
  }
  function limitOf(d) { return typeof d.setpoint === 'object' ? T.value(d.setpoint.path, 0) + d.setpoint.offset : d.setpoint; }

  function entry(a, event, extra) {
    var e = { ts: Date.now(), event: event, id: a.id, line: a.line, path: a.source, name: a.name, label: a.label,
              display: a.display, group: a.group, priority: a.priority, value: a.value, limit: a.limit, unit: a.unit, user: '', note: '' };
    if (extra) for (var k in extra) e[k] = extra[k];
    return e;
  }
  function log(a, event, extra) {
    journal.unshift(entry(a, event, extra));
    if (journal.length > JOURNAL_MAX) journal.length = JOURNAL_MAX;
  }
  function setHorn(root, on) {
    if (!!horn[root] === on) return;
    horn[root] = on;
    if (T.exists(root + '/Status/Horn')) T.set(root + '/Status/Horn', on);
  }
  function shelved(a, now) { return a.shelvedUntil && a.shelvedUntil > (now || Date.now()); }

  var Alarms = {
    PRIORITY: PRIORITY, PRIORITIES: PRIORITIES, SHELVE_LEVEL: SHELVE_LEVEL, ACK_LEVEL: ACK_LEVEL,
    SHELVE_MINUTES: [15, 30, 60, 120, 480],

    /** (Re)build alarm instances from tag configuration. Keeps existing state. */
    rebuild: function (root) {
      var old = byId;
      alarms = []; byId = Object.create(null);
      T.list(root).forEach(function (path) {
        var t = T.get(path);
        if (!t.alarms) return;
        t.alarms.forEach(function (def) {
          var id = path + ':' + def.name;
          var a = old[id] || {
            id: id, source: path, name: def.name, active: false, acked: true,
            activeTs: 0, clearTs: 0, ackTs: 0, ackUser: '', value: null, limit: null, pendingSince: null,
            shelvedUntil: 0, shelveReason: '', shelveUser: ''
          };
          a.def = def; a.line = path.split('/')[1];
          a.label = def.label; a.message = def.message || ''; a.display = def.display || ''; a.group = def.group || a.display;
          a.priority = PRIORITY[def.priority] ? def.priority : 'Low';
          a.mode = def.mode; a.deadband = def.deadband || 0; a.delay = def.delay || 0; a.unit = t.engUnit || '';
          alarms.push(a); byId[id] = a;
        });
      });
      dirty = true;
    },

    /** Evaluate all alarms. Called on a fixed scan by the app (Ignition: tag alarm evaluation). */
    evaluate: function () {
      var now = Date.now();
      for (var i = 0; i < alarms.length; i++) {
        var a = alarms[i], d = a.def, t = T.get(a.source);
        if (!t) continue;
        if (a.shelvedUntil && a.shelvedUntil <= now) {
          a.shelvedUntil = 0; log(a, 'Shelve expired', { note: a.shelveReason }); a.shelveReason = ''; a.shelveUser = ''; dirty = true;
        }
        var enabled = true;
        for (var k = 0; k < d.enabled.length; k++) if (!condOk(d.enabled[k])) { enabled = false; break; }
        var v = t.value; if (typeof v === 'boolean') v = v ? 1 : 0;
        var sp = limitOf(d), db = a.deadband;
        a.limit = sp;
        var on = false;
        if (enabled && t.quality === 'Good') {
          if (d.mode === 'AboveSetpoint') on = a.active ? v > sp - db : v > sp;
          else if (d.mode === 'BelowSetpoint') on = a.active ? v < sp + db : v < sp;
          else if (d.mode === 'Equal') on = v === sp;
        }
        if (on) {
          if (!a.active) {
            if (a.pendingSince == null) a.pendingSince = now;
            if (now - a.pendingSince >= a.delay * 1000) {
              a.active = true; a.acked = false; a.activeTs = now; a.clearTs = 0; a.ackTs = 0; a.ackUser = '';
              a.value = v; a.pendingSince = null;
              log(a, 'Active');
              if (PRIORITY[a.priority] >= PRIORITY.High && !shelved(a, now)) setHorn(lineRoot(a.source), true);
              dirty = true;
            }
          } else { a.value = v; }
        } else {
          a.pendingSince = null;
          if (a.active) {
            a.active = false; a.clearTs = now; a.value = v;
            log(a, 'Clear');
            dirty = true;
          }
        }
      }
      if (dirty) { dirty = false; Alarms.notify(); }
    },

    /* ------------------------------------------------ acknowledge -- */
    acknowledge: function (id) { return Alarms.acknowledgeIds([id]); },
    /** Acknowledge a list of alarm ids (one, filtered, all). Returns the count. */
    acknowledgeIds: function (ids) {
      if (HMI.Security && !HMI.Security.canWrite(ACK_LEVEL)) { if (HMI.UI) HMI.UI.toast('Acknowledge requires user level ' + ACK_LEVEL, true); return 0; }
      var u = user(), n = 0, now = Date.now();
      ids.forEach(function (id) {
        var a = byId[id]; if (!a || a.acked) return;
        a.acked = true; a.ackTs = now; a.ackUser = u; log(a, 'Ack', { user: u }); n++;
      });
      if (n) Alarms.notify();
      return n;
    },
    acknowledgeAll: function (prefix) {
      return Alarms.acknowledgeIds(Alarms.status(prefix).filter(function (a) { return !a.acked; }).map(function (a) { return a.id; }));
    },

    /* ----------------------------------------------------- shelve -- */
    canShelve: function (a) {
      if (a.priority === 'Critical') return { ok: false, msg: 'Critical alarms cannot be shelved' };
      if (HMI.Security && !HMI.Security.canWrite(SHELVE_LEVEL)) return { ok: false, msg: 'Shelving requires user level ' + SHELVE_LEVEL + ' (' + HMI.Security.levelName(SHELVE_LEVEL) + ')' };
      return { ok: true };
    },
    shelve: function (id, minutes, reason) {
      var a = byId[id]; if (!a) return { ok: false, msg: 'Alarm not found' };
      var c = Alarms.canShelve(a); if (!c.ok) return c;
      reason = String(reason || '').trim();
      if (reason.length < 3) return { ok: false, msg: 'Enter a reason' };
      var u = user();
      a.shelvedUntil = Date.now() + minutes * 60000; a.shelveReason = reason; a.shelveUser = u;
      log(a, 'Shelved', { user: u, note: minutes + ' min: ' + reason });
      if (HMI.Security) HMI.Security.audit('Shelve alarm', a.id, '', minutes + ' min: ' + reason);
      Alarms.notify();
      return { ok: true };
    },
    unshelve: function (id) {
      var a = byId[id]; if (!a || !a.shelvedUntil) return { ok: false, msg: 'Alarm is not shelved' };
      if (HMI.Security && !HMI.Security.canWrite(SHELVE_LEVEL)) return { ok: false, msg: 'Unshelving requires user level ' + SHELVE_LEVEL };
      var u = user();
      a.shelvedUntil = 0; log(a, 'Unshelved', { user: u, note: a.shelveReason }); a.shelveReason = ''; a.shelveUser = '';
      Alarms.notify();
      return { ok: true };
    },
    shelvedList: function (prefix) {
      var now = Date.now();
      return alarms.filter(function (a) { return shelved(a, now) && inPrefix(a, prefix); })
        .sort(function (x, y) { return x.shelvedUntil - y.shelvedUntil; });
    },

    /* ------------------------------------------------------- horn -- */
    silenceHorn: function (prefix) {
      var n = 0;
      Object.keys(horn).forEach(function (r) { if (horn[r] && (!prefix || r === prefix)) { setHorn(r, false); n++; } });
      if (n) Alarms.notify();
    },
    hornActive: function (prefix) {
      if (prefix) return !!horn[prefix];
      return Object.keys(horn).some(function (r) { return horn[r]; });
    },

    /* ----------------------------------------------- status views -- */
    /** Alarms to display: active ones plus cleared-but-unacknowledged ones, not shelved. Sorted:
     *  unacknowledged first, then priority, then newest. prefix e.g. 'BFL/Line02'. */
    status: function (prefix) {
      var now = Date.now();
      return alarms.filter(function (a) { return (a.active || !a.acked) && !shelved(a, now) && inPrefix(a, prefix); }).sort(function (x, y) {
        if (x.acked !== y.acked) return x.acked ? 1 : -1;
        var p = PRIORITY[y.priority] - PRIORITY[x.priority];
        if (p) return p;
        return (y.activeTs || 0) - (x.activeTs || 0);
      });
    },
    /** State name used on the screen. */
    stateOf: function (a) { return a.active ? (a.acked ? 'Active, acknowledged' : 'Active, unacknowledged') : 'Cleared, unacknowledged'; },

    /** Counts for header, banner and screen (same source as status()). */
    counts: function (prefix) {
      var s = Alarms.status(prefix);
      var c = { active: 0, unacked: 0, shown: s.length, top: s.length ? s[0] : null, shelved: Alarms.shelvedList(prefix).length, byPriority: {} };
      PRIORITIES.forEach(function (p) { c.byPriority[p] = { active: 0, unacked: 0 }; });
      s.forEach(function (a) {
        if (a.active) { c.active++; c.byPriority[a.priority].active++; }
        if (!a.acked) { c.unacked++; c.byPriority[a.priority].unacked++; }
      });
      return c;
    },

    /* -------------------------------------------------- journal -- */
    /** Journal query (Ignition: Alarm Journal). f = {prefix|line, priorities[], group, from, to, events[]} */
    journal: function (f) {
      if (typeof f === 'string') f = { prefix: f };
      f = f || {};
      var line = f.line || (f.prefix ? f.prefix.split('/')[1] : null);
      return journal.filter(function (e) {
        if (line && e.line !== line) return false;
        if (f.from && e.ts < f.from) return false;
        if (f.to && e.ts > f.to) return false;
        if (f.priorities && f.priorities.indexOf(e.priority) < 0) return false;
        if (f.group && e.group !== f.group) return false;
        if (f.events && f.events.indexOf(e.event) < 0) return false;
        return true;
      });
    },
    /** Most frequent alarms (count of activations) in a journal query. */
    frequent: function (f, top) {
      var m = Object.create(null);
      Alarms.journal(f).forEach(function (e) {
        var r = m[e.id] || (m[e.id] = { id: e.id, line: e.line, label: e.label, display: e.display, group: e.group, priority: e.priority, count: 0, last: 0, activeMs: 0, _clr: null });
        if (e.event === 'Clear') r._clr = e.ts;
        if (e.event === 'Active') { r.count++; r.last = Math.max(r.last, e.ts); if (r._clr) { r.activeMs += r._clr - e.ts; r._clr = null; } }
      });
      return Object.keys(m).map(function (k) { return m[k]; }).filter(function (r) { return r.count; })
        .sort(function (a, b) { return b.count - a.count || b.last - a.last; }).slice(0, top || 10);
    },
    /** Insert historical journal entries (simulation backfill only). */
    seedJournal: function (entries) {
      journal = journal.concat(entries).sort(function (a, b) { return b.ts - a.ts; });
      if (journal.length > JOURNAL_MAX) journal.length = JOURNAL_MAX;
      Alarms.notify();
    },

    /** Configured alarm instances (optionally of one line). */
    definitions: function (prefix) { return alarms.filter(function (a) { return inPrefix(a, prefix); }); },
    groups: function (prefix) {
      var seen = {}, out = [];
      alarms.forEach(function (a) { if (inPrefix(a, prefix) && !seen[a.group]) { seen[a.group] = 1; out.push(a.group); } });
      return out;
    },
    get: function (id) { return byId[id] || null; },
    configuredCount: function () { return alarms.length; },

    onChange: function (cb) {
      listeners.push(cb);
      return function () { var i = listeners.indexOf(cb); if (i >= 0) listeners.splice(i, 1); };
    },
    notify: function () { listeners.slice().forEach(function (cb) { try { cb(); } catch (e) { console.error(e); } }); }
  };

  HMI.Alarms = Alarms;
})(window);
