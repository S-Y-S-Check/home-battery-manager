/* HbmReport 1 (0.6.2): draws the report of a week, month or year from the
   figures of GET /report/:kind/:key (lib/report/period.ts, ReportData).
   0.7.7 (M178): and of one day: the same parts, with an hour where the others
   have a day, and its quarters (day, lib/report/hours.ts).
   This file is the original; settings/index.html carries an exact copy
   inside its script (run "node scripts/copy-report.cjs" after a change;
   test/settings/report-copy.test.ts keeps both the same). Plain ES5 for old
   web views. No sums of a period are made here, only drawing and wording.

   tree(data, words, fmt, {narrow}) makes a tree of [tag, attrs, ...kids];
   toDom makes nodes of it (for the page), toHtml escaped text (for the
   document), toText plain text to copy; doc is the whole document. Text
   from devices only ever becomes text: the tags and attributes come from
   the fixed lists below.
   words(key) = the text under settings.report; fmt = {lang, app, netTo:
   last day of net metering or null, made: when, as text}. */
(function (root) {
  'use strict';
  var NS = 'http://www.w3.org/2000/svg';
  var NB = '\u00a0';
  // No break, no width: keeps a minus with its euro sign.
  var WJ = '\u2060';

  var SUN = '#f2a600';
  var BAT = '#24834f';
  var GRID = '#8c96a5';
  var DEV = ['#0f4a96', '#2370cd', '#519ced', '#84b9f3'];
  var REST = '#d3d8df';
  var BLUE = '#2370cd';
  // Worked out, next to BLUE for what was measured.
  var CALC = '#84b9f3';
  var INK = '#1c2430';
  var SOFT = '#55606f';
  var LINE = '#e3e7ec';
  var BASE = '#aab2bd';
  // What the battery did, in the prices of one day: charged, delivered; as
  // everywhere in the app (owner, 02-01): blue and green.
  var ACT = { 1: '#2f6fdb', '-1': BAT, 0: REST };
  // Little to much: one hue, light to dark.
  var HEAT = [
    '#cfe3fa',
    '#9cc6f5',
    '#5fa5ee',
    '#2f7fdb',
    '#1c5fb4',
    '#0c3a7a',
  ];
  // The three flows, in the order of the circle and the columns.
  var FLOWS = [
    ['sun', SUN],
    ['battery', BAT],
    ['grid', GRID],
  ];

  var TAGS = (
    'div h1 h2 h3 p span table thead tbody tfoot tr th td ' +
    'figure figcaption dl dt dd svg path rect circle line text title'
  ).split(' ');
  var ATTRS = (
    'class colspan scope role aria-label viewBox width height x y x1 y1 ' +
    'x2 y2 cx cy r rx d fill fill-opacity stroke stroke-width ' +
    'stroke-dasharray stroke-linecap stroke-linejoin text-anchor ' +
    'font-size font-weight preserveAspectRatio'
  ).split(' ');

  // --- styles -------------------------------------------------------------
  // Every selector under .hbm-r. Narrow first; .hbm-wide (the document)
  // gets more room from 600 px and on paper.
  var CSS = [
    '.hbm-r{box-sizing:border-box;background:#fff;color:#1c2430;',
    'font:400 15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,Arial,',
    'sans-serif;text-align:left;overflow-wrap:break-word}',
    '.hbm-r *{box-sizing:border-box}',
    '.hbm-r p{margin:0 0 .6em;color:#1c2430;font-size:1em;max-width:88ch}',
    '.hbm-r p.soft{color:#55606f;font-size:.88em}',
    '.hbm-r p.lead{font-size:1.08em}',
    '.hbm-r p.warn{border-left:3px solid #f07c00;padding:.1em 0 .1em .7em}',
    '.hbm-r .top{border-top:5px solid #1b3f7a;padding:1em 0 .2em}',
    '.hbm-r .kick{color:#55606f;font-size:.88em;font-weight:600}',
    '.hbm-r h1{margin:.1em 0;color:#1b3f7a;font-size:1.85em;',
    'line-height:1.15;font-weight:700}',
    '.hbm-r p.dates{font-size:1.02em;margin-bottom:.2em}',
    '.hbm-r .sec{margin:0;padding:1.5em 0 .3em}',
    '.hbm-r h2{margin:0 0 .6em;padding:0 0 .3em;color:#1b3f7a;',
    'font-size:1.25em;line-height:1.25;font-weight:700;',
    'border-bottom:2px solid #dfe5ee}',
    '.hbm-r h2 .no{color:#b35a00;margin-right:.45em}',
    '.hbm-r h3{margin:1.1em 0 .4em;color:#1c2430;font-size:1em;',
    'line-height:1.3;font-weight:700}',
    '.hbm-r figure{margin:1em 0 1.1em;padding:0}',
    '.hbm-r figcaption{margin:0 0 .35em;color:#1c2430;font-weight:700;',
    'font-size:.95em;line-height:1.3}',
    '.hbm-r figcaption .u{color:#55606f;font-weight:400}',
    '.hbm-r svg{display:block;width:100%;height:auto;overflow:visible}',
    '.hbm-r svg.coin{display:inline-block;width:1.15em;height:1.15em;',
    'margin-right:.3em;vertical-align:-.2em}',
    '.hbm-r .gain{color:#2e7d32;font-weight:700}',
    '.hbm-r .loss{color:#c62828;font-weight:700}',
    '.hbm-r svg text{font-family:inherit;',
    'font-variant-numeric:tabular-nums}',
    // White around a figure on a line, so both stay readable.
    '.hbm-r .cap{paint-order:stroke;stroke:#fff;stroke-width:3px;',
    'stroke-linejoin:round}',
    '.hbm-r .wide{display:none}',
    '.hbm-r .keys{display:flex;flex-wrap:wrap;gap:.1em 1.1em;',
    'margin:0 0 .4em;color:#55606f;font-size:.85em}',
    '.hbm-r .key{display:inline-flex;align-items:center;gap:.4em}',
    '.hbm-r svg.sw{width:.75em;height:.75em;flex:none;',
    'display:inline-block;vertical-align:-.05em}',
    '.hbm-r svg.swl{width:1.5em;height:.75em;flex:none}',
    '.hbm-r svg.ramp{width:7.5em;height:.8em;flex:none}',
    // Tiles.
    '.hbm-r .tiles{display:grid;',
    'grid-template-columns:repeat(2,minmax(0,1fr));',
    'gap:.6em;margin:.2em 0 1em}',
    '.hbm-r .tile{border:1px solid #dfe3e9;border-top:4px solid #8c96a5;',
    'border-radius:6px;padding:.55em .65em .6em;break-inside:avoid}',
    '.hbm-r .t-house{border-top-color:#1b3f7a}',
    '.hbm-r .t-sun{border-top-color:#f2a600}',
    '.hbm-r .t-bat{border-top-color:#24834f}',
    '.hbm-r .t-cost{border-top-color:#2370cd}',
    '.hbm-r .tl{color:#55606f;font-size:.82em;line-height:1.3}',
    '.hbm-r .tv{margin:.1em 0 .15em;font-size:1.5em;line-height:1.2;',
    'font-weight:700}',
    '.hbm-r .tu{font-size:.6em;font-weight:600}',
    '.hbm-r .ts{color:#55606f;font-size:.8em;line-height:1.35;',
    'margin-top:.2em}',
    '.hbm-r .ts.m{color:#1c2430}',
    '.hbm-r .facts .tile{border-top:1px solid #dfe3e9;',
    'background:#f7f9fb}',
    '.hbm-r .facts .tv{font-size:1.15em}',
    // Tables.
    '.hbm-r table{display:table;table-layout:auto;width:100%;margin:0;',
    'border-collapse:collapse;overflow:visible;',
    'color:#1c2430;font-size:.9em;font-variant-numeric:tabular-nums}',
    '.hbm-r th,.hbm-r td{padding:.32em .5em .32em 0;text-align:left;',
    'vertical-align:middle;border:0;border-bottom:1px solid #e3e7ec;',
    'background:none;color:#1c2430;word-break:normal;font-weight:400}',
    '.hbm-r thead th{color:#55606f;font-size:.92em;font-weight:600;',
    'vertical-align:bottom;border-bottom:1.5px solid #aab2bd;',
    'line-height:1.25}',
    '.hbm-r thead .u{display:block;font-weight:400}',
    '.hbm-r th.n,.hbm-r td.n{text-align:right;white-space:nowrap;',
    'padding:.32em 0 .32em .6em}',
    '.hbm-r td.sw{width:1.8em;min-width:1.8em;padding-right:.4em;',
    'white-space:nowrap;color:#55606f}',
    '.hbm-r td.bar{width:15%;min-width:2.6em;padding:.32em 0 .32em .5em}',
    '.hbm-r td.bar svg{height:.6em}',
    // The settings page forbids breaks in all its cells, with !important.
    '.hbm-r td.nm{overflow-wrap:anywhere !important}',
    // A name with one long word on a narrow page: over the whole width, with
    // the bar and the figures under it, so it is not cut in the middle.
    '@media screen and (max-width:599px){',
    '.hbm-r td.sw{width:1.5em;min-width:1.5em;padding-right:.2em}',
    '.hbm-r :is(th,td).n{padding-left:.4em}',
    '.hbm-r td.nm.long span{display:block;width:19em;margin-right:-19em;',
    'padding-bottom:1.5em}',
    '.hbm-r td.nm.long~td{vertical-align:bottom}',
    '.hbm-r td.nm.long~td.bar{padding-bottom:.7em}',
    '}',
    '.hbm-r tr.sum td,.hbm-r tr.sum th{border-bottom:0;font-weight:700;',
    'border-top:1.5px solid #aab2bd}',
    '.hbm-r tfoot{display:table-row-group}',
    '.hbm-r table+p{margin-top:.6em}',
    '.hbm-r .scroll{overflow-x:auto;-webkit-overflow-scrolling:touch;',
    'margin:0 0 .6em}',
    '.hbm-r .all table{font-size:.82em;border-collapse:separate;',
    'border-spacing:0}',
    // The day stays in view while the figures scroll by.
    '.hbm-r .all th:first-child{position:sticky;left:0;background:#fff;',
    'white-space:nowrap}',
    // The circle with its table.
    '.hbm-r svg.donut{width:210px;max-width:100%;margin:.2em auto .8em}',
    '.hbm-r dl{margin:0;font-size:.92em}',
    '.hbm-r dt{margin:.7em 0 0;color:#1b3f7a;font-weight:700}',
    '.hbm-r dd{margin:.1em 0 0;padding:0}',
    '.hbm-r dd p:last-child{margin-bottom:0}',
    '.hbm-r .end{margin-top:1.6em;padding-top:.6em;color:#55606f;',
    'border-top:1px solid #dfe3e9;font-size:.82em}',
    '@media print,(min-width:600px){',
    '.hbm-r.hbm-wide .slim{display:none}',
    '.hbm-r.hbm-wide .wide{display:block}',
    '.hbm-r.hbm-wide h1{font-size:2.3em}',
    '.hbm-r.hbm-wide .tiles{',
    'grid-template-columns:repeat(3,minmax(0,1fr));gap:.8em}',
    '.hbm-r.hbm-wide .facts{',
    'grid-template-columns:repeat(4,minmax(0,1fr))}',
    '.hbm-r.hbm-wide .tv{font-size:1.75em}',
    '.hbm-r.hbm-wide .facts .tv{font-size:1.25em}',
    '.hbm-r.hbm-wide .pie{display:flex;align-items:center;gap:2.2em}',
    '.hbm-r.hbm-wide svg.donut{width:230px;flex:none;margin:0}',
    '.hbm-r.hbm-wide .pie .tab{flex:1;min-width:0}',
    '.hbm-r.hbm-wide td.bar{width:34%;padding-left:1em}',
    '.hbm-r.hbm-wide dl{display:grid;',
    'grid-template-columns:10.5em minmax(0,1fr)}',
    '.hbm-r.hbm-wide dt,.hbm-r.hbm-wide dd{margin:0;padding:.45em 0;',
    'border-bottom:1px solid #e3e7ec}',
    '.hbm-r.hbm-wide .all th:first-child{position:static}',
    '}',
    // On a screen no letter is smaller than 14 px; on paper they are.
    '@media screen{',
    '.hbm-r :is(p.soft,.kick,figcaption .u,.key,.tl,.ts,.tu,.end,dl,table,',
    'thead th,.u),.hbm-r .all table{font-size:14px}',
    '.hbm-r .end p{font-size:14px}',
    '}',
    '@media print{',
    '.hbm-r{font-size:13px;line-height:1.42}',
    '.hbm-r .sec{padding-top:1.2em}',
    '.hbm-r .brk{break-before:page;padding-top:0}',
    '.hbm-r h2,.hbm-r h3,.hbm-r figcaption{break-after:avoid}',
    // A heading with only its first sentence is no foot of a page either.
    '.hbm-r h2+p,.hbm-r p.warn{break-after:avoid}',
    '.hbm-r figure,.hbm-r tr,.hbm-r .tiles,.hbm-r dt,.hbm-r dd{',
    'break-inside:avoid}',
    '.hbm-r.hbm-wide svg.donut{width:200px}',
    '.hbm-r thead{display:table-header-group}',
    // No table that starts with one row at the foot of a page.
    '.hbm-r thead,.hbm-r tbody tr:nth-child(-n+3){break-after:avoid}',
    '.hbm-r tbody tr:nth-last-child(-n+2),.hbm-r tfoot{',
    'break-before:avoid}',
    // The paragraphs are short: none is cut in two.
    '.hbm-r p{break-inside:avoid}',
    '.hbm-r .scroll{overflow:visible}',
    '}',
  ].join('');

  // What only the document needs: the paper, the ground, the bar on top.
  var DOC_CSS = [
    '@page{size:A4 portrait;margin:16mm 14mm 18mm;',
    '@bottom-right{content:counter(page) " / " counter(pages);',
    'font:9pt sans-serif;color:#55606f}}',
    'html{-webkit-print-color-adjust:exact;print-color-adjust:exact;',
    '-webkit-text-size-adjust:100%}',
    'body{margin:0;background:#e9edf2}',
    'body>.hbm-r{max-width:880px;margin:0 auto;padding:0 18px 28px}',
    '.noprint{max-width:880px;margin:0 auto;padding:12px 18px;',
    'box-sizing:border-box;background:#fff4df;color:#1c2430;',
    'font:600 14px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,',
    'Arial,sans-serif}',
    '@media screen and (min-width:920px){',
    '.noprint{margin-top:22px;padding:12px 44px}',
    'body>.hbm-r{padding:6px 44px 44px;margin-bottom:40px}}',
    '@media print{body{background:#fff}.noprint{display:none}',
    'body>.hbm-r{max-width:none;padding:0;margin:0}}',
  ].join('');

  // --- numbers and dates --------------------------------------------------
  function isNum(v) {
    return typeof v === 'number' && isFinite(v);
  }
  function fill(text, map) {
    return String(text).replace(/\{(\w+)\}/g, function (all, k) {
      return map && map[k] !== undefined ? String(map[k]) : all;
    });
  }
  function number(en, v, digits) {
    if (!isNum(v)) return '\u2014';
    var s = Math.abs(v).toFixed(digits);
    var minus = v < 0 && Number(s) !== 0;
    var parts = s.split('.');
    parts[0] = parts[0].replace(/\B(?=(\d{3})+$)/g, en ? ',' : '.');
    return (minus ? '\u2212' : '') + parts.join(en ? '.' : ',');
  }
  /** Whether a written number is more than only zeros. */
  function some(text) {
    return /[1-9]/.test(text);
  }
  function dayParts(date) {
    var y = +date.slice(0, 4);
    var m = +date.slice(5, 7);
    var d = +date.slice(8, 10);
    // 0 = Monday, as the lists of days and the hours per weekday.
    var w = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
    return { y: y, m: m, d: d, w: w };
  }
  function plusDays(date, n) {
    var q = dayParts(date);
    return new Date(Date.UTC(q.y, q.m - 1, q.d + n))
      .toISOString()
      .slice(0, 10);
  }
  /**
   * The key of the week, month or year that holds a date. A week from Sunday
   * (letter 'S', lib/week.ts) has the number of its Monday.
   */
  function keyOf(kind, date, letter) {
    if (kind === 'year') return date.slice(0, 4);
    if (kind === 'month') return date.slice(0, 7);
    if (letter === 'S') date = plusDays(date, 1);
    // The year of a week is the year of its Thursday.
    var thu = plusDays(date, 3 - dayParts(date).w);
    var first = Date.parse(thu.slice(0, 4) + '-01-01T00:00:00Z');
    var no = Math.floor(
      (Date.parse(thu + 'T00:00:00Z') - first) / (7 * 86400000) + 1
    );
    return thu.slice(0, 4) + '-' + letter + two(no);
  }
  function two(n) {
    return (n < 10 ? '0' : '') + n;
  }

  /** The days of a week in order, 0 = Monday; ws 0 = from Sunday. */
  function weekDays(ws) {
    return ws === 0 ? [6, 0, 1, 2, 3, 4, 5] : [0, 1, 2, 3, 4, 5, 6];
  }

  /** "week 50 van 2026", "november 2026", "2026", "donderdag 10 …". */
  function periodName(kind, key, words) {
    var y = key.slice(0, 4);
    if (kind === 'year') return y;
    if (kind === 'day') {
      var q = dayParts(key);
      return [
        String(words('days')).split(',')[q.w],
        q.d,
        String(words('months')).split(',')[q.m - 1],
        y,
      ].join(' ');
    }
    var no = Number(key.slice(-2));
    return kind === 'month'
      ? String(words('months')).split(',')[no - 1] + ' ' + y
      : fill(words('week_name'), { n: no, year: y });
  }
  /** "21 december 2026 19:05", in the time of the Homey. */
  function moment(ms, words) {
    // zone.js stands in the page; drawn without it, the time of the device.
    var t = root.HbmZone ? root.HbmZone.date(ms) : new Date(ms);
    return (
      t.getDate() +
      NB +
      String(words('months')).split(',')[t.getMonth()] +
      NB +
      t.getFullYear() +
      ' ' +
      two(t.getHours()) +
      ':' +
      two(t.getMinutes())
    );
  }

  // 0.7.7 (M178): the texts that say something else of one day: they have a
  // second version with "_d" behind the name.
  var OF_DAY = (
    'tile_more tile_less tile_same tile_bat_sub short_use short_prev_more ' +
    'short_prev_less short_prev_same nothing sun_expected cost_none ' +
    'priced_part price_line price_neg bat_none bat_no_compare bat_gain ' +
    'bat_loss bat_same bat_bars_sub bat_first h_special rec_none made calculated ' +
    'layout how_missing miss_none miss_part miss_price'
  ).split(' ');

  /** What the parts below need: the data, the words and the numbers. */
  function context(data, words, fmt, opts) {
    var en = fmt.lang === 'en';
    var lists = {};
    var c = {
      d: data,
      fmt: fmt,
      narrow: !!(opts && opts.narrow),
      year: data.kind === 'year',
      day: data.kind === 'day',
      week: weekDays(data.ws),
    };
    // A number stays on one line with its unit.
    c.t = function (key, map) {
      if (c.day && OF_DAY.indexOf(key) >= 0) key += '_d';
      return fill(words(key), map).replace(
        /(\d) (kWh|watts?|W|%|\u20ac|dagen|days)(?![\w])/g,
        '$1' + NB + '$2'
      );
    };
    c.list = function (key) {
      if (!lists[key]) lists[key] = String(words(key)).split(',');
      return lists[key];
    };
    c.n = function (v, digits) {
      return number(en, v, digits === undefined ? 1 : digits);
    };
    c.kwh = function (v) {
      return c.n(v) + NB + 'kWh';
    };
    c.watt = function (v) {
      return c.n(v, 0) + NB + 'W';
    };
    // A figure that stands alone: no decimals from 100, two below 1.
    c.big = function (v) {
      var a = Math.abs(v);
      return c.n(v, a >= 99.95 ? 0 : a >= 1 || a === 0 ? 1 : 2);
    };
    c.eur = function (v, digits) {
      if (!isNum(v)) return '\u2014';
      var s = number(en, Math.abs(v), digits === undefined ? 2 : digits);
      return (v < 0 && some(s) ? '\u2212' + WJ : '') + '\u20ac' + NB + s;
    };
    c.pct = function (q) {
      return (q.tiny ? '<' + NB + '1' : q.pct) + NB + '%';
    };
    c.days = function (n) {
      return n + NB + c.t(n === 1 ? 'day_one' : 'day_more');
    };
    // "7 december 2026", "ma 7 dec", "maandag 7 december".
    c.date = function (date) {
      var q = dayParts(date);
      return q.d + NB + c.list('months')[q.m - 1] + NB + q.y;
    };
    c.short = function (date) {
      var q = dayParts(date);
      return (
        c.list('days_short')[q.w] +
        NB +
        q.d +
        NB +
        c.list('months_short')[q.m - 1]
      );
    };
    c.long = function (date) {
      var q = dayParts(date);
      return (
        c.list('days')[q.w] + ' ' + q.d + NB + c.list('months')[q.m - 1]
      );
    };
    c.period = function (kind, key) {
      return periodName(kind, key, words);
    };
    c.name = c.period(data.kind, data.key);
    // The name of a column: a day, a month of the year, or an hour of the
    // day ("02:00", and "02:00+" when the clock gives that hour twice).
    c.col = function (k) {
      if (c.day) {
        var name = hourName(+k.slice(0, 2));
        return /\+$/.test(k) ? name + ' ' + c.t('hour_again') : name;
      }
      return k.length === 7 ? c.period('month', k) : c.long(k);
    };
    // "per uur, in kWh": what one column of a chart is.
    c.per = function (unit) {
      return c.t(
        (c.day ? 'per_hour_' : c.year ? 'per_month_' : 'per_day_') + unit
      );
    };
    return c;
  }

  // --- small parts --------------------------------------------------------
  function r1(v) {
    return Math.round(v * 10) / 10;
  }
  function withMore(attrs, more) {
    for (var k in more || {}) attrs[k] = more[k];
    return attrs;
  }
  function p(text, cls) {
    return ['p', cls ? { class: cls } : {}, text];
  }
  function rect(x, y, w, h, color, title, more) {
    return [
      'rect',
      withMore(
        { x: r1(x), y: r1(y), width: r1(w), height: r1(h), fill: color },
        more
      ),
      title ? ['title', {}, title] : null,
    ];
  }
  /** Nothing to see, only a place to point at. */
  function spot(x, y, w, h, title) {
    return rect(x, y, w, h, '#ffffff', title, { 'fill-opacity': 0 });
  }
  function label(x, y, text, anchor, color, more) {
    return [
      'text',
      withMore(
        {
          x: r1(x),
          y: r1(y),
          'text-anchor': anchor || 'middle',
          'font-size': 11,
          fill: color || SOFT,
        },
        more
      ),
      text,
    ];
  }
  function rule(x1, y1, x2, y2, color, more) {
    return [
      'line',
      withMore(
        {
          x1: r1(x1),
          y1: r1(y1),
          x2: r1(x2),
          y2: r1(y2),
          stroke: color,
          'stroke-width': 1,
        },
        more
      ),
    ];
  }
  function dot(x, y, color) {
    return [
      'circle',
      {
        cx: r1(x),
        cy: r1(y),
        r: 4,
        fill: color,
        stroke: '#ffffff',
        'stroke-width': 1.5,
      },
    ];
  }
  function swatch(color) {
    return [
      'svg',
      { class: 'sw', viewBox: '0 0 10 10' },
      rect(0, 0, 10, 10, color, null, { rx: 2 }),
    ];
  }
  function key(color, name) {
    return ['span', { class: 'key' }, swatch(color), name];
  }
  function keys(list) {
    return ['div', { class: 'keys' }].concat(list);
  }
  /** A name with a small drawing of its own before it, or with its line. */
  function wideKey(kid, name) {
    return [
      'span',
      { class: 'key' },
      ['svg', { class: 'swl', viewBox: '0 0 20 10' }, kid],
      name,
    ];
  }
  function lineKey(color, name, dash) {
    return wideKey(
      rule(
        1,
        5,
        19,
        5,
        color,
        withMore(
          { 'stroke-width': 2.5, 'stroke-linecap': 'round' },
          dash ? { 'stroke-dasharray': dash } : null
        )
      ),
      name
    );
  }
  function svg(w, h, name, kids) {
    return [
      'svg',
      {
        viewBox: '0 0 ' + w + ' ' + r1(h),
        role: 'img',
        'aria-label': name,
      },
    ].concat(kids);
  }
  // The width of a text of 11 units, on the safe side.
  function textW(text) {
    return String(text).length * 6.1;
  }
  /** A drawing in the width that is needed; the document holds both. */
  function drawing(c, make) {
    if (c.narrow) return make(340);
    return [
      'div',
      {},
      ['div', { class: 'slim' }, make(340)],
      ['div', { class: 'wide' }, make(640)],
    ];
  }
  function figure(title, unit, kids) {
    return [
      'figure',
      {},
      [
        'figcaption',
        {},
        title,
        unit ? ['span', { class: 'u' }, ' ' + unit] : null,
      ],
    ].concat(kids);
  }
  function th(text, cls, span) {
    var a = { scope: 'col' };
    if (cls) a.class = cls;
    if (span) a.colspan = span;
    return ['th', a, text];
  }
  function td(text, cls) {
    return ['td', cls ? { class: cls } : {}, text];
  }

  // --- charts -------------------------------------------------------------
  /** Round steps for an axis from lo to hi, with 0 on it when asked. */
  function axis(lo, hi, zero) {
    if (zero) {
      lo = Math.min(0, lo);
      hi = Math.max(0, hi);
    }
    if (!(hi > lo)) hi = lo + 1;
    var raw = (hi - lo) / 4;
    var ten = Math.floor(Math.log(raw) / Math.LN10 + 1e-9);
    var m = raw / Math.pow(10, ten);
    var nice = m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10;
    var step = nice * Math.pow(10, ten);
    var from = Math.floor(lo / step + 1e-9);
    var to = Math.ceil(hi / step - 1e-9);
    var ticks = [];
    for (var k = from; k <= to; k++) ticks.push(k * step);
    return {
      lo: from * step,
      hi: to * step,
      ticks: ticks,
      digits: Math.max(
        0,
        (nice === 2.5 ? 1 : nice === 10 ? -1 : 0) - ten
      ),
    };
  }
  /** The place of the plot: x in slots, y in values, the axis drawn. */
  function plot(c, W, o) {
    var a = axis(o.lo, o.hi, o.zero);
    // o.side: two drawings under each other begin at the same place.
    var tickW = a.ticks.reduce(function (most, v) {
      return Math.max(most, textW(c.n(v, a.digits)));
    }, o.side || 0);
    var g = {
      left: tickW + 8,
      right: W - o.room,
      top: 18,
      high: 150,
      out: [],
    };
    g.foot = g.top + g.high;
    g.slot = (g.right - g.left) / o.n;
    g.x = function (i) {
      return g.left + g.slot * (i + 0.5);
    };
    g.y = function (v) {
      return g.top + ((a.hi - v) / (a.hi - a.lo)) * g.high;
    };
    // A word above a point, never past the edges.
    g.above = function (i, y, text) {
      var half = textW(text) / 2;
      return label(
        Math.max(g.left + half, Math.min(g.right - half, g.x(i))),
        y,
        text,
        'middle',
        INK,
        { class: 'cap', 'font-weight': 600 }
      );
    };
    a.ticks.forEach(function (v) {
      var zero = Math.abs(v) < 1e-9;
      g.out.push(
        rule(g.left, g.y(v), g.right, g.y(v), zero ? BASE : LINE),
        label(tickW + 2, g.y(v) + 3.8, c.n(zero ? 0 : v, a.digits), 'end')
      );
    });
    return g;
  }

  /** A bar from its base line, round at the end of the data only. */
  function bar(x, y, w, h, color, title, down) {
    var r = Math.min(3, w / 2, h);
    var to = down ? 1 : -1;
    var base = down ? y : y + h;
    return [
      'path',
      {
        d:
          'M' +
          [r1(x), r1(base)].join(' ') +
          'v' +
          r1(to * (h - r)) +
          'q' +
          ['0', r1(to * r), r1(r), r1(to * r)].join(' ') +
          'h' +
          r1(w - 2 * r) +
          'q' +
          [r1(r), '0', r1(r), r1(-to * r)].join(' ') +
          'v' +
          r1(-to * (h - r)) +
          'z',
        fill: color,
      },
      ['title', {}, title],
    ];
  }

  // The words under the columns: the days of a week, the months, every third
  // hour of a day, or the days of a month as far as they fit.
  function xTick(c, k, n, slot) {
    if (c.day) {
      return +k.slice(0, 2) % 3 || k.length > 5 ? '' : k.slice(0, 2);
    }
    if (k.length === 7) {
      var name = c.list('months_short')[Number(k.slice(5)) - 1];
      return slot < 24 ? name.charAt(0).toUpperCase() : name;
    }
    var q = dayParts(k);
    if (n <= 7) return c.list('days_short')[q.w] + NB + q.d;
    var fits = slot >= 17 || q.d === 1 || q.d % 5 === 0;
    return fits ? String(q.d) : '';
  }

  /**
   * Columns on one base line. o.cols: [{k, parts: [[value, colour, title]]
   * or null (not measured, or the text of why), sum}]; o.cap(v) = the text on
   * a column; o.avg = [value, text] of the mean day.
   */
  function columns(c, W, o) {
    var most = -1;
    var least = -1;
    o.cols.forEach(function (x, i) {
      if (!x.parts) return;
      if (most < 0 || x.sum > o.cols[most].sum) most = i;
      if (x.sum < 0 && (least < 0 || x.sum < o.cols[least].sum))
        least = i;
    });
    var n = o.cols.length;
    var g = plot(c, W, {
      lo: least < 0 ? 0 : o.cols[least].sum,
      hi: most < 0 ? 0 : o.cols[most].sum,
      zero: true,
      n: n,
      room: o.avg ? 38 : 4,
    });
    var out = g.out;
    var w = Math.min(W > 400 ? 26 : 22, g.slot * 0.74);
    var gap = g.slot > 14 ? 2 : 1;
    // Every figure on its column when all fit; else only the highest and,
    // below zero, the lowest.
    var room = o.cols.every(function (x) {
      return !x.parts || textW(o.cap(x.sum)) + 3 <= g.slot;
    });
    var caps = [];
    o.cols.forEach(function (x, i) {
      var mid = g.x(i);
      var tick = xTick(c, x.k, n, g.slot);
      if (tick) out.push(label(mid, g.foot + 15, tick));
      if (!x.parts) {
        // An empty place, that says so when pointed at.
        out.push(
          spot(
            mid - g.slot / 2,
            g.top,
            g.slot,
            g.high,
            c.col(x.k) + ': ' + c.t(x.why || 'no_data')
          )
        );
        return;
      }
      var shown = x.parts.filter(function (q) {
        return q[0] !== 0;
      });
      var at = 0;
      shown.forEach(function (q, k) {
        var y0 = g.y(at);
        at += q[0];
        var y1 = g.y(at);
        var h = Math.abs(y0 - y1);
        if (k === shown.length - 1) {
          out.push(
            bar(mid - w / 2, Math.min(y0, y1), w, h, q[1], q[2], q[0] < 0)
          );
          return;
        }
        // White between two parts, unless a part would vanish.
        var cut = h > gap + 1 ? gap : 0;
        out.push(rect(mid - w / 2, y1 + cut, w, h - cut, q[1], q[2]));
      });
      if (shown.length && (room || i === most || i === least)) {
        var end = g.y(x.sum);
        var base = x.sum < 0 ? end + 13 : end - 5;
        var line = o.avg ? g.y(o.avg[0]) : -99;
        // White behind a figure that the line of the mean would cross.
        if (line > base - 11 && line < base + 3) {
          var wide = textW(o.cap(x.sum)) + 4;
          caps.push(rect(mid - wide / 2, base - 10, wide, 12, '#ffffff'));
        }
        caps.push(g.above(i, base, o.cap(x.sum)));
      }
    });
    if (o.avg) {
      var ya = g.y(o.avg[0]);
      out.push(
        rule(g.left, ya, g.right + 3, ya, SOFT, {
          'stroke-width': 1.5,
          'stroke-dasharray': '6 4',
        }),
        label(g.right + 6, ya - 3, c.t('avg_short'), 'start'),
        label(g.right + 6, ya + 12, o.avg[1], 'start', INK, {
          'font-weight': 600,
        })
      );
    }
    return svg(W, g.foot + 20, o.name, out.concat(caps));
  }

  /** The places of a line that have a value, in rows without a gap. */
  function runs(values) {
    var out = [];
    var run = null;
    values.forEach(function (v, i) {
      if (!isNum(v)) {
        run = null;
      } else if (run) {
        run.push(i);
      } else {
        run = [i];
        out.push(run);
      }
    });
    return out;
  }
  /**
   * Lines over equal places. o.lines: [{v: [], color, area, dash}]; o.hi: the
   * axis goes up to this at least; o.band:
   * [lowest[], highest[]]; o.ticks: [[place, text, at the edge]]; o.tips: a
   * text per place; o.marks: [[place, value, text, colour]].
   */
  function lines(c, W, o) {
    var r = range(
      o.lines.reduce(
        function (list, l) {
          return list.concat(l.v);
        },
        (o.band || []).reduce(function (list, v) {
          return list.concat(v);
        }, [])
      )
    );
    var n = o.tips.length;
    var g = plot(c, W, {
      lo: r.lo,
      hi: isNum(o.hi) ? Math.max(o.hi, r.hi) : r.hi,
      zero: o.zero,
      n: n,
      room: 8,
      side: o.side,
    });
    var out = g.out;
    var pt = function (i, v) {
      return r1(g.x(i)) + ' ' + r1(g.y(v));
    };
    var path = function (d, more) {
      out.push(['path', withMore({ d: d }, more)]);
    };
    o.ticks.forEach(function (q) {
      if (!q[1]) return;
      var x = q[2] ? g.left + g.slot * q[0] : g.x(q[0]);
      out.push(label(x, g.foot + 15, q[1]));
    });
    if (o.band) {
      runs(o.band[0]).forEach(function (run) {
        var i = run[0];
        if (run.length === 1) {
          var y = g.y(o.band[1][i]);
          out.push(
            rect(g.x(i) - 5, y, 10, g.y(o.band[0][i]) - y, BLUE, null, {
              'fill-opacity': 0.18,
            })
          );
          return;
        }
        var up = run.map(function (k) {
          return pt(k, o.band[1][k]);
        });
        var down = run.map(function (k) {
          return pt(k, o.band[0][k]);
        });
        path('M' + up.concat(down.reverse()).join('L') + 'z', {
          fill: BLUE,
          'fill-opacity': 0.18,
        });
      });
    }
    o.lines.forEach(function (l) {
      runs(l.v).forEach(function (run) {
        var d = run
          .map(function (i) {
            return pt(i, l.v[i]);
          })
          .join('L');
        if (run.length > 1) {
          if (l.area) {
            path(
              'M' +
                [pt(run[0], 0), d, pt(run[run.length - 1], 0)].join('L') +
                'z',
              { fill: l.color, 'fill-opacity': 0.14 }
            );
          }
          path(
            'M' + d,
            withMore(
              {
                fill: 'none',
                stroke: l.color,
                'stroke-width': 2,
                'stroke-linecap': 'round',
                'stroke-linejoin': 'round',
              },
              l.dash ? { 'stroke-dasharray': l.dash } : null
            )
          );
        }
        if (run.length === 1 || n <= 12) {
          run.forEach(function (i) {
            out.push(dot(g.x(i), g.y(l.v[i]), l.color));
          });
        }
      });
    });
    (o.marks || []).forEach(function (m) {
      out.push(
        dot(g.x(m[0]), g.y(m[1]), m[3]),
        g.above(m[0], g.y(m[1]) - 8, m[2])
      );
    });
    o.tips.forEach(function (tip, i) {
      out.push(spot(g.x(i) - g.slot / 2, g.top, g.slot, g.high, tip));
    });
    return svg(W, g.foot + 20, o.name, out);
  }

  /** The slices of a circle, in degrees from the top; together 360. */
  function slices(parts) {
    var total = parts.reduce(function (s, q) {
      return s + q.v;
    }, 0);
    var at = 0;
    return parts.map(function (q, i) {
      var from = at;
      at = i === parts.length - 1 ? 360 : at + (q.v / total) * 360;
      return { key: q.key, from: from, to: at };
    });
  }
  /** Whether the parts make a circle; else a sentence is written. */
  function isPie(parts) {
    return (
      parts.length >= 2 &&
      parts.every(function (q) {
        return isNum(q.v) && q.v > 0;
      })
    );
  }
  // Dark words on the light colours, white ones on the dark.
  function inkOn(color) {
    var n = parseInt(color.slice(1), 16);
    var light =
      0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255);
    return light > 130 ? INK : '#ffffff';
  }
  function donut(c, parts, middle, under, name) {
    var at = function (deg, r) {
      var a = ((deg - 90) * Math.PI) / 180;
      return [r * Math.cos(a), r * Math.sin(a)].map(function (v) {
        return Math.round((100 + v) * 100) / 100;
      });
    };
    var out = [];
    var texts = [];
    slices(parts).forEach(function (s, i) {
      var q = parts[i];
      var big = s.to - s.from > 180 ? 1 : 0;
      out.push([
        'path',
        {
          class: 'slice',
          d:
            'M' +
            at(s.from, 96).join(' ') +
            'A96 96 0 ' +
            big +
            ' 1 ' +
            at(s.to, 96).join(' ') +
            'L' +
            at(s.to, 60).join(' ') +
            'A60 60 0 ' +
            big +
            ' 0 ' +
            at(s.from, 60).join(' ') +
            'z',
          fill: q.color,
          stroke: '#ffffff',
          'stroke-width': 2,
          'stroke-linejoin': 'round',
        },
        ['title', {}, q.name + ': ' + c.kwh(q.v) + ' (' + c.pct(q) + ')'],
      ]);
      if (q.pct < 5) return;
      var mid = at((s.from + s.to) / 2, 78);
      texts.push(
        label(mid[0], mid[1] + 4, c.pct(q), 'middle', inkOn(q.color), {
          'font-weight': 700,
          'font-size': 12,
        })
      );
    });
    return [
      'svg',
      {
        class: 'donut',
        viewBox: '0 0 200 200',
        role: 'img',
        'aria-label': name,
      },
    ].concat(out, texts, [
      label(100, 101, middle, 'middle', INK, {
        'font-size': 25,
        'font-weight': 700,
      }),
      label(100, 121, under, 'middle', SOFT, { 'font-size': 12 }),
    ]);
  }
  /** The circle with a table of its parts beside it. */
  function pie(c, parts, total, under, name) {
    var rows = parts.map(function (q) {
      return [
        'tr',
        {},
        td(swatch(q.color), 'sw'),
        nameCell(q.name, 18),
        td(c.n(q.v), 'n'),
        td(c.pct(q), 'n'),
      ];
    });
    return [
      'div',
      { class: 'pie' },
      donut(c, parts, c.big(total), under, name),
      [
        'div',
        { class: 'tab' },
        [
          'table',
          {},
          [
            'thead',
            {},
            [
              'tr',
              {},
              th(c.t('part'), null, 2),
              th('kWh', 'n'),
              th(c.t('share'), 'n'),
            ],
          ],
          ['tbody', {}].concat(rows),
          [
            'tfoot',
            {},
            [
              'tr',
              { class: 'sum' },
              ['td', { colspan: 2 }, c.t('together')],
              td(c.n(total), 'n'),
              td('100' + NB + '%', 'n'),
            ],
          ],
        ],
      ],
    ];
  }

  function range(list) {
    var out = { lo: Infinity, hi: -Infinity, gaps: false, any: false };
    list.forEach(function (v) {
      if (!isNum(v)) {
        out.gaps = true;
        return;
      }
      out.any = true;
      out.lo = Math.min(out.lo, v);
      out.hi = Math.max(out.hi, v);
    });
    return out;
  }
  function heatCell(x, y, w, h, v, r, title) {
    var k = Math.floor(((v - r.lo) / (r.hi - r.lo || 1)) * HEAT.length);
    return rect(x, y, w, h, HEAT[Math.min(HEAT.length - 1, k)], title, {
      rx: 1.5,
    });
  }
  function emptyCell(x, y, w, h, title) {
    return rect(x + 0.4, y + 0.4, w - 0.8, h - 0.8, '#ffffff', title, {
      stroke: REST,
      'stroke-width': 0.8,
    });
  }
  function heatKeys(c, r, show, gapWord) {
    var ramp = ['svg', { class: 'ramp', viewBox: '0 0 60 7' }].concat(
      HEAT.map(function (color, i) {
        return rect(i * 10, 0, 9, 7, color);
      })
    );
    return keys([
      [
        'span',
        { class: 'key' },
        c.t('heat_low', { v: show(r.lo) }),
        ramp,
        c.t('heat_high', { v: show(r.hi) }),
      ],
      r.gaps
        ? [
            'span',
            { class: 'key' },
            [
              'svg',
              { class: 'sw', viewBox: '0 0 10 10' },
              emptyCell(0, 0, 10, 10),
            ],
            gapWord,
          ]
        : null,
    ]);
  }

  // --- the sections -------------------------------------------------------
  /** One day: how much of it was measured, and a day of 23 or 25 hours. */
  function headOfDay(c) {
    var q = c.d.day;
    var n = { q: q.q, of: q.of };
    var whole = c.d.tot.fullDays === 1;
    return [
      p(
        c.t(
          q.q === q.of
            ? 'cover_day_whole'
            : whole
              ? 'cover_day_most'
              : 'cover_day_part',
          n
        ),
        whole ? 'soft' : 'warn'
      ),
      q.of === 96
        ? null
        : p(
            c.t(q.of < 96 ? 'cover_day_short' : 'cover_day_long', {
              hours: c.n(q.of / 4, q.of % 4 ? 1 : 0),
            }),
            'soft'
          ),
    ];
  }
  /** More days: from when to when, and how many of them were measured. */
  function headOfDays(c) {
    var d = c.d;
    var cover = d.cover;
    var all = cover.span > 1 && cover.full === cover.span;
    // From a tenth of the days: a total then says little about the period.
    var holes = cover.emptyN > 1 && cover.emptyN * 10 >= cover.span;
    return [
      p(
        c.t('dates', {
          from: c.long(d.from) + NB + d.from.slice(0, 4),
          to: c.long(d.to) + NB + d.to.slice(0, 4),
        }),
        'dates'
      ),
      p(
        c.t(all ? 'cover_all' : 'cover', {
          full: cover.full,
          span: c.days(cover.span),
          part: c.days(cover.part),
          empty: c.days(cover.emptyN),
        }),
        'soft'
      ),
      d.partial
        ? p(c.t('partial', { date: c.date(d.last) }), 'warn')
        : null,
      holes
        ? p(
            c.t('cover_holes', {
              empty: c.days(cover.emptyN),
              days: c.days(cover.full + cover.part),
            }),
            'warn'
          )
        : null,
      d.tot.fullDays < 3 ? p(c.t('few'), 'warn') : null,
    ];
  }
  function head(c) {
    return [
      'div',
      { class: 'top' },
      [
        'div',
        { class: 'kick' },
        c.fmt.app + ' \u00b7 ' + c.t('kind_' + c.d.kind),
      ],
      ['h1', {}, c.name.charAt(0).toUpperCase() + c.name.slice(1)],
    ].concat(c.day ? headOfDay(c) : headOfDays(c));
  }

  /** subs: [text, true for a comparison] or null. */
  function tile(cls, name, value, unit, subs) {
    return [
      'div',
      { class: 'tile' + cls },
      ['div', { class: 'tl' }, name],
      [
        'div',
        { class: 'tv' },
        value,
        unit ? ['span', { class: 'tu' }, NB + unit] : null,
      ],
    ].concat(
      subs.map(function (s) {
        return s
          ? ['div', { class: 'ts' + (s[1] ? ' m' : '') }, s[0]]
          : null;
      })
    );
  }

  // "0,8 kWh per dag meer dan in oktober 2026", or null.
  function beside(c, field, other, name, show) {
    var now = c.d.tot[field];
    var then = other ? other[field] : null;
    if (!isNum(now) || !isNum(then)) return null;
    var text = show(Math.abs(now - then));
    var word = !some(text) ? 'same' : now > then ? 'more' : 'less';
    return [c.t('tile_' + word, { n: text, prev: name }), true];
  }

  function hasSun(d) {
    return d.tot.sunKwh >= 0.05;
  }
  /** Every measured quarter has a price. */
  function allPriced(t) {
    return t.pricedDays === t.days && !t.partPricedDays;
  }
  function hasPrice(d) {
    return d.price !== null || d.tot.netEur !== null;
  }

  function inShort(c) {
    var d = c.d;
    var t = d.tot;
    // Of one day it is set beside the seven days before it, by their words.
    var prev = c.day
      ? ''
      : c.period(
          d.kind,
          keyOf(d.kind, plusDays(d.from, -1), d.key.charAt(5))
        );
    var year =
      d.kind === 'month'
        ? c.period('month', +d.key.slice(0, 4) - 1 + d.key.slice(4))
        : '';
    var subs = function (field, show) {
      return [
        isNum(t[field]) && !c.day
          ? [c.t('tile_avg', { n: show(t[field]) })]
          : null,
        beside(c, field, d.prev, prev, show),
        beside(c, field, d.lastYear, year, show),
      ];
    };
    var kwh = function (cls, name, v, field) {
      return tile(cls, c.t(name), c.big(v), 'kWh', subs(field, c.kwh));
    };
    var saved = d.cost ? d.cost.none - d.cost.measured : null;
    // The euros of a part of the days or quarters say so.
    var over = null;
    if (t.pricedDays < t.days) {
      var few = { n: t.pricedDays, days: c.days(t.days) };
      over = [c.t('tile_priced', few)];
    } else if (!allPriced(t)) over = [c.t('tile_priced_part')];
    var tiles = [
      'div',
      { class: 'tiles' },
      kwh(' t-house', 'tile_house', t.houseKwh, 'housePerDay'),
      // Without panels only the 0, no averages of nothing.
      kwh(' t-sun', 'tile_sun', t.sunKwh, hasSun(d) ? 'sunPerDay' : ''),
      kwh(' t-grid', 'tile_in', t.gridInKwh, 'gridInPerDay'),
      kwh(' t-grid', 'tile_out', t.gridOutKwh, 'gridOutPerDay'),
      tile(
        ' t-cost',
        c.t('tile_cost'),
        t.netEur === null ? c.t('unknown') : c.eur(t.netEur),
        null,
        t.netEur === null ? [] : [over].concat(subs('netPerDay', c.eur))
      ),
      tile(
        ' t-bat',
        c.t(saved !== null && saved < 0 ? 'tile_bat_loss' : 'tile_bat'),
        saved === null ? c.t('unknown') : c.eur(Math.abs(saved)),
        null,
        saved === null
          ? []
          : [[c.t('tile_bat_sub', { days: c.days(d.cost.days) })]]
      ),
    ];
    var said = [
      c.t('short_use', { period: c.name, house: c.big(t.houseKwh) }),
    ];
    if (isNum(t.housePerDay) && !c.day) {
      said.push(c.t('short_avg', { avg: c.n(t.housePerDay) }));
    }
    if (d.prev && isNum(d.prev.housePerDay) && isNum(t.housePerDay)) {
      var diff = t.housePerDay - d.prev.housePerDay;
      var n = c.n(Math.abs(diff));
      var word = !some(n) ? 'same' : diff > 0 ? 'more' : 'less';
      said.push(c.t('short_prev_' + word, { n: n, prev: prev }));
    }
    if (hasSun(d) && isNum(t.ownPct)) {
      said.push(c.t('short_own', { pct: t.ownPct }));
    }
    return [tiles, p(said.join(' '), 'lead'), p(c.t('kwh'), 'soft')];
  }

  // The parts of a mix with their name and colour; "house" is what the
  // sun gave to the house: the colour of the sun.
  function parts(c, mix, word) {
    return mix.map(function (q) {
      var color = SUN;
      FLOWS.forEach(function (f) {
        if (f[0] === q.key) color = f[1];
      });
      return {
        key: q.key,
        v: q.v,
        pct: q.pct,
        tiny: q.tiny,
        color: color,
        name: c.t(word + q.key),
        one: c.t('the_' + q.key),
      };
    });
  }
  // The circle, or the sentence when there is only one part (or none).
  function pieOr(c, list, total, under, title, one) {
    if (isPie(list)) {
      return figure(title, '', [pie(c, list, total, under, title)]);
    }
    return p(
      list.length
        ? c.t(one, { name: list[0].one || list[0].name })
        : c.t('nothing')
    );
  }
  // Columns per day or month of three of the flows.
  function flowColumns(c, at, word, title, avg) {
    var names = FLOWS.map(function (f, i) {
      return c.t(word + (word === 'to_' && i === 0 ? 'house' : f[0]));
    });
    var cols = c.d.cols.map(function (col) {
      if (!col.fl) return { k: col.k, parts: null, sum: 0 };
      var values = at.map(function (i) {
        return Math.max(0, col.fl[i]);
      });
      var sum = values[0] + values[1] + values[2];
      var when =
        c.col(col.k) +
        (col.part ? ' (' + c.t('part_day') + ')' : '') +
        ': ';
      return {
        k: col.k,
        sum: sum,
        parts: values.map(function (v, i) {
          return [
            v,
            FLOWS[i][1],
            when +
              names[i] +
              ' ' +
              c.kwh(v) +
              ' ' +
              c.t('of_total', { v: c.kwh(sum) }),
          ];
        }),
      };
    });
    // No name for a colour that is nowhere in the drawing.
    var seen = FLOWS.map(function (f, i) {
      return cols.some(function (col) {
        return col.parts && col.parts[i][0] > 0;
      });
    });
    return figure(title, c.per('kwh'), [
      keys(
        FLOWS.map(function (f, i) {
          return seen[i] ? key(f[1], names[i]) : null;
        })
      ),
      drawing(c, function (W) {
        return columns(c, W, {
          name: title,
          cols: cols,
          cap: c.big,
          avg:
            !c.year && !c.day && isNum(avg) && avg > 0
              ? [avg, c.n(avg)]
              : null,
        });
      }),
    ]);
  }

  function source(c) {
    var t = c.d.tot;
    var stored = t.fl[1] + t.fl[6];
    var mix = parts(c, c.d.mix.house, 'from_');
    var about = [];
    if (isPie(mix)) about.push(c.t('src_about'));
    if (isPie(mix) || t.fl[3] > 0) {
      about.push(c.t(hasSun(c.d) ? 'src_stored' : 'src_stored_grid'));
    }
    var out = [
      about.length ? p(about.join(' ')) : null,
      pieOr(
        c,
        mix,
        t.houseKwh,
        c.t('kwh_house'),
        c.t('src_pie'),
        'one_from'
      ),
    ];
    if (stored >= 0.05) {
      var sun = Math.round((t.fl[1] / stored) * 100);
      var said = [
        hasSun(c.d)
          ? c.t('src_charge', { sun: sun, grid: 100 - sun })
          : c.t('src_charge_grid'),
      ];
      // Else "From the grid" differs from the first section for no reason.
      if (isPie(mix) && t.fl[5] > 0 && t.fl[6] >= 0.05) {
        said.push(c.t('src_grid_more', { n: c.big(t.fl[6]) }));
      }
      out.push(p(said.join(' ')));
    }
    if (c.d.cols.length) {
      out.push(
        flowColumns(c, [0, 3, 5], 'from_', c.t('src_cols'), t.housePerDay)
      );
    } else if (c.day) {
      // No hours that add up to this day: said once, and what its row does
      // know: the house and the sun on the clock.
      out.push(p(c.t('src_hours_' + c.d.day.hours), 'warn'));
      if (top(c.d.hours.house) >= 0)
        out.push(hoursLine(c, 'src_hours_day'));
    }
    return out;
  }

  /** The sun expected and measured, per hour of one day. */
  function sunLines(c) {
    var d = c.d;
    var title = c.t('sun_exp_title');
    var real = d.cols.map(function (x) {
      return x.fl ? Math.max(0, x.fl[0] + x.fl[1] + x.fl[2]) : null;
    });
    var exp = d.day.exp;
    return figure(title, c.per('kwh'), [
      keys([
        key(SUN, c.t('sun_real_word')),
        lineKey(SOFT, c.t('sun_exp_word'), '4 3'),
      ]),
      drawing(c, function (W) {
        return lines(c, W, {
          name: title,
          zero: true,
          lines: [
            { v: real, color: SUN, area: true },
            { v: exp, color: SOFT, dash: '5 4' },
          ],
          ticks: d.cols.map(function (x, i) {
            return [i, xTick(c, x.k)];
          }),
          tips: d.cols.map(function (x, i) {
            return (
              c.col(x.k) +
              ': ' +
              [
                c.t('sun_real_word') +
                  ' ' +
                  (real[i] === null
                    ? c.t('no_data')
                    : c.n(real[i], 2) + NB + 'kWh'),
                c.t('sun_exp_word') + ' ' + c.n(exp[i], 2) + NB + 'kWh',
              ].join(', ')
            );
          }),
        });
      }),
    ]);
  }

  function sunWent(c) {
    var d = c.d;
    var t = d.tot;
    // One day without any sun, though it was expected.
    if (!hasSun(d)) return [p(c.t('sun_none')), sunExpected(c)];
    var mix = parts(c, d.mix.sun, 'to_');
    // As the circle rounds it, so both add up to 100.
    var used = t.sunUsedPct;
    if (isPie(mix)) {
      used = 100;
      mix.forEach(function (q) {
        if (q.key === 'grid') used -= q.pct;
      });
    }
    var out = [
      p(c.t('sun_about')),
      pieOr(c, mix, t.sunKwh, c.t('kwh_sun'), c.t('sun_pie'), 'one_to'),
    ];
    if (isNum(used)) out.push(p(c.t('sun_used', { pct: used })));
    if (d.cols.length) {
      out.push(
        flowColumns(c, [0, 1, 2], 'to_', c.t('sun_cols'), t.sunPerDay)
      );
    }
    if (d.sunExp) out.push(sunExpected(c));
    if (d.sunExp && c.day && d.day.exp) out.push(sunLines(c));
    return out;
  }
  function sunExpected(c) {
    var x = c.d.sunExp;
    return p(
      c.t('sun_expected', {
        exp: c.big(x.exp),
        real: c.big(x.real),
        days: c.days(x.days),
      })
    );
  }

  function costColumns(c) {
    var t = c.d.tot;
    var title = c.t('cost_cols');
    var cols = c.d.cols.map(function (col) {
      // An hour can be worth a part of a cent: that is no bar.
      var eur =
        c.day && col.eur ? Math.round(col.eur * 100) / 100 : col.eur;
      return {
        k: col.k,
        sum: eur || 0,
        why: col.fl ? 'no_price' : 'no_data',
        parts:
          eur === null
            ? null
            : [[eur, BLUE, c.col(col.k) + ': ' + c.eur(eur)]],
      };
    });
    return figure(title, c.per('eur'), [
      drawing(c, function (W) {
        return columns(c, W, {
          name: title,
          cols: cols,
          cap: function (v) {
            return c.n(v, c.year ? 0 : 2);
          },
          avg:
            !c.year && !c.day && isNum(t.netPerDay)
              ? [t.netPerDay, c.n(t.netPerDay, 2)]
              : null,
        });
      }),
    ]);
  }

  function costs(c) {
    var d = c.d;
    var t = d.tot;
    if (!hasPrice(d)) return [p(c.t('cost_none'))];
    var out = [p(c.t('cost_about'))];
    if (t.netEur !== null) {
      if (t.pricedDays < t.days) {
        var few = { n: t.pricedDays, days: c.days(t.days) };
        out.push(p(c.t('priced', few), 'warn'));
      }
      if (t.partPricedDays > 0) {
        var part = { days: c.days(t.partPricedDays) };
        out.push(p(c.t('priced_part', part), 'warn'));
      }
      // The kWh of all quarters next to the euros of some would mislead.
      var whole = allPriced(t);
      var row = function (name, kwh, eur, cls) {
        return [
          'tr',
          cls ? { class: cls } : {},
          td(name),
          whole ? td(kwh, 'n') : null,
          td(eur, 'n'),
        ];
      };
      if (!c.day || d.day.eur) out.push(costColumns(c));
      // Said only when the hours themselves are there.
      else if (d.cols.length) out.push(p(c.t('cost_hours'), 'soft'));
      out.push([
        'table',
        {},
        [
          'thead',
          {},
          [
            'tr',
            {},
            th(c.t('cost_table')),
            whole ? th('kWh', 'n') : null,
            th('euro', 'n'),
          ],
        ],
        [
          'tbody',
          {},
          row(c.t('bought'), c.n(t.gridInKwh), c.eur(t.buyEur)),
          row(c.t('returned'), c.n(t.gridOutKwh), c.eur(-t.sellEur)),
          row(c.t('cost_sum'), '', c.eur(t.netEur), 'sum'),
        ],
      ]);
    }
    out.push(['h3', {}, c.t('price_title')]);
    var said = [];
    if (isNum(t.paidPerKwh)) {
      said.push(c.t('cost_paid', { paid: c.eur(t.paidPerKwh, 3) }));
    }
    var pr = d.price;
    if (pr) {
      var always =
        c.day ||
        (!d.partial && pr.days === d.cover.span && !t.partPricedDays);
      said.push(
        c.t(always ? 'price_line' : 'price_line_days', {
          days: c.days(pr.days),
          mean: c.eur(pr.mean, 3),
          low: c.eur(pr.low[0], 3),
          low_at: (c.day ? '' : c.short(pr.low[1]) + ' ') + pr.low[2],
          high: c.eur(pr.high[0], 3),
          high_at: (c.day ? '' : c.short(pr.high[1]) + ' ') + pr.high[2],
        })
      );
      if (pr.negDays > 0) {
        said.push(c.t('price_neg', { days: c.days(pr.negDays) }));
      }
    }
    out.push(p(said.join(' ')));
    if (pr && !c.day) out.push(prices(c));
    // One day: with the battery when there is one (the next part).
    if (pr && c.day && !d.day.act) out.push(priceQuarters(c));
    // Only with days of before that date in it.
    if (c.fmt.netTo && d.from <= c.fmt.netTo) {
      out.push(
        p(c.t('cost_net_metering', { date: c.date(c.fmt.netTo) }), 'soft')
      );
    }
    return out;
  }

  function prices(c) {
    var cols = c.d.cols;
    var pick = function (i) {
      return cols.map(function (col) {
        return col.p ? col.p[i] : null;
      });
    };
    var title = c.t(c.year ? 'price_month' : 'price_day');
    var tips = cols.map(function (col) {
      var said = col.p
        ? c.t('price_tip', {
            mean: c.eur(col.p[0], 3),
            low: c.eur(col.p[1], 3),
            high: c.eur(col.p[2], 3),
          })
        : c.t('no_data');
      return c.col(col.k) + ': ' + said;
    });
    var band = rect(0, 0, 20, 10, BLUE, null, { 'fill-opacity': 0.18 });
    return figure(title, c.t('per_kwh_eur'), [
      keys([
        lineKey(BLUE, c.t('price_mean')),
        wideKey(band, c.t('price_band')),
      ]),
      drawing(c, function (W) {
        return lines(c, W, {
          name: title,
          lines: [{ v: pick(0), color: BLUE }],
          band: [pick(1), pick(2)],
          ticks: cols.map(function (col, i) {
            var slot = (W - 45) / cols.length;
            return [i, xTick(c, col.k, cols.length, slot)];
          }),
          tips: tips,
        });
      }),
    ]);
  }

  /** "16:15–16:30" of a quarter of the day. */
  function quarterName(c, k) {
    var at = c.d.day.at;
    // From its own begin: the clock may go an hour back or forward after it.
    var m = Number(at[k].slice(0, 2)) * 60 + Number(at[k].slice(3)) + 15;
    var two = function (n) {
      return (n < 10 ? '0' : '') + n;
    };
    return (
      at[k] +
      '\u2013' +
      two(Math.floor(m / 60) % 24) +
      ':' +
      two(m % 60) +
      (at.indexOf(at[k]) < k ? ' ' + c.t('hour_again') : '')
    );
  }
  // Every third hour (wide) or sixth one under 92, 96 or 100 quarters, at the
  // place where that hour begins: [[place, text, at the edge]].
  function quarterTicks(c, W) {
    var at = c.d.day.at;
    var every = W > 400 ? 3 : 6;
    var out = [];
    at.forEach(function (hm, k) {
      if (hm.slice(3) !== '00' || +hm.slice(0, 2) % every) return;
      if (at.indexOf(hm) === k) out.push([k, hm.slice(0, 2), true]);
    });
    return out.concat([[at.length, '24', true]]);
  }
  /**
   * One day: the price of each quarter as a bar, in the colour of what the
   * battery did then (blue when that is not known).
   */
  function priceQuarters(c) {
    var q = c.d.day;
    if (!q.price) return p(c.t('price_gone'), 'soft');
    var title = c.t(q.act ? 'bat_price' : 'price_quarters');
    var r = range(q.price);
    var hi = q.price.indexOf(r.hi);
    var lo = q.price.indexOf(r.lo);
    var words = { 1: 'bat_in', '-1': 'bat_out', 0: 'bat_still' };
    var did = function (k) {
      return q.act && q.act[k] !== null ? q.act[k] : null;
    };
    var color = function (k) {
      return did(k) === null ? (q.act ? '#ffffff' : BLUE) : ACT[did(k)];
    };
    var used = function (act) {
      return q.act.some(function (v, k) {
        return v === act && isNum(q.price[k]);
      });
    };
    return figure(title, c.t('per_quarter_eur'), [
      q.act
        ? keys(
            [1, -1, 0]
              .filter(used)
              .map(function (act) {
                return key(ACT[act], c.t(words[act]));
              })
              .concat(
                used(null)
                  ? [
                      [
                        'span',
                        { class: 'key' },
                        [
                          'svg',
                          { class: 'sw', viewBox: '0 0 10 10' },
                          emptyCell(0, 0, 10, 10),
                        ],
                        c.t('no_data'),
                      ],
                    ]
                  : []
              )
          )
        : null,
      drawing(c, function (W) {
        var g = plot(c, W, {
          lo: r.lo,
          hi: r.hi,
          zero: true,
          n: q.price.length,
          room: 8,
          side: 28,
        });
        var out = g.out;
        var gap = g.slot > 5 ? 1 : 0.5;
        q.price.forEach(function (v, k) {
          var x = g.left + g.slot * k;
          var name = quarterName(c, k) + ': ';
          if (!isNum(v)) {
            out.push(
              spot(x, g.top, g.slot, g.high, name + c.t('no_price'))
            );
            return;
          }
          var act = did(k);
          var said = q.act
            ? ', ' + c.t(act === null ? 'no_data' : words[act])
            : '';
          if (act) said += ' (' + c.watt(Math.abs(q.bat[k])) + ')';
          var y = Math.min(g.y(0), g.y(v));
          var h = Math.max(0.6, Math.abs(g.y(v) - g.y(0)));
          out.push(
            rect(
              x + gap / 2,
              y,
              g.slot - gap,
              h,
              color(k),
              name + c.eur(v, 3) + said,
              q.act && act === null
                ? { stroke: REST, 'stroke-width': 0.5 }
                : null
            )
          );
        });
        quarterTicks(c, W).forEach(function (q) {
          out.push(label(g.left + g.slot * q[0], g.foot + 15, q[1]));
        });
        // The highest and the lowest price, when they leave room for both.
        // A word stands above every bar that it is wide enough to touch.
        var say = function (k) {
          var text = c.eur(q.price[k], 3);
          var wide = Math.ceil(textW(text) / 2 / g.slot) + 1;
          var near = range(
            q.price.slice(Math.max(0, k - wide), k + wide)
          );
          out.push(g.above(k, g.y(Math.max(0, near.hi)) - 5, text));
        };
        say(hi);
        if (Math.abs(hi - lo) * g.slot > 50) say(lo);
        return svg(W, g.foot + 20, title, out);
      }),
    ]);
  }
  /** One day: the charge of the battery at the end of each quarter. */
  function chargeLine(c) {
    var q = c.d.day;
    var title = c.t('bat_soc');
    return figure(title, c.t('per_quarter_pct'), [
      drawing(c, function (W) {
        return lines(c, W, {
          name: title,
          zero: true,
          hi: 100,
          side: 28,
          lines: [{ v: q.soc, color: BAT, area: true }],
          ticks: quarterTicks(c, W),
          tips: q.soc.map(function (v, k) {
            return (
              quarterName(c, k) +
              ': ' +
              (isNum(v) ? c.n(v, 0) + NB + '%' : c.t('no_data'))
            );
          }),
        });
      }),
    ]);
  }

  // The euros without the battery, with it on self-consumption only, and
  // as it went.
  function barRows(c, cost) {
    return [
      [cost.none, CALC, c.t('bar_none')],
      [cost.self, CALC, c.t('bar_self')],
      [cost.measured, BLUE, c.t('bar_real')],
    ];
  }
  // The same amounts for who cannot see the drawing, and in the text.
  function euroTable(c, title, rows) {
    return [
      'table',
      {},
      ['thead', {}, ['tr', {}, th(title), th('euro', 'n')]],
      ['tbody', {}].concat(
        rows.map(function (q) {
          return ['tr', {}, td(q[2]), td(c.eur(q[0]), 'n')];
        })
      ),
    ];
  }
  // Bars that lie down.
  function threeBars(c, W, cost) {
    var rows = barRows(c, cost);
    var r = range([0, cost.none, cost.self, cost.measured]);
    var side = 66;
    var from = r.lo < 0 ? side : 0;
    var x = function (v) {
      return from + ((v - r.lo) / (r.hi - r.lo || 1)) * (W - from - side);
    };
    var out = [];
    rows.forEach(function (q, i) {
      var y = i * 42;
      var a = Math.min(x(0), x(q[0]));
      var w = Math.max(1, Math.abs(x(q[0]) - x(0)));
      var minus = q[0] < 0;
      // The base line beside the bar only, not through the words.
      out.push(
        rule(x(0), y + 16, x(0), y + 36, BASE),
        label(0, y + 12, q[2], 'start', INK),
        rect(a, y + 18, w, 16, q[1], q[2] + ': ' + c.eur(q[0]), {
          rx: 3,
        }),
        label(
          minus ? a - 5 : a + w + 5,
          y + 30,
          c.eur(q[0]),
          minus ? 'end' : 'start',
          INK,
          { 'font-weight': 700 }
        )
      );
    });
    return svg(W, 122, c.t('bat_bars'), out);
  }

  function factTiles(facts) {
    return ['div', { class: 'tiles facts' }].concat(
      facts.map(function (f) {
        return tile('', f[0], f[1], null, [f[2] ? [f[2]] : null]);
      })
    );
  }

  // The euro coin of the prices (settings/symbols.js), as attributes: this
  // document has no other style than its own.
  function coin(color) {
    var white = {
      fill: 'none',
      stroke: '#fff',
      'stroke-width': 1.8,
      'stroke-linecap': 'round',
    };
    return [
      'svg',
      { class: 'coin', viewBox: '0 0 24 24' },
      ['circle', { cx: 12, cy: 12, r: 10.4, fill: color }],
      [
        'path',
        withMore({ d: 'M15.2 8.7A4.4 4.4 0 1 0 15.2 15.3' }, white),
      ],
      ['path', withMore({ d: 'M7.3 10.9H12.6M7.3 13.1H12.6' }, white)],
    ];
  }

  function compared(c) {
    var cost = c.d.cost;
    if (!cost) {
      var why = c.day && c.d.cover.noEval[0];
      return [
        p(
          c.t('bat_no_compare') +
            (why ? ' ' + c.t('bat_why_' + why.why) : '')
        ),
      ];
    }
    var days = c.days(cost.days);
    var saved = cost.none - cost.measured;
    var eur = c.eur(Math.abs(saved));
    var word = !some(eur) ? 'same' : saved > 0 ? 'gain' : 'loss';
    // 0.7.0: as on the page: colour, coin and word together, from 3 days.
    var tag =
      word === 'same' || cost.days < 3
        ? null
        : [
            'span',
            { class: word },
            coin(word === 'gain' ? '#38a169' : '#c62828'),
            c.t('bat_tag_' + word),
          ];
    var said = [c.t('bat_' + word, { eur: eur, days: days })];
    if (c.day) said.push(c.t('bat_one_day'));
    else if (cost.better + cost.worse > 0) {
      said.push(
        c.t('bat_days', {
          better: c.days(cost.better),
          worse: c.days(cost.worse),
        })
      );
      var even = cost.days - cost.better - cost.worse;
      if (even > 0)
        said.push(c.t('bat_days_same', { same: c.days(even) }));
    }
    // 0.6.9: enough whole days for the report, too few to compare.
    if (cost.days < 3 && c.d.tot.fullDays >= 3) said.push(c.t('few'));
    var about = [c.t('bat_about')];
    var priced = c.d.tot.pricedDays;
    if (c.d.tot.netEur !== null && priced !== cost.days) {
      about.push(
        c.t('bat_about_days', { days: days, all: c.days(priced) })
      );
    }
    return [
      ['p', { class: 'lead' }, tag, tag ? ' ' : null, said.join(' ')],
      figure(c.t('bat_bars'), c.t('bat_bars_sub', { days: days }), [
        drawing(c, function (W) {
          return threeBars(c, W, cost);
        }),
      ]),
      euroTable(c, c.t('cost_cols'), barRows(c, cost)),
      p(about.join(' ')),
    ];
  }

  function battery(c) {
    var b = c.d.bat;
    if (!b && !c.d.cost) return [p(c.t('bat_none'))];
    // 0.7.7 (M178): one day is short enough to see it happen.
    var seen = [];
    if (c.day && c.d.day.act && c.d.price) {
      seen.push(
        c.d.day.price ? p(c.t('bat_price_about')) : null,
        priceQuarters(c)
      );
    }
    if (c.day && c.d.day.soc) seen.push(chargeLine(c));
    // An evaluated day knew its prices, also when the rows have none.
    if (b && !c.d.cost && !hasPrice(c.d)) {
      var moved = { in: c.big(b.inKwh), out: c.big(b.outKwh) };
      return [p(c.t('bat_no_price', moved))].concat(seen);
    }
    var out = seen.concat(compared(c));
    if (!b) return out;
    var facts = [
      [c.t('fact_in'), c.kwh(b.inKwh)],
      [c.t('fact_out'), c.kwh(b.outKwh)],
    ];
    var said = [];
    if (b.count > 1) said.push(c.t('bat_first', { n: b.count }));
    if (!b.meter) said.push(c.t('bat_no_meter'));
    if (b.pvKwh >= 0.05) facts.push([c.t('fact_pv'), c.kwh(b.pvKwh)]);
    // Of one day the efficiency says too little: one step of the charge
    // reading weighs too much in it. Above what a battery can do: the
    // readings do not match.
    if (c.day) {
      if (b.meter) said.push(c.t('bat_eff_day'));
    } else if (b.meter && b.effPct >= 100) said.push(c.t('bat_eff_odd'));
    else if (b.meter && isNum(b.effPct)) {
      facts.push([c.t('fact_eff'), b.effPct + NB + '%']);
      said.push(c.t('bat_eff', { pct: b.effPct }));
    }
    // Of one day it can be a few quarters only, and then a hair below zero.
    if (b.meter && isNum(b.ownW) && !(c.day && b.ownW <= 0)) {
      facts.push([c.t('fact_own'), c.watt(b.ownW)]);
    }
    if (isNum(b.cycles)) {
      facts.push([
        c.t('fact_cycles'),
        c.t('times', { n: c.n(b.cycles) }),
      ]);
      said.push(
        c.t('bat_cycles', { n: c.n(b.cycles), cap: c.n(b.capKwh) })
      );
    }
    if (isNum(b.lo))
      facts.push([c.t('fact_lo'), c.n(b.lo, 0) + NB + '%']);
    if (isNum(b.hi))
      facts.push([c.t('fact_hi'), c.n(b.hi, 0) + NB + '%']);
    return out.concat([
      ['h3', {}, c.t('bat_facts')],
      factTiles(facts),
      said.length ? p(said.join(' ')) : null,
    ]);
  }

  /** A name in a table; most: the letters of one word it has room for. */
  function nameCell(name, most) {
    var long = String(name)
      .split(/[\s-]/)
      .some(function (word) {
        return word.length > most;
      });
    return long
      ? ['td', { class: 'nm long' }, ['span', {}, name]]
      : td(name, 'nm');
  }
  function deviceName(c, x) {
    return x.name + (x.est ? ' ' + c.t('dev_est') : '');
  }
  function devices(c) {
    var d = c.d;
    var out = [];
    if (d.dev.length === 0) {
      out.push(p(c.t('dev_none')));
    } else {
      out.push(p(c.t('dev_about')));
      if (d.over) out.push(p(c.t('dev_over'), 'warn'));
      var list = d.mix.devices.map(function (q) {
        var m = /^dev:([0-3])$/.exec(q.key);
        return {
          key: q.key,
          v: q.v,
          pct: q.pct,
          tiny: q.tiny,
          color: m ? DEV[+m[1]] : q.key === 'rest' ? REST : GRID,
          name: m
            ? deviceName(c, d.dev[+m[1]])
            : c.t(q.key === 'rest' ? 'dev_rest' : 'dev_others'),
        };
      });
      if (!d.over && list.length > 0) {
        out.push(
          pieOr(
            c,
            list,
            d.tot.houseKwh,
            c.t('kwh_house'),
            c.t('dev_pie'),
            'one_use'
          )
        );
      }
      out.push(
        ['h3', {}, c.t('dev_list')],
        ['div', { class: 'scroll' }, deviceTable(c)],
        withEuros(d) ? p(c.t('dev_eur'), 'soft') : null
      );
      if (c.day && d.day.dev.length) out.push(deviceHours(c));
    }
    if (d.base) {
      out.push(
        p(
          c.t('base', {
            w: c.n(d.base.w, 0),
            kwh: c.n((d.base.w * 24) / 1000),
          })
        )
      );
    }
    return out;
  }

  /** One day: per big device a strip with its 24 hours. */
  function deviceHours(c) {
    var d = c.d;
    var title = c.t('dev_hours');
    var n = d.cols.length;
    // The scale is that of the hours in which something was used.
    var used = range(
      d.day.dev.reduce(function (list, x) {
        return list.concat(
          x.kwh.filter(function (v) {
            return v === null || some(c.n(v, 2));
          })
        );
      }, [])
    );
    if (!used.any) return null;
    // The unit stands above the drawing.
    var hundredths = function (v) {
      return c.n(v, 2);
    };
    var show = function (v) {
      return c.n(v, 2) + NB + 'kWh';
    };
    var off = '#eef1f5';
    return figure(title, c.per('kwh'), [
      heatKeys(c, used, hundredths, c.t('no_data')).concat([
        key(off, c.t('dev_off')),
      ]),
      drawing(c, function (W) {
        var high = 34;
        var w = W / n;
        var gap = W > 400 ? 2 : 1;
        var out = [];
        d.day.dev.forEach(function (x, y) {
          var at = y * high;
          var sum = x.kwh.reduce(function (t, v) {
            return t + (v || 0);
          }, 0);
          // A very long name stops before its total.
          var most = Math.floor((W - 70) / 6.1);
          var name =
            x.name.length > most
              ? x.name.slice(0, most - 1) + '\u2026'
              : x.name;
          out.push(
            label(0, at + 11, name, 'start', INK),
            label(W - gap, at + 11, c.kwh(sum), 'end')
          );
          x.kwh.forEach(function (v, i) {
            var tip = x.name + ', ' + c.col(d.cols[i].k) + ': ';
            var left = i * w;
            if (v === null) {
              out.push(
                emptyCell(
                  left,
                  at + 16,
                  w - gap,
                  12,
                  tip + c.t('no_data')
                )
              );
            } else if (!some(c.n(v, 2))) {
              out.push(
                rect(left, at + 16, w - gap, 12, off, tip + show(v), {
                  rx: 1.5,
                })
              );
            } else {
              out.push(
                heatCell(
                  left,
                  at + 16,
                  w - gap,
                  12,
                  v,
                  used,
                  tip + show(v)
                )
              );
            }
          });
        });
        var foot = d.day.dev.length * high;
        d.cols.forEach(function (x, i) {
          var tick = xTick(c, x.k);
          if (tick) out.push(label(i * w, foot + 9, tick, 'start'));
        });
        return svg(W, foot + 14, title, out);
      }),
    ]);
  }

  /** Whether any device has euros; else that column has only dashes. */
  function withEuros(d) {
    return d.dev.some(function (x) {
      return isNum(x.eur);
    });
  }
  function deviceTable(c) {
    var d = c.d;
    var euros = withEuros(d);
    var most = d.dev[0].kwh;
    // The percents of the circle where it has them, so both agree.
    var share = function (kwh, k) {
      var got = null;
      d.mix.devices.forEach(function (q) {
        if (q.key === k) got = q;
      });
      var pct = Math.round((kwh / d.tot.houseKwh) * 100);
      return c.pct(got || { pct: pct, tiny: pct === 0 && kwh > 0 });
    };
    var line = function (no, name, kwh, pct, eur, color) {
      var drawn = color
        ? [
            'svg',
            { viewBox: '0 0 100 8', preserveAspectRatio: 'none' },
            rect(
              0,
              0,
              Math.max(0.5, (kwh / most) * 100),
              8,
              color,
              name + ': ' + c.kwh(kwh)
            ),
          ]
        : null;
      return [
        'tr',
        {},
        td(no, 'sw'),
        // Without a bar the name gets its room.
        drawn
          ? nameCell(name, 11)
          : ['td', { class: 'nm', colspan: 2 }, name],
        drawn ? td(drawn, 'bar') : null,
        td(c.n(kwh), 'n'),
        d.over ? null : td(pct, 'n'),
        euros ? td(eur, 'n') : null,
      ];
    };
    var rows = d.dev.map(function (x, i) {
      return line(
        String(i + 1),
        deviceName(c, x),
        x.kwh,
        share(x.kwh, 'dev:' + i),
        c.eur(x.eur),
        i < DEV.length ? DEV[i] : GRID
      );
    });
    var other = d.devOther;
    if (other.kwh > 0) {
      var name = c.t(other.n === 1 ? 'dev_more_one' : 'dev_more', other);
      rows.push(line('', name, other.kwh, share(other.kwh), ''));
    }
    if (!d.over && d.restKwh > 0) {
      var rest = share(d.restKwh, 'rest');
      rows.push(line('', c.t('dev_rest'), d.restKwh, rest, ''));
    }
    var sum = line(
      '',
      c.t('dev_house'),
      d.tot.houseKwh,
      '100' + NB + '%',
      ''
    );
    sum[1] = { class: 'sum' };
    return [
      'table',
      {},
      [
        'thead',
        {},
        [
          'tr',
          {},
          th(c.t('device'), null, 3),
          th('kWh', 'n'),
          d.over ? null : th(c.t('share'), 'n'),
          euros ? th('euro', 'n') : null,
        ],
      ],
      ['tbody', {}].concat(rows),
      d.over ? null : ['tfoot', {}, sum],
    ];
  }

  /** The place of the highest value, or -1. */
  function top(list) {
    var at = -1;
    list.forEach(function (v, i) {
      if (isNum(v) && (at < 0 || v > list[at])) at = i;
    });
    return at;
  }
  function hourName(h) {
    return two(h) + ':00\u2013' + two((h + 1) % 24) + ':00';
  }

  function hoursLine(c, name) {
    var h = c.d.hours;
    var most = top(h.house);
    var noon = top(h.sun);
    var sun = hasSun(c.d) && noon >= 0;
    var marks = [[most, h.house[most], c.watt(h.house[most]), BLUE]];
    // Not when both words would stand on each other.
    if (sun && Math.abs(noon - most) > 4) {
      marks.push([noon, h.sun[noon], c.watt(h.sun[noon]), SUN]);
    }
    var both = [{ v: h.house, color: BLUE }];
    if (sun) both.unshift({ v: h.sun, color: SUN, area: true });
    var title = c.t(name || 'hours_line');
    return figure(title, c.t('unit_watt'), [
      keys([
        key(BLUE, c.t('line_house')),
        sun ? key(SUN, c.t('line_sun')) : null,
      ]),
      drawing(c, function (W) {
        var ticks = [];
        for (var k = 0; k <= 24; k += W > 400 ? 3 : 6) {
          ticks.push([k, two(k), true]);
        }
        return lines(c, W, {
          name: title,
          zero: true,
          lines: both,
          ticks: ticks,
          marks: marks,
          tips: h.house.map(function (v, i) {
            var said = [c.t('line_house') + ' ' + c.watt(v)];
            if (sun) said.push(c.t('line_sun') + ' ' + c.watt(h.sun[i]));
            return hourName(i) + ': ' + said.join(', ');
          }),
        });
      }),
    ]);
  }

  function weekHeat(c, W, r) {
    var left = c.list('days_short')[0].length * 7 + 10;
    var w = (W - left) / 24;
    var h = W > 400 ? 20 : 17;
    var gap = W > 400 ? 2 : 1;
    var out = [];
    c.week.forEach(function (day, y) {
      out.push(
        label(
          left - 6,
          y * h + h / 2 + 3,
          c.list('days_short')[day],
          'end'
        )
      );
      c.d.grid[day].forEach(function (v, i) {
        var name = c.list('days')[day] + ' ' + hourName(i) + ': ';
        var x = left + i * w;
        out.push(
          isNum(v)
            ? heatCell(x, y * h, w - gap, h - gap, v, r, name + c.watt(v))
            : emptyCell(x, y * h, w - gap, h - gap, name + c.t('no_data'))
        );
      });
    });
    for (var k = 0; k <= 24; k += W > 400 ? 3 : 6) {
      var side = k === 0 ? 'start' : k === 24 ? 'end' : 'middle';
      out.push(label(left + k * w, 7 * h + 13, two(k), side));
    }
    return svg(W, 7 * h + 18, c.t('hours_heat'), out);
  }

  function when(c) {
    var d = c.d;
    var out = [p(c.t('hours_about'))];
    if (d.hours && top(d.hours.house) >= 0) out.push(hoursLine(c));
    var r = range(
      (d.grid || []).reduce(function (list, row) {
        return list.concat(row);
      }, [])
    );
    if (r.any) {
      out.push(
        figure(c.t('hours_heat'), c.t('in_watt'), [
          heatKeys(c, r, c.watt, c.t('no_data')),
          drawing(c, function (W) {
            return weekHeat(c, W, r);
          }),
        ])
      );
    }
    return out;
  }

  /** A year of days, a column per week; narrow: two halves. */
  function calendar(c, W, r) {
    var d = c.d;
    var first = c.week.indexOf(dayParts(d.from).w);
    var weeks = Math.ceil((first + d.cal.length) / 7);
    var halves = W > 400 ? 1 : 2;
    var per = Math.ceil(weeks / halves);
    var left = c.list('days_short')[0].length * 7 + 10;
    var s = (W - left) / per;
    var gap = W > 400 ? 1.5 : 1;
    var head = 16;
    var high = head + 7 * s + 8;
    var out = [];
    for (var b = 0; b < halves; b++) {
      for (var y = 0; y < 7; y += 2) {
        out.push(
          label(
            left - 5,
            b * high + head + y * s + s / 2 + 3,
            c.list('days_short')[c.week[y]],
            'end',
            SOFT,
            { 'font-size': 10 }
          )
        );
      }
    }
    d.cal.forEach(function (v, i) {
      var week = Math.floor((first + i) / 7);
      var from = Math.floor(week / per) * high;
      var x = left + (week % per) * s;
      var y = from + head + ((first + i) % 7) * s;
      var date = plusDays(d.from, i);
      var name = c.long(date) + ': ';
      if (date.slice(8) === '01') {
        var month = c.list('months_short')[+date.slice(5, 7) - 1];
        out.push(label(Math.min(x, W - 20), from + 10, month, 'start'));
      }
      if (isNum(v)) {
        out.push(heatCell(x, y, s - gap, s - gap, v, r, name + c.kwh(v)));
      } else if (date <= d.last) {
        out.push(
          emptyCell(x, y, s - gap, s - gap, name + c.t('no_data'))
        );
      }
    });
    return svg(W, halves * high - 4, c.t('cal_title'), out);
  }

  function special(c) {
    var d = c.d;
    var facts = [];
    var day = function (word, q, show) {
      if (q) facts.push([c.t(word), show(q[1]), c.short(q[0])]);
    };
    var moment = function (word, value, date, time) {
      facts.push([
        c.t(word),
        value,
        (c.day ? '' : c.short(date) + ' ') + time,
      ]);
    };
    // One day: its own hours.
    var hour = function (word, value, show) {
      var list = d.cols.map(value);
      var k = top(list);
      if (k < 0 || !(list[k] > 0)) return;
      facts.push([c.t(word), show(list[k]), c.col(d.cols[k].k)]);
    };
    if (c.day) {
      var flows = function (a, b, e) {
        return function (x) {
          return x.fl ? x.fl[a] + x.fl[b] + x.fl[e] : null;
        };
      };
      var kwh = function (v) {
        return c.n(v, 2) + NB + 'kWh';
      };
      hour('rec_hour_use', flows(0, 3, 5), kwh);
      if (hasSun(d)) hour('rec_hour_sun', flows(0, 1, 2), kwh);
      hour(
        'rec_hour_dear',
        function (x) {
          return x.eur;
        },
        c.eur
      );
    }
    day('rec_use', d.rec.use, c.kwh);
    if (hasSun(d)) day('rec_sun', d.rec.sun, c.kwh);
    day('rec_cheap', d.rec.cheap, c.eur);
    day('rec_dear', d.rec.dear, c.eur);
    var peak = d.rec.peak;
    if (peak) moment('rec_peak', c.watt(peak[2]), peak[0], peak[1]);
    var pr = d.price;
    if (pr) {
      moment('rec_low', c.eur(pr.low[0], 3), pr.low[1], pr.low[2]);
      moment('rec_high', c.eur(pr.high[0], 3), pr.high[1], pr.high[2]);
    }
    if (c.day && isNum(d.day.t)) {
      facts.push([c.t('rec_temp'), c.n(d.day.t) + NB + '\u00b0C']);
    }
    var out = [facts.length ? factTiles(facts) : p(c.t('rec_none'))];
    if (d.cal) {
      var gone = d.cal.filter(function (v, i) {
        return isNum(v) || plusDays(d.from, i) <= d.last;
      });
      var r = range(gone);
      out.push(
        figure(c.t('cal_title'), c.t('unit_kwh'), [
          heatKeys(c, r, c.kwh, c.t('no_data')),
          drawing(c, function (W) {
            return calendar(c, W, r);
          }),
        ])
      );
    }
    return out;
  }

  function all(c) {
    var d = c.d;
    var t = d.tot;
    // The flows that make a figure together (see ReportDay.fl).
    var flows = function () {
      var at = arguments;
      return function (x) {
        if (!x.fl) return null;
        var sum = 0;
        for (var i = 0; i < at.length; i++) sum += x.fl[at[i]];
        return sum;
      };
    };
    var stored = flows(1, 6);
    var used = flows(3, 4);
    // An hour is small: with one decimal most of them would read 0,0.
    var fine = c.day ? 2 : 1;
    // Name, unit, the figure of a row, the total, decimals.
    var list = [
      ['col_house', 'kWh', flows(0, 3, 5), t.houseKwh, fine],
      hasSun(d)
        ? ['col_sun', 'kWh', flows(0, 1, 2), t.sunKwh, fine]
        : null,
      [
        'col_in',
        'kWh',
        function (x) {
          return x.fl ? x.gi : null;
        },
        t.gridInKwh,
        fine,
      ],
      [
        'col_out',
        'kWh',
        function (x) {
          return x.fl ? x.go : null;
        },
        t.gridOutKwh,
        fine,
      ],
      ['col_bat_in', 'kWh', stored, stored(t), fine],
      ['col_bat_out', 'kWh', used, used(t), fine],
    ].filter(Boolean);
    if (t.netEur !== null && (!c.day || d.day.eur)) {
      list.push([
        'col_cost',
        'euro',
        function (x) {
          return x.eur;
        },
        t.netEur,
        2,
      ]);
    }
    if (d.price && (!c.day || d.day.price)) {
      list.push([
        'col_price',
        c.t('unit_price'),
        function (x) {
          return x.p ? x.p[0] : null;
        },
        d.price.mean,
        3,
      ]);
    }
    var warm = function (x) {
      return x.t;
    };
    if (d.cols.some(warm))
      list.push(['col_temp', '\u00b0C', warm, null, 1]);
    var starred = false;
    var rows = d.cols.map(function (x) {
      starred = starred || !!x.part;
      var name = c.day
        ? c.col(x.k)
        : x.k.length === 7
          ? c.list('months')[Number(x.k.slice(5)) - 1]
          : c.short(x.k);
      return [
        'tr',
        {},
        ['th', { scope: 'row' }, name + (x.part ? NB + '*' : '')],
      ].concat(
        list.map(function (q) {
          return td(c.n(q[2](x), q[4]), 'n');
        })
      );
    });
    var heads = list.map(function (q) {
      return [
        'th',
        { class: 'n', scope: 'col' },
        c.t(q[0]),
        ['span', { class: 'u' }, ' ' + q[1]],
      ];
    });
    var sums = list.map(function (q) {
      return td(q[3] === null ? '' : c.n(q[3], q[4]), 'n');
    });
    return [
      p(c.t('all_about')),
      p(c.t('all_scroll'), 'slim soft'),
      [
        'div',
        { class: 'scroll all' },
        [
          'table',
          {},
          [
            'thead',
            {},
            [
              'tr',
              {},
              th(c.t(c.day ? 'hour' : c.year ? 'month' : 'day')),
            ].concat(heads),
          ],
          ['tbody', {}].concat(rows),
          [
            'tfoot',
            {},
            [
              'tr',
              { class: 'sum' },
              ['th', { scope: 'row' }, c.t('total')],
            ].concat(sums),
          ],
        ],
      ],
      starred
        ? p(
            c.t(c.day ? 'star_hour' : c.year ? 'star_month' : 'star_day'),
            'soft'
          )
        : null,
    ];
  }

  // "1 t/m 5 dec, 9 dec en nog 12": days in a row together.
  function dayList(c, dates, total) {
    var out = [];
    var month = function (date) {
      return NB + c.list('months_short')[dayParts(date).m - 1];
    };
    for (var i = 0; i < dates.length; i++) {
      var from = dates[i];
      while (plusDays(dates[i], 1) === dates[i + 1]) i++;
      var to = dates[i];
      var same = from.slice(5, 7) === to.slice(5, 7);
      out.push(
        (from === to
          ? ''
          : dayParts(from).d +
            (same ? '' : month(from)) +
            NB +
            c.t('until') +
            NB) +
          dayParts(to).d +
          month(to)
      );
    }
    var more = total - dates.length;
    return (
      out.join(', ') +
      (more > 0 ? ' ' + c.t('and_more', { n: more }) : '')
    );
  }

  function how(c) {
    var d = c.d;
    var cov = d.cover;
    var gone = [];
    var add = function (word, dates, n) {
      if (n <= 0) return;
      var map = { days: c.days(n), list: dayList(c, dates, n) };
      gone.push(p(c.t(word, map)));
    };
    var q = d.day;
    if (q && q.q < q.of) {
      gone.push(p(c.t('miss_part', { n: q.of - q.q, of: q.of })));
    }
    if (q && cov.noPriceN > 0) gone.push(p(c.t('miss_price')));
    if (!q) {
      add('miss_energy', cov.empty, cov.emptyN);
      if (cov.part > 0) {
        gone.push(p(c.t('miss_part', { days: c.days(cov.part) })));
      }
      add('miss_price', cov.noPrice, cov.noPriceN);
    }
    if (d.tot.partPricedDays > 0) {
      var part = { days: c.days(d.tot.partPricedDays) };
      gone.push(p(c.t('priced_part', part)));
    }
    if (q && cov.noEvalN > 0) gone.push(p(c.t('bat_no_compare')));
    if (!q) {
      add(
        'miss_eval',
        cov.noEval.map(function (x) {
          return x.date;
        }),
        cov.noEvalN
      );
    }
    var made = {
      app: c.fmt.app,
      version: d.app,
      when: c.fmt.made,
      period: c.name,
      from: c.date(d.from),
      to: c.date(d.to),
      first: c.list('days')[c.week[0]],
      last: c.list('days')[c.week[6]],
    };
    var list = ['dl', {}];
    [
      'made',
      'measured',
      'calculated',
      'estimated',
      'weeks',
      'layout',
    ].forEach(function (k) {
      if (c.day && k === 'weeks') return;
      list.push(['dt', {}, c.t('how_' + k)], ['dd', {}, c.t(k, made)]);
    });
    list.push(
      ['dt', {}, c.t('how_missing')],
      ['dd', {}].concat(gone.length ? gone : [c.t('miss_none')])
    );
    return [list];
  }

  /** The whole report as a tree. */
  function tree(data, words, fmt, opts) {
    var c = context(data, words, fmt, opts);
    var long = data.kind === 'month' || data.kind === 'year';
    var out = [
      'div',
      { class: 'hbm-r' + (c.narrow ? '' : ' hbm-wide') },
      head(c),
    ];
    var no = 0;
    // brk: starts on a new page in the report of a month or a year.
    var section = function (title, kids, brk) {
      no++;
      out.push(
        [
          'div',
          { class: 'sec' + (brk && long ? ' brk' : '') },
          ['h2', {}, ['span', { class: 'no' }, String(no)], c.t(title)],
        ].concat(kids)
      );
    };
    section('h_short', inShort(c));
    section('h_source', source(c));
    // Only with a meter on the panels: without one nobody knows what they gave.
    var hoped =
      c.day && c.d.day.sun && data.sunExp && data.sunExp.exp >= 0.05;
    if (hasSun(data) || hoped) section('h_sun', sunWent(c));
    section('h_cost', costs(c));
    section('h_battery', battery(c), true);
    section('h_devices', devices(c));
    if (long) section('h_when', when(c));
    section('h_special', special(c));
    if (data.cols.length) section('h_all', all(c), true);
    section('h_how', how(c));
    // Once more at the end: not every browser prints page numbers.
    out.push([
      'div',
      { class: 'end' },
      [c.fmt.app + ' ' + data.app, c.name, c.fmt.made].join(' \u00b7 '),
    ]);
    return out;
  }

  // --- from the tree to the page, the document and plain text -------------
  var api = {
    version: 1,
    // Tests set this: what is not in the lists is then an error.
    strict: false,
    css: CSS,
  };
  function refuse(what) {
    if (api.strict) throw new Error('HbmReport: not allowed: ' + what);
    return false;
  }
  function tagOk(tag) {
    return TAGS.indexOf(tag) >= 0 || refuse(tag);
  }
  function attrOk(name, value) {
    return ATTRS.indexOf(name) >= 0 || refuse(name + '=' + value);
  }
  function esc(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }
  function empty(x) {
    return x === null || x === undefined || x === '';
  }

  function toHtml(node) {
    if (empty(node)) return '';
    if (!Array.isArray(node)) return esc(node);
    if (!tagOk(node[0])) return '';
    var attrs = Object.keys(node[1])
      .filter(function (k) {
        return attrOk(k, node[1][k]);
      })
      .map(function (k) {
        return ' ' + k + '="' + esc(node[1][k]) + '"';
      });
    return (
      '<' +
      node[0] +
      attrs.join('') +
      '>' +
      node.slice(2).map(toHtml).join('') +
      '</' +
      node[0] +
      '>'
    );
  }

  function toDom(node, doc, inSvg) {
    if (!Array.isArray(node)) return doc.createTextNode(String(node));
    if (!tagOk(node[0])) return doc.createTextNode('');
    var drawn = inSvg || node[0] === 'svg';
    var out = drawn
      ? doc.createElementNS(NS, node[0])
      : doc.createElement(node[0]);
    Object.keys(node[1]).forEach(function (k) {
      if (!attrOk(k, node[1][k])) return;
      if (k === 'class' && !drawn) out.className = node[1][k];
      else out.setAttribute(k, String(node[1][k]));
    });
    node.slice(2).forEach(function (kid) {
      if (!empty(kid)) out.appendChild(toDom(kid, doc, drawn));
    });
    return out;
  }

  // The words of a part, without its drawings.
  function flat(x) {
    if (empty(x) || x[0] === 'svg') return '';
    return Array.isArray(x) ? x.slice(2).map(flat).join('') : String(x);
  }
  /** Sentences and tables as plain text: a row or a tile is one line. */
  function toText(tree) {
    var out = [];
    var walk = function (x) {
      if (empty(x) || !Array.isArray(x)) return;
      var tag = x[0];
      var cls = String(x[1].class || '').split(' ')[0];
      var kids = x.slice(2);
      var full = function () {
        return kids.map(flat).filter(Boolean);
      };
      // The colours mean nothing without the drawing.
      // "slim": a word on how to handle the narrow page.
      if (tag === 'svg' || cls === 'keys' || cls === 'slim') return;
      if (/^h[123]$/.test(tag)) out.push('');
      if (tag === 'tr') out.push(full().join(' | '));
      else if (tag === 'h2') out.push(full().join('. '));
      else if (cls === 'tile') out.push(full().join(' | '));
      else if (
        /^(p|h1|h3|dt|figcaption)$/.test(tag) ||
        cls === 'kick' ||
        cls === 'end' ||
        (tag === 'dd' && !Array.isArray(kids[0]))
      ) {
        out.push(full().join(''));
      } else kids.forEach(walk);
    };
    walk(tree);
    return (
      out
        .join('\n')
        .replace(/\u00a0/g, ' ')
        .replace(/\u2060/g, '')
        .trim() + '\n'
    );
  }

  /**
   * "HBM rapport 2026-11 maand": no dots or slashes, it names the file. A
   * week from Sunday shows its days ("2026-W51 zo-za"), not its letter.
   */
  function titleOf(data, words) {
    var days = String(words('days_short')).split(',');
    return fill(words('file_name'), {
      key: /-S/.test(data.key)
        ? data.key.replace('S', 'W') + ' ' + days[6] + '-' + days[5]
        : data.key,
      kind: words('kind_name_' + data.kind),
    });
  }

  function doc(data, words, fmt, lang) {
    return [
      '<!DOCTYPE html>',
      '<html lang="' + (lang === 'en' ? 'en' : 'nl') + '">',
      '<head>',
      '<meta charset="utf-8">',
      '<meta name="viewport" content="width=device-width, initial-scale=1">',
      '<meta http-equiv="Content-Security-Policy" ' +
        "content=\"default-src 'none'; style-src 'unsafe-inline'\">",
      '<title>' + esc(titleOf(data, words)) + '</title>',
      '<style>' + DOC_CSS + CSS + '</style>',
      '</head>',
      '<body>',
      '<div class="noprint">' + esc(words('bar')) + '</div>',
      toHtml(tree(data, words, fmt, { narrow: false })),
      '</body>',
      '</html>',
      '',
    ].join('\n');
  }

  api.tree = tree;
  api.toDom = toDom;
  api.toHtml = toHtml;
  api.toText = toText;
  api.doc = doc;
  api.title = titleOf;
  api.slices = slices;
  api.periodName = periodName;
  api.moment = moment;
  api.plusDays = plusDays;
  root.HbmReport = api;
})(globalThis);
