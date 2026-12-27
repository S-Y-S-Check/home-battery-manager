/*
 * HbmZone (0.7.0): the clock of the Homey.
 *
 * The page, the report and the widgets show days and hours. Those are the
 * days and hours of the Homey, where the battery stands, not of the phone
 * or laptop that looks at it: seen from New York the battery still charges
 * at 02:00, and "today" is the day it is at home.
 *
 *   HbmZone.set(name)  the time zone the app gives with its answers
 *                      (timeZone, as "Europe/Amsterdam"); true when the
 *                      clock changed by it, so what was drawn is not right
 *   HbmZone.date(...)  as new Date(...), but with the clock of the Homey:
 *                      getHours, getDate, setHours, toLocaleString, ...
 *
 * So never new Date(ms).getHours() on a page, always
 * HbmZone.date(ms).getHours(). A plain Date is right for what has no clock:
 * getTime, toISOString, getUTC... and Date.now().
 *
 * A device in the zone of its Homey, and that is nearly every one, goes on
 * with the Date of the browser. So does the page of an app that does not
 * tell its zone, and a browser that does not know it.
 *
 * How it counts: the clock of a zone is that of UTC plus an offset, which
 * changes twice a year. One Intl.DateTimeFormat gives the offset at the
 * start of a day, once per day; making a formatter is slow and takes
 * memory, so none is made twice. On the days the clock changes the answers
 * are those of the browser: of an hour that comes twice the first one, and
 * an hour that is skipped as if the clock had not changed yet.
 *
 * This file is the original; settings/index.html and every widget carry an
 * exact copy inside their script. After a change: Prettier, then
 * "node scripts/copy-report.cjs". Plain ES5 for old web views.
 */
