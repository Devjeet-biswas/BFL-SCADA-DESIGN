/* =============================================================================
 * history.js  -  Tag historian (equivalent of Ignition Tag History)
 *
 * Records every tag with history:true of installed equipment, all lines:
 *   raw tier   1 s samples, 1 h ring buffer
 *   long tier  30 s averages, 24 h ring buffer
 * query(path, seconds) / queryRange(path, t0, t1) pick the tier that covers the range
 * (Ignition: tag history query with an aggregation mode). Trends and sparklines read
 * from here, never from screen state. backfill() is used by the simulation only.
 * Archive (simulation only): history from before the HMI started (up to 7 days) is not
 * stored here; queryRange asks the archive provider set with setArchive() for that part.
 * The simulation's provider is a seeded process model, so the same window always gives
 * the same curves (sim-archive.js). In Ignition the historian holds the real data.
 * ========================================================================== */
(function (g) {
  'use strict';
  var HMI = g.HMI;
  var T = HMI.Tags;

  var SIZE = 3600;          // raw samples per tag (1 h at 1 s)
  var LSTEP = 30;           // long tier step, s
  var LSIZE = 2880;         // long samples per tag (24 h at 30 s)
  var times = new Float64Array(SIZE), ltimes = new Float64Array(LSIZE);
  var head = 0, count = 0, lhead = 0, lcount = 0;
  var series = Object.create(null);   // path -> Float32Array (raw)
  var lseries = Object.create(null);  // path -> Float32Array (long)
  var acc = Object.create(null);      // path -> [sum, n] for the running long bucket
  var bucket = 0;                     // start time of the running long bucket
  var paths = [];
  var timer = null;
  var liveSince = 0;                  // time the historian started recording (ms)
  var archive = null;                 // {values(path, t0, t1, stepS), events(root, t0, t1)} - simulation only
  var ARCHIVE_SPAN_S = 7 * 86400;

  /** False if the tag belongs to equipment the line reports as not installed. */
  function installed(path) {
    var parts = path.split('/');
    for (var i = parts.length - 1; i > 1; i--) {
      var pre = parts.slice(0, i).join('/');
      if (T.exists(pre + '/Installed') && !T.value(pre + '/Installed')) return false;
      if (T.exists(pre + '/Config/Installed') && !T.value(pre + '/Config/Installed')) return false;
    }
    return true;
  }

  /* array snapshots (thickness profile scans), kept separately */
  var arrays = Object.create(null);     // path -> {every, max, last, snaps: [{t, v}]}

  function closeBucket(tEnd) {
    ltimes[lhead] = tEnd;
    for (var i = 0; i < paths.length; i++) {
      var p = paths[i], a = acc[p];
      lseries[p][lhead] = a && a[1] ? a[0] / a[1] : NaN;
      acc[p] = [0, 0];
    }
    lhead = (lhead + 1) % LSIZE;
    if (lcount < LSIZE) lcount++;
  }

  var History = {
    RATE_MS: 1000, LONG_STEP_S: LSTEP, RAW_SPAN_S: SIZE, LONG_SPAN_S: LSTEP * LSIZE, ARCHIVE_SPAN_S: ARCHIVE_SPAN_S,

    /** Set the provider for history older than the start of recording (simulation only). */
    setArchive: function (a) { archive = a; },
    hasArchive: function () { return !!archive; },
    /** Oldest time a query can reach (ms). */
    oldest: function () { return archive ? Date.now() - ARCHIVE_SPAN_S * 1000 : Date.now() - LSTEP * LSIZE * 1000; },
    /** Start of recording; queries before it are served by the archive and marked simulated. */
    liveSince: function () { return liveSince || Date.now(); },
    /** Archived events (simulation: filter cleaning starts) of a line root before liveSince. */
    archiveEvents: function (root, t0, t1) { return archive && archive.events ? archive.events(root, t0, t1) : []; },

    /** Register all historized tags under root. Safe to call again. */
    register: function (root) {
      T.list(root).forEach(function (p) {
        var t = T.get(p);
        if (t.history && !series[p] && installed(p)) {
          series[p] = new Float32Array(SIZE).fill(NaN); lseries[p] = new Float32Array(LSIZE).fill(NaN); acc[p] = [0, 0];
          paths.push(p);
        }
      });
    },

    /** Keep the last `max` snapshots of an array tag, one every `every` seconds. */
    registerArray: function (path, every, max) {
      if (!arrays[path]) arrays[path] = { every: every, max: max, last: 0, snaps: [] };
    },
    arraySnapshots: function (path) { return arrays[path] ? arrays[path].snaps : []; },

    sample: function () {
      var now = Date.now();
      for (var ap in arrays) {
        var a = arrays[ap];
        if (now - a.last >= a.every * 1000) {
          a.last = now;
          var v = T.value(ap);
          if (v && v.length) { a.snaps.push({ t: now, v: v.slice() }); if (a.snaps.length > a.max) a.snaps.shift(); }
        }
      }
      if (!bucket) bucket = Math.floor(now / (LSTEP * 1000)) * LSTEP * 1000;
      while (now >= bucket + LSTEP * 1000) { bucket += LSTEP * 1000; closeBucket(bucket); }
      times[head] = now;
      for (var i = 0; i < paths.length; i++) {
        var t = T.get(paths[i]);
        var x = t && t.quality === 'Good' ? Number(t.value) : NaN;
        series[paths[i]][head] = x;
        if (x === x) { var c = acc[paths[i]]; c[0] += x; c[1]++; }
      }
      head = (head + 1) % SIZE;
      if (count < SIZE) count++;
    },

    start: function () { if (!timer) { liveSince = Date.now(); timer = setInterval(History.sample, History.RATE_MS); } },
    stop: function () { clearInterval(timer); timer = null; },

    /** Samples of the last `seconds` (raw tier). Returns {t:[], v:[]} oldest first. */
    query: function (path, seconds) {
      if (seconds > SIZE) { var n2 = Date.now(); return History.queryRange(path, n2 - seconds * 1000, n2); }
      var s = series[path], out = { t: [], v: [] };
      if (!s || !count) return out;
      var n = Math.min(count, Math.max(1, Math.round(seconds * 1000 / History.RATE_MS)));
      for (var i = n; i >= 1; i--) {
        var idx = (head - i + SIZE) % SIZE;
        out.t.push(times[idx]); out.v.push(s[idx]);
      }
      return out;
    },

    /** Samples between t0 and t1 (ms). Raw tier where it covers t0, else the long tier
     *  (plus raw samples after the last closed long bucket). Oldest first. */
    queryRange: function (path, t0, t1) {
      var out = { t: [], v: [], step: 1 };
      var s = series[path]; if (!s) return out;
      if (archive && liveSince && t0 < liveSince) {          // part before the start of recording: archive (simulated)
        var aEnd = Math.min(t1, liveSince - 1), span = (aEnd - t0) / 1000;
        var steps = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600], st = steps[steps.length - 1];
        for (var si = 0; si < steps.length; si++) if (span / steps[si] <= 2400) { st = steps[si]; break; }
        var a = archive.values(path, t0, aEnd, st);
        a.step = st; a.archivedUntil = liveSince;
        if (t1 >= liveSince) {
          var b = History.queryRange(path, liveSince, t1);
          a.t = a.t.concat(b.t); a.v = a.v.concat(b.v);
        }
        return a;
      }
      var rawStart = count ? times[(head - count + SIZE) % SIZE] : Infinity;
      var i, idx;
      if (t0 >= rawStart - 1000) {
        for (i = count; i >= 1; i--) { idx = (head - i + SIZE) % SIZE; if (times[idx] >= t0 && times[idx] <= t1) { out.t.push(times[idx]); out.v.push(s[idx]); } }
        return out;
      }
      out.step = LSTEP;
      var ls = lseries[path], lastLong = 0;
      for (i = lcount; i >= 1; i--) {
        idx = (lhead - i + LSIZE) % LSIZE;
        var tm = ltimes[idx] - LSTEP * 500;          // bucket centre
        lastLong = ltimes[idx];
        if (tm >= t0 && tm <= t1) { out.t.push(tm); out.v.push(ls[idx]); }
      }
      for (i = count; i >= 1; i--) {                   // newest part not yet in a long bucket
        idx = (head - i + SIZE) % SIZE;
        if (times[idx] > lastLong && times[idx] >= t0 && times[idx] <= t1) { out.t.push(times[idx]); out.v.push(s[idx]); }
      }
      return out;
    },

    /** Simulation backfill: fill both tiers for `seconds` before now with fn(path, t) values.
     *  Only for an empty historian (called once at start). */
    backfill: function (seconds, fn) {
      var now = Date.now(), i, k, p;
      bucket = Math.floor(now / (LSTEP * 1000)) * LSTEP * 1000;
      var nl = Math.min(LSIZE, Math.floor(seconds / LSTEP));
      for (k = 0; k < nl; k++) {
        var te = bucket - (nl - 1 - k) * LSTEP * 1000;
        ltimes[k] = te;
        for (i = 0; i < paths.length; i++) { p = paths[i]; lseries[p][k] = fn(p, te - LSTEP * 500); }
      }
      lhead = nl % LSIZE; lcount = nl;
      var nr = Math.min(SIZE - 1, seconds);
      for (k = 0; k < nr; k++) {
        var tr = now - (nr - k) * 1000;
        times[k] = tr;
        for (i = 0; i < paths.length; i++) { p = paths[i]; series[p][k] = fn(p, tr); }
      }
      head = nr % SIZE; count = nr;
      for (i = 0; i < paths.length; i++) acc[paths[i]] = [0, 0];
    },

    isHistorized: function (path) { return !!series[path]; },
    paths: function (prefix) { return prefix ? paths.filter(function (p) { return p.indexOf(prefix + '/') === 0; }) : paths.slice(); }
  };

  HMI.History = History;
})(window);
