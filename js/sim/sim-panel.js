/* =============================================================================
 * sim-panel.js  -  Developer panel for the simulator (NOT part of the HMI)
 *
 * Acts on the line selected in the HMI. Lets the reviewer re-commission that
 * line as a different machine (3, 5, 7, 9 or 11 extruders), do a cold start,
 * change simulation speed and inject process events.
 * Line changes themselves are done with the HMI line selector in the header.
 * Nothing here is ported to Ignition.
 * ========================================================================== */
(function (g) {
  'use strict';
  var SIM = g.SIM, KEY = 'bfl.sim.lineProfiles', CONS_KEY = 'bfl.sim.consumption';

  function load() { try { return JSON.parse(g.localStorage.getItem(KEY) || '{}') || {}; } catch (e) { return {}; } }
  function save(o) { try { g.localStorage.setItem(KEY, JSON.stringify(o)); } catch (e) { /* ignore */ } }

  SIM.Panel = {
    overrides: load,
    build: function () {
      var btn = document.getElementById('simbtn'), panel = document.getElementById('simpanel');
      // ?nosim hides the simulator strip (HMI-only view, e.g. for screenshots); the simulation keeps running
      if (!/[?&]nosim\b/.test(g.location.search)) document.body.classList.add('with-sim');
      g.dispatchEvent(new Event('resize'));
      btn.addEventListener('click', function () { panel.classList.toggle('hidden'); refresh(); });
      var opts = Object.keys(SIM.Profiles).map(function (k) {
        return '<option value="' + k + '">' + k + ': ' + SIM.Profiles[k].title + '</option>';
      }).join('');
      var ev = SIM.Engine.eventTypes().map(function (k) { return '<option value="' + k + '">' + k + '</option>'; }).join('');
      panel.innerHTML =
        '<h4>Simulator (development tool)</h4><div class="note">Stands in for the line PLCs. <b>Not part of the HMI</b> and not ported to Ignition: ' +
        'replaced by the real PLC (OPC UA) or, for testing, by an Ignition simulator device or gateway script. Acts on the line selected in the header: <b id="simLine"></b></div>' +
        '<label>Machine on this line (re-commission the simulated PLC)</label><select id="simProfile">' + opts + '</select>' +
        '<div class="row2"><button id="simWarm">Apply, running</button><button id="simCold">Apply, cold</button></div>' +
        '<button id="simReset">Reset all lines to default machines</button>' +
        '<label>Simulation speed (all lines)</label><select id="simSpeed"><option value="1">1x real time</option><option value="5">5x</option><option value="20">20x (heat-up)</option></select>' +
        '<label>Hopper consumption speed (all lines; refill cycles more or less often, fill time unchanged)</label><select id="simCons">' +
        [1, 1.6, 2, 3, 4, 5].map(function (x) { return '<option value="' + x + '">x' + x + (x === 1.6 ? ' (default)' : '') + '</option>'; }).join('') + '</select>' +
        '<label>Inject process event on this line</label><select id="simEvent"><option value="">random</option>' + ev + '</select>' +
        '<button id="simInject">Inject</button>' +
        '<label>Vacuum conveying failures on this line</label><div class="row2"><select id="simCvSt"></select><select id="simCvComp"></select></div>' +
        '<div class="row2"><button id="simCvNoRes" title="Hopper drawn down to sensor 2 so the request starts now; the source stays empty until cleared">No resin at source</button><button id="simCvFlap" title="Hopper flap stays closed until cleared">Flap stuck</button></div>' +
        '<div class="row2"><button id="simCvPump">Pump trip</button><button id="simCvClog">Clogged filter</button></div>' +
        '<div class="row2"><button id="simCvDust">Dust collector 88 %</button><button id="simCvClear">Clear causes</button></div>' +
        '<div class="note" id="simMsg" style="margin-top:8px"></div>';
      var $ = function (id) { return document.getElementById(id); };
      var root = function () { return g.HMI.App.root(); };
      var refresh = function () {
        $('simLine').textContent = g.HMI.App.lineId();
        $('simProfile').value = SIM.Engine.profileId(root());
        $('simInfo').textContent = 'Development tool, not part of the HMI. All values are simulated. ' + g.HMI.App.lineId() + ' runs as ' +
          SIM.Engine.profileId(root()) + ' · speed ' + SIM.Engine.speed() + 'x · replaced by the line PLC or an Ignition simulator in the real system';
      };
      g.HMI.App.onLineChange = refresh;
      refresh();
      var apply = function (warm) {
        var id = $('simProfile').value, line = g.HMI.App.lineId();
        var o = load(); o[line] = id; save(o);
        SIM.Engine.loadProfile(root(), id, warm);
        $('simMsg').textContent = line + ' is now ' + id + (warm ? ' (running)' : ' (cold, heating off)');
        refresh();
      };
      $('simWarm').onclick = function () { apply(true); };
      $('simCold').onclick = function () { apply(false); };
      $('simReset').onclick = function () {
        save({});
        Object.keys(SIM.LineSetup).forEach(function (l) {
          var r = g.HMI.Site.root + '/' + l;
          if (SIM.Engine.profileId(r) !== SIM.LineSetup[l].profile) SIM.Engine.loadProfile(r, SIM.LineSetup[l].profile, SIM.LineSetup[l].warm);
        });
        refresh();
        $('simMsg').textContent = 'All lines reset to their default machines.';
      };
      $('simSpeed').onchange = function () { SIM.Engine.setSpeed(Number(this.value)); refresh(); };
      try { var cs = g.localStorage.getItem(CONS_KEY); if (cs) SIM.Engine.setConsumption(Number(cs)); } catch (e) { /* ignore */ }
      $('simCons').value = String(SIM.Engine.consumption());
      $('simCons').onchange = function () {
        SIM.Engine.setConsumption(Number(this.value));
        try { g.localStorage.setItem(CONS_KEY, this.value); } catch (e) { /* ignore */ }
        $('simMsg').textContent = 'Hopper consumption x' + SIM.Engine.consumption() + ' on all lines';
      };
      var fillCv = function () {
        var ids = g.HMI.Schema.installedExtruders(root()).filter(function (id) { return g.HMI.Tags.value(root() + '/Extruder' + id + '/Conveying/Installed'); });
        $('simCvSt').innerHTML = ids.map(function (id) { return '<option value="' + id + '">Station ' + id + '</option>'; }).join('');
        var fillComp = function () {
          var B = root() + '/Extruder' + $('simCvSt').value + '/Conveying/', o = '';
          for (var c = 1; c <= 7; c++) if (g.HMI.Tags.value(B + 'Comp' + c + '/Installed')) o += '<option value="' + c + '">' + SIM.Conveying.names[c] + '</option>';
          $('simCvComp').innerHTML = o;
        };
        $('simCvSt').onchange = fillComp; fillComp();
      };
      var cv = function (type) { $('simMsg').textContent = SIM.Engine.injectConveying(root(), $('simCvSt').value, type, Number($('simCvComp').value)) || 'No station'; };
      $('simCvNoRes').onclick = function () { cv('noresin'); }; $('simCvFlap').onclick = function () { cv('flap'); };
      $('simCvPump').onclick = function () { cv('pump'); }; $('simCvClog').onclick = function () { cv('clog'); };
      $('simCvDust').onclick = function () { cv('dust'); }; $('simCvClear').onclick = function () { cv('clear'); };
      btn.addEventListener('click', fillCv);
      $('simInject').onclick = function () { $('simMsg').textContent = SIM.Engine.inject(root(), $('simEvent').value) || 'Line not running'; };
    }
  };
})(window);
