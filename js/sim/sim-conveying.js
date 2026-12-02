/* =============================================================================
 * sim-conveying.js  -  Vacuum conveying sequence (stands in for the PLC)
 *
 * One conveying station per extruder: vacuum pump, filter with dust collector,
 * 3-way valve, header with a header flap and a hopper flap per component.
 * In the real plant this sequence runs in the PLC; the HMI only shows the tags
 * and writes commands, modes and parameters. Nothing here is ported to Ignition.
 *
 * Sensors signal events (they do not report "covered"):
 *   S2_Empty  on only while the hopper is empty (material below sensor 2) and no fill runs
 *   S1_Full   on only while the hopper is full (material at sensor 1)
 *   Between the two levels, and during a fill, both are off.
 * Sequence per component (parameters in BFL/LineNN/ExtruderX/Conveying/...):
 *   request   the first S2 signal latches Request (mode Auto) -> queued. The latch survives
 *             S2 going off when the fill starts and survives failed cycles; it is cleared
 *             when S1 signals full or the component is switched Off
 *   step 1    open hopper flap and header flap, wait for both end positions,
 *             then FlapToPump_s. No end position within 3 x FlapTravel_s -> flap fault
 *   step 2    pump on (or already running), vacuum builds
 *   step 3    conveying until S1 signals full, or FillTimeout_s
 *   step 4    full
 *   step 5    header flap closes, pump stops unless another request waits, vent VentClose_s
 *   step 6    hopper flap closes; Pause_s before the next cycle
 *   time-out  retry; after RetryCycles failed cycles: alarm, skip (request stays latched),
 *             retry after RetryAfter_min or at once after Reset
 *   order     primary (Comp1) first, then secondaries oldest request first (SecOrder)
 *   cleaning  after CleanEvery cycles or at filter dP >= CleanDP_SP (at least one
 *             cycle since the last cleaning) or by command: pump off, 3-way valve to
 *             cleaning, CleanPulses x CleanPulse_s reverse air, valve back to suction
 * All coefficients of the process model (vacuum, dust, fill rate) are ASSUMPTIONS.
 * Fill rate: the conveyed rate is the rate that lifts the hopper from sensor 2 to sensor 1
 * in fillDur (34 to 44 s incl. vacuum build-up) plus the hopper's own consumption, so the
 * fill time stays the same at any SIM consumption speed.
 * ========================================================================== */
