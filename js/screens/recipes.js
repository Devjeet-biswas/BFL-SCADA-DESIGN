/* =============================================================================
 * recipes.js (screen)  -  Recipes: list, view, compare with the line, load, save, change log
 *
 * Perspective: view "Screens/Recipes"  params: lineId, tab, sel (recipe id), scope, diff
 *   Recipe list       Table component, data = Named Query "Recipes/List" (line_id, scope)
 *   View tab          film structure (layer ratio bar + table), key setpoints, materials
 *   Compare tab       Table: recipe value | line setpoint | actual value, differences highlighted
 *                     (data = Named Query "Recipes/Values" joined in a script transform with tag reads)
 *   Change log tab    Table, Named Query "Recipes/Log"
 *   Load / Save / Delete  buttons -> popups -> gateway message handler (level check, writeBlocking,
 *                     insert into recipe_log). See IGNITION-MAPPING.md, section Recipes.
 * View state (tab, selection, scope, filter) is a view parameter, not line data.
 * Published facts: 32 recipes per XTENSION module; orders and formulations from ERP via PPS;
 * EASY2 Change "golden run" templates (RESEARCH.md S1, S12, S26). Layout and fields: assumptions.
 * ========================================================================== */
(function (g) {
  'use strict';
  var HMI = g.HMI, T = HMI.Tags, UI = HMI.UI, RC = HMI.Recipes, el = UI.el;

  function d2(n) { return (n < 10 ? '0' : '') + n; }
  function date(ts) { var d = new Date(ts); return d2(d.getDate()) + '.' + d2(d.getMonth() + 1) + '.' + d.getFullYear() + ' ' + d2(d.getHours()) + ':' + d2(d.getMinutes()); }
  function go(params) { HMI.App.navigate('recipes', params); }
  function lid(ctx) { return ctx.lineId || HMI.App.lineId(); }

  /** Readable parameter name from a line-relative path. */
  function nameOf(rel, label) {
    var m;
    if ((m = /^Extruder\w\/Zone(\d+)\/Temp_SP$/.exec(rel))) return 'Barrel zone ' + m[1] + ' temperature';
    if ((m = /^Die\/Zone(\d+)\/Temp_SP$/.exec(rel))) return 'Die zone ' + m[1] + ' temperature';
    if ((m = /^Extruder\w\/Dosing\/Comp(\d+)\/Material$/.exec(rel))) return 'Component ' + m[1] + ' material';
    if ((m = /^Extruder\w\/Dosing\/Comp(\d+)\/Ratio_SP$/.exec(rel))) return 'Component ' + m[1] + ' ratio';
    return label || rel;
  }
  function fmt(row, v) {
    if (v == null || v === '') return '–';
    if (row.enumLabels && row.enumLabels[v] != null) return row.enumLabels[v];
    if (typeof v === 'boolean') return v ? 'On' : 'Off';
    if (typeof v === 'number') return T.fmtNum(v, row.dec) + (row.unit ? ' ' + row.unit : '');
    return String(v);
  }
  function rv(rec, rel) { return rec.values[rel]; }

  /* ------------------------------------------------------------ header -- */
  function headerCard(ctx) {
    var p = ctx.p, line = lid(ctx);
    var status = el('span', { cls: 'dim' });
    var name = el('b'), prod = el('span');
    var upd = function () {
      var n = T.value(p('Order/Recipe')), rec = RC.byName(n, line);
      name.textContent = n || '–'; prod.textContent = T.value(p('Order/Product')) || '';
      if (!rec) { status.textContent = 'not found in the recipe list of this line'; status.style.color = 'var(--c-manual)'; return; }
      var rows = RC.compare(ctx.root, rec), sp = rows.filter(function (r) { return r.spDiff; }).length, pv = rows.filter(function (r) { return r.pvDev; }).length;
      status.textContent = sp ? sp + ' setpoint' + (sp > 1 ? 's' : '') + ' changed since load' + (pv ? ' · ' + pv + ' actual value' + (pv > 1 ? 's' : '') + ' outside tolerance' : '')
        : pv ? 'setpoints as recipe · ' + pv + ' actual value' + (pv > 1 ? 's' : '') + ' outside tolerance' : 'setpoints and actual values match the recipe';
      status.style.color = sp ? 'var(--c-manual)' : pv ? 'var(--c-alm-medium)' : 'var(--c-ok)';
    };
    ctx.watch([p('Order/Recipe'), p('Order/Product')], upd);
    ctx.every(2000, upd);
    ctx.add(RC.onChange(upd));
    var open = el('button', { cls: 'btn', text: 'Compare with line', style: { height: '30px', fontSize: '12px', padding: '0 12px' }, onclick: function () {
      var rec = RC.byName(T.value(p('Order/Recipe')), line);
      if (rec) go({ tab: 'compare', sel: rec.id }); else UI.toast('The running recipe is not in the list of this line', true);
    } });
    return el('div', { cls: 'card sumbar rc-head' }, [
      el('div', { cls: 'sum-item' }, [el('span', { cls: 'k', text: 'Recipe on line' }), el('span', { cls: 'v' }, name)]),
      el('div', { cls: 'sum-item' }, [el('span', { cls: 'k', text: 'Product' }), el('span', { cls: 'v rc-prod' }, prod)]),
      el('div', { cls: 'sum-item grow' }, [el('span', { cls: 'k', text: 'Line against recipe' }), status]),
      open
    ]);
  }

  /* -------------------------------------------------------------- list -- */
  function listCard(ctx, prm) {
    var line = lid(ctx), scope = prm.scope || 'line';
    var running = T.value(ctx.p('Order/Recipe'));
    var card = el('div', { cls: 'card rc-list' });
    var scopeSeg = el('span', { cls: 'seg' }, [['line', 'This line'], ['all', 'All lines']].map(function (o) {
      return el('button', { cls: scope === o[0] ? 'sel' : '', text: o[1], onclick: function () { go({ tab: prm.tab, sel: prm.sel, scope: o[0], diff: prm.diff }); } });
    }));
    card.appendChild(el('div', { cls: 'card-h' }, ['Recipes', el('span', { cls: 'right' }, scopeSeg)]));
    var body = el('div', { cls: 'card-b rc-rows' });
    var list = RC.list(line, scope);
    if (!list.length) body.appendChild(el('div', { cls: 'dim', text: 'No recipes stored for this line. Use "Save as new" to store the current setpoints.' }));
    list.forEach(function (r) {
      var c = RC.compatible(ctx.root, r);
      var th = rv(r, 'Gauge/Thickness_SP'), lf = rv(r, 'Bubble/Layflat_SP');
      var badges = el('span', { cls: 'rc-badges' });
      if (r.name === running && r.line === line) badges.appendChild(el('span', { cls: 'rc-badge on', text: 'ON LINE' }));
      if (!c.ok) badges.appendChild(el('span', { cls: 'rc-badge no', text: 'NOT COMPATIBLE', title: c.reason }));
      if (r.line !== line) badges.appendChild(el('span', { cls: 'rc-badge', text: r.line }));
      var row = el('div', { cls: 'rc-row' + (prm.sel === r.id ? ' sel' : '') + (c.ok ? '' : ' incompat'), title: c.ok ? '' : c.reason,
        onclick: function () { go({ tab: prm.tab || 'view', sel: r.id, scope: scope, diff: prm.diff }); } }, [
        el('div', { cls: 'rc-r1' }, [el('b', { text: r.name }), badges]),
        el('div', { cls: 'rc-r2', text: r.product }),
        el('div', { cls: 'rc-r3 dim', text: r.sig.layers + ' layers · ' + r.sig.ext.map(function (e) { return e.id; }).join('') +
          (th != null ? ' · ' + th + ' µm' : '') + (lf != null ? ' · ' + lf + ' mm' : '') + ' · v' + r.version + ' · ' + date(r.modified) + ' ' + r.modifiedBy })
      ]);
      body.appendChild(row);
    });
    card.appendChild(body);
    var n = RC.list(line, 'line').length;
    card.appendChild(el('div', { cls: 'rc-foot dim', text: n + ' recipe' + (n === 1 ? '' : 's') + ' on ' + line + ' · a recipe loads only on a line with the same extruders and layers' }));
    return card;
  }

  /* --------------------------------------------------------------- view -- */
  function structureBar(rec) {
    var bar = el('div', { cls: 'rc-struct' });
    rec.structure.forEach(function (s) {
      bar.appendChild(el('div', { cls: 'seg-l', title: 'Layer ' + s.layer + ' · extruder ' + s.id + ' · ' + s.pct + ' %',
        style: { flex: s.pct + ' 0 0', background: UI.materialClass(s.cls) } }, [el('span', { text: s.id + ' ' + s.pct.toFixed(0) + '%' })]));
    });
    return bar;
  }
  function tile(label, val) { return el('div', { cls: 'rc-tile' }, [el('div', { cls: 'k', text: label }), el('div', { cls: 'v', text: val })]); }

  function viewPane(ctx, rec) {
    var root = ctx.root, b = el('div', { cls: 'rc-view' });
    var c = RC.compatible(root, rec);
    var rowsByRel = {};
    RC.compare(root, rec).forEach(function (r) { rowsByRel[r.rel] = r; });
    var f = function (rel) { var r = rowsByRel[rel]; return r ? fmt(r, rec.values[rel]) : rec.values[rel] != null ? String(rec.values[rel]) : '–'; };
    b.appendChild(el('div', { cls: 'rc-title' }, [
      el('div', null, [el('span', { cls: 'rc-name', text: rec.name }), el('span', { cls: 'dim', text: '  version ' + rec.version + ' · stored on ' + rec.line })]),
      el('div', { cls: 'rc-prodl', text: rec.product }),
      el('div', { cls: 'dim', text: 'Created ' + date(rec.created) + ' by ' + rec.createdBy + ' · last change ' + date(rec.modified) + ' by ' + rec.modifiedBy + (rec.note ? ' · ' + rec.note : '') }),
      el('div', { cls: 'rc-compat ' + (c.ok ? 'ok' : 'no'), text: (c.ok ? 'Compatible with ' : 'Not compatible with ') + lid(ctx) + ': ' + c.reason })
    ]));
    b.appendChild(el('div', { cls: 'rc-sec', text: 'Key setpoints' }));
    b.appendChild(el('div', { cls: 'rc-tiles' }, [
      tile('Line speed', f('HaulOff/Speed_SP')), tile('Output', f('Status/Output_SP')), tile('Thickness', f('Gauge/Thickness_SP')),
      tile('Layflat', f('Bubble/Layflat_SP')), tile('Frost line', f('Cooling/FLH_SP'))
    ]));
    b.appendChild(el('div', { cls: 'rc-sec', text: 'Film structure (layer ratio = share of output)' }));
    b.appendChild(structureBar(rec));
    var tb = el('table', { cls: 'tbl rc-tbl' });
    tb.appendChild(el('tr', null, ['Layer', 'Extruder', 'Ratio', 'Throughput', 'Materials (dosing ratio)', 'Barrel temp.'].map(function (h, i) { return el('th', { cls: i === 2 || i === 3 ? 'r' : '', text: h }); })));
    rec.structure.forEach(function (s) {
      var E = 'Extruder' + s.id, mats = [], temps = [];
      for (var k = 1; k <= HMI.Schema.MAX.COMPONENTS; k++) {
        var m = rec.values[E + '/Dosing/Comp' + k + '/Material'];
        if (m) mats.push(m + ' ' + rec.values[E + '/Dosing/Comp' + k + '/Ratio_SP'] + ' %');
      }
      for (var z = 1; z <= HMI.Schema.MAX.ZONES; z++) { var tz = rec.values[E + '/Zone' + z + '/Temp_SP']; if (tz != null) temps.push(tz); }
      tb.appendChild(el('tr', null, [
        el('td', null, [el('i', { cls: 'rc-sw', style: { background: UI.materialClass(s.cls) } }), String(s.layer)]),
        el('td', { text: s.id + ' · ' + s.cls }), el('td', { cls: 'r', text: s.pct.toFixed(1) + ' %' }),
        el('td', { cls: 'r', text: T.fmtNum(rec.values[E + '/Throughput_SP'], 1) + ' kg/h' }),
        el('td', { text: mats.join(', ') }),
        el('td', { text: temps.length ? Math.min.apply(null, temps) + ' to ' + Math.max.apply(null, temps) + ' °C' : '–' })
      ]));
    });
    b.appendChild(tb);
    b.appendChild(el('div', { cls: 'rc-sec', text: 'Other setpoints' }));
    var kv = el('div', { cls: 'kv rc-kv' });
    var dies = Object.keys(rec.values).filter(function (k) { return /^Die\/Zone\d+\/Temp_SP$/.test(k); }).map(function (k) { return rec.values[k]; });
    [['Die temperature', dies.length ? Math.min.apply(null, dies) + ' to ' + Math.max.apply(null, dies) + ' °C (' + dies.length + ' zones)' : '–'],
     ['Air ring blower / air temp.', f('Cooling/Blower_SP') + ' / ' + f('Cooling/AirTemp_SP')],
     ['IBC supply / exhaust', f('Cooling/IBC_In_SP') + ' / ' + f('Cooling/IBC_Out_SP')],
     ['Lip gap', f('Cooling/LipGap_SP')], ['Profile 2σ limit', f('Gauge/TwoSigma_Limit')],
     ['Nip pressure', f('HaulOff/NipPressure_SP')],
     ['Corona treater', rec.values['Treater/On_Cmd'] == null ? 'not installed' : rec.values['Treater/On_Cmd'] ? f('Treater/Power_SP') + ', ' + f('Treater/Sides') : 'off'],
     ['Roll length', f('Winder/RollLength_SP')], ['Tension / taper', f('Winder/Tension_SP') + ' / ' + f('Winder/Taper_Pct')],
     ['Winding mode / contact', f('Winder/WindMode') + ' / ' + f('Winder/Contact_Pct')],
     ['Core', f('Winder/CoreID_mm') + ' ID · ' + f('Winder/CoreLength_mm') + ' · ' + f('Winder/CoreType')]
    ].forEach(function (r) { kv.appendChild(el('span', { cls: 'k', text: r[0] })); kv.appendChild(el('span', { cls: 'v', text: r[1] })); });
    b.appendChild(kv);
    return b;
  }

  /* ------------------------------------------------------------ compare -- */
  function comparePane(ctx, rec, prm) {
    var b = el('div', { cls: 'rc-cmp' });
    var c = RC.compatible(ctx.root, rec);
    var diffOnly = prm.diff === '1';
    var bar = el('div', { cls: 'rc-cmp-h' });
    var sum = el('span');
    bar.appendChild(el('span', { cls: 'seg' }, [['0', 'All parameters'], ['1', 'Differences only']].map(function (o) {
      return el('button', { cls: (prm.diff || '0') === o[0] ? 'sel' : '', text: o[1], onclick: function () { go({ tab: 'compare', sel: rec.id, scope: prm.scope, diff: o[0] }); } });
    })));
    bar.appendChild(sum);
    bar.appendChild(el('span', { cls: 'rc-legend dim' }, [el('i', { cls: 'l-sp' }), 'setpoint differs from recipe  ', el('i', { cls: 'l-pv' }), 'actual outside tolerance  ', el('i', { cls: 'l-auto' }), 'set by control (AUTO)']));
    b.appendChild(bar);
    if (!c.ok) b.appendChild(el('div', { cls: 'rc-compat no', text: 'Not compatible with ' + lid(ctx) + ': ' + c.reason + '. Only parameters present on both are compared.' }));
    var wrap = el('div', { cls: 'rc-cmp-b' });
    b.appendChild(wrap);
    var draw = function () {
      var rows = RC.compare(ctx.root, rec);
      var nsp = rows.filter(function (r) { return r.spDiff; }).length, npv = rows.filter(function (r) { return r.pvDev; }).length;
      sum.textContent = rows.length + ' parameters · ' + nsp + ' setpoint' + (nsp === 1 ? '' : 's') + ' differ · ' + npv + ' actual value' + (npv === 1 ? '' : 's') + ' outside tolerance';
      sum.style.color = nsp ? 'var(--c-manual)' : npv ? 'var(--c-alm-medium)' : 'var(--c-ok)';
      var tb = el('table', { cls: 'tbl rc-tbl' });
      tb.appendChild(el('tr', null, ['Group', 'Parameter', 'Recipe', 'Line setpoint', 'Actual', 'Tolerance'].map(function (h, i) { return el('th', { cls: i >= 2 && i <= 4 ? 'r' : '', text: h }); })));
      var lastG = null;
      rows.forEach(function (r) {
        if (diffOnly && !r.spDiff && !r.pvDev && !r.missing && !r.extra) return;
        var tol = r.tol ? (r.tol.abs != null ? '± ' + r.tol.abs + (r.unit ? ' ' + r.unit : '') : '± ' + r.tol.pct + ' %') : '';
        tb.appendChild(el('tr', { cls: r.auto ? 'auto' : '' }, [
          el('td', { cls: 'dim', text: r.group === lastG ? '' : r.group }),
          el('td', { text: nameOf(r.rel, r.label), title: r.rel }),
          el('td', { cls: 'r', text: r.missing ? 'not in recipe' : fmt(r, r.recipe) }),
          el('td', { cls: 'r' + (r.spDiff ? ' d-sp' : '') + (r.auto ? ' d-auto' : ''), text: r.extra ? '–' : fmt(r, r.sp) + (r.auto ? '  AUTO' : '') }),
          el('td', { cls: 'r' + (r.pvDev ? ' d-pv' : ''), text: r.pvRel ? fmt(r, r.pv) : '' }),
          el('td', { cls: 'dim', text: tol })
        ]));
        lastG = r.group;
      });
      UI.clear(wrap); wrap.appendChild(tb);
    };
    ctx.every(2000, draw);
    return b;
  }

  /* ---------------------------------------------------------------- log -- */
  function logPane(ctx, prm) {
    var b = el('div', { cls: 'rc-cmp' });
    var all = prm.scope === 'all';
    b.appendChild(el('div', { cls: 'rc-cmp-h' }, [el('span', { cls: 'dim', text: all ? 'Change log of all lines (scope "All lines")' : 'Change log of ' + lid(ctx) + ' (newest first)' })]));
    var wrap = el('div', { cls: 'rc-cmp-b' });
    b.appendChild(wrap);
    var draw = function () {
      var tb = el('table', { cls: 'tbl rc-tbl' });
      tb.appendChild(el('tr', null, ['When', 'Who', 'Line', 'Recipe', 'What happened', 'Details'].map(function (h) { return el('th', { text: h }); })));
      var list = RC.log(all ? null : lid(ctx));
      if (!list.length) tb.appendChild(el('tr', null, el('td', { colspan: 6, cls: 'dim', text: 'No entries.' })));
      list.forEach(function (e) {
        tb.appendChild(el('tr', null, [el('td', { cls: 'nowrap', text: date(e.ts) }), el('td', { text: e.user }), el('td', { text: e.line }),
          el('td', { text: e.recipe }), el('td', { text: e.action }), el('td', { cls: 'dim', text: e.what })]));
      });
      UI.clear(wrap); wrap.appendChild(tb);
    };
    draw();
    ctx.add(RC.onChange(draw));
    return b;
  }

  /* ------------------------------------------------------------- dialogs -- */
  function loadDialog(ctx, rec) {
    if (!HMI.Security.canWrite(RC.LOAD_LEVEL)) { UI.toast('Loading a recipe requires user level ' + RC.LOAD_LEVEL + ' (' + HMI.Security.levelName(RC.LOAD_LEVEL) + ')', true); return; }
    var c = RC.compatible(ctx.root, rec);
    if (!c.ok) { UI.toast('Not compatible: ' + c.reason, true); return; }
    var rows = RC.compare(ctx.root, rec).filter(function (r) { return r.spDiff && !r.auto && !r.extra && !r.missing; });
    var prod = T.value(ctx.p('Status/State')) === 4;
    UI.popup({
      title: 'Load recipe to ' + lid(ctx), cls: 'rc-dlg', modal: true,
      body: function (b) {
        b.appendChild(el('div', { cls: 'rc-dlg-t' }, [el('b', { text: rec.name }), ' · ' + rec.product]));
        b.appendChild(el('div', { text: rows.length ? rows.length + ' setpoint' + (rows.length > 1 ? 's' : '') + ' will change:' : 'All setpoints already match this recipe. Only the order recipe name is updated.' }));
        if (rows.length) {
          var tb = el('table', { cls: 'tbl rc-tbl' });
          tb.appendChild(el('tr', null, ['Parameter', 'Now', 'Recipe'].map(function (h, i) { return el('th', { cls: i ? 'r' : '', text: h }); })));
          rows.slice(0, 12).forEach(function (r) {
            tb.appendChild(el('tr', null, [el('td', { text: r.group + ' · ' + nameOf(r.rel, r.label) }), el('td', { cls: 'r', text: fmt(r, r.sp) }), el('td', { cls: 'r', text: fmt(r, r.recipe) })]));
          });
          if (rows.length > 12) tb.appendChild(el('tr', null, el('td', { colspan: 3, cls: 'dim', text: '... and ' + (rows.length - 12) + ' more (see Compare)' })));
          b.appendChild(tb);
        }
        if (prod) b.appendChild(el('div', { cls: 'rc-warn', text: 'The line is in production. The new setpoints take effect immediately and ramp as the controllers allow.' }));
        b.appendChild(el('div', { cls: 'dim', style: { marginTop: '6px' }, text: 'Setpoints under automatic control (AUTO) are not overwritten. User: ' + HMI.Security.user().display + '.' }));
      },
      footer: function (f, pctx, api) {
        f.appendChild(el('button', { cls: 'btn', text: 'Cancel', onclick: api.close }));
        f.appendChild(el('button', { cls: 'btn primary', text: 'Load to line', onclick: function () {
          var r = RC.load(ctx.root, rec.id);
          api.close();
          if (!r.ok) { UI.toast(r.msg, true); return; }
          UI.toast('Recipe ' + rec.name + ' loaded: ' + r.changed.length + ' setpoints changed');
          go({ tab: 'compare', sel: rec.id, diff: '0' });
        } }));
      }
    });
  }

  function saveDialog(ctx) {
    if (!HMI.Security.canWrite(RC.SAVE_LEVEL)) { UI.toast('Saving a recipe requires user level ' + RC.SAVE_LEVEL + ' (' + HMI.Security.levelName(RC.SAVE_LEVEL) + ')', true); return; }
    var fName, fProd, fNote, msg;
    UI.popup({
      title: 'Save line settings as a new recipe', cls: 'rc-dlg', modal: true,
      body: function (b) {
        var base = T.value(ctx.p('Order/Recipe')) || 'RECIPE';
        fName = el('input', { cls: 'inp', value: base + '-' + d2(new Date().getMonth() + 1) + d2(new Date().getDate()), maxlength: 32 });
        fProd = el('input', { cls: 'inp', value: T.value(ctx.p('Order/Product')) || '', maxlength: 80 });
        fNote = el('input', { cls: 'inp', value: '', maxlength: 120, placeholder: 'optional' });
        var form = el('div', { cls: 'rc-form' }, [el('label', { text: 'Recipe name' }), fName, el('label', { text: 'Product' }), fProd, el('label', { text: 'Note' }), fNote]);
        b.appendChild(form);
        var n = RC.params(ctx.root).length;
        b.appendChild(el('div', { cls: 'dim', style: { marginTop: '8px' }, text: n + ' setpoints of ' + lid(ctx) + ' (' + RC.signature(ctx.root).ext.length + ' extruders) will be stored, with the film structure from the current throughputs.' }));
        msg = el('div', { cls: 'kp-msg' });
        b.appendChild(msg);
        setTimeout(function () { try { fName.focus(); fName.select(); } catch (e) { /* ignore */ } }, 0);
      },
      footer: function (f, pctx, api) {
        f.appendChild(el('button', { cls: 'btn', text: 'Cancel', onclick: api.close }));
        f.appendChild(el('button', { cls: 'btn primary', text: 'Save recipe', onclick: function () {
          var r = RC.saveNew(ctx.root, fName.value, fProd.value, fNote.value);
          if (!r.ok) { msg.textContent = r.msg; return; }
          api.close();
          UI.toast('Recipe ' + r.rec.name + ' saved');
          go({ tab: 'view', sel: r.rec.id });
        } }));
      }
    });
  }

  function deleteDialog(rec) {
    if (!HMI.Security.canWrite(RC.DELETE_LEVEL)) { UI.toast('Deleting a recipe requires user level ' + RC.DELETE_LEVEL + ' (' + HMI.Security.levelName(RC.DELETE_LEVEL) + ')', true); return; }
    UI.confirm('Delete recipe', 'Delete recipe ' + rec.name + ' (' + rec.product + ') from ' + rec.line + '? The entry stays in the change log.', function () {
      var r = RC.remove(rec.id);
      if (!r.ok) { UI.toast(r.msg, true); return; }
      UI.toast('Recipe ' + rec.name + ' deleted');
      go({ tab: 'view', sel: null });
    }, 'Delete');
  }

  function selected(ctx, prm) {
    var rec = prm.sel ? RC.get(prm.sel) : null;
    if (!rec) rec = RC.byName(T.value(ctx.p('Order/Recipe')), lid(ctx));
    if (!rec) rec = RC.list(lid(ctx), 'line')[0] || null;
    return rec;
  }

  /* -------------------------------------------------------------- screen -- */
  var TABS = [{ id: 'view', label: 'View recipe' }, { id: 'compare', label: 'Compare with line' }, { id: 'log', label: 'Change log' }];

  HMI.Screens.register({
    id: 'recipes',
    title: 'Recipes',
    nav: { label: 'Recipes', icon: 'recipe' },
    view: 'Screens/Recipes',
    render: function (view, ctx, prm) {
      var tab = prm.tab || 'view', rec = selected(ctx, prm);
      if (rec && !prm.sel) prm.sel = rec.id;
      var wrap = el('div', { cls: 'scr' });
      wrap.appendChild(headerCard(ctx));
      var detail = el('div', { cls: 'card rc-detail' });
      var title = TABS.filter(function (t) { return t.id === tab; })[0].label;
      detail.appendChild(el('div', { cls: 'card-h' }, [title, el('span', { cls: 'right', text: tab === 'log' ? '' : rec ? rec.name : '' })]));
      var body = el('div', { cls: 'card-b rc-body' });
      if (tab === 'log') body.appendChild(logPane(ctx, prm));
      else if (!rec) body.appendChild(el('div', { cls: 'dim', text: 'Select a recipe in the list.' }));
      else body.appendChild(tab === 'compare' ? comparePane(ctx, rec, prm) : viewPane(ctx, rec));
      detail.appendChild(body);
      wrap.appendChild(el('div', { cls: 'rc' }, [listCard(ctx, prm), detail]));
      view.appendChild(wrap);
    },
    footer: function (ctx, prm) {
      var rec = function () { return selected(ctx, prm); };
      var keys = [
        UI.fkey(ctx, { label: 'Load to line', title: 'Load the selected recipe to this line (level ' + RC.LOAD_LEVEL + ')',
          enabled: function () { var r = rec(); return !!r && RC.compatible(ctx.root, r).ok; },
          action: function () { var r = rec(); if (r) loadDialog(ctx, r); },
          state: function () { var r = rec(); return { text: !r ? 'no recipe' : RC.compatible(ctx.root, r).ok ? 'level ' + RC.LOAD_LEVEL : 'not compatible' }; } }),
        UI.fkey(ctx, { label: 'Save as new', title: 'Store the current line setpoints as a new recipe (level ' + RC.SAVE_LEVEL + ')',
          action: function () { saveDialog(ctx); }, state: function () { return { text: 'level ' + RC.SAVE_LEVEL }; } }),
        UI.fkey(ctx, { label: 'Delete', title: 'Delete the selected recipe (level ' + RC.DELETE_LEVEL + ')',
          enabled: function () { return !!rec(); },
          action: function () { var r = rec(); if (r) deleteDialog(r); }, state: function () { return { text: 'level ' + RC.DELETE_LEVEL }; } })
      ];
      var tabs = TABS.map(function (t) {
        return { label: t.label, active: t.id === (prm.tab || 'view'), onclick: function () { go({ tab: t.id, sel: prm.sel, scope: prm.scope, diff: prm.diff }); } };
      });
      return { tabs: tabs, keys: keys };
    }
  });
})(window);
