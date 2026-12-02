/* =============================================================================
 * sim-engine.js  -  Process simulation (stands in for the PLC and the machine)
 *
 * Fully separate from the view layer: it reads command/setpoint tags and
 * writes process values with HMI.Tags.set(). Screens never call into it.
 * In Ignition this whole file is replaced by OPC UA tags from the real PLC
 * (or by a gateway timer script / simulator device for testing).
 *
 * Model summary (all coefficients are ASSUMPTIONS chosen for plausible behaviour):
 *  heater zone   first-order lag towards equilibrium of heating output, P + feed-forward control
 *  drive         rate-limited ramp; gravimetric mode trims rpm to hold throughput setpoint
 *  throughput    rpm x kg/rpm (screw size, material, slow drift) x feed availability
 *  melt pressure base + f(rpm, viscosity(melt temp)) + screen pack pressure rise
 *  frost line    f(output / cooling capacity(blower, air temp, IBC), melt temp)
 *  stability     falls when cooling is overloaded, melt temp off window, disturbances
 *  thickness     output / (density x 2 x layflat x haul-off speed)
 *  profile       die non-uniformity pattern, reduced by profile control, plus noise
 * ========================================================================== */
(function (g) {
  'use strict';
  var HMI = g.HMI, T = HMI.Tags, Schema = HMI.Schema;
  var SIM = g.SIM = g.SIM || {};

  var R = null;                 // root of the line being simulated right now, e.g. 'BFL/Line02'
  var lines = {};                // root -> { st, profileId }  (one independent PLC per line)
  var TICK_MS = 250;
  var timer = null, speed = 1, paused = false;
  var consumption = 1.6;         // hopper consumption speed factor (SIM panel x1 to x5); D-84
  var st = null;                 // PLC internal memory (not visible to the HMI)
  var profileId = null;

  /* ---------------------------------------------------------- helpers --- */
  function v(p, d) { return T.value(R + '/' + p, d); }
  function s(p, x, q) { T.set(R + '/' + p, x, q); }
  function rnd(a) { return (Math.random() * 2 - 1) * a; }
  function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }
  function approach(x, target, rate, dt) { var d = target - x, m = rate * dt; return Math.abs(d) <= m ? target : x + (d > 0 ? m : -m); }
  function lag(x, target, tau, dt) { return x + (target - x) * (1 - Math.exp(-dt / tau)); }
  function r1(x) { return Math.round(x * 10) / 10; }
  var MAT_TREF = { PE: 210, TIE: 220, PA: 250, EVOH: 225 };

  /* ---------------------------------------------------- profile loading --- */
  function use(root) { R = root; var L = lines[root]; st = L ? L.st : null; profileId = L ? L.profileId : null; }

  function loadProfile(root, id, warm) {
    var p = SIM.Profiles[id];
    if (!p) throw new Error('Unknown profile ' + id);
    R = root;
    profileId = id;
    var L = p.line, rc = p.recipe;
    st = { t: 0, ext: {}, residual: warm ? 0.22 : 1, phases: [], stab: warm ? 92 : 0, flh: warm ? rc.flh : 0,
           layflat: warm ? rc.layflat : 0, gust: 0, airOffset: 0, tensDist: 0, breakT: 0, events: [],
           nextEvent: 240 + Math.random() * 240, lastOutSP: 0, profT: 0, breakFlag: false, lfManual: rc.layflat };
    for (var k = 0; k < 4; k++) st.phases.push(Math.random() * Math.PI * 2);
    lines[root] = { st: st, profileId: id };
    var lineNo = root.split('/').pop().replace(/^Line/, '');

    T.batch(function () {
      // ---- configuration (what the PLC reports) ----
      s('Config/LineId', 'Line ' + lineNo); s('Config/LineName', L.name); s('Config/MachineNo', 'SIM-' + id.replace('BFL-', '') + '-L' + lineNo);
      s('Config/MachineType', id);
      s('Config/LayerCount', p.extruders.length); s('Config/ExtruderCount', p.extruders.length);
      s('Config/DieDiameter_mm', L.die); s('Config/DieZoneCount', L.dieZones); s('Config/ProfileSectors', L.sectors);
      s('Config/MaxOutput_kgh', L.maxOutput); s('Config/MaxLineSpeed_mpm', L.maxSpeed); s('Config/MaxLayflat_mm', L.maxLayflat);
      s('Config/WinderType', L.winder); s('Config/WinderStations', L.stations); s('Config/WinderMaxDia_mm', L.maxDia);
      s('Config/Has_IBC', L.ibc); s('Config/Has_Cage', L.cage); s('Config/Has_Gauge', L.gauge); s('Config/Has_Treater', L.treater);

      // ---- extruders ----
      Schema.EXTRUDER_IDS.forEach(function (eid) {
        var e = null;
        p.extruders.forEach(function (x) { if (x.id === eid) e = x; });
        var E = 'Extruder' + eid;
        s(E + '/Config/Installed', !!e);
        if (!e) { resetExtruder(E); return; }
        s(E + '/Config/ScrewDia_mm', e.dia); s(E + '/Config/LD', e.ld); s(E + '/Config/ZoneCount', e.zones);
        s(E + '/Config/ComponentCount', e.comps.length); s(E + '/Config/Layer', e.layer); s(E + '/Config/Material', e.cls);
        s(E + '/Config/MaxRpm', e.maxRpm); s(E + '/Config/MaxOutput_kgh', Math.round(e.maxRpm * e.kgPerRpm));
        s(E + '/Config/Motor_kW', e.motor_kW);
        var temps = SIM.ZONE_TEMPS[e.cls];
        for (var z = 1; z <= Schema.MAX.ZONES; z++) {
          var Z = E + '/Zone' + z, inst = z <= e.zones;
          var sp = temps[Math.min(z - 1, temps.length - 1)];
          s(Z + '/Installed', inst); s(Z + '/Temp_SP', inst ? sp : 0); s(Z + '/Mode', inst ? 2 : 0);
          s(Z + '/ManualOut_SP', 40); s(Z + '/TC_Fault', false);
          s(Z + '/Temp_PV', inst ? (warm ? sp + rnd(0.5) : 24 + rnd(1)) : 0); s(Z + '/Output_Pct', 0);
        }
        for (var ci = 1; ci <= Schema.MAX.COMPONENTS; ci++) {
          var C = E + '/Dosing/Comp' + ci, comp = e.comps[ci - 1];
          s(C + '/Installed', !!comp); s(C + '/Material', comp ? comp.material : '');
          s(C + '/Ratio_SP', comp ? comp.ratio : 0); s(C + '/Ratio_PV', 0); s(C + '/Flow_PV', 0);
          s(C + '/Level_Pct', comp ? 40 + Math.random() * 45 : 0);
        }
        s(E + '/Throughput_SP', e.throughput);
        s(E + '/Drive/Mode', 1);
        s(E + '/Melt/Pressure_Max', 450);
        var rpm = warm ? e.throughput / e.kgPerRpm : 0;
        s(E + '/Drive/Speed_SP', r1(rpm)); s(E + '/Drive/Speed_PV', r1(rpm));
        s(E + '/Drive/Run_Cmd', warm); s(E + '/Drive/Running', warm); s(E + '/Drive/Fault', false); s(E + '/Drive/StartBlocked', false);
        s(E + '/Throughput_PV', warm ? e.throughput : 0);
        s(E + '/Melt/Temp_PV', warm ? temps[e.zones - 1] + 8 : 24);
        st.ext[eid] = { k: e.kgPerRpm, kEst: e.kgPerRpm, drift: 0, corr: 0, fdp: 5 + Math.random() * 15, contam: 1,
                        blockT: 0, tref: MAT_TREF[e.cls], cls: e.cls, motor: e.motor_kW, maxRpm: e.maxRpm, zones: e.zones,
                        nComp: e.comps.length, lvl: [], capMin: [], use: [] };
        for (var cj = 1; cj <= e.comps.length; cj++) { st.ext[eid].lvl[cj] = v(E + '/Dosing/Comp' + cj + '/Level_Pct'); st.ext[eid].capMin[cj] = 8 + Math.random() * 6; }
        if (SIM.Conveying) SIM.Conveying.init(R, eid, e, st);
      });

      // ---- die ----
      for (var d = 1; d <= Schema.MAX.DIE_ZONES; d++) {
        var D = 'Die/Zone' + d, din = d <= L.dieZones;
        s(D + '/Installed', din); s(D + '/Temp_SP', din ? L.dieTemp : 0); s(D + '/Mode', din ? 2 : 0);
        s(D + '/ManualOut_SP', 40); s(D + '/TC_Fault', false);
        s(D + '/Temp_PV', din ? (warm ? L.dieTemp + rnd(0.5) : 24) : 0);
      }

      // ---- line, order, cooling, gauge, haul-off, winder ----
      var total = p.extruders.reduce(function (a, x) { return a + x.throughput; }, 0);
      st.lastOutSP = total;
      s('Status/Output_SP', total); s('Status/Heating_Cmd', warm); s('Status/State', warm ? 4 : 0);
      s('Status/Start_Cmd', false); s('Status/RampStop_Cmd', false); s('Status/Reset_Cmd', false); s('Status/StartBlocked', false);
      s('Order/OrderNo', rc.order); s('Order/Product', rc.product); s('Order/Recipe', rc.recipe); s('Order/Target_m', rc.target);
      s('Order/Produced_m', warm ? Math.round(rc.target * 0.37) : 0); s('Order/Produced_kg', 0); s('Order/Rolls', warm ? 7 : 0);
      s('Cooling/Blower_SP', rc.blower); s('Cooling/Blower_PV', warm ? rc.blower : 0);
      s('Cooling/AirTemp_SP', rc.airTemp); s('Cooling/AirTemp_PV', warm ? rc.airTemp : 22);
      s('Cooling/IBC_In_SP', rc.ibc); s('Cooling/IBC_In_PV', warm ? rc.ibc : 0); s('Cooling/FLH_SP', rc.flh); s('Cooling/FLH_Mode', 1);
      s('Bubble/Layflat_SP', rc.layflat); s('Bubble/WidthCtrl_Mode', 1); s('Bubble/Break', false);
      s('Gauge/Thickness_SP', rc.thickness); s('Gauge/TwoSigma_Limit', rc.twoSigmaLimit); s('Gauge/ProfileCtrl_Mode', 1);
      s('Gauge/Density_kgm3', L.density);
      var spd = total / (L.density * 2 * rc.layflat / 1000 * rc.thickness * 1e-6) / 60;
      s('HaulOff/Mode', 1); s('HaulOff/Speed_SP', r1(spd)); s('HaulOff/Speed_PV', warm ? r1(spd) : 0);
      s('HaulOff/Nip_Cmd', warm); s('HaulOff/NipClosed', warm); s('HaulOff/Oscillation_On', true);
      s('Config/Has_Oscillation', L.osc !== false); s('Config/Has_Gusset', !!L.gusset);
      s('HaulOff/NipPressure_SP', 3.0); s('HaulOff/NipPressure_PV', warm ? 3.0 : 0);
      s('HaulOff/Osc_Cycle_SP', 6); s('HaulOff/Osc_Angle_PV', 0); s('HaulOff/TurnBarAir_On', true);
      s('HaulOff/Guide_Mode', 1); s('HaulOff/GuideWidth_SP', rc.layflat + 30); s('HaulOff/GuideWidth_PV', rc.layflat + 30);
      s('HaulOff/Gusset_On', !!(L.gusset && rc.gusset)); s('HaulOff/GussetDepth_SP', rc.gusset || 0); s('HaulOff/GussetDepth_PV', warm && L.gusset ? rc.gusset || 0 : 0);
      s('Treater/On_Cmd', rc.treater > 0); s('Treater/Power_SP', rc.treater); s('Treater/Sides', 1); s('Treater/Exhaust_OK', !!L.treater);
      s('Winder/RollLength_SP', rc.rollLength);
      s('Winder/Tension_SP', rc.tension); s('Winder/Tension_PV', warm ? rc.tension : 0); s('Winder/Contact_Pct', rc.contact); s('Winder/ActiveStation', 1);
      s('Winder/Contact_PV', warm ? rc.contact : 0); s('Winder/WindMode', 0); s('Winder/Gap_SP', 2.0); s('Winder/Gap_PV', 2.0);
      s('Winder/Taper_Pct', rc.taper != null ? rc.taper : 25);
      s('Winder/CoreID_mm', 152); s('Winder/CoreOD_mm', 172); s('Winder/CoreLength_mm', Math.ceil((rc.layflat + 100) / 100) * 100);
      s('Winder/CoreType', 'Cardboard 12 mm wall'); s('Winder/CoreMagazine', 9);
      s('Winder/Seq_Step', 0); s('Winder/Seq_Auto', true); s('Winder/RollChange_Cmd', false); s('Winder/CounterReset_Cmd', false);
      s('Winder/RollCounter', warm ? 7 : 0);
      st.seq = { step: 0, t: 0, old: 2 }; st.oscPh = 0;
      var len0 = warm ? Math.round(rc.rollLength * 0.42) : 0;
      s('Winder/RollLength_PV', len0);
      s('Winder/Station1/State', warm ? 3 : 1); s('Winder/Station1/RollLength_PV', len0); s('Winder/Station1/RollDia_PV', 172);
      s('Winder/Station2/State', 1); s('Winder/Station2/RollLength_PV', 0); s('Winder/Station2/RollDia_PV', 172);
      s('Winder/LastRoll_m', warm ? rc.rollLength : 0); s('Winder/LastRoll_Dia_mm', 0); s('Winder/LastRoll_kg', 0);
      s('Gauge/Profile_um', new Array(L.sectors).fill(0));
      s('Config/AirRingSegments', 36);
      s('Cooling/Segment_Out_Pct', new Array(36).fill(50));
      s('Cooling/LipGap_SP', 2.0); s('Cooling/LipGap_PV', 2.0);
      s('Cooling/IBC_Out_SP', rc.ibc - 5); s('Cooling/IBC_Out_PV', warm ? rc.ibc - 5 : 0);

      s('Config/Revision', (v('Config/Revision', 0) || 0) + 1);
    });
  }

  function resetExtruder(E) {
    s(E + '/Config/ZoneCount', 0); s(E + '/Config/ComponentCount', 0); s(E + '/Config/Layer', 0);
    s(E + '/Drive/Run_Cmd', false); s(E + '/Drive/Running', false); s(E + '/Drive/Speed_PV', 0); s(E + '/Drive/Speed_SP', 0);
    s(E + '/Drive/Fault', false); s(E + '/Drive/StartBlocked', false); s(E + '/Drive/Load_Pct', 0); s(E + '/Drive/Power_kW', 0);
    s(E + '/Throughput_PV', 0); s(E + '/Throughput_SP', 0); s(E + '/Melt/Pressure_PV', 0); s(E + '/Melt/Temp_PV', 0);
    for (var z = 1; z <= Schema.MAX.ZONES; z++) { s(E + '/Zone' + z + '/Installed', false); s(E + '/Zone' + z + '/Temp_PV', 0); s(E + '/Zone' + z + '/TC_Fault', false); }
    for (var c = 1; c <= Schema.MAX.COMPONENTS; c++) { s(E + '/Dosing/Comp' + c + '/Installed', false); s(E + '/Dosing/Comp' + c + '/Level_Pct', 0); }
    if (SIM.Conveying) SIM.Conveying.reset(R, E.replace('Extruder', ''));
  }

  /* ------------------------------------------------------- heater zone --- */
  // returns true if zone is within tolerance of its setpoint
  function zone(P, heat, tau, shear, dt) {
    if (!v(P + '/Installed')) return true;
    var mode = v(P + '/Mode'), sp = v(P + '/Temp_SP'), pv = v(P + '/Temp_PV');
    var tc = v(P + '/TC_Fault');
    var out;
    if (!heat || mode === 0) out = 0;
    else if (mode === 1) out = v(P + '/ManualOut_SP');
    else out = clamp((sp - 25 - shear) / 3.4 + 4 * (sp - pv), 0, 100);
    if (tc) out = Math.min(out, 30);                       // PLC limits output on sensor fault
    var teq = 25 + out * 3.4 + shear;
    pv = lag(pv, teq, tau, dt) + rnd(0.08);
    s(P + '/Temp_PV', r1(pv), tc ? 'Bad_SensorFailure' : 'Good');
    s(P + '/Output_Pct', Math.round(out));
    return mode !== 0 && Math.abs(pv - sp) <= 12;
  }

  /* --------------------------------------------------------------- tick --- */
  function tick() {
    if (paused) return;
    var dt = TICK_MS / 1000 * speed;
    T.batch(function () {
      Object.keys(lines).forEach(function (root) {
        use(root);
        st.t += dt;
        step(dt);
      });
    });
  }

  function step(dt) {
    var heat = v('Status/Heating_Cmd');
    var state = v('Status/State');
    var ids = Schema.installedExtruders(R);
    var rho = v('Gauge/Density_kgm3', 920);

    /* ---- line commands ---- */
    if (v('Status/Start_Cmd')) {
      s('Status/Start_Cmd', false);
      if (state === 2 || state === 4 || state === 3) {
        state = 3;
        ids.forEach(function (id) { s('Extruder' + id + '/Drive/Run_Cmd', true); });
        s('HaulOff/Nip_Cmd', true);
      } else { s('Status/StartBlocked', true); st.lineBlockT = 6; }
    }
    if (st.lineBlockT > 0) { st.lineBlockT -= dt; if (st.lineBlockT <= 0) s('Status/StartBlocked', false); }
    if (v('Status/RampStop_Cmd')) {
      s('Status/RampStop_Cmd', false);
      if (state === 3 || state === 4) { state = 5; ids.forEach(function (id) { s('Extruder' + id + '/Drive/Run_Cmd', false); }); }
    }
    if (v('Status/Reset_Cmd')) {
      s('Status/Reset_Cmd', false);
      s('Bubble/Break', false); st.breakFlag = false;
      ids.forEach(function (id) { s('Extruder' + id + '/Drive/Fault', false); });
      if (state === 6) state = heat ? 1 : 0;
    }

    /* ---- extruders ---- */
    var totalOut = 0, totalSP = 0, anyRunning = false, allReached = true, allTempsOk = true;
    var meltSum = 0, meltN = 0, pSum = 0, power = 0, heaterKW = 0, reserves = { rpm: 1, press: 1 };
    ids.forEach(function (id) {
      var E = 'Extruder' + id, x = st.ext[id];
      if (!x) return;
      var maxRpm = x.maxRpm;
      var rpm = v(E + '/Drive/Speed_PV');
      var shear = 12 * rpm / maxRpm;
      var ok = true;
      for (var z = 1; z <= x.zones; z++) { if (!zone(E + '/Zone' + z, heat, 600, z > 2 ? shear : 0, dt)) ok = false; }
      heaterKW += x.zones * 0.1 * x.motor * 0.6 * avgOut(E, x.zones) / 100;
      s(E + '/Drive/Ready', ok);
      if (!ok) allTempsOk = false;

      // drive
      var run = v(E + '/Drive/Run_Cmd');
      if (run && !ok && rpm < 0.5) {               // cold start protection
        s(E + '/Drive/Run_Cmd', false); s(E + '/Drive/StartBlocked', true); x.blockT = 8; run = false;
      }
      if (x.blockT > 0) { x.blockT -= dt; if (x.blockT <= 0) s(E + '/Drive/StartBlocked', false); }
      if (state === 6 || v(E + '/Drive/Fault') || !heat) { run = false; if (v(E + '/Drive/Run_Cmd')) s(E + '/Drive/Run_Cmd', false); }

      x.drift = clamp(x.drift + rnd(0.0015) * dt, -0.04, 0.04);
      var k = x.k * (1 + x.drift);
      var tsp = v(E + '/Throughput_SP');
      totalSP += tsp;
      var mode = v(E + '/Drive/Mode');
      var tgt;
      if (mode === 1) {
        if (run && rpm > 1 && Math.abs(rpm - (tsp / x.kEst + x.corr)) < 2) x.corr = clamp(x.corr + 0.05 * (tsp - v(E + '/Throughput_PV')) / x.kEst * dt, -0.3 * maxRpm, 0.3 * maxRpm);
        tgt = clamp(tsp / x.kEst + x.corr, 0, maxRpm);
        s(E + '/Drive/Speed_SP', r1(tgt));
      } else { tgt = clamp(v(E + '/Drive/Speed_SP'), 0, maxRpm); x.corr = 0; }
      var target = run ? tgt : 0;
      var rate = state === 6 ? 40 : state === 5 ? Math.max(4, maxRpm / 30) : state === 3 ? 1.5 : 6;
      rpm = approach(rpm, target, rate, dt);
      var running = rpm > 0.5;
      if (running) anyRunning = true;
      if (run && Math.abs(rpm - target) > 2) allReached = false;

      // dosing / feed
      var starve = 0, flowTot = 0;
      for (var c = 1; c <= x.nComp; c++) {
        var C = E + '/Dosing/Comp' + c;
        var ratio = v(C + '/Ratio_SP'), lvl = x.lvl[c] != null ? x.lvl[c] : v(C + '/Level_Pct');
        var flowNom = rpm * k * ratio / 100;
        var avail = lvl > 0.5 ? 1 : 0;
        if (!avail) starve += ratio / 100;
        var flow = flowNom * avail * (1 + rnd(0.004));
        // hopper size so that 85 % -> 30 % takes 8 to 14 min at the throughput setpoint (ASSUMPTION, gives a busy demo);
        // the SIM consumption factor (default 1.6) shortens this to 5 to 9 min
        var cap = Math.max(0.3, v(E + '/Throughput_SP', 0) * ratio / 100 * x.capMin[c] / 60 / 0.55);
        x.use[c] = flow / 3600 / cap * 100 * consumption;   // % per s; the conveying adds it to its fill rate
        lvl -= x.use[c] * dt;                     // the vacuum conveying (sim-conveying.js) fills it again
        x.lvl[c] = clamp(lvl, 0, 100);
        s(C + '/Level_Pct', Math.round(x.lvl[c]));
        s(C + '/Flow_PV', r1(flow)); s(C + '/Ratio_PV', running ? r1(ratio + rnd(0.15)) : 0);
        flowTot += flow;
      }
      s(E + '/Dosing/Total_PV', r1(flowTot));

      var thr = running ? rpm * k * (1 - starve) * (1 + rnd(0.003)) : 0;
      totalOut += thr;

      // melt
      var lastZ = v(E + '/Zone' + x.zones + '/Temp_PV');
      var melt = running ? lastZ + 6 + 14 * rpm / maxRpm + rnd(0.3) : approach(v(E + '/Melt/Temp_PV'), lastZ, 0.5, dt);
      var visc = Math.exp(-0.012 * (melt - x.tref));
      if (running) x.fdp += dt * thr / 3600 * 0.03 * x.contam;
      if (x.fdp > 140) { x.fdp = 4; }                                  // screen change performed (simulated)
      var press = running ? 60 + 230 * Math.pow(rpm / maxRpm, 0.6) * visc + x.fdp + rnd(1.2)
                          : Math.max(0, v(E + '/Melt/Pressure_PV') - 25 * dt);
      var pmax = v(E + '/Melt/Pressure_Max', 450);
      if (press > pmax && !v(E + '/Drive/Fault')) { s(E + '/Drive/Fault', true); s(E + '/Drive/Run_Cmd', false); }
      var load = running ? clamp(22 + 68 * (rpm / maxRpm) * Math.sqrt(visc) + press * 0.02 + rnd(0.6), 0, 110) : 0;
      if (running) { meltSum += melt; meltN++; pSum += press; }
      power += x.motor * load / 100;
      reserves.rpm = Math.min(reserves.rpm, run ? 1 - rpm / maxRpm : 1);
      reserves.press = Math.min(reserves.press, running ? 1 - press / pmax : 1);

      s(E + '/Drive/Speed_PV', r1(rpm)); s(E + '/Drive/Running', running);
      s(E + '/Drive/Load_Pct', Math.round(load)); s(E + '/Drive/Power_kW', r1(x.motor * load / 100));
      s(E + '/Throughput_PV', r1(thr));
      s(E + '/Melt/Temp_PV', r1(melt)); s(E + '/Melt/Pressure_PV', Math.round(press)); s(E + '/Melt/FilterDP_PV', Math.round(x.fdp));
      s(E + '/FeedTemp_PV', r1(28 + 10 * rpm / maxRpm + rnd(0.2)));
    });

    /* ---- line output setpoint: scale individual throughputs ---- */
    var osp = v('Status/Output_SP');
    var thrChanged = st.lastTotalSP != null && Math.abs(totalSP - st.lastTotalSP) > 0.05;   // e.g. recipe load wrote throughputs
    if (thrChanged) st.lastOutSP = osp;
    if (Math.abs(osp - st.lastOutSP) > 0.5 && totalSP > 0) {
      var f = osp / totalSP;
      ids.forEach(function (id) { s('Extruder' + id + '/Throughput_SP', r1(v('Extruder' + id + '/Throughput_SP') * f)); });
      st.lastOutSP = osp;
    } else if (Math.abs(totalSP - osp) > 0.5) {
      s('Status/Output_SP', Math.round(totalSP)); st.lastOutSP = Math.round(totalSP);
    }
    st.lastTotalSP = ids.reduce(function (a, id) { return a + v('Extruder' + id + '/Throughput_SP', 0); }, 0);

    /* ---- die ---- */
    var dz = v('Config/DieZoneCount'), dsum = 0, dieOk = true;
    for (var d = 1; d <= dz; d++) {
      if (!zone('Die/Zone' + d, heat, 900, 0, dt)) dieOk = false;
      dsum += v('Die/Zone' + d + '/Temp_PV');
      heaterKW += 3 * v('Die/Zone' + d + '/Output_Pct') / 100;
    }
    if (!dieOk) allTempsOk = false;
    s('Die/Temp_PV', r1(dsum / Math.max(1, dz)));
    s('Die/Pressure_PV', meltN ? Math.round(0.55 * pSum / meltN + rnd(1)) : Math.max(0, Math.round(v('Die/Pressure_PV') - 25 * dt)));

    /* ---- line state machine ---- */
    if (state !== 6) {
      if (!heat) state = anyRunning ? 5 : 0;
      else if (state === 0) state = 1;
      else if (state === 1 && allTempsOk) state = 2;
      else if (state === 2 && !allTempsOk) state = 1;
      else if (state === 3 && allReached && totalOut > 0.3 * osp) state = 4;
      else if (state === 4 && !anyRunning) state = allTempsOk ? 2 : 1;
      else if (state === 5 && !anyRunning) state = allTempsOk ? 2 : 1;
    }

    /* ---- cooling, bubble ---- */
    var D_die = v('Config/DieDiameter_mm', 400);
    var nip = v('HaulOff/Nip_Cmd');
    s('HaulOff/NipClosed', nip);
    var bubbleUp = totalOut > 5 && nip && !st.breakFlag;
    var meltAvg = meltN ? meltSum / meltN : 0;

    var blowerSP = v('Cooling/Blower_SP');
    if (st.bsp == null || Math.abs(st.bsp - blowerSP) > 0.6) st.bsp = blowerSP;   // operator changed it
    if (v('Cooling/FLH_Mode') === 1 && bubbleUp && state === 4 && st.flh > 150) {
      st.bsp = clamp(st.bsp + 0.004 * (st.flh - v('Cooling/FLH_SP')) * dt, 20, 100);
      blowerSP = st.bsp;
      s('Cooling/Blower_SP', st.bsp);
    }
    var blower = approach(v('Cooling/Blower_PV'), heat && (state >= 3 || anyRunning) ? blowerSP : 0, 5, dt);
    var airT = lag(v('Cooling/AirTemp_PV'), heat ? v('Cooling/AirTemp_SP') + st.airOffset : 22, 60, dt) + rnd(0.05);
    var hasIBC = v('Config/Has_IBC');
    var ibcIn = approach(v('Cooling/IBC_In_PV'), hasIBC && bubbleUp ? v('Cooling/IBC_In_SP') : 0, 5, dt);
    var lip = approach(v('Cooling/LipGap_PV', 2), v('Cooling/LipGap_SP', 2), 0.05, dt);
    s('Cooling/LipGap_PV', Math.round(lip * 100) / 100);
    var coolEff = (0.35 + 0.65 * blower / 100) * (1 + 0.025 * (15 - airT)) * (1 + 0.3 * ibcIn / 100) * (1 - 0.06 * Math.abs(lip - 2));
    var capacity = D_die * 2.4 * Math.max(0.05, coolEff);
    var ratio = totalOut / capacity;
    var flhT = bubbleUp ? 200 + 750 * ratio + (meltAvg - 210) * 4 : 0;
    var stabNoise = (100 - st.stab) / 30;
    st.flh = Math.max(0, lag(st.flh, flhT, 20, dt));
    s('Cooling/Blower_PV', Math.round(blower)); s('Cooling/AirTemp_PV', r1(airT));
    s('Cooling/IBC_In_PV', Math.round(ibcIn));
    s('Cooling/FLH_PV', Math.round(st.flh + (bubbleUp ? rnd(4 * (1 + stabNoise)) : 0)));

    // stability
    st.gust = lag(st.gust, 0, 40, dt);
    var pen = 0;
    if (ratio > 1.05) pen += (ratio - 1.05) * 220;
    if (meltAvg && meltAvg > 245) pen += (meltAvg - 245) * 2;
    if (meltAvg && meltAvg < 185) pen += (185 - meltAvg) * 3;
    if (blower > 97) pen += 10;
    pen += st.gust;
    var stabT = bubbleUp ? clamp(97 - pen, 0, 100) : 0;
    st.stab = clamp(lag(st.stab, stabT, 8, dt) + (bubbleUp ? rnd(0.5) : 0), 0, 100);
    s('Bubble/Stability_Pct', Math.round(st.stab));
    if (bubbleUp && state === 4 && st.stab < 12) { st.breakT += dt; } else st.breakT = 0;
    if (st.breakT > 6 && !st.breakFlag) {             // bubble break -> line fault
      st.breakFlag = true; s('Bubble/Break', true); state = 6;
      ids.forEach(function (id) { s('Extruder' + id + '/Drive/Run_Cmd', false); });
    }

    // width / layflat
    var lfSP = v('Bubble/Layflat_SP');
    var lfTarget;
    if (!bubbleUp) lfTarget = 0;
    else if (v('Bubble/WidthCtrl_Mode') === 1 && hasIBC) {
      lfTarget = lfSP;
      s('Cooling/IBC_In_SP', Math.round(clamp(55 + (lfSP - st.layflat) * 0.15, 20, 95)));
    } else {
      st.lfManual = clamp(st.lfManual + rnd(0.6) * dt, lfSP * 0.9, lfSP * 1.1);
      lfTarget = st.lfManual * (0.85 + 0.003 * (v('Cooling/IBC_In_SP') - v('Cooling/IBC_Out_SP') + 50));
    }
    var ibcOut = !bubbleUp || !hasIBC ? 0 : v('Bubble/WidthCtrl_Mode') === 1 ? clamp(ibcIn - 5 - (lfSP - st.layflat) * 0.08, 0, 100) : v('Cooling/IBC_Out_SP');
    s('Cooling/IBC_Out_PV', Math.round(approach(v('Cooling/IBC_Out_PV'), ibcOut, 5, dt)));
    st.layflat = Math.max(0, lag(st.layflat, lfTarget, bubbleUp ? 25 : 6, dt));
    var lf = st.layflat + (bubbleUp ? rnd(1.2 + (100 - st.stab) * 0.25) : 0);
    s('Bubble/Layflat_PV', Math.round(Math.max(0, lf)));
    s('Bubble/BUR_PV', bubbleUp ? Math.round(2 * st.layflat / (Math.PI * D_die) * 100) / 100 : 0);
    var hasGauge = v('Config/Has_Gauge');

    /* ---- haul-off, thickness ---- */
    var tSP = v('Gauge/Thickness_SP');
    var maxSpd = v('Config/MaxLineSpeed_mpm', 300);
    var spdTarget;
    var auto = v('HaulOff/Mode') === 1;
    if (!nip || state === 6 || (state <= 2 && !anyRunning)) spdTarget = 0;   // haul-off stopped
    else if (auto && bubbleUp) {
      spdTarget = clamp(totalOut / (rho * 2 * Math.max(0.2, st.layflat / 1000) * tSP * 1e-6) / 60, 0, maxSpd);
      s('HaulOff/Speed_SP', r1(spdTarget));
    } else if (auto) spdTarget = 8;                                           // threading speed until the bubble is up
    else spdTarget = v('HaulOff/Speed_SP');
    var spd = approach(v('HaulOff/Speed_PV'), spdTarget, 10, dt);
    s('HaulOff/Speed_PV', r1(spd));
    s('HaulOff/NipPressure_PV', r1(lag(v('HaulOff/NipPressure_PV'), nip ? v('HaulOff/NipPressure_SP') : 0, 1.5, dt)));
    if (v('Config/Has_Oscillation') && v('HaulOff/Oscillation_On') && spd > 0.5) {
      st.oscPh += 2 * Math.PI * dt / (60 * Math.max(1, v('HaulOff/Osc_Cycle_SP', 6)));
    }
    s('HaulOff/Osc_Angle_PV', Math.round(180 * Math.sin(st.oscPh)));          // reversing ±180° [ASSUMPTION]
    if (v('HaulOff/Guide_Mode') === 1) s('HaulOff/GuideWidth_SP', Math.round(v('Bubble/Layflat_SP') + 30));
    s('HaulOff/GuideWidth_PV', Math.round(approach(v('HaulOff/GuideWidth_PV'), v('HaulOff/GuideWidth_SP'), 20, dt)));
    var gus = v('Config/Has_Gusset') && v('HaulOff/Gusset_On') ? v('HaulOff/GussetDepth_SP') : 0;
    s('HaulOff/GussetDepth_PV', Math.round(approach(v('HaulOff/GussetDepth_PV'), gus, 15, dt)));
    var thick = bubbleUp && spd > 1 && st.layflat > 50 ? totalOut / (rho * 2 * st.layflat / 1000 * spd * 60) * 1e6 : 0;
    thick = thick ? thick * (1 + rnd(0.002 + (100 - st.stab) * 0.0004)) : 0;
    s('Gauge/Thickness_PV', r1(thick));

    /* ---- profile (updated every second) ---- */
    var ctrl = v('Gauge/ProfileCtrl_Mode') === 1 && bubbleUp && hasGauge;
    st.residual = ctrl ? lag(st.residual, 0.22, 90, dt) : lag(st.residual, 1, 300, dt);
    st.profT += dt;
    if (st.profT >= 1) {
      st.profT = 0;
      var n = v('Config/ProfileSectors', 72), amp = [3.2, 2.1, 1.4, 0.8], prof = [], sum = 0, sq = 0, mn = 1e9, mx = -1e9;
      for (var q = 0; q < 4; q++) st.phases[q] += rnd(0.004);
      for (var i = 0; i < n; i++) {
        var th = 2 * Math.PI * i / n, dev = 0;
        for (var h = 0; h < 4; h++) dev += amp[h] * Math.sin((h + 1) * th + st.phases[h]);
        dev = st.residual * dev + rnd(0.6 + (100 - st.stab) / 25);
        var um = thick * (1 + dev / 100);
        prof.push(Math.round(um * 10) / 10);
        sum += dev; sq += dev * dev; mn = Math.min(mn, um); mx = Math.max(mx, um);
      }
      var mean = sum / n, sd = Math.sqrt(Math.max(0, sq / n - mean * mean));
      s('Gauge/Profile_um', thick ? prof : new Array(n).fill(0));
      s('Gauge/TwoSigma_Pct', thick ? r1(2 * sd) : 0);
      s('Gauge/Min_um', thick ? r1(mn) : 0); s('Gauge/Max_um', thick ? r1(mx) : 0);
      // air ring segment actuators: counteract the die pattern while profile control is active
      var nseg = v('Config/AirRingSegments', 36), segs = [], act = Math.max(0, (1 - st.residual) / 0.78);
      for (var j = 0; j < nseg; j++) {
        var thj = 2 * Math.PI * (j + 0.5) / nseg, pj = 0;
        for (var h2 = 0; h2 < 4; h2++) pj += amp[h2] * Math.sin((h2 + 1) * thj + st.phases[h2]);
        segs.push(Math.round(clamp(50 - 6 * act * pj + (ctrl ? rnd(0.8) : 0), 0, 100) * 10) / 10);
      }
      s('Cooling/Segment_Out_Pct', segs);
    }

    /* ---- treater ---- */
    var hasTr = v('Config/Has_Treater');
    var trOn = hasTr && v('Treater/On_Cmd') && spd > 5 && v('Treater/Exhaust_OK');
    var trP = lag(v('Treater/Power_PV'), trOn ? v('Treater/Power_SP') : 0, 2, dt);
    s('Treater/Power_PV', r1(trP));
    var sides = v('Treater/Sides') === 3 ? 2 : 1, wFilm = Math.max(0.2, v('Bubble/Layflat_PV') / 1000);
    s('Treater/Density_PV', spd > 1 && trP > 0.05 ? Math.round(trP * 1000 / (spd * wFilm * sides)) : 0);

    /* ---- winder and roll change sequence (generic two-station winder, ASSUMPTION) ---- */
    var wsp = spd * 1.01;
    s('Winder/Speed_PV', r1(wsp));
    var act = v('Winder/ActiveStation') === 2 ? 2 : 1, oth = 3 - act, A = 'Winder/Station' + act, O = 'Winder/Station' + oth;
    var tw = Math.max(thick, 1) * 2 * 1e-6;  // two plies of the collapsed tube, m
    var coreOD = v('Winder/CoreOD_mm', 172);
    var diaOf = function (m) { return Math.round(Math.sqrt(coreOD * coreOD + 4 * m * tw / Math.PI * 1e6)); };
    if (st.wlen == null || Math.abs(st.wlen - v('Winder/RollLength_PV')) > 1) st.wlen = v('Winder/RollLength_PV');   // keeps fractions between ticks
    var len = st.wlen + wsp * dt / 60;
    var lenSP = v('Winder/RollLength_SP');
    var SEQ_T = [0, 8, 4, 1, 5, 10, 8];
    var q = st.seq;
    if (v('Winder/CounterReset_Cmd')) { s('Winder/RollCounter', 0); s('Winder/CounterReset_Cmd', false); }
    var lead = wsp * (SEQ_T[1] + SEQ_T[2]) / 60;
    var want = v('Winder/RollChange_Cmd') || (v('Winder/Seq_Auto') && wsp > 1 && len >= lenSP - lead);
    if (q.step === 0 && want && v(O + '/State') === 1 && wsp > 1) { q.step = 1; q.t = 0; }
    s('Winder/RollChange_Cmd', false);
    if (q.step > 0) {
      q.t += dt;
      var noCore = q.step === 6 && v('Winder/CoreMagazine') <= 0;   // waits until the magazine is refilled
      if (q.t >= SEQ_T[q.step] && !noCore) {
        q.t = 0;
        if (q.step === 3) {                     // cut: the full roll stays on the old station
          var kg = len * wFilm * 2 * Math.max(thick, 1) * 1e-6 * rho;
          s('Winder/LastRoll_m', Math.round(len)); s('Winder/LastRoll_Dia_mm', diaOf(len)); s('Winder/LastRoll_kg', Math.round(kg));
          s(A + '/State', 4); s(A + '/RollLength_PV', Math.round(len)); s(A + '/RollDia_PV', diaOf(len));
          s('Order/Rolls', v('Order/Rolls') + 1); s('Winder/RollCounter', v('Winder/RollCounter') + 1);
          s('Winder/RollChange_Count', v('Winder/RollChange_Count', 0) + 1);   // gateway roll-change script writes the roll log
          q.old = act; act = oth; oth = q.old; A = 'Winder/Station' + act; O = 'Winder/Station' + oth;
          s('Winder/ActiveStation', act); len = 0;
        }
        if (q.step === 6) {                     // new core loaded on the free station
          s('Winder/CoreMagazine', v('Winder/CoreMagazine') - 1);
          s(O + '/State', 1); s(O + '/RollDia_PV', coreOD); s(O + '/RollLength_PV', 0);
          q.step = 0;
        } else q.step++;
      }
    }
    // station states during the sequence
    if (q.step === 1 || q.step === 2) s(O + '/State', 2);
    if (q.step === 5) s(O + '/State', 5);
    if (q.step === 6) { s(O + '/State', 0); s(O + '/RollDia_PV', 0); s(O + '/RollLength_PV', 0); }
    s('Winder/Seq_Step', q.step);
    s(A + '/State', wsp > 1 ? 3 : 1);
    st.wlen = len;
    s('Winder/RollLength_PV', Math.round(len));
    s(A + '/RollLength_PV', Math.round(len));
    var dia = diaOf(len);
    s('Winder/RollDia_PV', dia); s(A + '/RollDia_PV', dia);
    s('Winder/RollWeight_PV', Math.round(len * wFilm * 2 * Math.max(thick, 1) * 1e-6 * rho));
    s('Winder/TimeToChange_s', wsp > 1 ? Math.max(0, Math.round((lenSP - len) / wsp * 60)) : 0);
    var maxD = v('Config/WinderMaxDia_mm', 1500);
    var teff = v('Winder/Tension_SP') * (1 - v('Winder/Taper_Pct') / 100 * clamp((dia - coreOD) / Math.max(1, maxD - coreOD), 0, 1));
    s('Winder/TensionEff_SP', Math.round(teff));
    st.tensDist = lag(st.tensDist, 0, 20, dt);
    s('Winder/Tension_PV', Math.round(wsp > 1 ? lag(v('Winder/Tension_PV'), teff + st.tensDist, 3, dt) + rnd(1 + (100 - st.stab) / 20) : 0));
    var mode = v('Winder/WindMode');
    s('Winder/Contact_PV', Math.round(mode === 0 && wsp > 1 ? lag(v('Winder/Contact_PV'), v('Winder/Contact_Pct'), 2, dt) + rnd(0.6) : 0));
    s('Winder/Gap_PV', Math.round((mode === 1 ? lag(v('Winder/Gap_PV'), v('Winder/Gap_SP'), 2, dt) : 0) * 10) / 10);

    /* ---- order, totals, energy ---- */
    if (spd > 0.5) {
      s('Order/Produced_m', v('Order/Produced_m') + wsp * dt / 60);
      s('Order/Produced_kg', v('Order/Produced_kg') + totalOut * dt / 3600);
    }
    s('Status/Output_PV', r1(totalOut));
    var blowerKW = 0.04 * D_die * Math.pow(blower / 100, 3) + 15 * Math.pow(ibcIn / 100, 3);
    var lineKW = power + heaterKW + blowerKW + (spd > 0.5 ? 18 : 2) + v('Treater/Power_PV');
    s('Status/Power_kW', Math.round(lineKW));
    s('Status/SpecEnergy', totalOut > 10 ? Math.round(lineKW / totalOut * 1000) / 1000 : 0);
    s('Status/State', state);

    // reserves for the HMI (published by the PLC, like EASY2 Run reserves)
    s('Status/Reserve_Extruder_Pct', Math.round(100 * reserves.rpm));
    s('Status/Reserve_Pressure_Pct', Math.round(100 * reserves.press));
    s('Status/Reserve_Cooling_Pct', Math.round(100 - blower));
    s('Status/Reserve_HaulOff_Pct', Math.round(100 * (1 - spd / maxSpd)));
    s('Status/CoolingLoad_Pct', bubbleUp ? Math.round(100 * ratio) : 0);

    /* ---- vacuum conveying (separate PLC stand-in, sim-conveying.js) ---- */
    if (SIM.Conveying) SIM.Conveying.step(R, st, ids, dt);

    /* ---- random process events (only in production) ---- */
    if (state === 4) {
      st.nextEvent -= dt;
      if (st.nextEvent <= 0) { injectRandom(ids); st.nextEvent = 200 + Math.random() * 300; }
    }
    st.events = st.events.filter(function (ev) {
      ev.left -= dt;
      if (ev.left <= 0) { ev.end(); return false; }
      return true;
    });
  }

  function avgOut(E, n) {
    var sum = 0;
    for (var z = 1; z <= n; z++) sum += v(E + '/Zone' + z + '/Output_Pct', 0);
    return sum / Math.max(1, n);
  }

  /* ------------------------------------------------------------ events --- */
  var EVENTS = {
    screen: function (ids) {
      var id = pick(ids), x = st.ext[id];
      x.contam = 60; x.fdp = Math.max(x.fdp, 60);
      st.events.push({ left: 400, end: function () { x.contam = 1; } });
      return 'Screen pack contamination Extruder ' + id;
    },
    gust: function () { st.gust = 55; return 'Bubble disturbance'; },
    tc: function (ids) {
      var id = pick(ids), z = 1 + Math.floor(Math.random() * st.ext[id].zones);
      var P = 'Extruder' + id + '/Zone' + z;
      s(P + '/TC_Fault', true);
      st.events.push({ left: 90, end: function () { s(P + '/TC_Fault', false); } });
      return 'Thermocouple fault ' + P;
    },
    tension: function () { st.tensDist = 80; return 'Web tension disturbance'; },
    exhaust: function () {
      if (!v('Config/Has_Treater')) return 'No treater on this line';
      s('Treater/Exhaust_OK', false);
      st.events.push({ left: 120, end: function () { s('Treater/Exhaust_OK', true); } });
      return 'Treater ozone exhaust fault';
    },
    chiller: function () {
      st.airOffset = 8;
      st.events.push({ left: 240, end: function () { st.airOffset = 0; } });
      return 'Cooling air chiller deviation';
    },
    convey: function (ids) {      // random conveying failure (no resin at the source for a while)
      return SIM.Conveying ? SIM.Conveying.inject(R, st, pick(ids), 'noresin', 0, 100) : '';
    },
    trip: function (ids) {
      var id = pick(ids);
      s('Extruder' + id + '/Drive/Fault', true); s('Extruder' + id + '/Drive/Run_Cmd', false);
      return 'Drive trip Extruder ' + id;
    }
  };
  function pick(a) { return a[Math.floor(Math.random() * a.length)]; }
  function injectRandom(ids) {
    var keys = ['convey', 'screen', 'gust', 'tc', 'tension', 'chiller'];
    return EVENTS[pick(keys)](ids);
  }

  /* --------------------------------------------------------------- API --- */
  SIM.Engine = {
    /** Create one simulated line (one PLC) at `root` with a machine profile. */
    addLine: function (root, profile, warm) { loadProfile(root, profile, warm !== false); },
    start: function () { if (!timer) timer = setInterval(tick, TICK_MS); },
    /** Reconfigure a line as a different machine (commissioning in the simulator). */
    loadProfile: function (root, profile, warm) { loadProfile(root, profile, warm !== false); },
    profileId: function (root) { return lines[root] ? lines[root].profileId : null; },
    lines: function () { return Object.keys(lines); },
    setSpeed: function (x) { speed = x; },
    /** Hopper consumption speed factor for all lines (1 to 5, default 1.6). */
    setConsumption: function (x) { consumption = Math.max(1, Math.min(5, Number(x) || 1.6)); },
    consumption: function () { return consumption; },
    speed: function () { return speed; },
    pause: function (p) { paused = !!p; },
    paused: function () { return paused; },
    inject: function (root, type) {
      if (!lines[root]) return '';
      use(root);
      var ids = Schema.installedExtruders(R);
      if (!ids.length) return '';
      var msg;
      T.batch(function () { msg = EVENTS[type] ? EVENTS[type](ids) : injectRandom(ids); });
      return msg;
    },
    eventTypes: function () { return Object.keys(EVENTS); },
    /** Vacuum conveying failure injection: type noresin | flap | pump | clog | dust | clear. comp 1..7 (0 = random), dur s (none = until cleared). */
    injectConveying: function (root, eid, type, comp, dur) {
      if (!lines[root] || !SIM.Conveying) return '';
      use(root);
      var msg; T.batch(function () { msg = SIM.Conveying.inject(R, st, eid, type, comp || 0, dur); });
      return msg;
    },
    /** Advance n ticks immediately (testing). */
    advance: function (n) { for (var i = 0; i < (n || 1); i++) tick(); }
  };
})(window);