(function (g) {
  'use strict';
  var T = g.HMI.Tags, SIM = g.SIM = g.SIM || {};
  var R = null;
  function v(p, d) { return T.value(R + '/' + p, d); }
  function s(p, x) { T.set(R + '/' + p, x); }
  function rnd(a) { return (Math.random() * 2 - 1) * a; }
  function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }
  function lag(x, target, tau, dt) { return x + (target - x) * (1 - Math.exp(-dt / tau)); }
  function hhmm(d) { d = d || new Date(); return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2); }

  var MAXC = 7, S1_LVL = 85, S2_LVL = 30;       // sensor heights in % of the hopper (simulation)
  var NAMES = ['', 'P', 'SC1', 'SC2', 'SC3', 'SC4', 'SC5', 'SC6'];
  /** Default parameters. [A] = assumption from the brief, listed in QUESTIONS-FOR-BOSS.md. */
  var DEF = {
    FillTimeout_s: 60, RetryCycles: 3, FlapToPump_s: 2, VentClose_s: 3, Pause_s: 5, FlapTravel_s: 1.5,
    RetryAfter_min: 5, PrimaryInterrupt: false, SecOrder: 0,
    CleanEvery: 10, CleanDP_SP: 55, CleanPulses: 3, CleanPulse_s: 2, FilterAlarm_dP: 80, DustAlarm_Pct: 90,
    VacLow_SP: 150, Clean_Auto: true
  };
  SIM.CONVEYING_DEFAULTS = DEF;

  function base(eid) { return 'Extruder' + eid + '/Conveying/'; }
  /** Conveying time from sensor 2 to sensor 1 (net of consumption), s. Vacuum build-up adds 1 to 3 s. ASSUMPTION. */
  function fillDur() { return 29 + Math.random() * 9; }

  /* ------------------------------------------------------------- init --- */
  function init(root, eid, e, st) {
    R = root;
    var P = base(eid), n = e.comps.length;
    st.conv = st.conv || {};
    var c = st.conv[eid] = { t: 0, step: 0, act: 0, tStep: 0, sub: 0, pause: 0, outcome: '', keepPump: false,
      load: 4 + Math.random() * 22, trip: false, clean: null, cleanReq: false, vac: 0, dp: 0, valve: 0, valveT: 0,
      cycles: Math.floor(Math.random() * 8), comps: [] };
    c.dp = 8 + c.load;
    s(P + 'Installed', true);
    Object.keys(DEF).forEach(function (k) { s(P + k, DEF[k]); });
    s(P + 'State', 0); s(P + 'ActiveComp', 0); s(P + 'Step', 0); s(P + 'QueueText', ''); s(P + 'QueueLen', 0);
    s(P + 'Vacuum_mbar', 0); s(P + 'Pump_Run', false); s(P + 'Pump_Current_A', 0); s(P + 'PumpFault', false);
    s(P + 'Valve3_Pos', 0); s(P + 'Filter_dP', Math.round(c.dp)); s(P + 'Cycles', c.cycles);
    s(P + 'Cleaning', false); s(P + 'CleanPulse', 0);
    s(P + 'LastClean', hhmm(new Date(Date.now() - (5 + Math.random() * 25) * 60000)) + ' · 3 pulses');
    s(P + 'DustLevel_Pct', Math.round(15 + Math.random() * 45));
    ['Clean_Cmd', 'DustEmptied_Cmd', 'Reset_Cmd', 'Man_Mode', 'Pump_Man_Cmd', 'Valve3_Man_Cmd'].forEach(function (k) { s(P + k, false); });
    for (var ci = 1; ci <= MAXC; ci++) {
      var C = P + 'Comp' + ci, inst = ci <= n;
      s(C + '/Installed', inst); s(C + '/Mode', inst && e.comps[ci - 1].convOff ? 0 : 1);
      s(C + '/S1_Full', false); s(C + '/S2_Empty', false); s(C + '/Request', false); s(C + '/State', 0); s(C + '/QueuePos', 0); s(C + '/RequestTs', 0);
      s(C + '/Cycle', 0); s(C + '/FillTime_s', 0); s(C + '/LastFill_s', inst ? Math.round(31 + Math.random() * 13) : 0);
      s(C + '/RetryIn_s', 0); s(C + '/HopperFlap_Pos', 0); s(C + '/HeaderFlap_Pos', 0); s(C + '/Flap_Man_Cmd', false);
      s(C + '/Failed', false); s(C + '/FlapFault', false);
      c.comps[ci] = { req: false, ts: 0, cycle: 0, fillT: 0, retryT: 0, failed: false, flapFault: false,
        stuck: false, noResin: 0, hp: 0, hf: 0, fillDur: fillDur(), state: 0, s1: false, s2: false };
    }
  }

  function reset(root, eid) {
    R = root;
    var P = base(eid);
    s(P + 'Installed', false); s(P + 'State', 0); s(P + 'Step', 0); s(P + 'ActiveComp', 0); s(P + 'Pump_Run', false);
    s(P + 'Vacuum_mbar', 0); s(P + 'Pump_Current_A', 0); s(P + 'PumpFault', false); s(P + 'Cleaning', false);
    s(P + 'QueueText', ''); s(P + 'QueueLen', 0);
    for (var ci = 1; ci <= MAXC; ci++) {
      var C = P + 'Comp' + ci;
      s(C + '/Installed', false); s(C + '/Failed', false); s(C + '/FlapFault', false); s(C + '/State', 0);
    }
  }

  /* ------------------------------------------------------------- step --- */
  function step(root, st, ids, dt) {
    R = root;
    if (!st.conv) return;
    ids.forEach(function (eid) { if (st.conv[eid] && st.ext[eid]) station(eid, st.conv[eid], st.ext[eid], dt); });
  }

  function station(eid, c, x, dt) {
    var P = base(eid), n = x.nComp;
    var prm = function (k) { var val = v(P + k); return val == null ? DEF[k] : val; };
    c.t += dt;

    /* ---- commands from the HMI ---- */
    if (v(P + 'Reset_Cmd')) {
      s(P + 'Reset_Cmd', false);
      c.trip = false; s(P + 'PumpFault', false);
      for (var r = 1; r <= n; r++) {
        var cr = c.comps[r];
        cr.failed = false; cr.flapFault = false; cr.retryT = 0; if (cr.state === 4) cr.state = cr.req ? 1 : 0;   // a latched request is retried at once
        if (!cr.req) cr.cycle = 0;
        s(P + 'Comp' + r + '/Failed', false); s(P + 'Comp' + r + '/FlapFault', false);
      }
    }
    if (v(P + 'DustEmptied_Cmd')) { s(P + 'DustEmptied_Cmd', false); s(P + 'DustLevel_Pct', 1); }
    if (v(P + 'Clean_Cmd')) { s(P + 'Clean_Cmd', false); c.cleanReq = true; }

    /* ---- sensor signals and latched requests ----
     * Simulated sensors: S1 on while the level is at sensor 1; S2 on while the level is below
     * sensor 2 and the component is not in a fill cycle (both off while filling, as specified). */
    var full = function (ci) { return c.comps[ci].s1; };
    for (var ci = 1; ci <= n; ci++) {
      var k = c.comps[ci], C = P + 'Comp' + ci;
      k.s1 = x.lvl[ci] >= S1_LVL;
      k.s2 = x.lvl[ci] < S2_LVL && c.act !== ci;
      var auto = v(C + '/Mode') === 1;
      if (k.retryT > 0) { k.retryT = Math.max(0, k.retryT - dt); }
      if (!auto) { k.req = false; if (c.act !== ci) k.state = 5; continue; }
      if (k.state === 5) k.state = 0;
      if (!k.req && k.s2) { k.req = true; k.ts = c.t; k.cycle = 1; }          // latch on the first S2 signal
      var parked = k.flapFault || (k.failed && k.retryT > 0);            // skipped until reset / retry time; request stays latched
      if (k.fullT > 0) k.fullT -= dt;                                     // 'Full' is shown 120 s after a good fill or while S1 is on
      if (c.act !== ci) k.state = parked ? 4 : k.req ? 1 : k.s1 || k.fullT > 0 ? 3 : 0;
    }

    var man = !!v(P + 'Man_Mode');
    var pump = false, valveTarget = 0;

    /* ---- pump trip ---- */
    if (c.trip) {
      s(P + 'PumpFault', true);
      if (c.step) abort(c);
      c.clean = null;
    }

    if (man) {
      if (c.step) abort(c);
      c.clean = null;
      pump = !!v(P + 'Pump_Man_Cmd') && !c.trip;
      valveTarget = v(P + 'Valve3_Man_Cmd') ? 2 : 0;
      for (var m = 1; m <= n; m++) { var o = !!v(P + 'Comp' + m + '/Flap_Man_Cmd'); c.comps[m].tgtH = o ? 100 : 0; c.comps[m].tgtF = o ? 100 : 0; }
    } else {
      for (var z = 1; z <= n; z++) { if (z !== c.act) { c.comps[z].tgtH = 0; c.comps[z].tgtF = 0; } }
      if (!c.trip) sequence();
    }

    function waiting(except) {
      var list = [];
      for (var q = 1; q <= n; q++) { var kq = c.comps[q]; if (q !== except && kq.req && !kq.flapFault && kq.retryT <= 0 && v(P + 'Comp' + q + '/Mode') === 1) list.push(q); }
      var byIdx = prm('SecOrder') === 1;
      list.sort(function (a, b) {
        if (a === 1) return -1; if (b === 1) return 1;            // primary first
        return byIdx ? a - b : (c.comps[a].ts - c.comps[b].ts) || (a - b);
      });
      return list;
    }

    function sequence() {
      if (c.clean) { cleaning(); return; }
      var A = c.act ? c.comps[c.act] : null;
      var travel = Math.max(0.2, prm('FlapTravel_s'));
      switch (c.step) {
        case 0:
          pump = c.keepPump && waiting(0).length > 0;
          if (c.pause > 0) { c.pause -= dt; break; }
          c.keepPump = pump;
          var dpTrig = c.dp >= prm('CleanDP_SP') && c.cycles >= 1;
          if (c.cleanReq || (prm('Clean_Auto') && (c.cycles >= prm('CleanEvery') || dpTrig))) {
            c.cleanReq = false; c.clean = { ph: 'valve', t: 0, pulse: 0, removed: 0 }; pump = false; c.keepPump = false; cleaning(); break;
          }
          var next = waiting(0)[0];
          if (next) {
            c.act = next; c.step = 1; c.tStep = 0; c.sub = 0; c.outcome = '';
            var kn = c.comps[next]; kn.fillT = 0; kn.state = 2; kn.fillDur = fillDur(); kn.s2 = false;
            if (!kn.cycle) kn.cycle = 1;
          }
          break;
        case 1:   // flaps open (coordinated), then delay to pump start
          pump = c.keepPump;
          A.tgtH = 100; A.tgtF = 100; c.tStep += dt;
          if (A.hp >= 100 && A.hf >= 100) {
            c.sub += dt;
            if (c.sub >= prm('FlapToPump_s')) go(2);
          } else if (c.tStep > 3 * travel) {
            A.flapFault = true; A.state = 4; s(P + 'Comp' + c.act + '/FlapFault', true);      // request stays latched
            c.outcome = 'flap'; go(5);
          }
          break;
        case 2:   // pump on, vacuum builds
          pump = true; A.fillT += dt; c.tStep += dt;
          if (c.vac >= 0.6 * vacTarget(true) || c.tStep > 5) go(3);
          interrupts();
          break;
        case 3:   // conveying
          pump = true; A.fillT += dt;
          var f = clamp((c.vac - 60) / 200, 0, 1);
          if (A.noResin <= 0) x.lvl[c.act] = Math.min(100, x.lvl[c.act] + ((S1_LVL - S2_LVL) / A.fillDur * f + (x.use[c.act] || 0)) * dt);
          A.s1 = x.lvl[c.act] >= S1_LVL;
          c.load += 0.08 * f * dt;                            // dust load on the filter grows with conveyed air
          if (full(c.act)) {                                  // S1 signals full: the fill ends, the request is cleared
            A.state = 3; A.req = false; s(P + 'Comp' + c.act + '/LastFill_s', Math.round(A.fillT)); c.outcome = 'full'; go(4); break;
          }
          if (A.fillT >= prm('FillTimeout_s')) { c.outcome = 'timeout'; go(5); break; }
          interrupts();
          break;
        case 4:   // full (component already shows FULL)
          pump = true; c.tStep += dt;
          if (c.tStep >= 0.5) go(5);
          break;
        case 5:   // header flap closes, pump stops unless another request waits, vacuum vents
          A.tgtF = 0; A.tgtH = 100; c.tStep += dt;
          if (c.tStep === dt) c.keepPump = waiting(c.act).length > 0 || (c.outcome === 'timeout' && A.cycle < prm('RetryCycles'));
          pump = c.keepPump;
          if (c.tStep >= prm('VentClose_s')) go(6);
          break;
        case 6:   // hopper flap closes
          pump = c.keepPump; A.tgtF = 0; A.tgtH = 0; c.tStep += dt;
          if ((A.hp <= 0 || A.stuck) && A.hf <= 0) finish();
          break;
      }
    }

    function interrupts() {
      var A = c.comps[c.act];
      if (v(P + 'Comp' + c.act + '/Mode') !== 1) { c.outcome = 'off'; go(5); return; }
      if (prm('PrimaryInterrupt') && c.act !== 1 && c.comps[1] && c.comps[1].req && n >= 1) { c.outcome = 'interrupt'; go(5); }
      if (A) A.state = 2;
    }

    function go(stp) { c.step = stp; c.tStep = 0; c.sub = 0; }

    function finish() {
      var A = c.comps[c.act], C = P + 'Comp' + c.act;
      if (c.outcome === 'full' || c.outcome === 'timeout') c.cycles++;
      if (c.outcome === 'timeout') {
        if (A.cycle < prm('RetryCycles')) { A.cycle++; A.state = 1; }
        else {   // all cycles failed: alarm, skip; the request stays latched and is retried later
          A.failed = true; A.state = 4; A.retryT = prm('RetryAfter_min') * 60; A.cycle = 0;
          s(C + '/Failed', true);
        }
      } else if (c.outcome === 'full') { A.cycle = 0; A.fullT = 120; }
      else if (c.outcome === 'off') { A.req = false; A.cycle = 0; A.state = 5; }
      else if (c.outcome === 'interrupt') { A.state = 1; }
      s(C + '/FillTime_s', 0);
      c.act = 0; c.step = 0; c.pause = prm('Pause_s'); c.tStep = 0;
    }

    function cleaning() {
      var cl = c.clean, N = Math.max(1, prm('CleanPulses')), L = Math.max(0.5, prm('CleanPulse_s'));
      cl.t += dt; pump = false;
      if (cl.ph === 'valve') { valveTarget = 2; if (c.vac < 30 && c.valve === 2) { cl.ph = 'pulse'; cl.t = 0; cl.pulse = 1; } }
      else if (cl.ph === 'pulse') {
        valveTarget = 2;
        var period = L + 1;                                  // 1 s between pulses (simulation)
        var inPulse = cl.t < L;
        s(P + 'CleanPulse', inPulse ? cl.pulse : 0);
        if (inPulse && !cl.on) {                              // reverse air pulse: dust leaves the filter
          cl.on = true;
          var removed = c.load * 0.55;
          c.load -= removed; cl.removed += removed;
          s(P + 'DustLevel_Pct', Math.round(Math.min(100, v(P + 'DustLevel_Pct', 0) + 0.25 + removed * 0.04) * 10) / 10);
        }
        if (!inPulse) cl.on = false;
        if (cl.t >= period) { cl.t = 0; cl.pulse++; if (cl.pulse > N) { cl.ph = 'back'; s(P + 'CleanPulse', 0); } }
      } else if (cl.ph === 'back') {
        valveTarget = 0;
        if (c.valve === 0) {
          c.clean = null; c.cycles = 0; c.dp = 8 + c.load; c.pause = prm('Pause_s');
          s(P + 'LastClean', hhmm() + ' · ' + N + ' pulses');
        }
      }
    }

    /* ---- actuators and process ---- */
    // 3-way valve (1.5 s travel, simulation)
    if (c.valve !== valveTarget) {
      if (c.valve !== 1) { c.valveFrom = c.valve; c.valve = 1; c.valveT = 0; }
      c.valveT += dt;
      if (c.valveT >= 1.5) c.valve = valveTarget;
    }
    if (c.trip) pump = false;
    var travel = Math.max(0.2, prm('FlapTravel_s')), rate = 100 / travel * dt;
    var anyOpen = false;
    for (var fi = 1; fi <= n; fi++) {
      var kf = c.comps[fi], CF = P + 'Comp' + fi;
      var th = kf.tgtH || 0, tf = kf.tgtF || 0;
      if (!kf.stuck) kf.hp = th > kf.hp ? Math.min(th, kf.hp + rate) : Math.max(th, kf.hp - rate);
      kf.hf = tf > kf.hf ? Math.min(tf, kf.hf + rate) : Math.max(tf, kf.hf - rate);
      if (kf.hp > 90 && kf.hf > 90) anyOpen = true;
      if (man && pump && kf.hp > 90 && kf.hf > 90 && kf.noResin <= 0 && c.valve === 0 && !full(fi)) {
        x.lvl[fi] = Math.min(100, x.lvl[fi] + ((S1_LVL - S2_LVL) / kf.fillDur * clamp((c.vac - 60) / 200, 0, 1) + (x.use[fi] || 0)) * dt);
      }
      if (kf.noResin > 0 && kf.noResin !== Infinity) kf.noResin = Math.max(0, kf.noResin - dt);
      s(CF + '/HopperFlap_Pos', Math.round(kf.hp)); s(CF + '/HeaderFlap_Pos', Math.round(kf.hf));
    }
    var running = pump && c.valve === 0;
    var noRes = c.act && c.comps[c.act].noResin > 0 && c.step === 3;
    var target = running ? vacTarget(anyOpen) - (noRes ? 60 : 0) : 0;
    c.vac = Math.max(0, lag(c.vac, target, target > c.vac ? 2.5 : 1.2, dt));
    if (running && c.vac > 100) c.dp = 8 + c.load;      // dP is measured while air flows; held otherwise

    function vacTarget(open) {
      var d = Math.max(0, c.dp - 10);
      return open ? Math.max(20, 345 - 0.6 * d - 0.02 * d * d) : Math.max(60, 420 - 0.5 * d);
    }

    /* ---- write the station tags ---- */
    var A = c.act ? c.comps[c.act] : null;
    var state = c.trip ? 3 : man ? 4 : c.clean ? 2 : c.act ? 1 : c.pause > 0 ? 5 : 0;
    s(P + 'State', state);
    s(P + 'Step', c.clean || man ? 0 : c.step);
    s(P + 'ActiveComp', c.act);
    s(P + 'Pump_Run', running);
    s(P + 'Pump_Current_A', running ? Math.round((9.6 + 2.6 * c.vac / 350 + rnd(0.1)) * 10) / 10 : 0);
    s(P + 'Vacuum_mbar', Math.round(c.vac > 2 ? c.vac + (running ? rnd(2) : 0) : 0));
    s(P + 'Valve3_Pos', c.valve);
    s(P + 'Filter_dP', Math.round(c.dp));
    s(P + 'Cycles', c.cycles);
    s(P + 'Cleaning', !!c.clean);
    if (!c.clean) s(P + 'CleanPulse', 0);
    var q = man || c.trip ? [] : waiting(c.act);
    s(P + 'QueueText', q.map(function (i) { return NAMES[i]; }).join(', '));
    s(P + 'QueueLen', q.length);
    for (var wi = 1; wi <= n; wi++) {
      var kw = c.comps[wi], CW = P + 'Comp' + wi;
      var qp = q.indexOf(wi);
      s(CW + '/QueuePos', qp >= 0 ? qp + 1 : 0);
      s(CW + '/State', kw.state);
      s(CW + '/S1_Full', kw.s1); s(CW + '/S2_Empty', kw.s2 && c.act !== wi); s(CW + '/Request', !!kw.req);
      s(CW + '/RequestTs', Math.round(kw.ts));
      s(CW + '/Cycle', kw.req || c.act === wi ? kw.cycle : 0);
      s(CW + '/RetryIn_s', Math.ceil(kw.retryT));
      if (c.act === wi) s(CW + '/FillTime_s', Math.round(kw.fillT));
    }
    if (A && c.step >= 1 && c.step <= 3) A.state = 2;
  }

  /** Stop a running cycle at once (pump trip, manual mode): flaps close, the component stays requested. */
  function abort(c) {
    if (c.act) { var A = c.comps[c.act]; A.tgtH = 0; A.tgtF = 0; if (A.state === 2) A.state = A.req ? 1 : 0; }
    c.act = 0; c.step = 0; c.tStep = 0; c.keepPump = false;
  }

  /* --------------------------------------------------------- failures --- */
  function inject(root, st, eid, type, comp, dur) {
    R = root;
    var c = st.conv && st.conv[eid], x = st.ext[eid];
    if (!c || !x) return 'No conveying station on Extruder ' + eid;
    var n = x.nComp;
    var ci = comp && comp <= n ? comp : 1 + Math.floor(Math.random() * n);
    var who = 'Extruder ' + eid + ' ' + NAMES[ci];
    var drawDown = function () { x.lvl[ci] = Math.min(x.lvl[ci], S2_LVL - 1); };   // hopper down to sensor 2: the request starts now
    switch (type) {
      case 'noresin': c.comps[ci].noResin = dur || Infinity; drawDown(); return 'No resin at the source: ' + who + (dur ? ' for ' + dur + ' s' : ' (until cleared)');
      case 'flap': c.comps[ci].stuck = true; drawDown(); return 'Hopper flap stuck closed: ' + who + ' (until cleared)';
      case 'pump': c.trip = true; return 'Vacuum pump trip: station ' + eid + ' (reset on the HMI)';
      case 'clog': c.load += 95; c.dp = 8 + c.load; return 'Filter clogged: station ' + eid + ' (filter dP rises, cleaning removes it)';
      case 'dust': T.set(R + '/' + base(eid) + 'DustLevel_Pct', 88); return 'Dust collector at 88 %: station ' + eid;
      case 'clear':
        for (var i = 1; i <= n; i++) { c.comps[i].noResin = 0; c.comps[i].stuck = false; }
        return 'Failure causes cleared on station ' + eid + ' (alarms stay until reset)';
    }
    return '';
  }

  SIM.Conveying = { init: init, reset: reset, step: step, inject: inject, names: NAMES, S1: S1_LVL, S2: S2_LVL };
})(window);
