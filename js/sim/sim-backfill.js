/* =============================================================================
 * sim-backfill.js  -  Plausible past data for the simulated lines (simulation only)
 *
 * At start: builds the seeded 7-day production model (sim-archive.js), seeds the roll log
 * with its rolls, makes it the historian's archive (history before the start of recording),
 * fills the historian's own 24 h buffers from the same model (sparklines, short trends) and
 * fills the alarm journal with 7 days of events. Not ported to Ignition: there the historian,
 * the alarm journal and the roll log hold real data.
 * ========================================================================== */
(function (g) {
  'use strict';
  var HMI = g.HMI, T = HMI.Tags, SIM = g.SIM = g.SIM || {};

  function hash(str) { var h = 2166136261; for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
  function rng(seed) { return function () { seed |= 0; seed = seed + 0x6D2B79F5 | 0; var t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

  /** Daily activation rate per alarm (simulated plant behaviour). */
  function rate(a) {
    var k = a.name, l = a.label;
    if (/Hopper level low/.test(l)) return 0.35;
    if (/Hopper empty/.test(l)) return 0.05;
    if (/conveying cycles/.test(l)) return 0.12;
    if (/Flap did not/.test(l)) return 0.02;
    if (/pump fault/.test(l)) return 0.01;
    if (/Low vacuum/.test(l)) return 0.08;
    if (/Filter dirty/.test(l)) return 0.04;
    if (/Dust collector full/.test(l)) return 0.06;
    if (/^Temperature (above|below)/.test(l)) return 0.03;
    if (/Over-temperature/.test(l)) return 0.004;
    if (/Thermocouple/.test(l)) return 0.004;
    if (/Motor load/.test(l)) return 0.1;
    if (/Drive fault/.test(l)) return 0.01;
    if (/Melt pressure/.test(l)) return 0.15;
    if (/Cooling air/.test(l)) return 0.2;
    if (/Frost line/.test(l)) return 0.3;
    if (/Layflat/.test(l)) return 0.35;
    if (/unstable/.test(l)) return 0.3;
    if (/Bubble break/.test(l)) return 0.02;
    if (/Thickness (above|below)/.test(l)) return 0.3;
    if (/2σ/.test(l)) return 0.6;
    if (/Roll length/.test(l)) return 0.2;
    if (/Web tension/.test(l)) return 0.4;
    if (/Core magazine/.test(l)) return 0.5;
    if (/exhaust/.test(l)) return 0.05;
    return 0;
  }
  function installed(path) {
    var parts = path.split('/');
    for (var i = parts.length - 1; i > 1; i--) {
      var pre = parts.slice(0, i).join('/');
      if (T.exists(pre + '/Installed') && !T.value(pre + '/Installed')) return false;
      if (T.exists(pre + '/Config/Installed') && !T.value(pre + '/Config/Installed')) return false;
    }
    if (/Treater\//.test(path) && !T.value(parts.slice(0, 2).join('/') + '/Config/Has_Treater')) return false;
    return true;
  }

  function journalFor(root, now, days) {
    var out = [], line = root.split('/')[1];
    var running = T.value(root + '/Status/State') === 4;
    var users = ['Operator', 'Operator', 'Shift lead'];
    var reasons = ['Sensor under maintenance', 'Known nuisance during material change', 'Feeder being cleaned'];
    HMI.Alarms.definitions(root).forEach(function (a) {
      var r0 = rate(a) * (running ? 1 : 0.2);
      if (!r0 || !installed(a.source)) return;
      var r = rng(hash(a.id));
      var d = a.def, lim = typeof d.setpoint === 'object' ? T.value(d.setpoint.path, 0) + d.setpoint.offset : d.setpoint;
      var t = now - days * 86400000;
      for (;;) {
        t += -Math.log(1 - r()) / r0 * 86400000;              // Poisson process
        if (t > now - 15 * 60000) break;
        var dur = (a.priority === 'Critical' ? 60 : a.priority === 'High' ? 180 : 420) * (0.2 + 1.6 * r()) * 1000;
        var ack = (20 + 340 * r()) * 1000;
        var val = d.mode === 'Equal' ? 1 : d.mode === 'AboveSetpoint' ? lim + Math.max(0.2, Math.abs(lim) * 0.02 * r()) : lim - Math.max(0.2, Math.abs(lim) * 0.02 * r());
        var base = { id: a.id, line: line, path: a.source, name: a.name, label: a.label, display: a.display, group: a.group, priority: a.priority,
                     value: d.mode === 'Equal' ? 1 : Math.round(val * 10) / 10, limit: lim, unit: a.unit, user: '', note: '' };
        var u = users[Math.floor(r() * users.length)];
        var ev = [{ ts: t, event: 'Active' }, { ts: t + ack, event: 'Ack', user: u }, { ts: t + dur, event: 'Clear' }];
        if (a.priority !== 'Critical' && r() < 0.04) {
          ev.push({ ts: t + ack + 1000, event: 'Shelved', user: 'Shift lead', note: '30 min: ' + reasons[Math.floor(r() * reasons.length)] });
          ev.push({ ts: t + ack + 1000 + 1800000, event: 'Shelve expired' });
        }
        ev.forEach(function (e) { var x = {}; for (var k in base) x[k] = base[k]; for (var k2 in e) x[k2] = e[k2]; if (x.ts < now) out.push(x); });
      }
    });
    return out;
  }

  SIM.Backfill = {
    run: function (roots) {
      if (SIM.Engine && SIM.Engine.advance) SIM.Engine.advance(40);   // 10 s of process so measured values (gauge, 2σ) exist
      var now = Date.now();
      HMI.Rolls.seed(SIM.Archive.init(roots, now));                     // 7 days of rolls per line (bfl.roll_log stand-in)
      HMI.History.setArchive(SIM.Archive.provider);                     // history before the start of recording
      HMI.History.backfill(86400, SIM.Archive.value);
      SIM.Archive.persist();
      var all = [];
      roots.forEach(function (r) { all = all.concat(journalFor(r, now, 7)); });
      HMI.Alarms.seedJournal(all);
    }
  };
})(window);
