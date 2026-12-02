/* =============================================================================
 * site.js  -  Site tag structure: which lines exist
 *
 * One UDT instance of "BlownFilmLine" per line under the site folder:
 *   BFL/Line01 ... BFL/Line06
 * In Ignition these are tag instances created once at commissioning. The HMI
 * does not rely on this list at runtime: it browses the site folder
 * (HMI.App.lines() -> system.tag.browse) to find the lines.
 * ========================================================================== */
(function (g) {
  'use strict';
  g.HMI.Site = {
    root: 'BFL',
    lines: ['Line01', 'Line02', 'Line03', 'Line04', 'Line05', 'Line06']
  };
})(window);
