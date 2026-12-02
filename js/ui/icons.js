/* =============================================================================
 * icons.js  -  Navigation icons (24 x 24 line icons, drawn for this project)
 * In Ignition: Perspective Icon component with a custom SVG icon library.
 * ========================================================================== */
(function (g) {
  'use strict';
  var UI = g.HMI.UI;
  var P = {
    overview: '<path d="M4 20V9l8-5 8 5v11"/><path d="M9 20v-6h6v6"/>',
    conveyor: '<path d="M3 5h18"/><path d="M8 5v3M16 5v3"/><path d="M5 8h6v6l-1.5 3h-3L5 14z"/><path d="M13 8h6v6l-1.5 3h-3L13 14z"/><path d="M4 21h16"/>',
    extruder: '<rect x="3" y="11" width="13" height="5" rx="1"/><path d="M16 12.5h3v2h-3"/><path d="M6 11V7h4v4"/><path d="M4.5 7h7l-1.5-3h-4z"/><path d="M5 16v3M14 16v3"/>',
    dosing: '<path d="M5 4h14l-4 7v6l-6 3v-9z"/><path d="M8 8h8"/>',
    cooling: '<path d="M9 20h6"/><path d="M10 20c0-4-4-6-4-11V4"/><path d="M14 20c0-4 4-6 4-11V4"/><path d="M5 13h3M16 13h3"/>',
    profile: '<path d="M3 12c2-4 4-4 6 0s4 4 6 0 4-4 6 0"/><path d="M3 19h18M3 5h18" stroke-dasharray="2 2"/>',
    winder: '<circle cx="7" cy="15" r="4"/><circle cx="17" cy="15" r="2"/><path d="M7 11V4h14"/><circle cx="7" cy="15" r="1"/>',
    recipe: '<path d="M6 3h9l4 4v14H6z"/><path d="M15 3v4h4"/><path d="M9 11h7M9 14h7M9 17h5"/>',
    alarms: '<path d="M6 17V11a6 6 0 0 1 12 0v6l2 2H4z"/><path d="M10 21h4"/>',
    trends: '<path d="M3 20h18"/><path d="M3 4v16"/><path d="M5 15l4-5 4 3 6-7"/>',
    menu: '<rect x="4" y="4" width="6" height="6"/><rect x="14" y="4" width="6" height="6"/><rect x="4" y="14" width="6" height="6"/><rect x="14" y="14" width="6" height="6"/>',
    bell: '<path d="M6 17V11a6 6 0 0 1 12 0v6l2 2H4z"/><path d="M10 21h4"/>',
    brand: '<path d="M7 18c0-5 3-6 3-12M17 18c0-5-3-6-3-12" stroke="#fff" stroke-width="2" fill="none"/><path d="M6 18h12" stroke="#fff" stroke-width="2"/>'
  };
  UI.icon = function (name) {
    var s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    s.innerHTML = P[name] || '';
    return s;
  };
})(window);
