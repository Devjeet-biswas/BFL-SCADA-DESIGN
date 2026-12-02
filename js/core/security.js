/* =============================================================================
 * security.js  -  Users, security levels and audit log
 *
 * Demo only: there is no authentication. In Ignition this maps to the
 * identity provider, security levels and role-based component security.
 * Levels: 0 Viewer, 1 Operator, 2 Shift lead, 3 Process engineer, 4 Service.
 * ========================================================================== */
(function (g) {
  'use strict';
  var HMI = g.HMI;

  var LEVELS = ['Viewer', 'Operator', 'Shift lead', 'Process engineer', 'Service'];
  var USERS = [
    { name: 'viewer',   display: 'Viewer',           level: 0 },
    { name: 'operator', display: 'Operator',         level: 1 },
    { name: 'shift',    display: 'Shift lead',       level: 2 },
    { name: 'engineer', display: 'Process engineer', level: 3 },
    { name: 'service',  display: 'Service',          level: 4 }
  ];
  var KEY = 'bfl.hmi.user';
  var current = USERS[1];
  var listeners = [];
  var auditLog = [];

  try {
    var saved = g.localStorage && g.localStorage.getItem(KEY);
    USERS.forEach(function (u) { if (u.name === saved) current = u; });
  } catch (e) { /* storage unavailable on some file:// setups */ }

  var Security = {
    LEVELS: LEVELS,
    users: function () { return USERS.slice(); },
    user: function () { return current; },
    level: function () { return current.level; },
    levelName: function (l) { return LEVELS[l] || ('Level ' + l); },
    canWrite: function (requiredLevel) { return current.level >= (requiredLevel || 1); },

    login: function (name) {
      USERS.forEach(function (u) { if (u.name === name) current = u; });
      try { g.localStorage && g.localStorage.setItem(KEY, current.name); } catch (e) { /* ignore */ }
      Security.audit('Login', '', '', current.display);
      listeners.slice().forEach(function (cb) { cb(current); });
    },

    onChange: function (cb) {
      listeners.push(cb);
      return function () { var i = listeners.indexOf(cb); if (i >= 0) listeners.splice(i, 1); };
    },

    audit: function (action, path, oldV, newV) {
      auditLog.unshift({ ts: Date.now(), user: current.display, action: action, path: path, oldValue: oldV, newValue: newV });
      if (auditLog.length > 1000) auditLog.length = 1000;
    },
    auditLog: function () { return auditLog; }
  };

  HMI.Security = Security;
})(window);
