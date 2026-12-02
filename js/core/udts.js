/* =============================================================================
 * udts.js  -  UDT definitions and the line tag schema
 *
 * Each UDT here maps 1:1 to an Ignition UDT definition (see IGNITION-MAPPING.md).
 * Modular line: the tree always contains the maximum equipment set
 * (11 extruders, 8 barrel zones each, 7 dosing components each, 12 die zones).
 * The PLC writes the line configuration into BFL/Config and into the
 * "Installed" / "Config/Installed" members. Screens show only installed parts.
 * This avoids creating or deleting tags at runtime (static UDT instances in
 * Ignition) while still letting the HMI add or remove components from the
 * configuration the line reports.
 *
 * Member definition fields:
 *   dataType  Boolean | Int4 | Float4 | String | Float4Array
 *   engUnit, decimals, min, max, maxRef (relative path of a tag holding max)
 *   writable, writeLevel (1 Operator, 2 Shift lead, 3 Process engineer, 4 Service)
 *   enumLabels {value: text}, history (record for trends), label, doc
 *   alarms [{name, label, message, priority, mode, setpoint, deadband, delay, enabled}]
 *   expr, exec, tagGroup: expression tag (Ignition expression syntax), evaluated by js/core/exprtags.js
 *   Alarm instances also get display (equipment instance) and group (equipment group) from the instance parameters.
 *     mode: AboveSetpoint | BelowSetpoint | Equal
 *     setpoint: number | {ref:'Temp_SP', offset:10}
 *     enabled: list of conditions, all must be true: 'Installed', 'Mode==2',
 *              '/Status/State==4' (leading '/' = relative to line root),
 *              '../Config/Installed' (relative to the owning instance)
 * ========================================================================== */
