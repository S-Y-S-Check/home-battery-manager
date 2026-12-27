/*
 * HbmToday (0.7.0): "De dag van je accu" on tab Vandaag, one day of the
 * battery in one drawing. 0.7.2 (chosen by the owner): a low one in one frame:
 * at the top a coloured band with what the battery does, under it a line for
 * how full it is with the price of every quarter as calm bars behind it, and
 * the sun with the use. Left of "now" as it was measured (fainter, on grey),
 * right of it the plan. Above it why the plan does this, under it a legend of
 * what is there. A tap, a finger that slides over it or the arrow keys tell
 * one quarter in plain words.
 *
 *   HbmToday.span(now, k, iso)   the day of now (k = 0) or the next one (1)
 *   HbmToday.cells(r, o)         what is known of every quarter of it
 *   HbmToday.layout(cells, box)  where everything stands: numbers only
 *   HbmToday.notes(p, cells, o)  the arrow and the bracket above it
 *   HbmToday.words(p, cell)      one quarter in words: { head, lines, sun,
 *                                more }, more: the use the plan expects
 *   HbmToday.story(p, cells)     the whole day in words, for whoever does
 *                                not see the drawing
 *   HbmToday.course(cells)       the stretches of that story, for a sentence
 *   HbmToday.later(p, cells)     what comes after midnight, in one line
 *   HbmToday.reaches(o)          is anything of tomorrow known?
 *   HbmToday.create(p)           the part itself, see there
 *
 * No clock and no time zone in here: iso(ms) and hm(ms) of the page say
 * which day and which time it is, so a day on which the clock changes just
 * has 92 or 100 quarters.
 *
 * This file is the original; settings/index.html carries an exact copy
 * inside its script. After a change: Prettier, then
 * "node scripts/copy-report.cjs". Plain ES5, as the rest of the page.
 */