(function (root) {
  'use strict';
  var DAY = 86400000;
  var MIN = 60000;
  var BAD = 'Invalid Date'; // as the browser says it

  var given = null; // the name last given
  var from = null; // the offset of this device then: did it travel since?
  var zone = null; // the zone to count in; null: the clock of this device
  var clock = null; // its one formatter
  var starts = {}; // per day of UTC: the offset at its start
  var turns = {}; // the days the clock changes: when
  var texts = {}; // the formatters of toLocaleString, by what was asked

  function set(name) {
    var here = new Date().getTimezoneOffset();
    if (!name || (name === given && here === from)) return false;
    var was = zone;
    given = name;
    from = here;
    zone = null;
    starts = {};
    turns = {};
    texts = {};
    try {
      clock = new Intl.DateTimeFormat('en-US', {
        timeZone: name,
        hour12: false,
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        second: 'numeric',
      });
      ask(0);
      var own = new Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (own !== name && own !== clock.resolvedOptions().timeZone)
        zone = name;
    } catch (e) {
      void e; // a zone this browser does not know: its own clock
    }
    return zone !== was;
  }

  // How far the clock is ahead of UTC at a moment, in ms.
  function ask(ms) {
    var p = {};
    clock.formatToParts(ms).forEach(function (x) {
      p[x.type] = Number(x.value);
    });
    // Some browsers write midnight as 24:00.
    return (
      Date.UTC(
        p.year,
        p.month - 1,
        p.day,
        p.hour % 24,
        p.minute,
        p.second
      ) -
      Math.floor(ms / 1000) * 1000
    );
  }
  function atStart(day) {
    if (starts[day] === undefined) starts[day] = ask(day * DAY);
    return starts[day];
  }
  function offset(ms) {
    if (isNaN(ms)) return NaN;
    var day = Math.floor(ms / DAY);
    var a = atStart(day);
    var b = atStart(day + 1);
    if (a === b) return a;
    // The clock changes on this day: at which minute?
    if (turns[day] === undefined) {
      var lo = 0;
      var hi = DAY / MIN;
      while (hi - lo > 1) {
        var mid = (lo + hi) >> 1;
        if (ask(day * DAY + mid * MIN) === a) lo = mid;
        else hi = mid;
      }
      turns[day] = day * DAY + hi * MIN;
    }
    return ms < turns[day] ? a : b;
  }
  // The moment at which the clock shows w (its time, read as UTC).
  function moment(w) {
    var a = offset(w - DAY);
    var b = offset(w + DAY);
    if (a === b || offset(w - a) === a) return w - a;
    return offset(w - b) === b ? w - b : w - a;
  }

  // The date: t is the moment, w what the clock shows then, read as UTC.
  function Zoned(ms) {
    put(this, ms);
  }
  function put(d, ms) {
    d.t = ms;
    d.w = new Date(ms + offset(ms));
    return ms;
  }
  var P = Zoned.prototype;
  [
    'FullYear',
    'Month',
    'Date',
    'Day',
    'Hours',
    'Minutes',
    'Seconds',
    'Milliseconds',
  ].forEach(function (f) {
    P['get' + f] = function () {
      return this.w['getUTC' + f]();
    };
    P['getUTC' + f] = function () {
      return new Date(this.t)['getUTC' + f]();
    };
    if (f === 'Day') return;
    P['set' + f] = function () {
      var w = new Date(this.w.getTime());
      return put(this, moment(w['setUTC' + f].apply(w, arguments)));
    };
    P['setUTC' + f] = function () {
      var t = new Date(this.t);
      return put(this, t['setUTC' + f].apply(t, arguments));
    };
  });
  P.getTime = P.valueOf = function () {
    return this.t;
  };
  P.setTime = function (ms) {
    return put(this, new Date(ms).getTime());
  };
  P.getTimezoneOffset = function () {
    return -offset(this.t) / MIN;
  };
  ['toISOString', 'toJSON', 'toUTCString'].forEach(function (f) {
    P[f] = function () {
      return new Date(this.t)[f]();
    };
  });
  // "Thu Dec 24 2026", "23:50:00", and the two together.
  P.toDateString = function () {
    var p = this.w.toUTCString().split(/[ ,]+/);
    return isNaN(this.t) ? BAD : [p[0], p[2], p[1], p[3]].join(' ');
  };
  P.toTimeString = function () {
    return isNaN(this.t) ? BAD : this.w.toUTCString().split(' ')[4];
  };
  P.toString = function () {
    return isNaN(this.t)
      ? BAD
      : this.toDateString() + ' ' + this.toTimeString();
  };
  // As the browser writes them: when none of the first is asked for, all
  // of the second.
  var DAYS = ['year', 'month', 'day'];
  var HOURS = ['hour', 'minute', 'second'];
  var ANY_DAY = /^(weekday|year|month|day|dateStyle)$/;
  var ANY_HOUR =
    /^(dayPeriod|hour|minute|second|fractionalSecondDigits|timeStyle)$/;
  [
    ['toLocaleString', [ANY_DAY, ANY_HOUR], DAYS.concat(HOURS)],
    ['toLocaleDateString', [ANY_DAY], DAYS],
    ['toLocaleTimeString', [ANY_HOUR], HOURS],
  ].forEach(function (x) {
    P[x[0]] = function (lang, opts) {
      if (isNaN(this.t)) return BAD;
      var key = x[0] + JSON.stringify([lang, opts]);
      if (!texts[key]) {
        var o = { timeZone: zone };
        var some = false;
        Object.keys(opts || {}).forEach(function (k) {
          if (opts[k] === undefined) return;
          o[k] = opts[k];
          x[1].forEach(function (any) {
            some = some || any.test(k);
          });
        });
        if (!some)
          x[2].forEach(function (k) {
            o[k] = 'numeric';
          });
        texts[key] = new Intl.DateTimeFormat(lang, o);
      }
      return texts[key].format(this.t);
    };
  });

  // As new Date(): now, a moment (ms, a text, a date), or a year, a month
  // from 0, a day, hours, ... on the clock.
  function date(a, b, c, d, e, f, g) {
    var n = arguments.length;
    var here = zone === null;
    if (n === 0) return here ? new Date() : new Zoned(Date.now());
    if (n === 1)
      return here ? new Date(a) : new Zoned(new Date(a).getTime());
    if (n === 2) c = 1;
    return here
      ? new Date(a, b, c, d || 0, e || 0, f || 0, g || 0)
      : new Zoned(
          moment(Date.UTC(a, b, c, d || 0, e || 0, f || 0, g || 0))
        );
  }

  root.HbmZone = {
    set: set,
    date: date,
    // The zone it counts in; null: the clock of this device is used.
    name: function () {
      return zone;
    },
  };
})(globalThis);
