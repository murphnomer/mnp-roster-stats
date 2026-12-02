// Adds an MSNTI ("Minimum Score Needed To Improve") column to Match Play Events series standings:
// the lowest score in the tournament being played (or the next one) that would raise each player's
// Result, given the series' "Dropped results" setting.
// Shared by the browser extension, the userscript and the loader (see build.mjs).

(function () {
  'use strict';

  // Already running (e.g. the bookmarklet was tapped twice): just make sure the column is there.
  if (window.__msnti) return window.__msnti.refresh();

  var dataBySeries = {};  // series id -> promise of { msnti: { playerId: text }, ... }
  var timer = null;

  function seriesId() {
    var m = location.pathname.match(/^\/series\/(\d+)/);
    return m ? m[1] : null;
  }

  function getJson(path) {
    return fetch(location.origin + path, { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
      .then(function (r) {
        if (!r.ok) throw new Error(path + ': HTTP ' + r.status);
        return r.json();
      })
      .then(function (j) { return j.data || j; });
  }

  function headerRow(table) {
    return table.tHead ? table.tHead.rows[0] : table.rows[0];
  }

  function cellText(c) {
    return c.textContent.replace(/\s+/g, ' ').trim().toLowerCase();
  }

  // The standings table is the one with Player and Result columns.
  function findTable() {
    return Array.prototype.find.call(document.querySelectorAll('table'), function (t) {
      var row = headerRow(t);
      if (!row) return false;
      var texts = Array.prototype.map.call(row.cells, cellText);
      return texts.indexOf('player') !== -1 && texts.indexOf('result') !== -1;
    });
  }

  // The rightmost tournament column links to that tournament's page.
  function rightmostTournamentId(table) {
    var links = headerRow(table).querySelectorAll('a[href*="/tournaments/"]');
    var m = links.length && links[links.length - 1].getAttribute('href').match(/\/tournaments\/(\d+)/);
    return m ? m[1] : null;
  }

  function fmt(v) {
    return String(Math.round(v * 100) / 100);
  }

  function load(sid, lastIdFromTable) {
    return getJson('/api/series/' + sid + '?includeDetails=true').then(function (d) {
      var ids = (d.tournamentIds || []).map(String);
      var lastId = lastIdFromTable || ids[ids.length - 1];
      var status = lastId ? getJson('/api/tournaments/' + lastId) : Promise.resolve(null);
      return status.then(function (t) {
        // A tournament that isn't finished is the one being played: leave its live scores out.
        var live = t && t.status !== 'completed' ? t : null;
        return compute(d, ids, live);
      });
    });
  }

  // Series points by finishing place (the same whatever the field size), for scorings whose table we
  // know or can tell from the setting's name. Match Play works these out on its server, so:
  //  - "95% modified decay" and "90% decay" were worked out from real results (series 5315 and 5410).
  //  - The others follow the pattern in their names: "50% decay" like 90% decay, "Linear 150"
  //    (150/149/148...), "Top 25" (25/24/23...), "PAPA 200" (200/190/185/184...), "Eurovision"
  //    (12/10/8/7/6...), and custom scoring's own points list.
  // Places past the end of the table get 0. Null for any other scoring.
  function pointsByPlace(d) {
    var s = d.scoring || '';
    var pts = [];
    var m;
    if (s === 'bg_95_pct_mod_de') {
      // Drops of 5, 5, 5, 4, 4, 4, 3, 3, 3, 2, 2, 2, then 1 per place: 100/95/90/85/81/77/73/70/67/64/62/60/58/57...
      var steps = [5, 5, 5, 4, 4, 4, 3, 3, 3, 2, 2, 2];
      pts = [100];
      while (pts[pts.length - 1] > 1) pts.push(pts[pts.length - 1] - (steps[pts.length - 1] || 1));
    } else if ((m = s.match(/^bg_(\d+)_percent_de$/))) {
      // N% decay: 100 x (N/100)^(place - 1), rounded, e.g. 100/90/81/73/66/59...
      for (var k = 0, v = 100; Math.round(v) >= 1; k++, v *= m[1] / 100) pts.push(Math.round(v));
    } else if ((m = s.match(/^bg_(?:linear|top)_?(\d*)$/))) {
      // Linear N (default 100) and Top N: N/N-1/N-2... down to 1.
      for (var top = Number(m[1] || 100); top >= 1; top--) pts.push(top);
    } else if ((m = s.match(/^bg_papa_?(\d*)$/))) {
      // PAPA N (default 100): N, N-10, N-15, then 1 less per place.
      var first = Number(m[1] || 100);
      pts = [first, first - 10];
      for (var p = first - 15; p >= 1; p--) pts.push(p);
    } else if (s === 'bg_eurovision') {
      pts = [12, 10, 8, 7, 6, 5, 4, 3, 2, 1];
    } else if (d.scoringCustom && Array.isArray(d.scoringCustom.points)) {
      pts = d.scoringCustom.points.map(Number);
    }
    if (!pts.length) return null;
    while (pts.length < 300) pts.push(0);
    return pts;
  }

  // Check a points table against the series' own completed tournaments: each one's scores, highest first,
  // must split into runs of equal scores that each match a single place or a tie (the rounded average of
  // the places it covers). Returns false at the first tournament the table can't explain.
  function tableMatches(ladder, tournaments) {
    return tournaments.every(function (byPlayer) {
      var v = Object.keys(byPlayer).map(function (pid) { return Number(byPlayer[pid]); })
        .sort(function (a, b) { return b - a; });
      for (var p = 0; p < v.length;) {
        var run = 1;
        while (p + run < v.length && v[p + run] === v[p]) run++;
        // A run of equal scores is one or more tie groups; take the longest group that fits, then repeat.
        var matched = false;
        for (var g = run; g >= 1 && !matched; g--) {
          var sum = 0;
          for (var i = p; i < p + g; i++) sum += ladder[i] || 0;
          if (Math.round(sum / g) === v[p]) { p += g; matched = true; }
        }
        if (!matched) return false;
      }
      return true;
    });
  }

  function ordinal(n) {
    var s = ['th', 'st', 'nd', 'rd'];
    var v = n % 100;
    return n + (s[(v - 20) % 10] || s[v] || s[0]);
  }

  // The worst finish whose points still beat the threshold: a place on its own ("5th"), or a two-way tie
  // for it ("T5th"), where the tied players share the average of the two places' points, rounded. Ties
  // of three or more aren't considered. Returns 'any' when every finish is enough, null when none is.
  function placeNeeded(ladder, threshold, fieldSize) {
    var last = fieldSize ? Math.min(fieldSize, ladder.length) : ladder.length;
    if (ladder[last - 1] > threshold) return 'any';
    var worst = null;
    for (var k = 0; k < last; k++) {
      if (ladder[k] <= threshold) break;
      worst = ordinal(k + 1);
      if (k + 1 < last && Math.round((ladder[k] + ladder[k + 1]) / 2) > threshold) worst = 'T' + ordinal(k + 1);
      else break;
    }
    return worst;
  }

  function compute(d, ids, live) {
    var past = ids.filter(function (id) { return !live || id !== String(live.tournamentId); });
    // How many results count toward Result once the tournament being played is added. The setting is
    // stored as removedResults: -N = best N kept, 0 = all results used, +N = worst N dropped
    // (missed tournaments count as 0).
    var removed = d.removedResults || 0;
    var kept = removed < 0 ? -removed : removed > 0 ? past.length + 1 - removed : Infinity;
    var keptText = removed < 0 ? 'best ' + kept + ' kept' : removed > 0 ? 'worst ' + removed + ' dropped' : 'all results used';

    var points = d.tournamentPoints || {};
    var scores = {};
    var whole = true;
    past.forEach(function (tid) {
      var byPlayer = points[tid] || {};
      Object.keys(byPlayer).forEach(function (pid) {
        var v = Number(byPlayer[pid]);
        if (byPlayer[pid] === null || !isFinite(v)) return;
        if (v % 1) whole = false;
        (scores[pid] = scores[pid] || []).push(v);
      });
    });

    // Places are only shown when the points table reproduces this series' own completed tournaments.
    var pastPoints = past.map(function (tid) { return points[tid] || {}; });
    var ladder = pointsByPlace(d);
    if (ladder && !tableMatches(ladder, pastPoints)) ladder = null;
    // The field for the "any finish is enough" check: the tournament in progress, or else the largest so far.
    var fieldSize = live
      ? Object.keys(points[live.tournamentId] || {}).length
      : Math.max.apply(null, [0].concat(pastPoints.map(function (t) { return Object.keys(t).length; })));

    var msnti = {};
    var thresholds = {};
    var detail = {};
    (d.standings || []).concat(d.players || []).forEach(function (p) {
      var pid = String(p.playerId);
      if (pid in msnti) return;
      var mine = (scores[pid] || []).slice().sort(function (a, b) { return b - a; });
      if (kept <= 0) {
        msnti[pid] = '–';
        detail[pid] = 'No results count toward Result with this setting.';
        return;
      }
      // To raise Result, the new score has to beat the lowest score that would still be counted.
      // With fewer counted results than that, any score above 0 adds to Result.
      var threshold = kept <= mine.length ? mine[kept - 1] : 0;
      thresholds[pid] = threshold;
      msnti[pid] = whole ? fmt(threshold + 1) : '> ' + fmt(threshold);
      detail[pid] = threshold
        ? 'Lowest counted score: ' + fmt(threshold) + ' (' + keptText + ').'
        : 'Fewer than ' + kept + ' counted results, so any score adds to Result (' + keptText + ').';
      if (ladder) {
        var place = placeNeeded(ladder, threshold, fieldSize);
        msnti[pid] += ' (' + (place || '–') + ')';
        detail[pid] += place === 'any' ? ' Any finish is enough.'
          : !place ? " Even 1st place wouldn't raise Result."
          : place.charAt(0) === 'T' ? ' Needs at least a tie for ' + place.slice(1) + '.'
          : ' Needs ' + place + ' place or better.';
      }
    });

    return {
      msnti: msnti,
      thresholds: thresholds,
      detail: detail,
      liveId: live ? String(live.tournamentId) : null,
      headerTitle: 'Minimum Score Needed To Improve: the lowest score in ' +
        (live ? live.name + ' (in progress, not counted here)' : 'the next tournament') +
        " that would raise the player's Result."
    };
  }

  function render(table, data) {
    var head = headerRow(table);
    var resultIdx = Array.prototype.map.call(head.cells, cellText).indexOf('result');
    var th = head.querySelector('[data-msnti]');
    if (!th && resultIdx !== -1) {
      var resultTh = head.cells[resultIdx];
      th = document.createElement(resultTh.tagName);
      th.className = resultTh.className;
      th.setAttribute('data-msnti', '');
      th.textContent = 'MSNTI';
      head.insertBefore(th, resultTh);
    }
    if (th && th.title !== data.headerTitle) th.title = data.headerTitle;
    var width = head.cells.length;
    // While a tournament is in progress, compare each player's live score in its column (as the table
    // shows it right now) with their MSNTI.
    var liveIdx = -1;
    if (data.liveId) {
      addStyles();
      var liveLink = head.querySelector('a[href*="/tournaments/' + data.liveId + '"]');
      liveIdx = liveLink ? Array.prototype.indexOf.call(head.cells, liveLink.closest('th,td')) : -1;
    }

    Array.prototype.forEach.call(table.tBodies, function (body) {
      Array.prototype.forEach.call(body.rows, function (row) {
        var link = row.querySelector('a[href*="/players/"]');
        if (!link) {
          // Divider rows (e.g. "A DIVISION CUTOFF") span the whole table.
          if (row.cells.length === 1 && row.cells[0].colSpan > 1 && row.cells[0].colSpan !== width) {
            row.cells[0].colSpan = width;
          }
          return;
        }
        var playerCell = link.closest('td,th');
        var pid = (link.getAttribute('href').match(/\/players\/(\d+)/) || [])[1];
        var td = row.querySelector('[data-msnti]');
        if (!td) {
          td = document.createElement('td');
          td.className = playerCell.className.replace(/\btext-left\b/, 'text-center');
          td.setAttribute('data-msnti', '');
        }
        if (td.previousElementSibling !== playerCell) row.insertBefore(td, playerCell.nextElementSibling);
        var text = data.msnti[pid] || '–';
        if (td.textContent !== text) td.textContent = text;
        var title = data.detail[pid] || '';

        // Players in the tournament in progress (a number in its column rather than "–") get their name,
        // MSNTI and Result in bold; MSNTI turns green when the live score already reaches it, red when
        // it doesn't. Everyone else stays as normal.
        var liveCell = liveIdx !== -1 ? row.cells[liveIdx] : null;
        var live = liveCell ? parseFloat(liveCell.textContent.replace(/,/g, '')) : NaN;
        var playing = !isNaN(live);
        var threshold = data.thresholds[pid];
        var ahead = playing && threshold !== undefined && live > threshold;
        var behind = playing && threshold !== undefined && live <= threshold;
        [playerCell, td, td.nextElementSibling].forEach(function (cell) {
          if (cell && cell.classList.contains('msnti-bold') !== playing) cell.classList.toggle('msnti-bold', playing);
        });
        td.classList.toggle('msnti-ahead', ahead);
        td.classList.toggle('msnti-behind', behind);
        if (playing) {
          title += ' Current score in the tournament in progress: ' + fmt(live) +
            (ahead ? ' (enough to improve).' : ' (not enough yet).');
        }
        if (td.title !== title) td.title = title;
      });
    });
    if (!table.hasAttribute('data-msnti-table')) table.setAttribute('data-msnti-table', '');
  }

  // Colors match the site's own green and red, with lighter shades for its dark mode (a "dark" class
  // on the body).
  function addStyles() {
    if (document.getElementById('msnti-style')) return;
    var style = document.createElement('style');
    style.id = 'msnti-style';
    style.textContent =
      'td.msnti-bold, td.msnti-bold a { font-weight: 700; }' +
      'td[data-msnti].msnti-ahead { color: rgb(4 120 87); }' +
      'td[data-msnti].msnti-behind { color: rgb(185 28 28); }' +
      '.dark td[data-msnti].msnti-ahead { color: rgb(52 211 153); }' +
      '.dark td[data-msnti].msnti-behind { color: rgb(248 113 113); }';
    document.head.appendChild(style);
  }

  function renderError(table, err) {
    console.error('[MSNTI]', err);
    render(table, { msnti: {}, thresholds: {}, detail: {}, headerTitle: 'MSNTI could not load: ' + err.message });
  }

  // Add or repair the column on the current page. Resolves to true when a standings table was handled.
  function apply() {
    var sid = seriesId();
    var table = sid && findTable();
    if (!table) return Promise.resolve(false);
    if (!dataBySeries[sid]) dataBySeries[sid] = load(sid, rightmostTournamentId(table));
    return dataBySeries[sid].then(function (data) {
      var current = findTable();  // the site may have redrawn the table while the data loaded
      if (current) render(current, data);
      return true;
    }, function (err) {
      var current = findTable();
      if (current) renderError(current, err);
      return true;
    });
  }

  // Re-check shortly after the page changes (navigation, or the site redrawing the table). The checks
  // make no changes when everything is already in place, so they don't retrigger themselves.
  new MutationObserver(function () {
    if (timer) return;
    timer = setTimeout(function () {
      timer = null;
      apply();
    }, 100);
  }).observe(document.documentElement, { childList: true, subtree: true });

  window.__msnti = { refresh: apply };
  return apply();
})();
