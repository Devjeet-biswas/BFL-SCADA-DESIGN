/* =============================================================================
 * recipes.js  -  Recipe store, compatibility check, compare, load, save, change log
 *
 * This is the database layer of the reference HMI, not a tag provider.
 * Ignition: PostgreSQL tables  recipe, recipe_value, recipe_log  (INGSOL stack),
 * read with Named Queries (query bindings) and written by a gateway script
 * (system.util.sendRequest -> message handler) that checks the security level
 * and writes the tags with system.tag.writeBlocking. See IGNITION-MAPPING.md.
 *
 * Recipe record:
 *   { id, name, product, line, note, version, created, createdBy, modified, modifiedBy,
 *     sig: { layers, ext: [{ id, layer }] },          compatibility signature
 *     structure: [{ id, layer, pct, cls }],           layer ratios (share of output)
 *     values: { 'ExtruderA/Zone1/Temp_SP': 175, ... } line-relative tag paths }
 * A recipe applies only to a line whose installed extruders and layers match `sig`.
 * Storage: localStorage (per browser) with an in-memory fallback.
 * ========================================================================== */
(function (g) {
  'use strict';
  var HMI = g.HMI, T = HMI.Tags;
  var KEY = 'bfl.recipes.v1';
  var LOAD_LEVEL = 2, SAVE_LEVEL = 2, DELETE_LEVEL = 3;
  var db = { recipes: [], log: [], seq: 1 };
  var listeners = [];

  try { var raw = g.localStorage && g.localStorage.getItem(KEY); if (raw) db = JSON.parse(raw); } catch (e) { /* no storage */ }
  db.recipes = db.recipes || []; db.log = db.log || []; db.seq = db.seq || 1;

  function persist() {
    try { g.localStorage.setItem(KEY, JSON.stringify(db)); } catch (e) { /* storage unavailable: keep in memory */ }
    listeners.forEach(function (cb) { try { cb(); } catch (e) { /* ignore */ } });
  }
  function user() { return HMI.Security.user().display; }
  function lineOf(root) { return root.split('/').pop(); }

  /* ------------------------------------------------ recipe parameters --- */
  /** Parameter list for a line, from its configuration (installed equipment only).
   *  pv: actual value path, tol: {abs} or {pct} for the actual-value check. */
  function params(root) {
    var v = function (rel, d) { return T.value(root + '/' + rel, d); };
    var out = [];
    var add = function (group, rel, pv, tol, auto) { if (T.get(root + '/' + rel)) out.push({ group: group, rel: rel, pv: pv || null, tol: tol || null, auto: auto || null }); };
    add('Line', 'Status/Output_SP', 'Status/Output_PV', { pct: 2 });
    add('Line', 'HaulOff/Speed_SP', 'HaulOff/Speed_PV', { pct: 2 }, 'HaulOff/Mode');
    add('Line', 'Gauge/Thickness_SP', 'Gauge/Thickness_PV', { pct: 3 });
    add('Line', 'Bubble/Layflat_SP', 'Bubble/Layflat_PV', { pct: 1.5 });
    add('Line', 'Cooling/FLH_SP', 'Cooling/FLH_PV', { pct: 10 });
    add('Line', 'Gauge/TwoSigma_Limit');
    add('Cooling', 'Cooling/Blower_SP', 'Cooling/Blower_PV', { abs: 3 }, 'Cooling/FLH_Mode');
    add('Cooling', 'Cooling/AirTemp_SP', 'Cooling/AirTemp_PV', { abs: 1.5 });
    add('Cooling', 'Cooling/LipGap_SP', 'Cooling/LipGap_PV', { abs: 0.1 });
    if (v('Config/Has_IBC')) {
      add('Cooling', 'Cooling/IBC_In_SP', 'Cooling/IBC_In_PV', { abs: 5 }, 'Bubble/WidthCtrl_Mode');
      add('Cooling', 'Cooling/IBC_Out_SP', 'Cooling/IBC_Out_PV', { abs: 5 }, 'Bubble/WidthCtrl_Mode');
    }
    for (var d = 1; d <= HMI.Schema.MAX.DIE_ZONES; d++) {
      if (v('Die/Zone' + d + '/Installed')) add('Die', 'Die/Zone' + d + '/Temp_SP', 'Die/Zone' + d + '/Temp_PV', { abs: 3 });
    }
    HMI.Schema.installedExtruders(root).forEach(function (id) {
      var E = 'Extruder' + id, grp = 'Extruder ' + id;
      add(grp, E + '/Throughput_SP', E + '/Throughput_PV', { pct: 3 });
      for (var z = 1; z <= HMI.Schema.MAX.ZONES; z++) {
        if (v(E + '/Zone' + z + '/Installed')) add(grp, E + '/Zone' + z + '/Temp_SP', E + '/Zone' + z + '/Temp_PV', { abs: 3 });
      }
      for (var c = 1; c <= HMI.Schema.MAX.COMPONENTS; c++) {
        if (!v(E + '/Dosing/Comp' + c + '/Installed')) continue;
        add(grp, E + '/Dosing/Comp' + c + '/Material');
        add(grp, E + '/Dosing/Comp' + c + '/Ratio_SP', E + '/Dosing/Comp' + c + '/Ratio_PV', { abs: 1 });
      }
    });
    add('Haul-off', 'HaulOff/NipPressure_SP', 'HaulOff/NipPressure_PV', { abs: 0.3 });
    if (v('Config/Has_Oscillation')) add('Haul-off', 'HaulOff/Osc_Cycle_SP');
    if (v('Config/Has_Gusset')) add('Haul-off', 'HaulOff/GussetDepth_SP', 'HaulOff/GussetDepth_PV', { abs: 5 });
    if (v('Config/Has_Treater')) {
      add('Treater', 'Treater/On_Cmd');
      add('Treater', 'Treater/Sides');
      add('Treater', 'Treater/Power_SP', 'Treater/Power_PV', { abs: 0.3 });
    }
    add('Winder', 'Winder/RollLength_SP');
    add('Winder', 'Winder/Tension_SP');
    add('Winder', 'Winder/Taper_Pct');
    add('Winder', 'Winder/WindMode');
    add('Winder', 'Winder/Contact_Pct', 'Winder/Contact_PV', { abs: 3 });
    add('Winder', 'Winder/Gap_SP');
    add('Winder', 'Winder/CoreID_mm');
    add('Winder', 'Winder/CoreLength_mm');
    add('Winder', 'Winder/CoreType');
    return out;
  }

  function signature(root) {
    var ext = HMI.Schema.installedExtruders(root).map(function (id) {
      return { id: id, layer: T.value(root + '/Extruder' + id + '/Config/Layer') };
    });
    return { layers: T.value(root + '/Config/LayerCount'), ext: ext };
  }

  function structure(root) {
    var ids = HMI.Schema.installedExtruders(root);
    var tot = ids.reduce(function (a, id) { return a + T.value(root + '/Extruder' + id + '/Throughput_SP', 0); }, 0) || 1;
    return ids.map(function (id) {
      var E = root + '/Extruder' + id;
      return { id: id, layer: T.value(E + '/Config/Layer'), cls: T.value(E + '/Config/Material'),
               pct: Math.round(T.value(E + '/Throughput_SP', 0) / tot * 1000) / 10 };
    }).sort(function (a, b) { return a.layer - b.layer; });
  }

  function capture(root) {
    var vals = {};
    params(root).forEach(function (pm) { vals[pm.rel] = T.value(root + '/' + pm.rel); });
    return vals;
  }

  function equal(a, b, dec) {
    if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < (dec != null ? 0.5 * Math.pow(10, -dec) : 1e-6);
    return a === b;
  }

  /* ---------------------------------------------------------- the API --- */
  var R = HMI.Recipes = {
    LOAD_LEVEL: LOAD_LEVEL, SAVE_LEVEL: SAVE_LEVEL, DELETE_LEVEL: DELETE_LEVEL,
    params: params, signature: signature,
    onChange: function (cb) { listeners.push(cb); return function () { var i = listeners.indexOf(cb); if (i >= 0) listeners.splice(i, 1); }; },

    /** Recipes stored for a line (scope 'line') or for all lines (scope 'all'). */
    list: function (lineId, scope) {
      return db.recipes.filter(function (r) { return scope === 'all' || r.line === lineId; })
        .sort(function (a, b) { return a.name < b.name ? -1 : a.name > b.name ? 1 : 0; });
    },
    get: function (id) { for (var i = 0; i < db.recipes.length; i++) if (db.recipes[i].id === id) return db.recipes[i]; return null; },
    byName: function (name, lineId) {
      var hit = null;
      db.recipes.forEach(function (r) { if (r.name === name && (!hit || r.line === lineId)) hit = r; });
      return hit;
    },
    log: function (lineId) { return db.log.filter(function (e) { return !lineId || e.line === lineId; }); },

    /** Compatibility with the line's installed extruders and layers. */
    compatible: function (root, rec) {
      var s = signature(root), r = rec.sig;
      if (s.layers !== r.layers) return { ok: false, reason: 'Recipe has ' + r.layers + ' layers, line has ' + s.layers };
      var a = s.ext.map(function (e) { return e.id + e.layer; }).sort().join(','), b = r.ext.map(function (e) { return e.id + e.layer; }).sort().join(',');
      if (s.ext.map(function (e) { return e.id; }).sort().join('') !== r.ext.map(function (e) { return e.id; }).sort().join('')) {
        return { ok: false, reason: 'Recipe extruders ' + r.ext.map(function (e) { return e.id; }).join('') + ', line extruders ' + s.ext.map(function (e) { return e.id; }).join('') };
      }
      if (a !== b) return { ok: false, reason: 'Extruder to layer assignment differs' };
      return { ok: true, reason: 'Matches installed extruders and layers' };
    },

    /** Compare a recipe with the line: recipe value, line setpoint, actual value. */
    compare: function (root, rec) {
      var list = params(root), seen = {}, rows = [];
      list.forEach(function (pm) {
        seen[pm.rel] = true;
        var t = T.get(root + '/' + pm.rel), rv = rec.values[pm.rel];
        var sp = t.value, pv = pm.pv ? T.value(root + '/' + pm.pv) : null;
        var auto = pm.auto ? T.value(root + '/' + pm.auto) === 1 : false;
        var spDiff = rv !== undefined && !auto && !equal(rv, sp, t.decimals);
        var pvDev = false;
        if (pm.pv && !auto && typeof rv === 'number' && typeof pv === 'number') {
          var lim = pm.tol.abs != null ? pm.tol.abs : Math.abs(rv) * pm.tol.pct / 100;
          pvDev = Math.abs(pv - rv) > lim;
        }
        rows.push({ group: pm.group, rel: pm.rel, pvRel: pm.pv, label: t.label, recipe: rv, sp: sp, pv: pv, auto: auto, dec: t.decimals, unit: t.engUnit, enumLabels: t.enumLabels,
                    missing: rv === undefined, spDiff: spDiff, pvDev: pvDev, tol: pm.tol });
      });
      Object.keys(rec.values).forEach(function (rel) {
        if (!seen[rel]) rows.push({ group: 'Not on this line', rel: rel, label: rel, recipe: rec.values[rel], sp: null, pv: null, extra: true, spDiff: false, pvDev: false });
      });
      return rows;
    },

    /** Load to line. Gateway script in Ignition (level check, then writeBlocking). */
    load: function (root, id) {
      var rec = R.get(id);
      if (!rec) return { ok: false, msg: 'Recipe not found' };
      if (!HMI.Security.canWrite(LOAD_LEVEL)) return { ok: false, msg: 'Loading a recipe requires user level ' + LOAD_LEVEL + ' (' + HMI.Security.levelName(LOAD_LEVEL) + ')' };
      var c = R.compatible(root, rec);
      if (!c.ok) return { ok: false, msg: 'Not compatible: ' + c.reason };
      var changed = [];
      T.batch(function () {
        R.compare(root, rec).forEach(function (row) {
          if (row.extra || row.missing || row.auto || !row.spDiff) return;
          T.set(root + '/' + row.rel, row.recipe);
          HMI.Security.audit('Recipe load', root + '/' + row.rel, row.sp, row.recipe);
          changed.push(row.rel + ': ' + T.fmtNum(row.sp, 2) + ' -> ' + T.fmtNum(row.recipe, 2));
        });
        T.set(root + '/Order/Recipe', rec.name);
        T.set(root + '/Order/Product', rec.product);
      });
      R.addLog(lineOf(root), rec.name, 'Loaded to line', changed.length + ' setpoints changed' + (changed.length ? ': ' + changed.slice(0, 6).join('; ') + (changed.length > 6 ? '; ...' : '') : ''));
      persist();
      return { ok: true, changed: changed };
    },

    /** Save the line's current setpoints as a new recipe. */
    saveNew: function (root, name, product, note) {
      if (!HMI.Security.canWrite(SAVE_LEVEL)) return { ok: false, msg: 'Saving a recipe requires user level ' + SAVE_LEVEL + ' (' + HMI.Security.levelName(SAVE_LEVEL) + ')' };
      name = String(name || '').trim(); product = String(product || '').trim();
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{2,31}$/.test(name)) return { ok: false, msg: 'Name: 3 to 32 characters, letters, digits, . _ - only' };
      if (!product) return { ok: false, msg: 'Enter a product description' };
      var line = lineOf(root);
      if (db.recipes.some(function (r) { return r.name === name && r.line === line; })) return { ok: false, msg: 'A recipe named ' + name + ' already exists on ' + line };
      var now = Date.now(), u = user();
      var rec = { id: 'R' + (db.seq++), name: name, product: product, line: line, note: note || '', version: 1,
                  created: now, createdBy: u, modified: now, modifiedBy: u,
                  sig: signature(root), structure: structure(root), values: capture(root) };
      db.recipes.push(rec);
      R.addLog(line, name, 'Saved as new recipe', Object.keys(rec.values).length + ' setpoints from the line; product "' + product + '"');
      persist();
      return { ok: true, rec: rec };
    },

    remove: function (id) {
      if (!HMI.Security.canWrite(DELETE_LEVEL)) return { ok: false, msg: 'Deleting a recipe requires user level ' + DELETE_LEVEL + ' (' + HMI.Security.levelName(DELETE_LEVEL) + ')' };
      var rec = R.get(id); if (!rec) return { ok: false, msg: 'Recipe not found' };
      db.recipes.splice(db.recipes.indexOf(rec), 1);
      R.addLog(rec.line, rec.name, 'Deleted', 'Recipe ' + rec.name + ' (version ' + rec.version + ') deleted');
      persist();
      return { ok: true };
    },

    addLog: function (line, recipe, action, what, who) {
      db.log.unshift({ ts: Date.now(), user: who || user(), line: line, recipe: recipe, action: action, what: what });
      if (db.log.length > 500) db.log.length = 500;
    },

    /** Seed recipes for a line from its running setpoints (first start only). */
    seed: function (root) {
      var line = lineOf(root);
      if (db.recipes.some(function (r) { return r.line === line && R.compatible(root, r).ok; })) return;
      var taken = function (n) { return db.recipes.some(function (r) { return r.line === line && r.name === n; }); };
      var name = T.value(root + '/Order/Recipe'), product = T.value(root + '/Order/Product');
      if (taken(name)) name = name + '-' + T.value(root + '/Config/ExtruderCount') + 'X';
      var now = Date.now() - 86400000 * 3;
      var base = { name: name, product: product, line: line, note: 'Production recipe', version: 3, created: now - 86400000 * 40, createdBy: 'Process engineer',
                   modified: now, modifiedBy: 'Process engineer', sig: signature(root), structure: structure(root), values: capture(root) };
      base.id = 'R' + (db.seq++);
      db.recipes.push(base);
      // variant: thicker film, slightly lower output
      var th = base.values['Gauge/Thickness_SP'], th2 = th + 10;
      var vals = JSON.parse(JSON.stringify(base.values));
      vals['Gauge/Thickness_SP'] = th2;
      vals['Status/Output_SP'] = Math.round(vals['Status/Output_SP'] * 0.95);
      vals['HaulOff/Speed_SP'] = Math.round(vals['HaulOff/Speed_SP'] * th / th2 * 0.95 * 10) / 10;
      vals['Cooling/FLH_SP'] = vals['Cooling/FLH_SP'] + 100;
      vals['Winder/RollLength_SP'] = Math.round(vals['Winder/RollLength_SP'] * th / th2 / 100) * 100;
      Object.keys(vals).forEach(function (k) { if (/Throughput_SP$/.test(k)) vals[k] = Math.round(vals[k] * 0.95 * 10) / 10; });
      var name2 = name.replace(/(\d+)$/, function (m) { var n = String(+m + 10); while (n.length < m.length) n = '0' + n; return n; });
      if (name2 === name || taken(name2)) name2 = name + '-B';
      var v2 = { id: 'R' + (db.seq++), name: name2, product: product.replace(/\d+\s*µm/, th2 + ' µm'), line: line, note: 'Thicker variant',
                 version: 1, created: now - 86400000 * 12, createdBy: 'Process engineer', modified: now - 86400000 * 12, modifiedBy: 'Process engineer',
                 sig: base.sig, structure: base.structure, values: vals };
      db.recipes.push(v2);
      R.addLog(line, name, 'Created', 'Production recipe (seeded from the simulated line)', 'System');
      R.addLog(line, name2, 'Created', 'Variant +10 µm (seeded)', 'System');
      persist();
    },

    /** Remove every stored recipe and log entry (developer panel). */
    resetStore: function () { db = { recipes: [], log: [], seq: 1 }; persist(); }
  };
})(window);
