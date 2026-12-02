/* =============================================================================
 * popups.js  -  Global popups: alarm summary, login, help
 * Perspective: Popups/AlarmSummary, Popups/Login, Popups/Help
 * ========================================================================== */
(function (g) {
  'use strict';
  var HMI = g.HMI, UI = HMI.UI, A = HMI.Alarms, el = UI.el;

  var Popups = HMI.Popups = {};

  /** Active alarm summary with acknowledge (quick view; the Alarms screen has filters, shelving and history). */
  Popups.alarms = function () {
    UI.popup({
      title: 'Active alarms  ·  ' + HMI.Tags.value(HMI.App.root() + '/Config/LineId'), cls: 'alist',
      body: function (b, ctx) {
        var list = el('div');
        b.appendChild(list);
        var render = function () {
          UI.clear(list);
          list.appendChild(el('div', { cls: 'row hd' }, ['Priority', 'Time', 'Source', 'Message', 'State', ''].map(function (h) { return el('span', { text: h }); })));
          var s = A.status(HMI.App.root());
          if (!s.length) list.appendChild(el('div', { cls: 'row', style: { gridTemplateColumns: '1fr' } }, el('span', { cls: 'dim', text: 'No active or unacknowledged alarms.' })));
          s.forEach(function (a) {
            list.appendChild(el('div', { cls: 'row' + (a.acked ? '' : ' unack') + (a.active ? '' : ' cleared') }, [
              el('span', { cls: 'chip prio-' + a.priority, text: a.priority.toUpperCase() }),
              el('span', { cls: 'num', text: UI.time(a.activeTs, true) }),
              el('span', { text: a.display }),
              el('span', { text: a.label }),
              el('span', { cls: 'dim', text: (a.active ? 'Active' : 'Cleared') + (a.acked ? ', acked' : '') }),
              a.acked ? el('span') : el('button', { cls: 'btn', text: 'Ack', style: { height: '26px', padding: '0 10px' }, onclick: function () { A.acknowledge(a.id); } })
            ]));
          });
          var j = A.journal(HMI.App.root()).slice(0, 12);
          list.appendChild(el('div', { style: { margin: '14px 0 4px', color: 'var(--c-text-dim)', fontSize: '12px' }, text: 'Journal (latest events)' }));
          j.forEach(function (e) {
            list.appendChild(el('div', { cls: 'row', style: { color: 'var(--c-text-dim)' } }, [
              el('span', { cls: 'chip prio-' + e.priority, text: e.priority.toUpperCase(), style: { opacity: 0.6 } }),
              el('span', { cls: 'num', text: UI.time(e.ts, true) }),
              el('span', { text: e.display }), el('span', { text: e.label }),
              el('span', { text: e.event }), el('span', { text: e.user })
            ]));
          });
        };
        ctx.add(A.onChange(render)); render();
      },
      footer: function (f, ctx, api) {
        f.appendChild(el('button', { cls: 'btn', text: 'Open Alarms screen', style: { marginRight: 'auto' }, onclick: function () { api.close(); HMI.App.navigate('alarms', { tab: 'active' }); } }));
        f.appendChild(el('button', { cls: 'btn', text: 'Silence horn', onclick: function () { A.silenceHorn(HMI.App.root()); } }));
        f.appendChild(el('button', { cls: 'btn primary', text: 'Acknowledge all', onclick: function () { A.acknowledgeAll(HMI.App.root()); } }));
        f.appendChild(el('button', { cls: 'btn', text: 'Close', onclick: api.close }));
      }
    });
  };

  Popups.login = function () {
    UI.popup({
      title: 'Log in',
      body: function (b, ctx, api) {
        b.appendChild(el('div', { cls: 'dim', style: { fontSize: '12px', marginBottom: '10px', maxWidth: '360px' },
          text: 'Demo only: no password. In Ignition this uses the identity provider and security levels.' }));
        HMI.Security.users().forEach(function (u) {
          var cur = HMI.Security.user().name === u.name;
          b.appendChild(el('button', { cls: 'btn' + (cur ? ' primary' : ''), style: { display: 'block', width: '100%', marginBottom: '6px', textAlign: 'left' },
            text: u.display + '   (level ' + u.level + ')', onclick: function () { HMI.Security.login(u.name); api.close(); UI.toast('Logged in as ' + u.display); } }));
        });
      }
    });
  };

  Popups.help = function () {
    UI.popup({
      title: 'Help and legend',
      body: function (b) {
        var rows = [
          ['Grey value', 'Actual value (read only)'],
          ['Framed dark field', 'Setpoint: tap to enter a value with the keypad'],
          ['Dashed field', 'Set automatically by a controller (read only in Auto)'],
          ['AUTO / MAN', 'Controller mode (green Auto, amber Manual)'],
          ['Green lamp', 'Running / in production'],
          ['Blue lamp', 'Ready (temperatures reached)'],
          ['Amber lamp', 'Heating or stopping'],
          ['Red blinking', 'Fault or unacknowledged alarm'],
          ['Solid line / dashed line', 'Actual value / setpoint (trends, frost line)'],
          ['Alarm colors', 'Red Critical, orange High, yellow Medium, blue Low'],
          ['Keys', 'Esc closes popups. The keypad accepts the keyboard.']
        ];
        var t = el('table', { cls: 'tbl', style: { width: '560px' } });
        rows.forEach(function (r) { t.appendChild(el('tr', null, [el('td', { text: r[0] }), el('td', { cls: 'dim', text: r[1] })])); });
        b.appendChild(t);
        b.appendChild(el('div', { cls: 'dim', style: { marginTop: '12px', fontSize: '12px', maxWidth: '560px', lineHeight: '1.5' },
          text: 'Reference HMI for a blown film line, built by INGSOL as a template for Ignition Perspective. All values are simulated. The layout follows the published structure of current blown film line controls; it does not reproduce any manufacturer branding.' }));
      }
    });
  };
})(window);
