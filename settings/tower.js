/* EmsTower 1 (0.7.2; owner, 26-12: "die ziet er nu nogal uit als een
   AA-batterij", and whether the S2400 could stand there upright with the
   right number of modules, and the other Sunpura batteries too): the home
   battery as it stands in the house, the head (the inverter) on top and its
   modules under it. One drawing for the settings page and the widget
   "Thuisaccu nu"; both carry an exact copy in their script
   (scripts/copy-report.cjs).
   Own drawing in the lines and colours of the page: no photo, no name or
   logo of the maker. The sizes are those of the maker's data sheets, so a
   S2400 with three modules looks like one, and not like three of another.
   Only the head is dark and the metal is light: the charge, in the green the
   battery has in "Vandaag tot nu", is the one strong colour.

     EmsTower.draw({
       model: 'S2400',  units: 3,        what stands there; null = not known:
                                         a plain cabinet, without a number
       soc: 27,  min: 10,  res: 30,      in %; null = not known, not there
       does: 'charge',                   charge, self (it gives) or hold;
                                         null = not known: no sign
       look: '',                         'empty' at its lower limit, 'old' no
                                         contact, 'wait' nothing read yet
       more: false,                      more than one battery together
       of: 4,                            one of a row of up to so many
                                         modules: in the scale of the highest
       w: 72,  h: 146,                   the room it gets, in px; the drawing
                                         takes all of w, so the words beside
                                         it start at the same place for every
                                         battery and while the page waits
       bare: true                        as wide as the battery itself, and
                                         no marks beside it for its lines
       label: '...'                      for a screen reader
     }, document)
     -> { svg, w, h, at: function (pct) }   at: how high that charge stands,
                                            in px above the ground

   The charge is that of all modules together: they fill and empty at the
   same time, so the fill goes from the ground up, through all of them.
   Never by colour alone: the sign in the head says what it does, a
   battery out of reach is dashed and striped. Plain ES5. */
