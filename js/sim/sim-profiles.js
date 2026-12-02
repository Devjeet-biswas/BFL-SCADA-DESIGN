/* =============================================================================
 * sim-profiles.js  -  Simulated line configurations (what the PLC would report)
 *
 * ASSUMPTION: these lines are invented for simulation. Extruder sizes come from
 * the published W&H range (50 to 135 mm, 30 D); everything else (materials,
 * setpoints, die sizes for 3/7/9/11 layers) is our assumption. BFL-05 follows
 * the published K 2013 VAREX II demo (5 layers, 406 mm die, about 1,000 kg/h,
 * 40 µm collation shrink, about 2,100 mm layflat). See RESEARCH.md.
 * ========================================================================== */
(function (g) {
  'use strict';
  var SIM = g.SIM = g.SIM || {};

  var MAX_RPM = { 50: 160, 60: 150, 70: 140, 90: 120, 105: 110, 120: 100, 135: 90 };

  // Barrel temperature profiles by material class (feed -> head), °C. ASSUMPTION.
  var ZONE_TEMPS = {
    PE:   [175, 190, 200, 205, 210, 210, 210, 210],
    TIE:  [180, 200, 210, 215, 220, 220, 220, 220],
    PA:   [220, 235, 245, 250, 250, 250, 250, 250],
    EVOH: [190, 205, 215, 220, 225, 225, 225, 225]
  };

  function ext(id, dia, layer, cls, thr, comps) {
    return {
      id: id, dia: dia, ld: 30, layer: layer, cls: cls, throughput: thr,
      zones: dia >= 120 ? 7 : dia >= 90 ? 6 : 5,
      maxRpm: MAX_RPM[dia],
      motor_kW: Math.round(0.018 * dia * dia),
      kgPerRpm: 1.5 * Math.pow(dia / 60, 2.2) * (cls === 'PA' || cls === 'EVOH' ? 1.15 : 1),
      comps: comps
    };
  }
  function c(material, ratio, convOff) { return { material: material, ratio: ratio, convOff: !!convOff }; }

  SIM.Profiles = {
    'BFL-03': {
      title: '3 extruders, 3-layer PE liner',
      line: { name: 'Blown film line 3-layer', machineNo: 'SIM-0301', die: 300, dieZones: 6, dieTemp: 210,
        maxOutput: 550, maxSpeed: 200, maxLayflat: 2000, winder: 'Contact/gap/center winder', stations: 2, maxDia: 1200,
        ibc: true, cage: true, gauge: true, treater: true, sectors: 72, density: 925, gusset: true },
      recipe: { order: 'ORD-31042', product: 'Industrial liner 50 µm', recipe: 'R03-LINER-050', target: 60000,
        thickness: 50, layflat: 1500, flh: 700, blower: 70, airTemp: 12, ibc: 50, rollLength: 3000, tension: 140,
        contact: 40, treater: 0, twoSigmaLimit: 6, gusset: 150 },
      extruders: [
        ext('A', 60, 1, 'PE', 105, [c('LLDPE C4', 75), c('LDPE', 22), c('Antiblock MB', 3)]),
        ext('B', 90, 2, 'PE', 240, [c('LLDPE C6', 60), c('HDPE', 25), c('PCR-PE', 15)]),
        ext('C', 60, 3, 'PE', 105, [c('mLLDPE', 85), c('LDPE', 12), c('Slip MB', 3)])
      ]
    },
    'BFL-05': {
      title: '5 extruders, 5-layer collation shrink (K 2013 reference)',
      line: { name: 'Blown film line 5-layer', machineNo: 'SIM-0502', die: 406, dieZones: 8, dieTemp: 210,
        maxOutput: 1200, maxSpeed: 300, maxLayflat: 3000, winder: 'Contact/gap/center winder', stations: 2, maxDia: 1500,
        ibc: true, cage: true, gauge: true, treater: true, sectors: 72, density: 922 },
      recipe: { order: 'ORD-50817', product: 'Collation shrink 40 µm', recipe: 'R05-COLL-040', target: 120000,
        thickness: 40, layflat: 2100, flh: 1000, blower: 85, airTemp: 12, ibc: 55, rollLength: 6000, tension: 160,
        contact: 35, treater: 0, twoSigmaLimit: 6 },
      extruders: [
        ext('A', 60, 1, 'PE', 150, [c('mLLDPE', 80), c('LDPE', 17), c('Antiblock MB', 3)]),
        ext('B', 70, 2, 'PE', 200, [c('LLDPE C6', 87), c('Masterbatch white', 6), c('Slip additive', 2), c('Antiblock', 3), c('PPA', 0, true), c('UV stabilizer', 2)]),
        ext('C', 105, 3, 'PE', 300, [c('LDPE', 65), c('LLDPE C4', 35)]),
        ext('D', 70, 4, 'PE', 200, [c('LDPE', 70), c('LLDPE C4', 30)]),
        ext('E', 60, 5, 'PE', 150, [c('mLLDPE', 80), c('LDPE', 17), c('Slip MB', 3)])
      ]
    },
    'BFL-05A': {
      title: '5 extruders, 5-layer agricultural film',
      line: { name: 'Blown film line 5-layer agri', machineNo: 'SIM-0506', die: 500, dieZones: 10, dieTemp: 205,
        maxOutput: 1100, maxSpeed: 150, maxLayflat: 3200, winder: 'Contact/gap/center winder', stations: 2, maxDia: 1500,
        ibc: true, cage: true, gauge: true, treater: false, sectors: 72, density: 928 },
      recipe: { order: 'ORD-60311', product: 'Greenhouse film 150 µm, UV stabilized', recipe: 'R05A-AGRI-150', target: 30000,
        thickness: 150, layflat: 2600, flh: 900, blower: 80, airTemp: 12, ibc: 55, rollLength: 1000, tension: 260,
        contact: 50, treater: 0, twoSigmaLimit: 8 },
      extruders: [
        ext('A', 70, 1, 'PE', 150, [c('LLDPE C4', 75), c('EVA 18% VA', 20), c('UV stabilizer MB', 5)]),
        ext('B', 90, 2, 'PE', 250, [c('LDPE', 60), c('LLDPE C4', 37), c('UV stabilizer MB', 3)]),
        ext('C', 90, 3, 'PE', 250, [c('LLDPE C6', 70), c('LDPE', 27), c('IR additive MB', 3)]),
        ext('D', 70, 4, 'PE', 150, [c('EVA 18% VA', 60), c('LLDPE C4', 37), c('Anti-fog MB', 3)]),
        ext('E', 60, 5, 'PE', 100, [c('mLLDPE', 90), c('UV stabilizer MB', 10)])
      ]
    },
    'BFL-07': {
      title: '7 extruders, 7-layer PA/EVOH barrier',
      line: { name: 'Blown film line 7-layer', machineNo: 'SIM-0703', die: 450, dieZones: 8, dieTemp: 235,
        maxOutput: 800, maxSpeed: 200, maxLayflat: 2600, winder: 'Contact/gap/center winder', stations: 2, maxDia: 1200,
        ibc: true, cage: true, gauge: true, treater: true, sectors: 72, density: 990 },
      recipe: { order: 'ORD-70233', product: 'Barrier film PA/EVOH 80 µm', recipe: 'R07-BAR-080', target: 40000,
        thickness: 80, layflat: 1800, flh: 750, blower: 70, airTemp: 12, ibc: 50, rollLength: 2000, tension: 180,
        contact: 45, treater: 3.5, twoSigmaLimit: 7 },
      extruders: [
        ext('A', 70, 1, 'PE', 160, [c('LLDPE C6', 70), c('LDPE', 27), c('Antiblock MB', 3)]),
        ext('B', 50, 2, 'TIE', 40, [c('Tie resin (PE-g-MAH)', 100)]),
        ext('C', 50, 3, 'PA', 60, [c('PA6', 100)]),
        ext('D', 50, 4, 'EVOH', 50, [c('EVOH 32 mol%', 100)]),
        ext('E', 50, 5, 'PA', 60, [c('PA6', 100)]),
        ext('F', 50, 6, 'TIE', 40, [c('Tie resin (PE-g-MAH)', 100)]),
        ext('G', 90, 7, 'PE', 240, [c('mLLDPE', 60), c('LDPE', 40)])
      ]
    },
    'BFL-09': {
      title: '9 extruders, 9-layer high-barrier lidding',
      line: { name: 'Blown film line 9-layer', machineNo: 'SIM-0904', die: 500, dieZones: 10, dieTemp: 235,
        maxOutput: 900, maxSpeed: 200, maxLayflat: 3000, winder: 'Contact/gap/center winder', stations: 2, maxDia: 1200,
        ibc: true, cage: true, gauge: true, treater: true, sectors: 72, density: 980 },
      recipe: { order: 'ORD-90415', product: 'High-barrier lidding film 55 µm', recipe: 'R09-LID-055', target: 50000,
        thickness: 55, layflat: 2600, flh: 750, blower: 75, airTemp: 12, ibc: 55, rollLength: 3000, tension: 170,
        contact: 40, treater: 4, twoSigmaLimit: 7 },
      extruders: [
        ext('A', 70, 1, 'PE', 150, [c('LLDPE C6', 75), c('LDPE', 22), c('Antiblock MB', 3)]),
        ext('B', 50, 2, 'PE', 80, [c('LLDPE C4', 80), c('LDPE', 20)]),
        ext('C', 50, 3, 'TIE', 35, [c('Tie resin (PE-g-MAH)', 100)]),
        ext('D', 50, 4, 'PA', 55, [c('PA6', 100)]),
        ext('E', 50, 5, 'EVOH', 45, [c('EVOH 32 mol%', 100)]),
        ext('F', 50, 6, 'PA', 55, [c('PA6', 100)]),
        ext('G', 50, 7, 'TIE', 35, [c('Tie resin (PE-g-MAH)', 100)]),
        ext('H', 50, 8, 'PE', 80, [c('LLDPE C4', 80), c('LDPE', 20)]),
        ext('I', 70, 9, 'PE', 150, [c('mLLDPE', 85), c('LDPE', 12), c('Slip MB', 3)])
      ]
    },
    'BFL-11': {
      title: '11 extruders, 11-layer barrier',
      line: { name: 'Blown film line 11-layer', machineNo: 'SIM-1105', die: 600, dieZones: 12, dieTemp: 235,
        maxOutput: 1100, maxSpeed: 250, maxLayflat: 3600, winder: 'Contact/gap/center winder', stations: 2, maxDia: 1500,
        ibc: true, cage: true, gauge: true, treater: true, sectors: 72, density: 985 },
      recipe: { order: 'ORD-11087', product: '11-layer barrier film 70 µm', recipe: 'R11-BAR-070', target: 60000,
        thickness: 70, layflat: 3000, flh: 900, blower: 80, airTemp: 12, ibc: 55, rollLength: 2500, tension: 200,
        contact: 45, treater: 4, twoSigmaLimit: 7 },
      extruders: [
        ext('A', 90, 1, 'PE', 200, [c('LLDPE C6', 70), c('LDPE', 27), c('Antiblock MB', 3)]),
        ext('B', 60, 2, 'PE', 100, [c('LLDPE C4', 80), c('LDPE', 20)]),
        ext('C', 50, 3, 'TIE', 30, [c('Tie resin (PE-g-MAH)', 100)]),
        ext('D', 50, 4, 'PA', 45, [c('PA6', 100)]),
        ext('E', 50, 5, 'PA', 45, [c('PA6/66', 100)]),
        ext('F', 50, 6, 'EVOH', 50, [c('EVOH 38 mol%', 100)]),
        ext('G', 50, 7, 'PA', 45, [c('PA6/66', 100)]),
        ext('H', 50, 8, 'PA', 45, [c('PA6', 100)]),
        ext('I', 50, 9, 'TIE', 30, [c('Tie resin (PE-g-MAH)', 100)]),
        ext('J', 60, 10, 'PE', 100, [c('LLDPE C4', 80), c('LDPE', 20)]),
        ext('K', 90, 11, 'PE', 200, [c('mLLDPE', 85), c('LDPE', 12), c('Slip MB', 3)])
      ]
    }
  };

  SIM.ZONE_TEMPS = ZONE_TEMPS;

  /* Which machine each simulated PLC (line) represents at start-up. ASSUMPTION.
   * warm = running in production, false = cold and switched off. */
  SIM.LineSetup = {
    Line01: { profile: 'BFL-07', warm: true },
    Line02: { profile: 'BFL-05', warm: true },
    Line03: { profile: 'BFL-09', warm: true },
    Line04: { profile: 'BFL-11', warm: true },
    Line05: { profile: 'BFL-03', warm: true },
    Line06: { profile: 'BFL-05A', warm: false }
  };
})(window);