(function (g) {
  'use strict';
  var HMI = g.HMI;
  var T = HMI.Tags;

  var MAX = { EXTRUDERS: 11, ZONES: 8, COMPONENTS: 7, DIE_ZONES: 12 };
  var EXTRUDER_IDS = 'ABCDEFGHIJK'.split('');
  var BATCH_FORMAT = 'L{LL}-{YYYY}{MM}{DD}-{SSS}';      // default batch number format, e.g. L02-20261114-007 (D-90)

  var types = Object.create(null);

  function F(unit, dec, extra) { return mix({ dataType: 'Float4', engUnit: unit, decimals: dec }, extra); }
  function I(extra) { return mix({ dataType: 'Int4' }, extra); }
  function B(extra) { return mix({ dataType: 'Boolean' }, extra); }
  function S(extra) { return mix({ dataType: 'String' }, extra); }
  function mix(a, b) { if (b) for (var k in b) a[k] = b[k]; return a; }

  var MODE_OFF_MAN_AUTO = { 0: 'Off', 1: 'Manual', 2: 'Auto' };
  var MODE_MAN_AUTO = { 0: 'Manual', 1: 'Auto' };

  /* ---------------------------------------------------------------- UDTs -- */

  types.HeaterZone = {
    doc: 'Barrel or die heating zone with PID output',
    members: {
      Installed:     B({ label: 'Zone installed', doc: 'Written by PLC from line configuration' }),
      Temp_PV:       F('°C', 1, { label: 'Temperature', history: true, alarms: [
        { name: 'DevHigh', label: 'Temperature above setpoint', message: 'Check zone output and cooling fan; check the setpoint.', priority: 'Medium', mode: 'AboveSetpoint',
          setpoint: { ref: 'Temp_SP', offset: 15 }, deadband: 3, delay: 10, enabled: ['Installed', 'Mode==2', '/Status/Heating_Cmd'] },
        { name: 'DevLow', label: 'Temperature below setpoint', message: 'Check the heater band, contactor and fuse.', priority: 'Low', mode: 'BelowSetpoint',
          setpoint: { ref: 'Temp_SP', offset: -15 }, deadband: 3, delay: 10, enabled: ['Installed', 'Mode==2', '/Status/State==4'] },
        { name: 'OverTemp', label: 'Over-temperature', message: 'Heater zone far above setpoint. Check the solid-state relay and the thermocouple.', priority: 'High', mode: 'AboveSetpoint',
          setpoint: { ref: 'Temp_SP', offset: 35 }, deadband: 3, delay: 2, enabled: ['Installed'] }
      ] }),
      Temp_SP:       F('°C', 1, { label: 'Temperature setpoint', writable: true, writeLevel: 2, min: 0, max: 320 }),
      Mode:          I({ label: 'Zone mode', writable: true, writeLevel: 2, enumLabels: MODE_OFF_MAN_AUTO }),
      ManualOut_SP:  F('%', 0, { label: 'Manual output', writable: true, writeLevel: 2, min: 0, max: 100 }),
      Output_Pct:    F('%', 0, { label: 'Heating output' }),
      TC_Fault:      B({ label: 'Thermocouple fault', alarms: [
        { name: 'TC', label: 'Thermocouple fault', message: 'Zone output is held. Check the thermocouple wiring and replace the sensor if needed.', priority: 'High', mode: 'Equal', setpoint: 1, delay: 0, enabled: ['Installed'] }
      ] })
    }
  };

  /* ---------------------------------------------------------------- gravimetric dosing --
   * Every hopper is a weigh hopper on a load cell (Weight_kg, Level_Pct = Weight_kg / Capacity_kg).
   * FeedType 0 = main component P: free falling into the extruder throat, metered by the extruder
   * screw and measured by its hopper (in GRAV mode the PLC trims the extruder rpm so the total weight
   * loss equals Throughput_SP). FeedType 1 = secondary component: own dosing screw outside the hopper,
   * screw speed from ratio, throughput and feed factor (g/rev, learned by loss in weight).
   * Refill: request below RefillLevel_Pct to the vacuum conveying (replaces sensor S2), fill to
   * RefillHigh_Pct (S1 stays as overfill backup); the gate on top is the conveying hopper flap
   * (Conveying/CompN/HopperFlap_Pos, open only while refilling) and the component holds its screw
   * speed (FeedState 2) until the material has settled.
   * Screw colour code and g/rev values: INGSOL simulation assumptions (GRAVIMETRIC-PLAN.md section 4). */
  types.DosingComponent = {
    doc: 'One gravimetric dosing component: weigh hopper on a load cell, free fall (main) or dosing screw (secondary)',
    members: {
      Installed:   B({ label: 'Component installed' }),
      Material:    S({ label: 'Material', writable: true, writeLevel: 2 }),
      Ratio_SP:    F('%', 1, { label: 'Ratio setpoint', writable: true, writeLevel: 2, min: 0, max: 100 }),
      Ratio_PV:    F('%', 1, { label: 'Ratio actual' }),
      Flow_PV:     F('kg/h', 1, { label: 'Flow', history: true }),
      Level_Pct:   F('%', 0, { label: 'Hopper level (Weight_kg / Capacity_kg; refilled by vacuum conveying)', history: true, alarms: [
        { name: 'Low', label: 'Refill not started', message: 'Hopper below the refill level and no refill started for 3 min. Check the vacuum conveying and the material source.', priority: 'Medium', mode: 'BelowSetpoint', setpoint: { ref: 'RefillLevel_Pct' }, deadband: 1, delay: 180, enabled: ['Installed'] },
        { name: 'Empty', label: 'Hopper empty', message: 'Material supply interrupted. Check the vacuum feeder and the material source now.', priority: 'High', mode: 'BelowSetpoint', setpoint: 2, deadband: 2, delay: 2, enabled: ['Installed'] }
      ] }),
      FeedType:    I({ label: 'Feed type', value: 1, enumLabels: { 0: 'Free fall (main)', 1: 'Dosing screw' }, doc: 'Configuration from the PLC' }),
      Capacity_kg: F('kg', 1, { label: 'Hopper capacity', doc: 'Configuration from the PLC' }),
      Weight_kg:   F('kg', 2, { label: 'Hopper weight (load cell, net)', history: true }),
      RefillLevel_Pct: F('%', 0, { label: 'Refill request below', writable: true, writeLevel: 3, min: 5, max: 50, value: 10 }),
      RefillHigh_Pct:  F('%', 0, { label: 'Refill stops at', writable: true, writeLevel: 3, min: 50, max: 95, value: 90, doc: 'Sensor S1 stays as the overfill backup' }),
      FeedState:   I({ label: 'Feed state', enumLabels: { 0: 'Stopped', 1: 'Gravimetric', 2: 'Refill hold (volumetric)', 3: 'Fault' } }),
      RefillCount_h: I({ label: 'Refills in the last 60 min' }),
      LastRefill:  S({ label: 'Last refill (end time)' }),
      Flow_SP:     F('kg/h', 1, { label: 'Flow setpoint (ratio x throughput setpoint)' }),
      FlowDev_Pct: F('%', 1, { label: 'Flow deviation from setpoint (absolute value)', alarms: [
        { name: 'FeedDeviation', label: 'Dosing flow deviation', message: 'Dosing flow differs from the setpoint by more than 10 %. Check the dosing screw, the material flow out of the hopper and the screw size.', priority: 'Medium', mode: 'AboveSetpoint', setpoint: 10, deadband: 2, delay: 30, enabled: ['Installed', 'FeedType==1', 'FeedState==1'] }
      ] }),
      ScrewSize:   I({ label: 'Dosing screw fitted (colour code)', writable: true, writeLevel: 3, min: 0, max: 5, enumLabels: { 0: 'Yellow', 1: 'Brown', 2: 'Red', 3: 'Green', 4: 'Green/Black', 5: 'Black' } }),
      FeedFactorNom_gpr: F('g/rev', 2, { label: 'Nominal feed factor of the fitted screw', doc: 'Configuration from the PLC' }),
      FeedFactor_gpr: F('g/rev', 2, { label: 'Learned feed factor (loss in weight)' }),
      ScrewSpeed_PV: F('rpm', 1, { label: 'Dosing screw speed' }),
      ScrewMaxRpm: F('rpm', 0, { label: 'Dosing screw max speed', value: 100, doc: 'Configuration from the PLC' }),
      MotorRunning: B({ label: 'Dosing motor running' }),
      MotorFault:  B({ label: 'Dosing motor fault', alarms: [
        { name: 'Fault', label: 'Dosing motor fault', message: 'Dosing screw stopped. Check the motor circuit breaker and the drive, then reset.', priority: 'High', mode: 'Equal', setpoint: 1, delay: 0, enabled: ['Installed', 'FeedType==1'] }
      ] })
    }
  };

  /* ---------------------------------------------------------------- vacuum conveying --
   * One conveying station per extruder: one vacuum pump with filter, dust collector and
   * 3-way valve, one header with a hopper flap and a header flap per component.
   * Comp1 = primary component P, Comp2..Comp7 = secondary components SC1..SC6; the hopper
   * itself is the dosing component hopper (level in Dosing/CompN/Level_Pct).
   * The sequence runs in the PLC; the HMI shows and commands. Parameters marked [A] are
   * assumptions (QUESTIONS-FOR-BOSS.md).
   * Sensors signal events, they do not report "covered": S2_Empty is on only while the hopper
   * is empty (material below sensor 2), S1_Full only while it is full (material at sensor 1).
   * Between the two levels, and during a fill, both are off. The PLC latches Request on the
   * first S2 signal, so the request survives S2 going off when the fill starts. */
  var CONV_COMP_MEMBERS = function (modeLevel) {
    return {
      Installed:    B({ label: 'Component conveying installed' }),
      Mode:         I({ label: 'Conveying mode', writable: true, writeLevel: modeLevel, enumLabels: { 0: 'Off', 1: 'Auto' } }),
      S1_Full:      B({ label: 'Sensor 1 signal: hopper full (on only while material is at sensor 1; ends the fill)' }),
      S2_Empty:     B({ label: 'Sensor 2 signal: hopper empty (on only while material is below sensor 2; off during a fill)' }),
      Request:      B({ label: 'Request latched (set by the first sensor 2 signal, kept through the fill and failed cycles, cleared by sensor 1 full or Off)' }),
      State:        I({ label: 'Component state', enumLabels: { 0: 'Idle', 1: 'Request', 2: 'Filling', 3: 'Full', 4: 'Failed', 5: 'Off' } }),
      QueuePos:     I({ label: 'Position in the queue (0 = not waiting)' }),
      RequestTs:    F('s', 0, { label: 'Request time (s since PLC start)' }),
      Cycle:        I({ label: 'Conveying cycle (attempt)' }),
      FillTime_s:   F('s', 0, { label: 'Fill time of the running cycle' }),
      LastFill_s:   F('s', 0, { label: 'Last fill time' }),
      RetryIn_s:    F('s', 0, { label: 'Retry after failure in' }),
      HopperFlap_Pos: F('%', 0, { label: 'Hopper flap position (0 closed, 100 open)' }),
      HeaderFlap_Pos: F('%', 0, { label: 'Header flap position (0 closed, 100 open)' }),
      Flap_Man_Cmd: B({ label: 'Flaps open (manual mode)', writable: true, writeLevel: 3 }),
      Failed:       B({ label: 'Conveying failed', alarms: [
        { name: 'Failed', label: 'Sensor 1 not reached after all conveying cycles (check resin source)', message: 'Check the resin source, the material line and the hopper flap. The component is skipped and retried after the retry time; reset clears the alarm.', priority: 'High', mode: 'Equal', setpoint: 1, delay: 0, enabled: ['Installed', '../Installed', '../../Config/Installed'] }
      ] }),
      FlapFault:    B({ label: 'Flap fault', alarms: [
        { name: 'Flap', label: 'Flap did not reach its end position', message: 'Check the hopper and header flap, the air supply and the position switches.', priority: 'High', mode: 'Equal', setpoint: 1, delay: 0, enabled: ['Installed', '../Installed', '../../Config/Installed'] }
      ] })
    };
  };
  types.ConveyingPrimary = { doc: 'Vacuum conveying of the primary component P (mode needs level 2)', members: CONV_COMP_MEMBERS(2) };
  types.ConveyingComponent = { doc: 'Vacuum conveying of a secondary component SC1..SC6 (mode level 1)', members: CONV_COMP_MEMBERS(1) };

  types.VacuumConveying = {
    doc: 'Vacuum conveying station of one extruder (pump, filter, dust collector, 3-way valve, header, flaps)',
    members: {
      Installed:     B({ label: 'Conveying station installed' }),
      State:         I({ label: 'Station state', enumLabels: { 0: 'Idle', 1: 'Conveying', 2: 'Filter cleaning', 3: 'Pump fault', 4: 'Manual', 5: 'Pause' } }),
      ActiveComp:    I({ label: 'Component being conveyed (1 = P, 2.. = SC1..)' }),
      Step:          I({ label: 'Conveying step', enumLabels: { 0: 'Idle', 1: 'Flaps open', 2: 'Pump on', 3: 'Conveying', 4: 'Full', 5: 'Vent', 6: 'Flaps close' } }),
      QueueText:     S({ label: 'Queue (waiting components)' }),
      QueueLen:      I({ label: 'Components waiting' }),
      Vacuum_mbar:   F('mbar', 0, { label: 'Vacuum (below atmosphere)', history: true, alarms: [
        { name: 'Low', label: 'Low vacuum while conveying', message: 'Check the filter, the header for leaks, the flaps and the pump.', priority: 'Medium', mode: 'BelowSetpoint', setpoint: { ref: 'VacLow_SP' }, deadband: 10, delay: 6, enabled: ['Installed', '../Config/Installed', 'Step==3'] }
      ] }),
      Pump_Run:      B({ label: 'Vacuum pump running' }),
      Pump_Current_A: F('A', 1, { label: 'Vacuum pump current' }),
      PumpFault:     B({ label: 'Vacuum pump fault', alarms: [
        { name: 'Fault', label: 'Vacuum pump fault', message: 'Conveying stopped. Check the motor circuit breaker and the pump, then reset.', priority: 'High', mode: 'Equal', setpoint: 1, delay: 0, enabled: ['Installed', '../Config/Installed'] }
      ] }),
      Valve3_Pos:    I({ label: '3-way valve position', enumLabels: { 0: 'Suction', 1: 'Moving', 2: 'Cleaning' } }),
      Filter_dP:     F('mbar', 0, { label: 'Filter differential pressure', history: true, alarms: [
        { name: 'Dirty', label: 'Filter dirty: differential pressure high after cleaning', message: 'Cleaning did not lower the filter differential pressure. Check or replace the filter.', priority: 'Medium', mode: 'AboveSetpoint', setpoint: { ref: 'FilterAlarm_dP' }, deadband: 5, delay: 10, enabled: ['Installed', '../Config/Installed'] }
      ] }),
      Cycles:        I({ label: 'Conveying cycles since cleaning' }),
      Cleaning:      B({ label: 'Filter and pump cleaning running', history: true }),
      CleanPulse:    I({ label: 'Cleaning pulse (running)' }),
      LastClean:     S({ label: 'Last cleaning' }),
      DustLevel_Pct: F('%', 0, { label: 'Dust collector level', history: true, alarms: [
        { name: 'Full', label: 'Dust collector full', message: 'Empty the dust collector and confirm with "Dust collector emptied".', priority: 'Medium', mode: 'AboveSetpoint', setpoint: { ref: 'DustAlarm_Pct' }, deadband: 2, delay: 2, enabled: ['Installed', '../Config/Installed'] }
      ] }),
      // commands
      Clean_Cmd:     B({ label: 'Start filter and pump cleaning', writable: true, writeLevel: 2 }),
      DustEmptied_Cmd: B({ label: 'Dust collector emptied', writable: true, writeLevel: 2 }),
      Reset_Cmd:     B({ label: 'Reset conveying faults', writable: true, writeLevel: 1 }),
      Man_Mode:      B({ label: 'Manual valve and pump control', writable: true, writeLevel: 3 }),
      Pump_Man_Cmd:  B({ label: 'Pump on (manual mode)', writable: true, writeLevel: 3 }),
      Valve3_Man_Cmd: B({ label: '3-way valve to cleaning (manual mode)', writable: true, writeLevel: 3 }),
      Clean_Auto:    B({ label: 'Automatic cleaning', writable: true, writeLevel: 3 }),
      // timing and limits (level 3); [A] = assumption, see QUESTIONS-FOR-BOSS.md
      FillTimeout_s: F('s', 0, { label: 'Fill time-out [A]', writable: true, writeLevel: 3, min: 10, max: 300 }),
      RetryCycles:   I({ label: 'Retry cycles before alarm [A]', writable: true, writeLevel: 3, min: 1, max: 10 }),
      FlapToPump_s:  F('s', 1, { label: 'Flaps open to pump start [A]', writable: true, writeLevel: 3, min: 0, max: 20 }),
      VentClose_s:   F('s', 1, { label: 'Pump stop to flaps closed (vent) [A]', writable: true, writeLevel: 3, min: 0, max: 30 }),
      Pause_s:       F('s', 0, { label: 'Pause between cycles [A]', writable: true, writeLevel: 3, min: 0, max: 60 }),
      FlapTravel_s:  F('s', 1, { label: 'Flap travel time (fault after 3 x) [A]', writable: true, writeLevel: 3, min: 0.2, max: 10 }),
      RetryAfter_min: F('min', 0, { label: 'Retry after failure [A]', writable: true, writeLevel: 3, min: 1, max: 120 }),
      PrimaryInterrupt: B({ label: 'Primary request interrupts a running secondary fill [A]', writable: true, writeLevel: 3 }),
      SecOrder:      I({ label: 'Secondary order [A]', writable: true, writeLevel: 3, enumLabels: { 0: 'Oldest request first', 1: 'Component order' } }),
      CleanEvery:    I({ label: 'Clean every n cycles [A]', writable: true, writeLevel: 3, min: 1, max: 100 }),
      CleanDP_SP:    F('mbar', 0, { label: 'Clean at filter dP [A]', writable: true, writeLevel: 3, min: 10, max: 200 }),
      CleanPulses:   I({ label: 'Cleaning pulses [A]', writable: true, writeLevel: 3, min: 1, max: 10 }),
      CleanPulse_s:  F('s', 1, { label: 'Cleaning pulse length [A]', writable: true, writeLevel: 3, min: 0.5, max: 10 }),
      FilterAlarm_dP: F('mbar', 0, { label: 'Filter dirty alarm at dP [A]', writable: true, writeLevel: 3, min: 20, max: 300 }),
      DustAlarm_Pct: F('%', 0, { label: 'Dust collector alarm at [A]', writable: true, writeLevel: 3, min: 50, max: 100 }),
      VacLow_SP:     F('mbar', 0, { label: 'Low vacuum alarm below [A]', writable: true, writeLevel: 3, min: 50, max: 500 }),
      Comp1: { udt: 'ConveyingPrimary', tag: 'P' },
      Comp2: { udt: 'ConveyingComponent', tag: 'SC1' },
      Comp3: { udt: 'ConveyingComponent', tag: 'SC2' },
      Comp4: { udt: 'ConveyingComponent', tag: 'SC3' },
      Comp5: { udt: 'ConveyingComponent', tag: 'SC4' },
      Comp6: { udt: 'ConveyingComponent', tag: 'SC5' },
      Comp7: { udt: 'ConveyingComponent', tag: 'SC6' }
    }
  };

  types.ExtruderConfig = {
    doc: 'Extruder configuration reported by the PLC (read-only)',
    members: {
      Installed:      B({ label: 'Extruder installed' }),
      ScrewDia_mm:    I({ engUnit: 'mm', label: 'Screw diameter' }),
      LD:             I({ engUnit: 'D', label: 'Barrel length L/D' }),
      ZoneCount:      I({ label: 'Barrel zones' }),
      ComponentCount: I({ label: 'Dosing components' }),
      Layer:          I({ label: 'Layer number' }),
      Material:       S({ label: 'Main material' }),
      MaxRpm:         F('rpm', 0, { label: 'Max screw speed' }),
      MaxOutput_kgh:  F('kg/h', 0, { label: 'Max throughput' }),
      Motor_kW:       F('kW', 0, { label: 'Motor power' })
    }
  };

  types.Extruder = {
    doc: 'Extruder with drive, melt, barrel zones and gravimetric dosing',
    members: {
      Config: { udt: 'ExtruderConfig' },
      Drive: { udt: 'ExtruderDrive' },
      Melt: { udt: 'ExtruderMelt' },
      Throughput_SP: F('kg/h', 1, { label: 'Throughput setpoint', writable: true, writeLevel: 1, min: 0, maxRef: 'Config/MaxOutput_kgh' }),
      Throughput_PV: F('kg/h', 1, { label: 'Throughput', history: true }),
      FeedTemp_PV:   F('°C', 1, { label: 'Grooved feed temperature' }),
      Zone: { udt: 'HeaterZone', count: MAX.ZONES },
      Dosing: { udt: 'Dosing' },
      Conveying: { udt: 'VacuumConveying' }
    }
  };

  types.ExtruderDrive = {
    doc: 'Screw drive',
    members: {
      Run_Cmd:      B({ label: 'Drive on/off', writable: true, writeLevel: 1 }),
      Running:      B({ label: 'Running' }),
      Ready:        B({ label: 'Temperatures reached' }),
      Mode:         I({ label: 'Drive mode', writable: true, writeLevel: 1, enumLabels: { 0: 'Manual', 1: 'Gravimetric' } }),
      Speed_SP:     F('rpm', 1, { label: 'Screw speed setpoint', writable: true, writeLevel: 1, min: 0, maxRef: '../Config/MaxRpm' }),
      Speed_PV:     F('rpm', 1, { label: 'Screw speed', history: true }),
      Load_Pct:     F('%', 0, { label: 'Motor load', history: true, alarms: [
        { name: 'High', label: 'Motor load high', message: 'Reduce screw speed or check melt temperature and material.', priority: 'Medium', mode: 'AboveSetpoint', setpoint: 95, deadband: 3, delay: 5, enabled: ['../Config/Installed'] }
      ] }),
      Power_kW:     F('kW', 1, { label: 'Motor power' }),
      Fault:        B({ label: 'Drive fault', alarms: [
        { name: 'Fault', label: 'Drive fault', message: 'Extruder stopped. Check the drive fault code, melt pressure and screen pack, then reset at the drive.', priority: 'Critical', mode: 'Equal', setpoint: 1, delay: 0, enabled: ['../Config/Installed'] }
      ] }),
      StartBlocked: B({ label: 'Start blocked', alarms: [
        { name: 'Blocked', label: 'Start blocked: temperatures not reached', message: 'Wait until all barrel zones are within tolerance.', priority: 'Low', mode: 'Equal', setpoint: 1, delay: 0, enabled: ['../Config/Installed'] }
      ] })
    }
  };

  types.ExtruderMelt = {
    doc: 'Melt pressure and temperature before the screen changer',
    members: {
      Pressure_PV:  F('bar', 0, { label: 'Melt pressure', history: true, alarms: [
        { name: 'High', label: 'Melt pressure high', message: 'Check screen pack pressure rise, melt temperature and screw speed before the pressure limit is reached.', priority: 'High', mode: 'AboveSetpoint',
          setpoint: { ref: 'Pressure_Max', offset: -60 }, deadband: 10, delay: 3, enabled: ['../Config/Installed'] }
      ] }),
      Pressure_Max: F('bar', 0, { label: 'Melt pressure limit', doc: 'Set in the PLC; display only on the HMI (protection setting, pending qualified engineer review)', min: 100, max: 600 }),
      Temp_PV:      F('°C', 1, { label: 'Melt temperature', history: true }),
      FilterDP_PV:  F('bar', 0, { label: 'Screen pack pressure rise', history: true })
    }
  };

  types.Dosing = {
    doc: 'Gravimetric dosing unit (module G equivalent)',
    members: {
      Total_PV: F('kg/h', 1, { label: 'Dosing total' }),
      // Material flow sensor on the feed throat: true while material falls into the extruder screw. The PLC stops the
      // extruder when no material is detected (PLC function, draft pending qualified engineer review); the HMI displays it.
      MaterialFlow: B({ label: 'Material flow at the feed throat', value: true, alarms: [
        { name: 'NoMaterial', label: 'No material at the feed throat', message: 'No material is falling into the extruder screw; the PLC stops the extruder. Check the hopper outlets, the dosing screws and the throat for a blockage or bridging, then restart.', priority: 'High', mode: 'Equal', setpoint: 0, delay: 3, enabled: ['../Config/Installed', '../Drive/Running'] }
      ] }),
      Comp: { udt: 'DosingComponent', count: MAX.COMPONENTS }
    }
  };

  types.LineConfig = {
    doc: 'Line configuration reported by the PLC. The HMI builds itself from this.',
    members: {
      LineId:           S({ label: 'Line id' }),
      MachineType:      S({ label: 'Machine type' }),
      LineName:         S({ label: 'Line name' }),
      MachineNo:        S({ label: 'Machine number' }),
      LayerCount:       I({ label: 'Layers' }),
      ExtruderCount:    I({ label: 'Extruders' }),
      DieDiameter_mm:   I({ engUnit: 'mm', label: 'Die diameter' }),
      DieZoneCount:     I({ label: 'Die zones' }),
      ProfileSectors:   I({ label: 'Profile sectors' }),
      AirRingSegments:  I({ label: 'Air ring actuator segments' }),
      MaxOutput_kgh:    F('kg/h', 0, { label: 'Max line output' }),
      MaxLineSpeed_mpm: F('m/min', 0, { label: 'Max line speed' }),
      MaxLayflat_mm:    F('mm', 0, { label: 'Max layflat width' }),
      WinderType:       S({ label: 'Winder type' }),
      WinderStations:   I({ label: 'Winding stations' }),
      WinderMaxDia_mm:  F('mm', 0, { label: 'Max roll diameter' }),
      Has_IBC:          B({ label: 'Internal bubble cooling' }),
      Has_Cage:         B({ label: 'Sizing cage' }),
      Has_Gauge:        B({ label: 'Thickness gauge' }),
      Has_Treater:      B({ label: 'Corona treater' }),
      Has_Oscillation:  B({ label: 'Oscillating (reversing) haul-off' }),
      Has_Gusset:       B({ label: 'Side gusset boards' }),
      Has_Slitter:      B({ label: 'Slitter (ply separation, double wound)' }),
      Has_WinderB:      B({ label: 'Second winder (Winder B)' }),
      Revision:         I({ label: 'Configuration revision' })
    }
  };

  types.LineStatus = {
    doc: 'Line-level state, commands and totals',
    members: {
      State:        I({ label: 'Line state', history: true, enumLabels: { 0: 'Off', 1: 'Heating', 2: 'Ready', 3: 'Starting', 4: 'Production', 5: 'Stopping', 6: 'Fault' } }),
      Heating_Cmd:  B({ label: 'Heating on/off', writable: true, writeLevel: 1 }),
      Horn:         B({ label: 'Alarm horn output', doc: 'Set by the alarm pipeline (High/Critical), reset by Silence horn' }),
      Start_Cmd:    B({ label: 'Line start', writable: true, writeLevel: 1 }),
      RampStop_Cmd: B({ label: 'Ramp stop', writable: true, writeLevel: 1 }),
      Reset_Cmd:    B({ label: 'Fault reset', writable: true, writeLevel: 1 }),
      StartBlocked: B({ label: 'Line start blocked', alarms: [
        { name: 'Blocked', label: 'Line start blocked: line not ready', message: 'Line start refused. Bring all heating zones to temperature and clear active alarms.', priority: 'Low', mode: 'Equal', setpoint: 1, delay: 0 }
      ] }),
      Output_SP:    F('kg/h', 0, { label: 'Line output setpoint', history: true, writable: true, writeLevel: 1, min: 0, maxRef: '/Config/MaxOutput_kgh' }),
      Output_PV:    F('kg/h', 1, { label: 'Line output', history: true }),
      Power_kW:     F('kW', 0, { label: 'Line power', history: true }),
      SpecEnergy:   F('kWh/kg', 3, { label: 'Specific energy' }),
      CoolingLoad_Pct:     F('%', 0, { label: 'Cooling load (output / cooling capacity)' }),
      Reserve_Extruder_Pct: F('%', 0, { label: 'Reserve: screw speed (smallest)' }),
      Reserve_Pressure_Pct: F('%', 0, { label: 'Reserve: melt pressure (smallest)' }),
      Reserve_Cooling_Pct:  F('%', 0, { label: 'Reserve: air ring blower' }),
      Reserve_HaulOff_Pct:  F('%', 0, { label: 'Reserve: haul-off speed' })
    }
  };

  types.Order = {
    doc: 'Current production order',
    members: {
      OrderNo:     S({ label: 'Order', writable: true, writeLevel: 2 }),
      Product:     S({ label: 'Product', writable: true, writeLevel: 2 }),
      Recipe:      S({ label: 'Recipe' }),
      Target_m:    F('m', 0, { label: 'Order length', writable: true, writeLevel: 2, min: 0, max: 10000000 }),
      Produced_m:  F('m', 0, { label: 'Produced length' }),
      Produced_kg: F('kg', 0, { label: 'Produced weight' }),
      Rolls:       I({ label: 'Rolls produced' }),
      // batch number of each roll, built by the gateway roll-change script (roll_log, IGNITION-MAPPING.md 8c)
      BatchFormat: S({ value: BATCH_FORMAT, label: 'Batch number format ({LL} line, {YYYY}{MM}{DD} date, {SSS} daily sequence, {RRRR} roll number) [A]', writable: true, writeLevel: 4 })
    }
  };

  types.Die = {
    doc: 'Blown film die (MAXICONE-type spiral/conical die)',
    members: {
      Zone: { udt: 'HeaterZone', count: MAX.DIE_ZONES },
      Pressure_PV: F('bar', 0, { label: 'Die inlet pressure', history: true }),
      Temp_PV:     F('°C', 1, { label: 'Die temperature (mean)', history: true })
    }
  };

  types.Cooling = {
    doc: 'Air ring, internal bubble cooling and frost line',
    members: {
      Blower_SP:     F('%', 0, { label: 'Air ring blower setpoint', writable: true, writeLevel: 1, min: 0, max: 100 }),
      Blower_PV:     F('%', 0, { label: 'Air ring blower', history: true }),
      OBC_Exh_SP:    F('%', 0, { label: 'OBC exhaust blower setpoint', writable: true, writeLevel: 1, min: 0, max: 100 }),
      OBC_Exh_PV:    F('%', 0, { label: 'OBC exhaust blower', history: true }),
      AirTemp_SP:    F('°C', 1, { label: 'Cooling air temperature setpoint', writable: true, writeLevel: 2, min: 6, max: 30 }),
      AirTemp_PV:    F('°C', 1, { label: 'Cooling air temperature', history: true, alarms: [
        { name: 'DevHigh', label: 'Cooling air temperature high', message: 'Check the chiller and air ring cooling water supply.', priority: 'Medium', mode: 'AboveSetpoint',
          setpoint: { ref: 'AirTemp_SP', offset: 4 }, deadband: 1, delay: 15, enabled: ['/Status/State==4'] }
      ] }),
      IBC_In_SP:     F('%', 0, { label: 'IBC supply blower', writable: true, writeLevel: 1, min: 0, max: 100 }),
      IBC_In_PV:     F('%', 0, { label: 'IBC supply blower actual' }),
      IBC_Out_SP:    F('%', 0, { label: 'IBC exhaust blower setpoint', writable: true, writeLevel: 1, min: 0, max: 100 }),
      IBC_Out_PV:    F('%', 0, { label: 'IBC exhaust blower' }),
      LipGap_SP:     F('mm', 2, { label: 'Air ring lip gap setpoint', writable: true, writeLevel: 2, min: 0.5, max: 5 }),
      LipGap_PV:     F('mm', 2, { label: 'Air ring lip gap' }),
      Segment_Out_Pct: { dataType: 'Float4Array', label: 'Air ring segment outputs (profile actuators)', engUnit: '%' },
      FLH_PV:        F('mm', 0, { label: 'Frost line height', history: true, alarms: [
        { name: 'High', label: 'Frost line too high', message: 'Increase cooling air or reduce output; check the frost line control mode.', priority: 'Medium', mode: 'AboveSetpoint',
          setpoint: { ref: 'FLH_SP', offset: 300 }, deadband: 50, delay: 10, enabled: ['/Status/State==4'] }
      ] }),
      FLH_SP:        F('mm', 0, { label: 'Frost line setpoint', history: true, writable: true, writeLevel: 1, min: 100, max: 3000 }),
      FLH_Mode:      I({ label: 'Frost line control', writable: true, writeLevel: 1, enumLabels: MODE_MAN_AUTO })
    }
  };

  types.Bubble = {
    doc: 'Bubble geometry, width control and stability',
    members: {
      Layflat_PV:    F('mm', 0, { label: 'Layflat width', history: true, alarms: [
        { name: 'DevHigh', label: 'Layflat width above tolerance', message: 'Check width control mode and IBC supply and exhaust.', priority: 'Low', mode: 'AboveSetpoint',
          setpoint: { ref: 'Layflat_SP', offset: 25 }, deadband: 5, delay: 10, enabled: ['/Status/State==4'] },
        { name: 'DevLow', label: 'Layflat width below tolerance', message: 'Check width control mode and IBC supply and exhaust.', priority: 'Low', mode: 'BelowSetpoint',
          setpoint: { ref: 'Layflat_SP', offset: -25 }, deadband: 5, delay: 10, enabled: ['/Status/State==4'] }
      ] }),
      Layflat_SP:    F('mm', 0, { label: 'Layflat width setpoint', history: true, writable: true, writeLevel: 1, min: 200, maxRef: '/Config/MaxLayflat_mm' }),
      WidthCtrl_Mode: I({ label: 'Width control', writable: true, writeLevel: 1, enumLabels: MODE_MAN_AUTO }),
      BUR_PV:        F('', 2, { label: 'Blow-up ratio' }),
      Stability_Pct: F('%', 0, { label: 'Bubble stability', history: true, alarms: [
        { name: 'Low', label: 'Bubble unstable', message: 'Check cooling air volume and temperature, frost line height and IBC balance.', priority: 'Medium', mode: 'BelowSetpoint', setpoint: 45, deadband: 5, delay: 3, enabled: ['/Status/State==4'] }
      ] }),
      Break:         B({ label: 'Bubble break', alarms: [
        { name: 'Break', label: 'Bubble break detected', message: 'Bubble lost. Stop the haul-off ramp, re-thread the bubble, check air ring and IBC settings.', priority: 'Critical', mode: 'Equal', setpoint: 1, delay: 0 }
      ] }),
      /* sizing (calibration) cage, added 2026-11-29 for the Haul-off & Cage page */
      Cage_Mode:     I({ label: 'Sizing cage', writable: true, writeLevel: 1, enumLabels: { 0: 'Manual', 1: 'Follow layflat' } }),
      Cage_Dia_SP:   F('mm', 0, { label: 'Sizing cage diameter setpoint', writable: true, writeLevel: 1, min: 100, maxRef: '/Config/MaxLayflat_mm' }),
      Cage_Dia_PV:   F('mm', 0, { label: 'Sizing cage diameter', history: true }),
      /* ---- bubble drawing geometry: gateway expression tags (BUBBLE-IN-PERSPECTIVE.md, D-61) ----
       * Computed once per line on the gateway: helper values in tag group BFL_Geometry_1s (1 s),
       * path strings event driven (they change only when a rounded helper value changes).
       * Coordinates: Overview drawing viewBox 0 0 1200 760 (die centre x 480, air ring top y 446). Not historized. */
      Geo_Up:    B({ label: 'Bubble drawn (geometry)', expr: '{[.]Layflat_PV} > 50 && {[.]BUR_PV} > 0.3', exec: 'TagGroupRate', tagGroup: 'BFL_Geometry_1s' }),
      Geo_rB:    F('px', 1, { dataType: 'Float8', label: 'Bubble radius in the drawing', expr: 'if({[.]Geo_Up}, round(if(24.8 * {[.]BUR_PV} < 36, 36, if(24.8 * {[.]BUR_PV} > 150, 150, 24.8 * {[.]BUR_PV})), 1), 30.0)', exec: 'TagGroupRate', tagGroup: 'BFL_Geometry_1s' }),
      Geo_Fw:    F('px', 1, { dataType: 'Float8', label: 'Collapsing frame half-width', expr: 'if({[.]Geo_rB} > 60, {[.]Geo_rB}, 60.0)', exec: 'EventDriven' }),
      Geo_Yf:    F('px', 1, { dataType: 'Float8', label: 'Frost line y in the drawing', expr: 'if({[.]Geo_Up}, round(if(446 - 0.12 * {[.]../Cooling/FLH_PV} < 288, 288, if(446 - 0.12 * {[.]../Cooling/FLH_PV} > 436, 436, 446 - 0.12 * {[.]../Cooling/FLH_PV})), 1), 406.0)', exec: 'TagGroupRate', tagGroup: 'BFL_Geometry_1s' }),
      Geo_Ys:    F('px', 1, { dataType: 'Float8', label: 'Frost line setpoint y in the drawing', expr: 'round(if(446 - 0.12 * {[.]../Cooling/FLH_SP} < 288, 288, if(446 - 0.12 * {[.]../Cooling/FLH_SP} > 436, 436, 446 - 0.12 * {[.]../Cooling/FLH_SP})), 1)', exec: 'TagGroupRate', tagGroup: 'BFL_Geometry_1s' }),
      Geo_N45:   F('px', 1, { dataType: 'Float8', label: 'Neck control point y (45 %)', expr: 'round({[.]Geo_Yf} + (446 - {[.]Geo_Yf}) * 0.45, 1)', exec: 'EventDriven' }),
      Geo_N20:   F('px', 1, { dataType: 'Float8', label: 'Neck control point y (20 %)', expr: 'round({[.]Geo_Yf} + (446 - {[.]Geo_Yf}) * 0.2, 1)', exec: 'EventDriven' }),
      Geo_Stroke: S({ label: 'Bubble outline colour', expr: 'if({[.]Break}, "#e5322d", if({[.]Geo_Up} && {[.]Stability_Pct} < 45, "#f2c230", if({[.]Geo_Up}, "#c9d6e2", "#666666")))', exec: 'TagGroupRate', tagGroup: 'BFL_Geometry_1s' }),
      Geo_LabelY: F('', 4, { dataType: 'Float8', label: 'Frost line label top (fraction of drawing height)', expr: 'round((if({[.]Geo_Yf} - 360 < -56, -56, {[.]Geo_Yf} - 360) + 332) / 760.0, 4)', exec: 'EventDriven' }),
      Path_Outline: S({ label: 'Bubble outline path (SVG d)', exec: 'EventDriven', expr:
        'if({[.]Geo_Up}, "M450 446 C450 " + {[.]Geo_N45} + " " + round(480 - {[.]Geo_rB}, 1) + " " + {[.]Geo_N20} + " " + round(480 - {[.]Geo_rB}, 1) + " " + {[.]Geo_Yf}' +
        ' + " L" + round(480 - {[.]Geo_rB}, 1) + " 190 L474 58 L486 58 L" + round(480 + {[.]Geo_rB}, 1) + " 190 L" + round(480 + {[.]Geo_rB}, 1) + " " + {[.]Geo_Yf}' +
        ' + " C" + round(480 + {[.]Geo_rB}, 1) + " " + {[.]Geo_N20} + " 510 " + {[.]Geo_N45} + " 510 446 Z", "M450 446 V190 M510 446 V190")' }),
      Path_Molten: S({ label: 'Molten zone path (SVG d)', exec: 'EventDriven', expr:
        'if({[.]Geo_Up}, "M450 446 C450 " + {[.]Geo_N45} + " " + round(480 - {[.]Geo_rB}, 1) + " " + {[.]Geo_N20} + " " + round(480 - {[.]Geo_rB}, 1) + " " + {[.]Geo_Yf}' +
        ' + " L" + round(480 + {[.]Geo_rB}, 1) + " " + {[.]Geo_Yf} + " C" + round(480 + {[.]Geo_rB}, 1) + " " + {[.]Geo_N20} + " 510 " + {[.]Geo_N45} + " 510 446 Z", "")' }),
      Path_Frost: S({ label: 'Frost line actual path (SVG d)', exec: 'EventDriven', expr:
        'if({[.]Geo_Up}, "M" + round(480 - {[.]Geo_rB}, 1) + " " + {[.]Geo_Yf} + " H" + round(480 + {[.]Geo_rB}, 1), "")' }),
      Path_FrostSp: S({ label: 'Frost line setpoint path (SVG d)', exec: 'EventDriven', expr:
        'if({[.]Geo_Up}, "M" + round(466 - {[.]Geo_rB}, 1) + " " + {[.]Geo_Ys} + " H" + round(494 + {[.]Geo_rB}, 1), "")' }),
      Path_Frame: S({ label: 'Collapsing frame path (SVG d)', exec: 'EventDriven', expr:
        '"M" + round(466 - {[.]Geo_Fw}, 1) + " 190 L462 58 M" + round(494 + {[.]Geo_Fw}, 1) + " 190 L498 58"' +
        ' + " M" + round(465.2 - 0.8 * {[.]Geo_Fw}, 1) + " 163.6 H" + round(477.2 - 0.8 * {[.]Geo_Fw}, 1) + " M" + round(494.8 + 0.8 * {[.]Geo_Fw}, 1) + " 163.6 H" + round(482.8 + 0.8 * {[.]Geo_Fw}, 1)' +
        ' + " M" + round(464.4 - 0.6 * {[.]Geo_Fw}, 1) + " 137.2 H" + round(476.4 - 0.6 * {[.]Geo_Fw}, 1) + " M" + round(495.6 + 0.6 * {[.]Geo_Fw}, 1) + " 137.2 H" + round(483.6 + 0.6 * {[.]Geo_Fw}, 1)' +
        ' + " M" + round(463.6 - 0.4 * {[.]Geo_Fw}, 1) + " 110.8 H" + round(475.6 - 0.4 * {[.]Geo_Fw}, 1) + " M" + round(496.4 + 0.4 * {[.]Geo_Fw}, 1) + " 110.8 H" + round(484.4 + 0.4 * {[.]Geo_Fw}, 1)' +
        ' + " M" + round(462.8 - 0.2 * {[.]Geo_Fw}, 1) + " 84.4 H" + round(474.8 - 0.2 * {[.]Geo_Fw}, 1) + " M" + round(497.2 + 0.2 * {[.]Geo_Fw}, 1) + " 84.4 H" + round(485.2 + 0.2 * {[.]Geo_Fw}, 1)' }),
      Path_Cage: S({ label: 'Calibration cage path (SVG d)', exec: 'EventDriven', expr:
        'if({[.]Geo_Up} && {[.]../Config/Has_Cage},' +
        ' "M" + round(456 - {[.]Geo_rB}, 1) + " 198 H" + round(477 - {[.]Geo_rB}, 1) + " M" + round(474 - {[.]Geo_rB}, 1) + " 198 a3 3 0 1 0 6 0 a3 3 0 1 0 -6 0 M" + round(483 + {[.]Geo_rB}, 1) + " 198 H" + round(504 + {[.]Geo_rB}, 1) + " M" + round(480 + {[.]Geo_rB}, 1) + " 198 a3 3 0 1 0 6 0 a3 3 0 1 0 -6 0"' +
        ' + " M" + round(456 - {[.]Geo_rB}, 1) + " 220 H" + round(477 - {[.]Geo_rB}, 1) + " M" + round(474 - {[.]Geo_rB}, 1) + " 220 a3 3 0 1 0 6 0 a3 3 0 1 0 -6 0 M" + round(483 + {[.]Geo_rB}, 1) + " 220 H" + round(504 + {[.]Geo_rB}, 1) + " M" + round(480 + {[.]Geo_rB}, 1) + " 220 a3 3 0 1 0 6 0 a3 3 0 1 0 -6 0"' +
        ' + " M" + round(456 - {[.]Geo_rB}, 1) + " 242 H" + round(477 - {[.]Geo_rB}, 1) + " M" + round(474 - {[.]Geo_rB}, 1) + " 242 a3 3 0 1 0 6 0 a3 3 0 1 0 -6 0 M" + round(483 + {[.]Geo_rB}, 1) + " 242 H" + round(504 + {[.]Geo_rB}, 1) + " M" + round(480 + {[.]Geo_rB}, 1) + " 242 a3 3 0 1 0 6 0 a3 3 0 1 0 -6 0"' +
        ' + " M" + round(456 - {[.]Geo_rB}, 1) + " 264 H" + round(477 - {[.]Geo_rB}, 1) + " M" + round(474 - {[.]Geo_rB}, 1) + " 264 a3 3 0 1 0 6 0 a3 3 0 1 0 -6 0 M" + round(483 + {[.]Geo_rB}, 1) + " 264 H" + round(504 + {[.]Geo_rB}, 1) + " M" + round(480 + {[.]Geo_rB}, 1) + " 264 a3 3 0 1 0 6 0 a3 3 0 1 0 -6 0", "")' })
    }
  };

  types.Gauge = {
    doc: 'Thickness gauge and profile control (OPTIFIL-type)',
    members: {
      Thickness_PV:   F('µm', 1, { label: 'Thickness (mean)', history: true, alarms: [
        { name: 'DevHigh', label: 'Thickness above tolerance', message: 'Check thickness control mode, haul-off speed and gauge status.', priority: 'Medium', mode: 'AboveSetpoint',
          setpoint: { ref: 'Thickness_SP', offset: 4 }, deadband: 0.5, delay: 10, enabled: ['/Status/State==4'] },
        { name: 'DevLow', label: 'Thickness below tolerance', message: 'Check thickness control mode, haul-off speed and gauge status.', priority: 'Medium', mode: 'BelowSetpoint',
          setpoint: { ref: 'Thickness_SP', offset: -4 }, deadband: 0.5, delay: 10, enabled: ['/Status/State==4'] }
      ] }),
      Thickness_SP:   F('µm', 1, { label: 'Thickness setpoint', history: true, writable: true, writeLevel: 1, min: 5, max: 250 }),
      TwoSigma_Pct:   F('%', 1, { label: 'Profile 2σ', history: true, alarms: [
        { name: 'High', label: 'Thickness profile 2σ above limit', message: 'Check profile control (air ring segments) and die centering.', priority: 'Medium', mode: 'AboveSetpoint',
          setpoint: { ref: 'TwoSigma_Limit', offset: 0 }, deadband: 0.3, delay: 20, enabled: ['/Status/State==4'] }
      ] }),
      TwoSigma_Limit: F('%', 1, { label: 'Profile 2σ limit', writable: true, writeLevel: 2, min: 1, max: 20 }),
      Min_um:         F('µm', 1, { label: 'Profile minimum', history: true }),
      Max_um:         F('µm', 1, { label: 'Profile maximum', history: true }),
      Profile_um:     { dataType: 'Float4Array', label: 'Thickness profile', engUnit: 'µm' },
      ProfileCtrl_Mode: I({ label: 'Profile control', writable: true, writeLevel: 1, enumLabels: { 0: 'Off', 1: 'Auto' } }),
      Density_kgm3:   F('kg/m³', 0, { label: 'Film density', writable: true, writeLevel: 3, min: 850, max: 1400 })
    }
  };

  types.HaulOff = {
    doc: 'Collapsing frame, layflat guides, oscillating (reversing) haul-off, nip and side gusset',
    members: {
      Speed_SP:       F('m/min', 1, { label: 'Haul-off speed setpoint', history: true, writable: true, writeLevel: 1, min: 0, maxRef: '/Config/MaxLineSpeed_mpm' }),
      Speed_PV:       F('m/min', 1, { label: 'Haul-off speed', history: true }),
      Mode:           I({ label: 'Speed control (thickness control)', writable: true, writeLevel: 1, enumLabels: { 0: 'Manual speed', 1: 'Auto thickness' } }),
      Nip_Cmd:        B({ label: 'Nip close', writable: true, writeLevel: 1 }),
      NipClosed:      B({ label: 'Nip closed' }),
      NipPressure_SP: F('bar', 1, { label: 'Nip pressure setpoint', writable: true, writeLevel: 2, min: 0.5, max: 6 }),
      NipPressure_PV: F('bar', 1, { label: 'Nip pressure' }),
      Oscillation_On: B({ label: 'Oscillation', writable: true, writeLevel: 1 }),
      Osc_Angle_PV:   F('°', 0, { label: 'Oscillation angle' }),
      Osc_Cycle_SP:   F('min', 1, { label: 'Oscillation cycle time', writable: true, writeLevel: 2, min: 1, max: 20 }),
      TurnBarAir_On:  B({ label: 'Air turning bars', writable: true, writeLevel: 1 }),
      Guide_Mode:     I({ label: 'Layflat guides', writable: true, writeLevel: 1, enumLabels: { 0: 'Manual', 1: 'Follow layflat' } }),
      GuideWidth_SP:  F('mm', 0, { label: 'Guide width setpoint', writable: true, writeLevel: 1, min: 200, maxRef: '/Config/MaxLayflat_mm' }),
      GuideWidth_PV:  F('mm', 0, { label: 'Guide width' }),
      Gusset_On:      B({ label: 'Side gusset boards in', writable: true, writeLevel: 2 }),
      GussetDepth_SP: F('mm', 0, { label: 'Side gusset depth setpoint', writable: true, writeLevel: 2, min: 0, max: 400 }),
      GussetDepth_PV: F('mm', 0, { label: 'Side gusset depth' })
    }
  };

  types.Treater = {
    doc: 'Corona treater',
    members: {
      On_Cmd:   B({ label: 'Treater on', writable: true, writeLevel: 1 }),
      Sides:    I({ label: 'Treated side', writable: true, writeLevel: 2, enumLabels: { 1: 'Outside', 2: 'Inside', 3: 'Both' } }),
      Power_SP: F('kW', 1, { label: 'Treater power setpoint', writable: true, writeLevel: 2, min: 0, max: 20 }),
      Power_PV: F('kW', 1, { label: 'Treater power', history: true }),
      Density_PV: F('W·min/m²', 0, { label: 'Treatment density (per side)' }),
      Exhaust_OK: B({ label: 'Ozone exhaust running', alarms: [
        { name: 'Exhaust', label: 'Treater ozone exhaust fault', message: 'Treater switched off. Check the ozone exhaust fan and duct.', priority: 'High', mode: 'Equal', setpoint: 0, delay: 2, enabled: ['On_Cmd', '/Config/Has_Treater'] }
      ] })
    }
  };

  types.Slitter = {
    doc: 'Slitter after the treater: edge trim knives open the tube into two webs (double wound) for Winder A and Winder B',
    members: {
      Slit_On:        B({ label: 'Slitting on (two webs to Winder A and B)', writable: true, writeLevel: 1 }),
      Webs:           I({ label: 'Webs to the winders', enumLabels: { 1: 'One web (single wound)', 2: 'Two webs (double wound)' } }),
      EdgeTrim_SP:    F('mm', 0, { label: 'Edge trim width setpoint', writable: true, writeLevel: 2, min: 0, max: 100 }),
      EdgeTrim_PV:    F('mm', 0, { label: 'Edge trim width' }),
      TrimSuction_OK: B({ label: 'Trim suction running', alarms: [
        { name: 'Suction', label: 'Trim suction fault', message: 'Edge trim is not removed. Check the trim suction fan and duct.', priority: 'Medium', mode: 'Equal', setpoint: 0, delay: 3, enabled: ['Slit_On', '/Config/Has_Slitter', '/Status/State==4'] }
      ] })
    }
  };

  types.WinderStation = {
    doc: 'One winding station (shaft / arm pair)',
    members: {
      State:         I({ label: 'Station state', enumLabels: { 0: 'Empty', 1: 'Core loaded', 2: 'Accelerating', 3: 'Winding', 4: 'Full roll', 5: 'Unloading' } }),
      RollDia_PV:    F('mm', 0, { label: 'Roll diameter' }),
      RollLength_PV: F('m', 0, { label: 'Roll length' })
    }
  };

  types.Winder = {
    doc: 'Two-station contact / gap / center winder with automatic roll change',
    members: {
      Speed_PV:       F('m/min', 1, { label: 'Winder speed' }),
      InUse:          B({ label: 'Web on this winder' }),
      Lanes:          I({ label: 'Rolls across (in-winder slitting: knives = rolls - 1)', writable: true, writeLevel: 2, min: 1, max: 8 }),
      LaneWidth_mm:   F('mm', 0, { label: 'Roll width (equal lanes)' }),
      ActiveStation:  I({ label: 'Active station' }),
      WindMode:       I({ label: 'Winding mode', writable: true, writeLevel: 2, enumLabels: { 0: 'Contact', 1: 'Gap', 2: 'Center' } }),
      RollLength_PV:  F('m', 0, { label: 'Roll length', history: true, alarms: [
        { name: 'Over', label: 'Roll length above target: roll change not done', message: 'Start the roll change or switch on automatic change at length.', priority: 'Low', mode: 'AboveSetpoint',
          setpoint: { ref: 'RollLength_SP', offset: 50 }, deadband: 10, delay: 5, enabled: ['/Status/State==4'] }
      ] }),
      RollLength_SP:  F('m', 0, { label: 'Roll length setpoint', writable: true, writeLevel: 1, min: 100, max: 50000 }),
      RollDia_PV:     F('mm', 0, { label: 'Roll diameter' }),
      RollWeight_PV:  F('kg', 0, { label: 'Roll weight (calculated)' }),
      TimeToChange_s: F('s', 0, { label: 'Time to roll change' }),
      Tension_SP:     F('N', 0, { label: 'Web tension setpoint', writable: true, writeLevel: 1, min: 20, max: 600 }),
      Taper_Pct:      F('%', 0, { label: 'Tension taper', writable: true, writeLevel: 2, min: 0, max: 60 }),
      TensionEff_SP:  F('N', 0, { label: 'Tension setpoint at current diameter' }),
      Tension_PV:     F('N', 0, { label: 'Web tension', history: true, alarms: [
        { name: 'DevHigh', label: 'Web tension high', message: 'Check tension setpoint, taper and dancer or load cell.', priority: 'Low', mode: 'AboveSetpoint',
          setpoint: { ref: 'TensionEff_SP', offset: 40 }, deadband: 5, delay: 5, enabled: ['/Status/State==4'] }
      ] }),
      Contact_Pct:    F('%', 0, { label: 'Contact pressure setpoint', writable: true, writeLevel: 1, min: 0, max: 100 }),
      Contact_PV:     F('%', 0, { label: 'Contact pressure' }),
      Gap_SP:         F('mm', 1, { label: 'Winding gap setpoint', writable: true, writeLevel: 2, min: 0.5, max: 10 }),
      Gap_PV:         F('mm', 1, { label: 'Winding gap' }),
      CoreID_mm:      I({ engUnit: 'mm', label: 'Core inner diameter', writable: true, writeLevel: 2, min: 76, max: 203 }),
      CoreOD_mm:      I({ engUnit: 'mm', label: 'Core outer diameter', writable: true, writeLevel: 2, min: 80, max: 230 }),
      CoreLength_mm:  I({ engUnit: 'mm', label: 'Core length', writable: true, writeLevel: 2, min: 500, max: 4000 }),
      CoreType:       S({ label: 'Core type', writable: true, writeLevel: 2 }),
      CoreMagazine:   I({ label: 'Cores in magazine', writable: true, writeLevel: 1, min: 0, max: 20, alarms: [
        { name: 'Low', label: 'Core magazine low', message: 'Refill the core magazine and confirm with "Magazine refilled".', priority: 'Medium', mode: 'BelowSetpoint', setpoint: 2, deadband: 0, delay: 0, enabled: ['/Status/State==4'] }
      ] }),
      Seq_Step:       I({ label: 'Roll change step', enumLabels: { 0: 'Winding', 1: 'Accelerate new core', 2: 'Move to transfer position', 3: 'Cut and transfer', 4: 'Wind-on new core', 5: 'Unload full roll', 6: 'Load new core' } }),
      Seq_Auto:       B({ label: 'Automatic roll change at length', writable: true, writeLevel: 1 }),
      RollChange_Cmd: B({ label: 'Roll change', writable: true, writeLevel: 1 }),
      RollCounter:    I({ label: 'Roll counter (since reset)' }),
      RollChange_Count: I({ label: 'Roll changes since PLC start (PLC counts each cut; trigger for the roll log)' }),
      Roll_No:        I({ label: 'Current roll number (written by the gateway roll-change script)', history: true }),
      Batch_No:       S({ label: 'Current roll batch number (written by the gateway roll-change script)' }),
      CounterReset_Cmd: B({ label: 'Roll counter reset', writable: true, writeLevel: 2 }),
      LastRoll_m:     F('m', 0, { label: 'Last roll length' }),
      LastRoll_Dia_mm: F('mm', 0, { label: 'Last roll diameter' }),
      LastRoll_kg:    F('kg', 0, { label: 'Last roll weight' }),
      Station: { udt: 'WinderStation', count: 2 }
    }
  };

  /* --------------------------------------------------------- instantiate -- */

  function subst(text, params) {
    return String(text).replace(/\{(\w+)\}/g, function (m, k) { return params[k] != null ? params[k] : m; });
  }

  /** Resolve a relative path used in alarm refs and conditions. */
  function resolve(rel, instBase, lineRoot) {
    if (rel.charAt(0) === '/') return lineRoot + rel;
    var parts = instBase.split('/');
    var segs = rel.split('/');
    while (segs[0] === '..') { parts.pop(); segs.shift(); }
    return parts.concat(segs).join('/');
  }

  function parseCond(c, base, root) {
    var m = /^(.+?)(==|!=|>=|<=|>|<)(.+)$/.exec(c);
    if (!m) return { path: resolve(c, base, root), op: 'truthy' };
    return { path: resolve(m[1], base, root), op: m[2], val: Number(m[3]) };
  }

  function instantiate(base, typeName, params, root) {
    var type = types[typeName];
    if (!type) throw new Error('Unknown UDT ' + typeName);
    Object.keys(type.members).forEach(function (name) {
      var m = type.members[name];
      if (m.udt) {
        if (m.count) {
          for (var i = 1; i <= m.count; i++) {
            instantiate(base + '/' + name + i, m.udt,
              mix(mix({}, params), { Index: i, Display: params.Display + ' ' + name.toLowerCase() + ' ' + i }), root);
          }
        } else {
          var sub = params;
          if (name === 'Dosing' && params.Id) sub = mix(mix({}, params), { Group: 'Dosing ' + params.Id, Display: 'Dosing ' + params.Id });
          if (name === 'Conveying' && params.Id) sub = mix(mix({}, params), { Group: 'Conveying ' + params.Id, Display: 'Conveying ' + params.Id });
          if (m.tag && params.Id) sub = mix(mix({}, params), { Display: 'Extruder ' + params.Id + ' ' + m.tag, Tag: m.tag });
          instantiate(base + '/' + name, m.udt, sub, root);
        }
        return;
      }
      var def = mix({}, m);
      def.udt = typeName; def.member = name;
      if (def.maxRef) def.maxRef = resolve(def.maxRef, base, root);
      if (def.alarms) {
        def.alarms = def.alarms.map(function (a) {
          var ac = mix({}, a);
          ac.label = subst(a.label, params);
          ac.display = params.Display;
          ac.group = params.Group || params.Display;
          ac.message = a.message ? subst(a.message, params) : '';
          if (a.setpoint && typeof a.setpoint === 'object') {
            ac.setpoint = { path: resolve(a.setpoint.ref, base, root), offset: a.setpoint.offset || 0 };
          }
          ac.enabled = (a.enabled || []).map(function (c) { return parseCond(c, base, root); });
          return ac;
        });
      }
      T.define(base + '/' + name, def);
    });
  }

  /* ---------------------------------------------------------- line schema -- */

  var Schema = {
    MAX: MAX,
    EXTRUDER_IDS: EXTRUDER_IDS,
    BATCH_FORMAT: BATCH_FORMAT,
    types: types,

    /** Create the complete tag tree of one blown film line under `root`. */
    create: function (root) {
      instantiate(root + '/Config', 'LineConfig', { Display: 'Line configuration', Group: 'Line' }, root);
      instantiate(root + '/Status', 'LineStatus', { Display: 'Line', Group: 'Line' }, root);
      instantiate(root + '/Order', 'Order', { Display: 'Order', Group: 'Order' }, root);
      EXTRUDER_IDS.forEach(function (id) {
        instantiate(root + '/Extruder' + id, 'Extruder', { Display: 'Extruder ' + id, Group: 'Extruder ' + id, Id: id }, root);
      });
      instantiate(root + '/Die', 'Die', { Display: 'Die', Group: 'Die' }, root);
      instantiate(root + '/Cooling', 'Cooling', { Display: 'Cooling', Group: 'Cooling' }, root);
      instantiate(root + '/Bubble', 'Bubble', { Display: 'Bubble', Group: 'Bubble' }, root);
      instantiate(root + '/Gauge', 'Gauge', { Display: 'Thickness', Group: 'Thickness' }, root);
      instantiate(root + '/HaulOff', 'HaulOff', { Display: 'Haul-off', Group: 'Haul-off' }, root);
      instantiate(root + '/Treater', 'Treater', { Display: 'Treater', Group: 'Treater' }, root);
      instantiate(root + '/Slitter', 'Slitter', { Display: 'Slitter', Group: 'Slitter' }, root);
      instantiate(root + '/Winder', 'Winder', { Display: 'Winder A', Group: 'Winder A' }, root);
      instantiate(root + '/WinderB', 'Winder', { Display: 'Winder B', Group: 'Winder B' }, root);
    },

    /** Installed extruder ids, read from the configuration tags. */
    installedExtruders: function (root) {
      return EXTRUDER_IDS.filter(function (id) { return T.value(root + '/Extruder' + id + '/Config/Installed', false); });
    }
  };

  HMI.UDT = { types: types, instantiate: instantiate };
  HMI.Schema = Schema;
})(window);
