/* =============================================================================
 * main.js  -  Boot sequence
 *   1. create the tag tree: one line instance per line   -> Ignition: UDT instances
 *   2. connect the simulated PLCs (one per line)          -> Ignition: OPC UA devices
 *   3. register alarms and history                        -> Ignition: tag alarms, Tag History
 *   4. build the shell on the remembered line and route   -> Ignition: Perspective page
 * When a line's PLC reports a new configuration (Config/Revision changes) the
 * history registration is refreshed and, if it is the selected line, the
 * active view is rebuilt so extruders, zones and components appear or vanish.
 * ========================================================================== */
(function (g) {
  'use strict';
  var HMI = g.HMI, SIM = g.SIM, T = HMI.Tags, Site = HMI.Site;

  function boot() {
    var roots = Site.lines.map(function (id) { return Site.root + '/' + id; });
    roots.forEach(function (r) { HMI.Schema.create(r); });

    // simulated PLCs (developer overrides from the SIM panel are applied here)
    var over = SIM.Panel.overrides();
    Site.lines.forEach(function (id) {
      var setup = SIM.LineSetup[id] || { profile: 'BFL-05', warm: true };
      SIM.Engine.addLine(Site.root + '/' + id, over[id] || setup.profile, setup.warm);
    });
    SIM.Engine.start();

    roots.forEach(function (r) { HMI.Expr.register(r); });   // gateway expression tags (bubble geometry)
    HMI.Expr.start();
    HMI.Alarms.rebuild(Site.root);
    roots.forEach(function (r) { HMI.History.register(r); HMI.History.registerArray(r + '/Gauge/Profile_um', 5, 120); });
    roots.forEach(function (r) { HMI.Recipes.seed(r); });
    SIM.Backfill.run(roots);           // simulation only: 7 days of history model and rolls, 24 h buffers, 7 days alarm journal
    HMI.History.start();
    HMI.Rolls.attach(roots);           // roll log writer (Ignition: gateway tag change script on Winder/RollChange_Count)
    setInterval(HMI.Alarms.evaluate, 500);

    roots.forEach(function (r) {
      var rev = T.value(r + '/Config/Revision');
      T.subscribe(r + '/Config/Revision', function (t) {
        if (t.value === rev) return;
        rev = t.value;
        HMI.History.register(r);
        HMI.Recipes.seed(r);
        if (r === HMI.App.root()) {
          HMI.UI.closeAllPopups();
          HMI.App.setLine(HMI.App.lineId());
          HMI.UI.toast('Line configuration changed: ' + T.value(r + '/Config/LineName') + ' (' + T.value(r + '/Config/ExtruderCount') + ' extruders)');
        }
      });
    });

    HMI.App.start();
    SIM.Panel.build();
    g.HMI_READY = true;
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})(window);