(function (root) {
  'use strict';
  var NS = 'http://www.w3.org/2000/svg';
  var STYLE_ID = 'ems-tower-css';

  // In mm, from the front: the width, the height of one module, the head:
  // s = black glass with a strip of light under it, u = with a row of small
  // lights, c = one closed cabinet on wheels, n = not known.
  var S24 = { w: 450, m: 260, head: 's' };
  var U60 = { w: 500, m: 385, head: 'u' };
  var SHAPES = {
    S2400: S24,
    S2400AC: S24,
    S4800: { w: 450, m: 475, head: 's' },
    U6000: U60,
    U6000ACPRO: U60,
    U8000AC: { w: 500, m: 700, head: 'c' },
  };
  // The outline of a S2400 with three modules: when the answer comes, that
  // one takes the place of the pale cabinet without a jump.
  var PLAIN = { w: 450, m: 975, head: 'n' };

  var CSS = [
    '.bt{display:block;flex:none;overflow:visible;',
    '--bt-ink:currentColor;--bt-in:#7fb0ff;--bt-out:#57cf92;',
    '--bt-keep:var(--td-keep,#98a3b5);--bt-dim:var(--sh-dim,#54617a);',
    '--bt-page:var(--sh-page,var(--homey-background-color,#fff));',
    '--bt-head:#23282f;--bt-edge:#23282f;--bt-slot:#0c0f14;',
    '--bt-brush:#565b64;--bt-foot:#23282f;',
    '--bt-room:#ebedf1;--bt-metal:#bcc2cc;--bt-low:#a4abb7;--bt-rim:#6f7682;',
    '--bt-fill:#24834f;--bt-level:#0f4a2b;--bt-on:#fff;--bt-pale:#7c8799}',
    '.bt *{fill:none;stroke:none;stroke-linecap:round;',
    'stroke-linejoin:round}',
    // the metal: a frame around the room of each module, one line between two
    '.bt .bt-metal{fill:var(--bt-metal)}.bt .bt-low{fill:var(--bt-low)}',
    '.bt .bt-room{fill:var(--bt-room)}',
    '.bt .bt-rim{stroke:var(--bt-rim);stroke-width:1}',
    '.bt .bt-foot{fill:var(--bt-foot)}',
    // the head
    '.bt .bt-head{fill:var(--bt-head)}.bt .bt-brush{fill:var(--bt-brush)}',
    '.bt .bt-slot{fill:var(--bt-slot)}',
    '.bt .bt-edge{stroke:var(--bt-edge);stroke-width:1}',
    '.bt .bt-sign{stroke:#fff;stroke-width:2.8}.bt .bt-bar{stroke-width:3.4}',
    '.bt .bt-signf{fill:#fff}',
    '.bt .bt-strip{stroke:var(--bt-keep);stroke-width:2.4}',
    '.bt-charge .bt-strip{stroke:var(--bt-in)}',
    '.bt-self .bt-strip{stroke:var(--bt-out)}',
    // the charge, with a thin line on top of it
    '.bt .bt-fill{fill:var(--bt-fill)}',
    '.bt .bt-level{stroke:var(--bt-level);stroke-width:1.6;',
    'stroke-linecap:butt}',
    '.bt-empty .bt-fill{fill:var(--bt-pale)}',
    '.bt-empty .bt-level{stroke:var(--bt-dim)}',
    // the lower limit, weaker than that line, and the reserve
    '.bt .bt-min{stroke:var(--bt-dim);stroke-width:1;stroke-linecap:butt}',
    '.bt .bt-min.bt-on{stroke:var(--bt-on);opacity:0.7}',
    '.bt .bt-res{stroke:var(--bt-ink);stroke-width:2.2;',
    'stroke-linecap:butt;stroke-dasharray:5 3.4}',
    '.bt .bt-res.bt-on{stroke:var(--bt-on)}',
    '.bt .bt-res.bt-out{stroke-dasharray:3 2}',
    // no contact: only lines, dashed, and stripes in the place of the charge
    '.bt-old .bt-metal,.bt-old .bt-low,.bt-old .bt-room{opacity:0}',
    '.bt-old .bt-rim{stroke:var(--bt-ink);stroke-width:2;',
    'stroke-dasharray:3.6 4}',
    '.bt-old .bt-head,.bt-old .bt-brush,.bt-old .bt-slot,',
    '.bt-old .bt-edge{opacity:0.6}',
    '.bt-old .bt-res{stroke:var(--bt-dim)}',
    '.bt .bt-free{stroke:var(--bt-page);stroke-width:4.4;',
    'stroke-linecap:butt}',
    '.bt .bt-hatch{stroke:var(--bt-pale);stroke-width:2.4;',
    'stroke-linecap:butt}',
    '.bt-wait{opacity:0.45}',
    // a second battery behind it
    '.bt .bt-back{opacity:0.62}.bt .bt-halo{fill:var(--bt-page)}',
  ];
  // Dark, by the rule of EmsSymbols: the page by the phone, a widget by the
  // class of Homey's dashboard. The head and the empty rooms are a shade
  // lighter than the card, so the battery stands there also when it is empty.
  var DARK =
    '{--bt-head:#2b323d;--bt-edge:#8791a1;--bt-slot:#10141b;' +
    '--bt-brush:#454d5a;--bt-foot:#8791a1;' +
    '--bt-room:#323946;--bt-metal:#5c6472;--bt-low:#4c5461;--bt-rim:#8791a1;' +
    '--bt-fill:#3fb67a;--bt-level:#c9f7dd;--bt-on:#0a2817;--bt-pale:#8b97ab;' +
    '--bt-dim:var(--sh-dim,#a5b1c7)}';
  CSS = CSS.concat([
    '@media (prefers-color-scheme: dark){',
    'body:not(.homey-widget) .bt' + DARK + '}',
    '.homey-dark-mode .bt' + DARK,
  ]).join('\n');

  function install(d) {
    if (!d || !d.head || !d.getElementById) return;
    if (d.getElementById(STYLE_ID)) return;
    var st = d.createElement('style');
    st.id = STYLE_ID;
    st.textContent = CSS;
    d.head.appendChild(st);
  }

  function r1(v) {
    return Math.round(v * 10) / 10;
  }
  function num(v) {
    return typeof v === 'number' && isFinite(v);
  }

  // The signs, in a square of 16 that they fill: to be told apart at arm's
  // length.
  var SIGNS = {
    charge: [
      ['path', 'M9.7 0.6L2.4 9.4H7L5.3 15.4L13.6 6.5H8.7Z', 'bt-signf'],
    ],
    self: [['path', 'M1.6 8H14M8.8 2.8L14 8L8.8 13.2', 'bt-sign']],
    hold: [['path', 'M4.9 3.2V12.8M11.1 3.2V12.8', 'bt-sign bt-bar']],
    old: [
      [
        'path',
        'M4.4 4.9A3.6 3.6 0 1 1 9.6 8C8.5 8.6 8 9.2 8 10.2',
        'bt-sign',
      ],
      ['circle', [8, 14.3, 1.7], 'bt-signf'],
    ],
    wait: [
      ['circle', [2.6, 8, 1.8], 'bt-signf'],
      ['circle', [8, 8, 1.8], 'bt-signf'],
      ['circle', [13.4, 8, 1.8], 'bt-signf'],
    ],
  };

  // The sizes: as large as the room allows, with the proportions of the
  // device; the head keeps the size its sign needs. Small (a widget): one
  // line between two modules, without the edges of the metal.
  function sizes(o) {
    var shape = SHAPES[o.model];
    var units = shape ? (shape.head === 'c' ? 1 : o.units) : 1;
    if (!shape || !num(units) || units < 1) {
      shape = PLAIN;
      units = 1;
    }
    var H0 = o.h || 146;
    var small = H0 < 120;
    var more = o.more ? (small ? 12 : 16) : 0;
    var W0 = (o.w || 72) - (o.bare ? 0 : more);
    var closed = shape.head === 'c' || shape.head === 'n';
    var foot = shape.head === 'c' ? (small ? 5 : 7) : 3;
    var hh = small ? 22 : 24;
    var gap = shape.head === 's' ? 5 : 3;
    var top = closed ? 0 : hh + gap;
    var mh = Math.floor(
      Math.min(
        (H0 - foot - top) / Math.max(units, o.of || 0),
        (W0 * shape.m) / shape.w
      )
    );
    var w = Math.min(
      W0,
      Math.max(small ? 34 : 40, Math.round((mh * shape.w) / shape.m))
    );
    return {
      shape: shape,
      units: units,
      closed: closed,
      small: small,
      more: more,
      w: w - (w % 2),
      mh: mh,
      hh: hh,
      gap: gap,
      foot: foot,
      y0: top,
      h: top + units * mh + foot,
    };
  }

  function draw(o, doc) {
    var d = doc || root.document;
    if (!d) return null;
    install(d);
    var z = sizes(o);
    var W = z.w;
    var kind = z.shape.head;
    var look = o.look || '';
    var svg = d.createElementNS(NS, 'svg');
    var set = function (n, a) {
      Object.keys(a).forEach(function (k) {
        n.setAttribute(k, String(a[k]));
      });
      return n;
    };
    var wide = o.bare ? W + z.more : Math.max(W + z.more, o.w || 72);
    set(svg, {
      viewBox: '0 0 ' + wide + ' ' + z.h,
      width: wide,
      height: z.h,
      class:
        'bt' +
        (look ? ' bt-' + look : '') +
        (o.does && look !== 'old' && look !== 'wait'
          ? ' bt-' + o.does
          : ''),
      focusable: 'false',
    });
    if (o.label) set(svg, { role: 'img', 'aria-label': o.label });
    else svg.setAttribute('aria-hidden', 'true');
    var into = svg;
    var add = function (tag, a, cls, to) {
      var n = set(d.createElementNS(NS, tag), a);
      if (cls) n.setAttribute('class', cls);
      (to || into).appendChild(n);
      return n;
    };
    var path = function (p, cls) {
      return add('path', { d: p }, cls);
    };
    var rect = function (x, y, w, h, rx, cls) {
      return add(
        'rect',
        { x: x, y: r1(y), width: w, height: r1(h), rx: rx },
        cls
      );
    };

    var top = z.y0;
    var bot = top + z.units * z.mh;
    var edge = z.small ? 2 : 3;
    // The metal and the head, without a charge or a sign.
    var body = function () {
      rect(0, top, W, bot - top, z.closed ? 5 : 1, 'bt-metal');
      if (!z.closed) {
        // The head and the dark slot under it are one piece, with one edge.
        var under = z.hh + z.gap;
        var glass =
          'M.5 ' +
          under +
          'V3.5a3 3 0 0 1 3-3H' +
          (W - 3.5) +
          'a3 3 0 0 1 3 3V' +
          under;
        path(glass, kind === 'u' ? 'bt-brush' : 'bt-head');
        rect(0.5, z.hh, W - 1, z.gap, 0, 'bt-slot');
        path(glass, 'bt-edge');
      }
    };
    // More batteries together: another one stands behind it.
    if (z.more) {
      into = add(
        'g',
        { transform: 'translate(' + z.more + ' 0)' },
        'bt-back'
      );
      body();
      rims();
      feet();
      into = svg;
      rect(-3, -3, W + 6, bot + 12, 7, 'bt-halo');
    }
    body();

    // Where the charge stands: the rooms, from the ground up.
    var lid = z.closed ? z.hh + 2 : 0; // a cabinet: the head is in it
    var between = z.small ? 1 : edge; // half of what stands between two rooms
    var rooms = [];
    for (var i = 0; i < z.units; i++) {
      var low = bot - i * z.mh - (i ? between : edge);
      var up =
        bot - (i + 1) * z.mh + (i === z.units - 1 ? edge + lid : between);
      rooms.push({ bot: low, h: low - up });
      // The lower edge of the metal in the shade, only on the large one.
      if (!z.small && !z.closed)
        path(
          'M' +
            [0, low + edge].join(' ') +
            'H' +
            W +
            'L' +
            [W - edge, low].join(' ') +
            'H' +
            edge +
            'Z',
          'bt-low'
        );
      rect(edge, up, W - 2 * edge, low - up, 0.5, 'bt-room');
    }
    var all = rooms.reduce(function (a, x) {
      return a + x.h;
    }, 0);
    var level = function (pct) {
      var f = (Math.max(0, Math.min(100, pct)) / 100) * all;
      for (var j = 0; j < rooms.length; j++) {
        if (f <= rooms[j].h || j === rooms.length - 1)
          return rooms[j].bot - f;
        f -= rooms[j].h;
      }
      return bot;
    };

    // The charge.
    var soc = num(o.soc) ? Math.max(0, Math.min(100, o.soc)) : null;
    if (soc !== null && look !== 'wait') {
      var y = level(soc);
      rooms.forEach(function (x) {
        var up = Math.max(y, x.bot - x.h);
        if (x.bot - up < 0.3) return;
        if (look !== 'old') {
          rect(edge, up, W - 2 * edge, x.bot - up, 0, 'bt-fill');
          // The line on top of it; full is full, without one.
          if (y >= x.bot - x.h && soc < 99)
            path(
              'M' +
                edge +
                ' ' +
                r1(Math.min(y, x.bot - 1.6) + 0.8) +
                'H' +
                (W - edge),
              'bt-level'
            );
          return;
        }
        // Stripes: of an earlier moment.
        for (var s = up - x.bot; s < W; s += 7) {
          var x1 = Math.max(edge + 1, s);
          var x2 = Math.min(W - edge - 1, s + (x.bot - up));
          if (x2 - x1 > 1)
            path(
              'M' +
                r1(x1) +
                ' ' +
                r1(x.bot - (x1 - s)) +
                'L' +
                r1(x2) +
                ' ' +
                r1(x.bot - (x2 - s)),
              'bt-hatch'
            );
        }
        path(
          'M' + (edge + 1) + ' ' + r1(up) + 'H' + (W - edge - 1),
          'bt-hatch'
        );
      });
    }

    // The edge of the metal against the page, and one line between modules.
    function rims() {
      rect(
        0.5,
        top + 0.5,
        W - 1,
        bot - top - 1,
        z.closed ? 4.5 : 1,
        'bt-rim'
      );
      if (!z.small || look === 'old')
        for (var n = 1; n < z.units; n++)
          path('M1 ' + (top + n * z.mh) + 'H' + (W - 1), 'bt-rim');
    }
    rims();
    // What it stands on.
    function feet() {
      [
        kind === 'c' ? r1(W * 0.2 - 4) : 8,
        kind === 'c' ? r1(W * 0.8 - 4) : W - 16,
      ].forEach(function (x) {
        rect(x, bot, 8, z.foot, kind === 'c' ? 2 : 1, 'bt-foot');
      });
    }

    // The head.
    var hx = W / 2;
    var hy = z.hh / 2;
    if (z.closed) {
      hy = edge + (z.hh - edge) / 2;
      rect(edge, edge, W - 2 * edge, z.hh - edge, 2, 'bt-head');
      if (kind === 'c')
        rect(
          edge + 0.5,
          edge + 0.5,
          W - 2 * edge - 1,
          z.hh - edge - 1,
          2,
          'bt-edge'
        );
    } else if (kind === 's')
      path('M5 ' + (z.hh + z.gap / 2) + 'H' + (W - 5), 'bt-strip');
    else {
      hx = W / 2 - (W > 50 ? 0 : 3);
      for (var q = 0; q < 4; q++)
        add(
          'circle',
          { cx: W - 6, cy: r1(z.hh / 2 - 6.6 + q * 4.4), r: 1.2 },
          'bt-signf'
        );
    }

    // The sign: what it does.
    var sign = SIGNS[look === 'old' || look === 'wait' ? look : o.does];
    if (sign) {
      var sz = z.hh - (z.closed ? 7 : 5);
      var g = add('g', {
        transform:
          'translate(' +
          r1(hx - sz / 2) +
          ' ' +
          r1(hy - sz / 2) +
          ') scale(' +
          Math.round((sz / 16) * 100) / 100 +
          ')',
      });
      sign.forEach(function (p) {
        if (p[0] === 'path') add('path', { d: p[1] }, p[2], g);
        else
          add(
            'circle',
            { cx: p[1][0], cy: p[1][1], r: p[1][2] },
            p[2],
            g
          );
      });
    }

    // The lower limit (a thin line) and the reserve (dashes): through the
    // charge, and out to the right, where their words stand.
    [
      ['min', o.min],
      ['res', o.res],
    ].forEach(function (x) {
      var pct = x[1];
      if (!num(pct) || pct <= 0 || look === 'wait') return;
      var limit = x[0] === 'min';
      if (limit && pct === o.res) return; // the reserve stands there
      var ly = r1(level(pct));
      // At the limit itself the edge of the charge is that line.
      if (!limit || soc === null || Math.abs(soc - pct) > 1) {
        var line = 'M' + edge + ' ' + ly + 'H' + (W - edge);
        if (look === 'old') path(line, 'bt-free');
        var on = soc !== null && look !== 'old' && soc > pct + 1;
        var n = path(line, 'bt-' + x[0] + (on ? ' bt-on' : ''));
        // Whole dashes, on every width.
        if (!limit)
          set(n, {
            pathLength:
              8.4 * Math.round((W - 2 * edge + 3.4) / 8.4) - 3.4,
          });
      }
      // Empty: the line under it says so, no words stand beside this one.
      if (!o.bare && !(limit && look === 'empty'))
        path(
          'M' + (W + z.more + 2) + ' ' + ly + 'H' + (wide + 9),
          'bt-' + x[0] + ' bt-out'
        );
    });

    feet();

    return {
      svg: svg,
      w: wide,
      h: z.h,
      at: function (pct) {
        return z.h - level(pct);
      },
    };
  }

  root.EmsTower = { version: 1, SHAPES: SHAPES, css: CSS, draw: draw };
})(globalThis);