(function (root) {
  'use strict';

  var Q = 900000; // a quarter of an hour, in ms
  var FLAT = 0.03; // less than 3 ct between cheapest and dearest: a flat day
  var PCT = '\u00a0%';
  // The colour of what the battery does: it takes in from the grid or (with
  // stripes) from the own sun, waits, supplies the house, or gives a fixed
  // power (a sale, or a block of the week schedule).
  var TONE = {
    charge: 'in',
    sun: 'sun',
    self: 'out',
    hold: 'keep',
    res: 'keep',
    idle: 'keep',
    empty: 'keep',
    full: 'keep',
    dis: 'fix',
    sell: 'fix',
  };

  function num(v) {
    return typeof v === 'number' && isFinite(v);
  }
  // A number that may come as text; null for anything else (Number(null)
  // is 0).
  function val(v) {
    if (v === null || v === undefined || v === '') return null;
    return num(Number(v)) ? Number(v) : null;
  }
  function r2(v) {
    return Math.round(v * 100) / 100;
  }
  // About how wide a word is in the drawing (13 px), a hair on the safe side:
  // the narrow and the wide letters of the usual fonts apart.
  function wide(word) {
    var n = function (some) {
      return (String(word).match(some) || []).length;
    };
    return Math.ceil(
      7.5 * String(word).length -
        4 * n(/[ijl.,:'\s]/g) -
        2.8 * n(/[frt]/g) +
        3.5 * n(/[mwMW%]/g)
    );
  }
  function msOf(t) {
    return t < 1e11 ? t * 1000 : t;
  }

  // The first and the last moment of a day, found by asking the page for the
  // date of the quarters around now.
  function span(now, k, iso) {
    var from = Math.floor(now / Q) * Q;
    var date = iso(from);
    var i;
    for (i = 0; i < 104 && iso(from - Q) === date; i++) from -= Q;
    var to = from;
    for (var d = 0; d <= k; d++) {
      from = to;
      date = iso(from);
      for (i = 0; i < 104 && iso(to) === date; i++) to += Q;
    }
    return { start: from, end: to, n: Math.round((to - from) / Q) };
  }

  // By the time of its quarter; "last" is the last one with a value.
  function byTime(list, has) {
    var out = { at: {}, last: null };
    (Array.isArray(list) ? list : []).forEach(function (x) {
      if (!x || !num(x.t) || !has(x)) return;
      var t = msOf(x.t);
      out.at[t] = x;
      if (out.last === null || t > out.last) out.last = t;
    });
    return out;
  }

  // What the battery did in a measured quarter: from its mean power, or
  // from its charge when the power is not known. Its stand-by is no
  // charging (the limits of measuredKind in the page).
  function didKind(m, from, min, max) {
    var d = num(m.soc) && num(from) ? m.soc - from : 0;
    var k = num(m.w)
      ? m.w < -40
        ? 'self'
        : m.w > 150
          ? 'charge'
          : 'hold'
      : d > 0.3
        ? 'charge'
        : d < -0.3
          ? 'self'
          : 'hold';
    if (k !== 'hold' || !num(m.soc)) return k;
    return m.soc <= min + 1 ? 'empty' : m.soc >= max - 1 ? 'full' : k;
  }
  // In self-consumption or holding only the own sun makes it fuller: d is how
  // much (%), in one quarter of the plan (row). One rule for the drawing and
  // the list of the blocks. Without that sun it is no charging: the plan of a
  // battery under its lower limit begins at that limit, also at night. While it
  // holds, the roof does not charge it.
  function takesSun(kind, d, row) {
    var roof = row ? val(row.rw) : null;
    var own = row ? val(row.dw) : null;
    if (kind === 'self')
      return (
        d >= 0.1 && (roof === null || own === null || roof + own > 0)
      );
    return (
      (kind === 'hold' || kind === 'res') &&
      d >= 0.15 &&
      (own === null || own > 0)
    );
  }
  // What it does in a quarter of the plan: the action (kind), and in
  // self-consumption or holding also what the charge does then. The sun
  // may charge it, or it has nothing to do. A fixed power (a block of the
  // week schedule, a sale) gives nothing any more at the lower limit.
  function planKind(kind, d, soc, min, max, row) {
    if ((kind === 'dis' || kind === 'sell') && soc !== null)
      return soc <= min + 1 && d > -0.02 && d < 0.1 ? 'empty' : kind;
    if (takesSun(kind, d, row)) return 'sun';
    if (kind === 'self') {
      if (d < -0.02 || soc === null) return 'self';
      return soc <= min + 1
        ? 'empty'
        : soc >= max - 0.5
          ? 'full'
          : 'idle';
    }
    return kind;
  }

  // Every quarter of the day o.start to o.end, from the answer of the app
  // (GET /ems/shadow). o: now; kind(row, t), the action of a plan row as
  // everywhere on the page; use(t), the use the plan expects (W or null).
  //   t, past, now   when it is
  //   by             'measured', 'plan' or null (nothing known)
  //   kind, w        what the battery does, and with how much power
  //   order          what the plan asks of it: that may be more than it has
  //   from, to       its charge at the start and the end, for the drawing
  //   soc            its charge at the end when it is known, else null
  //   p, est         the price, and whether it is an estimate
  //   use, sun, sunMeasured: W; the sun of roof and battery panels together
  //   next           after the end of the day (o.midnight): the night after it
  function cells(r, o) {
    var st = (r && r.status) || {};
    var l = st.last || {};
    var min = num(l.min) ? l.min : 10;
    var max = num(l.max) ? l.max : 100;
    var rows = byTime(st.plan && st.plan.rows, function () {
      return true;
    }).at;
    var did = byTime(r && r.today, function (m) {
      return num(m.soc) || num(m.w);
    });
    var sun = byTime(r && r.sun, function (s) {
      return num(s.w);
    }).at;
    var pr = st.prices || {};
    var days = Array.isArray(pr.days) ? pr.days : [];
    var len = (pr.intervalMin || 15) * 60000;
    // A price of the day itself is known; of a plan row it may be a guess.
    var known = function (t) {
      for (var k = 0; k < days.length; k++) {
        var d = days[k];
        if (!d || !Array.isArray(d.q) || !num(d.start)) continue;
        var i = Math.floor((t - d.start) / len);
        // A day with a hole says of each price which slot of it it is.
        if (Array.isArray(d.at)) i = d.at.indexOf(i);
        if (i >= 0 && i < d.q.length && num(d.q[i])) return d.q[i];
      }
      return null;
    };
    var out = [];
    var level = null; // the charge at the end of the quarter before
    for (var t = o.start; t < o.end; t += Q) {
      var past = t + Q <= o.now;
      var row = rows[t] || null;
      var m = did.at[t] || null;
      // Of the last hour the summary may not be there yet: then the plan.
      // Longer ago is a gap: the plan is not what happened.
      var late = past && did.last < t && t >= o.now - 4 * Q;
      var price = known(t);
      var c = {
        t: t,
        past: past,
        now: !past && t <= o.now,
        next: num(o.midnight) && t >= o.midnight,
        by: null,
        kind: null,
        order: null,
        w: null,
        from: null,
        to: null,
        soc: null,
        p: price === null && row ? val(row.p) : price,
        est: price === null && !!row && row.g === 1,
        use: o.use(t),
        sun: null,
        sunMeasured: false,
      };
      if (m && (past || (c.now && !row))) {
        c.by = 'measured';
        c.kind = didKind(m, level, min, max);
        c.w = num(m.w) ? m.w : null;
        c.soc = num(m.soc) ? m.soc : null;
      } else if (row && (!past || late)) {
        var before = rows[t - Q];
        var was = before ? val(before.soc) : val(l.soc);
        c.by = 'plan';
        c.soc = val(row.soc);
        c.order =
          row.tr === 1 && o.kind(row, t) === 'dis'
            ? 'sell'
            : o.kind(row, t);
        c.kind = planKind(
          c.order,
          c.soc !== null && was !== null ? c.soc - was : 0,
          c.soc,
          min,
          max,
          row
        );
        var w = /^D(\d+)$/.exec(String(row.a || ''));
        c.w = w ? Number(w[1]) : null;
      }
      if (c.by !== null) {
        // A charge that is not known: as before it, else the lowest line.
        c.to = c.soc !== null ? c.soc : level === null ? 0 : level;
        c.from = level === null ? c.to : level;
        if (c.soc !== null) level = c.soc;
      } else level = null;
      if (row && !past && (num(row.rw) || num(row.dw)))
        c.sun = (val(row.rw) || 0) + (val(row.dw) || 0);
      else if (sun[t] && t < o.now) {
        c.sun = sun[t].w;
        c.sunMeasured = true;
      }
      out.push(c);
    }
    return out;
  }

  // Which sun of this day there is to draw: measured (was), expected (will).
  // kwh: the forecast of the whole day, null without one. A forecast of
  // nearly nothing is a low line; without a forecast the zeros of the plan
  // are no forecast, and a meter that never gave anything is no sun.
  function sunOf(list, kwh) {
    var known = num(kwh);
    var some = function (measured) {
      return list.some(function (c) {
        return (
          num(c.sun) && c.sunMeasured === measured && (known || c.sun > 0)
        );
      });
    };
    return { was: some(true), will: some(false) };
  }

  // 0.7.2: one drawing in one frame, on one line of time. From the top: why
  // the plan does this (notes(), only when there is something to say); a band
  // with what the battery does, so the plan is in sight with an empty battery
  // too, as in 0.6.11 (owner, 26-12-2026); a row of words; how full it is, a
  // line with the price as calm bars behind it (owner, 26-12-2026: "versie
  // 2"); the sun with the use; the hours. What comes after midnight is said
  // under it. The heights are those on a phone.
  var BAND = 16;
  var ROW = 15; // the words between the band and the charge
  var SOC = 60;
  var SUN = 24;
  var FOOT = 16; // the hours
  var LINE = 14; // a row of words above the band
  var HOOK = 6; // a bracket between those words and the band
  // The bars leave this part of the lane they share with the line free, at the
  // top; and they stand on the lower limit, so the line of an empty battery
  // runs along their feet and not through them.
  var CALM = 0.25;
  var DASH = 14; // a bit of the line, before its name
  // The name of a stretch of the band: what is the same to the eye has one.
  var SAYS = {
    charge: 'in',
    sun: 'sun',
    self: 'out',
    hold: 'keep',
    idle: 'keep',
    res: 'res',
    empty: 'empty',
    full: 'full',
    dis: 'dis',
    sell: 'sell',
  };

  // What the band shows of a quarter. A fixed power that is asked of an empty
  // battery (a block of the week schedule, a sale) stands there as it is in
  // the plan, as in 0.6.11; the words of it say that the battery is empty.
  function shows(c) {
    return c.kind === 'empty' && (c.order === 'dis' || c.order === 'sell')
      ? c.order
      : c.kind;
  }

  // Where everything stands, in the units of the drawing. b: big (the wide
  // window), w, now (ms or null), min, max, res (%), sunKwh (see sunOf), left
  // and right, the room the words there need, and above, the height of the
  // notes. Nothing ever stands outside: a number that is off is cut off.
  function layout(list, b) {
    var n = list.length;
    var sun = sunOf(list, b.sunKwh);
    var sunny = sun.was || sun.will;
    var using = list.some(function (c) {
      return num(c.use) && c.use > 0;
    });
    var X0 = Math.max(36, b.left || 0);
    var X1 = b.w - Math.max(1, b.right || 0);
    var end = 2 + (b.above || 0); // the line of now stands out a little
    var lane = function (above, high) {
      var top = end + above;
      end = top + Math.round(high * (b.big ? 1.3 : 1));
      return { top: top, base: end };
    };
    var band = lane(0, BAND);
    var soc = lane(ROW, SOC);
    var power = sunny || using ? lane(4, SUN) : null;
    var x = function (i) {
      return r2(X0 + ((X1 - X0) * Math.max(0, Math.min(n, i))) / n);
    };
    // An empty battery still shows as a line above the foot.
    var y = function (s) {
      var part = Math.max(0, Math.min(100, s)) / 100;
      return r2(
        Math.min(soc.base - 2, soc.base - (soc.base - soc.top) * part)
      );
    };

    // The band, a stretch per thing it does; and the line of the charge, as
    // far as it is known, before now and after.
    var runs = [];
    var gaps = [];
    var level = [];
    list.forEach(function (c, i) {
      var hole = c.to === null;
      var into = hole ? gaps : runs;
      var key = hole
        ? c.past
          ? 'gap'
          : 'none'
        : SAYS[shows(c)] + (c.past ? '-past' : '');
      var last = into[into.length - 1];
      if (!last || last.key !== key || last.to !== i) {
        last = { key: key, from: i, to: i, x0: x(i), x1: x(i) };
        if (!hole) {
          last.says = SAYS[shows(c)];
          last.tone = TONE[shows(c)];
          last.past = c.past;
        }
        into.push(last);
      }
      last.to = i + 1;
      last.x1 = x(i + 1);
      if (hole) return;
      var line = level[level.length - 1];
      if (!line || line.to !== i || line.past !== c.past) {
        line = { past: c.past, from: i, to: i, pts: [[x(i), y(c.from)]] };
        level.push(line);
      }
      line.to = i + 1;
      line.pts.push([x(i + 1), y(c.to)]);
    });

    // The prices, behind that line. Below zero a bar hangs under the line of
    // zero.
    var known = list
      .map(function (c) {
        return c.p;
      })
      .filter(num);
    var lo = known.length ? Math.min.apply(null, known) : 0;
    var hi = known.length ? Math.max.apply(null, known) : 0;
    var flat = hi - lo < FLAT;
    var floor = lo;
    var roof = hi;
    if (lo < 0) roof = Math.max(hi, lo + FLAT, 0);
    else if (flat) {
      floor = (lo + hi) / 2 - FLAT;
      roof = floor + FLAT * 1.7;
    } else floor = Math.max(0, lo - (hi - lo) * 0.35);
    var S0 = r2(soc.top + (soc.base - soc.top) * CALM);
    var S1 = num(b.min) && b.min > 0 ? y(b.min) : soc.base;
    var py = function (p) {
      var part = (roof - p) / (roof - floor);
      return r2(S0 + (S1 - S0) * Math.max(0, Math.min(1, part)));
    };
    var zero = lo < 0 ? py(0) : S1;
    var bw = (X1 - X0) / n;
    var bars = [];
    list.forEach(function (c, i) {
      if (!num(c.p)) return;
      var a = py(c.p);
      var top = Math.min(a, zero);
      var high = Math.max(1, Math.abs(a - zero));
      bars.push({
        i: i,
        x: r2(X0 + bw * (i + 0.12)),
        w: r2(bw * 0.76),
        y: r2(Math.min(top, S1 - high)),
        h: r2(high),
        est: c.est,
        past: c.past,
      });
    });

    // The use the plan counts with, a point per hour, and the sun: in one lane
    // and on one scale (W), its top is the most of both.
    var useMax = 0;
    var use = [];
    var line = null;
    var top = 100; // W; a trifle of sun is no mountain
    list.forEach(function (c) {
      if (num(c.use)) useMax = Math.max(useMax, c.use);
      if (sunny && num(c.sun)) top = Math.max(top, c.sun);
    });
    top = Math.max(top, useMax);
    var RISE = power ? power.base - power.top : 0;
    var watt = function (w) {
      return r2(power.base - (RISE * Math.max(0, w)) / top);
    };
    for (var i = 0; i < n; i += 4) {
      var hour = list.slice(i, i + 4).filter(function (c) {
        return num(c.use);
      });
      if (!hour.length || !(useMax > 0)) {
        line = null;
        continue;
      }
      var mean =
        hour.reduce(function (s, c) {
          return s + Math.max(0, c.use);
        }, 0) / hour.length;
      if (line === null) use.push((line = []));
      line.push([x(i + 2), watt(mean)]);
    }

    // The sun: a stretch as far as it is known, measured or expected, each
    // quarter as high as its number: above the use there is sun to spare.
    // Only when all of it would get lost beside a house that uses much, the
    // whole hill is drawn higher: its top is a line that can be seen.
    var suns = [];
    var shown = function (c) {
      return num(c.sun) && (c.sunMeasured ? sun.was : sun.will);
    };
    var most = Math.max.apply(
      null,
      list.map(function (c) {
        return shown(c) ? c.sun : 0;
      })
    );
    var lift = most > 0 ? Math.max(1, (2 * top) / (RISE * most)) : 1;
    var sunY = function (w) {
      return watt(w * lift);
    };
    if (sunny)
      list.forEach(function (c, i) {
        if (!shown(c)) return;
        var last = suns[suns.length - 1];
        if (!last || last.to !== i || last.measured !== c.sunMeasured) {
          last = { measured: c.sunMeasured, from: i, to: i, pts: [] };
          last.pts.push([x(i), sunY(c.sun)]);
          suns.push(last);
        }
        last.to = i + 1;
        last.pts.push([r2((x(i) + x(i + 1)) / 2), sunY(c.sun)]);
        // Its last quarter goes on to its end.
        var next = list[i + 1];
        if (!next || !num(next.sun) || next.sunMeasured !== c.sunMeasured)
          last.pts.push([x(i + 1), sunY(c.sun)]);
      });

    var start = n ? list[0].t : 0;
    var nowX =
      num(b.now) && n && b.now >= start && b.now < list[n - 1].t + Q
        ? r2(X0 + ((X1 - X0) * (b.now - start)) / (n * Q))
        : null;
    var night = -1; // the first quarter of the day after it
    list.forEach(function (c, i) {
      if (night < 0 && c.next) night = i;
    });
    return {
      w: b.w,
      h: end + FOOT,
      n: n,
      x0: X0,
      x1: X1,
      top: band.top,
      base: end,
      band: band,
      soc: soc,
      power: power,
      x: x,
      y: y,
      runs: runs,
      gaps: gaps,
      level: level,
      bars: bars,
      zero: lo < 0 ? zero : null,
      lo: known.length ? [lo, py(lo)] : null,
      hi: known.length ? [hi, py(hi)] : null,
      flat: flat,
      sun: sunny ? { was: sun.was, will: sun.will } : null,
      suns: suns,
      use: use,
      useMax: useMax,
      now: nowX,
      night: night < 1 ? null : night,
      full: y(num(b.max) ? b.max : 100),
      empty: num(b.min) && b.min > 0 ? y(b.min) : soc.base,
      res: num(b.res) && b.res > 0 ? y(b.res) : null,
      // The quarter under a point of the drawing.
      at: function (px) {
        var i = Math.floor(((px - X0) / (X1 - X0)) * n);
        return Math.max(0, Math.min(n - 1, i));
      },
    };
  }

  // A sentence with a capital and a full stop.
  function sentence(s) {
    var x = String(s).trim();
    x = x.charAt(0).toUpperCase() + x.slice(1);
    return /[.!?…]$/.test(x) ? x : x + '.';
  }

  // One quarter in words. p.stamp: of when the prices are, when there are no
  // new ones ('' otherwise). p: t(key, map) for settings.day, hm(ms), eur(v, d),
  // watt(w), step(t, price) → { step, flat } or null, word(step), steers
  // (the plan is carried out) and live: what it does now, { text, soc }, or
  // { away, soc } while it gives no data; and sun, the sun of now as the
  // meters give it (W), when they do.
  // Measured says what it did, a plan that is carried out what it will do,
  // and one that is not what the app would do.
  function words(p, c) {
    var t = p.t;
    var at = c.now ? t('at_now') : p.hm(c.t);
    if (c.next) at = t('at_next', { at: at });
    var soc = c.soc;
    var does = null;
    var state = false; // "is empty": the charge stands behind it in brackets
    if (c.now && p.live && p.live.text) {
      does = p.live.text;
      if (num(p.live.soc)) soc = p.live.soc;
    } else if (c.kind !== null) {
      state = c.kind === 'empty' || c.kind === 'full';
      if (c.by === 'measured')
        does =
          num(c.w) && !state && c.kind !== 'hold'
            ? t('was_' + c.kind + '_w', { w: p.watt(Math.abs(c.w)) })
            : t('was_' + c.kind);
      else
        does = t((p.steers && !c.past ? 'will_' : 'would_') + c.kind, {
          w: num(c.w) ? p.watt(c.w) : '',
        });
    }
    var away = c.now && p.live && p.live.away;
    var head = away
      ? t(num(p.live.soc) ? 'head_away' : 'gap', {
          at: at,
          pct: Math.round(p.live.soc),
        })
      : does === null
        ? t(c.past ? 'gap' : 'no_plan', { at: at })
        : !num(soc)
          ? t('head_bare', { at: at, does: does })
          : t(state ? 'head_state' : 'head', {
              at: at,
              does: does,
              pct: Math.round(soc),
            });
    var lines = [];
    if (shows(c) !== c.kind && num(c.w))
      lines.push(t('asks_empty', { w: p.watt(c.w) }));
    if (num(c.p)) {
      var s = p.step(c.t, c.p);
      lines.push(
        t(
          c.est
            ? c.now
              ? 'price_est_now'
              : 'price_est'
            : c.now
              ? 'price_now'
              : c.past
                ? 'price_was'
                : 'price_then',
          {
            eur: p.eur(c.p, 3),
            word:
              c.p < 0
                ? t('price_below')
                : s
                  ? t('price_word', { word: p.word(s.step) })
                  : '',
          }
        )
      );
      if (p.stamp) lines.push(sentence(p.stamp));
    } else lines.push(t('price_none'));
    // Now as it is measured, not as it was expected. In the dark nothing: no
    // sun is no news then.
    var read =
      c.now &&
      p.live &&
      num(p.live.sun) &&
      (p.live.sun > 0 || (num(c.sun) && c.sun > 0));
    var sun = read ? p.live.sun : c.sun;
    return {
      head: head,
      lines: lines,
      sun:
        num(sun) && (sun > 0 || read || c.sunMeasured)
          ? sentence(
              t(read || c.sunMeasured ? 'sun_was' : 'sun_will', {
                w: p.watt(sun),
              })
            )
          : '',
      more: num(c.use) ? sentence(t('use', { w: p.watt(c.use) })) : '',
    };
  }

  // When a quarter is, in a sentence: "om 17:15", "morgen om 03:00".
  function moment(p, c) {
    return p.t(c.next ? 'moment_next' : 'moment', { at: p.hm(c.t) });
  }

  // The cheapest and the dearest quarter in one sentence; '' without prices.
  function prices(p, list) {
    var known = list.filter(function (c) {
      return num(c.p);
    });
    if (!known.length) return '';
    var lo = known[0];
    var hi = known[0];
    known.forEach(function (c) {
      if (c.p < lo.p) lo = c;
      if (c.p > hi.p) hi = c;
    });
    var diff = hi.p - lo.p;
    // Not "the whole day" when a part of it has no price, nor of two days.
    var whole = known.length === list.length && p.day !== 'both';
    var key =
      diff < 0.0005
        ? whole
          ? 'day_same'
          : 'part_same'
        : diff < FLAT
          ? whole
            ? 'day_flat'
            : 'part_flat'
          : whole
            ? 'day_price'
            : 'part_price';
    var guess = known.some(function (c) {
      return c.est;
    });
    return (
      p.t(key, {
        lo: p.eur(lo.p, 3),
        a: moment(p, lo),
        hi: p.eur(hi.p, 3),
        b: moment(p, hi),
      }) +
      (guess ? ' ' + p.t('day_est') : '') +
      (p.stamp ? ' ' + sentence(p.stamp) : '')
    );
  }

  // What a quarter costs: "€ 0,262", "± € 0,443" when it is an estimate.
  function amount(p, c) {
    return (c.est ? '± ' : '') + p.eur(c.p, 3);
  }
  // Of what is still to come the quarter with the highest price, in the middle
  // of an hour with one price; null without a price, on a flat day, and when it
  // is more expensive now.
  function dearest(p, list) {
    var some = list.filter(function (c) {
      return num(c.p);
    });
    var prices = some.map(function (c) {
      return c.p;
    });
    var high = Math.max.apply(null, prices);
    if (!some.length || high - Math.min.apply(null, prices) < FLAT)
      return null;
    var now = null;
    var at = [];
    var hi = null;
    list.forEach(function (c, i) {
      if (c.now) now = c.p;
      if (c.past || c.now || !num(c.p)) return;
      if (hi === null || c.p > hi) at = [];
      if (hi === null || c.p >= hi) {
        hi = c.p;
        if (!at.length || at[at.length - 1] === i - 1) at.push(i);
      }
    });
    if (hi === null || (num(now) && hi < now + 0.0005)) return null;
    return at[Math.floor((at.length - 1) / 2)];
  }
  // The same in words, beside the price of now.
  function dearWords(p, list) {
    var i = dearest(p, list);
    if (i !== null) {
      // From when it costs that.
      while (i > 0 && list[i - 1].p === list[i].p && !list[i - 1].now)
        i--;
      return p.t('dear_next', {
        at: moment(p, list[i]),
        eur: amount(p, list[i]),
      });
    }
    return '';
  }

  // The sun of the day in words: what is expected of the whole day (the
  // number at "Zon, prijs en weer"), and when there was and will be most of
  // it. '' when nothing of it is drawn. From now to tomorrow: of tomorrow, and
  // only what is still to come.
  function sunWords(p, list) {
    var both = p.day === 'both';
    var seen = sunOf(list, p.sunKwh);
    var out = [];
    if (seen.will && num(p.sunKwh))
      out.push(
        p.t(both ? 'sun_day_next' : 'sun_day', { kwh: p.kwh(p.sunKwh) })
      );
    [
      [true, 'sun_top_was'],
      [false, 'sun_top_will'],
    ].forEach(function (x) {
      if (x[0] && both) return;
      var most = null;
      list.forEach(function (c) {
        if (c.sunMeasured !== x[0] || !num(c.sun) || !(c.sun > 0)) return;
        if (most === null || c.sun > most.sun) most = c;
      });
      if (most)
        out.push(p.t(x[1], { at: moment(p, most), w: p.watt(most.sun) }));
    });
    return out.map(sentence).join(' ');
  }

  // The use the plan counts with: when it is the most. '' without one.
  function useWords(p, list) {
    var most = null;
    list.forEach(function (c) {
      if (num(c.use) && c.use > 0 && (most === null || c.use > most.use))
        most = c;
    });
    return most
      ? p.t('use_day', { at: moment(p, most), w: p.watt(most.use) })
      : '';
  }

  // The power of a stretch: what most of its quarters have. A quarter that
  // went with it does something else, and the last one of a sale only gives
  // what is left.
  function power(r) {
    var n = {};
    var most = null;
    r.cells.forEach(function (c) {
      if (c.kind !== r.kind || !num(c.w)) return;
      n[c.w] = (n[c.w] || 0) + 1;
      if (most === null || n[c.w] > n[most]) most = c.w;
    });
    return most;
  }

  // Quarters that each do something else, as one stretch: named by what most
  // of them do, and by the charge when that says otherwise. An hour in which
  // it gets fuller is not told as supplying the house.
  function mixed(runs) {
    var r = { key: null, kind: null, cells: [] };
    var n = {};
    var kinds = {};
    runs.forEach(function (x) {
      r.cells = r.cells.concat(x.cells);
      n[x.key] = (n[x.key] || 0) + 1;
      kinds[x.key] = x.kind;
    });
    var most = function (tones) {
      return Object.keys(n).reduce(function (best, k) {
        if (tones && tones.indexOf(TONE[kinds[k]]) < 0) return best;
        return best === null || n[k] > n[best] ? k : best;
      }, null);
    };
    var from = null; // the charge at both ends, as far as it is known
    var to = null;
    r.cells.forEach(function (c) {
      if (from === null) from = c.from;
      if (c.to !== null) to = c.to;
    });
    var up = from === null ? 0 : to - from;
    var takes = ['in', 'sun'];
    var gives = ['out', 'fix'];
    var fits = up >= 1 ? takes : up <= -1 ? gives : null;
    r.key = most(null);
    if (fits && most(fits) !== null) {
      var against = fits === takes ? gives : takes;
      if (
        n[r.key] * 2 <= runs.length ||
        against.indexOf(TONE[kinds[r.key]]) >= 0
      )
        r.key = most(fits);
    }
    r.kind = kinds[r.key];
    return r;
  }

  // The stretches in which the battery does one thing. One or two quarters by
  // themselves go with the stretch before them; more in a row that each do
  // something else are a stretch.
  function stretches(p, list) {
    var runs = [];
    list.forEach(function (c) {
      var key =
        c.kind === null
          ? c.past
            ? 'gap'
            : 'none'
          : (c.by === 'measured'
              ? 'was_'
              : p.steers && !c.past
                ? 'will_'
                : 'would_') + c.kind;
      var last = runs[runs.length - 1];
      if (last && last.key === key) last.cells.push(c);
      else runs.push({ key: key, kind: c.kind, cells: [c] });
    });
    var merged = [];
    var add = function (r, always) {
      var last = merged[merged.length - 1];
      if (last && (always || last.key === r.key))
        last.cells = last.cells.concat(r.cells);
      else merged.push(r);
    };
    for (var i = 0; i < runs.length; i++) {
      var j = i;
      while (j < runs.length && runs[j].cells.length < 2) j++;
      if (j - i > 2) {
        add(mixed(runs.slice(i, j)), false);
        i = j - 1;
      } else add(runs[i], j > i);
    }
    return merged.filter(function (r) {
      return r.key !== 'none';
    });
  }
  // The main line of a part of the plan, for a sentence about it: the
  // stretches of the story, so that both name the same times: { kind, start,
  // end, by }, by how much fuller it makes the battery (%, below zero emptier).
  //   up, down   { by, end }: how much fuller or emptier it gets from there on,
  //              and until when: a cloud in between does not end it, a turn of
  //              MOVE % or more does, and so does an hour in which nothing
  //              changes
  //   full       when the battery was full for a quarter within it, else null
  var MOVE = 3;
  function course(list) {
    var all = stretches({ steers: true }, list).map(function (r) {
      var first = r.cells[0];
      var last = r.cells[r.cells.length - 1];
      var brim = r.cells.filter(function (c, i) {
        return i > 0 && c.kind === 'full';
      })[0];
      return {
        kind: r.kind,
        start: first.t,
        end: last.t + Q,
        by: num(first.from) && num(last.to) ? last.to - first.from : 0,
        full: brim ? brim.t : null,
      };
    });
    var far = function (i, way) {
      var most = { by: 0, end: all[i].end };
      var sum = 0;
      for (var j = i; j < all.length; j++) {
        var r = all[j];
        // What is asked of it is another thing.
        if (j > i && ['in', 'fix'].indexOf(TONE[r.kind]) >= 0) break;
        if (j > i && Math.abs(r.by) < 1 && r.end - r.start >= 4 * Q)
          break;
        sum += r.by * way;
        if (sum > most.by) most = { by: sum, end: r.end };
        if (sum <= 0 || most.by - sum >= MOVE) break;
      }
      return most;
    };
    all.forEach(function (r, i) {
      r.up = far(i, 1);
      r.down = far(i, -1);
    });
    return all;
  }
  function hours(p, r) {
    var to = p.hm(r.cells[r.cells.length - 1].t + Q);
    return p.hm(r.cells[0].t) + '–' + (to === '00:00' ? '24:00' : to);
  }
  // Does nothing change in it, so its charge is where it is, not where to?
  function still(r) {
    return ['empty', 'full', 'hold', 'idle', 'res'].indexOf(r.kind) >= 0;
  }

  // The day in words, and the one after it as far as it is drawn.
  function story(p, list) {
    var tell = function (some) {
      return stretches(p, some)
        .map(function (r) {
          var soc = r.cells[r.cells.length - 1].soc;
          var time = hours(p, r);
          if (r.key === 'gap') return p.t('story_gap', { time: time });
          var w = power(r);
          var does = p.t(r.key, {
            w: w === null ? '' : p.watt(Math.abs(w)),
          });
          return !num(soc)
            ? time + ' ' + does
            : p.t(still(r) ? 'story_at' : 'story_to', {
                time: time,
                does: does,
                pct: Math.round(soc),
              });
        })
        .join('; ');
    };
    var of = function (next) {
      return tell(
        list.filter(function (c) {
          return !!c.next === next;
        })
      );
    };
    var day = of(false);
    var night = of(true);
    return [
      day ? sentence(day) : '',
      night ? p.t('story_next', { story: sentence(night) }) : '',
      sunWords(p, list),
      useWords(p, list),
      prices(p, list),
    ]
      .filter(Boolean)
      .join(' ');
  }

  // What comes after midnight, in one line for a drawing that ends there:
  // when it charges from the grid, else the first thing it does for an hour or
  // more, of what begins before noon. list: the quarters of that day. Null
  // without a plan for it.
  function later(p, list) {
    var runs = stretches(p, list).filter(function (r) {
      return r.key !== 'gap' && r.cells[0].t < list[0].t + 48 * Q;
    });
    var first = function (tones) {
      return runs.filter(function (r) {
        return tones.indexOf(TONE[r.kind]) >= 0 && r.cells.length > 3;
      })[0];
    };
    var r = first(['in', 'fix']) || first(['out', 'sun']) || runs[0];
    if (!r) return null;
    var soc = r.cells[r.cells.length - 1].soc;
    return {
      tone: TONE[r.kind],
      says: SAYS[r.kind],
      text: p.t(
        !num(soc) ? 'then_bare' : still(r) ? 'then_at' : 'then_to',
        {
          time: hours(p, r),
          does:
            r.kind === 'sun'
              ? p.t('then_sun')
              : p.t('name_' + SAYS[r.kind]),
          pct: Math.round(soc),
        }
      ),
    };
  }

  // Why the plan does this, above the band, as in 0.6.11 (st.planNotes, from
  // planNotes in lib/ems/reasons.ts): an arrow from the price it charges for to
  // the price the house uses it at, with what a kWh brings (the difference less
  // the loss), and a bracket over a hold that keeps the charge for dearer
  // hours. Only of what is in sight; null when there is nothing to say.
  // size(word, bold): how wide a word is. x0, x1 and w: as in layout().
  // The rows are counted from the band up, so y is below zero:
  //   high     the room it all takes
  //   hooks    the brackets over the band: { x0, x1, tone }
  //   words    { x, y, w, parts: [[word, bold], ...] }, x where it begins
  //   arrow    { x0, x1, y }
  //   lead     { x, y0, y1 }: from the words of the hold down to its bracket
  //   said     the same in sentences
  function notes(p, list, o) {
    var n = p.notes;
    if (!n || !list.length) return null;
    var t = p.t;
    var start = list[0].t;
    var end = list[list.length - 1].t + Q;
    var x = function (i) {
      return o.x0 + ((o.x1 - o.x0) * i) / list.length;
    };
    // The part of a stretch that is in sight, in the pieces in which the
    // battery does what the note tells; all of it when it does so nowhere (a
    // plan of a moment ago). The blocks of the plan end at midnight: a piece
    // goes on as long as nothing changes.
    var pieces = function (s, tones) {
      if (!s || !num(s.from) || !num(s.to) || !(s.to > s.from)) return [];
      if (s.to <= start || s.from >= end) return [];
      var inside = [];
      var some = [];
      list.forEach(function (c, i) {
        if (c.t + Q <= s.from || c.t >= s.to) return;
        inside.push(i);
        if (c.kind === null || tones.indexOf(TONE[shows(c)]) < 0) return;
        var last = some[some.length - 1];
        // A quarter or two of something else do not break it.
        if (last && i - last[1] < 3) last[1] = i + 1;
        else some.push([i, i + 1]);
      });
      if (!some.length && inside.length)
        some.push([inside[0], inside[inside.length - 1] + 1]);
      var tail = some[some.length - 1];
      while (
        tail &&
        list[tail[1]] &&
        list[tail[1]].kind !== null &&
        shows(list[tail[1]]) === shows(list[tail[1] - 1])
      )
        tail[1]++;
      return some;
    };
    var hooks = [];
    var words = [];
    var said = [];
    var hook = function (some, tone) {
      some.forEach(function (s) {
        var a = x(s[0]) + 1;
        var z = x(s[1]) - 1;
        // At least so wide that it is a bracket.
        var more = Math.max(0, 4 - (z - a)) / 2;
        hooks.push({ x0: r2(a - more), x1: r2(z + more), tone: tone });
      });
      return (x(some[0][0]) + x(some[some.length - 1][1])) / 2;
    };
    var widthOf = function (parts) {
      return parts.reduce(function (s, q) {
        return s + o.size(q[0], q[1]);
      }, 0);
    };
    var plain = function (parts) {
      return parts
        .map(function (q) {
          return q[0];
        })
        .join('');
    };
    // A row of words around the middle it is given, inside the drawing.
    var row = function (mid, y, parts) {
      var w = widthOf(parts);
      var at = Math.max(1, Math.min(o.w - 1 - w, mid - w / 2));
      var one = { x: r2(at), y: y, w: r2(w), parts: parts };
      words.push(one);
      return one;
    };
    var y = -HOOK - 4; // the foot of the lowest row of words
    var up = function () {
      var here = y;
      y -= LINE;
      return here;
    };

    var arrow = null;
    var tr = n.trade;
    var from = tr && num(tr.lossCt) ? pieces(tr.charge, ['in']) : [];
    var into = tr ? pieces(tr.use, ['out']) : [];
    // Charged today for tomorrow: the arrow points at the edge.
    var after =
      !!tr &&
      !!tr.use &&
      tr.use.from >= end &&
      p.day !== 'tomorrow' &&
      p.day !== 'both';
    if (
      from.length &&
      (into.length || after) &&
      num(tr.charge.price) &&
      num(tr.use.price)
    ) {
      var tenth = function (v) {
        return Math.round(v * 10) / 10;
      };
      var diff = tenth((tr.use.price - tr.charge.price) * 100);
      var loss = tenth(tr.lossCt);
      var net = tenth(diff - loss);
      var buys = t('note_charge', { eur: p.eur(tr.charge.price, 3) });
      var uses = t(after ? 'note_use_next' : 'note_use', {
        eur: p.eur(tr.use.price, 3),
      });
      var GAP = 28; // the shortest arrow, with the room at both ends
      var wa = o.size(buys, true);
      var wz = o.size(uses, true);
      var a = hook(from, 'in') - wa / 2;
      var z = (into.length ? hook(into, 'out') : o.w) - wz / 2;
      // Too close: apart around their middle, and both inside the drawing.
      var push = Math.max(0, a + wa + GAP - z) / 2;
      a = Math.max(1, a - push);
      z = Math.min(o.w - 1 - wz, Math.max(a + wa + GAP, z + push));
      a = Math.max(1, Math.min(a, z - GAP - wa));
      var foot = up();
      words.push({ x: r2(a), y: foot, w: r2(wa), parts: [[buys, true]] });
      words.push({ x: r2(z), y: foot, w: r2(wz), parts: [[uses, true]] });
      arrow = { x0: r2(a + wa + 5), x1: r2(z - 5), y: foot - 4.5 };
      // Charging below zero loses nothing: then only what is left of it.
      var cost =
        loss < 0
          ? ''
          : t('note_diff', {
              diff: p.num(diff, 1),
              loss: p.num(loss, 1),
            });
      var gain =
        t('note_net', { net: p.num(net, 1) }) +
        (tr.g ? ' ' + t('note_about') : '');
      var mid = (arrow.x0 + arrow.x1) / 2;
      var sum = cost
        ? [
            [cost + ' ', false],
            [gain, true],
          ]
        : [[gain, true]];
      if (widthOf(sum) <= o.w - 2) row(mid, up(), sum);
      else {
        row(mid, up(), [[gain, true]]);
        row(mid, up(), [[cost, false]]);
      }
      said.push(
        buys + ', ' + uses + ': ' + (cost ? cost + ' ' : '') + gain
      );
    }

    var lead = null;
    var ho = n.hold;
    var keeps =
      ho &&
      ho.dear &&
      num(ho.dear.from) &&
      num(ho.dear.price) &&
      num(ho.socPct)
        ? pieces(ho, ['keep', 'sun'])
        : [];
    if (keeps.length) {
      var over = hook(keeps, 'keep');
      var busy = words.slice();
      // How much, and from when power is dear ("for 15:45" read as before it);
      // on a narrow phone in fewer words.
      var tells = ['note_hold', 'note_hold_short'].map(function (k) {
        return [
          [
            t('note_hold_head', { pct: Math.round(ho.socPct) }) + ' ',
            true,
          ],
          [
            t(k, {
              at: p.at(ho.dear.from),
              eur: (ho.g ? '± ' : '') + p.eur(ho.dear.price, 3),
            }),
            false,
          ],
        ];
      });
      var why = row(
        over,
        up(),
        widthOf(tells[0]) <= o.w - 2 ? tells[0] : tells[1]
      );
      // With rows of the arrow in between: a thin line, where it is free.
      var there = Math.max(why.x + 2, Math.min(why.x + why.w - 2, over));
      if (
        busy.length &&
        !busy.some(function (q) {
          return there > q.x - 3 && there < q.x + q.w + 3;
        }) &&
        Math.abs(there - over) < 12
      )
        lead = { x: r2(there), y0: why.y + 4, y1: -HOOK };
      said.push(plain(tells[0]));
    }
    if (!words.length) return null;
    return {
      high: -y - LINE + 10,
      hooks: hooks,
      words: words,
      arrow: arrow,
      lead: lead,
      said: said.map(sentence).join(' '),
    };
  }

  // Is there anything to show of the day after this one? Then the page offers
  // the two in one drawing, from now on. o: as for create().
  function reaches(o) {
    var to = span(o.now, 1, o.iso);
    return (
      cells(o.r, {
        start: to.start,
        end: to.end,
        now: o.now,
        kind: o.kind,
        use: o.use,
      }).filter(function (c) {
        return c.kind !== null || c.p !== null;
      }).length > 3
    );
  }

  // The part itself. p, besides what words() needs:
  //   el(tag, text, class), sv(tag, attrs, text), num(v, d), iso(ms), at(ms)
  //   r, now, w       what, and how wide
  //   day             'today', 'tomorrow', or 'both': from now to the end of
  //                   what is known of tomorrow, with one scale for the price
  //   big             the wide window                see layout()
  //   kind(row, t), use(t)                           see cells()
  //   notes           why the plan does this         see notes()
  //   wide(word, size, bold)   how wide a word is, null when it cannot be
  //                   measured (then by a guess)
  //   sunKwh, kwh(v)  the forecast of the sun for the whole day (of tomorrow
  //                   in 'both'), or null
  //   bar(attrs, step, seen), priceLegend(kind)
  //                   the price in the colours every chart has it in
  //   none            the text when nothing is known of this day
  //   howUse          the text about the use when none is known, else null
  //   fold(title)     a fold of the page
  //   keep            { at }: the moment that was chosen, kept by the page
  //   sample          true: only to look at (the help): the drawing with its
  //                   legend, without what a tap tells
  // Gives { node, any, live(x) }: x is what the battery does now, once more.
  function create(p) {
    var t = p.t;
    var tomorrow = p.day === 'tomorrow';
    var both = p.day === 'both';
    var day = span(p.now, tomorrow ? 1 : 0, p.iso);
    var part = function (start, end) {
      return cells(p.r, {
        start: start,
        end: end,
        midnight: day.end,
        now: p.now,
        kind: p.kind,
        use: p.use,
      });
    };
    var something = function (c) {
      return c.kind !== null || c.p !== null;
    };
    // The day after this one, as far as something is known of it.
    var after = tomorrow ? [] : part(day.end, span(p.now, 1, p.iso).end);
    var list;
    if (both) {
      // From the whole hour of now.
      var begin = Math.floor(p.now / Q) * Q;
      while (begin > day.start && p.hm(begin).slice(3) !== '00')
        begin -= Q;
      list = part(begin, day.end).concat(after);
      while (list.length && !something(list[list.length - 1])) list.pop();
    } else list = part(day.start, day.end);
    var node = p.el('div', null, 'td-day');
    if (!list.some(something)) {
      node.appendChild(p.el('p', p.none, 'muted'));
      return { node: node, any: false, live: function () {} };
    }
    var last = (p.r.status && p.r.status.last) || {};
    // How wide a word is in the drawing: measured, else a guess that is a hair
    // too wide.
    var size = function (word, bold, px) {
      var w = p.wide ? p.wide(word, px || 13, !!bold) : null;
      return num(w)
        ? Math.ceil(w) + 1
        : Math.ceil((wide(word) * (px || 13) * (bold ? 1.05 : 1)) / 13);
    };
    var side = function (words) {
      return (
        8 +
        Math.max.apply(
          null,
          words.map(function (word) {
            return size(word);
          })
        )
      );
    };
    var own = list
      .map(function (c) {
        return c.p;
      })
      .filter(num);
    var box = {
      big: p.big,
      w: p.w,
      now: p.now,
      min: last.min,
      max: last.max,
      res: last.res,
      sunKwh: p.sunKwh,
      left: side(
        [t('axis_sun'), t('axis_price'), t('axis_house')].concat(
          own.length
            ? [
                p.num(Math.max.apply(null, own), 2),
                p.num(Math.min.apply(null, own), 2),
              ]
            : []
        )
      ),
      right: Math.max(
        side(
          [t('axis_full'), t('axis_empty')].concat(
            last.res > 0 ? t('axis_res') : []
          )
        ),
        8 + DASH + size(t('axis_soc'), true)
      ),
    };
    var frame = layout(list, box);
    var why = notes(p, list, {
      size: size,
      x0: frame.x0,
      x1: frame.x1,
      w: p.w,
    });
    if (why) box.above = why.high;
    var g = why ? layout(list, box) : frame;
    var svg = p.sv('svg', {
      viewBox: '0 0 ' + g.w + ' ' + g.h,
      class: 'td-svg',
      'aria-label': t(
        p.sample
          ? 'title'
          : both
            ? 'aria_both'
            : tomorrow
              ? 'aria_tomorrow'
              : 'aria_today'
      ),
    });
    var set = p.sample
      ? { role: 'img' }
      : {
          tabindex: '0',
          role: 'slider',
          'aria-describedby': 'tdStory',
          'aria-valuemin': 0,
          'aria-valuemax': g.n - 1,
        };
    Object.keys(set).forEach(function (k) {
      svg.setAttribute(k, String(set[k]));
    });
    var add = function (tag, attrs, text, into) {
      var x = p.sv(tag, attrs, text);
      (into || svg).appendChild(x);
      return x;
    };
    var path = function (pts) {
      return pts
        .map(function (q, i) {
          return (i ? 'L' : 'M') + q[0] + ' ' + q[1];
        })
        .join('');
    };
    var across = function (y, cls) {
      return add('line', {
        x1: g.x0,
        x2: g.x1,
        y1: y,
        y2: y,
        class: cls,
      });
    };
    var upright = function (x, cls, from) {
      return add('line', {
        x1: x,
        x2: x,
        y1: from || g.band.base,
        y2: g.base,
        class: cls,
      });
    };
    var top = p.sv('g', {}); // the words, over everything else
    var label = function (x, y, anchor, text, cls) {
      return add(
        'text',
        {
          x: r2(x),
          y: r2(y),
          'text-anchor': anchor,
          class: 'td-t ' + (cls || ''),
        },
        text,
        top
      );
    };
    // Stripes: the own sun that charges, the reserve.
    var striped = function (id, some) {
      if (
        !g.runs.some(function (r) {
          return r.says === some;
        })
      )
        return;
      var stripes = p.sv('pattern', {
        id: id,
        width: 6,
        height: 6,
        patternUnits: 'userSpaceOnUse',
        patternTransform: 'rotate(45)',
      });
      stripes.appendChild(
        p.sv('rect', { width: 6, height: 6, class: 'td-sun-0' })
      );
      stripes.appendChild(
        p.sv('rect', { width: 3, height: 6, class: 'td-' + some + '-1' })
      );
      add('defs', {}).appendChild(stripes);
    };
    // The page can hold two of these drawings: each has its own patterns.
    var mine = p.sample ? 'tdEx' : 'td';
    striped(mine + 'Sun', 'sun');
    striped(mine + 'Res', 'res');

    // Behind everything: what is measured is on grey, and every six hours a
    // thin line (every three where there is room), as around it. Midnight, with
    // a day behind it, has a line of its own.
    if (g.now !== null && g.now > g.x0)
      add('rect', {
        x: g.x0,
        y: g.top,
        width: r2(g.now - g.x0),
        height: g.base - g.top,
        class: 'td-back-0',
      });
    var every = ((g.x1 - g.x0) / g.n) * 12 < 48 ? 6 : 3; // hours
    list.forEach(function (c, i) {
      var hm = p.hm(c.t);
      if (hm.slice(3) !== '00' || Number(hm.slice(0, 2)) % every) return;
      var mid = i === g.night;
      // Under the row of words, not through it.
      if (i) upright(g.x(i), mid ? 'td-mid' : 'td-grid', g.soc.top);
      label(
        g.x(i),
        g.h - 4,
        i ? 'middle' : 'start',
        mid ? '24' : hm.slice(0, 2)
      );
    });
    if (p.hm(list[g.n - 1].t + Q) === '00:00')
      label(g.x1, g.h - 4, 'middle', '24');
    add('rect', {
      x: g.x0,
      y: g.top,
      width: r2(g.x1 - g.x0),
      height: g.base - g.top,
      class: 'td-frame',
    });

    // The band: what it did, paler, and what it will do. A plan that nobody
    // carries out is pale with a dashed edge: not a colour alone. A name
    // stands in every stretch that has room for one, in letters of 12.5 px;
    // the legend has them all.
    var idle = false;
    var band = g.band;
    g.runs.forEach(function (r) {
      var not = !p.steers && !r.past && list[r.from].by === 'plan';
      var wideOf = r2(r.x1 - r.x0);
      var it = add('rect', {
        x: r.x0,
        y: band.top,
        width: r2(wideOf + 0.3),
        height: band.base - band.top,
        class:
          'td-f td-' +
          (r.says === 'res' ? 'res-f' : r.tone) +
          (r.past ? ' td-past' : not ? ' td-not' : ''),
      });
      if (r.says === 'sun' || r.says === 'res')
        it.setAttribute(
          'fill',
          'url(#' + mine + (r.says === 'sun' ? 'Sun' : 'Res') + ')'
        );
      if (not) {
        idle = true;
        add('rect', {
          x: r2(r.x0 + 0.8),
          y: band.top + 0.8,
          width: r2(Math.max(0.5, wideOf - 1.6)),
          height: r2(band.base - band.top - 1.6),
          class: 'td-edge td-e-' + r.tone,
        });
      }
      // Beside the line of now, that stands in its first quarter.
      var open =
        g.now !== null && g.now >= r.x0 && g.now < r.x1
          ? g.now + 3
          : r.x0;
      var name = [t('name_' + r.says), t('short_' + r.says)].filter(
        function (word) {
          return size(word, false, 12.5) + 4 <= r.x1 - open;
        }
      )[0];
      if (!name) return;
      label(
        (open + r.x1) / 2,
        (band.top + band.base) / 2 + 4.4,
        'middle',
        name,
        'td-n td-n-' +
          (r.says === 'res' || r.says === 'sun'
            ? 'on'
            : r.past || not
              ? 'pale'
              : r.tone)
      );
    });
    // A hair between two stretches that are both wide enough to spare it.
    g.runs.forEach(function (r, i) {
      var before = g.runs[i - 1];
      if (!before || before.x1 !== r.x0) return;
      if (r.x1 - r.x0 < 6 || before.x1 - before.x0 < 6) return;
      add('line', {
        x1: r.x0,
        x2: r.x0,
        y1: band.top,
        y2: band.base,
        class: 'td-cut',
      });
    });
    // Nothing known: a dotted line, with the words in it where they fit.
    g.gaps.forEach(function (r) {
      var y = (band.top + band.base) / 2;
      var text = (
        r.key === 'gap'
          ? [t('draw_gap')]
          : [t('draw_none'), t('draw_none_short')]
      ).filter(function (x) {
        return r.x1 - r.x0 > size(x) + 8;
      })[0];
      var mid = (r.x0 + r.x1) / 2;
      var half = text ? size(text) / 2 + 3 : 0;
      (half
        ? [
            [r.x0, mid - half],
            [mid + half, r.x1],
          ]
        : [[r.x0, r.x1]]
      ).forEach(function (o) {
        add('line', {
          x1: r2(o[0]),
          x2: r2(o[1]),
          y1: y,
          y2: y,
          class: 'td-gap',
        });
      });
      if (half) label(mid, y + 4.3, 'middle', text);
    });

    // Why the plan does this, above the band.
    if (why) {
      var whys = add('g', { class: 'td-why' });
      why.hooks.forEach(function (h) {
        var foot = g.top - 1.5;
        add(
          'path',
          {
            d:
              'M' +
              h.x0 +
              ' ' +
              foot +
              'V' +
              (g.top - HOOK) +
              'H' +
              h.x1 +
              'V' +
              foot,
            class: 'td-hook td-e-' + h.tone,
          },
          undefined,
          whys
        );
      });
      if (why.lead)
        add(
          'line',
          {
            x1: why.lead.x,
            x2: why.lead.x,
            y1: r2(g.top + why.lead.y0),
            y2: r2(g.top + why.lead.y1),
            class: 'td-lead',
          },
          undefined,
          whys
        );
      if (why.arrow) {
        var ay = r2(g.top + why.arrow.y);
        add(
          'path',
          {
            d:
              'M' +
              why.arrow.x0 +
              ' ' +
              ay +
              'H' +
              why.arrow.x1 +
              'M' +
              r2(why.arrow.x1 - 5) +
              ' ' +
              r2(ay - 3.5) +
              'L' +
              why.arrow.x1 +
              ' ' +
              ay +
              'L' +
              r2(why.arrow.x1 - 5) +
              ' ' +
              r2(ay + 3.5),
            class: 'td-arrow',
          },
          undefined,
          whys
        );
      }
      why.words.forEach(function (o) {
        var one = label(o.x, g.top + o.y, 'start', undefined);
        o.parts.forEach(function (q) {
          one.appendChild(
            p.sv('tspan', q[1] ? { class: 'td-ink td-b' } : {}, q[0])
          );
        });
      });
    }

    // The prices behind the charge, calm: each in the colour of its step
    // within the day, those of before now paler; a guess in stripes of that
    // colour.
    var seen = {};
    if (g.bars.length) {
      var bars = add('g', { class: 'td-bars' });
      var was = add('g', { class: 'td-bars-was' }, undefined, bars);
      var defs = null;
      var made = {}; // the stripes, one pattern per colour
      g.bars.forEach(function (b) {
        var c = list[b.i];
        var s = p.step(c.t, c.p);
        var a = { x: b.x, y: b.y, width: b.w, height: b.h };
        var into = b.past ? was : bars;
        if (!b.est) {
          into.appendChild(p.bar(a, s, seen));
          return;
        }
        var id = mine + 'Est' + (s && !s.flat ? s.step : 0);
        if (!made[id]) {
          made[id] = p.sv('pattern', {
            id: id,
            width: 4,
            height: 4,
            patternUnits: 'userSpaceOnUse',
            patternTransform: 'rotate(45)',
          });
          made[id].appendChild(p.bar({ width: 2.4, height: 4 }, s, seen));
          defs = defs || add('defs', {});
          defs.appendChild(made[id]);
        }
        a.fill = 'url(#' + id + ')';
        add('rect', a, undefined, into);
      });
      if (g.zero !== null) across(g.zero, 'td-zero');
    }

    // The charge: a line with an edge, so it is loose from the bars.
    across(g.full, 'td-grid');
    if (g.empty < g.soc.base) across(g.empty, 'td-min');
    if (g.res !== null) across(g.res, 'td-res');
    g.level.forEach(function (r) {
      add('path', { d: path(r.pts), class: 'td-halo' });
    });
    g.level.forEach(function (r) {
      var not = !p.steers && !r.past && list[r.from].by === 'plan';
      add('path', {
        d: path(r.pts),
        class: 'td-line' + (not ? ' td-line-not' : ''),
      });
    });
    across(g.soc.base, 'td-zero');

    // The sun: a plain hill as it was measured, a paler one with a dashed
    // edge as it is expected. In the same lane the use the plan counts with.
    if (g.sun)
      g.suns.forEach(function (r) {
        var a = r.pts[0];
        var z = r.pts[r.pts.length - 1];
        add('path', {
          d:
            path(r.pts) +
            ('L' + z[0] + ' ' + g.power.base) +
            ('L' + a[0] + ' ' + g.power.base + 'Z'),
          class: r.measured ? 'td-sol-was' : 'td-sol-will',
        });
        add('path', {
          d: path(r.pts),
          class: 'td-sol-edge' + (r.measured ? '' : ' td-sol-dash'),
        });
      });
    g.use.forEach(function (pts) {
      add('path', { d: path(pts), class: 'td-use' });
    });
    if (g.power) across(g.power.base, 'td-zero');

    // Left the price, right the charge: each with its name between its highest
    // and its lowest, that of the charge with a bit of its line. Under them the
    // sun, or without panels the house.
    var left = function (y, text) {
      label(g.x0 - 6, y, 'end', text);
    };
    var right = function (y, text, cls) {
      label(g.x1 + 5, y, 'start', text, cls);
    };
    var rows = [g.full + 9, Math.min(g.empty + 4, g.soc.base)];
    right(rows[0], t('axis_full'), 'td-ink');
    // The word at the end of the line of the reserve, where there is room for
    // it: without that the line looks like one of the price.
    if (g.res !== null) {
      var held = Math.max(
        rows[0] + 15,
        Math.min(g.res + 4.5, rows[1] - 13)
      );
      if (Math.abs(held - g.res - 4.5) <= 8) {
        right(held, t('axis_res'), 'td-ink');
        rows.splice(1, 0, held);
        rows[2] = Math.max(rows[2], held + 15);
      }
    }
    right(rows[rows.length - 1], t('axis_empty'), 'td-ink');
    // The name in the widest gap between them.
    var gap = 0;
    rows.forEach(function (y, i) {
      if (i && y - rows[i - 1] > rows[gap + 1] - rows[gap]) gap = i - 1;
    });
    if (rows[gap + 1] - rows[gap] >= 22) {
      var name = (rows[gap] + rows[gap + 1]) / 2;
      add('line', {
        x1: g.x1 + 5,
        x2: g.x1 + DASH,
        y1: name - 4.5,
        y2: name - 4.5,
        class: 'td-line',
      });
      label(g.x1 + 5 + DASH, name, 'start', t('axis_soc'), 'td-ink td-b');
    }
    if (g.bars.length) {
      var dear = g.hi[1] + 5;
      var cheap = Math.abs(g.lo[1] - g.hi[1]) >= 14 ? g.lo[1] + 5 : null;
      left(dear, p.num(g.hi[0], 2));
      if (cheap !== null) {
        cheap = Math.min(cheap, g.soc.base);
        left(cheap, p.num(g.lo[0], 2));
      }
      label(
        g.x0 - 6,
        cheap !== null && cheap - dear >= 27
          ? (dear + cheap) / 2
          : dear - 14,
        'end',
        t('axis_price'),
        'td-b'
      );
    } else {
      // In the middle, or in the widest part beside the line of now.
      var mid = (g.x0 + g.x1) / 2;
      var half = size(t('draw_no_price')) / 2 + 6;
      if (g.now !== null && Math.abs(g.now - mid) < half)
        mid =
          g.now > mid
            ? Math.min((g.x0 + g.now) / 2, g.now - half)
            : Math.max((g.now + g.x1) / 2, g.now + half);
      label(mid, g.soc.top + 24, 'middle', t('draw_no_price'));
    }
    if (g.power)
      left(
        (g.power.top + g.power.base) / 2 + 4.5,
        t(g.sun ? 'axis_sun' : 'axis_house')
      );

    // The words between the band and the charge: now, what time it is, how full
    // the battery is and what it does; where tomorrow begins; how full it gets;
    // and of what stands on grey that it is measured, of the rest that it is
    // the plan. In that order: what has no room is left out.
    if (g.now !== null) upright(g.now, 'td-now', g.top - (why ? 0 : 2));
    var taken = g.now !== null ? [[g.now - 2, g.now + 2]] : [];
    var put = function (tries, text, cls) {
      var w = size(text, /td-b/.test(cls));
      var x = tries(w).filter(function (a) {
        return (
          a >= 1 &&
          a + w <= g.w - 1 &&
          !taken.some(function (o) {
            return a < o[1] && a + w > o[0];
          })
        );
      })[0];
      if (x === undefined) return null;
      taken.push([x - 8, x + w + 8]);
      return label(x, g.soc.top - 4, 'start', text, cls);
    };
    var nowAt = -1;
    list.forEach(function (c, i) {
      if (c.now) nowAt = i;
    });
    // Null while the battery gives no data: how full it was is no "now".
    var nowSoc = function () {
      if (p.live && p.live.away) return null;
      return p.live && num(p.live.soc)
        ? p.live.soc
        : nowAt >= 0
          ? list[nowAt].from
          : null;
    };
    var pct = function (soc) {
      return Math.round(soc) + PCT;
    };
    // What it does now, in a word of the band: measured, else by the plan. Of
    // the sun a shorter one as well.
    var nowDoes = function () {
      var k = p.live
        ? p.live.does
        : nowAt >= 0 && list[nowAt].kind !== null
          ? SAYS[shows(list[nowAt])]
          : null;
      return !k
        ? []
        : k === 'sun'
          ? [t('then_sun'), t('short_in')]
          : [t('short_' + k)];
    };
    // From all of it to the time alone.
    var saidNow = function (soc) {
      var at = p.hm((p.live && p.live.at) || p.now);
      var out = [t('now_at', { at: at })];
      if (soc === null) return out;
      out.unshift(t('now_soc', { at: at, pct: pct(soc) }));
      return nowDoes()
        .map(function (does) {
          return t('now_does', { at: at, pct: pct(soc), does: does });
        })
        .concat(out);
    };
    var here = null; // the words about now, kept up to date by live()
    var spot = null;
    var room = 0;
    // The most that fits in the room it got: it changes with every reading.
    var fitNow = function () {
      var all = saidNow(nowSoc());
      return (
        all.filter(function (x) {
          return size(x, true) <= room;
        })[0] || all[all.length - 1]
      );
    };
    if (nowAt >= 0 && g.now !== null) {
      // Right of the line; no room there: left of it; none there either: in
      // fewer words. Always within the drawing: beside it stands how full the
      // battery is, and on a sunny afternoon "laadt met zon" lay over "vol".
      // Nearly full, or not known now: with room for "100 %". The time alone
      // has room on one side.
      var beside = 0;
      var digits = nowSoc() === null || nowSoc() > 94 ? 100 : 88;
      saidNow(digits).some(function (x) {
        room = size(x, true);
        beside =
          g.now + 6 + room <= g.x1
            ? 1
            : g.now - 6 - room >= g.x0
              ? -1
              : 0;
        return beside !== 0;
      });
      if (!beside) beside = g.now * 2 < g.x0 + g.x1 ? 1 : -1;
      here = label(
        g.now + 5 * beside,
        g.soc.top - 4,
        beside > 0 ? 'start' : 'end',
        fitNow(),
        'td-ink td-b'
      );
      taken.push(
        beside > 0
          ? [g.now, g.now + room + 13]
          : [g.now - room - 13, g.now]
      );
      spot = add('circle', {
        cx: g.now,
        cy: g.y(nowSoc() || 0),
        r: 3.5,
        class: 'td-at',
        display: nowSoc() === null ? 'none' : 'inline',
      });
    }
    if (g.night !== null)
      put(
        function () {
          var some = [];
          for (var a = g.x(g.night) + 5; a < g.x1 - 30; a += 8)
            some.push(a);
          return some;
        },
        t('row_next'),
        ''
      );
    var brim = null; // where it is the fullest
    list.forEach(function (c, i) {
      if (c.past || c.soc === null) return;
      if (brim === null || c.soc > list[brim].soc + 0.5) brim = i;
    });
    // Without contact: against where the plan begins. "50 %" right beside the
    // line of now read as how full the battery is, and nobody had measured it.
    var base = nowSoc();
    if (base === null && nowAt >= 0) base = list[nowAt].from;
    if (brim !== null && (!num(base) || list[brim].soc > base + 7))
      put(
        function (w) {
          var x = g.x(brim + 1);
          return [x - w / 2, Math.min(x + 4, g.w - 1 - w), x - 4 - w];
        },
        pct(list[brim].soc),
        'td-ink td-b'
      );
    var there = function (past) {
      return g.runs.some(function (r) {
        return r.past === past;
      });
    };
    if (g.now !== null && !both) {
      if (there(true))
        put(
          function (w) {
            // At the start of the grey, or a bit before it when the words of
            // now come that far.
            var some = [];
            if (g.now - g.x0 > w + 10)
              for (var a = g.x0 + 4; a >= 1; a -= 4) some.push(a);
            return some;
          },
          t('row_was'),
          'td-was'
        );
      if (there(false))
        put(
          function (w) {
            return g.x1 - g.now > w + 10 ? [g.x1 - 4 - w] : [];
          },
          t('row_plan'),
          ''
        );
    }

    // The most expensive that is still to come, with what it costs, above its
    // bars: only where the line of the charge leaves it room.
    var top1 = dearest(p, list);
    var priced = false; // it stands in the drawing
    if (top1 !== null) {
      var peak = g.bars.filter(function (b) {
        return b.i === top1;
      })[0];
      var costs = amount(p, list[top1]);
      var long = size(costs);
      var from = Math.max(
        g.x0 + 3,
        Math.min(g.x1 - 3 - long, peak.x + (peak.w - long) / 2)
      );
      var feet = peak.y - 4;
      var till = from + long;
      var free =
        feet - 9 >= g.soc.top &&
        !(g.now !== null && g.now > from - 4 && g.now < till + 4) &&
        !g.level.some(function (r) {
          return r.pts.some(function (a, i) {
            var b = r.pts[i + 1];
            return (
              b &&
              b[0] >= from - 3 &&
              a[0] <= till + 3 &&
              Math.max(a[1], b[1]) >= feet - 12 &&
              Math.min(a[1], b[1]) <= feet + 3
            );
          });
        });
      if (free) label(from, feet, 'start', costs, 'td-dear');
      priced = free;
    }

    var mark = p.sv('g', { class: 'td-mark', display: 'none' });
    var bar = p.sv('line', { y1: g.top - (why ? 0 : 2), y2: g.base });
    var dot = p.sv('circle', { r: 4.5 });
    mark.appendChild(bar);
    mark.appendChild(dot);
    svg.appendChild(mark);
    svg.appendChild(top);
    node.appendChild(svg);

    // The legend, complete (owner, 26-12-2026), but only with what is there
    // this day: the colours of the battery, the reserve, the sun, the price,
    // the use. What belongs together stays together.
    var legend = p.el('div', null, 'td-legend');
    var key = function (cls, text, into) {
      var item = p.el('span', null, 'td-key');
      cls.forEach(function (x) {
        item.appendChild(p.el('i', null, 'td-sw ' + x));
      });
      item.appendChild(p.el('span', text));
      (into || legend).appendChild(item);
      return item;
    };
    var pair = function () {
      var two = p.el('span', null, 'td-keys');
      legend.appendChild(two);
      return two;
    };
    var has = function (says) {
      return g.runs.some(function (r) {
        return r.says === says;
      });
    };
    if (has('in')) key(['td-in'], t('name_in'));
    if (has('sun')) key(['td-sun'], t('name_sun'));
    // Grey is one colour with up to three words: "wacht, leeg of vol".
    var grey = ['keep', 'empty', 'full'].filter(has).map(function (k) {
      return t('name_' + k);
    });
    if (grey.length)
      key(
        ['td-keep'],
        grey.slice(0, -1).join(', ') +
          (grey.length > 1 ? ' ' + t('lg_or') + ' ' : '') +
          grey[grey.length - 1]
      );
    if (has('out')) key(['td-out'], t('name_out'));
    if (has('sell')) key(['td-fix'], t('name_sell'));
    if (has('dis')) key(['td-fix'], t('name_dis'));
    if (idle) key(['td-sw-not'], t('lg_not'));
    // The line, and the stripes of the time it holds that.
    if (g.res !== null)
      key(
        (has('res') ? ['td-sw-hatch'] : []).concat('td-sw-res'),
        t('lg_res', { pct: last.res })
      );
    if (g.sun) {
      // How much of it on the whole day, and how strong it gets: of tomorrow
      // when the two days stand in one drawing. How strong stands with the part
      // that has it. On a dark evening "verwacht (hele dag 1,48 kWh, hoogstens
      // 95 W)" put what was measured beside a forecast it can not belong to.
      var most = { was: 0, will: 0 };
      var light = 0; // the hours with sun
      list.forEach(function (c) {
        if (!num(c.sun) || !(c.sun > 0) || (both && !c.next)) return;
        var part = c.sunMeasured ? 'was' : 'will';
        most[part] = Math.max(most[part], c.sun);
        light += 0.25;
      });
      var total = g.sun.will && num(p.sunKwh) ? p.sunKwh : null;
      // The rest of a day of which the sun is nearly gone is not how strong it
      // gets either: so much sun does not fit in that total.
      var fits =
        most.will > most.was &&
        (total === null || (most.will * light) / 1000 >= total * 0.8);
      var much = function (parts) {
        var said = parts.filter(Boolean).join(', ');
        return said ? ' (' + said + ')' : '';
      };
      var strong = function (w) {
        return w > 0 && t('lg_most', { w: p.watt(w) });
      };
      if (g.sun.was)
        key(
          ['td-sw-sol-was'],
          t('lg_sun_was') + much([!fits && strong(most.was)])
        );
      if (g.sun.will)
        key(
          ['td-sw-sol-will'],
          t('lg_sun_will') +
            much([
              total !== null &&
                t(both ? 'lg_next' : 'lg_day', { kwh: p.kwh(total) }),
              fits && strong(most.will),
            ])
        );
    }
    if (g.bars.length) {
      var guess = g.bars.some(function (b) {
        return b.est;
      });
      var cost = guess ? pair() : legend;
      cost.appendChild(
        p.priceLegend(seen.any ? 'steps' : seen.flat ? 'flat' : null)
      );
      if (guess) key(['td-sw-est'], t('lg_est'), cost);
    }
    if (g.use.length)
      key(['td-sw-use'], t('lg_use', { w: p.watt(g.useMax) }));
    // The drawing ends at midnight: what comes then.
    var then = both || tomorrow ? null : later(p, after);
    if (then)
      key(
        [then.says === 'res' ? 'td-sw-hatch' : 'td-' + then.tone],
        then.text
      ).className += ' td-then';
    if (legend.childNodes.length) node.appendChild(legend);
    if (p.sample) return { node: node, any: true, live: function () {} };

    // The words. Nothing chosen: now, or of tomorrow what it costs.
    var tip = t(nowAt < 0 ? 'hint_day' : 'hint');
    var say = p.el('div', null, 'td-say');
    var text = p.el('div', null, 'td-say-t');
    var hint = p.el('div', tip, 'td-dim');
    var back = p.el(
      'button',
      t(nowAt < 0 ? 'back_day' : 'back_now'),
      'td-back'
    );
    back.type = 'button';
    back.addEventListener('click', function () {
      choose(null);
      if (svg.focus) svg.focus();
    });
    say.appendChild(text);
    say.appendChild(hint);
    say.appendChild(back);
    node.appendChild(say);
    var picked = null; // the quarter that was chosen
    var over = null; // the one under a mouse
    var draw = function () {
      var i = over !== null ? over : picked !== null ? picked : nowAt;
      var c = i >= 0 ? list[i] : null;
      text.textContent = '';
      var said;
      var chosen = over !== null || picked !== null;
      if (c) {
        var w = words(p, c);
        var next = chosen ? '' : dearWords(p, list);
        text.appendChild(p.el('b', w.head));
        text.appendChild(p.el('span', w.lines.join(' ')));
        // td-told: the drawing has that amount as well.
        if (next)
          text.appendChild(
            p.el('span', next, 'td-next' + (priced ? ' td-told' : ''))
          );
        var dim = p.el('span', null, 'td-dim td-two');
        if (w.sun) dim.appendChild(p.el('span', w.sun));
        if (w.more) dim.appendChild(p.el('span', w.more));
        if (w.sun || w.more) text.appendChild(dim);
        said = [sentence(w.head)]
          .concat(w.lines, next || [], w.sun || [], w.more || [])
          .join(' ');
      } else {
        said = prices(p, list);
        if (said) text.appendChild(p.el('span', said));
      }
      hint.hidden = picked !== null;
      // 0.7.2: only with a time chosen Eenvoudig says it here; and a price of
      // now that is guessed or below zero: that stands nowhere else.
      var odd = !!c && num(c.p) && (c.est || c.p < 0);
      say.classList.toggle('td-idle', !chosen && nowAt >= 0 && !odd);
      back.hidden = picked === null;
      svg.setAttribute('aria-valuenow', String(Math.max(0, i)));
      svg.setAttribute('aria-valuetext', said || tip);
      mark.setAttribute('display', chosen ? 'inline' : 'none');
      if (!chosen) return;
      var x = String(r2((g.x(i) + g.x(i + 1)) / 2));
      bar.setAttribute('x1', x);
      bar.setAttribute('x2', x);
      dot.setAttribute('cx', x);
      dot.setAttribute('display', c.to === null ? 'none' : 'inline');
      if (c.to !== null)
        dot.setAttribute('cy', String(g.y((c.from + c.to) / 2)));
    };
    var choose = function (i) {
      picked = i;
      p.keep.at = i === null ? null : list[i].t;
      draw();
    };
    // Read out when it was tapped; the arrow keys tell it as the value.
    var aloud = function (yes) {
      say.setAttribute('aria-live', yes ? 'polite' : 'off');
    };
    var under = function (ev) {
      var r = svg.getBoundingClientRect();
      if (!r || !(r.width > 0)) return null;
      return g.at(((ev.clientX - r.left) / r.width) * g.w);
    };
    var tap = function (ev) {
      var i = under(ev);
      if (i === null) return;
      aloud(true);
      over = null;
      choose(i);
    };
    if (typeof PointerEvent !== 'undefined') {
      // A tap, or a finger that slides sideways; up and down scrolls the
      // page (touch-action in the style).
      var down = null;
      svg.addEventListener('pointerdown', function (ev) {
        down = {
          id: ev.pointerId,
          x: ev.clientX,
          y: ev.clientY,
          on: false,
        };
      });
      svg.addEventListener('pointermove', function (ev) {
        if (ev.pointerType === 'mouse' && !ev.buttons) {
          var i = under(ev);
          if (i === over) return;
          aloud(false);
          over = i;
          draw();
          return;
        }
        if (!down || down.id !== ev.pointerId) return;
        var dx = Math.abs(ev.clientX - down.x);
        if (dx > 8 && dx > Math.abs(ev.clientY - down.y)) down.on = true;
        if (down.on) tap(ev);
      });
      svg.addEventListener('pointerup', function (ev) {
        var d = down;
        down = null;
        if (!d || d.id !== ev.pointerId) return;
        var still =
          Math.abs(ev.clientX - d.x) <= 8 &&
          Math.abs(ev.clientY - d.y) <= 8;
        if (d.on || still) tap(ev);
      });
      svg.addEventListener('pointercancel', function () {
        down = null;
      });
      svg.addEventListener('pointerleave', function (ev) {
        if (ev.pointerType !== 'mouse' || over === null) return;
        over = null;
        draw();
      });
    } else svg.addEventListener('click', tap);
    svg.addEventListener('keydown', function (ev) {
      var from = picked !== null ? picked : Math.max(0, nowAt);
      var to = {
        ArrowRight: from + 1,
        ArrowUp: from + 1,
        ArrowLeft: from - 1,
        ArrowDown: from - 1,
        PageUp: from + 4,
        PageDown: from - 4,
        Home: 0,
        End: g.n - 1,
      }[ev.key];
      if (ev.key === 'Escape' && picked !== null) to = null;
      if (to === undefined) return;
      aloud(false);
      over = null;
      choose(to === null ? null : Math.max(0, Math.min(g.n - 1, to)));
      if (ev.preventDefault) ev.preventDefault();
    });
    // Drawn anew: the same moment again, when it is on this day.
    list.forEach(function (c, i) {
      if (p.keep.at === c.t) picked = i;
    });

    var fold = p.fold(t('how_title'));
    [t('how_1'), t('how_2')]
      .concat(both ? t('how_both') : [])
      .concat(why ? t('how_why') : [])
      .concat(t('how_line', { min: num(last.min) ? last.min : 0 }))
      .concat(t('how_price'))
      .concat(g.sun ? t('how_sun') : [])
      .concat(p.howUse || t(g.sun ? 'how_use_sun' : 'how_use'))
      .concat(t('how_4'), t('how_kwh'), t('how_watt'))
      .concat(idle ? t('how_not') : [])
      .concat(g.res !== null ? t('how_res') : [])
      .concat(g.zero !== null ? t('how_below') : [])
      .forEach(function (x) {
        fold.appendChild(p.el('p', x, 'muted'));
      });
    var all = [story(p, list), why ? why.said : ''].filter(Boolean);
    var told = p.el('p', null, 'muted');
    told.id = 'tdStory';
    told.appendChild(p.el('b', t('story_title') + ' '));
    told.appendChild(p.el('span', all.join(' ')));
    fold.appendChild(told);
    node.appendChild(fold);
    draw();
    return {
      node: node,
      any: true,
      live: function (x) {
        p.live = x;
        if (here) here.textContent = fitNow();
        if (spot) {
          var known = nowSoc() !== null;
          spot.setAttribute('display', known ? 'inline' : 'none');
          if (known) spot.setAttribute('cy', String(g.y(nowSoc())));
        }
        if (picked === null && over === null) draw();
      },
    };
  }

  root.HbmToday = {
    Q: Q,
    TONE: TONE,
    MOVE: MOVE,
    takesSun: takesSun,
    span: span,
    cells: cells,
    sunOf: sunOf,
    layout: layout,
    words: words,
    prices: prices,
    course: course,
    story: story,
    later: later,
    notes: notes,
    reaches: reaches,
    create: create,
  };
})(globalThis);
